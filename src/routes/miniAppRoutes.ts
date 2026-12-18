import express from 'express';
import {
  getConfig,
  saveConfig,
  uploadMedia,
  upload,
  getAutoReplies,
  saveAutoReplies,
  getPublicConfig,
  getOwnerChatUsers,
  getOwnerChatMessages,
} from '../controllers/miniAppController';

const router = express.Router();

router.get('/config', getConfig);
router.get('/public-config', getPublicConfig);
router.post('/config', saveConfig);
router.post('/upload', upload.single('file'), uploadMedia);
router.get('/auto-replies', getAutoReplies);
router.post('/auto-replies', saveAutoReplies);
router.get('/chat/users', getOwnerChatUsers);
router.get('/chat/messages', getOwnerChatMessages);

export default router;
