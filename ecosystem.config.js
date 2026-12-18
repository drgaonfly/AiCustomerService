// PM2 配置文件 - 生产环境
// 使用方式: pm2 start ecosystem.config.js
// 部署更新: pm2 reload ecosystem.config.js

module.exports = {
  apps: [
    // ── 主应用 ────────────────────────────────────────────────
    {
      name: 'hookup-backend',
      cwd: __dirname,
      script: 'dist/index.js',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        DEBUG: 'bot*',
      },
      error_file: './logs/backend-error.log',
      out_file: './logs/backend-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      max_size: '10M',
      retain: 7,
      compress: true,
    },

    // ── 汇言数据爬取定时任务（每分钟检查后台配置的每日开始时间） ──
    {
      name: 'hookup-scraper',
      cwd: __dirname,
      script: 'dist/tasks/scraper.js',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        DEBUG: 'cron*',
      },
      error_file: './logs/scraper-error.log',
      out_file: './logs/scraper-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      max_size: '10M',
      retain: 7,
      compress: true,
    },

    // ── 媒体压缩（每天 04:00 扫描 tmp，压缩超过 TG 限制的图片/视频） ──
    // {
    //   name: 'hookup-media-compress',
    //   cwd: __dirname,
    //   script: 'scripts/compress-media.js',
    //   instances: 1,
    //   autorestart: false,
    //   watch: false,
    //   exec_mode: 'fork',
    //   cron_restart: '0 4 * * *',
    //   env: {
    //     NODE_ENV: 'production',
    //   },
    //   error_file: './logs/media-compress-error.log',
    //   out_file: './logs/media-compress-out.log',
    //   log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    //   merge_logs: true,
    //   max_size: '10M',
    //   retain: 7,
    //   compress: true,
    // },

    // ── Bot Webhook 注册（每小时 :30 重跑一次设置 Webhook） ───
    {
      name: 'hookup-bot',
      cwd: __dirname,
      script: 'dist/bot/index.js',
      instances: 1,
      autorestart: false,   // 执行完即退出，由 cron_restart 定时重启
      watch: false,
      exec_mode: 'fork',
      max_memory_restart: '1G',
      cron_restart: '30 * * * *',
      env: {
        NODE_ENV: 'production',
        DEBUG: 'bot*',
      },
      error_file: './logs/bot-error.log',
      out_file: './logs/bot-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      max_size: '10M',
      retain: 7,
      compress: true,
    },

  ],
};
