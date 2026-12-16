import fetch from 'node-fetch';
import https from 'https';
import { InputFile } from 'grammy';
import createDebug from 'debug';
import {
  checkHuiyanLocalMediaFile,
  isHuiyanLocalMediaUrl,
} from '../../services/huiyanMediaService';

const debug = createDebug('bot:media');

const DOWNLOAD_TIMEOUT_MS = 45_000;
const MAX_BYTES = 49 * 1024 * 1024;

// 复用同一条 TLS 连接，避免高并发握手被图床断开
const httpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 1,
  keepAliveMsecs: 30_000,
});

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

// Telegram 拉取图床直链经常失败（WEBPAGE_CURL_FAILED / failed to get HTTP URL content），
// 统一服务端下载后上传文件；下载失败重试后仍失败则放弃该条，不再退回直链。
export async function mediaSource(
  url: string,
  fallbackUrl?: string,
): Promise<InputFile | null> {
  if (isHuiyanLocalMediaUrl(url)) {
    const localPath = await checkHuiyanLocalMediaFile(url);
    if (localPath) {
      return new InputFile(localPath);
    }
    if (fallbackUrl && /^https?:\/\//i.test(fallbackUrl)) {
      url = fallbackUrl;
    } else {
      debug('本地媒体文件不存在: %s', url);
      return null;
    }
  }
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }

  let lastReason = '';
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Referer: `${origin}/`,
          Accept: 'image/avif,image/webp,image/apng,image/*,video/*,*/*;q=0.8',
        },
        agent: httpsAgent as any,
        signal: controller.signal as any,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > MAX_BYTES)
        throw new Error(`文件过大 ${contentLength}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error('空文件');
      if (buf.length > MAX_BYTES) throw new Error(`文件过大 ${buf.length}`);
      const contentType = (res.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const ext =
        EXT_BY_TYPE[contentType] ||
        (contentType.startsWith('video/') ? 'mp4' : 'jpg');
      const uniq = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      return new InputFile(buf, `media_${uniq}.${ext}`);
    } catch (err: any) {
      lastReason =
        err?.name === 'AbortError' ? '下载超时' : err?.message || String(err);
      debug('下载媒体失败: %s (%s)', lastReason, url.slice(0, 100));
    } finally {
      clearTimeout(timer);
    }
  }

  debug('下载媒体最终失败，放弃该条: %s (%s)', lastReason, url.slice(0, 100));
  return null;
}
