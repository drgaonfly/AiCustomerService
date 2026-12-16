import cron from 'node-cron';
import setupDB from '../utils/db';
import { setupRedis } from '../utils/redis';
import {
  checkHuiyanSyncSchedule,
  recoverInterruptedHuiyanSyncRuns,
} from './cron/huiyanSync';
import createDebug from 'debug';

const debug = createDebug('cron:scraper');

async function bootstrap() {
  await setupDB();
  await setupRedis();
  await recoverInterruptedHuiyanSyncRuns();
  debug('[hookup-scraper] 连接成功，启动汇言同步定时任务...');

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
