'use strict';
const {Connection,Keypair,PublicKey,SystemProgram,Transaction,sendAndConfirmTransaction,LAMPORTS_PER_SOL}=require('@solana/web3.js');
const bs58=require('bs58'),cfg=require('../config'),db=require('../database/db'),{encryptSecret,decryptSecret}=require('./crypto');
const {startStream}=require('./streamManager');
const connection=new Connection(cfg.SOLANA_RPC,'confirmed');let polling=false;
function treasury(){return new PublicKey(cfg.TREASURY_PUBKEY);}
async function createPaymentInvoice({userId,streamId,tierKey,promoCode}){const tier=cfg.PRICING_TIERS[tierKey];if(!tier)throw new Error('Unknown pricing tier');let discount=0,bonus=0,code=null;if(promoCode){const p=await db.validatePromoCode(promoCode,userId);if(!p)throw new Error('Promo code invalid, expired, exhausted, or already used');discount=Math.min(90,Math.max(0,p.discount_pct));bonus=Math.max(0,Number(p.bonus_hours))*3600;code=p.code;}const amount=Math.max(0.05,Number((tier.sol*(1-discount/100)).toFixed(6)));const kp=Keypair.generate(),now=Math.floor(Date.now()/1000);return db.createInvoice({userId,streamId,tierKey,amountSol:amount,depositPubkey:kp.publicKey.toBase58(),depositSecretEnc:encryptSecret(bs58.encode(kp.secretKey)),promoCode:code,bonusSec:bonus,expiresAt:now+cfg.INVOICE_TTL_SEC});}
async function activate(inv){const s=await db.getStream(inv.stream_id);if(!s)return;if(s.status==='active'||s.status==='paused'){await db.updateStream(s.id,{endTime:Math.max(s.end_time,Math.floor(Date.now()/1000))+cfg.PRICING_TIERS[inv.tier_key].seconds+inv.bonus_sec,expiryWarned:false});}else{await db.updateStream(s.id,{status:'active',endTime:Math.floor(Date.now()/1000)+cfg.PRICING_TIERS[inv.tier_key].seconds+inv.bonus_sec});}await startStream(s.id);}
async function sweep(inv,balance){if(balance<=cfg.FEE_RESERVE_LAMPORTS)return false;let payer;if(cfg.PAYOUT_WALLET_PRIVKEY_BASE58){const raw=bs58.decode(cfg.PAYOUT_WALLET_PRIVKEY_BASE58);payer=Keypair.fromSecretKey(raw);}else return false;const secret=bs58.decode(decryptSecret(inv.deposit_secret_enc)),from=Keypair.fromSecretKey(secret);if(!payer.publicKey.equals(treasury()))throw new Error('PAYOUT_WALLET_PRIVKEY_BASE58 must match TREASURY_PUBKEY.');const amount=balance-cfg.FEE_RESERVE_LAMPORTS;const tx=new Transaction().add(SystemProgram.transfer({fromPubkey:from.publicKey,toPubkey:payer.publicKey,lamports:amount}));await sendAndConfirmTransaction(connection,tx,[from,payer],{commitment:'confirmed'});await db.updateInvoice(inv.id,{swept:true});return true;}
async function pollOnce(){if(polling)return;polling=true;try{for(const inv of await db.getPendingInvoices()){const now=Math.floor(Date.now()/1000);if(inv.status==='paid'){const stream=await db.getStream(inv.stream_id);if(stream&&stream.status==='pending')await activate(inv).catch(e=>console.error('Activation retry failed:',e.message));const bal=await connection.getBalance(new PublicKey(inv.deposit_pubkey),'confirmed');await sweep(inv,bal).catch(e=>console.error('Sweep retry failed:',e.message));continue;}const lamports=await connection.getBalance(new PublicKey(inv.deposit_pubkey),'confirmed');const received=lamports/LAMPORTS_PER_SOL;await db.updateInvoice(inv.id,{receivedSol:received});if(received+1e-9>=inv.amount_sol){await db.updateInvoice(inv.id,{status:'paid'});if(inv.promo_code)await db.recordPromoRedemption(inv.promo_code,inv.user_id,inv.id);await db.creditReferralReward(inv.user_id,inv.amount_sol);await activate(inv);await sweep(inv,lamports).catch(e=>console.error('Sweep failed; funds remain in invoice account:',e.message));try{const {bot}=require('../index');await bot.api.sendMessage(inv.user_id,`Payment confirmed: ${inv.amount_sol} SOL. Your stream time has been activated.`);}catch{}}else if(now>=inv.expires_at){await db.updateInvoice(inv.id,{status:received>0?'partial':'expired'});}}}catch(e){console.error('Payment poll failed:',e);}finally{polling=false;}}
async function withdrawReferral(userId,destination){
 if(!cfg.PAYOUT_WALLET_PRIVKEY_BASE58)throw new Error('PAYOUT_WALLET_PRIVKEY_BASE58 is not configured.');
 const wallet=new PublicKey(destination);
 const amount=await db.clearClaimableReferral(userId);
 if(amount<cfg.MIN_REF_WITHDRAW_SOL){await db.restoreClaimableReferral(userId,amount);throw new Error('Balance is below the minimum withdrawal.');}
 try{
  const signer=Keypair.fromSecretKey(bs58.decode(cfg.PAYOUT_WALLET_PRIVKEY_BASE58));
  if(!signer.publicKey.equals(treasury()))throw new Error('PAYOUT_WALLET_PRIVKEY_BASE58 must match TREASURY_PUBKEY.');
  const lamports=Math.floor(amount*LAMPORTS_PER_SOL);
  const balance=await connection.getBalance(signer.publicKey,'confirmed');
  if(balance<lamports+cfg.FEE_RESERVE_LAMPORTS)throw new Error('Treasury wallet has insufficient SOL for this payout.');
  const tx=new Transaction().add(SystemProgram.transfer({fromPubkey:signer.publicKey,toPubkey:wallet,lamports}));
  const signature=await sendAndConfirmTransaction(connection,tx,[signer],{commitment:'confirmed'});
  return {amount:lamports/LAMPORTS_PER_SOL,signature};
 }catch(e){await db.restoreClaimableReferral(userId,amount);throw e;}
}
module.exports={createPaymentInvoice,pollOnce,withdrawReferral,connection};