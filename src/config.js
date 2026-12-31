'use strict';
require('dotenv').config();
const required = ['BOT_TOKEN','DATABASE_URL','ENCRYPTION_KEY','SOLANA_RPC'];
const TREASURY_PUBKEY = process.env.TREASURY_PUBKEY || process.env.TREASURY_WALLET;
if (!TREASURY_PUBKEY) throw new Error('Missing required environment variable: TREASURY_PUBKEY (or TREASURY_WALLET)');
for (const k of required) if (!process.env[k]) throw new Error(`Missing required environment variable: ${k}`);
const { PublicKey } = require('@solana/web3.js');
new PublicKey(TREASURY_PUBKEY);
if (Buffer.byteLength(process.env.ENCRYPTION_KEY) < 16) throw new Error('ENCRYPTION_KEY must contain at least 16 bytes of entropy');
const ADMIN_IDS = new Set((process.env.ADMIN_IDS || '').split(',').map(x=>x.trim()).filter(Boolean));
module.exports = {
 BOT_TOKEN: process.env.BOT_TOKEN, DATABASE_URL: process.env.DATABASE_URL,
 ENCRYPTION_KEY: process.env.ENCRYPTION_KEY, SOLANA_RPC: process.env.SOLANA_RPC,
 SOLANA_RPC_FALLBACK: process.env.SOLANA_RPC_FALLBACK || 'https://api.mainnet-beta.solana.com',
 TREASURY_PUBKEY,
 PAYOUT_WALLET_PRIVKEY_BASE58: process.env.PAYOUT_WALLET_PRIVKEY_BASE58 || '',
 ADMIN_IDS, MIN_REF_WITHDRAW_SOL: Number(process.env.MIN_REF_WITHDRAW_SOL || 0.1),
 DOCUMENTARY_URL: process.env.DOCUMENTARY_URL || '',
 MAX_UPLOAD_BYTES: 20*1024*1024, TRIAL_DURATION_SEC: 60, INVOICE_TTL_SEC: 900,
 REFERRAL_RATE: 0.15, FEE_RESERVE_LAMPORTS: 10000,
 PRICING_TIERS: { '3h': {label:'3h',seconds:10800,sol:2}, '6h':{label:'6h',seconds:21600,sol:4}, '12h':{label:'12h',seconds:43200,sol:8}, '24h':{label:'24h',seconds:86400,sol:15}, extend_3h:{label:'Extend 3h',seconds:10800,sol:2} },
 UPLOAD_DIR: 'storage/uploads', DEFAULT_MEDIA: 'assets/default_hype.mp4'
};