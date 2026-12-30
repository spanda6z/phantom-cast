const axios = require('axios');
const { Connection, PublicKey } = require('@solana/web3.js');
const config = require('../config');

const PUMP_PROGRAM_ID = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
const connection = new Connection(config.SOLANA_RPC, 'confirmed');

function isValidSolanaAddress(address) {
  try {
    new PublicKey(address);
    return true;
  } catch {
    return false;
  }
}

function deriveBondingCurvePda(mintAddress) {
  const mint = new PublicKey(mintAddress);
  const [bondingCurve] = PublicKey.findProgramAddressSync(
    [Buffer.from('bonding-curve'), mint.toBuffer()],
    PUMP_PROGRAM_ID
  );
  return bondingCurve;
}

async function hasPumpBondingCurve(ca) {
  try {
    const pda = deriveBondingCurvePda(ca);
    const info = await connection.getAccountInfo(pda);
    return Boolean(info && info.owner && info.owner.equals(PUMP_PROGRAM_ID));
  } catch {
    return false;
  }
}

async function scanPumpFunToken(ca) {
  if (!isValidSolanaAddress(ca)) {
    return { error: 'Invalid Solana Contract Address format.' };
  }

  let apiCoin = null;
  try {
    const res = await axios.get(`https://frontend-api-v3.pump.fun/coins/${ca}`, {
      timeout: 5000,
      headers: { 'User-Agent': 'PhantomCast/1.0', Accept: 'application/json' },
    });
    if (res.data && (res.data.mint === ca || res.data.name)) {
      apiCoin = res.data;
    }
  } catch (_) {
    // Pump.fun frontend API can block or rate-limit VPS IPs
  }

  const onChainPump = await hasPumpBondingCurve(ca);
  if (!apiCoin && !onChainPump) {
    return {
      error: 'Not a verified Pump.fun token. DexScreener and non-Pump.fun tokens are blocked.',
    };
  }

  const complete = Boolean(apiCoin?.complete);
  return {
    ca,
    name: apiCoin?.name || 'Pump.fun Token',
    symbol: apiCoin?.symbol || 'PUMP',
    mcap: apiCoin?.usd_market_cap
      ? `$${Math.round(apiCoin.usd_market_cap).toLocaleString()}`
      : complete
      ? 'Graduated (Pump.fun)'
      : 'Bonding Curve',
    creator: apiCoin?.creator || 'Pump.fun Verified',
    status: complete ? 'Graduated' : 'Bonding Curve',
    bondingCurve: deriveBondingCurvePda(ca).toBase58(),
  };
}

module.exports = { scanPumpFunToken, isValidSolanaAddress, deriveBondingCurvePda };
