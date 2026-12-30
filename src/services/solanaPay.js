const {
  Connection, Keypair, PublicKey, LAMPORTS_PER_SOL,
  SystemProgram, Transaction, sendAndConfirmTransaction,
} = require('@solana/web3.js');
const bs58 = require('bs58');
const config = require('../config');
const db = require('../database/db');

class SolanaPayService {
  constructor(bot, streamManager) {
    this.bot = bot;
    this.streamManager = streamManager;
    this.connection = new Connection(config.SOLANA_RPC, 'confirmed');
    this.treasuryPubkey = new PublicKey(config.TREASURY_WALLET);
    this.isPolling = false;
  }

  createPaymentInvoice({ userId, streamId, tierKey }) {
    const tier = config.PRICING_TIERS[tierKey];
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

  startPoller() {
    setInterval(() => this.checkAllPendingInvoices(), 5000);
  }

  async checkAllPendingInvoices() {
    if (this.isPolling) return;
    this.isPolling = true;
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      for (const inv of db.getPendingInvoices()) {
        const pubkey = new PublicKey(inv.deposit_pubkey);
        const receivedSol = (await this.connection.getBalance(pubkey)) / LAMPORTS_PER_SOL;
        if (receivedSol >= inv.amount_sol - 0.0001) {
          const sigs = await this.connection.getSignaturesForAddress(pubkey, { limit: 1 });
          db.markInvoicePaid(inv.id, receivedSol, sigs[0]?.signature || `paid_${inv.id}_${Date.now()}`);
          const ref = db.creditReferral(inv.user_id, inv.id, inv.amount_sol, config.REFERRAL_PERCENT);
          if (ref) {
            this.bot.api.sendMessage(ref.referrerId, `💸 Earned **+${ref.commission.toFixed(3)} SOL** referral credit!`, { parse_mode: 'Markdown' }).catch(() => {});
          }
          const stream = db.getStreamById(inv.stream_id);
          await this.bot.api.sendMessage(inv.user_id, `✅ Payment confirmed (${inv.amount_sol} SOL). **PhantomCast** is now LIVE on **$${stream.token_symbol}**!`, { parse_mode: 'Markdown' }).catch(() => {});
          this.streamManager.startStream(inv.stream_id);
          this.sweepToTreasury(inv).catch((e) => console.error(e.message));
        } else if (receivedSol > 0 && receivedSol > inv.received_sol) {
          db.updateInvoicePartial(inv.id, receivedSol);
          await this.bot.api.sendMessage(inv.user_id, `⚠️ Received ${receivedSol.toFixed(4)} / ${inv.amount_sol} SOL at \`${inv.deposit_pubkey}\`.`, { parse_mode: 'Markdown' }).catch(() => {});
        } else if (nowSec > inv.expires_at && receivedSol === 0) {
          db.markInvoiceExpired(inv.id);
        }
      }
    } finally {
      this.isPolling = false;
    }
  }

  async sweepToTreasury(inv) {
    const kp = Keypair.fromSecretKey(bs58.decode(inv.depositPrivkey));
    const balance = await this.connection.getBalance(kp.publicKey);
    if (balance <= 5000) return;
    const tx = new Transaction().add(SystemProgram.transfer({
      fromPubkey: kp.publicKey,
      toPubkey: this.treasuryPubkey,
      lamports: balance - 5000,
    }));
    await sendAndConfirmTransaction(this.connection, tx, [kp]);
    db.markInvoiceSwept(inv.id);
  }
}

module.exports = SolanaPayService;
