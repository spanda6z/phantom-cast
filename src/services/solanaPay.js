const {
  Connection,
  Keypair,
  PublicKey,
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} = require('@solana/web3.js');
const bs58 = require('bs58');
const config = require('../config');
const db = require('../database/db');

class SolanaPayService {
  constructor(bot, streamManager) {
    this.bot = bot;
    this.streamManager = streamManager;
    this.connection = new Connection(config.SOLANA_RPC, 'confirmed');
    this.fallbackConnection = new Connection(config.SOLANA_RPC_FALLBACK, 'confirmed');
    this.treasuryPubkey = new PublicKey(config.TREASURY_WALLET);
    this.isPolling = false;
    this.pollTimer = null;
  }

  resolveTier(tierKey) {
    if (tierKey === 'extend_3h') {
      return { key: 'extend_3h', hours: 3, sol: config.PRICING_TIERS['3h'].sol };
    }
    return config.PRICING_TIERS[tierKey];
  }

  async createPaymentInvoice({ userId, streamId, tierKey }) {
    const tier = this.resolveTier(tierKey);
    if (!tier) throw new Error(`Unknown pricing tier: ${tierKey}`);
    const kp = Keypair.generate();
    return db.createInvoice({
      userId,
      streamId,
      tierKey,
      amountSol: tier.sol,
      depositPubkey: kp.publicKey.toBase58(),
      depositPrivkeyBase58: bs58.encode(kp.secretKey),
      expiresAt: Date.now() + config.INVOICE_TTL_MS,
    });
  }

  async getBalanceWithFallback(pubkey) {
    try {
      return await this.connection.getBalance(pubkey);
    } catch (_) {
      return this.fallbackConnection.getBalance(pubkey);
    }
  }

  async getSignaturesWithFallback(pubkey) {
    try {
      return await this.connection.getSignaturesForAddress(pubkey, { limit: 1 });
    } catch (_) {
      return this.fallbackConnection.getSignaturesForAddress(pubkey, { limit: 1 });
    }
  }

  startPoller() {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      this.checkAllPendingInvoices().catch((err) =>
        console.error('[SolanaPoller Error]:', err.message)
      );
    }, 5000);
  }

  stopPoller() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async checkAllPendingInvoices() {
    if (this.isPolling) return;
    this.isPolling = true;
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const pending = await db.getPendingInvoices();

      for (const inv of pending) {
        const pubkey = new PublicKey(inv.deposit_pubkey);
        const receivedSol = (await this.getBalanceWithFallback(pubkey)) / LAMPORTS_PER_SOL;

        if (receivedSol >= inv.amount_sol - 0.0001) {
          const sigs = await this.getSignaturesWithFallback(pubkey);
          const txSig = sigs[0]?.signature || `paid_${inv.id}_${Date.now()}`;
          await db.markInvoicePaid(inv.id, receivedSol, txSig);

          const ref = await db.creditReferral(
            inv.user_id,
            inv.id,
            inv.amount_sol,
            config.REFERRAL_PERCENT
          );
          if (ref) {
            this.bot.api
              .sendMessage(
                ref.referrerId,
                `💸 Earned **+${ref.commission.toFixed(3)} SOL** referral credit!`,
                { parse_mode: 'Markdown' }
              )
              .catch(() => {});
          }

          const stream = await db.getStreamById(inv.stream_id);
          if (stream) {
            if (inv.tier_key.startsWith('extend_')) {
              const hours = Number(inv.tier_key.replace('extend_', '').replace('h', '')) || 3;
              await db.extendStreamTime(inv.stream_id, hours * 3600);
              await this.bot.api
                .sendMessage(
                  inv.user_id,
                  `✅ Extended **$${stream.token_symbol}** by **+${hours}h**!`,
                  { parse_mode: 'Markdown' }
                )
                .catch(() => {});
            } else {
              await this.bot.api
                .sendMessage(
                  inv.user_id,
                  `✅ Payment confirmed (${inv.amount_sol} SOL). **PhantomCast** is now LIVE on **$${stream.token_symbol}**!`,
                  { parse_mode: 'Markdown' }
                )
                .catch(() => {});
            }
            await this.streamManager.startStream(inv.stream_id);
          }

          this.sweepToTreasury(inv).catch((e) =>
            console.error(`[Sweep Error #${inv.id}]:`, e.message)
          );
        } else if (receivedSol > 0 && receivedSol > inv.received_sol) {
          await db.updateInvoicePartial(inv.id, receivedSol);
          await this.bot.api
            .sendMessage(
              inv.user_id,
              `⚠️ Received ${receivedSol.toFixed(4)} / ${inv.amount_sol} SOL at \`${inv.deposit_pubkey}\`.`,
              { parse_mode: 'Markdown' }
            )
            .catch(() => {});
        } else if (nowSec > Number(inv.expires_at) && receivedSol === 0) {
          await db.markInvoiceExpired(inv.id);
        }
      }
    } finally {
      this.isPolling = false;
    }
  }

  async sweepToTreasury(inv) {
    const kp = Keypair.fromSecretKey(bs58.decode(inv.depositPrivkey));
    const balance = await this.getBalanceWithFallback(kp.publicKey);
    if (balance <= 5000) return;

    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: kp.publicKey,
        toPubkey: this.treasuryPubkey,
        lamports: balance - 5000,
      })
    );
    await sendAndConfirmTransaction(this.connection, tx, [kp]);
    await db.markInvoiceSwept(inv.id);
  }
}

module.exports = SolanaPayService;
