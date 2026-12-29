import express from 'express';
import {
  getAiConfig,
  saveAiConfig,
  listOnlineBots,
  createAdminBot,
  updateAdminBot,
  restartAdminBot,
  stopAdminBot,
  deleteAdminBot,
  listModels,
  listChatMessages,
  getAdminBotChatUsers,
  getAdminBotChatMessages,
  getAdminBotChatAvatar,
  updateAdminBotChatLog,
  getAdminBotKnowledge,
  updateAdminBotKnowledge,
  lookupHuiyanAlbum,
} from '../controllers/adminAiController';
import {
  getSyncState,
  updateSyncConfig,
  stopSync,
  retrySync,
  deleteSyncRun,
  updateHuiyanAccount,
} from '../controllers/huiyanSyncController';
import { getAnalytics } from '../controllers/huiyanAnalyticsController';
import {
  uploadLocalImportFile,
  startLocalImport,
  getLocalImportStatus,
  getLocalImportHistory,
} from '../controllers/huiyanLocalImportController';
import {
  getMediaCompressState,
  retryMediaCompressRun,
} from '../controllers/huiyanMediaCompressController';

const router = express.Router();

router.get('/config', getAiConfig);
router.put('/config', saveAiConfig);
router.get('/bots', listOnlineBots);
router.post('/bots', createAdminBot);
router.put('/bots/:id', updateAdminBot);
router.post('/bots/:id/restart', restartAdminBot);
router.post('/bots/:id/stop', stopAdminBot);
router.delete('/bots/:id', deleteAdminBot);
router.get('/bots/:id/chat/users', getAdminBotChatUsers);
router.get('/bots/:id/chat/messages', getAdminBotChatMessages);
router.get('/bots/:id/chat/avatar', getAdminBotChatAvatar);
router.put('/bots/:id/chat/log', updateAdminBotChatLog);
router.get('/bots/:id/knowledge', getAdminBotKnowledge);
router.put('/bots/:id/knowledge', updateAdminBotKnowledge);
router.get('/models', listModels);
router.get('/messages', listChatMessages);
router.get('/sync', getSyncState);
router.put('/sync/config', updateSyncConfig);
router.put('/sync/huiyan-account', updateHuiyanAccount);
router.post('/sync/stop', stopSync);
router.post('/sync/runs/:id/retry', retrySync);
router.delete('/sync/runs/:id', deleteSyncRun);
router.get('/analytics', getAnalytics);
router.get('/albums/lookup', lookupHuiyanAlbum);
router.post('/local-import/import', uploadLocalImportFile, startLocalImport);
router.get('/local-import/status', getLocalImportStatus);
router.get('/local-import/history', getLocalImportHistory);
router.get('/media-compress', getMediaCompressState);
router.post('/media-compress/runs/:id/retry', retryMediaCompressRun);

export default router;
