require('dotenv').config();

module.exports = {
  BOT_NAME: 'PhantomCast',
  BOT_TOKEN: process.env.BOT_TOKEN,
  SOLANA_RPC: process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com',
  SOLANA_RPC_FALLBACK: process.env.SOLANA_RPC_FALLBACK || 'https://api.mainnet-beta.solana.com',
  TREASURY_WALLET: process.env.TREASURY_WALLET,
  ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
  DEFAULT_VIDEO_PATH: process.env.DEFAULT_VIDEO_PATH || './assets/default_hype.mp4',
  ADMIN_IDS: (process.env.ADMIN_IDS || '')
    .split(',')
    .map((id) => Number(id.trim()))
    .filter(Boolean),
  PRICING_TIERS: {
    '3h': { key: '3h', hours: 3, sol: 2, label: '3 Hours — 2 SOL' },
    '6h': { key: '6h', hours: 6, sol: 4, label: '6 Hours — 4 SOL' },
    '12h': { key: '12h', hours: 12, sol: 8, label: '12 Hours — 8 SOL' },
    '24h': { key: '24h', hours: 24, sol: 15, label: '24 Hours — 15 SOL' },
  },
  TRIAL_DURATION_SEC: 60,
  INVOICE_TTL_MS: 15 * 60 * 1000,
  REFERRAL_PERCENT: 0.15,
  MIN_REF_WITHDRAW_SOL: 0.1,
  MAX_UPLOAD_BYTES: 20 * 1024 * 1024,
};
