const { InlineKeyboard } = require('grammy');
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
const { sendMainMenu } = require('./menus');

function registerCommands(bot, sessions, streamManager, solanaPay) {
  bot.command('start', async (ctx) => {
    const userId = ctx.from.id;
    await db.upsertUser(userId, ctx.from.username || null);
    if (ctx.match?.startsWith('ref_')) {
      const refId = Number(ctx.match.replace('ref_', ''));
      if (refId && refId !== userId) await db.bindReferrerIfNew(userId, refId);
    }
    sessions.set(userId, { step: 'IDLE' });
    await sendMainMenu(ctx, false);
  });

  const renderMyStreams = async (ctx) => {
    const rows = await db.getActiveStreamsForUser(ctx.from.id);
    if (!rows.length) return ctx.reply('No active or paused streams.');
    const now = Math.floor(Date.now() / 1000);
    for (const s of rows) {
      const minsLeft = Math.max(0, Math.ceil(((Number(s.end_time) || now) - now) / 60));
      const kb = new InlineKeyboard()
        .text('🎬 Swap Media', `swap_media_${s.id}`)
        .text('🔑 Update Key', `update_key_${s.id}`).row()
        .text('➕ Extend 3h', `extend_3h_${s.id}`)
        .text('⏹ Stop', `stop_stream_${s.id}`);
      await ctx.reply(
        `Stream #${s.id} — **$${s.token_symbol}** (${s.status}, ~${minsLeft}m left)`,
        { parse_mode: 'Markdown', reply_markup: kb }
      );
    }
  };

  bot.command('mystreams', renderMyStreams);
  bot.callbackQuery('my_streams', async (ctx) => {
    await ctx.answerCallbackQuery();
    await renderMyStreams(ctx);
  });

  bot.callbackQuery(/^swap_media_(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    sessions.set(ctx.from.id, { step: 'AWAITING_SWAP_MEDIA', targetStreamId: Number(ctx.match[1]) });
    await ctx.reply('Upload the replacement MP4/MOV video or image+audio.');
  });

  bot.callbackQuery(/^update_key_(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    sessions.set(ctx.from.id, { step: 'AWAITING_SWAP_KEY', targetStreamId: Number(ctx.match[1]) });
    await ctx.reply('Paste the new RTMPS Stream Key:');
  });

  bot.callbackQuery(/^extend_3h_(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const stream = await db.getStreamById(Number(ctx.match[1]));
    if (!stream) return;
    const inv = await solanaPay.createPaymentInvoice({
      userId: ctx.from.id,
      streamId: stream.id,
      tierKey: 'extend_3h',
    });
    await ctx.reply(
      `Send **${inv.amount_sol} SOL** to \`${inv.deposit_pubkey}\` to add 3 hours.`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.callbackQuery(/^stop_stream_(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await streamManager.stopStream(Number(ctx.match[1]), 'ended');
    await ctx.reply('⏹ Stream stopped.');
  });

  bot.callbackQuery('claim_ref_sol', async (ctx) => {
    await ctx.answerCallbackQuery();
    const stats = await db.getReferralStats(ctx.from.id);
    if (!stats.payoutWallet) return ctx.reply('Set a payout wallet first.');
    if (stats.claimableSol < config.MIN_REF_WITHDRAW_SOL) {
      return ctx.reply(`Minimum withdrawal is ${config.MIN_REF_WITHDRAW_SOL} SOL.`);
    }
    const payoutKey = process.env.PAYOUT_WALLET_PRIVKEY_BASE58;
    if (!payoutKey) return ctx.reply('Hot payout wallet not configured on server.');

    const amount = await db.clearClaimableReferral(ctx.from.id);
    if (amount <= 0) return ctx.reply('No claimable referral balance.');

    try {
      const conn = new Connection(config.SOLANA_RPC, 'confirmed');
      const kp = Keypair.fromSecretKey(bs58.decode(payoutKey));
      const tx = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: kp.publicKey,
          toPubkey: new PublicKey(stats.payoutWallet),
          lamports: Math.floor(amount * LAMPORTS_PER_SOL),
        })
      );
      const sig = await sendAndConfirmTransaction(conn, tx, [kp]);
      await ctx.reply(`✅ Sent **${amount.toFixed(3)} SOL** — \`${sig}\``, { parse_mode: 'Markdown' });
    } catch (e) {
      await db.restoreClaimableReferral(ctx.from.id, amount);
      await ctx.reply(`❌ Payout failed: ${e.message}`);
    }
  });

  bot.command('invoice', async (ctx) => {
    const id = Number(ctx.match?.trim());
    if (!id) return ctx.reply('Usage: /invoice <id>');
    const inv = await db.getInvoiceForUser(id, ctx.from.id);
    if (!inv) return ctx.reply('Invoice not found.');
    await ctx.reply(
      `Invoice #${inv.id}: ${inv.status} | ${inv.received_sol}/${inv.amount_sol} SOL | tier=${inv.tier_key} | swept=${inv.swept ? 'yes' : 'no'}`
    );
  });

  bot.command('admin', async (ctx) => {
    if (!config.ADMIN_IDS.includes(ctx.from.id)) return;
    const stats = await db.getAdminStats();
    const pendingInv = await db.getPendingInvoiceCount();
    await ctx.reply(
      `🛡 **PhantomCast Admin**\n` +
      `• Paid Orders: ${stats.paidOrders}\n` +
      `• Total SOL: ${stats.totalSol.toFixed(2)}\n` +
      `• Live Streams: ${stats.liveCount} (workers: ${streamManager.getActiveCount()})\n` +
      `• Pending Invoices: ${pendingInv}\n` +
      `• Users: ${stats.userCount}`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.command('kill', async (ctx) => {
    if (!config.ADMIN_IDS.includes(ctx.from.id)) return;
    const id = Number(ctx.match?.trim());
    if (!id) return ctx.reply('Usage: /kill <streamId>');
    await streamManager.stopStream(id, 'killed');
    await ctx.reply(`Killed stream #${id}.`);
  });

  bot.command('ban', async (ctx) => {
    if (!config.ADMIN_IDS.includes(ctx.from.id)) return;
    const userId = Number(ctx.match?.trim());
    if (!userId) return ctx.reply('Usage: /ban <userId>');
    await db.setUserBan(userId, true);
    await ctx.reply(`Banned user ${userId}.`);
  });
}

module.exports = { registerCommands };
