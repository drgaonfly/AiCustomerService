import fetch from 'node-fetch';
import createDebug from 'debug';

const debug = createDebug('service:telegram-avatar');
const avatarPathCache = new Map<string, { filePath: string; at: number }>();
const AVATAR_CACHE_TTL_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

export async function fetchTelegramUserAvatar(
  token: string,
  botKey: string,
  userId: string,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const botToken = String(token || '').trim();
  if (!botToken || !/^\d+$/.test(userId)) return null;
  const cacheKey = `${botKey}:${userId}`;
  const cached = avatarPathCache.get(cacheKey);
  let filePath =
    cached && Date.now() - cached.at < AVATAR_CACHE_TTL_MS
      ? cached.filePath
      : '';
  if (!filePath) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const photosRes = await fetch(
        `https://api.telegram.org/bot${botToken}/getUserProfilePhotos?user_id=${encodeURIComponent(
          userId,
        )}&limit=1`,
        { signal: controller.signal as any },
      );
      const photosJson: any = await photosRes.json().catch(() => null);
      if (!photosJson?.ok) return null;
      const sizes = photosJson.result?.photos?.[0];
      if (!Array.isArray(sizes) || !sizes.length) return null;
      const pick =
        sizes.find((s: any) => s?.width >= 160 && s?.height >= 160) ||
        sizes[sizes.length - 1];
      const fileId = pick?.file_id;
      if (!fileId) return null;
      const fileRes = await fetch(
        `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(
          fileId,
        )}`,
        { signal: controller.signal as any },
      );
      const fileJson: any = await fileRes.json().catch(() => null);
      if (!fileJson?.ok || !fileJson.result?.file_path) return null;
      filePath = String(fileJson.result.file_path);
    } catch (err: any) {
      debug('获取用户头像失败: %s', err?.message || err);
      return null;
    } finally {
      clearTimeout(timer);
    }
    avatarPathCache.set(cacheKey, { filePath, at: Date.now() });
  }
  try {
    const imgRes = await fetch(
      `https://api.telegram.org/file/bot${botToken}/${filePath}`,
    );
    if (!imgRes.ok) {
      avatarPathCache.delete(cacheKey);
      return null;
    }
    return {
      buffer: await imgRes.buffer(),
      contentType: imgRes.headers.get('content-type') || 'image/jpeg',
    };
  } catch {
    return null;
  }
}
