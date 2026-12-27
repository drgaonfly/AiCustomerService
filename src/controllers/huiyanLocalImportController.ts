import { Request, Response } from 'express';
import {
  getLocalImportJob,
  listLocalAccountFiles,
  startLocalIsarExport,
} from '../services/huiyanLocalImportService';

export async function getLocalImportAccounts(_req: Request, res: Response) {
  try {
    const data = await listLocalAccountFiles();
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: err?.message || '读取本地账号目录失败',
    });
  }
}

export async function startLocalImportExport(req: Request, res: Response) {
  try {
    const body = req.body || {};
    const folder = String(body.folder || '').trim();
    const file = String(body.file || '').trim();
    if (!folder || !file) {
      res.status(400).json({ success: false, message: '请选择账号文件' });
      return;
    }
    const job = await startLocalIsarExport(folder, file);
    res.json({ success: true, data: { job } });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      message: err?.message || '启动导出失败',
    });
  }
}

export async function getLocalImportStatus(_req: Request, res: Response) {
  res.json({ success: true, data: { job: getLocalImportJob() } });
}
