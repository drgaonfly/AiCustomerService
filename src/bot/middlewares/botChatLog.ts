import { Bot, Middleware } from 'grammy';
import createDebug from 'debug';
import BotChatMessage from '../../models/botChatMessage';
import BotModel from '../../models/bot';
import { MyContext } from '../types';

const debug = createDebug('bot:chatlog');

const botChatLogEnabledCache = new Map<string, boolean>();

export function setBotChatLogEnabledCache(token: string, enabled: boolean) {
  const key = String(token || '').trim();
  if (!key) return;
  botChatLogEnabledCache.set(key, enabled !== false);
}

async function isBotChatLogEnabledByToken(token: string): Promise<boolean> {
  const key = String(token || '').trim();
  if (!key) return true;
  if (botChatLogEnabledCache.has(key)) {
    return botChatLogEnabledCache.get(key) !== false;
  }
  try {
    const bot: any = await BotModel.findOne({ token: key })
      .select('chatLogEnabled')
      .lean();
    const enabled = bot ? bot.chatLogEnabled !== false : true;
    botChatLogEnabledCache.set(key, enabled);
    return enabled;
  } catch {
    return true;
  }
}

export interface LogBotChatInput {
  bot?: any;
  botUser?: any;
  telegramUserId: string;
  userName?: string;
  firstName?: string;
  lastName?: string;
  botName?: string;
  botUserName?: string;
  direction: 'user' | 'bot';
  kind?: string;
  content: string;
}

export async function logBotChat(input: LogBotChatInput): Promise<void> {
  try {
    const content = String(input.content ?? '').trim();
    const telegramUserId = String(input.telegramUserId ?? '').trim();
    if (!content || !telegramUserId) return;
    await BotChatMessage.create({
      ...(input.bot ? { bot: input.bot } : {}),
      ...(input.botUser ? { botUser: input.botUser } : {}),
      telegramUserId,
      userName: input.userName || undefined,
      firstName: input.firstName || undefined,
      lastName: input.lastName || undefined,
      botName: input.botName || undefined,
      botUserName: input.botUserName || undefined,
      direction: input.direction,
      kind: input.kind || 'text',
      content: content.slice(0, 3000),
    });
  } catch (err: any) {
    debug('写入聊天记录失败: %s', err?.message || err);
  }
}

function stripTags(text: string): string {
  return text.replace(/<[^>]+>/g, '');
}

const botChatLogMiddleware: Middleware<MyContext> = async (ctx, next) => {
  try {
    const logEnabled = ctx.currentBot?.chatLogEnabled !== false;
    setBotChatLogEnabledCache(ctx.api.token || '', logEnabled);
    const msg = ctx.message;
    if (logEnabled && ctx.chat?.type === 'private' && ctx.from && msg) {
      let content = '';
      let kind = 'text';
      if (typeof msg.text === 'string' && msg.text.trim()) {
        content = msg.text.trim();
        kind = content.startsWith('/') ? 'command' : 'text';
      } else if (typeof msg.caption === 'string' && msg.caption.trim()) {
        content = msg.caption.trim();
        kind = (msg as any).photo
          ? 'photo'
          : (msg as any).video
            ? 'video'
            : 'media';
      } else if ((msg as any).photo?.length) {
        content = '[图片]';
        kind = 'photo';
      } else if ((msg as any).video) {
        content = '[视频]';
        kind = 'video';
      } else if ((msg as any).animation) {
        content = '[动图]';
        kind = 'media';
      } else if ((msg as any).voice || (msg as any).audio) {
        content = '[语音]';
        kind = 'media';
      } else if ((msg as any).document) {
        content = '[文件]';
        kind = 'media';
      } else if ((msg as any).sticker) {
        content = '[贴纸]';
        kind = 'media';
      } else if ((msg as any).location) {
        content = '[位置]';
        kind = 'media';
      }
      if (content) {
        void logBotChat({
          bot: ctx.currentBot?._id,
          botUser: ctx.currentBotUser?._id,
          telegramUserId: String(ctx.from.id),
          userName: ctx.from.username,
          firstName: ctx.from.first_name,
          lastName: ctx.from.last_name,
          botName: ctx.currentBot?.botName,
          botUserName: ctx.currentBot?.userName,
          direction: 'user',
          kind,
          content,
        });
      }
    }
  } catch (err: any) {
    debug('记录用户消息失败: %s', err?.message || err);
  }
  await next();
};

const SEND_METHODS = new Set([
  'sendMessage',
  'sendPhoto',
  'sendVideo',
  'sendAnimation',
  'sendDocument',
  'sendAudio',
  'sendVoice',
  'sendMediaGroup',
  'sendSticker',
]);

function extractOutgoing(
  method: string,
  payload: any,
): { content: string; kind: string } | null {
  if (method === 'sendMediaGroup' && Array.isArray(payload?.media)) {
    const firstWithCaption = payload.media.find((m: any) => m?.caption);
    const first = firstWithCaption || payload.media[0];
    const rawCaption = first?.caption ? String(first.caption) : '';
    const hasVideo = payload.media.some((m: any) => m?.type === 'video');
    const placeholder = `[${hasVideo ? '视频/图片' : '图片'} x${
      payload.media.length
    }]`;
    const content = rawCaption ? stripTags(rawCaption) : placeholder;
    if (!content.trim()) return null;
    return {
      content,
      kind: rawCaption && /编号\s*T?\d+/i.test(content) ? 'card' : 'media',
    };
  }
  if (method === 'sendMessage') {
    const content = String(payload?.text ?? '').trim();
    if (!content) return null;
    return { content, kind: 'text' };
  }
  const rawCaption = payload?.caption ? String(payload.caption) : '';
  const kind =
    method === 'sendPhoto'
      ? 'photo'
      : method === 'sendVideo'
        ? 'video'
        : 'media';
  const placeholder = `[${
    kind === 'photo' ? '图片' : kind === 'video' ? '视频' : '媒体'
  }]`;
  const content = rawCaption ? stripTags(rawCaption) : placeholder;
  if (!content.trim()) return null;
  return { content, kind };
}

export function attachOutgoingChatLogger(bot: Bot<any>): void {
  bot.api.config.use(async (prev, method, payload, signal) => {
    const result = await prev(method, payload, signal);
    try {
      if (SEND_METHODS.has(method) && payload && typeof payload === 'object') {
        const chatId = (payload as any).chat_id;
        if (chatId !== undefined && Number(chatId) > 0) {
          const botToken = String(
            (bot as any)?.token || (bot as any)?.api?.token || '',
          );
          const logEnabled = await isBotChatLogEnabledByToken(botToken);
          const extracted = logEnabled
            ? extractOutgoing(method, payload as any)
            : null;
          if (extracted) {
            const info: any = (bot as any).botInfo || {};
            void logBotChat({
              telegramUserId: String(chatId),
              botName: info.first_name || undefined,
              botUserName: info.username || undefined,
              direction: 'bot',
              kind: extracted.kind,
              content: extracted.content,
            });
          }
        }
      }
    } catch (err: any) {
      debug('记录机器人消息失败: %s', err?.message || err);
    }
    return result;
  });
}

export default botChatLogMiddleware;
