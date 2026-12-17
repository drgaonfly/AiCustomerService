import { InputFile } from 'grammy';
import createDebug from 'debug';
import {
  checkHuiyanLocalMediaFile,
  isHuiyanLocalMediaUrl,
} from '../../services/huiyanMediaService';

const debug = createDebug('bot:media');

// 只发送已同步到本地 tmp 的媒体文件；不访问原始图床链接。
export async function mediaSource(url: string): Promise<InputFile | null> {
  if (!isHuiyanLocalMediaUrl(url)) {
    debug('非本地媒体，跳过: %s', String(url).slice(0, 100));
    return null;
  }
  const localPath = await checkHuiyanLocalMediaFile(url);
  if (localPath) {
    return new InputFile(localPath);
  }
  debug('本地媒体文件不存在，跳过: %s', url);
  return null;
}
