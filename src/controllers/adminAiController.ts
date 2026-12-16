import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import AiConfig from '../models/aiConfig';
import BotChatMessage from '../models/botChatMessage';
import Bot from '../models/bot';
import { getBotPresence, pruneTracker } from '../bot/services/onlineBotTracker';
import { AI_PROVIDERS, normalizeProvider } from '../services/aiProviders';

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
    basePrice: String(db?.basePrice || '').trim(),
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
  if (typeof body.basePrice === 'string') {
    doc.basePrice = body.basePrice.trim();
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
    let user = userMap.get(uid);
    if (!user) {
      user = {
        telegramUserId: uid,
        userName: '',
        firstName: '',
        lastName: '',
        displayName: '',
        lastAt: d.createdAt,
        total: 0,
        messages: [],
      };
      userMap.set(uid, user);
    }
    if (!user.userName && d.userName) user.userName = String(d.userName);
    if (!user.firstName && d.firstName) user.firstName = String(d.firstName);
    if (!user.lastName && d.lastName) user.lastName = String(d.lastName);
    user.total += 1;
    user.messages.push({
      id: String(d._id),
      direction: d.direction,
      kind: d.kind || 'text',
      content: d.content,
      createdAt: d.createdAt,
      botName: d.botName || '',
      botUserName: d.botUserName || '',
    });
  }

  const users = Array.from(userMap.values())
    .map((u) => {
      u.messages.reverse();
      const fullName = [u.firstName, u.lastName]
        .filter(Boolean)
        .join(' ')
        .trim();
      u.displayName = u.userName
        ? `@${u.userName}`
        : fullName || `用户 ${u.telegramUserId}`;
      u.lastAt = u.messages.length
        ? u.messages[u.messages.length - 1].createdAt
        : u.lastAt;
      return u;
    })
    .sort(
      (a, b) =>
        new Date(b.lastAt || 0).getTime() - new Date(a.lastAt || 0).getTime(),
    );

  res.json({
    success: true,
    data: {
      totalUsers: users.length,
      totalMessages: docs.length,
      users,
    },
  });
}

export async function listOnlineBots(_req: Request, res: Response) {
  pruneTracker();
  const bots = await Bot.find({ isOnline: true })
    .select('token botName userName id remark isCreatedByAdmin createdAt')
    .lean();

  const list = bots
    .map((b: any) => {
      const presence = getBotPresence(b.token || '');
      return {
        id: String(b._id),
        telegramId: b.id || null,
        botName: b.botName || '',
        userName: b.userName || '',
        remark: b.remark || '',
        isCreatedByAdmin: Boolean(b.isCreatedByAdmin),
        mode: presence.mode,
        online: true,
        active: presence.online,
        lastSeenAt: presence.lastSeenAt
          ? new Date(presence.lastSeenAt).toISOString()
          : null,
        createdAt: b.createdAt || null,
      };
    })
    .sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      return (
        (b.lastSeenAt ? Date.parse(b.lastSeenAt) : 0) -
        (a.lastSeenAt ? Date.parse(a.lastSeenAt) : 0)
      );
    });

  res.json({
    success: true,
    data: {
      total: list.length,
      onlineCount: list.length,
      activeCount: list.filter((b) => b.active).length,
      bots: list,
    },
  });
}
