import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import fetch from 'node-fetch';
import createDebug from 'debug';

const debug = createDebug('service:huiyan-media');

export const HUIYAN_MEDIA_URL_PREFIX = '/api/upload';
export const HUIYAN_MEDIA_TMP_ROOT = path.join(process.cwd(), 'tmp');
const MEDIA_URL_RE = /^\/api\/upload\/[^/]+\/goods_[A-Za-z0-9_-]+\/[^/]+$/;

const DOWNLOAD_TIMEOUT_MS = 60_000;
const DOWNLOAD_CONCURRENCY = 4;
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
};

const ALLOWED_EXTS = new Set([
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

function safeAlbumId(albumId: string): string {
  return String(albumId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
}

function albumDirName(albumId: string): string {
  return `goods_${safeAlbumId(albumId)}`;
}

function safeProvince(province: unknown): string {
  const raw = String(province ?? '')
    .trim()
    .split('')
    .map((ch) => {
      const code = ch.charCodeAt(0);
      if (code < 32 || /[\\/:*?"<>|]/.test(ch)) return '_';
      return ch;
    })
    .join('')
    .replace(/^\.+|\.+$/g, '')
    .trim();
  return raw && raw !== '.' && raw !== '..' ? raw : '未知';
}

function albumDir(province: unknown, albumId: string): string {
  return path.join(
    HUIYAN_MEDIA_TMP_ROOT,
    safeProvince(province),
    albumDirName(albumId),
  );
}

function albumUrlPrefix(province: unknown, albumId: string): string {
  return `${HUIYAN_MEDIA_URL_PREFIX}/${encodeURIComponent(
    safeProvince(province),
  )}/${albumDirName(albumId)}`;
}

function isHttpUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

function extFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const m = /\.([a-zA-Z0-9]{2,5})$/.exec(pathname);
    const ext = m?.[1]?.toLowerCase();
    if (ext && ALLOWED_EXTS.has(ext)) return ext;
  } catch {
    // 非法 URL 忽略
  }
  return '';
}

function extFromContentType(contentType: string): string {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (EXT_BY_TYPE[type]) return EXT_BY_TYPE[type];
  if (type.startsWith('video/')) return 'mp4';
  if (type.startsWith('image/')) return 'jpg';
  return 'bin';
}

async function fileExistsNonEmpty(filePath: string): Promise<boolean> {
  try {
    const stat = await fsp.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

let activeDownloads = 0;
const waiters: Array<() => void> = [];

async function withDownloadSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeDownloads >= DOWNLOAD_CONCURRENCY) {
    await new Promise<void>((resolve) => waiters.push(resolve));
  }
  activeDownloads += 1;
  try {
    return await fn();
  } finally {
    activeDownloads -= 1;
    const next = waiters.shift();
    if (next) next();
  }
}

async function findExistingFile(dir: string, prefix: string): Promise<string> {
  try {
    const files = await fsp.readdir(dir);
    return files.find((name) => name.startsWith(`${prefix}.`)) || '';
  } catch {
    return '';
  }
}

async function downloadMediaFile(
  sourceUrl: string,
  dir: string,
  prefix: string,
): Promise<{ filename: string; created: boolean }> {
  await fsp.mkdir(dir, { recursive: true });
  const existing = await findExistingFile(dir, prefix);
  if (existing && (await fileExistsNonEmpty(path.join(dir, existing)))) {
    return { filename: existing, created: false };
  }

  let origin = '';
  try {
    origin = new URL(sourceUrl).origin;
  } catch {
    throw new Error('无效媒体地址');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  const tempFile = path.join(
    dir,
    `.${prefix}.${process.pid}.${Date.now()}.part`,
  );
  try {
    const res = await fetch(sourceUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Referer: `${origin}/`,
        Accept: 'image/avif,image/webp,image/apng,image/*,video/*,*/*;q=0.8',
      },
      signal: controller.signal as any,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`文件过大 ${contentLength}`);
    }
    const contentType = res.headers.get('content-type') || '';
    const ext = extFromUrl(sourceUrl) || extFromContentType(contentType);
    const filename = `${prefix}.${ext}`;
    const finalFile = path.join(dir, filename);
    if (await fileExistsNonEmpty(finalFile)) {
      return { filename, created: false };
    }

    let received = 0;
    const stream = res.body as any;
    if (!stream) throw new Error('空响应');
    await new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(tempFile);
      let settled = false;
      const fail = (err: any) => {
        if (settled) return;
        settled = true;
        try {
          stream.unpipe(out);
          out.destroy();
          stream.destroy();
        } catch {
          // ignore
        }
        reject(err);
      };
      stream.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_DOWNLOAD_BYTES) {
          fail(new Error('文件过大'));
        }
      });
      stream.on('error', fail);
      out.on('error', fail);
      out.on('finish', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      stream.pipe(out);
    });
    if (received <= 0) throw new Error('空文件');
    await fsp.rm(finalFile, { force: true });
    await fsp.rename(tempFile, finalFile);
    return { filename, created: true };
  } catch (err: any) {
    await fsp.rm(tempFile, { force: true }).catch(() => {});
    const reason =
      err?.name === 'AbortError' ? '下载超时' : err?.message || String(err);
    throw new Error(reason);
  } finally {
    clearTimeout(timer);
  }
}

export interface HuiyanLocalMedia {
  images: string[];
  videos: string[];
}

export type HuiyanMediaProgress = () => void;

export function huiyanAlbumMediaDir(
  province: unknown,
  albumId: string,
): string {
  return albumDir(province, albumId);
}

export function huiyanAlbumMediaUrlPrefix(
  province: unknown,
  albumId: string,
): string {
  return albumUrlPrefix(province, albumId);
}

async function cacheMediaList(
  list: any,
  albumId: string,
  province: unknown,
  dir: string,
  kind: 'img' | 'vid',
  onProgress?: HuiyanMediaProgress,
  onFileCreated?: (filePath: string) => void,
): Promise<{ urls: string[]; files: Set<string> }> {
  const media = Array.isArray(list) ? list : [];
  const urls: string[] = new Array(media.length).fill('');
  const files = new Set<string>();
  const urlPrefix = albumUrlPrefix(province, albumId);
  await Promise.all(
    media.map(async (item: any, index: number) => {
      const sourceUrl = item?.url;
      if (!isHttpUrl(sourceUrl)) return;
      const hash = crypto
        .createHash('sha1')
        .update(sourceUrl)
        .digest('hex')
        .slice(0, 12);
      const prefix = `${kind}-${index}-${hash}`;
      try {
        const { filename, created } = await withDownloadSlot(() =>
          downloadMediaFile(sourceUrl, dir, prefix),
        );
        files.add(filename);
        urls[index] = `${urlPrefix}/${filename}`;
        if (created) onFileCreated?.(path.join(dir, filename));
      } catch (err: any) {
        debug(
          '专辑 %s 下载%s失败: %s (%s)',
          albumId,
          kind === 'img' ? '图片' : '视频',
          err?.message || err,
          sourceUrl.slice(0, 100),
        );
      } finally {
        onProgress?.();
      }
    }),
  );
  return { urls, files };
}

async function pruneAlbumDir(dir: string, keep: Set<string>) {
  try {
    const entries = await fsp.readdir(dir);
    await Promise.all(
      entries.map(async (name) => {
        if (keep.has(name)) return;
        if (name.startsWith('.')) return;
        await fsp
          .rm(path.join(dir, name), { force: true, recursive: true })
          .catch(() => {});
      }),
    );
  } catch {
    // 目录不存在等忽略
  }
}

/** 同步时把相册的图片/视频下载到 tmp/{省份}/goods_{id}/ */
export async function cacheHuiyanAlbumMedia(
  rawItem: any,
  albumId: string,
  province?: unknown,
  onProgress?: HuiyanMediaProgress,
  onFileCreated?: (filePath: string) => void,
): Promise<HuiyanLocalMedia> {
  if (!albumId) return { images: [], videos: [] };
  const dir = albumDir(province, albumId);
  const hasMedia =
    (Array.isArray(rawItem?.images) && rawItem.images.length > 0) ||
    (Array.isArray(rawItem?.videos) && rawItem.videos.length > 0);
  if (!hasMedia) {
    await pruneAlbumDir(dir, new Set());
    return { images: [], videos: [] };
  }

  const [images, videos] = await Promise.all([
    cacheMediaList(
      rawItem?.images,
      albumId,
      province,
      dir,
      'img',
      onProgress,
      onFileCreated,
    ),
    cacheMediaList(
      rawItem?.videos,
      albumId,
      province,
      dir,
      'vid',
      onProgress,
      onFileCreated,
    ),
  ]);
  const keep = new Set<string>([...images.files, ...videos.files]);
  await pruneAlbumDir(dir, keep);
  return { images: images.urls, videos: videos.urls };
}

export async function removeHuiyanAlbumMediaDirs(
  items: Array<{ albumId: string; province?: unknown }>,
) {
  await Promise.all(
    (items || [])
      .filter((it) => it && it.albumId)
      .map((it) =>
        fsp
          .rm(albumDir(it.province, it.albumId), {
            recursive: true,
            force: true,
          })
          .catch(() => {}),
      ),
  );
}

/** 把数据库里的本地媒体地址覆盖到 raw 上，供 Mini App / TG 直接使用 */
export function withHuiyanLocalMedia(rawItem: any, localMedia?: any): any {
  if (!rawItem || typeof rawItem !== 'object') return rawItem;
  if (!localMedia || typeof localMedia !== 'object') return rawItem;
  const applyList = (list: any, localList: any) => {
    if (!Array.isArray(list)) return list;
    if (!Array.isArray(localList) || !localList.length) return list;
    return list.map((media, index) => {
      if (!media || typeof media !== 'object') return media;
      const local =
        typeof localList[index] === 'string' ? localList[index].trim() : '';
      if (!local) return media;
      const sourceUrl = typeof media.url === 'string' ? media.url : '';
      return {
        ...media,
        url: local,
        ...(sourceUrl ? { sourceUrl } : {}),
      };
    });
  };
  return {
    ...rawItem,
    ...(Array.isArray(rawItem.images)
      ? { images: applyList(rawItem.images, localMedia.images) }
      : {}),
    ...(Array.isArray(rawItem.videos)
      ? { videos: applyList(rawItem.videos, localMedia.videos) }
      : {}),
  };
}

export function isHuiyanLocalMediaUrl(publicUrl: string): boolean {
  return typeof publicUrl === 'string' && MEDIA_URL_RE.test(publicUrl);
}

/** 将 /api/upload/{省份}/goods_{id}/... 映射为服务器 tmp/{省份}/goods_{id}/... 本地文件路径（防目录穿越） */
export function resolveHuiyanLocalMediaPath(publicUrl: string): string | null {
  if (!isHuiyanLocalMediaUrl(publicUrl)) return null;
  let decoded = publicUrl;
  try {
    decoded = decodeURIComponent(publicUrl);
  } catch {
    return null;
  }
  if (!MEDIA_URL_RE.test(decoded)) return null;
  const rel = decoded.slice(HUIYAN_MEDIA_URL_PREFIX.length).replace(/^\/+/, '');
  const resolved = path.resolve(HUIYAN_MEDIA_TMP_ROOT, rel);
  const root = path.resolve(HUIYAN_MEDIA_TMP_ROOT);
  if (!resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

export async function checkHuiyanLocalMediaFile(
  publicUrl: string,
): Promise<string | null> {
  const full = resolveHuiyanLocalMediaPath(publicUrl);
  if (!full) return null;
  return (await fileExistsNonEmpty(full)) ? full : null;
}
