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
