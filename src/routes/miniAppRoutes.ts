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
  getOwnerChatAvatar,
  getOwnerKnowledge,
  updateOwnerKnowledge,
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
router.get('/chat/avatar', getOwnerChatAvatar);
router.get('/knowledge', getOwnerKnowledge);
router.put('/knowledge', updateOwnerKnowledge);

export default router;
