import path from 'path';
import express from 'express';
import {
  getOssCredentials,
  handleFileUpload,
  getS3Credentials,
} from '../controllers/uploadController';
import { uploadFileToOSS } from '../controllers/uploadController';
import { protect } from '../middlewares/authMiddleware';
import { customerProtect } from '../middlewares/authMiddleware';
import { generateSignedUrl } from '../utils/generateSignedUrl';

const router = express.Router();

// 同步缓存的汇言图片/视频：tmp/{省份}/goods_{id}/，通过 /api/upload/{省份}/goods_{id}/... 访问
const goodsMediaStatic = express.static(path.join(process.cwd(), 'tmp'), {
  fallthrough: true,
  maxAge: '30d',
  immutable: true,
});
router.use((req, res, next) => {
  if (/^\/(?:[^/]+)\/goods_[A-Za-z0-9_-]+\//.test(req.path)) {
    goodsMediaStatic(req, res, next);
    return;
  }
  next();
});

if (process.env.FILE_STORAGE === 'aliyun') {
  router.post('/frontend', customerProtect, handleFileUpload, uploadFileToOSS);
  router.get('/get-credentials/frontend', customerProtect, getOssCredentials);
} else {
  router.post('/', protect, handleFileUpload, async (req, res) => {
    // 只返回文件名
    const fileName = req.file.filename;
    res.json({
      success: true,
      message: 'File uploaded successfully',
      data: {
        signedURL: await generateSignedUrl(fileName),
        file: fileName,
      },
    });
  });
  router.get('/get-credentials/frontend', customerProtect, getS3Credentials);
}

if (process.env.FILE_STORAGE === 'aliyun') {
  router.post('/', protect, handleFileUpload, uploadFileToOSS);
  router.get('/get-credentials', protect, getOssCredentials);
} else {
  router.post('/', protect, handleFileUpload, async (req, res) => {
    // 只返回文件名
    const fileName = req.file.filename;
    res.json({
      success: true,
      message: 'File uploaded successfully',
      data: {
        signedURL: await generateSignedUrl(fileName),
        file: fileName,
      },
    });
  });
  router.get('/get-credentials', protect, getS3Credentials);
}

export default router;
