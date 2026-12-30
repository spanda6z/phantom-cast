const { Pool } = require('pg');
const { encrypt, decrypt } = require('../utils/crypto');

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL missing (connect your Railway Postgres database)');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('railway.internal')
    ? false
    : { rejectUnauthorized: false },
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      user_id BIGINT PRIMARY KEY,
      username TEXT,
      referrer_id BIGINT,
      payout_wallet TEXT,
      ref_balance_sol DOUBLE PRECISION DEFAULT 0,
      trial_used INTEGER DEFAULT 0,
      is_banned INTEGER DEFAULT 0,
      created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
    );

    CREATE TABLE IF NOT EXISTS trial_locks (
      ca TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL,
      claimed_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
    );

    CREATE TABLE IF NOT EXISTS streams (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      ca TEXT NOT NULL,
      token_name TEXT,
      token_symbol TEXT,
      rtmps_url TEXT NOT NULL,
      stream_key_enc TEXT NOT NULL,
      media_path TEXT NOT NULL,
      is_trial INTEGER DEFAULT 0,
      status TEXT DEFAULT 'pending',
      duration_sec INTEGER NOT NULL,
      remaining_sec INTEGER NOT NULL,
      start_time BIGINT,
      end_time BIGINT,
      created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      stream_id INTEGER NOT NULL,
      tier_key TEXT NOT NULL,
      amount_sol DOUBLE PRECISION NOT NULL,
      received_sol DOUBLE PRECISION DEFAULT 0,
      deposit_pubkey TEXT NOT NULL UNIQUE,
      deposit_privkey_enc TEXT NOT NULL,
      status TEXT DEFAULT 'waiting',
      tx_sig TEXT UNIQUE,
      swept INTEGER DEFAULT 0,
      expires_at BIGINT NOT NULL,
      created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
    );

    CREATE TABLE IF NOT EXISTS referrals (
      id SERIAL PRIMARY KEY,
      referrer_id BIGINT NOT NULL,
      referred_user_id BIGINT NOT NULL,
      invoice_id INTEGER NOT NULL UNIQUE,
      earned_sol DOUBLE PRECISION NOT NULL,
      created_at BIGINT DEFAULT (EXTRACT(EPOCH FROM NOW())::BIGINT)
    );
  `);
}

function hydrateStream(row) {
  if (!row) return null;
  return { ...row, streamKey: decrypt(row.stream_key_enc) };
}

async function isUserBanned(userId) {
  const { rows } = await pool.query('SELECT is_banned FROM users WHERE user_id = $1', [userId]);
  return Boolean(rows[0]?.is_banned);
}

async function upsertUser(userId, username = null) {
  await pool.query(
    `INSERT INTO users (user_id, username) VALUES ($1, $2)
     ON CONFLICT(user_id) DO UPDATE SET username = COALESCE(EXCLUDED.username, users.username)`,
    [userId, username]
  );
  const { rows } = await pool.query('SELECT * FROM users WHERE user_id = $1', [userId]);
  return rows[0];
}

async function bindReferrerIfNew(userId, referrerId) {
  if (userId === referrerId) return;
  await upsertUser(referrerId);
  await pool.query(
    `INSERT INTO users (user_id, referrer_id) VALUES ($1, $2)
     ON CONFLICT(user_id) DO UPDATE SET referrer_id = COALESCE(users.referrer_id, EXCLUDED.referrer_id)`,
    [userId, referrerId]
  );
}

async function setPayoutWallet(userId, wallet) {
  await pool.query('UPDATE users SET payout_wallet = $1 WHERE user_id = $2', [wallet, userId]);
}

async function getReferralStats(userId) {
  const user = await upsertUser(userId);
  const refCount = await pool.query('SELECT COUNT(*)::INT AS c FROM users WHERE referrer_id = $1', [userId]);
  const paidRow = await pool.query(
    'SELECT COUNT(*)::INT AS c, COALESCE(SUM(earned_sol), 0)::FLOAT AS total FROM referrals WHERE referrer_id = $1',
    [userId]
  );
  return {
    referredCount: refCount.rows[0].c,
    paidStreams: paidRow.rows[0].c,
    totalSolEarned: paidRow.rows[0].total,
    claimableSol: user.ref_balance_sol,
    payoutWallet: user.payout_wallet,
  };
}

async function creditReferral(referredUserId, invoiceId, amountSol, refPercent) {
  const { rows } = await pool.query('SELECT referrer_id FROM users WHERE user_id = $1', [referredUserId]);
  const referrerId = rows[0]?.referrer_id;
  if (!referrerId) return null;

  const commission = Number((amountSol * refPercent).toFixed(6));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO referrals (referrer_id, referred_user_id, invoice_id, earned_sol)
       VALUES ($1, $2, $3, $4) ON CONFLICT(invoice_id) DO NOTHING`,
      [referrerId, referredUserId, invoiceId, commission]
    );
    if (ins.rowCount > 0) {
      await client.query('UPDATE users SET ref_balance_sol = ref_balance_sol + $1 WHERE user_id = $2', [
        commission,
        referrerId,
      ]);
    }
    await client.query('COMMIT');
    return { referrerId, commission };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function clearClaimableReferral(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT ref_balance_sol FROM users WHERE user_id = $1 FOR UPDATE', [userId]);
    const amount = rows[0]?.ref_balance_sol || 0;
    await client.query('UPDATE users SET ref_balance_sol = 0 WHERE user_id = $1', [userId]);
    await client.query('COMMIT');
    return amount;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function restoreClaimableReferral(userId, amount) {
  await pool.query('UPDATE users SET ref_balance_sol = ref_balance_sol + $1 WHERE user_id = $2', [amount, userId]);
}

async function canClaimTrial(userId, ca) {
  const user = await upsertUser(userId);
  if (user.trial_used) return { allowed: false, reason: 'You have already used your 1-minute free trial.' };
  const caLock = await pool.query('SELECT ca FROM trial_locks WHERE ca = $1', [ca]);
  if (caLock.rowCount > 0) return { allowed: false, reason: 'A free trial was already claimed for this token CA.' };
  return { allowed: true };
}

async function markTrialClaimed(userId, ca) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE users SET trial_used = 1 WHERE user_id = $1', [userId]);
    await client.query('INSERT INTO trial_locks (ca, user_id) VALUES ($1, $2) ON CONFLICT(ca) DO NOTHING', [ca, userId]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function createStream({ userId, ca, tokenName, tokenSymbol, rtmpsUrl, streamKey, mediaPath, isTrial, durationSec }) {
  const { rows } = await pool.query(
    `INSERT INTO streams (user_id, ca, token_name, token_symbol, rtmps_url, stream_key_enc, media_path, is_trial, duration_sec, remaining_sec)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING *`,
    [userId, ca, tokenName, tokenSymbol, rtmpsUrl, encrypt(streamKey), mediaPath, isTrial ? 1 : 0, durationSec]
  );
  return hydrateStream(rows[0]);
}

async function getStreamById(id) {
  const { rows } = await pool.query('SELECT * FROM streams WHERE id = $1', [id]);
  return hydrateStream(rows[0]);
}

async function setStreamLive(id, durationSec) {
  const now = Math.floor(Date.now() / 1000);
  const { rows } = await pool.query(
    `UPDATE streams SET status = 'live', start_time = COALESCE(start_time, $1), end_time = $2, remaining_sec = $3
     WHERE id = $4 RETURNING *`,
    [now, now + durationSec, durationSec, id]
  );
  return hydrateStream(rows[0]);
}

async function pauseStream(id, remainingSec) {
  await pool.query('UPDATE streams SET status = $1, remaining_sec = $2 WHERE id = $3', [
    'paused',
    Math.max(0, remainingSec),
    id,
  ]);
}

async function endStream(id, status = 'ended') {
  await pool.query('UPDATE streams SET status = $1, remaining_sec = 0 WHERE id = $2', [status, id]);
}

async function updateStreamMedia(id, mediaPath) {
  await pool.query('UPDATE streams SET media_path = $1 WHERE id = $2', [mediaPath, id]);
}

async function updateStreamKey(id, streamKey) {
  await pool.query('UPDATE streams SET stream_key_enc = $1 WHERE id = $2', [encrypt(streamKey), id]);
}

async function extendStreamTime(id, extraSec) {
  const stream = await getStreamById(id);
  if (!stream) return null;
  const now = Math.floor(Date.now() / 1000);
  const baseEnd = stream.end_time && stream.end_time > now ? stream.end_time : now;
  const newEnd = baseEnd + extraSec;
  const { rows } = await pool.query(
    `UPDATE streams SET duration_sec = duration_sec + $1, remaining_sec = $2, end_time = $3, status = 'live'
     WHERE id = $4 RETURNING *`,
    [extraSec, newEnd - now, newEnd, id]
  );
  return hydrateStream(rows[0]);
}

async function getActiveStreamsForUser(userId) {
  const { rows } = await pool.query(
    `SELECT * FROM streams WHERE user_id = $1 AND status IN ('live', 'paused') ORDER BY id DESC`,
    [userId]
  );
  return rows;
}

async function getRecoverableStreams() {
  const now = Math.floor(Date.now() / 1000);
  const { rows } = await pool.query(`SELECT * FROM streams WHERE status = 'live' AND end_time > $1`, [now]);
  return rows.map(hydrateStream);
}

async function createInvoice({ userId, streamId, tierKey, amountSol, depositPubkey, depositPrivkeyBase58, expiresAt }) {
  const { rows } = await pool.query(
    `INSERT INTO invoices (user_id, stream_id, tier_key, amount_sol, deposit_pubkey, deposit_privkey_enc, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [userId, streamId, tierKey, amountSol, depositPubkey, encrypt(depositPrivkeyBase58), Math.floor(expiresAt / 1000)]
  );
  return rows[0];
}

async function getPendingInvoices() {
  const { rows } = await pool.query(`SELECT * FROM invoices WHERE status IN ('waiting', 'partial')`);
  return rows.map((inv) => ({ ...inv, depositPrivkey: decrypt(inv.deposit_privkey_enc) }));
}

async function getPendingInvoiceCount() {
  const { rows } = await pool.query(`SELECT COUNT(*)::INT AS c FROM invoices WHERE status IN ('waiting', 'partial')`);
  return rows[0].c;
}

async function getInvoiceForUser(id, userId) {
  const { rows } = await pool.query(
    'SELECT id, stream_id, tier_key, amount_sol, received_sol, status, swept FROM invoices WHERE id = $1 AND user_id = $2',
    [id, userId]
  );
  return rows[0] || null;
}

async function updateInvoicePartial(id, receivedSol) {
  await pool.query(`UPDATE invoices SET status = 'partial', received_sol = $1 WHERE id = $2`, [receivedSol, id]);
}

async function markInvoicePaid(id, receivedSol, txSig) {
  await pool.query(`UPDATE invoices SET status = 'paid', received_sol = $1, tx_sig = $2 WHERE id = $3`, [
    receivedSol,
    txSig,
    id,
  ]);
}

async function markInvoiceSwept(id) {
  await pool.query('UPDATE invoices SET swept = 1 WHERE id = $1', [id]);
}

async function markInvoiceExpired(id) {
  await pool.query(`UPDATE invoices SET status = 'expired' WHERE id = $1`, [id]);
}

async function getAdminStats() {
  const rev = await pool.query(
    `SELECT COALESCE(SUM(received_sol), 0)::FLOAT AS sol, COUNT(*)::INT AS count FROM invoices WHERE status = 'paid'`
  );
  const live = await pool.query(`SELECT COUNT(*)::INT AS c FROM streams WHERE status = 'live'`);
  const users = await pool.query('SELECT COUNT(*)::INT AS c FROM users');
  return {
    totalSol: rev.rows[0].sol,
    paidOrders: rev.rows[0].count,
    liveCount: live.rows[0].c,
    userCount: users.rows[0].c,
  };
}

async function setUserBan(userId, banned) {
  await pool.query('UPDATE users SET is_banned = $1 WHERE user_id = $2', [banned ? 1 : 0, userId]);
}

module.exports = {
  pool,
  initDb,
  isUserBanned,
  upsertUser,
  bindReferrerIfNew,
  setPayoutWallet,
  getReferralStats,
  creditReferral,
  clearClaimableReferral,
  restoreClaimableReferral,
  canClaimTrial,
  markTrialClaimed,
  createStream,
  getStreamById,
  setStreamLive,
  pauseStream,
  endStream,
  updateStreamMedia,
  updateStreamKey,
  extendStreamTime,
  getActiveStreamsForUser,
  getRecoverableStreams,
  createInvoice,
  getPendingInvoices,
  getPendingInvoiceCount,
  getInvoiceForUser,
  updateInvoicePartial,
  markInvoicePaid,
  markInvoiceSwept,
  markInvoiceExpired,
  getAdminStats,
  setUserBan,
};
