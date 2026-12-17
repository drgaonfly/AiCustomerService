import { Composer, InlineKeyboard } from 'grammy';
import { MyContext } from '../../../types';
import { startClientAndGetSession } from '../../../services/gramClient';
import { isTopicSubscriptionActive } from '../../../middlewares/checkTopicSubscription';
import { htmlToTelegramHtml } from '../../../../utils/handleHtmlToTelegramHtml';
import { replaceVariables } from '../conversations/editMessage';
import { getSupportUrl } from '../../../../services/supportService';
import createDebug from 'debug';

const startCommand = new Composer<MyContext>();

const debug = createDebug('bot:start');

const MAX_CAPTION_LENGTH = 1024;

async function sendStartContent(
  ctx: MyContext,
  message: string,
  keyboard: InlineKeyboard,
  medias: any[],
  extra: Record<string, any> = {},
) {
  const captionFits = message.length <= MAX_CAPTION_LENGTH;
  let mediaSent = false;

  for (const media of medias || []) {
    try {
      const source = media.fileId || media.url;
      if (!source) continue;
      const options: Record<string, any> = { ...extra };
      if (!mediaSent && captionFits) {
        options.caption = message;
        options.reply_markup = keyboard;
      }
      if (media.type === 'photo') {
        await ctx.replyWithPhoto(source, options);
      } else if (media.type === 'video') {
        await ctx.replyWithVideo(source, options);
      } else if (media.type === 'document') {
        await ctx.replyWithDocument(source, options);
      } else {
        continue;
      }
      mediaSent = true;
    } catch (err: any) {
      debug('Failed to send media:', err.message);
    }
  }

  if (!mediaSent || !captionFits) {
    await ctx.reply(message, { ...extra, reply_markup: keyboard });
  }
}

// 开始命令处理
startCommand.command('start', async (ctx) => {
  debug('start');
  const bot = ctx.currentBot;

  const botSession = bot.session;

  debug('------------------session------------------');
  if (!botSession) {
    const session = await startClientAndGetSession(bot.token);
    debug('session', session);
    bot.session = session as any;
    await bot.save();
  }

  debug(ctx.chat);

  // 判断是否在群组中
  if (ctx.chat.type !== 'private') {
    // 检查机器人是否可以读取所有群组消息
    if (!ctx.me.can_read_all_group_messages) {
      await ctx.reply(
        '请关闭机器人隐私模式，否则无法正常工作。\n设置方法：联系 @BotFather，发送 /setprivacy，选择机器人，选择 Disable',
      );
      debug('需要关闭机器人隐私模式');
    }

    return;
  }

  const supportUrl = await getSupportUrl(
    (ctx.currentBot as any)?.supportUsername,
  );

  // Owner start：直接返回配置菜单
  if (ctx.currentBot?.owner?.toString() === String(ctx.currentBotUser._id)) {
    // 群组话题模式订阅暂时下线
    // const topicEnabled =
    //   (ctx.currentBot.isTopicModeEnabled ?? false) &&
    //   isTopicSubscriptionActive(
    //     ctx.currentBot,
    //     undefined,
    //     ctx.currentProxyUser,
    //   );
    const ownerKeyboard = new InlineKeyboard();
    if (process.env.WEBHOOK_URL) {
      ownerKeyboard.webApp(
        '🔎 地区查询',
        `${process.env.WEBHOOK_URL}/mini-app/huiyan.html?botId=${ctx.currentBot._id}`,
      );
    }
    // ownerKeyboard
    //   .row()
    //   .text(
    //     topicEnabled ? '群组话题模式通信✅' : '群组话题模式通信❌',
    //     'subscribe',
    //   );
    if (supportUrl) {
      ownerKeyboard.row().url('💬 联系客服', supportUrl);
    }

    await sendStartContent(
      ctx,
      replaceVariables(
        ctx.currentBot.message || 'No config of Start Message',
        ctx,
      ),
      ownerKeyboard,
      ctx.currentBot.medias,
      { parse_mode: 'HTML' },
    );
    return;
  }

  // 普通用户 start：广告位 + 启动信息

  // 广告位：仅向订阅未激活的用户发送
  const isSubscribed = isTopicSubscriptionActive(
    ctx.currentBot,
    undefined,
    ctx.currentProxyUser,
  );
  if (ctx.currentProxyUser?.advertisement && !isSubscribed) {
    const adText = htmlToTelegramHtml(ctx.currentProxyUser.advertisement);
    if (adText) {
      await ctx.reply(adText, { parse_mode: 'HTML' });
    }
  }

  // 地区查询入口（普通用户）：Mini App 展示，账号登录由用户在页面内完成
  const keyboard = new InlineKeyboard();
  if (process.env.WEBHOOK_URL) {
    keyboard
      .row()
      .webApp(
        '🔎 地区查询',
        `${process.env.WEBHOOK_URL}/mini-app/huiyan.html?botId=${ctx.currentBot._id}`,
      );
  }
  if (supportUrl) {
    keyboard.row().url('💬 联系客服', supportUrl);
  }

  // 替换消息中的变量
  const message = replaceVariables(ctx.currentBot.message || '找老师', ctx);

  // 发送媒体 + 文本 + 按钮（媒体存在时文本作为 caption 附在第一条媒体上）
  await sendStartContent(ctx, message, keyboard, ctx.currentBot.medias || []);
});

export default startCommand;
