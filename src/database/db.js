const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { encrypt, decrypt } = require('../utils/crypto');

const storageDir = path.join(__dirname, '../../storage');
fs.mkdirSync(path.join(storageDir, 'uploads'), { recursive: true });
const db = new Database(path.join(storageDir, 'database.sqlite'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY,
    username TEXT,
    referrer_id INTEGER,
    payout_wallet TEXT,
    ref_balance_sol REAL DEFAULT 0,
    trial_used INTEGER DEFAULT 0,
    is_banned INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS trial_locks (
    ca TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    claimed_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS streams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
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
    start_time INTEGER,
    end_time INTEGER,
    created_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    stream_id INTEGER NOT NULL,
    tier_key TEXT NOT NULL,
    amount_sol REAL NOT NULL,
    received_sol REAL DEFAULT 0,
    deposit_pubkey TEXT NOT NULL UNIQUE,
    deposit_privkey_enc TEXT NOT NULL,
    status TEXT DEFAULT 'waiting',
    tx_sig TEXT UNIQUE,
    swept INTEGER DEFAULT 0,
    expires_at INTEGER NOT NULL,
    created_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS referrals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    referrer_id INTEGER NOT NULL,
    referred_user_id INTEGER NOT NULL,
    invoice_id INTEGER NOT NULL UNIQUE,
    earned_sol REAL NOT NULL,
    created_at INTEGER DEFAULT (unixepoch())
  );
`);

function upsertUser(userId, username = null) {
  db.prepare(`
    INSERT INTO users (user_id, username) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET username = COALESCE(excluded.username, users.username)
  `).run(userId, username);
  return db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
}

function bindReferrerIfNew(userId, referrerId) {
  if (userId === referrerId) return;
  upsertUser(referrerId);
  db.prepare(`
    INSERT INTO users (user_id, referrer_id) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET referrer_id = COALESCE(users.referrer_id, excluded.referrer_id)
  `).run(userId, referrerId);
}

function setPayoutWallet(userId, wallet) {
  db.prepare('UPDATE users SET payout_wallet = ? WHERE user_id = ?').run(wallet, userId);
}

function getReferralStats(userId) {
  const user = upsertUser(userId);
  const referredCount = db.prepare('SELECT COUNT(*) as c FROM users WHERE referrer_id = ?').get(userId).c;
  const paidRow = db.prepare('SELECT COUNT(*) as c, COALESCE(SUM(earned_sol), 0) as total FROM referrals WHERE referrer_id = ?').get(userId);
  return {
    referredCount,
    paidStreams: paidRow.c,
    totalSolEarned: paidRow.total,
    claimableSol: user.ref_balance_sol,
    payoutWallet: user.payout_wallet,
  };
}

function creditReferral(referredUserId, invoiceId, amountSol, refPercent) {
  const user = db.prepare('SELECT referrer_id FROM users WHERE user_id = ?').get(referredUserId);
  if (!user || !user.referrer_id) return null;
  const commission = Number((amountSol * refPercent).toFixed(6));
  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT OR IGNORE INTO referrals (referrer_id, referred_user_id, invoice_id, earned_sol)
      VALUES (?, ?, ?, ?)
    `).run(user.referrer_id, referredUserId, invoiceId, commission);
    if (info.changes > 0) {
      db.prepare('UPDATE users SET ref_balance_sol = ref_balance_sol + ? WHERE user_id = ?')
        .run(commission, user.referrer_id);
    }
  });
  tx();
  return { referrerId: user.referrer_id, commission };
}

function clearClaimableReferral(userId) {
  const user = upsertUser(userId);
  const amount = user.ref_balance_sol;
  db.prepare('UPDATE users SET ref_balance_sol = 0 WHERE user_id = ?').run(userId);
  return amount;
}

function restoreClaimableReferral(userId, amount) {
  db.prepare('UPDATE users SET ref_balance_sol = ref_balance_sol + ? WHERE user_id = ?').run(amount, userId);
}

function canClaimTrial(userId, ca) {
  const user = upsertUser(userId);
  if (user.trial_used) return { allowed: false, reason: 'You have already used your 1-minute free trial.' };
  if (db.prepare('SELECT ca FROM trial_locks WHERE ca = ?').get(ca)) {
    return { allowed: false, reason: 'A free trial was already claimed for this token CA.' };
  }
  return { allowed: true };
}

function markTrialClaimed(userId, ca) {
  db.transaction(() => {
    db.prepare('UPDATE users SET trial_used = 1 WHERE user_id = ?').run(userId);
    db.prepare('INSERT OR IGNORE INTO trial_locks (ca, user_id) VALUES (?, ?)').run(ca, userId);
  })();
}

function createStream({ userId, ca, tokenName, tokenSymbol, rtmpsUrl, streamKey, mediaPath, isTrial, durationSec }) {
  const info = db.prepare(`
    INSERT INTO streams (user_id, ca, token_name, token_symbol, rtmps_url, stream_key_enc, media_path, is_trial, duration_sec, remaining_sec)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId, ca, tokenName, tokenSymbol, rtmpsUrl, encrypt(streamKey), mediaPath, isTrial ? 1 : 0, durationSec, durationSec);
  return getStreamById(info.lastInsertRowid);
}

function getStreamById(id) {
  const row = db.prepare('SELECT * FROM streams WHERE id = ?').get(id);
  return row ? { ...row, streamKey: decrypt(row.stream_key_enc) } : null;
}

function setStreamLive(id, durationSec) {
  const now = Math.floor(Date.now() / 1000);
  db.prepare(`
    UPDATE streams SET status = 'live', start_time = COALESCE(start_time, ?), end_time = ?, remaining_sec = ?
    WHERE id = ?
  `).run(now, now + durationSec, durationSec, id);
  return getStreamById(id);
}

function pauseStream(id, remainingSec) {
  db.prepare(`UPDATE streams SET status = 'paused', remaining_sec = ? WHERE id = ?`).run(Math.max(0, remainingSec), id);
}

function endStream(id, status = 'ended') {
  db.prepare(`UPDATE streams SET status = ?, remaining_sec = 0 WHERE id = ?`).run(status, id);
}

function updateStreamMedia(id, mediaPath) {
  db.prepare('UPDATE streams SET media_path = ? WHERE id = ?').run(mediaPath, id);
}

function updateStreamKey(id, streamKey) {
  db.prepare('UPDATE streams SET stream_key_enc = ? WHERE id = ?').run(encrypt(streamKey), id);
}

function extendStreamTime(id, extraSec) {
  const stream = getStreamById(id);
  if (!stream) return null;
  const now = Math.floor(Date.now() / 1000);
  const baseEnd = stream.end_time && stream.end_time > now ? stream.end_time : now;
  const newEnd = baseEnd + extraSec;
  db.prepare(`
    UPDATE streams SET duration_sec = duration_sec + ?, remaining_sec = ?, end_time = ?, status = 'live'
    WHERE id = ?
  `).run(extraSec, newEnd - now, newEnd, id);
  return getStreamById(id);
}

function getActiveStreamsForUser(userId) {
  return db.prepare(`SELECT * FROM streams WHERE user_id = ? AND status IN ('live', 'paused') ORDER BY id DESC`).all(userId);
}

function getRecoverableStreams() {
  const now = Math.floor(Date.now() / 1000);
  return db.prepare(`SELECT * FROM streams WHERE status = 'live' AND end_time > ?`).all(now)
    .map((row) => ({ ...row, streamKey: decrypt(row.stream_key_enc) }));
}

function createInvoice({ userId, streamId, tierKey, amountSol, depositPubkey, depositPrivkeyBase58, expiresAt }) {
  const info = db.prepare(`
    INSERT INTO invoices (user_id, stream_id, tier_key, amount_sol, deposit_pubkey, deposit_privkey_enc, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(userId, streamId, tierKey, amountSol, depositPubkey, encrypt(depositPrivkeyBase58), Math.floor(expiresAt / 1000));
  return db.prepare('SELECT * FROM invoices WHERE id = ?').get(info.lastInsertRowid);
}

function getPendingInvoices() {
  return db.prepare(`SELECT * FROM invoices WHERE status IN ('waiting', 'partial')`).all()
    .map((inv) => ({ ...inv, depositPrivkey: decrypt(inv.deposit_privkey_enc) }));
}

function updateInvoicePartial(id, receivedSol) {
  db.prepare(`UPDATE invoices SET status = 'partial', received_sol = ? WHERE id = ?`).run(receivedSol, id);
}

function markInvoicePaid(id, receivedSol, txSig) {
  db.prepare(`UPDATE invoices SET status = 'paid', received_sol = ?, tx_sig = ? WHERE id = ?`).run(receivedSol, txSig, id);
}

function markInvoiceSwept(id) {
  db.prepare('UPDATE invoices SET swept = 1 WHERE id = ?').run(id);
}

function markInvoiceExpired(id) {
  db.prepare(`UPDATE invoices SET status = 'expired' WHERE id = ?`).run(id);
}

function getAdminStats() {
  const revenue = db.prepare(`SELECT COALESCE(SUM(received_sol), 0) as sol, COUNT(*) as count FROM invoices WHERE status = 'paid'`).get();
  const liveCount = db.prepare(`SELECT COUNT(*) as c FROM streams WHERE status = 'live'`).get().c;
  const userCount = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
  return { totalSol: revenue.sol, paidOrders: revenue.count, liveCount, userCount };
}

function setUserBan(userId, banned) {
  db.prepare('UPDATE users SET is_banned = ? WHERE user_id = ?').run(banned ? 1 : 0, userId);
}

module.exports = {
  db, upsertUser, bindReferrerIfNew, setPayoutWallet, getReferralStats, creditReferral,
  clearClaimableReferral, restoreClaimableReferral, canClaimTrial, markTrialClaimed,
  createStream, getStreamById, setStreamLive, pauseStream, endStream, updateStreamMedia,
  updateStreamKey, extendStreamTime, getActiveStreamsForUser, getRecoverableStreams,
  createInvoice, getPendingInvoices, updateInvoicePartial, markInvoicePaid,
  markInvoiceSwept, markInvoiceExpired, getAdminStats, setUserBan,
};
