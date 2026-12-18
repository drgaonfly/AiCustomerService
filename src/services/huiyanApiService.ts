/**
 * 汇言 HTTP 接口封装（不依赖桌面端 UI 自动化）
 *
 * 登录：POST {base}/auth/login  { username, password } → result.token
 * 列表：POST {base}/albums?focus=home  { province, city, area, page:{size,current}, ... }
 *
 * 上游地址固定为 HUIYAN_API_BASE（默认 https://a.timi.kim/api），
 * 不接受客户端任意地址，避免把服务端当开放代理/SSRF。
 */

import fetch from 'node-fetch';
import createDebug from 'debug';
import HuiyanSyncSetting from '../models/huiyanSyncSetting';

const debug = createDebug('service:huiyan');

export const HUIYAN_API_BASE = (
  process.env.HUIYAN_API_BASE || 'https://a.timi.kim/api'
).replace(/\/+$/, '');

const REQUEST_TIMEOUT_MS = 30_000;

export class HuiyanHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  token?: string;
}

// 到 a.timi.kim 的 TLS 握手偶尔会被重置，属于链路抖动，重试即可
const RETRYABLE_ERROR_RE =
  /disconnected before secure TLS|socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|network|fetch failed/i;
const REQUEST_ATTEMPTS = 3;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(path: string, options: RequestOptions): Promise<any> {
  const url = `${HUIYAN_API_BASE}${path}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const body =
    options.method === 'GET' || options.body === undefined
      ? undefined
      : JSON.stringify(options.body);

  let res: Awaited<ReturnType<typeof fetch>> | undefined;
  for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      res = await fetch(url, {
        method: options.method || 'POST',
        headers,
        body,
        signal: controller.signal as any,
      });
      break;
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new HuiyanHttpError(504, '请求汇言接口超时');
      }
      const message = err?.message || String(err);
      if (attempt < REQUEST_ATTEMPTS && RETRYABLE_ERROR_RE.test(message)) {
        debug('请求失败，第 %d 次重试: %s', attempt, message);
        await sleep(600 * attempt);
        continue;
      }
      throw new HuiyanHttpError(502, `无法连接汇言接口：${message}`);
    } finally {
      clearTimeout(timer);
    }
  }
  if (!res) {
    throw new HuiyanHttpError(502, '无法连接汇言接口：重试后仍失败');
  }

  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new HuiyanHttpError(
      res.status,
      `汇言接口返回的不是 JSON。HTTP ${res.status}：${text.slice(0, 300)}`,
    );
  }

  debug(
    '%s %s → HTTP %s code=%s',
    options.method || 'POST',
    path,
    res.status,
    data?.code,
  );

  if (!res.ok) {
    throw new HuiyanHttpError(
      res.status,
      data?.msg || data?.message || `HTTP ${res.status}`,
    );
  }
  return data;
}

export interface HuiyanLoginResult {
  token: string;
  account: any;
  raw: any;
}

export async function huiyanLogin(
  username: string,
  password: string,
): Promise<HuiyanLoginResult> {
  const data = await request('/auth/login', {
    method: 'POST',
    body: { username, password },
  });

  const token = data?.result?.token;
  if (String(data?.code) !== '200' || !token) {
    throw new HuiyanHttpError(
      401,
      data?.msg || '登录失败：响应中没有 result.token 或 code 不是 200',
    );
  }
  return { token, account: data?.result?.account ?? null, raw: data };
}

export interface HuiyanAlbumQuery {
  creatorId: string | null;
  province: string;
  city: string;
  area: string;
  keyword?: string;
  priceTag: number | null;
  workStatus: number;
  page: { size: number; current: number };
}

export function normalizeAlbumQuery(input: any): HuiyanAlbumQuery {
  const str = (v: any) => String(v ?? '').trim();
  const nullable = (v: any) => (str(v) === '' ? null : str(v));
  const size = Math.min(Math.max(Number(input?.page?.size) || 10, 1), 50);
  const current = Math.max(Number(input?.page?.current) || 1, 1);
  const workStatusRaw = Number(input?.workStatus);

  const rawPriceTagInput = input?.priceTag;
  const rawPriceTag = Number(rawPriceTagInput);
  const priceTag =
    rawPriceTagInput === null
      ? null
      : rawPriceTag === 1 || rawPriceTag === 2
        ? rawPriceTag
        : 2;

  return {
    creatorId: nullable(input?.creatorId),
    province: str(input?.province),
    city: str(input?.city),
    area: str(input?.area),
    keyword: str(input?.keyword),
    priceTag,
    workStatus: Number.isFinite(workStatusRaw) ? workStatusRaw : 1,
    page: { size, current },
  };
}

export function isDaQuanAlbum(it: any): boolean {
  const raw = it?.priceTag;
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return true;
  }
  return Number(raw) === 2;
}

function filterDaQuanResponse(
  data: any,
  pageSize: number,
  pageCurrent = 1,
): any {
  const result = data?.result;
  if (!result || !Array.isArray(result.items)) return data;
  const rawItems = result.items;
  const kept = rawItems.filter(isDaQuanAlbum);
  const removed = rawItems.length - kept.length;
  const rawTotal = Number(result.total);
  let total = Number.isFinite(rawTotal) ? rawTotal : kept.length;

  if (!kept.length) {
    if (pageCurrent === 1 && (removed > 0 || rawItems.length === 0)) {
      // 上游 total 会把中圈也算进去；第一页已经没有大圈时直接按 0 处理
      return {
        ...data,
        result: { ...result, items: [], total: 0, pages: 1 },
      };
    }
    if (removed > 0) total = Math.max(0, total - removed);
    return {
      ...data,
      result: { ...result, items: kept, total, pages: 1 },
    };
  }

  if (removed > 0) {
    total = Math.max(kept.length, total - removed);
  } else if (pageCurrent === 1 && rawItems.length < pageSize) {
    // 第一页不足一页，说明结果已经取完，以实际条数为准
    total = kept.length;
  }
  const pages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  if (total !== rawTotal || removed > 0) {
    return {
      ...data,
      result: {
        ...result,
        items: kept,
        total,
        pages,
      },
    };
  }
  return data;
}

interface HuiyanAlbumsOptions {
  /** 是否在返回前过滤中圈并修正统计，默认 true */
  filterDaQuan?: boolean;
}

export async function huiyanAlbums(
  token: string,
  query: HuiyanAlbumQuery,
  options?: HuiyanAlbumsOptions,
) {
  const data = await request('/albums?focus=home', {
    method: 'POST',
    token,
    body: query,
  });
  if (options?.filterDaQuan === false) return data;
  return filterDaQuanResponse(data, query.page.size, query.page.current);
}

// ────────────────────────────────────────────────────────────
// 服务端账号（bot 查询用）：token 缓存 + 过期自动重登
// ────────────────────────────────────────────────────────────
const SERVER_TOKEN_TTL_MS = 30 * 60 * 1000;
let serverToken = '';
let serverTokenAt = 0;

export async function getServerCredentials(): Promise<{
  username: string;
  password: string;
  source: 'db' | 'env' | 'none';
}> {
  try {
    const doc: any = await HuiyanSyncSetting.findOne({ key: 'default' }).lean();
    const dbUser = String(doc?.huiyanUsername || '').trim();
    const dbPass = String(doc?.huiyanPassword || '').trim();
    if (dbUser && dbPass) {
      return { username: dbUser, password: dbPass, source: 'db' };
    }
  } catch (err: any) {
    debug('读取后台汇言账号失败: %s', err?.message || err);
  }
  const envUser = String(process.env.HUIYAN_USERNAME || '').trim();
  const envPass = String(process.env.HUIYAN_PASSWORD || '').trim();
  if (envUser && envPass) {
    return { username: envUser, password: envPass, source: 'env' };
  }
  return { username: '', password: '', source: 'none' };
}

export function resetServerTokenCache() {
  serverToken = '';
  serverTokenAt = 0;
}

async function serverLogin(): Promise<string> {
  const creds = await getServerCredentials();
  if (!creds.username || !creds.password) {
    throw new HuiyanHttpError(
      500,
      '服务端未配置汇言账号，请在后台「爬取任务 → 汇言登录账号」或 .env 设置 HUIYAN_USERNAME / HUIYAN_PASSWORD',
    );
  }
  const { token } = await huiyanLogin(creds.username, creds.password);
  serverToken = token;
  serverTokenAt = Date.now();
  debug(
    '服务端汇言账号登录成功（来源：%s）',
    creds.source === 'db' ? '后台配置' : '.env',
  );
  return token;
}

export async function getServerToken(force = false): Promise<string> {
  if (
    !force &&
    serverToken &&
    Date.now() - serverTokenAt < SERVER_TOKEN_TTL_MS
  ) {
    return serverToken;
  }
  return serverLogin();
}

export async function huiyanAlbumsWithServerToken(
  query: HuiyanAlbumQuery,
  options?: HuiyanAlbumsOptions,
) {
  let token = await getServerToken();
  try {
    const data = await huiyanAlbums(token, query, options);
    if (String(data?.code) === '401' || String(data?.code) === '403') {
      throw new HuiyanHttpError(401, 'token 已过期');
    }
    return data;
  } catch (err) {
    if (
      err instanceof HuiyanHttpError &&
      (err.status === 401 || err.status === 403)
    ) {
      token = await getServerToken(true);
      return huiyanAlbums(token, query, options);
    }
    throw err;
  }
}
