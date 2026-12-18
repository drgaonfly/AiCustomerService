import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { isValidObjectId } from 'mongoose';
import { Bot as GrammyBot } from 'grammy';
import AiConfig from '../models/aiConfig';
import BotChatMessage from '../models/botChatMessage';
import Bot from '../models/bot';
import BotUser from '../models/botUser';
import PrivateKnowledge from '../models/privateKnowledge';
import {
  getBotPresence,
  pruneTracker,
  removeBot,
} from '../bot/services/onlineBotTracker';
import { AI_PROVIDERS, normalizeProvider } from '../services/aiProviders';
import { setupBot } from '../bot/botSetup';
import { setWebhook } from './botController';
import { clearBotCache } from './botWebhookController';
import { getUserByUsername } from '../bot/commands/user/operator/add';
import { createBotSession } from '../bot/services/gramClient';
import HuiyanAlbum from '../models/huiyanAlbum';
import { withHuiyanLocalMedia } from '../services/huiyanMediaService';
import { fetchTelegramUserAvatar } from '../services/telegramAvatarService';
import { setBotChatLogEnabledCache } from '../bot/middlewares/botChatLog';

function readKnowledgeFile(): string {
  const file = path.join(process.cwd(), 'src', 'bot', 'ai', 'knowledge.md');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}

function buildConfigView(db: any) {
  const envKey = (process.env.OPENAI_API_KEY || '').trim();
  const dbKey = String(db?.apiKey || '').trim();
  const effectiveKey = dbKey || envKey;
  const enabled = db ? db.enabled !== false : true;
  const provider = normalizeProvider(db?.provider);
  const providerDefaults = AI_PROVIDERS[provider];
  const baseUrl = (
    db?.baseUrl?.trim() ||
    (db ? providerDefaults.baseUrl : '') ||
    process.env.OPENAI_BASE_URL?.trim() ||
    AI_PROVIDERS.openai.baseUrl
  ).replace(/\/+$/, '');
  const model =
    db?.aiModel?.trim() ||
    (db ? providerDefaults.model : '') ||
    process.env.OPENAI_MODEL?.trim() ||
    AI_PROVIDERS.openai.model;
  const dbKnowledge =
    db && typeof db.knowledge === 'string' && db.knowledge.trim() !== ''
      ? db.knowledge
      : null;
  const knowledge = dbKnowledge ?? readKnowledgeFile();

  return {
    websiteName: String(process.env.WEBSITE_NAME || '').trim() || 'AI 客服管理',
    enabled,
    active: enabled && Boolean(effectiveKey),
    provider,
    providers: Object.entries(AI_PROVIDERS).map(([value, p]) => ({
      value,
      label: p.label,
      baseUrl: p.baseUrl,
      model: p.model,
      models: p.models || [],
    })),
    source: dbKey ? 'db' : envKey ? 'env' : 'none',
    hasDbKey: Boolean(dbKey),
    hasEnvKey: Boolean(envKey),
    maskedKey: maskKey(effectiveKey),
    apiKeyValue: effectiveKey,
    baseUrl,
    model,
    knowledge,
    knowledgeFromDb: Boolean(dbKnowledge),
    supportUsername: String(db?.supportUsername || '').trim(),
    updatedAt: db?.updatedAt || null,
  };
}

export async function getAiConfig(_req: Request, res: Response) {
  const db = await AiConfig.findOne({ key: 'default' }).lean();
  res.json({ success: true, data: buildConfigView(db) });
}

export async function saveAiConfig(req: Request, res: Response) {
  const body = req.body || {};
  let doc = await AiConfig.findOne({ key: 'default' });
  if (!doc) doc = new AiConfig({ key: 'default' });

  if (typeof body.enabled === 'boolean') doc.enabled = body.enabled;
  if (typeof body.provider === 'string') {
    doc.provider = normalizeProvider(body.provider);
  }
  if (body.clearApiKey === true) {
    doc.apiKey = '';
  } else if (typeof body.apiKey === 'string' && body.apiKey.trim() !== '') {
    doc.apiKey = body.apiKey.trim();
  }
  if (typeof body.baseUrl === 'string') doc.baseUrl = body.baseUrl.trim();
  if (typeof body.model === 'string') doc.aiModel = body.model.trim();
  if (typeof body.knowledge === 'string') {
    doc.knowledge = body.knowledge.trim() === '' ? '' : body.knowledge;
  }
  if (typeof body.supportUsername === 'string') {
    doc.supportUsername = body.supportUsername.trim();
  }

  await doc.save();
  const fresh = await AiConfig.findOne({ key: 'default' }).lean();
  res.json({ success: true, data: buildConfigView(fresh) });
}

let modelsCache: { key: string; at: number; models: string[] } | null = null;
const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

export async function listModels(_req: Request, res: Response) {
  const db = await AiConfig.findOne({ key: 'default' }).lean();
  const view = buildConfigView(db);
  if (!view.apiKeyValue) {
    res.json({ success: true, data: { models: [], error: '未配置 API Key' } });
    return;
  }
  const cacheKey = `${view.baseUrl}|${view.apiKeyValue}`;
  if (
    modelsCache &&
    modelsCache.key === cacheKey &&
    Date.now() - modelsCache.at < MODELS_CACHE_TTL_MS
  ) {
    res.json({ success: true, data: { models: modelsCache.models } });
    return;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let r: globalThis.Response;
    try {
      r = await fetch(`${view.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${view.apiKeyValue}` },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!r.ok) {
      res.json({
        success: true,
        data: { models: [], error: `获取模型列表失败：HTTP ${r.status}` },
      });
      return;
    }
    const json: any = await r.json();
    const ids: string[] = Array.isArray(json?.data)
      ? json.data
          .map((m: any) => m?.id)
          .filter((s: any) => typeof s === 'string' && s)
      : [];
    const nonChat =
      /tts|transcribe|whisper|embedding|moderation|dall-e|image|audio|realtime|search|codex/i;
    const models = Array.from(new Set<string>(ids))
      .filter((id) => !nonChat.test(id))
      .sort((a, b) => a.localeCompare(b));
    modelsCache = { key: cacheKey, at: Date.now(), models };
    res.json({ success: true, data: { models } });
  } catch (err: any) {
    res.json({
      success: true,
      data: {
        models: [],
        error:
          err?.name === 'AbortError'
            ? '获取模型列表超时'
            : `获取模型列表失败：${err?.message || err}`,
      },
    });
  }
}

export async function listChatMessages(req: Request, res: Response) {
  const rawLimit = Number(req.query.limit);
  const limit = Math.min(
    Math.max(Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 500, 1),
    2000,
  );
  const docs = await BotChatMessage.find({})
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  const userMap = new Map<string, any>();
  for (const d of docs as any[]) {
    const uid = String(d.telegramUserId || '').trim();
    if (!uid) continue;
    const botUserName = String(d.botUserName || '').trim();
    const botName = String(d.botName || '').trim();
    const botKey = botUserName || botName || 'unknown';
    const conversationId = `${uid}|${botKey}`;
    let user = userMap.get(conversationId);
    if (!user) {
      user = {
        conversationId,
        telegramUserId: uid,
        userName: '',
        firstName: '',
        lastName: '',
        displayName: '',
        botName: '',
        botUserName: '',
        lastAt: d.createdAt,
        total: 0,
        messages: [],
      };
      userMap.set(conversationId, user);
    }
    if (!user.userName && d.userName) user.userName = String(d.userName);
    if (!user.firstName && d.firstName) user.firstName = String(d.firstName);
    if (!user.lastName && d.lastName) user.lastName = String(d.lastName);
    if (!user.botUserName && botUserName) user.botUserName = botUserName;
    if (!user.botName && botName) user.botName = botName;
    user.total += 1;
    user.messages.push({
      id: String(d._id),
      direction: d.direction,
      kind: d.kind || 'text',
      content: d.content,
      createdAt: d.createdAt,
      botName,
      botUserName,
    });
  }

  const users = Array.from(userMap.values())
    .map((u) => {
      u.messages.reverse();
      const fullName = [u.firstName, u.lastName]
        .filter(Boolean)
        .join(' ')
        .trim();
      u.displayName =
        fullName ||
        (u.userName ? `@${u.userName}` : `用户 ${u.telegramUserId}`);
      u.lastAt = u.messages.length
        ? u.messages[u.messages.length - 1].createdAt
        : u.lastAt;
      return u;
    })
    .sort(
      (a, b) =>
        new Date(b.lastAt || 0).getTime() - new Date(a.lastAt || 0).getTime(),
    );

  const uniqueUsers = new Set(users.map((u: any) => u.telegramUserId)).size;
  res.json({
    success: true,
    data: {
      totalUsers: uniqueUsers,
      totalConversations: users.length,
      totalMessages: docs.length,
      users,
    },
  });
}

function adminBotChatFilter(bot: any): any {
  const or: any[] = [{ bot: bot._id }];
  const uname = String(bot.userName || '').trim();
  const bname = String(bot.botName || '').trim();
  if (uname) or.push({ botUserName: uname });
  else if (bname) or.push({ botName: bname });
  return { $or: or };
}

async function loadAdminBotForChat(
  id: string,
): Promise<{ ok: boolean; bot?: any; status?: number; message?: string }> {
  if (!isValidObjectId(id))
    return { ok: false, status: 400, message: '机器人 ID 无效' };
  const bot: any = await Bot.findById(id)
    .select('_id botName userName chatLogEnabled token')
    .lean();
  if (!bot) return { ok: false, status: 404, message: '机器人不存在' };
  return { ok: true, bot };
}

export async function getAdminBotChatUsers(req: Request, res: Response) {
  try {
    const found = await loadAdminBotForChat(String(req.params.id || '').trim());
    if (!found.ok) {
      res
        .status(found.status || 400)
        .json({ success: false, message: found.message || '机器人不存在' });
      return;
    }
    const bot = found.bot;
    const docs = await BotChatMessage.find(adminBotChatFilter(bot))
      .sort({ createdAt: -1 })
      .limit(3000)
      .lean();
    const map = new Map<string, any>();
    for (const d of docs as any[]) {
      const uid = String(d.telegramUserId || '').trim();
      if (!uid) continue;
      let user = map.get(uid);
      if (!user) {
        user = {
          telegramUserId: uid,
          userName: '',
          firstName: '',
          lastName: '',
          displayName: '',
          total: 0,
          lastAt: d.createdAt,
          lastContent: '',
        };
        map.set(uid, user);
      }
      if (!user.userName && d.userName) user.userName = String(d.userName);
      if (!user.firstName && d.firstName) user.firstName = String(d.firstName);
      if (!user.lastName && d.lastName) user.lastName = String(d.lastName);
      if (!user.lastContent)
        user.lastContent = String(d.content || '').slice(0, 80);
      user.total += 1;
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
    res.json({
      success: true,
      data: {
        bot: {
          id: String(bot._id),
          botName: bot.botName || '',
          userName: bot.userName || '',
          chatLogEnabled: bot.chatLogEnabled !== false,
        },
        totalUsers: users.length,
        totalMessages: docs.length,
        users,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `加载聊天记录失败：${err?.message || err}`,
    });
  }
}

export async function getAdminBotChatMessages(req: Request, res: Response) {
  try {
    const found = await loadAdminBotForChat(String(req.params.id || '').trim());
    if (!found.ok) {
      res
        .status(found.status || 400)
        .json({ success: false, message: found.message || '机器人不存在' });
      return;
    }
    const userId = String(req.query.userId || '').trim();
    if (!userId) {
      res.status(400).json({ success: false, message: '缺少用户 ID' });
      return;
    }
    const docs = await BotChatMessage.find({
      ...adminBotChatFilter(found.bot),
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
    res.json({ success: true, data: { messages } });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `加载聊天记录失败：${err?.message || err}`,
    });
  }
}

export async function getAdminBotChatAvatar(req: Request, res: Response) {
  try {
    const id = String(req.params.id || '').trim();
    if (!isValidObjectId(id)) {
      res.status(400).json({ success: false, message: '机器人 ID 无效' });
      return;
    }
    const bot: any = await Bot.findById(id).select('token').lean();
    if (!bot) {
      res.status(404).json({ success: false, message: '机器人不存在' });
      return;
    }
    const userId = String(req.query.userId || '').trim();
    if (!/^\d+$/.test(userId)) {
      res.status(400).json({ success: false, message: '用户 ID 无效' });
      return;
    }
    const img = await fetchTelegramUserAvatar(
      String(bot.token || ''),
      String(bot._id),
      userId,
    );
    if (!img) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(img.buffer);
  } catch {
    res.status(404).end();
  }
}

export async function updateAdminBotChatLog(req: Request, res: Response) {
  try {
    const found = await loadAdminBotForChat(String(req.params.id || '').trim());
    if (!found.ok) {
      res
        .status(found.status || 400)
        .json({ success: false, message: found.message || '机器人不存在' });
      return;
    }
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ success: false, message: 'enabled 必须为布尔值' });
      return;
    }
    const bot = found.bot;
    await Bot.updateOne(
      { _id: bot._id },
      { $set: { chatLogEnabled: enabled } },
    );
    setBotChatLogEnabledCache(String(bot.token || ''), enabled);
    res.json({ success: true, data: { enabled } });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `保存设置失败：${err?.message || err}`,
    });
  }
}

const MAX_KNOWLEDGE_CHARS = 50_000;

export async function getAdminBotKnowledge(req: Request, res: Response) {
  try {
    const found = await loadAdminBotForChat(String(req.params.id || '').trim());
    if (!found.ok) {
      res
        .status(found.status || 400)
        .json({ success: false, message: found.message || '机器人不存在' });
      return;
    }
    const doc: any = await PrivateKnowledge.findOne({ bot: found.bot._id })
      .select('content updatedAt')
      .lean();
    res.json({
      success: true,
      data: {
        content: doc?.content || '',
        updatedAt: doc?.updatedAt || null,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `加载机器人知识库失败：${err?.message || err}`,
    });
  }
}

export async function updateAdminBotKnowledge(req: Request, res: Response) {
  try {
    const found = await loadAdminBotForChat(String(req.params.id || '').trim());
    if (!found.ok) {
      res
        .status(found.status || 400)
        .json({ success: false, message: found.message || '机器人不存在' });
      return;
    }
    const content = String(req.body?.content ?? '');
    if (content.length > MAX_KNOWLEDGE_CHARS) {
      res.status(400).json({
        success: false,
        message: `知识库内容不能超过 ${MAX_KNOWLEDGE_CHARS} 字`,
      });
      return;
    }
    const doc: any = await PrivateKnowledge.findOneAndUpdate(
      { bot: found.bot._id },
      { $set: { content } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    )
      .select('content updatedAt')
      .lean();
    res.json({
      success: true,
      message: '知识库已保存',
      data: { content: doc?.content || '', updatedAt: doc?.updatedAt || null },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `保存机器人知识库失败：${err?.message || err}`,
    });
  }
}

function maskToken(token: string): string {
  const v = String(token || '').trim();
  if (!v) return '';
  const tail = v.slice(-4);
  const colon = v.indexOf(':');
  if (colon > 0) return `${v.slice(0, colon)}:****${tail}`;
  return `****${tail}`;
}

function ownerView(owner: any) {
  if (!owner) return null;
  return {
    telegramId: owner.id || '',
    userName: owner.userName || '',
    firstName: owner.firstName || '',
    lastName: owner.lastName || '',
  };
}

function normalizeOwnerInput(value: any): string {
  return String(value ?? '')
    .trim()
    .replace(/^@+/, '')
    .trim();
}

async function ensureOwnerSession(
  session: any,
  token: string,
): Promise<{ session: string; created: boolean }> {
  const existing = String(session || '').trim();
  if (existing) return { session: existing, created: false };
  const created = await createBotSession(token);
  if (!created) throw new Error('无法通过 Bot Token 创建 Telegram session');
  return { session: created, created: true };
}

async function findOwnerBotUser(
  input: any,
  session: string,
): Promise<any | null> {
  const raw = normalizeOwnerInput(input);
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const byId: any = await BotUser.findOne({ id: raw })
      .select('_id id userName firstName lastName')
      .lean();
    if (!byId) throw new Error(`未找到 Telegram ID ${raw} 对应的用户`);
    return byId;
  }
  const sessionValue = String(session || '').trim();
  if (!sessionValue)
    throw new Error('没有可用的 Telegram session，无法查询用户名');
  const user = await getUserByUsername(sessionValue, raw);
  if (!user?.id) throw new Error(`未找到 Telegram 用户 @${raw}`);
  return BotUser.findOneAndUpdate(
    { id: user.id.toString() },
    {
      $set: {
        userName: user.username,
        firstName: user.first_name,
        lastName: user.last_name,
      },
    },
    { new: true, upsert: true },
  )
    .select('_id id userName firstName lastName')
    .lean();
}

function botView(b: any, owner?: any) {
  const enabled = b.isOnline !== false;
  const presence = getBotPresence(b.token || '');
  return {
    id: String(b._id),
    telegramId: b.id || null,
    botName: b.botName || '',
    botLastName: b.botLastName || '',
    userName: b.userName || '',
    remark: b.remark || '',
    message: b.message || '',
    supportUsername: b.supportUsername || '',
    owner: ownerView(owner),
    tokenMasked: maskToken(b.token || ''),
    isCreatedByAdmin: Boolean(b.isCreatedByAdmin),
    chatLogEnabled: b.chatLogEnabled !== false,
    enabled,
    online: enabled,
    mode: presence.mode,
    active: enabled && presence.online,
    lastSeenAt: presence.lastSeenAt
      ? new Date(presence.lastSeenAt).toISOString()
      : null,
    createdAt: b.createdAt || null,
  };
}

export async function listOnlineBots(_req: Request, res: Response) {
  pruneTracker();
  const bots = await Bot.find({})
    .select(
      'token botName botLastName userName id remark message supportUsername chatLogEnabled owner isOnline isCreatedByAdmin createdAt',
    )
    .lean();

  const ownerIds = Array.from(
    new Set(
      bots.map((b: any) => (b.owner ? String(b.owner) : '')).filter(Boolean),
    ),
  );
  const owners = ownerIds.length
    ? await BotUser.find({ _id: { $in: ownerIds } })
        .select('id userName firstName lastName')
        .lean()
    : [];
  const ownerMap = new Map(owners.map((o: any) => [String(o._id), o]));

  const list = bots
    .map((b: any) => botView(b, b.owner ? ownerMap.get(String(b.owner)) : null))
    .sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const aTime = a.lastSeenAt
        ? Date.parse(a.lastSeenAt)
        : new Date(a.createdAt || 0).getTime();
      const bTime = b.lastSeenAt
        ? Date.parse(b.lastSeenAt)
        : new Date(b.createdAt || 0).getTime();
      return bTime - aTime;
    });

  const enabledCount = list.filter((b) => b.enabled).length;
  res.json({
    success: true,
    data: {
      total: list.length,
      enabledCount,
      onlineCount: enabledCount,
      activeCount: list.filter((b) => b.active).length,
      bots: list,
    },
  });
}

export async function createAdminBot(req: Request, res: Response) {
  try {
    const token = String(req.body?.token ?? '').trim();
    if (!token) {
      res.status(400).json({ success: false, message: '请输入 Bot Token' });
      return;
    }

    let me: any = null;
    try {
      const probe = new GrammyBot(token, {
        client: { timeoutSeconds: 15 },
      });
      me = await probe.api.getMe();
    } catch (err: any) {
      res.status(400).json({
        success: false,
        message: `Token 无效或无法连接 Telegram：${err?.message || err}`,
      });
      return;
    }

    const userName = String(me?.username || '')
      .trim()
      .replace(/^@+/, '');
    if (!userName) {
      res.status(400).json({
        success: false,
        message: '无法从 Token 获取机器人用户名',
      });
      return;
    }

    const ownerInput = normalizeOwnerInput(
      req.body?.ownerUserName ?? req.body?.owner,
    );
    let ownerUser: any = null;
    let ownerSession = '';
    if (ownerInput) {
      try {
        const existingSession: any = await Bot.findOne({
          session: { $nin: ['', null] },
        })
          .sort({ updatedAt: -1 })
          .select('session')
          .lean();
        const ensured = await ensureOwnerSession(
          existingSession?.session,
          token,
        );
        ownerSession = ensured.created ? ensured.session : '';
        ownerUser = await findOwnerBotUser(ownerInput, ensured.session);
      } catch (err: any) {
        res.status(400).json({
          success: false,
          message: `查找主人用户 ${ownerInput} 失败：${err?.message || err}`,
        });
        return;
      }
    }

    const exists = await Bot.findOne({
      $or: [{ token }, { userName }],
    }).lean();
    if (exists) {
      res.status(400).json({
        success: false,
        message:
          String((exists as any).token) === token
            ? '该 Bot Token 已存在'
            : '该电报用户名已被其他机器人使用',
      });
      return;
    }

    const bot = new Bot({
      token,
      id: me?.id ? String(me.id) : undefined,
      userName,
      botName: me?.first_name || userName.replace(/^@+/, '') || userName,
      botLastName: me?.last_name || '',
      message: '找老师',
      isOnline: true,
      isCreatedByAdmin: false,
      type: 'custom',
      owner: ownerUser?._id ?? null,
      botUsers: ownerUser ? [ownerUser._id] : [],
      ...(ownerSession ? { session: ownerSession } : {}),
      groups: [],
    });

    try {
      await bot.save();
    } catch (err: any) {
      res.status(400).json({
        success: false,
        message: `保存机器人失败：${err?.message || err}`,
      });
      return;
    }

    try {
      await setWebhook(bot);
    } catch (err: any) {
      await Bot.deleteOne({ _id: bot._id }).catch(() => {});
      res.status(400).json({
        success: false,
        message: `设置 Webhook 失败：${
          err?.description || err?.message || err
        }`,
      });
      return;
    }

    if (ownerUser) {
      await BotUser.updateOne(
        { _id: ownerUser._id },
        { $addToSet: { bots: bot._id } },
      ).catch(() => {});
    }

    const fresh: any = await Bot.findById(bot._id).lean();
    res.status(201).json({
      success: true,
      message: '机器人已创建并上线',
      data: botView(fresh, ownerUser),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `创建机器人失败：${err?.message || err}`,
    });
  }
}

export async function updateAdminBot(req: Request, res: Response) {
  try {
    const bot = await Bot.findById(req.params.id);
    if (!bot) {
      res.status(404).json({ success: false, message: '机器人不存在' });
      return;
    }
    if (req.body && req.body.message !== undefined) {
      if (typeof req.body.message !== 'string') {
        res.status(400).json({ success: false, message: '启动信息必须是文本' });
        return;
      }
      bot.message = req.body.message;
    }
    if (req.body && req.body.supportUsername !== undefined) {
      if (typeof req.body.supportUsername !== 'string') {
        res.status(400).json({ success: false, message: '客服号必须是文本' });
        return;
      }
      bot.supportUsername = req.body.supportUsername.trim();
    }
    const ownerInput = normalizeOwnerInput(req.body?.ownerUserName);
    let ownerUser: any = null;
    if (ownerInput) {
      try {
        const ensured = await ensureOwnerSession(
          (bot as any).session,
          bot.token,
        );
        if (ensured.created) bot.set('session', ensured.session);
        ownerUser = await findOwnerBotUser(ownerInput, ensured.session);
      } catch (err: any) {
        res.status(400).json({
          success: false,
          message: `查找主人用户 ${ownerInput} 失败：${err?.message || err}`,
        });
        return;
      }
      if (!ownerUser) {
        res.status(400).json({
          success: false,
          message: `未找到主人用户 ${ownerInput}`,
        });
        return;
      }
      bot.set('owner', ownerUser._id);
    }
    await bot.save();
    if (ownerUser) {
      await BotUser.updateOne(
        { _id: ownerUser._id },
        { $addToSet: { bots: bot._id } },
      ).catch(() => {});
      await Bot.updateOne(
        { _id: bot._id },
        { $addToSet: { botUsers: ownerUser._id } },
      ).catch(() => {});
    }
    const fresh: any = await Bot.findById(bot._id).lean();
    const freshOwner: any = fresh?.owner
      ? await BotUser.findById(fresh.owner)
          .select('id userName firstName lastName')
          .lean()
      : null;
    res.json({
      success: true,
      message: '机器人已更新',
      data: botView(fresh, freshOwner),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `更新失败：${err?.message || err}`,
    });
  }
}

export async function restartAdminBot(req: Request, res: Response) {
  try {
    const bot = await Bot.findById(req.params.id);
    if (!bot) {
      res.status(404).json({ success: false, message: '机器人不存在' });
      return;
    }
    const prevOnline = bot.isOnline;
    bot.isOnline = true;
    await bot.save();
    clearBotCache(String(bot._id));
    try {
      await setWebhook(bot);
    } catch (err: any) {
      bot.isOnline = prevOnline;
      await bot.save().catch(() => {});
      res.status(400).json({
        success: false,
        message: `重启失败：${err?.description || err?.message || err}`,
      });
      return;
    }
    res.json({ success: true, message: '机器人已重启' });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `重启失败：${err?.message || err}`,
    });
  }
}

export async function stopAdminBot(req: Request, res: Response) {
  try {
    const bot = await Bot.findById(req.params.id);
    if (!bot) {
      res.status(404).json({ success: false, message: '机器人不存在' });
      return;
    }
    bot.isOnline = false;
    await bot.save();
    clearBotCache(String(bot._id));
    removeBot(bot.token);
    try {
      await setupBot(bot.token).api.deleteWebhook();
    } catch {
      // 停用本地已生效，删除远端 webhook 失败不影响
    }
    res.json({ success: true, message: '机器人已停用' });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `停用失败：${err?.message || err}`,
    });
  }
}

export async function deleteAdminBot(req: Request, res: Response) {
  try {
    const bot = await Bot.findByIdAndDelete(req.params.id);
    if (!bot) {
      res.status(404).json({ success: false, message: '机器人不存在' });
      return;
    }
    clearBotCache(String(bot._id));
    removeBot(bot.token);
    try {
      await setupBot(bot.token).api.deleteWebhook();
    } catch {
      // 忽略远端 webhook 清理失败
    }
    res.json({ success: true, message: '机器人已删除' });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `删除失败：${err?.message || err}`,
    });
  }
}

export async function lookupHuiyanAlbum(req: Request, res: Response) {
  try {
    const raw = String(req.query.id ?? '').trim();
    const albumId = raw.replace(/^[Tt]\s*/, '').trim();
    if (!albumId) {
      res.status(400).json({ success: false, message: '请输入编号' });
      return;
    }
    const doc: any = await HuiyanAlbum.findOne({ albumId }).lean();
    if (!doc) {
      res
        .status(404)
        .json({ success: false, message: `未找到编号 T${albumId}` });
      return;
    }
    const album = withHuiyanLocalMedia(doc.raw, doc.localMedia);
    res.json({
      success: true,
      data: {
        album,
        priceTag: doc.priceTag,
        syncedAt: doc.syncedAt,
        firstSeenAt: doc.firstSeenAt,
        lastSeenAt: doc.lastSeenAt,
        localMedia: doc.localMedia || { images: [], videos: [] },
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `查询失败：${err?.message || err}`,
    });
  }
}
