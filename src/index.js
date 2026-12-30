const { Bot } = require('grammy');
const config = require('./config');
const db = require('./database/db');
const StreamManager = require('./services/streamManager');
const SolanaPayService = require('./services/solanaPay');
const { registerInfoMenus } = require('./bot/menus');
const { registerSetupFlow } = require('./bot/setupFlow');
const { registerCommands } = require('./bot/commands');

if (!config.BOT_TOKEN) throw new Error('BOT_TOKEN missing in .env');
if (!config.TREASURY_WALLET) throw new Error('TREASURY_WALLET missing in .env');

const bot = new Bot(config.BOT_TOKEN);
const sessions = new Map();

bot.use(async (ctx, next) => {
  const userId = ctx.from?.id;
  if (userId) {
    const row = db.db.prepare('SELECT is_banned FROM users WHERE user_id = ?').get(userId);
    if (row?.is_banned) return;
  }
  await next();
});

const streamManager = new StreamManager(bot);
const solanaPay = new SolanaPayService(bot, streamManager);

registerCommands(bot, sessions, streamManager, solanaPay);
registerInfoMenus(bot, sessions, db);
registerSetupFlow(bot, sessions, streamManager, solanaPay);

bot.catch((err) => console.error('[PhantomCast Bot Error]:', err.error || err));

streamManager.recoverAll();
solanaPay.startPoller();
bot.start();
console.log(`${config.BOT_NAME} is running...`);

const healthTimer = setInterval(() => {
  const pending = db.db.prepare(`SELECT COUNT(*) as c FROM invoices WHERE status IN ('waiting', 'partial')`).get().c;
  console.log(`[Health] active_workers=${streamManager.getActiveCount()} pending_invoices=${pending}`);
}, 5 * 60 * 1000);

function shutdown(signal) {
  console.log(`[PhantomCast] Received ${signal}, shutting down...`);
  clearInterval(healthTimer);
  solanaPay.stopPoller();
  streamManager.stopAllForShutdown();
  bot.stop();
  db.db.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
