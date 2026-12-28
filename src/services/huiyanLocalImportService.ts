import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import HuiyanAlbum, {
  normalizeServiceTags,
  toAlbumSortTime,
} from '../models/huiyanAlbum';
import { CHINA_PROVINCE_CITIES } from '../constants/chinaRegions';
import {
  reverseGeocodeCoordinates,
  ReverseGeocodeResult,
} from './ipGeoaddress';
import {
  huiyanAlbumMediaDir,
  huiyanAlbumMediaUrlPrefix,
} from './huiyanMediaService';

const execFileAsync = promisify(execFile);

const MEDIA_KEY =
  'dc7f7fbb4f36fbb43071882d4a1ae7a514996adcb21464e6988eccaa64aa3ed3';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MEDIA_NOTE_TYPES = new Set([
  'NOTE_TYPE_IMAGE',
  'NOTE_TYPE_VIDEO',
  'NOTE_TYPE_ZSVIDEO',
  'NOTE_TYPE_AUDIO',
]);

const VIDEO_NOTE_TYPES = new Set(['NOTE_TYPE_VIDEO', 'NOTE_TYPE_ZSVIDEO']);
const MUNICIPALITIES = new Set(['北京', '天津', '上海', '重庆']);
const ALLOWED_MEDIA_EXTS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'avif',
  'mp4',
  'webm',
  'mov',
  'mkv',
]);
const AREA_SKIP_WORDS = [
  '小区',
  '社区',
  '园区',
  '景区',
  '校区',
  '厂区',
  '矿区',
  '商务区',
  '商业区',
  '旅游区',
  '度假区',
  '生活区',
  '住宅区',
  '工业区',
  '开发区',
];

interface RegionInfo {
  province: string;
  city: string;
  area: string;
}

export interface LocalImportJob {
  id: string;
  status: 'running' | 'done' | 'error';
  phase: string;
  account: string;
  file: string;
  notesFound: number;
  notesDone: number;
  mediaTotal: number;
  mediaDone: number;
  mediaFailed: number;
  currentTitle: string;
  message: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

let currentJob: LocalImportJob | null = null;

function xorRepeat(dataBuf: Buffer, keyBuf: Buffer): Buffer {
  const out = Buffer.allocUnsafe(dataBuf.length);
  const klen = keyBuf.length;
  for (let i = 0; i < dataBuf.length; i++) {
    out[i] = dataBuf[i] ^ keyBuf[i % klen];
  }
  return out;
}

function decryptMedia(urlStr: string, rawBuf: Buffer): Buffer {
  const keyPath = urlStr.split('/').slice(3).join('/');
  const hmac = crypto
    .createHmac('sha256', Buffer.from(MEDIA_KEY, 'utf8'))
    .update(keyPath, 'utf8')
    .digest();
  const headerLen = rawBuf[0];
  const cipher = rawBuf.subarray(headerLen + 1);
  return xorRepeat(cipher, hmac);
}

function formatUnixTime(ts: any): string {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms + 8 * 3600 * 1000);
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(
    d.getUTCDate(),
  )} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(
    d.getUTCSeconds(),
  )}`;
}

export function extractNotesFromIsarText(text: string): any[] {
  const notes: any[] = [];
  const seen = new Set<string>();
  const marker = '"items":[';
  let searchPos = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const idx = text.indexOf(marker, searchPos);
    if (idx === -1) break;
    searchPos = idx + marker.length;

    let start = -1;
    for (let i = idx - 1; i >= Math.max(0, idx - 512); i--) {
      const ch = text[i];
      if (ch === '{') {
        const head = text.slice(i, idx + marker.length);
        if (
          head.includes('"createTime"') ||
          head.includes('"upId"') ||
          head.includes('"deleteTime"') ||
          i === idx - 1
        ) {
          start = i;
          break;
        }
      }
    }
    if (start === -1) continue;

    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    const limit = Math.min(text.length, start + 200000);

    for (let i = start; i < limit; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) {
          esc = false;
        } else if (ch === '\\') {
          esc = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end === -1) continue;

    const jsonStr = text.slice(start, end);
    if (!jsonStr.includes('NOTE_TYPE_')) continue;

    let obj: any;
    try {
      obj = JSON.parse(jsonStr);
    } catch {
      continue;
    }
    if (!obj || !Array.isArray(obj.items)) continue;

    const upIdMatch = jsonStr.match(/"upId"\s*:\s*(\d+)/);
    const upId = upIdMatch ? upIdMatch[1] : String(obj.upId || '');

    const parsed = normalizeNote(obj, upId);
    const dedupKey =
      parsed.upId ||
      `${parsed.title}|${parsed.text.slice(0, 40)}|${
        parsed.media[0]?.url || ''
      }`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    notes.push(parsed);
  }

  return notes;
}

function normalizeNote(raw: any, upId: string): any {
  const titles: string[] = [];
  const texts: string[] = [];
  const locations: any[] = [];
  const media: any[] = [];

  for (const item of raw.items) {
    const type = item.type || '';
    if (type === 'NOTE_TYPE_TITLE') {
      if (item.content) titles.push(String(item.content).trim());
    } else if (type === 'NOTE_TYPE_TEXT') {
      if (item.content) texts.push(String(item.content).trim());
    } else if (type === 'NOTE_TYPE_LOCATION') {
      locations.push({
        title: item.title || '',
        subTitle: item.subTitle || '',
        coordinates: item.content || '',
      });
    } else if (MEDIA_NOTE_TYPES.has(type) && typeof item.content === 'string') {
      const url = item.content.trim();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        const entry: any = { type, url };
        if (item.duration) entry.duration = item.duration;
        if (item.aspectRatio) entry.aspectRatio = item.aspectRatio;
        if (item.verifyVideo) entry.verifyVideo = true;
        media.push(entry);
      }
    }
  }

  const fallbackTitle =
    texts[0]?.split(/\r?\n/)[0] || `note_${upId || Date.now()}`;
  const title = titles[0] || fallbackTitle;

  return {
    upId,
    createTime: formatUnixTime(raw.createTime),
    updateTime: formatUnixTime(raw.updateTime),
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    offShelf: Boolean(raw.offShelf),
    title,
    text: texts.join('\n\n'),
    locations,
    media,
  };
}

function splitTokens(values: any[]): string[] {
  const tokens: string[] = [];
  for (const value of values) {
    if (value === null || value === undefined) continue;
    for (const part of String(value).split(/[,，]/)) {
      const token = part.trim();
      if (token) tokens.push(token);
    }
  }
  return tokens;
}

function provinceMatch(token: string): string | null {
  const t = String(token || '').trim();
  if (!t) return null;
  for (const { province } of CHINA_PROVINCE_CITIES) {
    if (t === province) return province;
    if (!t.startsWith(province)) continue;
    const rest = t.slice(province.length);
    if (
      /^(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/.test(
        rest,
      )
    ) {
      return province;
    }
  }
  return null;
}

function cityMatch(token: string, cities: string[]): string | null {
  const t = String(token || '').trim();
  if (!t) return null;
  for (const city of cities) {
    if (t === city) return city;
    if (!t.startsWith(city)) continue;
    const rest = t.slice(city.length);
    if (
      rest === '市' ||
      rest === '地区' ||
      rest === '盟' ||
      rest.endsWith('自治州')
    ) {
      return city;
    }
  }
  return null;
}

function areaFromToken(value: string): string {
  const t = String(value || '').trim();
  if (!t) return '';
  if (t.endsWith('自治区') || t.endsWith('特别行政区') || t.endsWith('地区')) {
    return '';
  }
  if (AREA_SKIP_WORDS.some((w) => t.includes(w))) return '';
  const m = /^([\u4e00-\u9fa5]{2,10})(?:区|县|旗)$/.exec(t);
  return m ? m[1] : '';
}

function provinceNeedles(province: string): string[] {
  if (MUNICIPALITIES.has(province)) return [`${province}市`, province];
  if (province === '内蒙古') return ['内蒙古自治区', '内蒙古'];
  if (province === '广西') return ['广西壮族自治区', '广西'];
  if (province === '宁夏') return ['宁夏回族自治区', '宁夏'];
  if (province === '新疆') return ['新疆维吾尔自治区', '新疆'];
  if (province === '西藏') return ['西藏自治区', '西藏'];
  if (province === '香港') return ['香港特别行政区', '香港'];
  if (province === '澳门') return ['澳门特别行政区', '澳门'];
  return [`${province}省`, province];
}

function findProvinceInText(text: string): string {
  if (!text) return '';
  for (let pass = 0; pass < 2; pass++) {
    let bestProvince = '';
    let bestIndex = Infinity;
    for (const { province } of CHINA_PROVINCE_CITIES) {
      const needles = provinceNeedles(province);
      const needle = pass === 0 ? needles[0] : needles[needles.length - 1];
      const idx = text.indexOf(needle);
      if (idx !== -1 && idx < bestIndex) {
        bestIndex = idx;
        bestProvince = province;
      }
    }
    if (bestProvince) return bestProvince;
  }
  return '';
}

function findCityInText(text: string, cities: string[]): string {
  if (!text) return '';
  let bestCity = '';
  let bestIndex = Infinity;
  for (const city of cities) {
    const idx = text.indexOf(city);
    if (idx !== -1 && idx < bestIndex) {
      bestIndex = idx;
      bestCity = city;
    }
  }
  return bestCity;
}

function parseRegionFromGeocode(
  displayName: string,
  address: Record<string, any>,
): RegionInfo {
  const addrValues = Object.values(address || {}).filter(
    (v): v is string => typeof v === 'string',
  );
  const tokens = splitTokens([displayName, ...addrValues]);
  const joined = [displayName, ...addrValues].filter(Boolean).join(', ');
  let province = '';
  for (const token of tokens) {
    const hit = provinceMatch(token);
    if (hit) {
      province = hit;
      break;
    }
  }
  if (!province) province = findProvinceInText(joined);

  const entry = CHINA_PROVINCE_CITIES.find(
    (item) => item.province === province,
  );
  let city = '';
  if (province && entry) {
    if (MUNICIPALITIES.has(province)) {
      city = province;
    } else {
      for (const token of tokens) {
        const hit = cityMatch(token, entry.cities);
        if (hit) {
          city = hit;
          break;
        }
      }
      if (!city) city = findCityInText(joined, entry.cities);
    }
  }

  let area = '';
  const areaFields = [
    'county',
    'city_district',
    'district',
    'borough',
    'suburb',
    'town',
    'village',
  ];
  for (const key of areaFields) {
    const val = typeof address?.[key] === 'string' ? address[key] : '';
    const hit = areaFromToken(val);
    if (hit && hit !== province && hit !== city) {
      area = hit;
      break;
    }
  }
  if (!area && typeof address?.city === 'string') {
    const hit = areaFromToken(address.city);
    if (hit && hit !== province && hit !== city) area = hit;
  }
  if (!area) {
    for (const token of tokens) {
      const hit = areaFromToken(token);
      if (hit && hit !== province && hit !== city) {
        area = hit;
        break;
      }
    }
  }

  return { province, city, area };
}

function parseRegionFromLocationText(text: string): RegionInfo {
  const src = String(text || '').trim();
  if (!src) return { province: '', city: '', area: '' };
  const province = findProvinceInText(src);
  const entry = CHINA_PROVINCE_CITIES.find(
    (item) => item.province === province,
  );
  let city = '';
  if (province && entry) {
    city = MUNICIPALITIES.has(province)
      ? province
      : findCityInText(src, entry.cities);
  }

  let cleaned = src;
  for (const name of [province, city].filter(Boolean)) {
    const variants = [
      `${name}壮族自治区`,
      `${name}回族自治区`,
      `${name}维吾尔自治区`,
      `${name}自治区`,
      `${name}特别行政区`,
      `${name}省`,
      `${name}市`,
      name,
    ];
    for (const variant of variants) {
      cleaned = cleaned.split(variant).join(' ');
    }
  }
  const matches = cleaned.match(/[\u4e00-\u9fa5]{2,8}?(?:区|县|旗)/g) || [];
  let area = '';
  for (const m of matches) {
    const hit = areaFromToken(m);
    if (hit && hit !== province && hit !== city) {
      area = hit;
      break;
    }
  }
  return { province, city, area };
}

function parseCoordinates(
  value: any,
): { latitude: number; longitude: number } | null {
  const parts = String(value || '')
    .trim()
    .split(/[,，\s]+/)
    .filter(Boolean);
  if (parts.length < 2) return null;
  const latitude = Number(parts[0]);
  const longitude = Number(parts[1]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return null;
  }
  return { latitude, longitude };
}

async function resolveRegion(
  coords: { latitude: number; longitude: number } | null,
  fallbackText: string,
  cache: Map<string, ReverseGeocodeResult | null>,
): Promise<RegionInfo> {
  let displayName = '';
  let address: Record<string, any> = {};
  if (coords) {
    const key = `${coords.latitude.toFixed(3)},${coords.longitude.toFixed(3)}`;
    if (!cache.has(key)) {
      cache.set(
        key,
        await reverseGeocodeCoordinates(coords.latitude, coords.longitude),
      );
    }
    const hit = cache.get(key);
    if (hit) {
      displayName = hit.displayName;
      address = hit.address;
    }
  }
  const fromGeo = parseRegionFromGeocode(displayName, address);
  const fromText = parseRegionFromLocationText(fallbackText);
  return {
    province: fromGeo.province || fromText.province,
    city: fromGeo.city || fromText.city,
    area: fromGeo.area || fromText.area,
  };
}

function parseProfile(source: string): Record<string, any> {
  const out: Record<string, any> = {};
  const text = String(source || '');
  const ageMatch = text.match(
    /(?:Age\s*年龄|年龄|Age)\s*[/:：]?\s*(\d{1,2})\s*(年?)/i,
  );
  if (ageMatch) {
    const n = Number(ageMatch[1]);
    const isYear = ageMatch[2] === '年' || n <= 15;
    if (isYear && n >= 0 && n <= 99) {
      const age = new Date().getFullYear() - (2000 + n);
      if (age >= 16 && age <= 60) out.age = age;
    } else if (n >= 16 && n <= 60) {
      out.age = n;
    }
  }
  const heightMatch = text.match(
    /(?:Height\s*身高|身高|Height)\s*[/:：]?\s*(\d{3})/i,
  );
  if (heightMatch) {
    const h = Number(heightMatch[1]);
    if (h >= 120 && h <= 220) out.height = h;
  }
  const weightMatch = text.match(
    /(?:Weight\s*体重|体重|Weight)\s*[/:：]?\s*(\d{2,3})\s*(斤|kg|KG|公斤)?/i,
  );
  if (weightMatch) {
    const n = Number(weightMatch[1]);
    const unit = weightMatch[2] || '';
    const kg = /斤/.test(unit) ? Math.round(n / 2) : n;
    if (kg >= 30 && kg <= 150) out.weight = kg;
  }
  const bustMatch = text.match(
    /(?:Bust\s*胸围|胸围|Bust)\s*[/:：]?\s*(?:真实|天然)?\s*([A-Ha-h][+]?)/i,
  );
  if (bustMatch) out.bust = bustMatch[1].toUpperCase();
  return out;
}

interface DownloadCacheEntry {
  ok: boolean;
  path?: string;
  status: string;
}

async function downloadAndDecrypt(
  url: string,
  destPath: string,
  tmpDir: string,
  cache: Map<string, DownloadCacheEntry>,
): Promise<{ ok: boolean; size?: number; status?: string }> {
  const cached = cache.get(url);
  if (cached) {
    if (cached.ok && cached.path && fs.existsSync(cached.path)) {
      await fs.promises.copyFile(cached.path, destPath);
      return { ok: true, size: fs.statSync(destPath).size };
    }
    return { ok: false, status: cached.status };
  }

  const rawTmp = path.join(
    tmpDir,
    `m_${Date.now()}_${crypto.randomInt(1e6)}.enc`,
  );
  try {
    const { stdout } = await execFileAsync(
      'curl',
      ['-skL', '-A', UA, '-o', rawTmp, '-w', '%{http_code}', url],
      { encoding: 'utf8' },
    );
    const status = Number(String(stdout).trim());
    if (status !== 200) {
      const label = `HTTP ${status}`;
      cache.set(url, { ok: false, status: label });
      return { ok: false, status: label };
    }
    const encBuf = await fs.promises.readFile(rawTmp);
    const decBuf = decryptMedia(url, encBuf);
    await fs.promises.writeFile(destPath, decBuf);
    cache.set(url, { ok: true, path: destPath, status: 'ok' });
    return { ok: true, size: decBuf.length };
  } catch (err: any) {
    const message = err?.message || String(err);
    cache.set(url, { ok: false, status: message });
    return { ok: false, status: message };
  } finally {
    await fs.promises.rm(rawTmp, { force: true }).catch(() => {});
  }
}

function mediaExt(url: string, kind: 'img' | 'vid'): string {
  try {
    const pathname = new URL(url).pathname;
    const m = /\.([a-zA-Z0-9]{2,5})$/.exec(pathname);
    const ext = m?.[1]?.toLowerCase();
    if (ext && ALLOWED_MEDIA_EXTS.has(ext)) return ext;
  } catch {
    // 非法 URL 使用默认后缀
  }
  return kind === 'img' ? 'jpg' : 'mp4';
}

async function runLimited<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const index = next++;
        if (index >= items.length) break;
        await fn(items[index], index);
      }
    },
  );
  await Promise.all(workers);
}

function importableMedia(note: any): any[] {
  const list = Array.isArray(note?.media) ? note.media : [];
  return list.filter(
    (m: any) =>
      m &&
      typeof m.url === 'string' &&
      (m.type === 'NOTE_TYPE_IMAGE' || VIDEO_NOTE_TYPES.has(m.type)),
  );
}

function noteDisplayTitle(note: any): string {
  const first = String(note?.title || '')
    .split(/\r?\n/)[0]
    .trim();
  return first.slice(0, 60) || '未命名';
}

function buildLocalKey(note: any): string {
  if (note.upId) return `isar:${note.upId}`;
  const hash = crypto
    .createHash('sha1')
    .update(
      `${note.title || ''}|${note.text || ''}|${note.media?.[0]?.url || ''}`,
    )
    .digest('hex')
    .slice(0, 16);
  return `isar:${hash}`;
}

async function reuseLocalAlbumId(
  localKey: string,
  upId: string,
): Promise<string> {
  const or: any[] = [{ 'raw.localKey': localKey }];
  if (upId) or.push({ 'raw.upId': upId });
  const existing = await HuiyanAlbum.findOne({
    isLocal: true,
    $or: or,
  }).lean();
  return existing?.albumId ? String(existing.albumId) : '';
}

async function allocateAlbumId(
  localKey: string,
  upId: string,
): Promise<string> {
  const reused = await reuseLocalAlbumId(localKey, upId);
  if (reused) return reused;

  const start =
    9000000 +
    (crypto.createHash('sha256').update(localKey).digest().readUInt32BE(0) %
      1000000);
  for (let i = 0; i < 1000000; i++) {
    const candidate = String(9000000 + ((start - 9000000 + i) % 1000000));
    const hit = await HuiyanAlbum.findOne({ albumId: candidate }).lean();
    if (!hit) return candidate;
    const hitRaw: any = hit.raw || {};
    if (
      hit.isLocal &&
      (hitRaw.localKey === localKey ||
        (upId && String(hitRaw.upId || '') === upId))
    ) {
      return String(hit.albumId);
    }
  }
  throw new Error('本地编号生成失败');
}

async function importNote(
  job: LocalImportJob,
  note: any,
  workDir: string,
  mediaCache: Map<string, DownloadCacheEntry>,
  geocodeCache: Map<string, ReverseGeocodeResult | null>,
): Promise<void> {
  const localKey = buildLocalKey(note);
  const upId = String(note.upId || '');
  const albumId = await allocateAlbumId(localKey, upId);

  const locations = Array.isArray(note.locations) ? note.locations : [];
  const loc = locations[0] || {};
  const coords = parseCoordinates(loc.coordinates);
  const fallbackText = locations
    .map((item: any) => [item?.title, item?.subTitle].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' ');
  const region = await resolveRegion(coords, fallbackText, geocodeCache);

  const images: any[] = [];
  const videos: any[] = [];
  const tasks: Array<{ url: string; kind: 'img' | 'vid'; index: number }> = [];
  for (const item of importableMedia(note)) {
    if (item.type === 'NOTE_TYPE_IMAGE') {
      const index = images.length;
      images.push({ url: item.url });
      tasks.push({ url: item.url, kind: 'img', index });
    } else {
      const index = videos.length;
      const video: any = { url: item.url };
      if (item.duration !== undefined) video.duration = item.duration;
      if (item.aspectRatio !== undefined) video.aspectRatio = item.aspectRatio;
      if (item.verifyVideo) video.verifyVideo = true;
      videos.push(video);
      tasks.push({ url: item.url, kind: 'vid', index });
    }
  }

  const localImages: string[] = new Array(images.length).fill('');
  const localVideos: string[] = new Array(videos.length).fill('');
  if (tasks.length) {
    const dir = huiyanAlbumMediaDir(region.province, albumId);
    const urlPrefix = huiyanAlbumMediaUrlPrefix(region.province, albumId);
    await fs.promises.mkdir(dir, { recursive: true });
    const tmpDir = path.join(workDir, 'tmp');
    await runLimited(tasks, 4, async (task) => {
      const hash = crypto
        .createHash('sha1')
        .update(task.url)
        .digest('hex')
        .slice(0, 12);
      const filename = `${task.kind}-${task.index}-${hash}.${mediaExt(
        task.url,
        task.kind,
      )}`;
      const destPath = path.join(dir, filename);
      let ok = false;
      try {
        const stat = await fs.promises.stat(destPath);
        ok = stat.isFile() && stat.size > 0;
      } catch {
        ok = false;
      }
      if (!ok) {
        const res = await downloadAndDecrypt(
          task.url,
          destPath,
          tmpDir,
          mediaCache,
        );
        ok = res.ok;
      }
      if (ok) {
        const localUrl = `${urlPrefix}/${filename}`;
        if (task.kind === 'img') localImages[task.index] = localUrl;
        else localVideos[task.index] = localUrl;
        job.mediaDone += 1;
      } else {
        job.mediaFailed += 1;
      }
    });
  }

  const sourceText = [note.title, note.text].filter(Boolean).join('\n');
  const name = noteDisplayTitle(note);
  const profile = parseProfile(sourceText);
  const serviceTags = normalizeServiceTags(note.tags);
  const locationTitle = String(loc.subTitle || loc.title || '').trim();
  const raw: any = {
    id: albumId,
    localKey,
    ...(upId ? { upId } : {}),
    name,
    description: sourceText,
    serviceTags,
    priceTag: 2,
    province: region.province,
    city: region.city,
    area: region.area,
    address: locationTitle,
    ...(coords
      ? { latitude: coords.latitude, longitude: coords.longitude }
      : {}),
    locations,
    images,
    videos,
    ...(note.createTime ? { createTime: note.createTime } : {}),
    ...(note.updateTime ? { updateTime: note.updateTime } : {}),
    ...profile,
  };
  const now = new Date();
  const doc: any = {
    albumId,
    priceTag: 2,
    province: region.province,
    city: region.city,
    area: region.area,
    serviceTags,
    isLocal: true,
    name,
    ...(note.createTime ? { createTime: note.createTime } : {}),
    ...(note.updateTime ? { updateTime: note.updateTime } : {}),
    sortTime: toAlbumSortTime(raw),
    raw,
    localMedia: { images: localImages, videos: localVideos },
    lastSeenAt: now,
    syncedAt: now,
  };
  await HuiyanAlbum.updateOne(
    { albumId },
    {
      $set: doc,
      $setOnInsert: { firstSeenAt: now, lastSyncRunId: '' },
    },
    { upsert: true },
  );
}

async function runImport(
  job: LocalImportJob,
  uploadPath: string,
  workDir: string,
): Promise<void> {
  const tmpDir = path.join(workDir, 'tmp');
  await fs.promises.mkdir(tmpDir, { recursive: true });
  try {
    job.phase = 'reading';
    job.message = '正在读取 .isar 文件…';
    const text = await fs.promises.readFile(uploadPath, 'utf8');

    job.phase = 'parsing';
    job.message = '正在解析笔记数据…';
    const notes = extractNotesFromIsarText(text);
    job.notesFound = notes.length;
    job.mediaTotal = notes.reduce(
      (sum, note) => sum + importableMedia(note).length,
      0,
    );
    if (!notes.length) {
      job.status = 'done';
      job.phase = 'done';
      job.message = '该 .isar 文件中没有找到笔记数据';
      job.finishedAt = new Date().toISOString();
      return;
    }

    job.phase = 'importing';
    job.message = '正在导入笔记到数据库…';
    const mediaCache = new Map<string, DownloadCacheEntry>();
    const geocodeCache = new Map<string, ReverseGeocodeResult | null>();
    for (let n = 0; n < notes.length; n++) {
      const note = notes[n];
      const title = noteDisplayTitle(note);
      job.currentTitle = title;
      job.message = `正在导入第 ${n + 1} / ${notes.length} 条：${title}`;
      await importNote(job, note, workDir, mediaCache, geocodeCache);
      job.notesDone = n + 1;
    }
    job.currentTitle = '';
    job.status = 'done';
    job.phase = 'done';
    job.message = `已导入 ${notes.length} 条到数据库；媒体成功 ${job.mediaDone} / ${job.mediaTotal}`;
    job.finishedAt = new Date().toISOString();
  } finally {
    await fs.promises
      .rm(tmpDir, { recursive: true, force: true })
      .catch(() => {});
  }
}

export async function startLocalIsarImport(
  uploadPath: string,
  originalFile: string,
): Promise<LocalImportJob> {
  if (currentJob?.status === 'running') {
    throw new Error('已有导入任务正在进行，请等待完成');
  }
  const fileName = path.basename(String(originalFile || ''));
  if (!fileName || !/\.isar$/i.test(fileName)) {
    throw new Error('请选择 .isar 文件');
  }
  if (!fs.existsSync(uploadPath)) {
    throw new Error('上传文件不存在');
  }
  const workDir = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'isar-import-'),
  );
  const baseName = fileName.replace(/\.isar$/i, '') || 'isar';

  const job: LocalImportJob = {
    id: crypto.randomUUID(),
    status: 'running',
    phase: 'starting',
    account: baseName,
    file: fileName,
    notesFound: 0,
    notesDone: 0,
    mediaTotal: 0,
    mediaDone: 0,
    mediaFailed: 0,
    currentTitle: '',
    message: '正在启动解析…',
    startedAt: new Date().toISOString(),
  };
  currentJob = job;

  runImport(job, uploadPath, workDir)
    .catch((err: any) => {
      job.status = 'error';
      job.phase = 'error';
      job.error = err?.message || String(err);
      job.message = `导入失败：${job.error}`;
      job.finishedAt = new Date().toISOString();
    })
    .finally(async () => {
      await fs.promises
        .rm(workDir, { recursive: true, force: true })
        .catch(() => {});
      await fs.promises.rm(uploadPath, { force: true }).catch(() => {});
    });

  return { ...job };
}

export function getLocalImportJob(): LocalImportJob | null {
  return currentJob ? { ...currentJob } : null;
}
