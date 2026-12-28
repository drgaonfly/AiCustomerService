import { Request, Response } from 'express';
import HuiyanMediaCompress from '../models/huiyanMediaCompress';
import HuiyanMediaCompressRun from '../models/huiyanMediaCompressRun';
import {
  getMediaCompressSetting,
  mediaCompressRunView,
  saveMediaCompressSetting,
} from '../services/huiyanMediaCompressService';

export async function getMediaCompressState(_req: Request, res: Response) {
  try {
    const [config, docs, groups] = await Promise.all([
      getMediaCompressSetting(),
      HuiyanMediaCompressRun.find({}).sort({ startedAt: -1 }).limit(20).lean(),
      HuiyanMediaCompress.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            savedBytes: { $sum: '$savedBytes' },
          },
        },
      ]),
    ]);

    const totals = {
      files: 0,
      compressedFiles: 0,
      skippedFiles: 0,
      failedFiles: 0,
      savedBytes: 0,
    };
    for (const group of groups as any[]) {
      const count = Number(group.count) || 0;
      const savedBytes = Number(group.savedBytes) || 0;
      totals.files += count;
      totals.savedBytes += savedBytes;
      if (group._id === 'compressed') totals.compressedFiles += count;
      else if (group._id === 'skipped') totals.skippedFiles += count;
      else if (group._id === 'failed') totals.failedFiles += count;
    }

    const history = docs.map((d: any) => mediaCompressRunView(d));
    const runningDoc = docs.find((d: any) => d.status === 'running');
    const currentRun = runningDoc ? mediaCompressRunView(runningDoc) : null;
    const lastFinished = docs.find((d: any) => d.status !== 'running');
    res.json({
      success: true,
      data: {
        config,
        running: Boolean(currentRun),
        currentRun,
        lastRun: lastFinished ? mediaCompressRunView(lastFinished) : currentRun,
        history,
        totals,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `加载媒体压缩状态失败：${err?.message || err}`,
    });
  }
}

export async function updateMediaCompressConfig(req: Request, res: Response) {
  try {
    const body = req.body || {};
    const dailyTime = String(body.dailyTime ?? '').trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyTime)) {
      res.status(400).json({
        success: false,
        message: '开始时间格式应为 HH:mm（例如 04:00）',
      });
      return;
    }
    const config = await saveMediaCompressSetting({
      enabled: body.enabled !== false,
      dailyTime,
    });
    res.json({ success: true, data: { config } });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `保存媒体压缩设置失败：${err?.message || err}`,
    });
  }
}
