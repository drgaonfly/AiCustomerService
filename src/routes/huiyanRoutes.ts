import express, { NextFunction, Request, Response } from 'express';
import { albums } from '../controllers/huiyanController';
import { HuiyanHttpError } from '../services/huiyanApiService';

const router = express.Router();

const wrap =
  (fn: (req: Request, res: Response) => Promise<any>) =>
  (req: Request, res: Response, _next: NextFunction): void => {
    fn(req, res).catch((err: any) => {
      const status =
        err instanceof HuiyanHttpError
          ? Math.min(Math.max(err.status, 400), 599)
          : 502;
      res.status(status).json({
        success: false,
        message: err?.message || '汇言接口调用失败',
      });
    });
  };

router.post('/albums', wrap(albums));

export default router;
