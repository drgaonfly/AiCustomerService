import cron from 'node-cron';
import setupDB from '../utils/db';
import { setupRedis } from '../utils/redis';
import {
  checkHuiyanSyncSchedule,
  recoverInterruptedHuiyanSyncRuns,
} from './cron/huiyanSync';
import { cleanupExpiredLocalAlbums } from '../services/huiyanLocalImportService';
import { compressPendingMedia } from '../services/huiyanMediaCompressService';
import createDebug from 'debug';

const debug = createDebug('cron:scraper');

let mediaCompressing = false;

async function runMediaCompress() {
  if (mediaCompressing) return;
  mediaCompressing = true;
  try {
    await compressPendingMedia();
  } catch (err: any) {
    console.error('[cron] compressPendingMedia 失败:', err?.message || err);
  } finally {
    mediaCompressing = false;
  }
}

async function runLocalAlbumCleanup() {
  try {
    await cleanupExpiredLocalAlbums();
  } catch (err: any) {
    console.error(
      '[cron] cleanupExpiredLocalAlbums 失败:',
      err?.message || err,
    );
  }
}

async function bootstrap() {
  await setupDB();
  await setupRedis();
  await recoverInterruptedHuiyanSyncRuns();
  debug('[hookup-scraper] 连接成功，启动汇言同步定时任务...');

  await runLocalAlbumCleanup();
  cron.schedule('*/10 * * * *', runLocalAlbumCleanup);
  cron.schedule('5-59/10 * * * *', runMediaCompress);

  // 每分钟检查后台配置的每日同步时间（北京时间），到点触发同步
  cron.schedule('* * * * *', async () => {
    debug('[cron] checkHuiyanSyncSchedule 触发');
    try {
      await checkHuiyanSyncSchedule();
    } catch (err: any) {
      console.error(
        '[cron] checkHuiyanSyncSchedule 失败:',
        err?.message || err,
      );
    }
  });

  debug('[hookup-scraper] 任务已注册，常驻运行中...');
}

bootstrap().catch((err) => {
  console.error('[hookup-scraper] 启动失败:', err);
  process.exit(1);
});
