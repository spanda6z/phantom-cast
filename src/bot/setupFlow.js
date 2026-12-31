const fs = require('fs');
const path = require('path');
const { InlineKeyboard } = require('grammy');
const config = require('../config');
const db = require('../database/db');
const { scanSolanaToken, isValidSolanaAddress } = require('../services/tokenScanner');
const { normalizeVideo, createImageAudioLoop } = require('../services/mediaProcessor');

const TMP_DIR = path.join(__dirname, '../../storage/uploads');

async function downloadTelegramFile(bot, fileId, ext) {
  const file = await bot.api.getFile(fileId);
  const url = `https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`;
  const localPath = path.join(TMP_DIR, `raw_${Date.now()}${ext}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Telegram file download failed (${res.status})`);
  fs.writeFileSync(localPath, Buffer.from(await res.arrayBuffer()));
  return localPath;
}

function registerSetupFlow(bot, sessions, streamManager, solanaPay) {
  const beginCaPrompt = async (ctx) => {
    sessions.set(ctx.from.id, { step: 'AWAITING_CA', mediaPath: config.DEFAULT_VIDEO_PATH });
    await ctx.reply('👇 Paste the Solana token contract address (CA) for the coin you want to stream:');
  };

  bot.callbackQuery('start_setup', async (ctx) => {
    await ctx.answerCallbackQuery();
    await beginCaPrompt(ctx);
  });

  bot.callbackQuery('reenter_ca', async (ctx) => {
    await ctx.answerCallbackQuery();
    await beginCaPrompt(ctx);
  });

  bot.callbackQuery('confirm_token', async (ctx) => {
    await ctx.answerCallbackQuery();
    const session = sessions.get(ctx.from.id);
    if (!session?.token) return;
    session.step = 'AWAITING_MEDIA';
    const kb = new InlineKeyboard().text('⏭ Use Default Hype Video', 'use_default_media');
    await ctx.editMessageText(
      `✅ Confirmed **$${session.token.symbol}** (${session.token.status}).\nUpload an MP4/MOV video, a JPG/PNG image (then MP3), or use the default loop:`,
      { parse_mode: 'Markdown', reply_markup: kb }
    );
  });

  bot.callbackQuery('use_default_media', async (ctx) => {
    await ctx.answerCallbackQuery();
    const session = sessions.get(ctx.from.id);
    if (!session) return;
    session.mediaPath = config.DEFAULT_VIDEO_PATH;
    session.step = 'AWAITING_RTMPS_URL';
    await ctx.editMessageText("Paste the destination platform's **RTMPS Server URL** (`rtmps://...`):", {
      parse_mode: 'Markdown',
    });
  });

  bot.on(['message:video', 'message:document', 'message:photo', 'message:audio'], async (ctx) => {
    const session = sessions.get(ctx.from.id);
    if (!session || (session.step !== 'AWAITING_MEDIA' && session.step !== 'AWAITING_SWAP_MEDIA')) {
      return;
    }
    const msg = ctx.message;
    try {
      if (msg.video || msg.document?.mime_type?.startsWith('video/')) {
        const file = msg.video || msg.document;
        if (file.file_size > config.MAX_UPLOAD_BYTES) return ctx.reply('Max file size is 20MB.');
        const raw = await downloadTelegramFile(bot, file.file_id, '.mp4');
        session.mediaPath = await normalizeVideo(raw, ctx.from.id);
      } else if (msg.photo) {
        const photo = msg.photo[msg.photo.length - 1];
        session.pendingImagePath = await downloadTelegramFile(bot, photo.file_id, '.jpg');
        return ctx.reply('Image saved. Now send an MP3/audio track to pair with it.');
      } else if (msg.audio && session.pendingImagePath) {
        const audioPath = await downloadTelegramFile(bot, msg.audio.file_id, '.mp3');
        session.mediaPath = await createImageAudioLoop(
          session.pendingImagePath,
          audioPath,
          ctx.from.id
        );
        delete session.pendingImagePath;
      } else {
        return;
      }

      if (session.step === 'AWAITING_SWAP_MEDIA' && session.targetStreamId) {
        await streamManager.swapMedia(session.targetStreamId, session.mediaPath);
        session.step = 'IDLE';
        delete session.targetStreamId;
        return ctx.reply('🔄 Stream media swapped live.');
      }

      session.step = 'AWAITING_RTMPS_URL';
      await ctx.reply("✅ Media ready. Paste the destination platform's **RTMPS Server URL**:", { parse_mode: 'Markdown' });
    } catch (err) {
      await ctx.reply(`Media processing failed: ${err.message}`);
    }
  });

  bot.callbackQuery('claim_trial', async (ctx) => {
    await ctx.answerCallbackQuery();
    const session = sessions.get(ctx.from.id);
    if (!session?.rtmpsUrl || !session?.streamKey) return ctx.reply('Start setup first via /start.');

    const check = await db.canClaimTrial(ctx.from.id, session.ca);
    if (!check.allowed) return ctx.reply(`⚠️ ${check.reason}`);

    await db.markTrialClaimed(ctx.from.id, session.ca);
    const stream = await db.createStream({
      userId: ctx.from.id,
      ca: session.ca,
      tokenName: session.token.name,
      tokenSymbol: session.token.symbol,
      rtmpsUrl: session.rtmpsUrl,
      streamKey: session.streamKey,
      mediaPath: session.mediaPath,
      isTrial: true,
      durationSec: config.TRIAL_DURATION_SEC,
    });
    await streamManager.startStream(stream.id);
    await ctx.reply('🎁 **1-Minute Trial Started** — check your livestream destination within 15 seconds.', {
      parse_mode: 'Markdown',
    });
  });

  bot.callbackQuery(/^buy_(3h|6h|12h|24h)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const tierKey = ctx.match[1];
    const tier = config.PRICING_TIERS[tierKey];
    const session = sessions.get(ctx.from.id);
    if (!session?.rtmpsUrl || !session?.streamKey) return ctx.reply('Start setup first via /start.');

    const stream = await db.createStream({
      userId: ctx.from.id,
      ca: session.ca,
      tokenName: session.token.name,
      tokenSymbol: session.token.symbol,
      rtmpsUrl: session.rtmpsUrl,
      streamKey: session.streamKey,
      mediaPath: session.mediaPath,
      isTrial: false,
      durationSec: tier.hours * 3600,
    });

    const inv = await solanaPay.createPaymentInvoice({
      userId: ctx.from.id,
      streamId: stream.id,
      tierKey,
    });

    await ctx.reply(
      `💳 **${tier.label}**\nSend **${inv.amount_sol} SOL** to:\n\`${inv.deposit_pubkey}\`\nInvoice #${inv.id} — expires in 15 minutes.`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.on('message:text', async (ctx, next) => {
    const text = ctx.message.text.trim();
    const session = sessions.get(ctx.from.id);
    if (!session || text.startsWith('/')) return next();

    if (session.step === 'AWAITING_REF_WALLET') {
      if (!isValidSolanaAddress(text)) return ctx.reply('Invalid Solana address.');
      await db.setPayoutWallet(ctx.from.id, text);
      session.step = 'IDLE';
      return ctx.reply('✅ Referral payout wallet updated.');
    }

    if (session.step === 'AWAITING_CA') {
      const token = await scanSolanaToken(text);
      if (token.error) return ctx.reply(`❌ ${token.error}`);
      session.ca = text;
      session.token = token;
      session.step = 'CONFIRMING_TOKEN';
      const kb = new InlineKeyboard()
        .text('✅ Confirm Token', 'confirm_token')
        .text('❌ Re-enter CA', 'reenter_ca');
      return ctx.reply(
        `🪙 **${token.name} ($${token.symbol})**\nStatus: ${token.status} | MCap: ${token.mcap}\nCA: \`${text}\``,
        { parse_mode: 'Markdown', reply_markup: kb }
      );
    }

    if (session.step === 'AWAITING_RTMPS_URL') {
      if (!text.startsWith('rtmp://') && !text.startsWith('rtmps://')) {
        return ctx.reply('URL must start with rtmp:// or rtmps://.');
      }
      session.rtmpsUrl = text;
      session.step = 'AWAITING_STREAM_KEY';
      return ctx.reply('Now paste your **Stream Key**:', { parse_mode: 'Markdown' });
    }

    if (session.step === 'AWAITING_STREAM_KEY') {
      session.streamKey = text;
      session.step = 'SELECTING_PLAN';
      const kb = new InlineKeyboard()
        .text('⏱ 3 Hours — 2 SOL', 'buy_3h').row()
        .text('⏱ 6 Hours — 4 SOL', 'buy_6h').row()
        .text('⏱ 12 Hours — 8 SOL', 'buy_12h').row()
        .text('⏱ 24 Hours — 15 SOL', 'buy_24h').row()
        .text('🎁 Claim 1 Minute Trial', 'claim_trial');
      return ctx.reply('Select a package or test with the 1-minute trial:', { reply_markup: kb });
    }

    if (session.step === 'AWAITING_SWAP_KEY' && session.targetStreamId) {
      await db.updateStreamKey(session.targetStreamId, text);
      await streamManager.startStream(session.targetStreamId);
      session.step = 'IDLE';
      delete session.targetStreamId;
      return ctx.reply('🔑 Key updated and stream resumed.');
    }

    return next();
  });
}

module.exports = { registerSetupFlow };
