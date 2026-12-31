'use strict';
const {Pool}=require('pg');
const {DATABASE_URL}=require('../config');
const pool=new Pool({connectionString:DATABASE_URL,ssl:/localhost|127\.0\.0\.1/.test(DATABASE_URL)?false:{rejectUnauthorized:false},max:10,idleTimeoutMillis:30000});
const q=(sql,args=[])=>pool.query(sql,args);
async function initDb(){
 await q(`CREATE TABLE IF NOT EXISTS users(telegram_id BIGINT PRIMARY KEY,username TEXT,referrer_id BIGINT,payout_wallet TEXT,claimable_sol DOUBLE PRECISION NOT NULL DEFAULT 0,banned BOOLEAN NOT NULL DEFAULT FALSE,created_at BIGINT NOT NULL)`);
 // Upgrade the earlier PhantomCast schema, which used users.user_id.
 await q("ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_id BIGINT");
 await q("ALTER TABLE users ADD COLUMN IF NOT EXISTS user_id BIGINT");
 await q("UPDATE users SET telegram_id=COALESCE(telegram_id,user_id), user_id=COALESCE(user_id,telegram_id)");
 await q("CREATE UNIQUE INDEX IF NOT EXISTS users_telegram_id_uidx ON users(telegram_id)");
 await q("ALTER TABLE users ADD COLUMN IF NOT EXISTS ref_balance_sol DOUBLE PRECISION DEFAULT 0");
 await q("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned INTEGER DEFAULT 0");
 await q("ALTER TABLE users ADD COLUMN IF NOT EXISTS claimable_sol DOUBLE PRECISION NOT NULL DEFAULT 0");
 await q("ALTER TABLE users ADD COLUMN IF NOT EXISTS banned BOOLEAN NOT NULL DEFAULT FALSE");
 await q("UPDATE users SET claimable_sol=COALESCE(NULLIF(claimable_sol,0),ref_balance_sol,0) WHERE TRUE");
 await q("UPDATE users SET banned=TRUE WHERE is_banned=1");
 await q(`CREATE TABLE IF NOT EXISTS streams(id SERIAL PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES users(telegram_id),ca TEXT NOT NULL,token_name TEXT,token_symbol TEXT,rtmps_url TEXT NOT NULL,stream_key_enc TEXT NOT NULL,media_path TEXT,is_trial BOOLEAN NOT NULL DEFAULT FALSE,status TEXT NOT NULL,start_time BIGINT NOT NULL,end_time BIGINT NOT NULL,expiry_warned BOOLEAN NOT NULL DEFAULT FALSE,created_at BIGINT NOT NULL)`);
 await q(`CREATE TABLE IF NOT EXISTS invoices(id SERIAL PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES users(telegram_id),stream_id INTEGER REFERENCES streams(id),tier_key TEXT NOT NULL,amount_sol DOUBLE PRECISION NOT NULL,received_sol DOUBLE PRECISION NOT NULL DEFAULT 0,deposit_pubkey TEXT UNIQUE NOT NULL,deposit_secret_enc TEXT NOT NULL,promo_code TEXT,bonus_sec INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'pending',swept BOOLEAN NOT NULL DEFAULT FALSE,expires_at BIGINT NOT NULL,created_at BIGINT NOT NULL)`);
 const migrations=[
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS token_name TEXT",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS token_symbol TEXT",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS rtmps_url TEXT",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS stream_key_enc TEXT",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS media_path TEXT",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS is_trial BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'paused'",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS start_time BIGINT NOT NULL DEFAULT 0",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS end_time BIGINT NOT NULL DEFAULT 0",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS expiry_warned BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE streams ADD COLUMN IF NOT EXISTS created_at BIGINT NOT NULL DEFAULT 0",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_privkey_enc TEXT",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS received_sol DOUBLE PRECISION NOT NULL DEFAULT 0",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_secret_enc TEXT",
  "UPDATE invoices SET deposit_secret_enc=COALESCE(deposit_secret_enc,deposit_privkey_enc) WHERE TRUE",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS promo_code TEXT",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS bonus_sec INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'",
  "UPDATE invoices SET status='pending' WHERE status='waiting'",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS swept BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS referral_credited BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS expires_at BIGINT NOT NULL DEFAULT 0",
  "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_at BIGINT NOT NULL DEFAULT 0",
  "DO $migration$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='streams' AND column_name='is_trial' AND data_type='integer') THEN ALTER TABLE streams ALTER COLUMN is_trial DROP DEFAULT; ALTER TABLE streams ALTER COLUMN is_trial TYPE BOOLEAN USING (is_trial<>0); ALTER TABLE streams ALTER COLUMN is_trial SET DEFAULT FALSE; END IF; END $migration$",
  "DO $migration$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='invoices' AND column_name='swept' AND data_type='integer') THEN ALTER TABLE invoices ALTER COLUMN swept DROP DEFAULT; ALTER TABLE invoices ALTER COLUMN swept TYPE BOOLEAN USING (swept<>0); ALTER TABLE invoices ALTER COLUMN swept SET DEFAULT FALSE; END IF; END $migration$"
 ];
 for(const sql of migrations) await q(sql);
 await q(`CREATE TABLE IF NOT EXISTS trial_claims(user_id BIGINT NOT NULL REFERENCES users(telegram_id),ca TEXT NOT NULL,PRIMARY KEY(user_id,ca))`);
 await q('CREATE UNIQUE INDEX IF NOT EXISTS trial_claims_user_uidx ON trial_claims(user_id)');
 await q('CREATE UNIQUE INDEX IF NOT EXISTS trial_claims_ca_uidx ON trial_claims(ca)');
 await q(`CREATE TABLE IF NOT EXISTS promo_codes(code TEXT PRIMARY KEY,discount_pct INTEGER NOT NULL DEFAULT 0,bonus_hours INTEGER NOT NULL DEFAULT 0,max_uses INTEGER,uses_count INTEGER NOT NULL DEFAULT 0,expires_at BIGINT,active BOOLEAN NOT NULL DEFAULT TRUE,created_at BIGINT NOT NULL)`);
 await q(`CREATE TABLE IF NOT EXISTS promo_redemptions(code TEXT REFERENCES promo_codes(code),user_id BIGINT REFERENCES users(telegram_id),invoice_id INTEGER REFERENCES invoices(id),redeemed_at BIGINT NOT NULL,PRIMARY KEY(code,user_id))`);
 await q('CREATE INDEX IF NOT EXISTS streams_status_end_idx ON streams(status,end_time)');
 await q('CREATE INDEX IF NOT EXISTS invoices_status_exp_idx ON invoices(status,expires_at)');
}
async function upsertUser(id,username){await q('INSERT INTO users(telegram_id,user_id,username,created_at) VALUES($1,$1,$2,$3) ON CONFLICT(telegram_id) DO UPDATE SET username=COALESCE(EXCLUDED.username,users.username)',[String(id),username||null,Math.floor(Date.now()/1000)]);}
async function bindReferrerIfNew(userId,referrerId){if(!referrerId||String(userId)===String(referrerId))return false;const r=await q('UPDATE users SET referrer_id=$2 WHERE telegram_id=$1 AND referrer_id IS NULL',[String(userId),String(referrerId)]);return r.rowCount===1;}
async function getUser(id){const r=await q('SELECT * FROM users WHERE telegram_id=$1',[String(id)]);return r.rows[0]||null;}
async function setPayoutWallet(id,w){await q('UPDATE users SET payout_wallet=$2 WHERE telegram_id=$1',[String(id),w]);}
async function creditReferralReward(invoiceId,userId,amountSol){const c=await pool.connect();try{await c.query('BEGIN');const inv=await c.query('SELECT referral_credited FROM invoices WHERE id=$1 FOR UPDATE',[invoiceId]);if(!inv.rowCount||inv.rows[0].referral_credited){await c.query('COMMIT');return false;}await c.query('UPDATE users SET claimable_sol=claimable_sol+$2 WHERE telegram_id=(SELECT referrer_id FROM users WHERE telegram_id=$1) AND referrer_id IS NOT NULL',[String(userId),Number(amountSol)*0.15]);await c.query('UPDATE invoices SET referral_credited=TRUE WHERE id=$1',[invoiceId]);await c.query('COMMIT');return true;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
async function clearClaimableReferral(id){const c=await pool.connect();try{await c.query('BEGIN');const r=await c.query('SELECT claimable_sol FROM users WHERE telegram_id=$1 FOR UPDATE',[String(id)]);const n=Number(r.rows[0]?.claimable_sol||0);if(n>0)await c.query('UPDATE users SET claimable_sol=0 WHERE telegram_id=$1',[String(id)]);await c.query('COMMIT');return n;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
async function restoreClaimableReferral(id,amount){await q('UPDATE users SET claimable_sol=claimable_sol+$2 WHERE telegram_id=$1',[String(id),Number(amount)]);}
async function canClaimTrial(id,ca){const r=await q('SELECT 1 FROM trial_claims WHERE user_id=$1 OR ca=$2',[String(id),ca]);return r.rowCount===0;}
async function markTrialClaimed(id,ca){try{await q('INSERT INTO trial_claims(user_id,ca) VALUES($1,$2)',[String(id),ca]);return true;}catch(e){if(e.code==='23505')return false;throw e;}}
async function validatePromoCode(code,userId){const r=await q(`SELECT p.* FROM promo_codes p WHERE p.code=$1 AND p.active=TRUE AND (p.expires_at IS NULL OR p.expires_at>$2) AND (p.max_uses IS NULL OR p.uses_count<p.max_uses) AND NOT EXISTS(SELECT 1 FROM promo_redemptions x WHERE x.code=p.code AND x.user_id=$3)`,[code.toUpperCase(),Math.floor(Date.now()/1000),String(userId)]);return r.rows[0]||null;}
async function recordPromoRedemption(code,userId,invoiceId){const c=await pool.connect();try{await c.query('BEGIN');const r=await c.query('UPDATE promo_codes SET uses_count=uses_count+1 WHERE code=$1 AND active=TRUE AND (max_uses IS NULL OR uses_count<max_uses) RETURNING code',[code]);if(!r.rowCount)throw new Error('Promo code no longer available');await c.query('INSERT INTO promo_redemptions(code,user_id,invoice_id,redeemed_at) VALUES($1,$2,$3,$4)',[code,String(userId),invoiceId,Math.floor(Date.now()/1000)]);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
async function createStream(s){const r=await q(`INSERT INTO streams(user_id,ca,token_name,token_symbol,rtmps_url,stream_key_enc,media_path,is_trial,status,start_time,end_time,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,[String(s.userId),s.ca,s.tokenName,s.tokenSymbol,s.rtmpsUrl,s.streamKeyEnc,s.mediaPath,s.isTrial,s.status,s.startTime,s.endTime,Math.floor(Date.now()/1000)]);return r.rows[0];}
async function getStream(id){const r=await q('SELECT * FROM streams WHERE id=$1',[id]);return r.rows[0]||null;}
async function listUserStreams(id){const r=await q("SELECT * FROM streams WHERE user_id=$1 AND status IN ('active','paused') ORDER BY id DESC",[String(id)]);return r.rows;}
async function updateStream(id,fields){const allowed={status:'status',endTime:'end_time',mediaPath:'media_path',streamKeyEnc:'stream_key_enc',expiryWarned:'expiry_warned'};const sets=[],args=[id];for(const [k,v] of Object.entries(fields)){if(allowed[k]){args.push(v);sets.push(allowed[k]+'=$'+args.length);}}if(sets.length)await q('UPDATE streams SET '+sets.join(',')+' WHERE id=$1',args);}
async function createInvoice(i){const r=await q(`INSERT INTO invoices(user_id,stream_id,tier_key,amount_sol,deposit_pubkey,deposit_secret_enc,promo_code,bonus_sec,expires_at,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,[String(i.userId),i.streamId,i.tierKey,i.amountSol,i.depositPubkey,i.depositSecretEnc,i.promoCode,i.bonusSec,i.expiresAt,Math.floor(Date.now()/1000)]);return r.rows[0];}
async function getInvoice(id){const r=await q('SELECT * FROM invoices WHERE id=$1',[id]);return r.rows[0]||null;}
async function updateInvoice(id,f){const allowed={receivedSol:'received_sol',status:'status',swept:'swept'};const a=[id],s=[];for(const[k,v]of Object.entries(f)){if(allowed[k]){a.push(v);s.push(allowed[k]+'=$'+a.length);}}if(s.length)await q('UPDATE invoices SET '+s.join(',')+' WHERE id=$1',a);}
async function getPendingInvoices(){const r=await q("SELECT * FROM invoices WHERE status IN ('pending','partial') OR (status='paid' AND swept=FALSE) ORDER BY id");return r.rows;}
async function getStreamsNeedingExpiryNudge(leadSec){const r=await q("SELECT * FROM streams WHERE status='active' AND expiry_warned=FALSE AND end_time>$1 AND end_time<=$2",[Math.floor(Date.now()/1000),Math.floor(Date.now()/1000)+leadSec]);return r.rows;}
async function markExpiryWarned(id){await updateStream(id,{expiryWarned:true});}
async function getAdminStats(){const r=await q(`SELECT (SELECT COUNT(*) FROM users) users,(SELECT COUNT(*) FROM streams WHERE status='active') active_streams,(SELECT COUNT(*) FROM invoices WHERE status='paid') paid_invoices,(SELECT COALESCE(SUM(amount_sol),0) FROM invoices WHERE status='paid') gross_sol`);return r.rows[0];}
async function getPendingInvoiceCount(){const r=await q("SELECT COUNT(*)::int n FROM invoices WHERE status IN ('pending','partial')");return r.rows[0].n;}
async function createPromo(p){await q('INSERT INTO promo_codes(code,discount_pct,bonus_hours,max_uses,expires_at,created_at) VALUES($1,$2,$3,$4,$5,$6)',[p.code.toUpperCase(),p.discountPct,p.bonusHours,p.maxUses,p.expiresAt,Math.floor(Date.now()/1000)]);}
async function getRefStats(id){const r=await q(`SELECT (SELECT COUNT(*) FROM users WHERE referrer_id=$1)::int referred,(SELECT COUNT(*) FROM invoices i JOIN users u ON u.telegram_id=i.user_id WHERE u.referrer_id=$1 AND i.status='paid')::int paid,(SELECT COALESCE(SUM(claimable_sol),0) FROM users WHERE telegram_id=$1) earned`,[String(id)]);return r.rows[0];}
async function close(){await pool.end();}
module.exports={pool,q,initDb,upsertUser,bindReferrerIfNew,getUser,setPayoutWallet,creditReferralReward,clearClaimableReferral,restoreClaimableReferral,canClaimTrial,markTrialClaimed,validatePromoCode,recordPromoRedemption,createStream,getStream,listUserStreams,updateStream,createInvoice,getInvoice,updateInvoice,getPendingInvoices,getStreamsNeedingExpiryNudge,markExpiryWarned,getAdminStats,getPendingInvoiceCount,createPromo,getRefStats,close};