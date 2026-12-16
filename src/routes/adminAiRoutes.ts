import express from 'express';
import {
  getAiConfig,
  saveAiConfig,
  listOnlineBots,
  createAdminBot,
  restartAdminBot,
  stopAdminBot,
  deleteAdminBot,
  listModels,
  listChatMessages,
} from '../controllers/adminAiController';

const router = express.Router();

router.get('/config', getAiConfig);
router.put('/config', saveAiConfig);
router.get('/bots', listOnlineBots);
router.post('/bots', createAdminBot);
router.post('/bots/:id/restart', restartAdminBot);
router.post('/bots/:id/stop', stopAdminBot);
router.delete('/bots/:id', deleteAdminBot);
router.get('/models', listModels);
router.get('/messages', listChatMessages);

export default router;
