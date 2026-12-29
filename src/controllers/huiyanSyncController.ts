import { Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import HuiyanSyncRun from '../models/huiyanSyncRun';
import { parsePriceTags } from '../models/huiyanSyncSetting';
import {
  getHuiyanAccount,
  getSyncSetting,
  isSyncBusy,
  requestStopSync,
  retrySyncRun,
  runView,
  saveHuiyanAccount,
  saveSyncSetting,
} from '../services/huiyanSyncService';

export async function getSyncState(_req: Request, res: Response) {
  try {
    const [config, docs, huiyanAccount] = await Promise.all([
      getSyncSetting(),
      HuiyanSyncRun.find({}).sort({ startedAt: -1 }).limit(20).lean(),
      getHuiyanAccount(),
    ]);
    const history = docs.map((d: any) => runView(d));
    const runningDoc = docs.find((d: any) => d.status === 'running');
    const currentRun = runningDoc ? runView(runningDoc) : null;
    const lastFinished = docs.find((d: any) => d.status !== 'running');
    res.json({
      success: true,
      data: {
        config,
        huiyanAccount,
        running: Boolean(currentRun) || isSyncBusy(),
        currentRun,
        lastRun: lastFinished ? runView(lastFinished) : currentRun,
        history,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `加载同步任务失败：${err?.message || err}`,
    });
  }
}

export async function updateSyncConfig(req: Request, res: Response) {
  try {
    const body = req.body || {};
    const dailyTime = String(body.dailyTime ?? '').trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyTime)) {
      res.status(400).json({
        success: false,
        message: '开始时间格式应为 HH:mm（例如 03:00）',
      });
      return;
    }
    const batchSize = Number(body.batchSize);
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
      res.status(400).json({
        success: false,
        message: '每批条数需为 1-50 的整数',
      });
      return;
    }
    const intervalMs =
      body.intervalMs === undefined ? 3000 : Number(body.intervalMs);
    if (
      !Number.isInteger(intervalMs) ||
      intervalMs < 3000 ||
      intervalMs > 60_000
    ) {
      res.status(400).json({
        success: false,
        message: '批次间隔不能低于 3 秒，且不超过 60 秒',
      });
      return;
    }
    const priceTags = parsePriceTags(
      body.priceTags === undefined ? [2] : body.priceTags,
    );
    if (!priceTags.length) {
      res.status(400).json({
        success: false,
        message: '请至少选择一个同步分类（大圈/中圈）',
      });
      return;
    }
    const config = await saveSyncSetting({
      enabled: body.enabled !== false,
      dailyTime,
      batchSize,
      intervalMs,
      priceTags,
    });
    res.json({ success: true, data: { config } });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `保存同步设置失败：${err?.message || err}`,
    });
  }
}

export async function updateHuiyanAccount(req: Request, res: Response) {
  try {
    const body = req.body || {};
    const huiyanAccount = await saveHuiyanAccount({
      username: body.username,
      password: body.password,
    });
    res.json({ success: true, data: { huiyanAccount } });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      message: err?.message || '保存汇言账号失败',
    });
  }
}

export async function stopSync(_req: Request, res: Response) {
  try {
    if (!(await requestStopSync())) {
      res.status(400).json({
        success: false,
        message: '当前没有正在运行的同步任务',
      });
      return;
    }
    res.json({
      success: true,
      message: '已请求停止，当前批次完成后停止',
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `停止同步任务失败：${err?.message || err}`,
    });
  }
}

export async function retrySync(req: Request, res: Response) {
  try {
    const id = String(req.params.id || '').trim();
    if (!isValidObjectId(id)) {
      res.status(400).json({
        success: false,
        message: '任务记录 ID 无效',
      });
      return;
    }
    const run = await retrySyncRun(id);
    res.json({
      success: true,
      message: `已从失败进度 ${Number(run.current) || 0} / ${
        Number(run.total) || Number(run.current) || 0
      } 继续重试`,
    });
  } catch (err: any) {
    const message = err?.message || '重试同步任务失败';
    const status = message === '任务记录不存在' ? 404 : 400;
    res.status(status).json({ success: false, message });
  }
}

export async function deleteSyncRun(req: Request, res: Response) {
  try {
    const id = String(req.params.id || '').trim();
    if (!isValidObjectId(id)) {
      res.status(400).json({
        success: false,
        message: '任务记录 ID 无效',
      });
      return;
    }
    const run: any = await HuiyanSyncRun.findById(id).select('status').lean();
    if (!run) {
      res.status(404).json({
        success: false,
        message: '任务记录不存在',
      });
      return;
    }
    if (run.status === 'running') {
      res.status(400).json({
        success: false,
        message: '运行中的任务不能删除，请先停止任务',
      });
      return;
    }
    await HuiyanSyncRun.deleteOne({ _id: id });
    res.json({
      success: true,
      message: '任务记录已删除',
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `删除任务记录失败：${err?.message || err}`,
    });
  }
}
