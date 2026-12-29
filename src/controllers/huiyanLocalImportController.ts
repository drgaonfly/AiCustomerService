import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import {
  getLocalImportJob,
  startLocalIsarImport,
} from '../services/huiyanLocalImportService';
import HuiyanLocalImportRun from '../models/huiyanLocalImportRun';

const uploadDir = path.join(os.tmpdir(), 'huiyan-isar-uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, _file, cb) =>
      cb(null, `${Date.now()}_${crypto.randomInt(1e6)}.isar`),
  }),
  limits: { fileSize: 1024 * 1024 * 500 },
});

export function uploadLocalImportFile(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  upload.single('file')(req, res, (err: any) => {
    if (!err) {
      next();
      return;
    }
    const message =
      err?.code === 'LIMIT_FILE_SIZE'
        ? '文件过大，最大支持 500MB'
        : err?.message || '上传失败';
    res.status(400).json({ success: false, message });
  });
}

function decodeUploadName(name: string) {
  const raw = String(name || '');
  if (!raw) return '';
  const decoded = Buffer.from(raw, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? raw : decoded;
}

export async function startLocalImport(req: Request, res: Response) {
  const file = req.file;
  if (!file) {
    res.status(400).json({ success: false, message: '请选择 .isar 文件' });
    return;
  }
  const originalName = decodeUploadName(file.originalname) || 'upload.isar';
  try {
    if (!/\.isar$/i.test(originalName)) {
      throw new Error('请选择 .isar 文件');
    }
    const priceTag = Number(req.body?.priceTag);
    if (priceTag !== 1 && priceTag !== 2) {
      throw new Error('请选择上传到大圈或中圈');
    }
    const windowMinutes = Number(req.body?.windowMinutes);
    if (!Number.isFinite(windowMinutes) || windowMinutes <= 0) {
      throw new Error('请输入有效的分钟数');
    }
    const job = await startLocalIsarImport(file.path, originalName, {
      priceTag,
      windowMinutes,
    });
    res.json({ success: true, data: { job } });
  } catch (err: any) {
    await fs.promises.rm(file.path, { force: true }).catch(() => {});
    res.status(400).json({
      success: false,
      message: err?.message || '启动导入失败',
    });
  }
}

export async function getLocalImportStatus(_req: Request, res: Response) {
  res.json({ success: true, data: { job: getLocalImportJob() } });
}

export async function getLocalImportHistory(_req: Request, res: Response) {
  try {
    const docs = await HuiyanLocalImportRun.find({})
      .sort({ startedAt: -1 })
      .limit(30)
      .lean();
    res.json({ success: true, data: { history: docs } });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `加载导入记录失败：${err?.message || err}`,
    });
  }
}
