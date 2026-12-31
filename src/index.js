'use strict';
const fs=require('fs/promises');
const {Bot}=require('grammy'),cfg=require('./config'),db=require('./database/db');
const {register}=require('./bot/commands'),{setup}=require('./bot/setupFlow');
const {recoverActiveStreams,sweepExpiredStreams,notifyExpiringStreams}=require('./services/streamManager');
const {pollOnce}=require('./services/solanaPay');
const bot=new Bot(cfg.BOT_TOKEN);module.exports={bot};
async function main(){await fs.mkdir(cfg.UPLOAD_DIR,{recursive:true});await db.initDb();bot.catch(err=>console.error('Telegram handler error:',err.error));register(bot);await setup(bot);await recoverActiveStreams();setInterval(()=>pollOnce().catch(console.error),15000).unref();setInterval(async()=>{await sweepExpiredStreams();await notifyExpiringStreams();},30000).unref();await bot.start({onStart:info=>console.log('PhantomCast bot started as @'+info.username)});}
main().catch(e=>{console.error('Fatal startup error:',e);process.exit(1);});
process.on('SIGTERM',async()=>{await bot.stop();await db.close();process.exit(0);});