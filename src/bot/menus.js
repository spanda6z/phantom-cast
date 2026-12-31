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
  return '🔴 **PHANTOMCAST CLOUD STREAMER — GO LIVE IN 60 SECONDS**\\n\\n' +
    'Stream any Solana coin from supported livestream platforms—not just Pump.fun. No OBS, camera, or PC running 24/7.\\n\\n' +
    '⚡ **WHAT YOU GET**\\n' +
    '• Launch streams for any valid Solana token mint\\n' +
    '• Custom video, image + audio, or live chart media\\n' +
    '• Cloud RTMPS broadcasting with reconnect protection\\n' +
    '• 1-minute free trial before paying\\n\\n' +
    '📋 **HOW IT WORKS**\\n' +
    '1️⃣ Enter your Solana token contract address (CA)\\n' +
    '2️⃣ Upload media or choose a supported chart mode\\n' +
    '3️⃣ Paste the destination platform RTMPS URL and stream key\\n' +
    '4️⃣ Claim your free trial or choose a 3h–24h package\\n\\n' +
    '👇 Launch a stream or manage your active sessions below.';
}

async function editMenuMessage(ctx, caption, menu) {
  if (ctx.callbackQuery?.message?.photo?.length) {
    return ctx.editMessageCaption({ caption, parse_mode: 'Markdown', reply_markup: menu });
  }
  return ctx.editMessageText(caption, { parse_mode: 'Markdown', reply_markup: menu });
}

async function sendMainMenu(ctx, isEdit = false) {
  const menu = buildMainMenu();
  const caption = buildWelcomeCaption();
  if (isEdit && ctx.callbackQuery?.message) return editMenuMessage(ctx, caption, menu);
  if (fs.existsSync(BANNER_PATH)) {
    try {
      return await ctx.replyWithPhoto(new InputFile(BANNER_PATH), { caption, parse_mode: 'Markdown', reply_markup: menu });
    } catch (error) {
      console.error('[PhantomCast] Welcome banner could not be sent; falling back to text:', error.message);
    }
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
    const kb = new InlineKeyboard()
      .text('🚀 Launch With Custom Media', 'start_setup').row()
      .text('📈 Launch With Live Chart', 'start_chart_setup').row()
      .text('⬅️ Back to Main Menu', 'back_main');
    const caption = '🎥 **SUPPORTED STREAM CONTENT MODES**\\n\\n' +
      'Choose what plays on your livestream after the destination platform connects.\\n\\n' +
      '1️⃣ **Custom Video Loop (.MP4 / .MOV)**\\nUpload a promo video, meme edit, or teaser (up to 20MB). PhantomCast normalizes and loops supported video files.\\n\\n' +
      '2️⃣ **Image + Audio Loop (.JPG / .PNG + .MP3)**\\nPair your token logo or banner with a background track.\\n\\n' +
      '3️⃣ **Live Chart + Music Mode**\\nUse a supported public chart page or chart stream source with background music. Availability depends on the chart provider and stream destination.\\n\\n' +
      '💡 Swap media or change modes during a session from **My Active Streams** when supported.';
    await editMenuMessage(ctx, caption, kb);
  });

  bot.callbackQuery('rtmps_guide', async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard().text('🚀 Launch New Livestream', 'start_setup').row().text('⬅️ Back to Main Menu', 'back_main');
    await editMenuMessage(ctx, '📖 **HOW TO GET YOUR RTMPS DETAILS**\\n\\n' +
      '1️⃣ Open your coin or livestream dashboard on the platform where you want to broadcast.\\n' +
      '2️⃣ Find its **Live**, **Streaming**, or **RTMP / OBS** settings.\\n' +
      '3️⃣ Copy the RTMPS Server URL and Stream Key.\\n' +
      '4️⃣ Paste both into PhantomCast during setup.\\n\\n' +
      'PhantomCast is not limited to Pump.fun. The destination platform must provide an RTMP/RTMPS ingest URL and stream key. Keep your stream key private.', kb);
  });

  bot.callbackQuery('referral_info', async (ctx) => {
    await ctx.answerCallbackQuery();
    const stats = await db.getReferralStats(ctx.from.id);
    const link = 'https://t.me/' + ctx.me.username + '?start=ref_' + ctx.from.id;
    const kb = new InlineKeyboard()
      .text('💳 Set / Update Payout Wallet', 'set_ref_wallet').row()
      .url('📤 Share Referral Link', 'https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent('Earn 15% in SOL with PhantomCast. Share this link: ' + link)).row()
      .text('⬅️ Back to Main Menu', 'back_main');
    const caption = '💰 **PARTNER & CALLER REFERRAL PROGRAM**\\n\\n' +
      'Know developers launching Solana coins? Earn **15% in SOL** on every paid livestream package they purchase through your link.\\n\\n' +
      '━━━━━━━━━━━━━━━━━━━━━━\\n' +
      '📊 **YOUR REFERRAL STATS**\\n' +
      '• **Your Link:** ' + link + '\\n' +
      '• **Total Referred Devs:** ' + stats.referredCount + '\\n' +
      '• **Total Paid Streams:** ' + stats.paidStreams + '\\n' +
      '• **Total SOL Earned:** ' + stats.totalSolEarned.toFixed(2) + ' SOL\\n' +
      '• **Claimable Balance:** ' + stats.claimableSol.toFixed(3) + ' SOL\\n' +
      '━━━━━━━━━━━━━━━━━━━━━━\\n' +
      '💸 **PAYOUT RATES PER STREAM**\\n' +
      '• 3h Package (2 SOL) ➔ **0.30 SOL**\\n' +
      '• 6h Package (4 SOL) ➔ **0.60 SOL**\\n' +
      '• 12h Package (8 SOL) ➔ **1.20 SOL**\\n' +
      '• 24h Package (15 SOL) ➔ **2.25 SOL**\\n\\n' +
      'Set your Solana payout wallet to receive referral earnings. Claimable rewards can be withdrawn once the minimum payout is reached.';
    await editMenuMessage(ctx, caption, kb);
  });

  bot.callbackQuery('set_ref_wallet', async (ctx) => {
    await ctx.answerCallbackQuery();
    sessions.set(ctx.from.id, { step: 'AWAITING_REF_WALLET' });
    await ctx.reply('Paste your Solana payout wallet address:');
  });
}

module.exports = { buildMainMenu, buildWelcomeCaption, sendMainMenu, registerInfoMenus };
