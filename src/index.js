const { Bot } = require('grammy');
const config = require('./config');
const db = require('./database/db');
const StreamManager = require('./services/streamManager');
const SolanaPayService = require('./services/solanaPay');
const { registerInfoMenus } = require('./bot/menus');
const { registerSetupFlow } = require('./bot/setupFlow');
const { registerCommands } = require('./bot/commands');

if (!config.BOT_TOKEN) throw new Error('BOT_TOKEN missing in env');
if (!config.TREASURY_WALLET) throw new Error('TREASURY_WALLET missing in env');

const bot = new Bot(config.BOT_TOKEN);
const sessions = new Map();

bot.use(async (ctx, next) => {
  const userId = ctx.from?.id;
  if (userId && (await db.isUserBanned(userId))) return;
  await next();
});

const streamManager = new StreamManager(bot);
const solanaPay = new SolanaPayService(bot, streamManager);

registerCommands(bot, sessions, streamManager, solanaPay);
registerInfoMenus(bot, sessions, db);
registerSetupFlow(bot, sessions, streamManager, solanaPay);

bot.catch((err) => console.error('[PhantomCast Bot Error]:', err.error || err));

let healthTimer = null;

async function main() {
  await db.initDb();
  await streamManager.recoverAll();
  solanaPay.startPoller();
  bot.start();
  console.log(`${config.BOT_NAME} is running on Railway Postgres...`);

  healthTimer = setInterval(async () => {
    const pending = await db.getPendingInvoiceCount();
    console.log(`[Health] active_workers=${streamManager.getActiveCount()} pending_invoices=${pending}`);
  }, 5 * 60 * 1000);
}

async function shutdown(signal) {
  console.log(`[PhantomCast] Received ${signal}, shutting down...`);
  if (healthTimer) clearInterval(healthTimer);
  solanaPay.stopPoller();
  streamManager.stopAllForShutdown();
  await bot.stop();
  await db.pool.end();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((err) => {
  console.error('[Boot Error]:', err);
  process.exit(1);
});
