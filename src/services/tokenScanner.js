const axios = require('axios');
const { PublicKey } = require('@solana/web3.js');

function isValidSolanaAddress(address) {
  try {
    new PublicKey(address);
    return true;
  } catch {
    return false;
  }
}

async function scanToken(ca) {
  if (!isValidSolanaAddress(ca)) {
    return { error: 'Invalid Solana Contract Address format.' };
  }
  try {
    const res = await axios.get(`https://frontend-api-v3.pump.fun/coins/${ca}`, {
      timeout: 5000,
      headers: { 'User-Agent': 'PhantomCast/1.0' },
    });
    if (res.data && res.data.name) {
      return {
        ca,
        name: res.data.name,
        symbol: res.data.symbol,
        mcap: res.data.usd_market_cap ? `$${Math.round(res.data.usd_market_cap).toLocaleString()}` : 'Pre-Bonding',
        creator: res.data.creator || 'Verified',
      };
    }
  } catch (_) {}
  try {
    const dex = await axios.get(`https://api.dexscreener.com/latest/dex/tokens/${ca}`, { timeout: 5000 });
    const pair = dex.data?.pairs?.[0];
    if (pair?.baseToken) {
      return {
        ca,
        name: pair.baseToken.name,
        symbol: pair.baseToken.symbol,
        mcap: pair.fdv ? `$${Math.round(pair.fdv).toLocaleString()}` : 'N/A',
        creator: 'On-Chain Verified',
      };
    }
  } catch (_) {}
  return { error: 'Token not found on Pump.fun or Solana DEXs.' };
}

module.exports = { scanToken, isValidSolanaAddress };
