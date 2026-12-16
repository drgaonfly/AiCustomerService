import { Request, Response, NextFunction } from 'express';
import { webhookCallback } from 'grammy';
import { default as BotManager } from '../models/bot';
import { setupBot } from '../bot/botSetup';
import { claimOnce } from '../utils/lock';
import { touchBot } from '../bot/services/onlineBotTracker';

// 按 botId 缓存 bot 实例，避免每次请求重新创建
const botCache = new Map<
  string,
  { bot: ReturnType<typeof setupBot>; token: string }
>();

export const clearBotCache = (botId: string) => {
  botCache.delete(botId);
};

// Telegram 投递失败后会退避重投同一条 update，nginx 超时重试也会复制 POST，
// 重复处理会重复建话题、重复转发。update_id 全局唯一，认领一次即可。
const UPDATE_DEDUP_TTL_MS = 6 * 60 * 60 * 1000;
const BOOT_AT_MS = Date.now();
// 启动前遗留的旧消息不再处理，避免重启后把历史消息重新回复一遍
const STALE_SKEW_MS = 10_000;
const MAX_UPDATE_AGE_MS = 10 * 60 * 1000;

function updateTimestampMs(body: any): number | null {
  const date =
    body?.message?.date ??
    body?.edited_message?.date ??
    body?.channel_post?.date ??
    body?.callback_query?.message?.date;
  return typeof date === 'number' ? date * 1000 : null;
}

export const handleBotWebhook = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const botId = req.params.id;

    let cached = botCache.get(botId);

    if (!cached) {
      const botManager = await BotManager.findOne({
        isOnline: true,
        _id: botId,
      });

      if (!botManager) {
        res.status(404).json({ error: 'bot not found' });
        return;
      }

      const instance = setupBot(botManager.token);
      cached = { bot: instance, token: botManager.token };
      botCache.set(botId, cached);
      console.log(`[webhook] bot ${botId} cached`);
    }

    const bot = cached.bot;
    touchBot(cached.token);

    const updateId = (req.body as { update_id?: number })?.update_id;
    const updateTs = updateTimestampMs(req.body);
    if (
      updateTs !== null &&
      (updateTs < BOOT_AT_MS - STALE_SKEW_MS ||
        Date.now() - updateTs > MAX_UPDATE_AGE_MS)
    ) {
      console.log(
        `[webhook] bot ${botId} 忽略启动前的旧消息 update ${updateId ?? '?'}`,
      );
      res.sendStatus(200);
      return;
    }
    if (typeof updateId === 'number') {
      const isFirstDelivery = await claimOnce(
        `webhook:update:${botId}:${updateId}`,
        UPDATE_DEDUP_TTL_MS,
      );
      if (!isFirstDelivery) {
        console.warn(
          `[webhook] bot ${botId} update ${updateId} 重复投递，已忽略`,
        );
        res.sendStatus(200);
        return;
      }
    }

    // 处理超时或失败也照常应答 200：Telegram 收不到 2xx 会反复重投同一条
    // update，并阻塞该 bot 的后续消息。
    const callback = webhookCallback(bot!, 'express', (err) => {
      console.error(`[webhook] bot ${botId} 处理超时:`, err?.error ?? err);
    });
    try {
      await callback(req, res);
    } catch (err: any) {
      console.error(
        `[webhook] bot ${botId} update ${req.body?.update_id} 处理失败，已应答:`,
        err?.error ?? err,
      );
      if (!res.headersSent) res.sendStatus(200);
    }
  } catch (err) {
    next(err);
  }
};
