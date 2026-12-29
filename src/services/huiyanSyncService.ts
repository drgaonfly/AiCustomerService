import createDebug from 'debug';
import HuiyanAlbum from '../models/huiyanAlbum';
import HuiyanSyncSetting, {
  HUIYAN_ALLOWED_PRICE_TAGS,
  normalizePriceTags,
} from '../models/huiyanSyncSetting';
import HuiyanSyncRun, {
  HuiyanSyncStatus,
  HuiyanSyncTrigger,
} from '../models/huiyanSyncRun';
import {
  huiyanAlbumsWithServerToken,
  normalizeAlbumQuery,
  resetServerTokenCache,
} from './huiyanApiService';
import { buildHuiyanAlbumDoc, matchesPriceTag } from './huiyanAlbumService';
import {
  cacheHuiyanAlbumMedia,
  removeHuiyanAlbumMediaDirs,
} from './huiyanMediaService';
import { triggerMediaCompressAfterIngest } from './huiyanMediaCompressService';

const debug = createDebug('service:huiyan-sync');

const MAX_SYNC_PAGES = 500;
const MIN_SYNC_INTERVAL_MS = 3000;
const MAX_SYNC_INTERVAL_MS = 60_000;
const SYNC_LEASE_MS = 5 * 60 * 1000;
const LEASE_RENEW_INTERVAL_MS = 15_000;

export interface SyncConfig {
  enabled: boolean;
  dailyTime: string;
  batchSize: number;
  intervalMs: number;
  priceTags: number[];
  updatedAt?: Date | null;
}

const DEFAULT_SYNC_CONFIG: SyncConfig = {
  enabled: true,
  dailyTime: '03:00',
  batchSize: 20,
  intervalMs: MIN_SYNC_INTERVAL_MS,
  priceTags: [2],
};

function clampInt(value: any, min: number, max: number, fallback: number) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function getSyncSetting(): Promise<SyncConfig> {
  const doc: any = await HuiyanSyncSetting.findOne({ key: 'default' }).lean();
  if (!doc) return { ...DEFAULT_SYNC_CONFIG, updatedAt: null };
  return {
    enabled: doc.enabled !== false,
    dailyTime: doc.dailyTime || DEFAULT_SYNC_CONFIG.dailyTime,
    batchSize: clampInt(doc.batchSize, 1, 50, DEFAULT_SYNC_CONFIG.batchSize),
    intervalMs: clampInt(
      doc.intervalMs,
      MIN_SYNC_INTERVAL_MS,
      MAX_SYNC_INTERVAL_MS,
      MIN_SYNC_INTERVAL_MS,
    ),
    priceTags: normalizePriceTags(doc.priceTags),
    updatedAt: doc.updatedAt || null,
  };
}

export async function saveSyncSetting(input: {
  enabled: boolean;
  dailyTime: string;
  batchSize: number;
  intervalMs: number;
  priceTags: number[];
}): Promise<SyncConfig> {
  const priceTags = normalizePriceTags(input.priceTags);
  const intervalMs = clampInt(
    input.intervalMs,
    MIN_SYNC_INTERVAL_MS,
    MAX_SYNC_INTERVAL_MS,
    MIN_SYNC_INTERVAL_MS,
  );
  const doc = await HuiyanSyncSetting.findOneAndUpdate(
    { key: 'default' },
    {
      $set: {
        enabled: input.enabled,
        dailyTime: input.dailyTime,
        batchSize: input.batchSize,
        intervalMs,
        priceTags,
      },
      $setOnInsert: { key: 'default' },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();
  const saved: any = doc;
  return {
    enabled: saved.enabled !== false,
    dailyTime: saved.dailyTime || DEFAULT_SYNC_CONFIG.dailyTime,
    batchSize: clampInt(saved.batchSize, 1, 50, DEFAULT_SYNC_CONFIG.batchSize),
    intervalMs: clampInt(
      saved.intervalMs,
      MIN_SYNC_INTERVAL_MS,
      MAX_SYNC_INTERVAL_MS,
      MIN_SYNC_INTERVAL_MS,
    ),
    priceTags: normalizePriceTags(saved.priceTags),
    updatedAt: saved.updatedAt || null,
  };
}

export interface HuiyanAccountView {
  username: string;
  hasDbPassword: boolean;
  source: 'db' | 'env' | 'none';
}

export async function getHuiyanAccount(): Promise<HuiyanAccountView> {
  const doc: any = await HuiyanSyncSetting.findOne({ key: 'default' }).lean();
  const dbUser = String(doc?.huiyanUsername || '').trim();
  const dbPass = String(doc?.huiyanPassword || '').trim();
  const envUser = String(process.env.HUIYAN_USERNAME || '').trim();
  const envPass = String(process.env.HUIYAN_PASSWORD || '').trim();
  if (dbUser && dbPass) {
    return { username: dbUser, hasDbPassword: true, source: 'db' };
  }
  if (envUser && envPass) {
    return { username: envUser, hasDbPassword: Boolean(dbPass), source: 'env' };
  }
  return {
    username: dbUser || envUser,
    hasDbPassword: Boolean(dbPass),
    source: 'none',
  };
}

export async function saveHuiyanAccount(input: {
  username: string;
  password?: string;
}): Promise<HuiyanAccountView> {
  const username = String(input.username ?? '').trim();
  const password = String(input.password ?? '').trim();
  if (!username) throw new Error('请输入汇言账号');
  const existing: any = await HuiyanSyncSetting.findOne({
    key: 'default',
  }).lean();
  if (!password && !String(existing?.huiyanPassword || '').trim()) {
    throw new Error('请输入汇言密码');
  }
  const patch: any = { huiyanUsername: username };
  if (password) patch.huiyanPassword = password;
  await HuiyanSyncSetting.findOneAndUpdate(
    { key: 'default' },
    { $set: patch, $setOnInsert: { key: 'default' } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();
  resetServerTokenCache();
  return getHuiyanAccount();
}

export class SyncBusyError extends Error {
  constructor(message = '已有同步任务正在运行') {
    super(message);
    this.name = 'SyncBusyError';
  }
}

let busy = false;

export function isSyncBusy(): boolean {
  return busy;
}

export async function requestStopSync(): Promise<boolean> {
  const running: any = await HuiyanSyncRun.findOne({ status: 'running' })
    .select('_id')
    .lean();
  if (!running) return false;
  const res = await HuiyanSyncRun.updateOne(
    { _id: running._id, status: 'running' },
    { $set: { stopRequested: true } },
  );
  return (res.matchedCount ?? res.modifiedCount ?? 0) > 0;
}

async function updateRunSafe(runId: string, patch: any) {
  try {
    await HuiyanSyncRun.findByIdAndUpdate(runId, { $set: patch });
  } catch (err: any) {
    debug('更新同步任务进度失败: %s', err?.message || err);
  }
}

function leasePatch(now = new Date()) {
  return {
    lastBatchAt: now,
    leaseExpiresAt: new Date(now.getTime() + SYNC_LEASE_MS),
  };
}

function createLeaseRenewer(runId: string) {
  let lastRenewAt = 0;
  let inFlight = false;
  return () => {
    const now = Date.now();
    if (inFlight || now - lastRenewAt < LEASE_RENEW_INTERVAL_MS) return;
    lastRenewAt = now;
    inFlight = true;
    updateRunSafe(runId, leasePatch()).finally(() => {
      inFlight = false;
    });
  };
}

export async function cleanupStaleSyncRuns() {
  const now = new Date();
  await HuiyanSyncRun.updateMany(
    {
      status: 'running',
      leaseExpiresAt: { $lt: now },
    },
    {
      $set: {
        status: 'failed',
        error: '任务超时中断',
        finishedAt: now,
        stopRequested: false,
      },
    },
  );
}

function estimateEndAt(
  startedMs: number,
  current: number,
  total: number,
): Date | undefined {
  if (total <= 0 || current <= 0) return undefined;
  const elapsed = Date.now() - startedMs;
  if (elapsed <= 0) return undefined;
  const remaining = Math.max(0, total - current);
  return new Date(Date.now() + (elapsed / current) * remaining);
}

async function isStopRequested(runId: string): Promise<boolean> {
  try {
    const doc: any = await HuiyanSyncRun.findById(runId)
      .select('status stopRequested')
      .lean();
    if (!doc) return true;
    return doc.stopRequested === true || doc.status !== 'running';
  } catch (err: any) {
    debug('检查停止标记失败: %s', err?.message || err);
    return false;
  }
}

async function waitWithStop(runId: string, ms: number): Promise<boolean> {
  let left = Math.max(0, ms);
  while (left > 0) {
    if (await isStopRequested(runId)) return false;
    const step = Math.min(left, 1000);
    await sleep(step);
    left -= step;
  }
  return !(await isStopRequested(runId));
}

interface RunStats {
  current: number;
  total: number;
  page: number;
  totalPages: number;
  saved: number;
  created: number;
  updated: number;
  removed: number;
  skipped: number;
  batches: number;
}

async function finishStopped(
  runId: string,
  startedMs: number,
  stats: RunStats,
) {
  const finishedAt = new Date();
  await updateRunSafe(runId, {
    status: 'stopped' as HuiyanSyncStatus,
    ...stats,
    finishedAt,
    durationMs: finishedAt.getTime() - startedMs,
    stopRequested: false,
  });
  console.log(
    `[huiyan-sync] run=${runId} 已停止，进度 ${stats.current}/${
      stats.total || stats.current
    }`,
  );
}

function priceTagLabel(tag: number | null) {
  if (tag === null) return '全部';
  return tag === 1 ? '中圈' : '大圈';
}

function itemPriceTag(it: any): number | null {
  const raw = it?.priceTag;
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return 2;
  }
  const tag = Number(raw);
  return tag === 1 || tag === 2 ? tag : null;
}

async function executeSync(runId: string, cfg: SyncConfig) {
  const startedMs = Date.now();
  const renewLease = createLeaseRenewer(runId);
  const existing: any = await HuiyanSyncRun.findById(runId).lean();
  const selectedTags =
    Array.isArray(existing?.selectedTags) && existing.selectedTags.length
      ? existing.selectedTags.map(Number)
      : cfg.priceTags?.length
        ? cfg.priceTags
        : [2];
  const allSelected = HUIYAN_ALLOWED_PRICE_TAGS.every((tag) =>
    selectedTags.includes(tag),
  );
  const targetTags: (number | null)[] = allSelected ? [null] : selectedTags;
  const startTagIndex = Math.min(
    Math.max(0, Number(existing?.cursorTagIndex) || 0),
    targetTags.length,
  );
  const startPage = Math.max(1, Number(existing?.cursorPage) || 1);
  const intervalMs = Math.max(
    MIN_SYNC_INTERVAL_MS,
    Number(cfg.intervalMs) || MIN_SYNC_INTERVAL_MS,
  );
  let current = Number(existing?.current) || 0;
  let total = Number(existing?.total) || 0;
  let page = Number(existing?.page) || 0;
  let totalPages = Number(existing?.totalPages) || 0;
  let saved = Number(existing?.saved) || 0;
  let created = Number(existing?.created) || 0;
  let updated = Number(existing?.updated) || 0;
  let removed = Number(existing?.removed) || 0;
  let skipped = Number(existing?.skipped) || 0;
  let batches = Number(existing?.batches) || 0;
  const mediaFiles = new Set<string>();

  const stats = (): RunStats => ({
    current,
    total,
    page,
    totalPages,
    saved,
    created,
    updated,
    removed,
    skipped,
    batches,
  });

  try {
    for (
      let tagIndex = startTagIndex;
      tagIndex < targetTags.length;
      tagIndex += 1
    ) {
      const tag = targetTags[tagIndex];
      let tagPage = tagIndex === startTagIndex ? startPage : 1;
      let tagTotalPages = 0;

      while (tagPage <= MAX_SYNC_PAGES) {
        if (await isStopRequested(runId)) {
          await finishStopped(runId, startedMs, stats());
          return;
        }

        const query = normalizeAlbumQuery({
          creatorId: null,
          province: '',
          city: '',
          area: '',
          keyword: '',
          priceTag: tag,
          workStatus: 1,
          page: { size: cfg.batchSize, current: tagPage },
        });
        const data = await huiyanAlbumsWithServerToken(query, {
          filterDaQuan: false,
        });
        if (String(data?.code) !== '200' && !data?.result) {
          throw new Error(data?.msg || data?.message || '汇言接口返回异常');
        }

        const rawItems: any[] = Array.isArray(data?.result?.items)
          ? data.result.items
          : [];
        const apiTotal = Number(data?.result?.total);
        if (Number.isFinite(apiTotal) && apiTotal > 0) {
          tagTotalPages = Math.ceil(apiTotal / cfg.batchSize);
          if (tagPage === 1) {
            total += apiTotal;
            totalPages += tagTotalPages;
            await updateRunSafe(runId, { total, totalPages });
          }
        }

        const matched = rawItems
          .map((it) => ({ it, itemTag: tag ?? itemPriceTag(it) }))
          .filter(
            (x): x is { it: any; itemTag: number } =>
              x.itemTag !== null && matchesPriceTag(x.it, x.itemTag),
          );
        skipped += rawItems.length - matched.length;
        const now = new Date();
        const docs = matched
          .map(({ it, itemTag }) =>
            buildHuiyanAlbumDoc(it, runId, now, itemTag),
          )
          .filter(Boolean) as any[];
        if (docs.length) {
          await updateRunSafe(runId, leasePatch());
          await Promise.all(
            docs.map(async (doc) => {
              doc.localMedia = await cacheHuiyanAlbumMedia(
                doc.raw,
                doc.albumId,
                doc.province,
                renewLease,
                (filePath) => mediaFiles.add(filePath),
              );
            }),
          );
          const bulkResult: any = await HuiyanAlbum.bulkWrite(
            docs.map((doc) => ({
              updateOne: {
                filter: { albumId: doc.albumId, isLocal: { $ne: true } },
                update: {
                  $set: doc,
                  $setOnInsert: { firstSeenAt: now },
                },
                upsert: true,
              },
            })),
            { ordered: false },
          );
          const batchCreated = Number(bulkResult?.upsertedCount) || 0;
          const matchedCount = Number(bulkResult?.matchedCount);
          const batchUpdated = Number.isFinite(matchedCount)
            ? matchedCount
            : Math.max(0, docs.length - batchCreated);
          created += batchCreated;
          updated += batchUpdated;
          saved += docs.length;
        }

        current += rawItems.length;
        page += 1;
        if (rawItems.length) batches += 1;
        const reachedReportedEnd =
          tagTotalPages > 0
            ? tagPage >= tagTotalPages
            : rawItems.length < cfg.batchSize;
        const nextCursor = reachedReportedEnd
          ? { cursorTagIndex: tagIndex + 1, cursorPage: 1 }
          : { cursorTagIndex: tagIndex, cursorPage: tagPage + 1 };
        const estimatedEndAt = estimateEndAt(startedMs, current, total);
        await updateRunSafe(runId, {
          current,
          total,
          page,
          totalPages,
          saved,
          created,
          updated,
          skipped,
          batches,
          ...nextCursor,
          ...leasePatch(),
          ...(estimatedEndAt ? { estimatedEndAt } : {}),
        });
        console.log(
          `[huiyan-sync] run=${runId} ${priceTagLabel(
            tag,
          )}第 ${tagPage} 页完成，进度 ${current}/${
            total || current
          }，本批保存 ${docs.length} 条`,
        );

        if (reachedReportedEnd) break;

        tagPage += 1;
        if (tagPage > MAX_SYNC_PAGES) {
          throw new Error(`超过最大页数限制（${MAX_SYNC_PAGES}）`);
        }
        const shouldContinue = await waitWithStop(runId, intervalMs);
        if (!shouldContinue) {
          await finishStopped(runId, startedMs, stats());
          return;
        }
      }

      if (tagIndex < targetTags.length - 1) {
        const shouldContinue = await waitWithStop(runId, intervalMs);
        if (!shouldContinue) {
          await finishStopped(runId, startedMs, stats());
          return;
        }
      }
    }

    if (await isStopRequested(runId)) {
      await finishStopped(runId, startedMs, stats());
      return;
    }

    if (saved > 0) {
      const stale = await HuiyanAlbum.find({
        lastSyncRunId: { $ne: runId },
        isLocal: { $ne: true },
      })
        .select('albumId province')
        .lean();
      const staleIds = stale
        .map((d: any) => String(d.albumId || ''))
        .filter(Boolean);
      if (staleIds.length) {
        const del = await HuiyanAlbum.deleteMany({
          albumId: { $in: staleIds },
        });
        removed = del.deletedCount || 0;
        await removeHuiyanAlbumMediaDirs(
          stale.map((d: any) => ({
            albumId: String(d.albumId || ''),
            province: d.province,
          })),
        );
      }
    }

    const finishedAt = new Date();
    const finalTotal = current;
    await updateRunSafe(runId, {
      status: 'success' as HuiyanSyncStatus,
      current,
      total: finalTotal,
      page,
      totalPages: page,
      saved,
      created,
      updated,
      removed,
      skipped,
      batches,
      finishedAt,
      durationMs: finishedAt.getTime() - startedMs,
      estimatedEndAt: finishedAt,
      stopRequested: false,
    });
    console.log(
      `[huiyan-sync] run=${runId} 同步完成，共 ${current} 条，保存 ${saved} 条（新增 ${created}，更新 ${updated}），清理 ${removed} 条`,
    );
    if (mediaFiles.size) {
      triggerMediaCompressAfterIngest('同步完成', Array.from(mediaFiles));
    }
  } catch (err: any) {
    const finishedAt = new Date();
    const message = String(err?.message || err);
    await updateRunSafe(runId, {
      status: 'failed' as HuiyanSyncStatus,
      current,
      total: total || current,
      page,
      totalPages,
      saved,
      created,
      updated,
      removed,
      skipped,
      batches,
      finishedAt,
      durationMs: finishedAt.getTime() - startedMs,
      error: message,
      stopRequested: false,
    });
    console.error(`[huiyan-sync] run=${runId} 同步失败: ${message}`);
  }
}

export async function startSyncRun(
  trigger: HuiyanSyncTrigger,
  scheduleDate?: string,
) {
  if (busy) throw new SyncBusyError();
  busy = true;

  try {
    await cleanupStaleSyncRuns();
    if (await HuiyanSyncRun.exists({ status: 'running' })) {
      throw new SyncBusyError();
    }

    const cfg = await getSyncSetting();
    const now = new Date();
    let run: any;
    try {
      run = await HuiyanSyncRun.create({
        trigger,
        status: 'running',
        selectedTags: cfg.priceTags?.length ? cfg.priceTags : [2],
        cursorTagIndex: 0,
        cursorPage: 1,
        current: 0,
        total: 0,
        page: 0,
        totalPages: 0,
        saved: 0,
        created: 0,
        updated: 0,
        removed: 0,
        skipped: 0,
        batches: 0,
        startedAt: now,
        ...leasePatch(now),
        stopRequested: false,
        ...(scheduleDate ? { scheduleDate } : {}),
      });
    } catch (err: any) {
      if (err?.code === 11000) throw new SyncBusyError();
      throw err;
    }

    const runId = String(run._id);
    executeSync(runId, cfg)
      .catch((err: any) => {
        console.error(
          `[huiyan-sync] run=${runId} 执行异常:`,
          err?.message || err,
        );
      })
      .finally(() => {
        busy = false;
      });
    return run.toObject ? run.toObject() : run;
  } catch (err) {
    busy = false;
    throw err;
  }
}

export async function retrySyncRun(id: string) {
  if (busy) throw new SyncBusyError();
  busy = true;

  try {
    await cleanupStaleSyncRuns();
    if (await HuiyanSyncRun.exists({ status: 'running' })) {
      throw new SyncBusyError();
    }

    const run: any = await HuiyanSyncRun.findById(id).lean();
    if (!run) throw new Error('任务记录不存在');
    if (run.status !== 'failed') throw new Error('只有失败的任务可以重试');

    const cfg = await getSyncSetting();
    const selectedTags =
      Array.isArray(run.selectedTags) && run.selectedTags.length
        ? run.selectedTags.map(Number)
        : cfg.priceTags?.length
          ? cfg.priceTags
          : [2];
    let cursorTagIndex = Number.isInteger(run.cursorTagIndex)
      ? run.cursorTagIndex
      : 0;
    let cursorPage =
      Number.isInteger(run.cursorPage) && run.cursorPage > 0
        ? run.cursorPage
        : null;
    if (cursorPage === null) {
      const allSelected = HUIYAN_ALLOWED_PRICE_TAGS.every((tag) =>
        selectedTags.includes(tag),
      );
      const tagCount = allSelected ? 1 : selectedTags.length;
      cursorTagIndex = 0;
      cursorPage = tagCount === 1 ? (Number(run.page) || 0) + 1 : 1;
    }

    const now = new Date();
    let updated: any;
    try {
      updated = await HuiyanSyncRun.findOneAndUpdate(
        { _id: id, status: 'failed' },
        {
          $set: {
            status: 'running' as HuiyanSyncStatus,
            error: '',
            selectedTags,
            cursorTagIndex,
            cursorPage,
            startedAt: now,
            ...leasePatch(now),
            stopRequested: false,
          },
          $unset: { finishedAt: 1, durationMs: 1, estimatedEndAt: 1 },
        },
        { new: true },
      ).lean();
    } catch (err: any) {
      if (err?.code === 11000) throw new SyncBusyError();
      throw err;
    }
    if (!updated) throw new Error('只有失败的任务可以重试');

    const runId = String(updated._id);
    executeSync(runId, cfg)
      .catch((err: any) => {
        console.error(
          `[huiyan-sync] run=${runId} 重试执行异常:`,
          err?.message || err,
        );
      })
      .finally(() => {
        busy = false;
      });
    return updated;
  } catch (err) {
    busy = false;
    throw err;
  }
}

export function runView(run: any) {
  const startedMs = run?.startedAt
    ? new Date(run.startedAt).getTime()
    : Date.now();
  const finishedMs = run?.finishedAt
    ? new Date(run.finishedAt).getTime()
    : Date.now();
  const elapsedMs = Math.max(0, finishedMs - startedMs);
  const total = Number(run?.total) || 0;
  const current = Number(run?.current) || 0;
  const status = (run?.status || 'running') as HuiyanSyncStatus;
  const saved = Number(run?.saved) || 0;
  const created =
    run?.created !== undefined && run?.created !== null
      ? Number(run.created) || 0
      : 0;
  const updated =
    run?.updated !== undefined && run?.updated !== null
      ? Number(run.updated) || 0
      : Math.max(0, saved - created);

  let percent = 0;
  if (status === 'success') percent = 100;
  else if (total > 0)
    percent = Math.min(100, Math.round((current / total) * 100));

  let estimatedEndAt: string | null = run?.estimatedEndAt
    ? new Date(run.estimatedEndAt).toISOString()
    : null;
  let remainingMs: number | null = null;
  if (status === 'running') {
    if (estimatedEndAt) {
      remainingMs = Math.max(
        0,
        new Date(estimatedEndAt).getTime() - Date.now(),
      );
    } else if (total > 0 && current > 0 && elapsedMs > 0) {
      remainingMs = Math.round(
        (elapsedMs / current) * Math.max(0, total - current),
      );
      estimatedEndAt = new Date(Date.now() + remainingMs).toISOString();
    }
  }

  return {
    id: String(run?._id || ''),
    trigger: run?.trigger || 'manual',
    status,
    current,
    total,
    page: Number(run?.page) || 0,
    totalPages: Number(run?.totalPages) || 0,
    saved,
    created,
    updated,
    removed: Number(run?.removed) || 0,
    skipped: Number(run?.skipped) || 0,
    batches: Number(run?.batches) || 0,
    percent,
    elapsedMs,
    remainingMs,
    estimatedEndAt,
    startedAt: run?.startedAt || null,
    finishedAt: run?.finishedAt || null,
    lastBatchAt: run?.lastBatchAt || null,
    durationMs: run?.durationMs ?? null,
    error: run?.error || null,
    scheduleDate: run?.scheduleDate || null,
  };
}
