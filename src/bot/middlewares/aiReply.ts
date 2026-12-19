import { InlineKeyboard, Middleware } from 'grammy';
import createDebug from 'debug';
import { MyContext } from '../types';
import { AiEntryQuery, chatWithAi, isAiEnabled } from '../services/aiService';
import { mediaSource } from '../utils/mediaSource';
import { isHuiyanLocalMediaUrl } from '../../services/huiyanMediaService';
import { toSupportUrl } from '../../services/supportService';

const debug = createDebug('bot:ai');

// 简单的每用户频率限制，避免刷爆上游接口
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 10;
const userHits = new Map<number, number[]>();
// 同一用户上一条还在处理（查数据+下载上传媒体耗时较长）时忽略新消息，避免重复发卡片
const busyUsers = new Set<number>();
// 同一会话近期推荐过的相册编号，跨轮次避免重复发同一批卡片
const SHOWN_TTL_MS = 30 * 60_000;
const SHOWN_MAX = 50;

function albumKey(it: any): string {
  return it?.id !== undefined && it?.id !== null ? String(it.id).trim() : '';
}

function recentShownAlbums(
  session: any,
  now: number,
): { id: string; at: number }[] {
  const raw = Array.isArray(session?.aiShownAlbums)
    ? session.aiShownAlbums
    : [];
  return raw.filter(
    (e: any) =>
      e &&
      typeof e.id === 'string' &&
      e.id &&
      now - Number(e.at || 0) < SHOWN_TTL_MS,
  );
}

function allowRate(userId: number): boolean {
  const now = Date.now();
  const hits = (userHits.get(userId) || []).filter(
    (t) => now - t < RATE_WINDOW_MS,
  );
  if (hits.length >= RATE_MAX) {
    userHits.set(userId, hits);
    return false;
  }
  hits.push(now);
  userHits.set(userId, hits);
  return true;
}

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function filled(v: unknown): boolean {
  return v !== null && v !== undefined && String(v).trim() !== '';
}

function ageText(it: any): string {
  const n = Number(String(it?.age ?? '').trim());
  if (!Number.isFinite(n) || n <= 0) return '';
  const year = new Date().getFullYear();
  const plausible = (a: number) => a >= 18 && a <= 60;
  if (n <= 99) {
    const fromBirth = year - (n >= 50 ? 1900 + n : 2000 + n);
    if (plausible(fromBirth)) return `${fromBirth}岁`;
  }
  if (n > 1900) {
    const fromBirth = year - n;
    return plausible(fromBirth) ? `${fromBirth}岁` : '';
  }
  return plausible(n) ? `${n}岁` : '';
}

function albumCaption(it: any): string {
  const specs = [
    ageText(it),
    Number(it.height) > 0 ? `${it.height}cm` : '',
    filled(it.bust) ? `${esc(it.bust)}杯` : '',
    Number(it.weight) > 0 ? `${it.weight}kg` : '',
  ].filter(Boolean);

  const tags = (Array.isArray(it.serviceTags) ? it.serviceTags : [])
    .filter(Boolean)
    .slice(0, 4);
  const area = [it.province, it.city, it.area].filter(filled).join(' ');

  const lines = [`<b>${esc(it.name || '未命名')}</b>`];
  if (specs.length) lines.push(specs.join(' · '));
  if (area) lines.push(`📍 ${esc(area)}`);
  if (tags.length) lines.push(`🏷 ${tags.map((t: any) => esc(t)).join(' / ')}`);
  if (filled(it.id)) {
    const id = String(it.id);
    lines.push(`编号 <code>${esc(/^T/i.test(id) ? id : `T${id}`)}</code>`);
  }
  if (it.createTime) {
    lines.push(`上传 ${esc(String(it.createTime).slice(0, 10))}`);
  }
  return lines.join('\n').slice(0, 1024);
}

function albumKeyboard(
  query?: AiEntryQuery,
  botId?: string,
  supportUrl?: string,
): InlineKeyboard | undefined {
  const base = (process.env.WEBHOOK_URL || '').replace(/\/+$/, '');
  const kb = new InlineKeyboard();
  let hasButton = false;
  if (base) {
    const params = new URLSearchParams();
    if (query?.province) params.set('province', query.province);
    if (query?.city) params.set('city', query.city);
    if (query?.priceTag) params.set('priceTag', String(query.priceTag));
    if (botId) params.set('botId', botId);
    // 每次生成的链接都不同，避免 Telegram 复用已打开的小程序页面导致切换卡片不刷新
    params.set('_t', String(Date.now()));
    const qs = params.toString();
    const url = query?.keyword
      ? `${base}/mini-app/album/${encodeURIComponent(query.keyword)}${
          qs ? `?${qs}` : ''
        }`
      : `${base}/mini-app/huiyan.html${qs ? `?${qs}` : ''}`;
    if (url.startsWith('https://')) {
      kb.webApp('地区查询', url);
    } else {
      kb.url('地区查询', url);
    }
    hasButton = true;
  }
  if (supportUrl) {
    kb.url('联系客服', supportUrl);
    hasButton = true;
  }
  return hasButton ? kb : undefined;
}

const WAITING_PHRASES = [
  '请稍等，我现在帮你调取一下资料～',
  '稍等一下，正在为你查询资料～',
  '好的，请稍等，我马上帮你查一下～',
];
function waitingPhrase(): string {
  return WAITING_PHRASES[Math.floor(Math.random() * WAITING_PHRASES.length)];
}

function collectMedia(list: any): { url: string; sourceUrl?: string }[] {
  const seen = new Set<string>();
  const result: { url: string; sourceUrl?: string }[] = [];
  for (const m of Array.isArray(list) ? list : []) {
    const url = m && typeof m.url === 'string' ? m.url : '';
    if (!/^https?:\/\//.test(url) && !isHuiyanLocalMediaUrl(url)) {
      continue;
    }
    const sourceUrl =
      m && typeof m.sourceUrl === 'string' && /^https?:\/\//.test(m.sourceUrl)
        ? m.sourceUrl
        : '';
    const key = sourceUrl || url;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ url, ...(sourceUrl ? { sourceUrl } : {}) });
  }
  return result;
}

async function mapLimit<T, R>(
  list: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(list.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, list.length) },
    async () => {
      while (next < list.length) {
        const i = next++;
        results[i] = await fn(list[i], i);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

async function sendAlbumCard(ctx: MyContext, it: any): Promise<void> {
  const caption = albumCaption(it);
  const images = collectMedia(it.images);
  const videos = collectMedia(it.videos);
  const allMedia = [
    ...images.map((m) => ({
      type: 'photo' as const,
      url: m.url,
      sourceUrl: m.sourceUrl,
    })),
    ...videos.map((m) => ({
      type: 'video' as const,
      url: m.url,
      sourceUrl: m.sourceUrl,
    })),
  ];
  if (!allMedia.length) {
    await ctx.reply(caption, { parse_mode: 'HTML' } as any);
    return;
  }

  // Telegram 相册单组最多 10 个媒体，推荐卡片只取前 10 个，避免发送多组散图
  const MAX_MEDIA = 10;
  // Telegram 单次上传请求体上限约 50MB，预留 multipart 开销
  const MAX_GROUP_BYTES = 48 * 1024 * 1024;
  const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
  const selectedMedia = allMedia.slice(0, MAX_MEDIA);
  let captionSent = false;

  const sendSingle = async (m: any) => {
    const opts = m.caption ? { caption: m.caption, parse_mode: 'HTML' } : {};
    if (m.type === 'photo') {
      await ctx.replyWithPhoto(m.media, opts as any);
    } else {
      await ctx.replyWithVideo(m.media, opts as any);
    }
    if (m.caption) captionSent = true;
  };

  const attachCaption = (m: any) => {
    if (!captionSent && !m.caption) {
      m.caption = caption;
      m.parse_mode = 'HTML';
    }
    return m;
  };

  // 相册发送失败不拆分重试，避免打散或重复发送，直接跳过
  const sendMediaList = async (list: any[]): Promise<void> => {
    if (!list.length) return;
    if (list.length === 1) {
      try {
        await sendSingle(list[0]);
      } catch (err: any) {
        debug('发送卡片媒体失败: %s', err?.description || err?.message);
      }
      return;
    }
    try {
      await ctx.replyWithMediaGroup(list as any);
      if (list.some((m) => m.caption)) captionSent = true;
    } catch (err: any) {
      debug('发送相册失败，直接跳过: %s', err?.description || err?.message);
    }
  };

  const downloaded = await mapLimit(selectedMedia, 1, async (m) => ({
    m,
    src: await mediaSource(m.url),
  }));

  const good: any[] = [];
  let totalBytes = 0;
  for (const r of downloaded) {
    if (!r.src) continue;
    const { file, size } = r.src;
    if (r.m.type === 'photo' && size > MAX_PHOTO_BYTES) {
      debug(
        '跳过超出图片大小上限的媒体: %s (%d bytes)',
        String(r.m.url).slice(0, 100),
        size,
      );
      continue;
    }
    if (totalBytes + size > MAX_GROUP_BYTES) {
      debug(
        '跳过超出媒体组大小上限的媒体: %s (%d bytes)',
        String(r.m.url).slice(0, 100),
        size,
      );
      continue;
    }
    totalBytes += size;
    good.push({ type: r.m.type, media: file });
  }

  if (good.length) {
    attachCaption(good[0]);
    await sendMediaList(good);
  }

  if (!captionSent) {
    await ctx.reply(caption, { parse_mode: 'HTML' } as any).catch(() => {});
  }
}

const aiReply: Middleware<MyContext> = async (ctx, next) => {
  if (!(await isAiEnabled())) return next();
  const msg = ctx.message;
  if (!msg || ctx.chat?.type !== 'private') return next();
  // 母机器人只负责克隆分发
  if (ctx.currentBot?.isCreatedByAdmin) return next();

  const userId = ctx.from?.id ?? ctx.chat.id;
  if (!msg.text) {
    const mediaKind = [
      'photo',
      'video',
      'video_note',
      'sticker',
      'animation',
      'document',
      'voice',
      'audio',
    ].find((k) => Boolean((msg as any)[k]));
    if (!mediaKind) return next();
    if (!allowRate(userId)) {
      debug('用户 %d 触发频率限制，忽略消息', userId);
      return;
    }
    debug('收到非文字消息 user=%d type=%s', userId, mediaKind);
    const kb = albumKeyboard(
      undefined,
      ctx.currentBot?._id ? String(ctx.currentBot._id) : undefined,
    );
    await ctx
      .reply(
        '暂时不支持发送图片、视频或表情包查询哦～ 请把相册编号（例如 T12345）复制发给我，我帮你查对应的信息；也可以点击下方【地区查询】按钮按地区筛选。',
        { ...(kb ? { reply_markup: kb } : {}) } as any,
      )
      .catch(() => {});
    return;
  }

  const text = msg.text.trim();
  if (!text || text.startsWith('/')) return next();
  if (!allowRate(userId)) {
    debug('用户 %d 触发频率限制，忽略消息', userId);
    return;
  }
  if (busyUsers.has(userId)) {
    debug('用户 %d 上一条仍在处理，忽略重复消息', userId);
    return;
  }
  busyUsers.add(userId);
  debug('收到私聊消息 user=%d len=%d', userId, text.length);

  await ctx.replyWithChatAction('typing').catch(() => {});
  const history = Array.isArray(ctx.session.aiHistory)
    ? ctx.session.aiHistory
    : [];
  const shownEntries = recentShownAlbums(ctx.session, Date.now());
  const shownAlbumIds = shownEntries.map((e) => e.id);

  try {
    let waitingSent = false;
    const { reply, items, attachEntry, entryQuery } = await chatWithAi(
      history,
      text.length > 1000 ? text.slice(0, 1000) : text,
      {
        shownAlbumIds,
        botId: ctx.currentBot?._id ? String(ctx.currentBot._id) : undefined,
        supportUsername: (ctx.currentBot as any)?.supportUsername,
        onSearchStart: async (leadText?: string) => {
          debug('AI 准备查询并发送等待话术 user=%d', userId);
          if (waitingSent) return;
          waitingSent = true;
          await ctx.reply(leadText || waitingPhrase()).catch(() => {});
        },
      },
    );
    ctx.session.aiHistory = [
      ...history,
      { role: 'user' as const, content: text.slice(0, 500) },
      { role: 'assistant' as const, content: reply.slice(0, 1000) },
    ].slice(-8);

    const entryKb = attachEntry
      ? albumKeyboard(
          entryQuery,
          ctx.currentBot?._id ? String(ctx.currentBot._id) : undefined,
          toSupportUrl((ctx.currentBot as any)?.supportUsername),
        )
      : undefined;

    const sentAlbumIds = new Set<string>();
    const albums: any[] = [];
    for (const it of items) {
      const key = albumKey(it);
      if (key) {
        if (sentAlbumIds.has(key)) continue;
        sentAlbumIds.add(key);
      }
      albums.push(it);
    }

    const finalReply = albums.length
      ? `${reply}\n\n如果看中哪个，请复制编号联系客服安排～`
      : reply;
    const sendText = async () => {
      await ctx.reply(finalReply, {
        link_preview_options: { is_disabled: true },
        ...(entryKb ? { reply_markup: entryKb } : {}),
      } as any);
    };

    debug(
      'AI 回复已生成 user=%d items=%d attachEntry=%s',
      userId,
      albums.length,
      Boolean(attachEntry),
    );
    if (!albums.length) {
      await sendText();
    } else {
      for (const it of albums) {
        debug('发送推荐卡片 user=%d album=%s', userId, albumKey(it));
        await sendAlbumCard(ctx, it);
      }
      // 推荐卡片发完后，再发总结话术 + 地区查询按钮
      await sendText();
      const now = Date.now();
      const newIds = new Set(albums.map(albumKey).filter(Boolean));
      const kept = recentShownAlbums(ctx.session, now).filter(
        (e) => !newIds.has(e.id),
      );
      ctx.session.aiShownAlbums = [
        ...kept,
        ...Array.from(newIds).map((id) => ({ id, at: now })),
      ].slice(-SHOWN_MAX);
    }
    debug('AI 回复发送完成 user=%d', userId);
  } catch (err: any) {
    debug('AI 回复失败: %s', err?.message || err);
    await ctx
      .reply('AI 客服暂时开小差了，请稍后再试，或点击「地区查询」手动筛选。')
      .catch(() => {});
  } finally {
    busyUsers.delete(userId);
  }
};

export default aiReply;
