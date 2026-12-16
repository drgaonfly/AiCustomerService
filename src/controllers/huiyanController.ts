import { Request, Response } from 'express';
import {
  huiyanAlbumsWithServerToken,
  normalizeAlbumQuery,
} from '../services/huiyanApiService';

/** 按地区等条件查询列表数据；Mini App 使用服务端账号静默登录 */
export async function albums(req: Request, res: Response) {
  const query = normalizeAlbumQuery(req.body?.query);
  const data = await huiyanAlbumsWithServerToken(query);
  res.json({ success: true, data });
}
