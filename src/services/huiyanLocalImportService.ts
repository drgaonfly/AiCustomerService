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
import HuiyanLocalImportRun, {
  ILocalImportRegion,
} from '../models/huiyanLocalImportRun';
import { CHINA_PROVINCE_CITIES } from '../constants/chinaRegions';
import {
  reverseGeocodeCoordinates,
  ReverseGeocodeResult,
} from './ipGeoaddress';
import {
  huiyanAlbumMediaDir,
  huiyanAlbumMediaUrlPrefix,
  removeHuiyanAlbumMediaDirs,
} from './huiyanMediaService';
import { triggerMediaCompressAfterIngest } from './huiyanMediaCompressService';

const execFileAsync = promisify(execFile);
const scriptsDir = path.resolve(__dirname, '../../scripts');
const decodeScript = path.join(scriptsDir, 'decode_isar.mjs');
const mergeScript = path.join(scriptsDir, 'merge-isar-users.js');

const MEDIA_KEY =
  'dc7f7fbb4f36fbb43071882d4a1ae7a514996adcb21464e6988eccaa64aa3ed3';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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
  priceTag: number;
  windowMinutes: number;
  windowStart: number;
  windowEnd: number;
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

async function writeDestAtomic(
  destPath: string,
  write: (tmpPath: string) => Promise<void>,
) {
  const tmpPath = path.join(
    path.dirname(destPath),
    `.${path.basename(destPath)}.${process.pid}.${Date.now()}.part`,
  );
  try {
    await write(tmpPath);
    await fs.promises.rename(tmpPath, destPath);
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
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
      await writeDestAtomic(destPath, (tmp) =>
        fs.promises.copyFile(cached.path!, tmp),
      );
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
      [
        '-skL',
        '--connect-timeout',
        '15',
        '--max-time',
        '180',
        '-A',
        UA,
        '-o',
        rawTmp,
        '-w',
        '%{http_code}',
        url,
      ],
      { encoding: 'utf8', timeout: 200 * 1000, killSignal: 'SIGKILL' },
    );
    const status = Number(String(stdout).trim());
    if (status !== 200) {
      const label = `HTTP ${status}`;
      cache.set(url, { ok: false, status: label });
      return { ok: false, status: label };
    }
    const encBuf = await fs.promises.readFile(rawTmp);
    const decBuf = decryptMedia(url, encBuf);
    await writeDestAtomic(destPath, (tmp) =>
      fs.promises.writeFile(tmp, decBuf),
    );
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

function cleanContactValue(value: any): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function buildMergedContact(user: any): Record<string, string | null> {
  const userPhone = cleanContactValue(user?.phone);
  const email = cleanContactValue(user?.email);

  let qq: string | null = null;
  let otherEmail: string | null = null;
  if (email) {
    const qqMatch = /^(\d{5,12})@qq\.com$/i.exec(email);
    if (qqMatch) qq = qqMatch[1];
    else otherEmail = email;
  }

  const textWechat: string[] = [];
  const textTg: string[] = [];
  const textPhone: string[] = [];
  const contacts = Array.isArray(user?.text_contacts) ? user.text_contacts : [];
  for (const raw of contacts) {
    const value = cleanContactValue(raw);
    if (!value) continue;
    if (value.startsWith('@')) textTg.push(value);
    else if (/^1[3-9]\d{9}$/.test(value)) textPhone.push(value);
    else textWechat.push(value);
  }

  const wechat = textWechat[0] || null;
  const tg = textTg[0] || null;
  const phone = userPhone || textPhone[0] || null;

  const extras: string[] = [];
  for (const value of textWechat) {
    if (value !== wechat) extras.push(value);
  }
  for (const value of textTg) {
    if (value !== tg) extras.push(value);
  }
  for (const value of textPhone) {
    if (value !== phone) extras.push(value);
  }
  if (otherEmail) extras.push(otherEmail);

  return {
    wechat,
    qq,
    tg,
    startChat: null,
    helper: null,
    cloudChat: null,
    phone,
    other: extras.length ? Array.from(new Set(extras)).join(', ') : null,
    uu: null,
  };
}

interface PreparedAlbum {
  account: string;
  name: string;
  description: string;
  serviceTags: string[];
  contact: Record<string, string | null>;
  images: Array<{ url: string }>;
  videos: Array<{
    url: string;
    duration?: any;
    aspectRatio?: any;
    verifyVideo?: boolean;
  }>;
  locations: Array<{ title: string; subTitle: string; coordinates: string }>;
  createTime: string;
  receivedTime: string;
}

function prepareAlbumRecord(record: any): PreparedAlbum | null {
  const albumId = String(record?.albumId ?? '').trim();
  const baseAccount = String(record?.account ?? '').trim();
  const note = record?.note;
  if (!albumId || !note || typeof note !== 'object') return null;
  const locations: PreparedAlbum['locations'] = [];
  const locationSeen = new Set<string>();
  const noteTitle = String(note?.title ?? '').trim();
  const noteText = String(note?.text ?? '').trim();
  const description = [noteTitle, noteText].filter(Boolean).join('\n');
  const tags = (Array.isArray(note?.tags) ? note.tags : [])
    .map((tag: any) => String(tag ?? '').trim())
    .filter(Boolean);
  const images: Array<{ url: string }> = [];
  const videos: PreparedAlbum['videos'] = [];
  const imageSeen = new Set<string>();
  const videoSeen = new Set<string>();
  for (const image of Array.isArray(note?.images) ? note.images : []) {
    const url = (typeof image === 'string' ? image : image?.url || '').trim();
    if (!url || imageSeen.has(url)) continue;
    imageSeen.add(url);
    images.push({ url });
  }
  for (const video of Array.isArray(note?.videos) ? note.videos : []) {
    const url = (typeof video === 'string' ? video : video?.url || '').trim();
    if (!url || videoSeen.has(url)) continue;
    videoSeen.add(url);
    const entry: PreparedAlbum['videos'][number] = { url };
    if (video && typeof video === 'object') {
      if (video.duration !== undefined) entry.duration = video.duration;
      if (video.aspectRatio !== undefined) {
        entry.aspectRatio = video.aspectRatio;
      }
      if (video.verify || video.verifyVideo) entry.verifyVideo = true;
    }
    videos.push(entry);
  }
  for (const loc of Array.isArray(note?.locations) ? note.locations : []) {
    const coordinates = String(
      loc?.coordinates ?? loc?.latlng ?? loc?.content ?? '',
    ).trim();
    const title = String(loc?.title ?? '').trim();
    const subTitle = String(loc?.subTitle ?? '').trim();
    if (!title && !subTitle && !coordinates) continue;
    const key = `${title}|${subTitle}|${coordinates}`;
    if (locationSeen.has(key)) continue;
    locationSeen.add(key);
    locations.push({ title, subTitle, coordinates });
  }

  const nickname = String(record?.nickname ?? '').trim();
  const firstTitle = noteTitle.split(/\r?\n/)[0].trim();
  const name = (nickname || firstTitle || baseAccount)
    .split(/\r?\n/)[0]
    .trim()
    .slice(0, 60);

  return {
    account: albumId,
    name,
    description,
    serviceTags: normalizeServiceTags(tags),
    contact: buildMergedContact(record),
    images,
    videos,
    locations,
    createTime: formatUnixTime(note?.createTime),
    receivedTime:
      formatUnixTime(note?.receivedTime) || formatUnixTime(note?.createTime),
  };
}

async function importPreparedAlbum(
  job: LocalImportJob,
  album: PreparedAlbum,
  workDir: string,
  mediaCache: Map<string, DownloadCacheEntry>,
  geocodeCache: Map<string, ReverseGeocodeResult | null>,
  mediaFiles: Set<string>,
): Promise<RegionInfo> {
  const albumId = album.account;
  const loc = album.locations[0] || {
    title: '',
    subTitle: '',
    coordinates: '',
  };
  const coords = parseCoordinates(loc.coordinates);
  const fallbackText = album.locations
    .map((item: any) => [item?.title, item?.subTitle].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' ');
  const region = await resolveRegion(coords, fallbackText, geocodeCache);

  const tasks: Array<{ url: string; kind: 'img' | 'vid'; index: number }> = [];
  album.images.forEach((item, index) =>
    tasks.push({ url: item.url, kind: 'img', index }),
  );
  album.videos.forEach((item, index) =>
    tasks.push({ url: item.url, kind: 'vid', index }),
  );

  const localImages: string[] = new Array(album.images.length).fill('');
  const localVideos: string[] = new Array(album.videos.length).fill('');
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
      let existed = false;
      try {
        const stat = await fs.promises.stat(destPath);
        ok = stat.isFile() && stat.size > 0;
        existed = ok;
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
        if (!existed) mediaFiles.add(destPath);
        if (task.kind === 'img') localImages[task.index] = localUrl;
        else localVideos[task.index] = localUrl;
        job.mediaDone += 1;
      } else {
        job.mediaFailed += 1;
      }
    });
  }

  const noteTimeText =
    album.createTime || formatUnixTime(Math.floor(Date.now() / 1000));
  const receivedTimeText = album.receivedTime || noteTimeText;
  const profile = parseProfile(album.description);
  const raw: any = {
    id: albumId,
    name: album.name,
    description: album.description,
    serviceTags: album.serviceTags,
    priceTag: job.priceTag,
    province: region.province,
    city: region.city,
    area: region.area,
    address: String(loc.subTitle || loc.title || '').trim(),
    contact: album.contact,
    ...(coords
      ? { latitude: coords.latitude, longitude: coords.longitude }
      : {}),
    locations: album.locations,
    images: album.images,
    videos: album.videos,
    createTime: noteTimeText,
    updateTime: noteTimeText,
    ...profile,
  };
  const now = new Date();
  const doc: any = {
    albumId,
    priceTag: job.priceTag,
    province: region.province,
    city: region.city,
    area: region.area,
    serviceTags: album.serviceTags,
    isLocal: true,
    name: album.name,
    createTime: noteTimeText,
    receivedTime: receivedTimeText,
    updateTime: noteTimeText,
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
  return region;
}

async function recordLocalImportRun(
  job: LocalImportJob,
  regions: ILocalImportRegion[],
  status: 'success' | 'failed',
): Promise<void> {
  try {
    const startedAt = new Date(job.startedAt);
    const finishedAt = job.finishedAt ? new Date(job.finishedAt) : new Date();
    await HuiyanLocalImportRun.create({
      account: job.account,
      file: job.file,
      status,
      priceTag: job.priceTag,
      windowMinutes: job.windowMinutes,
      noteCount: job.notesDone,
      mediaDone: job.mediaDone,
      mediaTotal: job.mediaTotal,
      mediaFailed: job.mediaFailed,
      regions,
      startedAt,
      finishedAt,
      durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      error: job.error,
    });
  } catch (err: any) {
    console.error(
      `[huiyan-local] 记录导入结果失败：${err?.message || String(err)}`,
    );
  }
}

async function runImport(
  job: LocalImportJob,
  uploadPath: string,
  workDir: string,
): Promise<void> {
  const tmpDir = path.join(workDir, 'tmp');
  await fs.promises.mkdir(tmpDir, { recursive: true });
  try {
    job.phase = 'decoding';
    job.message = '正在解码 .isar 数据…';
    const decodedPath = path.join(
      workDir,
      `${path.basename(uploadPath, path.extname(uploadPath))}_decoded.json`,
    );
    await execFileAsync(process.execPath, [decodeScript, uploadPath], {
      cwd: workDir,
      maxBuffer: 50 * 1024 * 1024,
    });

    job.phase = 'merging';
    job.message = '正在整理账号与联系方式…';
    const albumsPath = path.join(workDir, 'recent_albums.json');
    await execFileAsync(
      process.execPath,
      [
        mergeScript,
        decodedPath,
        albumsPath,
        String(job.windowStart),
        String(job.windowEnd),
      ],
      { cwd: workDir, maxBuffer: 50 * 1024 * 1024 },
    );

    job.phase = 'reading';
    job.message = '正在读取整理后的数据…';
    const text = await fs.promises.readFile(albumsPath, 'utf8');

    job.phase = 'parsing';
    job.message = '正在解析账号与笔记数据…';
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('JSON 文件解析失败');
    }
    if (!parsed || !Array.isArray(parsed.albums)) {
      throw new Error('文件格式不正确，应为 recent_albums.json');
    }
    const albums = parsed.albums
      .map((record: any) => prepareAlbumRecord(record))
      .filter(Boolean) as PreparedAlbum[];
    const unknownNoLocationBeforeDedupe = Math.max(
      0,
      Number(parsed.unknownNoLocationBeforeDedupe) || 0,
    );
    const unknownNoLocationAfterDedupe = Math.max(
      0,
      Number(parsed.unknownNoLocationAfterDedupe) || 0,
    );
    job.notesFound = albums.length;
    job.mediaTotal = albums.reduce(
      (sum, album) => sum + album.images.length + album.videos.length,
      0,
    );
    if (!albums.length) {
      job.message = unknownNoLocationBeforeDedupe
        ? `最近 ${job.windowMinutes} 分钟内有 ${unknownNoLocationBeforeDedupe} 条笔记没有地区信息（去重后 ${unknownNoLocationAfterDedupe} 条），已跳过`
        : `该文件中没有最近 ${job.windowMinutes} 分钟内收到的笔记`;
      job.finishedAt = new Date().toISOString();
      await recordLocalImportRun(
        job,
        unknownNoLocationBeforeDedupe
          ? [
              {
                province: '',
                city: '',
                count: unknownNoLocationAfterDedupe,
                beforeDedupe: unknownNoLocationBeforeDedupe,
              },
            ]
          : [],
        'success',
      );
      job.status = 'done';
      job.phase = 'done';
      return;
    }

    job.phase = 'importing';
    job.message = '正在导入笔记到数据库…';
    const mediaCache = new Map<string, DownloadCacheEntry>();
    const geocodeCache = new Map<string, ReverseGeocodeResult | null>();
    const mediaFiles = new Set<string>();
    const regionCounts = new Map<string, ILocalImportRegion>();
    for (let n = 0; n < albums.length; n++) {
      const album = albums[n];
      const title = album.name || album.account;
      job.currentTitle = title;
      job.message = `正在导入第 ${n + 1} / ${albums.length} 条笔记：${title}`;
      const region = await importPreparedAlbum(
        job,
        album,
        workDir,
        mediaCache,
        geocodeCache,
        mediaFiles,
      );
      const key = `${region.province}|${region.city}`;
      const stat = regionCounts.get(key);
      if (stat) stat.count += 1;
      else {
        regionCounts.set(key, {
          province: region.province,
          city: region.city,
          count: 1,
        });
      }
      job.notesDone = n + 1;
    }
    job.currentTitle = '';
    job.message = `已导入 ${albums.length} 条笔记到数据库；媒体成功 ${job.mediaDone} / ${job.mediaTotal}`;
    job.finishedAt = new Date().toISOString();
    if (unknownNoLocationBeforeDedupe > 0 || unknownNoLocationAfterDedupe > 0) {
      const existing = regionCounts.get('|');
      if (existing) {
        const importedCount = existing.count;
        existing.count += unknownNoLocationAfterDedupe;
        existing.beforeDedupe = importedCount + unknownNoLocationBeforeDedupe;
      } else {
        regionCounts.set('|', {
          province: '',
          city: '',
          count: unknownNoLocationAfterDedupe,
          beforeDedupe: unknownNoLocationBeforeDedupe,
        });
      }
    }
    await recordLocalImportRun(
      job,
      Array.from(regionCounts.values()),
      'success',
    );
    job.status = 'done';
    job.phase = 'done';
    if (mediaFiles.size) {
      triggerMediaCompressAfterIngest('本地导入完成', Array.from(mediaFiles));
    }
  } finally {
    await fs.promises
      .rm(tmpDir, { recursive: true, force: true })
      .catch(() => {});
  }
}

export async function startLocalIsarImport(
  uploadPath: string,
  originalFile: string,
  options: { priceTag: number; windowMinutes: number },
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
  const baseName = fileName.replace(/\.isar$/i, '') || 'account';
  const windowEnd = Math.floor(Date.now() / 1000);
  const windowStart = windowEnd - Math.round(options.windowMinutes * 60);

  const job: LocalImportJob = {
    id: crypto.randomUUID(),
    status: 'running',
    phase: 'starting',
    account: baseName,
    file: fileName,
    priceTag: options.priceTag,
    windowMinutes: options.windowMinutes,
    windowStart,
    windowEnd,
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
    .catch(async (err: any) => {
      job.phase = 'error';
      job.error = err?.message || String(err);
      job.message = `导入失败：${job.error}`;
      job.finishedAt = new Date().toISOString();
      await recordLocalImportRun(job, [], 'failed');
      job.status = 'error';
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

const LOCAL_ALBUM_TTL_SECONDS = 48 * 3600;

export async function cleanupExpiredLocalAlbums(): Promise<number> {
  const cutoffText = formatUnixTime(
    Math.floor(Date.now() / 1000) - LOCAL_ALBUM_TTL_SECONDS,
  );
  const localDocs = await HuiyanAlbum.find({ isLocal: true })
    .select('albumId province createTime receivedTime')
    .lean();
  const expired = localDocs.filter((d: any) => {
    const timeText = String(d.receivedTime || d.createTime || '').trim();
    return Boolean(timeText) && timeText < cutoffText;
  });
  const ids = expired
    .map((d: any) => String(d.albumId || '').trim())
    .filter(Boolean);
  if (!ids.length) return 0;
  const del = await HuiyanAlbum.deleteMany({
    albumId: { $in: ids },
    isLocal: true,
  });
  await removeHuiyanAlbumMediaDirs(
    expired.map((d: any) => ({
      albumId: String(d.albumId || ''),
      province: d.province,
    })),
  );
  console.log(
    `[huiyan-local] 清理超过48小时的本地相册 ${del.deletedCount || 0} 条`,
  );
  return del.deletedCount || 0;
}
