// src/composers/index.ts
import { Composer } from 'grammy';
import startComposer from './start';
// AI 客服相关功能暂时下线（文件保留，需要时取消注释）
// import helpComposer from './help';
// import contactComposer from './contact';
// import cloneComposer from './clone';
// import subscribeComposer from './subscribe';
// import conversationsComposer from './conversations';

// 创建一个新的 Composer 实例
const userComposer = new Composer();

userComposer.use(startComposer.middleware());

// AI 客服相关功能暂时下线
// userComposer.use(helpComposer.middleware());
// userComposer.use(contactComposer.middleware());
// userComposer.use(cloneComposer.middleware());
// userComposer.use(subscribeComposer.middleware());
// userComposer.use(conversationsComposer.middleware());

export default userComposer;
