import createDebug from 'debug';
import HuiyanSyncRun from '../../models/huiyanSyncRun';
import {
  cleanupStaleSyncRuns,
  getSyncSetting,
  startSyncRun,
  SyncBusyError,
} from '../../services/huiyanSyncService';

const debug = createDebug('cron:huiyan-sync');

function beijingNowParts(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const iso = shifted.toISOString();
  return { date: iso.slice(0, 10), hhmm: iso.slice(11, 16) };
}

export async function recoverInterruptedHuiyanSyncRuns() {
  try {
    const res = await HuiyanSyncRun.updateMany(
      { status: 'running' },
      {
        $set: {
          status: 'failed',
          error: '任务进程重启，任务已中断',
          finishedAt: new Date(),
          stopRequested: false,
        },
      },
    );
    if (res.modifiedCount) {
      console.log(`[huiyan-sync] 清理上次异常中断任务 ${res.modifiedCount} 条`);
    }
  } catch (err: any) {
    console.error('[huiyan-sync] 清理中断任务失败:', err?.message || err);
  }
}

export async function checkHuiyanSyncSchedule() {
  await cleanupStaleSyncRuns();
  const cfg = await getSyncSetting();
  const bj = beijingNowParts();
  debug(
    '[huiyan-sync] 北京时间 %s，配置时间 %s，enabled=%s',
    bj.hhmm,
    cfg.dailyTime,
    cfg.enabled,
  );
  if (!cfg.enabled) return;
  if (bj.hhmm !== cfg.dailyTime) return;

  if (await HuiyanSyncRun.exists({ status: 'running' })) return;
  const already = await HuiyanSyncRun.exists({
    trigger: 'schedule',
    scheduleDate: bj.date,
  });
  if (already) return;

  try {
    const run: any = await startSyncRun('schedule', bj.date);
    console.log(
      `[huiyan-sync] 定时任务已触发（${bj.date} ${bj.hhmm}，run=${run?._id}）`,
    );
  } catch (err) {
    if (!(err instanceof SyncBusyError)) throw err;
  }
}
