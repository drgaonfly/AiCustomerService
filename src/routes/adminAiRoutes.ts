import express from 'express';
import {
  getAiConfig,
  saveAiConfig,
  listOnlineBots,
  listModels,
  listChatMessages,
} from '../controllers/adminAiController';

const router = express.Router();

router.get('/config', getAiConfig);
router.put('/config', saveAiConfig);
router.get('/bots', listOnlineBots);
router.get('/models', listModels);
router.get('/messages', listChatMessages);

export default router;
