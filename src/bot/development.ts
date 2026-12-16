import { setupBot } from './botSetup';
import { default as BotManager } from '../models/bot';
import createDebug from 'debug';
import setupDB from '../utils/db';
import { setupRedis } from '../utils/redis';
import { touchBot } from './services/onlineBotTracker';

const debug = createDebug('bot:dev');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runBot(token: string): Promise<void> {
  // api.telegram.org 的 TLS 连接在国内网络下会偶发被重置，
  // 启动失败时持续重试，直到网络恢复
  for (let attempt = 1; ; attempt++) {
    try {
      const bot = setupBot(token);
      const botInfo = await bot.api.getMe();
      debug('Bot Info:', botInfo);

      await bot.api.deleteWebhook();
      debug(`${botInfo.username} starting polling`);
      touchBot(token, 'polling');

      await bot.start({
        allowed_updates: [
          'message',
          'edited_message',
          'callback_query',
          'inline_query',
          'message_reaction',
          'message_reaction_count',
          'my_chat_member',
        ],
      });
      return;
    } catch (err: any) {
      const delay = Math.min(1000 * attempt, 15_000);
      console.error(
        `[bot:dev] 启动失败（第 ${attempt} 次）：${
          err?.message || err
        }，${delay}ms 后重试`,
      );
      await sleep(delay);
    }
  }
}

const development = async () => {
  await setupDB();
  await setupRedis();
  const activeBots = await BotManager.find({ token: process.env.BOT_TOKEN });

  for (const activeBot of activeBots) {
    debug('Bot 正在运行于开发模式');
    runBot(activeBot.token).catch((err) => {
      console.error('[bot:dev] 运行异常：', err?.message || err);
    });
  }
};

development().catch((err) => {
  console.error('[bot:dev] 启动失败：', err?.message || err);
});
