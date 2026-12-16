import express, { Express, Request, Response } from 'express';
import dotenv from 'dotenv';
import path from 'path';

import { errorHandler, notFound } from './middlewares/errorMiddleware';
import morgan from 'morgan';
import cors from 'cors';
import http from 'http';
import { setupRedis } from './utils/redis';
import setupDB from './utils/db';

import userRoutes from './routes/userRoutes';
import roleRoutes from './routes/roleRoutes';
import authRoutes from './routes/authRoutes';
import menuRoutes from './routes/menuRoutes';
import permissionRoutes from './routes/permissionRoutes';
import permissionGroupRoutes from './routes/permissionGroupRoutes';
import uploadRoutes from './routes/uploadRoutes';
import dataPermissionRoutes from './routes/dataPermissionRoutes';
import proxyRoutes from './routes/proxyRoutes';
import employeeRoutes from './routes/employeeRoutes';
import customerRoutes from './routes/customerRoutes';
import botRoutes from './routes/botRoutes';
import botUserRoutes from './routes/botUserRoutes';
import botWebhooksRoutes from './routes/botWebhooksRoutes';
import groupRoutes from './routes/groupRoutes';
import botMessageRoutes from './routes/botMessageRoutes';
import messsageRoutes from './routes/messageRoutes';
import receiveMessageRoute from './routes/receiveMessageRoute';
import walletRoutes from './routes/walletRoute';
import groupMessageRoutes from './routes/groupMessageRoutes';
import botUserConfigRoutes from './routes/botUserConfigRoutes';
import subscriptionRoutes from './routes/subscriptionRoutes';
import miniAppRoutes from './routes/miniAppRoutes';
import huiyanRoutes from './routes/huiyanRoutes';
import adminAiRoutes from './routes/adminAiRoutes';

dotenv.config();

// 单个未捕获的 rejection 不应让整个服务（所有机器人）重启
process.on('unhandledRejection', (reason: any) => {
  console.error('unhandledRejection:', reason?.error ?? reason);
});

const app: Express = express();
const server = http.createServer(app);

app.use(cors());

if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

app.use(express.json());

app.get('/', (req: Request, res: Response) => {
  res.send('API is running...ok');
});

// 使用新路由
app.use('/api/users', userRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/menus', menuRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/permissions', permissionRoutes);
app.use('/api/permission-groups', permissionGroupRoutes);
app.use('/api/data-permissions', dataPermissionRoutes);
app.use('/api/proxies', proxyRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/bots', botRoutes);
app.use('/api/bot-users', botUserRoutes);
app.use('/bot-webhooks', botWebhooksRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/bot-messages', botMessageRoutes);
app.use('/api/messages', messsageRoutes);
app.use('/api/receive-message', receiveMessageRoute);
app.use('/api/wallets', walletRoutes);
app.use('/api/group-messages', groupMessageRoutes);
app.use('/api/bot-user-configs', botUserConfigRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/mini-app', miniAppRoutes);
app.use('/api/huiyan', huiyanRoutes);
app.use('/api/admin/ai', adminAiRoutes);

// 推荐卡片直达链接：/mini-app/album/T11937（独立路径，避免 Telegram 复用同一 URL 页面）
app.get('/mini-app/album/:keyword', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(process.cwd(), 'src', 'public', 'huiyan.html'));
});

// Mini App 静态页面（no-store，避免 Telegram 内置浏览器缓存旧页面）
app.use(
  '/mini-app',
  express.static('src/public', {
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-store'),
  }),
);

// 管理后台页面
app.use(
  '/admin',
  express.static('src/public/admin', {
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-store'),
  }),
);

setupDB();
setupRedis();
// 启动定时任务调度器
// startTaskScheduler();

// 初始化 Socket.IO

console.log('Socket.IO server initialized');
// authorized(); // 授权用户收益率生成
// stacking(); // 质押用户收益率生成

// process.env.NODE_ENV === 'production' && startWebHookBot();

app.use(notFound);
app.use(errorHandler);
// telegramClient();

const PORT: string | number = process.env.PORT || 5000;
server.listen(PORT, () =>
  console.log(`Server is running at http://localhost:${PORT}`),
);
