const fs = require('fs');
const path = require('path');
const { InlineKeyboard, InputFile } = require('grammy');

const BANNER_PATH = path.join(__dirname, '../../assets/welcome_banner.png');

function buildMainMenu() {
  return new InlineKeyboard()
    .text('🚀 Launch New Livestream', 'start_setup').row()
    .text('📊 My Active Streams', 'my_streams')
    .text('🎥 Content Modes', 'content_modes').row()
    .text('📖 How to Get RTMPS', 'rtmps_guide')
    .text('💰 Referral Program', 'referral_info');
}

function buildWelcomeCaption() {
  return (
    `🔴 **PHANTOMCAST — GO LIVE IN 60 SECONDS**\n\n` +
    `Cloud RTMPS broadcasting for Pump.fun token devs—no OBS, no camera, no 24/7 PC.\n\n` +
    `1️⃣ Paste CA & confirm token\n` +
    `2️⃣ Upload video/image loop (or use default)\n` +
    `3️⃣ Paste RTMPS URL & Stream Key\n` +
    `4️⃣ Claim 1-Min Trial or pick 3h–24h`
  );
}

async function sendMainMenu(ctx, isEdit = false) {
  const menu = buildMainMenu();
  const caption = buildWelcomeCaption();
  if (isEdit && ctx.callbackQuery?.message?.photo) {
    return ctx.editMessageCaption({ caption, parse_mode: 'Markdown', reply_markup: menu });
  }
  if (fs.existsSync(BANNER_PATH)) {
    return ctx.replyWithPhoto(new InputFile(BANNER_PATH), { caption, parse_mode: 'Markdown', reply_markup: menu });
  }
  return ctx.reply(caption, { parse_mode: 'Markdown', reply_markup: menu });
}

function registerInfoMenus(bot, sessions, db) {
  bot.callbackQuery('back_main', async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendMainMenu(ctx, true);
  });

  bot.callbackQuery('content_modes', async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard().text('🚀 Launch Setup', 'start_setup').row().text('⬅️ Back', 'back_main');
    await ctx.editMessageCaption({
      caption: '🎥 **Content Modes**\n• Custom MP4/MOV loop (up to 20MB)\n• Image + Audio loop\n• Default hype stream',
      parse_mode: 'Markdown',
      reply_markup: kb,
    });
  });

  bot.callbackQuery('rtmps_guide', async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard().text('🚀 Start Setup', 'start_setup').row().text('⬅️ Back', 'back_main');
    await ctx.editMessageCaption({
      caption: '📖 **RTMPS Setup**\n1. Open coin on Pump.fun with Dev Wallet\n2. Click Start Livestream -> RTMP / OBS\n3. Copy Server URL & Stream Key (never share keys)',
      parse_mode: 'Markdown',
      reply_markup: kb,
    });
  });

  bot.callbackQuery('referral_info', async (ctx) => {
    await ctx.answerCallbackQuery();
    const stats = await db.getReferralStats(ctx.from.id);
    const link = `https://t.me/${ctx.me.username}?start=ref_${ctx.from.id}`;
    const kb = new InlineKeyboard()
      .text('💳 Set Payout Wallet', 'set_ref_wallet')
      .text('💸 Claim SOL', 'claim_ref_sol').row()
      .text('⬅️ Back', 'back_main');
    await ctx.editMessageCaption({
      caption:
        `💰 **Referral Program (15%)**\n` +
        `Link: \`${link}\`\n` +
        `Claimable: **${stats.claimableSol.toFixed(3)} SOL**\n` +
        `Wallet: ${stats.payoutWallet ? `\`${stats.payoutWallet}\`` : 'Not set'}`,
      parse_mode: 'Markdown',
      reply_markup: kb,
    });
  });

  bot.callbackQuery('set_ref_wallet', async (ctx) => {
    await ctx.answerCallbackQuery();
    sessions.set(ctx.from.id, { step: 'AWAITING_REF_WALLET' });
    await ctx.reply('Paste your Solana payout wallet address:');
  });
}

module.exports = { buildMainMenu, buildWelcomeCaption, sendMainMenu, registerInfoMenus };
