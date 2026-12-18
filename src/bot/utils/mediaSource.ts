import fsp from 'fs/promises';
import { InputFile } from 'grammy';
import createDebug from 'debug';
import {
  isHuiyanLocalMediaUrl,
  resolveHuiyanLocalMediaPath,
} from '../../services/huiyanMediaService';

const debug = createDebug('bot:media');

export interface LocalMediaSource {
  file: InputFile;
  size: number;
}

// 只发送已同步到本地 tmp 的媒体文件；不访问原始图床链接。
export async function mediaSource(
  url: string,
): Promise<LocalMediaSource | null> {
  if (!isHuiyanLocalMediaUrl(url)) {
    debug('非本地媒体，跳过: %s', String(url).slice(0, 100));
    return null;
  }
  const localPath = resolveHuiyanLocalMediaPath(url);
  if (localPath) {
    try {
      const stat = await fsp.stat(localPath);
      if (stat.isFile() && stat.size > 0) {
        return { file: new InputFile(localPath), size: stat.size };
      }
    } catch {
      // 文件不存在等
    }
  }
  debug('本地媒体文件不存在，跳过: %s', url);
  return null;
}
