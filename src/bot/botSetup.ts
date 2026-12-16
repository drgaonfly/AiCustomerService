import { Bot, GrammyError, HttpError, session } from 'grammy';
import userComposer from './commands/user';
import errorHandler from './middlewares/errorHandler';
import botResolver from './middlewares/botResolver';
import botUserResolver from './middlewares/botUserResolver';
import groupResolver from './middlewares/groupResolver';
import { privateCommandsList } from './commandsList';
import { SocksProxyAgent } from 'socks-proxy-agent';
import botUserConfigResolver from './middlewares/botUserConfigResolver';
import { MyContext } from './types'; // 引入你的 MyContext 类型
import { hydrateFiles } from '@grammyjs/files';
import { RedisAdapter } from '@grammyjs/storage-redis';
import { redis } from '../utils/redis';
import { conversations } from '@grammyjs/conversations';
import proxyResolver from './middlewares/proxyResolver';
// AI 客服相关中间件暂时下线
// import logger from './middlewares/logger';
// import topicSetupComposer from './middlewares/topicSetup';
// import { handleReactionUpdate } from './middlewares/reactionRelay';
import managedBotHandler from './middlewares/managedBotHandler';
import aiReply from './middlewares/aiReply';
import botChatLogMiddleware, {
  attachOutgoingChatLogger,
} from './middlewares/botChatLog';
import createDebug from 'debug';

const log = createDebug('bot:setup');

export const printWebhookInfo = async (bot: Bot) => {
  const info = await bot.api.getWebhookInfo();
  const debug = createDebug('bot:webhook');
  debug(`webhook info`);
  debug(info);
  return info;
};

// grammY 默认 500s 才中断一次 API 调用，卡住的中间件链会在后台一直挂着，
// 后续消息以并行链跑同一段逻辑（话题映射此时还没落库），导致重复建话题。
const API_TIMEOUT_SECONDS = 60;

export const setupBot = (token: string) => {
  const storage = new RedisAdapter({
    instance: redis,
    ttl: 3600,
    autoParseDates: true,
  });
  const SOCKS_PROXY_URL = process.env.SOCKS_PROXY_URL; // SOCKS 代理 URL，例如 'socks5://username:password@host:port'

  // 定义 bot 变量
  let bot: Bot<MyContext>;

  if (SOCKS_PROXY_URL) {
    // 创建 SOCKS 代理代理
    const socksAgent = new SocksProxyAgent(process.env.SOCKS_PROXY_URL);

    // 使用代理初始化 Bot
    bot = new Bot<MyContext>(token, {
      client: {
        timeoutSeconds: API_TIMEOUT_SECONDS,
        baseFetchConfig: {
          agent: socksAgent,
          compress: true,
        },
      },
    });

    log('Bot 正在使用 SOCKS 代理：', SOCKS_PROXY_URL);
  } else {
    // 未设置代理，正常初始化 Bot
    bot = new Bot<MyContext>(token, {
      client: { timeoutSeconds: API_TIMEOUT_SECONDS },
    });
    log('Bot 未使用代理。');
  }

  // 使用 session 中间件
  bot.use(session({ initial: () => ({}), storage }));

  // message_reaction update 里没有 ctx.from / ctx.message / ctx.chat，
  // 必须在所有业务中间件之前拦截，否则 botResolver/botUserResolver 会崩溃。
  // AI 客服（反应转发）暂时下线
  // bot.on('message_reaction', async (ctx) => {
  //   await handleReactionUpdate(token, ctx.update);
  // });
  // 需要确保所有中间件都用 MyContext 类型
  bot.use(conversations());
  bot.use(botResolver);
  bot.use(proxyResolver);
  bot.use(botUserResolver);
  bot.use(botUserConfigResolver);
  bot.use(groupResolver);
  bot.use(errorHandler);
  bot.use(botChatLogMiddleware);
  // AI 客服（消息转发 / 话题 / 自动回复）暂时下线
  // bot.use(logger);
  // bot.use(topicSetupComposer.middleware());
  bot.use(userComposer.middleware());
  bot.use(aiReply);
  // bot.use(adminComposer.middleware());

  // @ts-ignore - managed_bot is a new update type (grammy 1.45.1+)
  bot.on('managed_bot', managedBotHandler);

  bot.callbackQuery('close', async (ctx) => {
    log('用户点击了按钮: close');
    await ctx.conversation.exitAll();
    // 删除原消息
    await ctx.deleteMessage();
    // 可选：发送反馈提示（客户端显示短暂提示）
    await ctx.answerCallbackQuery({ text: '消息已删除' });
  });

  bot.on('callback_query:data', async (ctx) => {
    log('callback_query:data');
    const data = ctx.callbackQuery?.data;
    log(`用户点击了按钮: ${data}`);
    await ctx.answerCallbackQuery(`您点击了按钮: ${data}`);
  });

  bot.catch((err) => {
    const ctx = err.ctx;
    console.error(`Error while handling update ${ctx.update.update_id}:`);
    const e = err.error;
    if (e instanceof GrammyError) {
      console.error('Error in request:', e.description);
    } else if (e instanceof HttpError) {
      console.error('Could not contact Telegram:', e);
    } else {
      console.error('Unknown error:', e);
    }
  });

  (async () => {
    try {
      // 私聊命令（start）
      await bot.api.setMyCommands(privateCommandsList, {
        scope: { type: 'all_private_chats' },
      });
      // 群组话题命令随 AI 客服暂时下线
      // await bot.api.setMyCommands(groupCommandsList, {
      //   scope: { type: 'all_group_chats' },
      // });
      log('命令已按场景分别设置（私聊 / 群组）');
    } catch (error) {
      log('设置命令时发生错误:', error);
    }
  })();

  bot.api.config.use(hydrateFiles(token));
  attachOutgoingChatLogger(bot);

  return bot;
};
