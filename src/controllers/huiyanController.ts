import { Request, Response } from 'express';
import { queryMiniAppAlbums } from '../services/huiyanAlbumService';
import { verifyBotOwner } from './miniAppController';

const PRIVATE_PRICE_FIELDS = [
  'price',
  'priceP',
  'pricePDuration',
  'pricePP',
  'pricePPDuration',
];

function maskContactFields(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const out: any = { ...item };
  if (
    out.contact &&
    typeof out.contact === 'object' &&
    !Array.isArray(out.contact)
  ) {
    const masked: Record<string, string> = {};
    for (const [key, value] of Object.entries(out.contact)) {
      if (value === null || value === undefined) continue;
      const text = String(value).trim();
      if (text) masked[key] = '****';
    }
    out.contact = masked;
  }
  return out;
}

function sanitizeForConsumer(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const out: any = { ...item };
  delete out.accountId;
  delete out.createTime;
  delete out.updateTime;
  for (const field of PRIVATE_PRICE_FIELDS) delete out[field];
  return maskContactFields(out);
}

/** 查询本地已同步的大圈数据；Mini App 不再实时访问汇言接口 */
export async function albums(req: Request, res: Response) {
  const isOwner = await verifyBotOwner(
    req.headers['x-init-data'],
    req.headers['x-bot-id'],
  );
  const result = await queryMiniAppAlbums(req.body?.query);
  result.items = result.items.map((item) =>
    isOwner ? maskContactFields(item) : sanitizeForConsumer(item),
  );
  res.json({ success: true, data: { code: 200, result } });
}
