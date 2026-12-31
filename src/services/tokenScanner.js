const axios = require('axios');
const { Connection, PublicKey } = require('@solana/web3.js');
const config = require('../config');

const connection = new Connection(config.SOLANA_RPC, 'confirmed');

function isValidSolanaAddress(address) {
  try {
    new PublicKey(address);
    return true;
  } catch {
    return false;
  }
}

async function scanSolanaToken(ca) {
  if (!isValidSolanaAddress(ca)) {
    return { error: 'Invalid Solana token contract address.' };
  }

  let account;
  try {
    account = await connection.getParsedAccountInfo(new PublicKey(ca));
  } catch (error) {
    return { error: 'Could not verify this Solana token on-chain. Please try again.' };
  }

  const parsed = account.value?.data;
  if (!parsed || typeof parsed !== 'object' || !['spl-token', 'spl-token-2022'].includes(parsed.program) || parsed.parsed?.type !== 'mint') {
    return { error: 'That address is not a recognised SPL or Token-2022 mint on Solana.' };
  }

  let pair = null;
  try {
    const response = await axios.get('https://api.dexscreener.com/token-pairs/v1/solana/' + ca, { timeout: 7000 });
    const pairs = Array.isArray(response.data) ? response.data : [];
    pair = pairs.sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0] || null;
  } catch (_) {
    // Token validation is on-chain; market metadata is optional.
  }

  const base = pair?.baseToken;
  const name = base?.name || 'Solana Token';
  const symbol = base?.symbol || (ca.slice(0, 4) + '…' + ca.slice(-4));
  const price = pair?.priceUsd ? '$' + Number(pair.priceUsd).toPrecision(4) : 'Unavailable';
  return {
    ca,
    name,
    symbol,
    mcap: pair?.marketCap ? '$' + Math.round(pair.marketCap).toLocaleString() : 'Unavailable',
    price,
    creator: 'Solana',
    status: pair?.dexId ? 'Listed on ' + pair.dexId : 'Solana token verified',
    platform: pair?.dexId || 'Solana',
    pairAddress: pair?.pairAddress || null,
  };
}

module.exports = { scanSolanaToken, scanPumpFunToken: scanSolanaToken, isValidSolanaAddress };
