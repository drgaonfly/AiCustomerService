import { Request, Response } from 'express';
import crypto from 'crypto';
import multer from 'multer';
import FormData from 'form-data';
import fetch from 'node-fetch';
import Bot from '../models/bot';
import BotUser from '../models/botUser';
import AiConfig from '../models/aiConfig';
import BotChatMessage from '../models/botChatMessage';
import PrivateKnowledge from '../models/privateKnowledge';
import { fetchTelegramUserAvatar } from '../services/telegramAvatarService';
import { setBotChatLogEnabledCache } from '../bot/middlewares/botChatLog';
import { formatBasePrice, toSupportUrl } from '../services/supportService';
import createDebug from 'debug';

const debug = createDebug('mini-app');
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

// ─────────────────────────────────────────────────────────────
// Telegram initData 验证
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
// ─────────────────────────────────────────────────────────────
function verifyInitData(
  initData: string,
  botToken: string,
): Record<string, string> | null {
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;

    params.delete('hash');

    // 按字母排序后拼成 data_check_string
    const checkString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(botToken)
      .digest();

    const expectedHash = crypto
      .createHmac('sha256', new Uint8Array(secretKey))
      .update(checkString)
      .digest('hex');

    if (expectedHash !== hash) return null;

    // 返回解析后的数据
    const result: Record<string, string> = {};
    params.forEach((v, k) => {
      result[k] = v;
    });
    return result;
  } catch {
    return null;
  }
}

export async function verifyBotOwner(
  initDataRaw: unknown,
  botIdRaw: unknown,
): Promise<boolean> {
  const initData = typeof initDataRaw === 'string' ? initDataRaw : '';
  const botId = typeof botIdRaw === 'string' ? botIdRaw.trim() : '';
  if (!initData || !botId) return false;
  try {
    const bot = await Bot.findById(botId).select('token owner').lean();
    if (!bot) return false;
    const data = verifyInitData(initData, bot.token);
    if (!data) return false;
    const telegramUserId = JSON.parse(data.user || '{}').id;
    const ownerBotUser = await BotUser.findById(bot.owner).lean();
    return Boolean(
      ownerBotUser && String(ownerBotUser.id) === String(telegramUserId),
    );
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────
// GET /api/mini-app/config
// Header: x-init-data: <Telegram initData>
// Header: x-bot-id: <bot MongoDB _id>
// ─────────────────────────────────────────────────────────────
export const getConfig = async (req: Request, res: Response) => {
  const initData = req.headers['x-init-data'] as string;
  const botId = req.headers['x-bot-id'] as string;

  if (!initData || !botId) {
    return res.status(400).json({ message: '缺少必要参数' });
  }

  const bot = await Bot.findById(botId)
    .select(
      'token message medias buttons autoReplies owner supportUsername chatLogEnabled',
    )
    .lean();
  if (!bot) return res.status(404).json({ message: '机器人不存在' });

  // 用 bot 自己的 token 验证 initData
  const data = verifyInitData(initData, bot.token);
  if (!data) return res.status(401).json({ message: 'initData 验证失败' });

  // 验证发起者是 bot 的 owner
  const telegramUserId = JSON.parse(data.user || '{}').id;
  const ownerBotUser = await BotUser.findById(bot.owner).lean();
  if (!ownerBotUser || String(ownerBotUser.id) !== String(telegramUserId)) {
    return res.status(403).json({ message: '无权限' });
  }

  debug('getConfig botId=%s userId=%s', botId, telegramUserId);

  return res.json({
    message: bot.message || '',
    medias: bot.medias || [],
    buttons: bot.buttons || [],
    autoReplies: bot.autoReplies || [],
    supportUsername: bot.supportUsername || '',
    chatLogEnabled: bot.chatLogEnabled !== false,
  });
};

// ─────────────────────────────────────────────────────────────
// POST /api/mini-app/config
// ─────────────────────────────────────────────────────────────
export const saveConfig = async (req: Request, res: Response) => {
  const initData = req.headers['x-init-data'] as string;
  const botId = req.headers['x-bot-id'] as string;

  if (!initData || !botId) {
    return res.status(400).json({ message: '缺少必要参数' });
  }

  const bot = await Bot.findById(botId).select('token owner').lean();
  if (!bot) return res.status(404).json({ message: '机器人不存在' });

  const data = verifyInitData(initData, bot.token);
  if (!data) return res.status(401).json({ message: 'initData 验证失败' });

  const telegramUserId = JSON.parse(data.user || '{}').id;
  const ownerBotUser = await BotUser.findById(bot.owner).lean();
  if (!ownerBotUser || String(ownerBotUser.id) !== String(telegramUserId)) {
    return res.status(403).json({ message: '无权限' });
  }

  const {
    message,
    medias,
    buttons,
    autoReplies,
    supportUsername,
    chatLogEnabled,
  } = req.body;

  const updateData: any = {};
  if (message !== undefined) updateData.message = message;
  if (medias !== undefined) updateData.medias = medias;
  if (buttons !== undefined) updateData.buttons = buttons;
  if (autoReplies !== undefined) updateData.autoReplies = autoReplies;
  if (supportUsername !== undefined) {
    updateData.supportUsername = String(supportUsername || '').trim();
  }
  if (typeof chatLogEnabled === 'boolean') {
    updateData.chatLogEnabled = chatLogEnabled;
  }

  await Bot.findByIdAndUpdate(botId, updateData);
  if (typeof chatLogEnabled === 'boolean') {
    setBotChatLogEnabledCache(String(bot.token || ''), chatLogEnabled);
  }

  debug('saveConfig botId=%s', botId);
  return res.json({ success: true });
};

// ─────────────────────────────────────────────────────────────
// POST /api/mini-app/upload
// multipart/form-data: file, initData, botId
// 将文件转发给 Telegram，返回 file_id
// ─────────────────────────────────────────────────────────────
export const uploadMedia = async (req: Request, res: Response) => {
  const initData = req.headers['x-init-data'] as string;
  const botId = req.headers['x-bot-id'] as string;

  if (!initData || !botId) {
    return res.status(400).json({ message: '缺少必要参数' });
  }

  const bot = await Bot.findById(botId).select('token owner').lean();
  if (!bot) return res.status(404).json({ message: '机器人不存在' });

  const data = verifyInitData(initData, bot.token);
  if (!data) return res.status(401).json({ message: 'initData 验证失败' });

  const telegramUserId = JSON.parse(data.user || '{}').id;
  const ownerBotUser = await BotUser.findById(bot.owner).lean();
  if (!ownerBotUser || String(ownerBotUser.id) !== String(telegramUserId)) {
    return res.status(403).json({ message: '无权限' });
  }

  const file = (req as any).file;
  if (!file) return res.status(400).json({ message: '未收到文件' });

  const mime = file.mimetype || '';
  let mediaType: 'photo' | 'video' | 'document';
  let apiMethod: string;

  if (mime.startsWith('image/')) {
    mediaType = 'photo';
    apiMethod = 'sendPhoto';
  } else if (mime.startsWith('video/')) {
    mediaType = 'video';
    apiMethod = 'sendVideo';
  } else {
    mediaType = 'document';
    apiMethod = 'sendDocument';
  }

  // 用 Telegram Bot API 发送文件给 owner，获取 file_id
  const form = new FormData();
  form.append('chat_id', String(ownerBotUser.id));
  form.append(mediaType, file.buffer, {
    filename: file.originalname || 'file',
    contentType: file.mimetype,
  });
  // 发完立刻删除（发给自己只是为了拿 file_id）
  form.append('disable_notification', 'true');

  try {
    const tgRes = await fetch(
      `https://api.telegram.org/bot${bot.token}/${apiMethod}`,
      { method: 'POST', body: form },
    );
    const tgJson = (await tgRes.json()) as any;
    if (!tgJson.ok) {
      debug('Telegram upload failed:', tgJson);
      return res
        .status(500)
        .json({ message: tgJson.description || '上传失败' });
    }

    const msg = tgJson.result;
    let fileId: string;
    if (mediaType === 'photo') {
      const photos = msg.photo;
      fileId = photos[photos.length - 1].file_id;
    } else if (mediaType === 'video') {
      fileId = msg.video.file_id;
    } else {
      fileId = msg.document.file_id;
    }

    // 删掉刚发的那条消息（保持 owner 聊天整洁）
    fetch(`https://api.telegram.org/bot${bot.token}/deleteMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: ownerBotUser.id,
        message_id: msg.message_id,
      }),
    }).catch(() => {});

    debug('uploadMedia type=%s fileId=%s', mediaType, fileId);
    return res.json({ fileId, type: mediaType });
  } catch (e: any) {
    debug('uploadMedia error:', e.message);
    return res.status(500).json({ message: e.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/mini-app/auto-replies
// ─────────────────────────────────────────────────────────────
export const getAutoReplies = async (req: Request, res: Response) => {
  const initData = req.headers['x-init-data'] as string;
  const botId = req.headers['x-bot-id'] as string;

  if (!initData || !botId) {
    return res.status(400).json({ message: '缺少必要参数' });
  }

  const bot = await Bot.findById(botId)
    .select('token owner autoReplies')
    .lean();
  if (!bot) return res.status(404).json({ message: '机器人不存在' });

  const data = verifyInitData(initData, bot.token);
  if (!data) return res.status(401).json({ message: 'initData 验证失败' });

  const telegramUserId = JSON.parse(data.user || '{}').id;
  const ownerBotUser = await BotUser.findById(bot.owner).lean();
  if (!ownerBotUser || String(ownerBotUser.id) !== String(telegramUserId)) {
    return res.status(403).json({ message: '无权限' });
  }

  debug('getAutoReplies botId=%s', botId);
  return res.json({ autoReplies: bot.autoReplies || [] });
};

// ─────────────────────────────────────────────────────────────
// POST /api/mini-app/auto-replies
// Body: { autoReplies: Array<{ keyword, fuzzy, reply }> }
// ─────────────────────────────────────────────────────────────
export const saveAutoReplies = async (req: Request, res: Response) => {
  const initData = req.headers['x-init-data'] as string;
  const botId = req.headers['x-bot-id'] as string;

  if (!initData || !botId) {
    return res.status(400).json({ message: '缺少必要参数' });
  }

  const bot = await Bot.findById(botId).select('token owner').lean();
  if (!bot) return res.status(404).json({ message: '机器人不存在' });

  const data = verifyInitData(initData, bot.token);
  if (!data) return res.status(401).json({ message: 'initData 验证失败' });

  const telegramUserId = JSON.parse(data.user || '{}').id;
  const ownerBotUser = await BotUser.findById(bot.owner).lean();
  if (!ownerBotUser || String(ownerBotUser.id) !== String(telegramUserId)) {
    return res.status(403).json({ message: '无权限' });
  }

  const { autoReplies } = req.body;
  if (!Array.isArray(autoReplies)) {
    return res.status(400).json({ message: 'autoReplies 必须是数组' });
  }

  await Bot.findByIdAndUpdate(botId, { autoReplies });

  debug('saveAutoReplies botId=%s count=%d', botId, autoReplies.length);
  return res.json({ success: true });
};

export const getPublicConfig = async (req: Request, res: Response) => {
  try {
    const db: any = await AiConfig.findOne({ key: 'default' }).lean();
    const rawBotId = req.headers['x-bot-id'] || req.query.botId;
    const botId = typeof rawBotId === 'string' ? rawBotId.trim() : '';
    let supportUsername = db?.supportUsername;
    let ownerName = '';
    let ownerUrl = '';
    if (botId && /^[a-f0-9]{24}$/i.test(botId)) {
      const bot: any = await Bot.findById(botId)
        .select('supportUsername owner')
        .lean();
      const botSupport = String(bot?.supportUsername || '').trim();
      if (botSupport) supportUsername = botSupport;
      if (bot?.owner) {
        const owner: any = await BotUser.findById(bot.owner)
          .select('id userName firstName lastName')
          .lean();
        if (owner) {
          const username = String(owner.userName || '')
            .trim()
            .replace(/^@+/, '');
          const fullName = [owner.firstName, owner.lastName]
            .filter(Boolean)
            .join(' ')
            .trim();
          ownerName =
            (username ? `@${username}` : '') ||
            fullName ||
            String(owner.id || '').trim();
          if (username) ownerUrl = `https://t.me/${username}`;
          else if (owner.id)
            ownerUrl = `tg://user?id=${encodeURIComponent(String(owner.id))}`;
        }
      }
    }
    return res.json({
      success: true,
      data: {
        basePriceText: formatBasePrice(db?.basePrice),
        supportUrl: toSupportUrl(supportUsername),
        ownerName,
        ownerUrl,
      },
    });
  } catch {
    return res.json({
      success: true,
      data: { basePriceText: '', supportUrl: '', ownerName: '', ownerUrl: '' },
    });
  }
};

async function authenticateOwnerBot(req: Request): Promise<{
  ok: boolean;
  bot?: any;
  status?: number;
  message?: string;
}> {
  const initData = req.headers['x-init-data'] as string;
  const botId = req.headers['x-bot-id'] as string;
  if (!initData || !botId) {
    return { ok: false, status: 400, message: '缺少必要参数' };
  }
  const bot = await Bot.findById(botId)
    .select('token owner userName botName chatLogEnabled')
    .lean();
  if (!bot) return { ok: false, status: 404, message: '机器人不存在' };
  const data = verifyInitData(initData, bot.token);
  if (!data) return { ok: false, status: 401, message: 'initData 验证失败' };
  const telegramUserId = JSON.parse(data.user || '{}').id;
  const ownerBotUser = await BotUser.findById(bot.owner).lean();
  if (!ownerBotUser || String(ownerBotUser.id) !== String(telegramUserId)) {
    return { ok: false, status: 403, message: '无权限' };
  }
  return { ok: true, bot };
}

function ownerBotChatFilter(bot: any): any {
  const or: any[] = [{ bot: bot._id }];
  const uname = String(bot.userName || '').trim();
  const bname = String(bot.botName || '').trim();
  if (uname) or.push({ botUserName: uname });
  else if (bname) or.push({ botName: bname });
  return { $or: or };
}

export const getOwnerChatUsers = async (req: Request, res: Response) => {
  try {
    const auth = await authenticateOwnerBot(req);
    if (!auth.ok) {
      return res
        .status(auth.status || 401)
        .json({ message: auth.message || '无权限' });
    }
    const docs = await BotChatMessage.find(ownerBotChatFilter(auth.bot))
      .sort({ createdAt: -1 })
      .limit(3000)
      .lean();
    const map = new Map<string, any>();
    for (const d of docs as any[]) {
      const uid = String(d.telegramUserId || '').trim();
      if (!uid) continue;
      let u = map.get(uid);
      if (!u) {
        u = {
          telegramUserId: uid,
          userName: '',
          firstName: '',
          lastName: '',
          displayName: '',
          total: 0,
          lastAt: d.createdAt,
          lastContent: '',
        };
        map.set(uid, u);
      }
      if (!u.userName && d.userName) u.userName = String(d.userName);
      if (!u.firstName && d.firstName) u.firstName = String(d.firstName);
      if (!u.lastName && d.lastName) u.lastName = String(d.lastName);
      if (!u.lastContent) u.lastContent = String(d.content || '').slice(0, 80);
      u.total += 1;
    }
    const users = Array.from(map.values())
      .map((u) => {
        const fullName = [u.firstName, u.lastName]
          .filter(Boolean)
          .join(' ')
          .trim();
        u.displayName =
          fullName ||
          (u.userName ? `@${u.userName}` : `用户 ${u.telegramUserId}`);
        return u;
      })
      .sort(
        (a, b) =>
          new Date(b.lastAt || 0).getTime() - new Date(a.lastAt || 0).getTime(),
      );
    return res.json({
      success: true,
      data: { totalUsers: users.length, users },
    });
  } catch (err: any) {
    return res.status(500).json({
      message: `加载聊天记录失败：${err?.message || err}`,
    });
  }
};

export const getOwnerChatMessages = async (req: Request, res: Response) => {
  try {
    const auth = await authenticateOwnerBot(req);
    if (!auth.ok) {
      return res
        .status(auth.status || 401)
        .json({ message: auth.message || '无权限' });
    }
    const userId = String(req.query.userId || '').trim();
    if (!userId) {
      return res.status(400).json({ message: '缺少用户 ID' });
    }
    const docs = await BotChatMessage.find({
      ...ownerBotChatFilter(auth.bot),
      telegramUserId: userId,
    })
      .sort({ createdAt: 1 })
      .limit(1000)
      .lean();
    const messages = docs.map((d: any) => ({
      id: String(d._id),
      direction: d.direction,
      kind: d.kind || 'text',
      content: d.content,
      createdAt: d.createdAt,
    }));
    return res.json({ success: true, data: { messages } });
  } catch (err: any) {
    return res.status(500).json({
      message: `加载聊天记录失败：${err?.message || err}`,
    });
  }
};

const MAX_PRIVATE_KNOWLEDGE_CHARS = 50_000;

export const getOwnerChatAvatar = async (req: Request, res: Response) => {
  try {
    const auth = await authenticateOwnerBot(req);
    if (!auth.ok) {
      return res
        .status(auth.status || 401)
        .json({ message: auth.message || '无权限' });
    }
    const userId = String(req.query.userId || '').trim();
    if (!/^\d+$/.test(userId)) {
      return res.status(400).json({ message: '用户 ID 无效' });
    }
    const img = await fetchTelegramUserAvatar(
      String(auth.bot?.token || ''),
      String(auth.bot?._id || ''),
      userId,
    );
    if (!img) return res.status(404).end();
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.send(img.buffer);
  } catch {
    return res.status(404).end();
  }
};

export const getOwnerKnowledge = async (req: Request, res: Response) => {
  try {
    const auth = await authenticateOwnerBot(req);
    if (!auth.ok) {
      return res
        .status(auth.status || 401)
        .json({ message: auth.message || '无权限' });
    }
    const doc: any = await PrivateKnowledge.findOne({ bot: auth.bot._id })
      .select('content updatedAt')
      .lean();
    return res.json({
      success: true,
      data: {
        content: doc?.content || '',
        updatedAt: doc?.updatedAt || null,
      },
    });
  } catch (err: any) {
    return res.status(500).json({
      message: `加载知识库失败：${err?.message || err}`,
    });
  }
};

export const updateOwnerKnowledge = async (req: Request, res: Response) => {
  try {
    const auth = await authenticateOwnerBot(req);
    if (!auth.ok) {
      return res
        .status(auth.status || 401)
        .json({ message: auth.message || '无权限' });
    }
    const content = String(req.body?.content ?? '');
    if (content.length > MAX_PRIVATE_KNOWLEDGE_CHARS) {
      return res.status(400).json({
        message: `知识库内容不能超过 ${MAX_PRIVATE_KNOWLEDGE_CHARS} 字`,
      });
    }
    const doc: any = await PrivateKnowledge.findOneAndUpdate(
      { bot: auth.bot._id },
      { $set: { content } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    )
      .select('content updatedAt')
      .lean();
    return res.json({
      success: true,
      data: { content: doc?.content || '', updatedAt: doc?.updatedAt || null },
    });
  } catch (err: any) {
    return res.status(500).json({
      message: `保存知识库失败：${err?.message || err}`,
    });
  }
};
