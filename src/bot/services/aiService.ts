import fetch from 'node-fetch';
import createDebug from 'debug';
import fs from 'fs';
import path from 'path';
import { findDaQuanAlbumsForAi } from '../../services/huiyanAlbumService';
import AiConfig from '../../models/aiConfig';
import PrivateKnowledge from '../../models/privateKnowledge';
import { AI_PROVIDERS, normalizeProvider } from '../../services/aiProviders';

const debug = createDebug('bot:ai');

const REQUEST_TIMEOUT_MS = 45_000;
const MAX_TOOL_ROUNDS = 3;
const ALBUM_PAGE_SIZE = 5;
// 超过该总数或未指定地区时，不自动群发媒体卡片，降级为文字概括 + 小程序入口
const MEDIA_TOTAL_LIMIT = 20;

export interface AiHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiEntryQuery {
  province?: string;
  city?: string;
  keyword?: string;
  priceTag?: number;
}

export interface AiReplyResult {
  reply: string;
  items: any[];
  /** 需要附带小程序入口按钮（部分推荐/未精确到区） */
  attachEntry: boolean;
  /** 本次查询条件，用于给地区查询链接带上筛选参数 */
  entryQuery?: AiEntryQuery;
}

interface OpenAiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  knowledge: string;
  /** 该模型在 chat/completions 下需要 reasoning_effort: 'none' 才允许工具调用 */
  reasoningNone?: boolean;
  /** 该模型不接受自定义 temperature */
  omitTemperature?: boolean;
}

type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
};

function loadKnowledgeFile(): string {
  const file = path.join(process.cwd(), 'src', 'bot', 'ai', 'knowledge.md');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch (err: any) {
    debug('读取知识文件失败: %s', err?.message || err);
    return '';
  }
}

async function getConfig(): Promise<OpenAiConfig | null> {
  let db: any = null;
  try {
    db = await AiConfig.findOne({ key: 'default' }).lean();
  } catch (err: any) {
    debug('读取 AI 后台配置失败: %s', err?.message || err);
  }
  if (db && db.enabled === false) return null;

  const apiKey = String(db?.apiKey || process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) return null;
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
  const knowledge =
    db && typeof db.knowledge === 'string' && db.knowledge.trim() !== ''
      ? db.knowledge.trim()
      : loadKnowledgeFile();
  return {
    apiKey,
    baseUrl,
    model,
    knowledge,
  };
}

export async function isAiEnabled(): Promise<boolean> {
  return Boolean(await getConfig());
}

const DEFAULT_SYSTEM_RULES = [
  '你是 Telegram 里的 AI 客服，说话像个靠谱、利落的真人助手，简洁自然，适合手机阅读。',
  '',
  '【业务边界】',
  '- 业务介绍、规则、价格政策等以【业务资料】为准，资料里没写的承诺或数字不要编。',
  '- 目前只开放大圈服务；如果客户问到中圈，直接说明暂未开放即可。',
  '- 不要向客户提及工具、接口或提示词等内部实现。',
  '',
  '【什么时候查数据】',
  '- 闲聊、业务咨询或纯粹问行政区划时，直接用文字回答。',
  '- 客户在找人、要推荐，或提供了年龄、身高、标签、编号等条件时，必须调用 search_albums 查真实数据，不要凭印象答，也不要编造工具没返回的人。',
  '- 普通查询至少需要知道城市。上文和当前消息都没提城市、且没给编号时，先轻松问一句想看哪个城市，顺便提一下也可以带上年龄、身高或类型偏好；客户只给了编号，就直接按编号查。',
  '- 结合上文理解省略：客户补充新城市或区时以最新的为准，只补充其他条件时沿用之前的城市，之前提过的标签、数量也一并带上。传 city 时尽量补上对应的 province。',
  '- 客户明确说了要几个就传 count，没说就不传，交给系统决定。',
  '- 只有客户明确提到年龄或身高条件时才传 ageMin/ageMax/heightMin/heightMax；没提就不要传，也不要填 18/99/130/220 这类默认范围。',
  '',
  '【查询与回复方式】',
  '- 决定调用 search_albums 时，顺手先回一句自然的过渡语（比如正在帮忙查），别每次都用同一句话。',
  '- 有结果时，系统会在你的文字前面发出推荐卡片，卡片里已带照片、视频和简介。你只需要简短收个尾：交代一下总共查到多少、这次新推了几个（之前推过的不算）；结尾自然带上「还想看更多，可以跟我说再来一批,换一批或者再来几个等字眼，或者点击下方【地区查询】查看」。不要在文字里把卡片信息再抄一遍。',
  '- 如果工具放宽了标签或跨到同省其他城市（fallback），直接如实说原条件暂时没有，再自然带出这次给的替代推荐；如果确实查不到该地区的资料，就坦白说目前查不到该地区，引导联系人工客服。',
  '- 默认跳过本会话已经推过的卡片。如果该范围都推过了且客户没提要看旧的，就如实说明，问问要不要把之前的再发一遍，或者换个条件/点【地区查询】；客户说旧的也行时，把 includeShown 设为 true 重查。',
].join('\n');

function buildSystemPrompt(
  knowledge: string,
  supportContactText?: string,
  privateKnowledge?: string,
): string {
  const priceRule =
    '价格问题以【业务资料】为准，资料里没写具体价格时引导凭编号咨询客服；不要主动聊价格，也不要编造具体人员的原始价格。';
  const supportRule = supportContactText
    ? `客户要找人工客服或问联系方式时，直接给出：${supportContactText}。`
    : '目前未配置人工客服联系方式；客户问到时如实说明即可，不要编造。';
  const privateText = String(privateKnowledge || '').trim();
  const privateSection = privateText
    ? [
        '',
        '【机器人专属资料（次级，仅作补充）】',
        privateText,
        '若与【业务资料】冲突，以【业务资料】为准；不冲突时可结合补充。',
      ]
    : [];
  return [
    DEFAULT_SYSTEM_RULES,
    '',
    '【补充规则】',
    `- ${priceRule}`,
    `- ${supportRule}`,
    '',
    '【业务资料】',
    knowledge,
    ...privateSection,
  ].join('\n');
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_albums',
      description:
        '按条件查询平台真实的大圈信息。普通查询至少需要 city（仅按 id 查询时可省略 city）；非找人的普通问题不要调用。',
      parameters: {
        type: 'object',
        properties: {
          province: {
            type: 'string',
            description: '省份（可选），如 广东、上海；传 city 时尽量同时传',
          },
          city: {
            type: 'string',
            description: '城市，如 广州、深圳；只给 id 查询时可省略',
          },
          area: {
            type: 'string',
            description: '区/县，如 天河区、南山区；明确到区时才传',
          },
          tag: {
            type: 'string',
            description: '服务标签/关键词（含上文提到的），未要求时不要传',
          },
          priceTag: {
            type: 'integer',
            enum: [2],
            description: '固定为 2（大圈）',
          },
          count: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: '客户明确指定数量时传，未指定不要传',
          },
          id: {
            type: 'string',
            description: '相册编号，如 T11942 或 11942',
          },
          name: {
            type: 'string',
            description: '名字/昵称，模糊匹配',
          },
          ageMin: {
            type: 'integer',
            minimum: 18,
            maximum: 99,
            description: '客户要求的最小年龄；客户没提年龄时不要传',
          },
          ageMax: {
            type: 'integer',
            minimum: 18,
            maximum: 99,
            description: '客户要求的最大年龄；客户没提年龄时不要传',
          },
          heightMin: {
            type: 'integer',
            minimum: 130,
            maximum: 220,
            description: '客户要求的最小身高（cm）；客户没提身高时不要传',
          },
          heightMax: {
            type: 'integer',
            minimum: 130,
            maximum: 220,
            description: '客户要求的最大身高（cm）；客户没提身高时不要传',
          },
          includeShown: {
            type: 'boolean',
            description:
              '是否包含本会话已推荐过的卡片；客户同意看旧的时传 true',
          },
        },
        additionalProperties: false,
      },
    },
  },
];

function timeValue(it: any): number {
  const s = it?.createTime || it?.updateTime;
  const t = s ? Date.parse(String(s).replace(' ', 'T')) : NaN;
  return Number.isFinite(t) ? t : 0;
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

function slimItem(it: any) {
  return {
    id: it.id,
    name: it.name,
    age: ageText(it) || undefined,
    height: it.height,
    weight: it.weight,
    bust: it.bust,
    province: it.province,
    city: it.city,
    area: it.area,
    serviceTags: Array.isArray(it.serviceTags)
      ? it.serviceTags.filter(Boolean).slice(0, 8)
      : [],
    description: it.description
      ? String(it.description).slice(0, 80)
      : undefined,
    createTime: it.createTime,
  };
}

function albumTagValues(it: any): string[] {
  const raw = it?.serviceTags;
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[,，、/|]+/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function albumMatchesTag(it: any, tagLower: string): boolean {
  return albumTagValues(it).some((v) => {
    const s = v.toLowerCase();
    return s === tagLower || s.includes(tagLower);
  });
}

interface ItemFilter {
  id: string;
  name: string;
  ageMin?: number;
  ageMax?: number;
  heightMin?: number;
  heightMax?: number;
}

function normalizeAlbumId(v: any): string {
  return String(v ?? '')
    .trim()
    .replace(/^T/i, '')
    .replace(/^0+(?=\d)/, '');
}

function optionalInt(v: any): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

function itemHeight(it: any): number {
  const n = Number(String(it?.height ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

function matchesItemFilter(it: any, filter: ItemFilter): boolean {
  if (filter.id && normalizeAlbumId(it?.id) !== filter.id) return false;
  if (
    filter.name &&
    !String(it?.name ?? '')
      .toLowerCase()
      .includes(filter.name)
  ) {
    return false;
  }
  if (filter.ageMin !== undefined || filter.ageMax !== undefined) {
    const m = /(\d+)/.exec(ageText(it));
    const age = m ? Number(m[1]) : NaN;
    if (!Number.isFinite(age)) return false;
    if (filter.ageMin !== undefined && age < filter.ageMin) return false;
    if (filter.ageMax !== undefined && age > filter.ageMax) return false;
  }
  if (filter.heightMin !== undefined || filter.heightMax !== undefined) {
    const h = itemHeight(it);
    if (!Number.isFinite(h)) return false;
    if (filter.heightMin !== undefined && h < filter.heightMin) return false;
    if (filter.heightMax !== undefined && h > filter.heightMax) return false;
  }
  return true;
}

const RECOMMEND_LIMIT = 3;

function shuffle<T>(list: T[]): T[] {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function albumKey(it: any): string {
  return it?.id !== undefined && it?.id !== null ? String(it.id).trim() : '';
}

interface AlbumScope {
  province: string;
  city: string;
  area: string;
  tag: string;
}

const MUNICIPALITIES = ['北京', '上海', '天津', '重庆'];

async function fetchDaQuanItems(scope: AlbumScope): Promise<any[]> {
  const { province, city, area, tag } = scope;
  const tagLower = tag.toLowerCase();
  const items = await findDaQuanAlbumsForAi({ province, city, area });
  const filtered = tagLower
    ? items.filter((it) => albumMatchesTag(it, tagLower))
    : items;
  filtered.sort((a, b) => timeValue(b) - timeValue(a));
  return filtered;
}

function scopeKey(scope: AlbumScope): string {
  return [scope.province, scope.city, scope.area, scope.tag].join('|');
}

async function searchAlbums(
  args: any,
  shownIds?: Set<string>,
): Promise<{
  slim: any[];
  raw: any[];
  total: number;
  alreadyShown: number;
  allowMedia: boolean;
  partial: boolean;
  includeShown: boolean;
  requested: AlbumScope;
  scope: AlbumScope;
  fallback?: {
    reason: 'no_result';
    removed: 'area' | 'city' | 'tag';
    otherCity: boolean;
    relaxedTag: boolean;
  };
}> {
  const requested: AlbumScope = {
    province: String(args?.province ?? '').trim(),
    city: String(args?.city ?? '').trim(),
    area: String(args?.area ?? '').trim(),
    tag: String(args?.tag ?? '').trim(),
  };
  const ageMinRaw = optionalInt(args?.ageMin);
  const ageMaxRaw = optionalInt(args?.ageMax);
  const heightMinRaw = optionalInt(args?.heightMin);
  const heightMaxRaw = optionalInt(args?.heightMax);
  const ageUnfiltered =
    (ageMinRaw === undefined || ageMinRaw <= 18) &&
    (ageMaxRaw === undefined || ageMaxRaw >= 99);
  const heightUnfiltered =
    (heightMinRaw === undefined || heightMinRaw <= 130) &&
    (heightMaxRaw === undefined || heightMaxRaw >= 220);
  const filter: ItemFilter = {
    id: normalizeAlbumId(args?.id),
    name: String(args?.name ?? '')
      .trim()
      .toLowerCase(),
    ...(ageUnfiltered ? {} : { ageMin: ageMinRaw, ageMax: ageMaxRaw }),
    ...(heightUnfiltered
      ? {}
      : { heightMin: heightMinRaw, heightMax: heightMaxRaw }),
  };
  const applyFilter = (items: any[]): any[] =>
    items.filter((it) => matchesItemFilter(it, filter));
  const cache = new Map<string, any[]>();
  const runScope = async (scope: AlbumScope): Promise<any[]> => {
    const key = scopeKey(scope);
    const cached = cache.get(key);
    if (cached) return cached;
    const items = await fetchDaQuanItems(scope);
    cache.set(key, items);
    return items;
  };
  const includeShown = Boolean(args?.includeShown);
  const shownHit = (it: any) => {
    const key = albumKey(it);
    return Boolean(key && shownIds?.has(key));
  };
  const freshOf = (items: any[]) =>
    shownIds?.size && !filter.id && !includeShown
      ? items.filter((it) => !shownHit(it))
      : items;

  let usedScope: AlbumScope = { ...requested };
  let usedItems = applyFilter(await runScope(requested));
  let fallback:
    | {
        reason: 'no_result';
        removed: 'area' | 'city' | 'tag';
        otherCity: boolean;
        relaxedTag: boolean;
      }
    | undefined;

  let reason: 'no_result' | null = null;
  if (usedItems.length === 0) {
    reason = 'no_result';
  }

  if (reason) {
    const candidates: {
      scope: AlbumScope;
      removed: 'area' | 'city' | 'tag';
    }[] = [];
    const planned = new Set<string>([scopeKey(requested)]);
    const addCandidate = (
      scope: AlbumScope,
      removed: 'area' | 'city' | 'tag',
    ) => {
      const key = scopeKey(scope);
      if (planned.has(key)) return;
      planned.add(key);
      candidates.push({ scope, removed });
    };

    if (requested.area) {
      addCandidate({ ...requested, area: '' }, 'area');
    }
    if (requested.province && requested.city) {
      addCandidate(
        {
          province: requested.province,
          city: '',
          area: '',
          tag: requested.tag,
        },
        'city',
      );
    } else if (
      !requested.province &&
      requested.city &&
      MUNICIPALITIES.includes(requested.city)
    ) {
      addCandidate(
        { province: requested.city, city: '', area: '', tag: requested.tag },
        'city',
      );
    }
    if (requested.tag) {
      const baseProvince =
        requested.province ||
        (!requested.province &&
        requested.city &&
        MUNICIPALITIES.includes(requested.city)
          ? requested.city
          : '');
      if (baseProvince) {
        addCandidate(
          { province: baseProvince, city: '', area: '', tag: '' },
          'tag',
        );
      } else if (requested.city) {
        addCandidate(
          { province: '', city: requested.city, area: '', tag: '' },
          'tag',
        );
      }
    }

    let firstNonEmpty:
      | { scope: AlbumScope; items: any[]; removed: 'area' | 'city' | 'tag' }
      | undefined;
    for (const cand of candidates) {
      const items = applyFilter(await runScope(cand.scope));
      if (items.length === 0) continue;
      if (!firstNonEmpty) {
        firstNonEmpty = { scope: cand.scope, items, removed: cand.removed };
      }
      if (!shownIds?.size || freshOf(items).length > 0) {
        usedScope = cand.scope;
        usedItems = items;
        fallback = {
          reason,
          removed: cand.removed,
          otherCity: Boolean(
            requested.city && !cand.scope.city && cand.scope.province,
          ),
          relaxedTag: cand.scope.tag !== requested.tag,
        };
        break;
      }
    }
    if (!fallback && firstNonEmpty) {
      usedScope = firstNonEmpty.scope;
      usedItems = firstNonEmpty.items;
      fallback = {
        reason,
        removed: firstNonEmpty.removed,
        otherCity: Boolean(
          requested.city &&
            !firstNonEmpty.scope.city &&
            firstNonEmpty.scope.province,
        ),
        relaxedTag: firstNonEmpty.scope.tag !== requested.tag,
      };
    }
  }

  const freshItems = freshOf(usedItems);
  const total = usedItems.length;
  const alreadyShown =
    shownIds?.size && !filter.id
      ? usedItems.filter((it) => shownHit(it)).length
      : 0;
  const countRaw = Number(args?.count);
  const explicitCount =
    Number.isFinite(countRaw) && countRaw >= 1
      ? Math.min(Math.floor(countRaw), MEDIA_TOTAL_LIMIT)
      : null;
  // 客户明确指定数量 → 按数量随机推荐；没指定且结果不超过上限 → 全部发送；结果太多 → 随机推荐 3 个并引导查看更多
  const complete = explicitCount === null && total <= MEDIA_TOTAL_LIMIT;
  let sendItems: any[] = [];
  if (freshItems.length > 0) {
    if (explicitCount !== null) {
      sendItems = shuffle(freshItems.slice(0, MEDIA_TOTAL_LIMIT)).slice(
        0,
        explicitCount,
      );
    } else if (complete) {
      sendItems = freshItems.slice(0, MEDIA_TOTAL_LIMIT);
    } else {
      sendItems = shuffle(freshItems.slice(0, ALBUM_PAGE_SIZE)).slice(
        0,
        RECOMMEND_LIMIT,
      );
    }
  }
  return {
    // 让 AI 只看到实际会发出去的卡片，避免文字里提到的人与随后发出的卡片不一致
    slim: sendItems.map(slimItem),
    raw: sendItems,
    total,
    alreadyShown,
    allowMedia: sendItems.length > 0,
    partial: total > 0 && !complete,
    includeShown,
    requested,
    scope: usedScope,
    ...(fallback ? { fallback } : {}),
  };
}

async function callOpenAi(
  cfg: OpenAiConfig,
  messages: ChatMessage[],
  withTools: boolean,
): Promise<any> {
  const doRequest = async (
    reasoningNone: boolean,
    omitTemperature: boolean,
  ) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          ...(omitTemperature ? {} : { temperature: 0.6 }),
          ...(reasoningNone ? { reasoning_effort: 'none' } : {}),
          ...(withTools ? { tools: TOOLS, tool_choice: 'auto' } : {}),
        }),
        signal: controller.signal as any,
      });
      const text = await res.text();
      let data: any;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(`AI 接口返回非 JSON（HTTP ${res.status}）`);
      }
      if (!res.ok) {
        return {
          ok: false as const,
          message:
            data?.error?.message ||
            data?.message ||
            `AI 接口 HTTP ${res.status}`,
        };
      }
      return { ok: true as const, data };
    } catch (err: any) {
      if (err?.name === 'AbortError') throw new Error('AI 接口请求超时');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  // 新一代推理模型在 chat/completions 下使用 function tools 时，
  // 要求 reasoning_effort='none'（且可能不支持自定义 temperature），按报错自动降级重试。
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await doRequest(
      Boolean(cfg.reasoningNone),
      Boolean(cfg.omitTemperature),
    );
    if (result.ok) return result.data;

    // 该模型不接受 chat/completions 下的 function tools，改走 Responses API
    if (/\/v1\/responses|\/responses/i.test(result.message)) {
      throw Object.assign(new Error(result.message), { useResponses: true });
    }

    let retried = false;
    if (/reasoning_effort/i.test(result.message) && !cfg.reasoningNone) {
      cfg.reasoningNone = true;
      retried = true;
    }
    if (/temperature/i.test(result.message) && !cfg.omitTemperature) {
      cfg.omitTemperature = true;
      retried = true;
    }
    if (!retried) throw new Error(result.message);
    debug('AI 接口报错，调整参数重试(%s): %s', attempt + 1, result.message);
  }
  throw new Error('AI 接口重试失败');
}

async function callResponses(
  cfg: OpenAiConfig,
  instructions: string,
  input: any[],
  withTools: boolean,
): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.baseUrl}/responses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        instructions,
        input,
        ...(withTools
          ? {
              tools: TOOLS.map((t) => ({
                type: 'function',
                name: t.function.name,
                description: t.function.description,
                parameters: t.function.parameters,
              })),
            }
          : {}),
      }),
      signal: controller.signal as any,
    });
    const text = await res.text();
    let data: any;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`AI 接口返回非 JSON（HTTP ${res.status}）`);
    }
    if (!res.ok) {
      throw new Error(
        data?.error?.message || data?.message || `AI 接口 HTTP ${res.status}`,
      );
    }
    return data;
  } catch (err: any) {
    if (err?.name === 'AbortError') throw new Error('AI 接口请求超时');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function extractResponsesText(data: any): string {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  const output: any[] = Array.isArray(data?.output) ? data.output : [];
  const parts: string[] = [];
  for (const item of output) {
    if (item?.type === 'message' && Array.isArray(item.content)) {
      for (const c of item.content) {
        if (
          typeof c?.text === 'string' &&
          (c.type === 'output_text' || c.type === 'text')
        ) {
          parts.push(c.text);
        }
      }
    }
  }
  return parts.join('\n').trim();
}

export interface ChatWithAiOptions {
  onSearchStart?: (leadText?: string) => void | Promise<void>;
  shownAlbumIds?: string[];
  botId?: string;
  supportUsername?: string;
}

function formatSupportContact(raw?: string): string {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v) || /^tg:\/\//i.test(v)) return v;
  const handle = v
    .replace(/^@+/, '')
    .replace(/^(?:t\.me|telegram\.me)\//i, '')
    .replace(/^@+/, '')
    .trim();
  return handle ? `@${handle}` : '';
}

export async function chatWithAi(
  history: AiHistoryItem[],
  userText: string,
  options?: ChatWithAiOptions,
): Promise<AiReplyResult> {
  const cfg = await getConfig();
  if (!cfg) throw new Error('AI 客服未启用或未配置 API Key');
  const supportContactText = formatSupportContact(options?.supportUsername);

  let privateKnowledge = '';
  if (options?.botId) {
    try {
      const doc: any = await PrivateKnowledge.findOne({
        bot: options.botId,
      }).lean();
      privateKnowledge = String(doc?.content || '').trim();
    } catch (err: any) {
      debug('读取机器人专属知识库失败: %s', err?.message || err);
    }
  }

  let lastItems: any[] = [];
  let searched = false;
  let mediaAllowed = false;
  let lastEntryQuery: AiEntryQuery | undefined;
  let searchStarted = false;
  let pendingLeadText = '';
  const shownSet = new Set(
    (options?.shownAlbumIds ?? [])
      .map((id) => String(id ?? '').trim())
      .filter(Boolean),
  );

  const runTool = async (name: string, rawArgs: string): Promise<any> => {
    try {
      if (name === 'search_albums') {
        const args = JSON.parse(rawArgs || '{}');
        if (
          !String(args?.city ?? '').trim() &&
          !String(args?.id ?? '').trim()
        ) {
          debug('search_albums 缺少城市，先询问客户: %j', args);
          return {
            ok: false,
            needCity: true,
            error: '缺少 city 且未提供 id，请先向客户询问想看的城市。',
          };
        }
        if (!searchStarted) {
          searchStarted = true;
          try {
            await options?.onSearchStart?.(pendingLeadText || undefined);
          } catch {
            // 忽略过渡话术发送失败
          }
        }
        debug('工具 search_albums 参数: %j', args);
        const found = await searchAlbums(args, shownSet);
        debug(
          '工具 search_albums 结果: total=%d shown=%d alreadyShown=%d includeShown=%s requested=%j scope=%j fallback=%j',
          found.total,
          found.raw.length,
          found.alreadyShown,
          found.includeShown,
          found.requested,
          found.scope,
          found.fallback,
        );
        searched = true;
        mediaAllowed = found.allowMedia;
        lastItems = found.raw;
        const province = found.scope.province;
        const city = found.scope.city;
        lastEntryQuery = {
          ...(province ? { province } : {}),
          ...(city ? { city } : {}),
          priceTag: 2,
        };
        const scopeLabel =
          [province, found.scope.city, found.scope.area]
            .filter(Boolean)
            .join('') || '全部地区';
        const requestedLabel =
          [found.requested.province, found.requested.city, found.requested.area]
            .filter(Boolean)
            .join('') || '全部地区';
        const fb = found.fallback;

        let fallbackInfo = '';
        if (fb) {
          if (fb.removed === 'tag') {
            fallbackInfo = `；原条件 ${requestedLabel}（标签「${
              found.requested.tag
            }」）无结果，已放宽标签${
              fb.otherCity ? '并扩大至同省其他城市' : ''
            }到 ${scopeLabel}`;
          } else if (fb.otherCity) {
            fallbackInfo = `；原地区 ${requestedLabel} 暂无数据，已扩大至同省其他有数据的城市（${scopeLabel}）`;
          } else {
            fallbackInfo = `；原范围 ${requestedLabel} 无结果，已扩大至 ${scopeLabel}`;
          }
        }

        let note = '';
        if (found.total === 0) {
          const byRegion = Boolean(
            found.requested.city || found.requested.province,
          );
          note = byRegion
            ? `${requestedLabel} 暂无匹配数据（total=0）`
            : '按当前条件未找到匹配结果（total=0）';
        } else if (
          found.includeShown &&
          found.alreadyShown > 0 &&
          found.raw.length > 0
        ) {
          note = `${scopeLabel} 共 ${found.total} 条，按客户要求包含已推卡片；本次重新发送 ${found.raw.length} 条（其中 ${found.alreadyShown} 条之前推过）${fallbackInfo}；结尾自然提示：还想看更多，可以跟我说再来一批，或者点击下方【地区查询】查看`;
        } else if (found.raw.length > 0) {
          const skipped = found.alreadyShown
            ? `（另有 ${found.alreadyShown} 条之前推过已跳过）`
            : '';
          note = `${scopeLabel} 共 ${found.total} 条，本次发送 ${found.raw.length} 条新卡片${skipped}${fallbackInfo}；结尾自然提示：还想看更多，可以跟我说再来一批，或者点击下方【地区查询】查看`;
        } else if (found.alreadyShown > 0) {
          note = `${scopeLabel} 共 ${found.total} 条，但 ${found.alreadyShown} 条都已在之前推荐过，本次无新卡片${fallbackInfo}`;
        } else {
          note = `${scopeLabel} 共 ${found.total} 条，本次未发送卡片${fallbackInfo}`;
        }

        return {
          ok: true,
          total: found.total,
          count: found.slim.length,
          shown: found.raw.length,
          alreadyShown: found.alreadyShown,
          includeShown: found.includeShown,
          partial: found.partial,
          requested: {
            province: found.requested.province || undefined,
            city: found.requested.city || undefined,
            area: found.requested.area || undefined,
            tag: found.requested.tag || undefined,
          },
          scope: {
            province: found.scope.province || undefined,
            city: found.scope.city || undefined,
            area: found.scope.area || undefined,
            tag: found.scope.tag || undefined,
          },
          ...(fb ? { fallback: fb } : {}),
          items: found.slim,
          note,
        };
      }
      return { ok: false, error: '未知工具' };
    } catch (err: any) {
      debug('工具执行失败: %s', err?.message || err);
      return { ok: false, error: String(err?.message || err) };
    }
  };

  const finish = (
    content: string | null | undefined,
    fallback: string,
  ): AiReplyResult => {
    const reply = String(content || '').trim() || fallback;
    return {
      reply,
      items: mediaAllowed ? lastItems : [],
      attachEntry: searched,
      ...(lastEntryQuery ? { entryQuery: lastEntryQuery } : {}),
    };
  };

  const systemPrompt = buildSystemPrompt(
    cfg.knowledge,
    supportContactText,
    privateKnowledge,
  );

  const chatBranch = async (): Promise<string | null | undefined> => {
    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...history
        .slice(-8)
        .map((h) => ({ role: h.role, content: h.content }) as ChatMessage),
      { role: 'user', content: userText },
    ];

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const data = await callOpenAi(cfg, messages, true);
      const msg = data?.choices?.[0]?.message;
      if (!msg) throw new Error('AI 返回为空');
      const toolCalls: any[] = Array.isArray(msg.tool_calls)
        ? msg.tool_calls
        : [];

      if (!toolCalls.length) return msg.content;

      if (typeof msg.content === 'string' && msg.content.trim()) {
        pendingLeadText = msg.content.trim().slice(0, 300);
      }
      messages.push({
        role: 'assistant',
        content: msg.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        const result = await runTool(
          tc?.function?.name,
          tc?.function?.arguments || '{}',
        );
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(result),
        });
      }
    }

    const data = await callOpenAi(cfg, messages, false);
    const msg = data?.choices?.[0]?.message;
    return msg?.content;
  };

  const responsesBranch = async (): Promise<string> => {
    const input: any[] = [
      ...history.slice(-8).map((h) => ({ role: h.role, content: h.content })),
      { role: 'user', content: userText },
    ];

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const data = await callResponses(cfg, systemPrompt, input, true);
      const output: any[] = Array.isArray(data?.output) ? data.output : [];
      const toolCalls = output.filter((it) => it?.type === 'function_call');
      if (!toolCalls.length) return extractResponsesText(data);

      const lead = extractResponsesText(data);
      if (lead) pendingLeadText = lead.slice(0, 300);
      input.push(...output);
      for (const tc of toolCalls) {
        const result = await runTool(tc.name, tc.arguments || '{}');
        input.push({
          type: 'function_call_output',
          call_id: tc.call_id || tc.id,
          output: JSON.stringify(result),
        });
      }
    }

    const data = await callResponses(cfg, systemPrompt, input, false);
    return extractResponsesText(data);
  };

  try {
    const content = await chatBranch();
    return finish(content, '抱歉，我没太理解，可以换个说法再发一次吗？');
  } catch (err: any) {
    if (!err?.useResponses) throw err;
    debug('模型需使用 /responses 接口，切换重试: %s', err?.message || err);
    lastItems = [];
    searched = false;
    mediaAllowed = false;
    lastEntryQuery = undefined;
    // 注意保留 searchStarted，避免切换分支后重复发送“请稍等”
    const content = await responsesBranch();
    return finish(
      content,
      '这家暂时没有更多结果了，可以换个地区或打开「地区查询」看看。',
    );
  }
}
