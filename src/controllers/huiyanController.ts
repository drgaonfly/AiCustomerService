import { Request, Response } from 'express';
import { queryMiniAppAlbums } from '../services/huiyanAlbumService';

/** 查询本地已同步的大圈数据；Mini App 不再实时访问汇言接口 */
export async function albums(req: Request, res: Response) {
  const result = await queryMiniAppAlbums(req.body?.query);
  res.json({ success: true, data: { code: 200, result } });
}
