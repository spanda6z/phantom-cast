'use strict';
const { PublicKey, Connection }=require('@solana/web3.js');
const { SOLANA_RPC, SOLANA_RPC_FALLBACK }=require('../config');
const rpcUrls=[...new Set([SOLANA_RPC,SOLANA_RPC_FALLBACK].filter(Boolean))];
async function getMintInfo(mint){let lastError;for(const url of rpcUrls){try{return await new Connection(url,'confirmed').getParsedAccountInfo(new PublicKey(mint),'confirmed');}catch(e){lastError=e;}}const status=String(lastError?.message||'').match(/\b(401|403)\b/)?.[1];if(status)throw new Error(`Solana RPC returned HTTP ${status} Unauthorized/Forbidden. Check SOLANA_RPC credentials or configure SOLANA_RPC_FALLBACK.`);throw new Error(`Could not reach Solana RPC: ${lastError?.message||'unknown error'}`);}
async function scanPumpFunToken(input) {
 let mint; try { mint=new PublicKey(String(input).trim()).toBase58(); } catch { throw new Error('That is not a valid Solana mint address.'); }
 const info=await getMintInfo(mint);
 if(!info.value || !info.value.owner.equals(new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')) && !info.value.owner.equals(new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'))) throw new Error('Mint is not an SPL Token or Token-2022 mint.');
 const urls=[`https://frontend-api-v3.pump.fun/coins-v2/${mint}`,`https://frontend-api-v3.pump.fun/coins/${mint}?sync=true`,`https://api.dexscreener.com/latest/dex/tokens/${mint}`];
 let coin=null, pairs=[];
 for(let i=0;i<urls.length;i++){ try { const res=await fetch(urls[i],{headers:{accept:'application/json'},signal:AbortSignal.timeout(10000)}); if(!res.ok) continue; const j=await res.json(); if(i<2 && j && !Array.isArray(j) && String(j.mint||j.address||'')===mint) coin=j; if(i===2) pairs=Array.isArray(j.pairs)?j.pairs:[]; } catch {} }
 if(!coin && !pairs.some(p=>p.chainId==='solana' && ['pumpfun','pump.fun'].includes(String(p.dexId||'').toLowerCase()))) throw new Error('This mint could not be verified as a Pump.fun token. Pump.fun metadata and DexScreener did not return a matching mint.');
 const pair=pairs.filter(p=>p.chainId==='solana').sort((a,b)=>(Number(b.liquidity?.usd)||0)-(Number(a.liquidity?.usd)||0))[0];
 const migrated=Boolean(pair && pair.dexId && !String(pair.dexId).toLowerCase().includes('pump'));
 return {mint,name:coin?.name||pair?.baseToken?.name||'Solana Token',symbol:coin?.symbol||pair?.baseToken?.symbol||'TOKEN',status:migrated?'migrated':'bonding_curve',mcap:Number(coin?.usd_market_cap||pair?.marketCap||pair?.fdv||0)};
}
module.exports={scanPumpFunToken};