import { Request, Response } from 'express';
import { getHuiyanAnalytics } from '../services/huiyanAnalyticsService';

export async function getAnalytics(_req: Request, res: Response) {
  try {
    const data = await getHuiyanAnalytics();
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `加载数据分析失败：${err?.message || err}`,
    });
  }
}
