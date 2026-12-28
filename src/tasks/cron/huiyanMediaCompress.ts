import createDebug from 'debug';
import HuiyanMediaCompressRun from '../../models/huiyanMediaCompressRun';
import {
  getMediaCompressSetting,
  MediaCompressBusyError,
  startMediaCompressRun,
} from '../../services/huiyanMediaCompressService';

const debug = createDebug('cron:media-compress');

function beijingNowParts(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const iso = shifted.toISOString();
  return { date: iso.slice(0, 10), hhmm: iso.slice(11, 16) };
}

export async function recoverInterruptedMediaCompressRuns() {
  try {
    const res = await HuiyanMediaCompressRun.updateMany(
      { status: 'running' },
      {
        $set: {
          status: 'failed',
          error: '任务进程重启，任务已中断',
          finishedAt: new Date(),
        },
      },
    );
    if (res.modifiedCount) {
      console.log(
        `[media-compress] 清理上次异常中断任务 ${res.modifiedCount} 条`,
      );
    }
  } catch (err: any) {
    console.error('[media-compress] 清理中断任务失败:', err?.message || err);
  }
}

export async function checkMediaCompressSchedule() {
  const cfg = await getMediaCompressSetting();
  const bj = beijingNowParts();
  debug(
    '[media-compress] 北京时间 %s，配置时间 %s，enabled=%s',
    bj.hhmm,
    cfg.dailyTime,
    cfg.enabled,
  );
  if (!cfg.enabled) return;
  if (bj.hhmm < cfg.dailyTime) return;

  if (await HuiyanMediaCompressRun.exists({ status: 'running' })) return;
  const already = await HuiyanMediaCompressRun.exists({
    trigger: 'schedule',
    scheduleDate: bj.date,
  });
  if (already) return;

  try {
    const run: any = await startMediaCompressRun('schedule', bj.date);
    console.log(
      `[media-compress] 定时任务已触发（${bj.date} ${bj.hhmm}，run=${run?._id}）`,
    );
  } catch (err) {
    if (!(err instanceof MediaCompressBusyError)) throw err;
  }
}
