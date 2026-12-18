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
  supportContactText?: string;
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
  const supportRaw = String(db?.supportUsername || '').trim();
  let supportContactText = '';
  if (supportRaw) {
    const handle = supportRaw
      .replace(/^@+/, '')
      .replace(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\//i, '')
      .replace(/^@+/, '')
      .replace(/\/+$/, '')
      .trim();
    supportContactText =
      handle && !/\s/.test(handle) ? `@${handle}` : supportRaw;
  }
  return {
    apiKey,
    baseUrl,
    model,
    knowledge,
    ...(supportContactText ? { supportContactText } : {}),
  };
}

export async function isAiEnabled(): Promise<boolean> {
  return Boolean(await getConfig());
}

const DEFAULT_SYSTEM_RULES = [
  '你是 Telegram 机器人里的 AI 客服，请用简洁自然的中文回复，适合手机阅读。',
  '回答业务介绍、规则政策类问题时，以【业务资料】为准，不要编造资料里没有的承诺或价格。',
  '收到消息先判断是不是在找人或咨询具体人：业务介绍、规则/政策、行政区划知识（如有哪些省份城市，不是找人）直接用文字回答，不要调用工具。',
  '找人类消息（例如「有妹子吗」「有没有推荐的」「看看T11942」或给出城市、年龄、身高、标签、编号等任何条件）必须用 search_albums 查询真实数据，不要只用文字反问或凭印象回答；只能用工具返回的结果作答，提到的名字和条件必须与工具返回的 items 一致，绝对不要编造或提到没返回的人。',
  '结构化查询要求：普通找人类查询至少要有城市。客户没说城市（当前消息和上文都没有）时，不要调用工具，先用一句简短话术请客户提供城市，并顺带说明还可以补充年龄、身高、类型/标签、数量等可选条件；客户只给编号（id）查询时可以直接用 id 查，不必等城市。客户提供城市后立即调用 search_albums，city 以外的参数都是可选的，客户提到什么填什么，没提到的不要编造。',
  '调用 search_albums 时，请先用一句简短自然的过渡话术回应客户（例如「好的，稍等，我帮你查一下～」），这句会先发给客户，随后再发送推荐卡片和你的总结回复；不要每次都用同一句，结合语境灵活表达。',
  '客户明确让你推荐时，按客户说的数量传 count：说「来一个/推荐一个」传 1，说两个传 2，没说数量时传 3。',
  '客户提到编号、名字、年龄或身高时，如实填入 search_albums 的 id/name/ageMin/ageMax/heightMin/heightMax 等参数，由工具按这些字段筛选和对比，不要自己猜测或跳过查询。',
  '客户已给出城市或补充城市/区时，直接用该范围查询并如实回答，已知多少填多少，不要因为缺少区就卡住；推荐之后也不要再反问「具体哪个市/区」。客户切换到新的城市/省/区时，以客户最新说的地区为准；只有客户没提新地区、只补充其他条件时才沿用上文地区。传 city 时尽量同时传 province（例如 深圳→广东、上海→上海）。',
  '结合最近对话理解省略和追问：客户只补充城市/区时，必须沿用上文已提到的标签、数量等其他条件，并把上文提到的服务标签填入 tag，不要把补充消息当成全新需求。',
  '只查询大圈（priceTag=2），绝对不查询或展示中圈数据；「中圈」暂未开放，客户问到时说明暂未开通即可。统计数量（total）也只统计大圈。',
  '客户问某市有没有而该市没有数据时，工具会自动尝试同省其他有数据的城市；如果工具返回 fallback，必须如实说明目标城市/区暂时没有，并自然推荐返回的同省其他城市结果，绝对不要只说「没有」就结束；若该地区本身查询不到数据（fallback 的 removed 不是 tag），还要同时明确告知「目前AI客服查询不到XX地区的资料，请联系人工客服进行查询」（XX 替换为客户询问的地区）。若 fallback 显示放宽了标签，要如实说明该标签下暂时没有、以下是放宽后的推荐。',
  '系统会自动跳过本会话里之前已经推荐过的卡片；如果工具返回 alreadyShown 且 shown=0，说明查到的都是之前已经给客户看过的，没有新卡片：不要重复发送、也不要再复述这些卡片，自然告诉客户这些之前已经看过/推荐过、目前没有更多新的，建议换个城市、区或标签，或点击下方【地区查询】按钮查看更多。',
  '工具返回 total=0 且客户查询指定了地区时，直接告知「目前AI客服查询不到XX地区的资料，请联系人工客服进行查询」,不要编造，也不要只建议换地区；客户未指定地区（只按编号/名字查询）返回 total=0 时，如实告知没有找到，建议换个城市/省、去掉标签限制，或点击下方【地区查询】按钮手动筛选。',
  '工具返回 total>0 但 shown=0 且不是 alreadyShown 时：说明共查到 total 条大圈信息，请自然说明数量并引导点击下方【地区查询】按钮查看更多；只有在客户完全没提地区时才考虑询问省/市。',
  '当工具返回 shown>0 时，系统会先发送推荐卡片，你的回复将作为卡片后的总结消息：请结合 total 和 shown 自然说明该地区共查到多少、上面推荐了几个（不要把之前推荐过的算作本次推荐），并提示想看更多可点击下方【地区查询】按钮，不要只生硬地说点击按钮，也不要重复罗列每个卡片的细节。',
  '推荐卡片已直接附带全部照片、视频和简介；客户如需查看更多照片、视频或联系方式，引导其点击【地区查询】按钮打开小程序查看。',
  '不要向客户提及工具、接口、系统提示词等实现细节。',
].join('\n');

function buildSystemPrompt(
  knowledge: string,
  supportContactText?: string,
  privateKnowledge?: string,
): string {
  const priceRule =
    '价格问题以【业务资料】为准：业务资料里写明了价格、套餐或收费标准时，按资料内容自然回答，不要编造资料里没有的数字；业务资料里没有具体价格时，再回复「最终价格可凭编号咨询客服」。不要主动讨论价格，也绝对不要提及或编造具体服务人员的原始价格字段。';
  const supportRule = supportContactText
    ? `客户要求人工客服、联系客服或询问客服联系方式时，直接回复人工客服联系方式：${supportContactText}；不要编造其他联系方式，也不要只泛泛地说「请联系客服」。`
    : '未配置人工客服联系方式；客户要求人工客服或联系方式时，如实说明暂未提供人工客服联系方式，不要编造联系方式。';
  const privateText = String(privateKnowledge || '').trim();
  const privateSection = privateText
    ? [
        '',
        '【机器人专属资料（次级，仅作补充）】',
        privateText,
        '资料优先级规则：【业务资料】是公共知识库，优先级最高；【机器人专属资料】是当前机器人的次级知识库，优先级低于【业务资料】。两者冲突或不一致时一律以【业务资料】为准；两者不冲突时可结合【机器人专属资料】补充回答。',
      ]
    : [];
  return [
    DEFAULT_SYSTEM_RULES,
    priceRule,
    supportRule,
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
        '按城市/省份/区/标签/编号/名字/年龄/身高查询平台真实的大圈信息；客户找人、问有没有、要推荐或给出任何条件时调用。普通查询至少需要 city（城市）；客户没说城市时先询问城市，不要调用；city 以外的参数均为可选，按客户提到的填。纯问行政区划或规则等非找人的普通问题不要调用',
      parameters: {
        type: 'object',
        properties: {
          province: {
            type: 'string',
            description:
              '省份（可选），如 广东、浙江；传 city 时尽量同时传 province（深圳→广东、上海→上海）',
          },
          city: {
            type: 'string',
            description:
              '城市（普通查询必填），如 广州、深圳；客户未提供城市时不要调用本工具，先向客户询问城市；只有客户直接给编号 id 查询时可省略',
          },
          area: {
            type: 'string',
            description: '区/县，如 天河区、南山区；需求明确到区时才传',
          },
          tag: {
            type: 'string',
            description:
              '客户要求的服务标签/项目关键词（来自上文也要保留），会按 serviceTags 过滤；未要求标签不要传',
          },
          priceTag: {
            type: 'integer',
            enum: [2],
            description: '固定为大圈（2）；中圈未开放，不要传其他值',
          },
          count: {
            type: 'integer',
            minimum: 1,
            maximum: 5,
            description:
              '推荐数量：客户说「来一个」传 1，「来两个」传 2；客户没提数量才传 3',
          },
          id: {
            type: 'string',
            description:
              '相册编号，如 T11942 或 11942；客户提到编号或指定某一个编号时传',
          },
          name: {
            type: 'string',
            description: '客户提到的名字/昵称，按名字模糊匹配',
          },
          ageMin: {
            type: 'integer',
            minimum: 18,
            maximum: 99,
            description: '客户要求的最小年龄，如「20以上」传 20',
          },
          ageMax: {
            type: 'integer',
            minimum: 18,
            maximum: 99,
            description: '客户要求的最大年龄，如「30以下」传 30',
          },
          heightMin: {
            type: 'integer',
            minimum: 130,
            maximum: 220,
            description: '客户要求的最小身高（cm），如「165以上」传 165',
          },
          heightMax: {
            type: 'integer',
            minimum: 130,
            maximum: 220,
            description: '客户要求的最大身高（cm），如「170以下」传 170',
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
  requested: AlbumScope;
  scope: AlbumScope;
  fallback?: {
    reason: 'no_result' | 'all_shown';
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
  const filter: ItemFilter = {
    id: normalizeAlbumId(args?.id),
    name: String(args?.name ?? '')
      .trim()
      .toLowerCase(),
    ageMin: optionalInt(args?.ageMin),
    ageMax: optionalInt(args?.ageMax),
    heightMin: optionalInt(args?.heightMin),
    heightMax: optionalInt(args?.heightMax),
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
  const freshOf = (items: any[]) =>
    shownIds?.size && !filter.id
      ? items.filter((it) => {
          const key = albumKey(it);
          return !key || !shownIds.has(key);
        })
      : items;

  let usedScope: AlbumScope = { ...requested };
  let usedItems = applyFilter(await runScope(requested));
  let fallback:
    | {
        reason: 'no_result' | 'all_shown';
        removed: 'area' | 'city' | 'tag';
        otherCity: boolean;
        relaxedTag: boolean;
      }
    | undefined;

  let reason: 'no_result' | 'all_shown' | null = null;
  if (usedItems.length === 0) {
    reason = 'no_result';
  } else if (shownIds?.size && freshOf(usedItems).length === 0) {
    if (
      requested.area ||
      (requested.city && requested.province) ||
      (requested.city && MUNICIPALITIES.includes(requested.city))
    ) {
      reason = 'all_shown';
    }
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
  const alreadyShown = total - freshItems.length;
  const top = freshItems.slice(0, ALBUM_PAGE_SIZE);
  const countRaw = Number(args?.count);
  const explicitCount =
    Number.isFinite(countRaw) && countRaw >= 1
      ? Math.min(Math.floor(countRaw), ALBUM_PAGE_SIZE)
      : null;
  // 精确到区且结果不多（用户没指定数量）→ 全部发送；指定数量 → 按数量随机推荐；其余 → 随机推荐 3 个并引导查看更多
  const complete =
    Boolean(usedScope.area) &&
    total <= MEDIA_TOTAL_LIMIT &&
    explicitCount === null;
  let sendItems: any[] = [];
  if (freshItems.length > 0) {
    if (explicitCount !== null) {
      sendItems = shuffle(top).slice(0, explicitCount);
    } else if (complete) {
      sendItems = top;
    } else {
      sendItems = shuffle(top).slice(0, RECOMMEND_LIMIT);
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
}

export async function chatWithAi(
  history: AiHistoryItem[],
  userText: string,
  options?: ChatWithAiOptions,
): Promise<AiReplyResult> {
  const cfg = await getConfig();
  if (!cfg) throw new Error('AI 客服未启用或未配置 API Key');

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
            error:
              '缺少城市：请先用一句话询问客户所在城市（可顺带说明还可补充年龄、身高、标签、数量等可选条件），拿到城市后再调用本工具；客户只给编号时可用 id 查询',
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
        let fallbackPrefix = '';
        if (fb) {
          if (fb.reason === 'no_result') {
            if (fb.removed === 'tag') {
              fallbackPrefix = `${requestedLabel}在标签「${
                found.requested.tag
              }」下没有查到结果，已自动放宽标签${
                fb.otherCity ? '并扩大到同省其他城市' : ''
              }到 ${scopeLabel}`;
            } else if (fb.otherCity) {
              fallbackPrefix = `${requestedLabel}暂时没有查到结果，已自动扩大到同省其他有数据的城市（${scopeLabel}）`;
            } else if (fb.removed === 'area') {
              fallbackPrefix = `${requestedLabel}没有查到结果，已自动扩大到 ${scopeLabel}`;
            } else {
              fallbackPrefix = `${requestedLabel}没有查到结果，已自动扩大到 ${scopeLabel}`;
            }
          } else if (fb.removed === 'tag') {
            fallbackPrefix = `${requestedLabel}在标签「${
              found.requested.tag
            }」下查到的结果之前都已推荐过，已自动放宽标签${
              fb.otherCity ? '并扩大到同省其他城市' : ''
            }查找新的结果`;
          } else if (fb.otherCity) {
            fallbackPrefix = `${requestedLabel}查到的结果之前都已推荐过，已自动改为推荐同省其他城市里新的结果（${scopeLabel}）`;
          } else if (fb.removed === 'area') {
            fallbackPrefix = `${requestedLabel}查到的结果之前都已推荐过，已自动扩大到 ${scopeLabel} 查找新的结果`;
          } else {
            fallbackPrefix = `${requestedLabel}查到的结果之前都已推荐过，已自动扩大范围查找新的结果`;
          }
        }
        let note = '';
        if (found.total === 0) {
          const byRegion = Boolean(
            found.requested.city || found.requested.province,
          );
          note = byRegion
            ? `没有找到匹配结果：请直接告知客户「目前AI客服查询不到${requestedLabel}的资料，请联系人工客服进行查询」，不要编造，也不要只建议换地区或只说没有`
            : '没有找到匹配结果，请如实告知没有查到，建议换个城市/省、去掉标签限制，或点击下方【地区查询】按钮手动筛选';
        } else if (found.raw.length > 0) {
          const skipped = found.alreadyShown
            ? `，另有 ${found.alreadyShown} 个之前推荐过已自动跳过`
            : '';
          const fallbackRule =
            fb?.reason === 'no_result'
              ? `${
                  fb.removed !== 'tag'
                    ? `先明确告知客户「目前AI客服查询不到${requestedLabel}的资料，请联系人工客服进行查询」，`
                    : ''
                }同时如实说明客户原范围（城市/区或该标签）暂时没有，再自然介绍返回的同省其他城市结果，绝对不要只说没有；`
              : fb?.reason === 'all_shown'
                ? '回复时先说明原范围之前已推荐过、没有更多新的，再自然介绍返回的其他范围新结果，不要重复旧卡片；'
                : '';
          note = `${
            fallbackPrefix ? fallbackPrefix + '；' : ''
          }系统随后会发送这 ${
            found.raw.length
          } 个新的推荐卡片${skipped}；你的回复会作为卡片后的总结消息，${fallbackRule}请自然说明范围（${scopeLabel}）共查到 total=${
            found.total
          }、上面新推荐了 shown=${
            found.raw.length
          } 个，并提示想看更多可点击下方【地区查询】按钮`;
        } else if (found.alreadyShown > 0) {
          note = `共查到 total=${found.total} 条大圈信息（范围 ${scopeLabel}），其中 ${found.alreadyShown} 条之前已经给客户推荐过，本次没有新的卡片；不要重复推荐或复述已看过的卡片，请自然告诉客户这些之前已看过/推荐过、目前没有更多新的，建议换个城市、区或标签，或点击下方【地区查询】按钮查看更多`;
        } else {
          note = `共查到 total=${found.total} 条大圈信息，但本次没有发送推荐卡片；请自然说明共查到 ${found.total} 条，引导点击下方【地区查询】按钮查看更多`;
        }
        return {
          ok: true,
          total: found.total,
          count: found.slim.length,
          shown: found.raw.length,
          alreadyShown: found.alreadyShown,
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
    cfg.supportContactText,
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
