'use strict';
const { PublicKey, Connection }=require('@solana/web3.js');
const { SOLANA_RPC }=require('../config');
const connection=new Connection(SOLANA_RPC,'confirmed');
async function scanPumpFunToken(input) {
 let mint; try { mint=new PublicKey(String(input).trim()).toBase58(); } catch { throw new Error('That is not a valid Solana mint address.'); }
 const info=await connection.getParsedAccountInfo(new PublicKey(mint),'confirmed');
 if(!info.value || !info.value.owner.equals(new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')) && !info.value.owner.equals(new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'))) throw new Error('Mint is not an SPL Token or Token-2022 mint.');
 const urls=[`https://frontend-api-v3.pump.fun/coins/${mint}`,`https://api.dexscreener.com/latest/dex/tokens/${mint}`];
 let coin=null, pairs=[];
 for(let i=0;i<urls.length;i++){ try { const res=await fetch(urls[i],{signal:AbortSignal.timeout(8000)}); if(!res.ok) continue; const j=await res.json(); if(i===0 && j && (j.mint===mint || j.address===mint)) coin=j; if(i===1) pairs=j.pairs||[]; } catch {} }
 if(!coin && !pairs.some(p=>String(p.dexId||'').toLowerCase()==='pumpfun')) throw new Error('This mint could not be verified as a Pump.fun token.');
 const pair=pairs.filter(p=>p.chainId==='solana').sort((a,b)=>(Number(b.liquidity?.usd)||0)-(Number(a.liquidity?.usd)||0))[0];
 const migrated=Boolean(pair && pair.dexId && !String(pair.dexId).toLowerCase().includes('pump'));
 return {mint,name:coin?.name||pair?.baseToken?.name||'Solana Token',symbol:coin?.symbol||pair?.baseToken?.symbol||'TOKEN',status:migrated?'migrated':'bonding_curve',mcap:Number(coin?.usd_market_cap||pair?.marketCap||pair?.fdv||0)};
}
module.exports={scanPumpFunToken};