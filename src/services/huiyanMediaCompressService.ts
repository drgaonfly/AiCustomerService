import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import createDebug from 'debug';
import { execFile, spawnSync } from 'child_process';
import { promisify } from 'util';
import sharp from 'sharp';
import HuiyanMediaCompress from '../models/huiyanMediaCompress';
import HuiyanMediaCompressRun, {
  MediaCompressRunStatus,
  MediaCompressRunTrigger,
} from '../models/huiyanMediaCompressRun';
import { HUIYAN_MEDIA_TMP_ROOT } from './huiyanMediaService';

const debug = createDebug('service:media-compress');
const execFileAsync = promisify(execFile);

const IMAGE_MAX_DIM = 1080;
const IMAGE_TARGET = 450 * 1024;
const IMAGE_SKIP_MAX_BYTES = 500 * 1024;
const VIDEO_MAX_DIM = 1280;
const VIDEO_SKIP_MAX_BYTES = 20 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;
const PROGRESS_FLUSH_MS = 800;
const HEARTBEAT_MS = 30_000;
const STALE_RUN_MS = 15 * 60 * 1000;

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv']);

interface CompressResult {
  savedBytes: number;
  finalSize: number;
  finalMtimeMs: number;
  width?: number;
  height?: number;
}

function hasFfmpeg(): boolean {
  const res = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  return !res.error && res.status === 0;
}

async function walkFiles(dir: string, out: string[]): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
}

function tmpPathFor(file: string, salt: string): string {
  const dir = path.dirname(file);
  const ext = path.extname(file);
  return path.join(dir, `.compress-${process.pid}-${salt}${ext}`);
}

async function renderImage(
  file: string,
  ext: string,
  maxDim: number,
  quality: number,
): Promise<Buffer> {
  let pipeline = sharp(file, { failOn: 'none' }).rotate().resize({
    width: maxDim,
    height: maxDim,
    fit: 'inside',
    withoutEnlargement: true,
  });
  if (ext === '.png') {
    pipeline = pipeline.png({ compressionLevel: 9, palette: true });
  } else if (ext === '.webp') {
    pipeline = pipeline.webp({ quality });
  } else {
    pipeline = pipeline.jpeg({ quality, mozjpeg: true });
  }
  return pipeline.toBuffer();
}

async function compressImage(
  file: string,
  size: number,
  meta: sharp.Metadata,
): Promise<CompressResult> {
  const ext = path.extname(file).toLowerCase();
  const attempts = [
    { maxDim: 1080, quality: 80 },
    { maxDim: 960, quality: 72 },
    { maxDim: 800, quality: 64 },
  ];
  let best: Buffer | null = null;
  for (const attempt of attempts) {
    const buf = await renderImage(file, ext, attempt.maxDim, attempt.quality);
    if (!best || buf.length < best.length) best = buf;
    if (buf.length <= IMAGE_TARGET) break;
  }
  if (!best || best.length >= size) {
    const stat = await fsp.stat(file);
    return {
      savedBytes: 0,
      finalSize: stat.size,
      finalMtimeMs: stat.mtimeMs,
      width: meta.width,
      height: meta.height,
    };
  }
  const tmpFile = tmpPathFor(file, crypto.randomBytes(4).toString('hex'));
  try {
    await fsp.writeFile(tmpFile, best);
    await fsp.rename(tmpFile, file);
  } catch (err) {
    await fsp.rm(tmpFile, { force: true }).catch(() => {});
    throw err;
  }
  const stat = await fsp.stat(file);
  const metaAfter = await sharp(file, { failOn: 'none' })
    .metadata()
    .catch(() => meta);
  console.log(
    `[media-compress] 图片 ${path.relative(HUIYAN_MEDIA_TMP_ROOT, file)} ${(
      size /
      1024 /
      1024
    ).toFixed(2)}MB -> ${(best.length / 1024 / 1024).toFixed(2)}MB` +
      (meta.width && meta.height ? ` (${meta.width}x${meta.height})` : ''),
  );
  return {
    savedBytes: size - best.length,
    finalSize: stat.size,
    finalMtimeMs: stat.mtimeMs,
    width: metaAfter.width,
    height: metaAfter.height,
  };
}

function videoDims(file: string): { width: number; height: number } | null {
  const res = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0',
      file,
    ],
    { encoding: 'utf8' },
  );
  if (res.error || res.status !== 0) return null;
  const m = /^(\d+),(\d+)/m.exec(String(res.stdout || ''));
  if (!m) return null;
  return { width: Number(m[1]), height: Number(m[2]) };
}

async function compressVideo(
  file: string,
  size: number,
): Promise<CompressResult> {
  const ext = path.extname(file).toLowerCase();
  const tmpFile = tmpPathFor(file, crypto.randomBytes(4).toString('hex'));
  const ffArgs = [
    '-y',
    '-i',
    file,
    '-vf',
    "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
    '-c:v',
    'libx264',
    '-crf',
    '28',
    '-preset',
    'veryfast',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    ...(ext === '.mp4' || ext === '.mov' ? ['-movflags', '+faststart'] : []),
    tmpFile,
  ];
  try {
    await execFileAsync('ffmpeg', ffArgs, { maxBuffer: 16 * 1024 * 1024 });
    const stat = await fsp.stat(tmpFile);
    if (stat.size >= size || stat.size > VIDEO_LIMIT) {
      await fsp.rm(tmpFile, { force: true }).catch(() => {});
      const orig = await fsp.stat(file);
      return {
        savedBytes: 0,
        finalSize: orig.size,
        finalMtimeMs: orig.mtimeMs,
      };
    }
    await fsp.rename(tmpFile, file);
    const finalStat = await fsp.stat(file);
    const dims = videoDims(file);
    console.log(
      `[media-compress] 视频 ${path.relative(HUIYAN_MEDIA_TMP_ROOT, file)} ${(
        size /
        1024 /
        1024
      ).toFixed(2)}MB -> ${(stat.size / 1024 / 1024).toFixed(2)}MB`,
    );
    return {
      savedBytes: size - stat.size,
      finalSize: finalStat.size,
      finalMtimeMs: finalStat.mtimeMs,
      width: dims?.width,
      height: dims?.height,
    };
  } catch (err) {
    await fsp.rm(tmpFile, { force: true }).catch(() => {});
    throw err;
  }
}

async function updateRunSafe(runId: string, patch: any) {
  try {
    await HuiyanMediaCompressRun.findByIdAndUpdate(runId, { $set: patch });
  } catch (err: any) {
    debug('更新压缩任务进度失败: %s', err?.message || err);
  }
}

async function executeCompress(
  runId: string,
  targetFiles?: string[],
  resume = false,
) {
  const existing: any = resume
    ? await HuiyanMediaCompressRun.findById(runId).lean()
    : null;
  if (resume && !existing) return;
  const startedMs = existing?.startedAt
    ? new Date(existing.startedAt).getTime()
    : Date.now();
  const rootDir = HUIYAN_MEDIA_TMP_ROOT;
  let total = Number(existing?.total) || 0;
  let current = Number(existing?.current) || 0;
  let compressed = Number(existing?.compressed) || 0;
  let skipped = 0;
  let failed = 0;
  let savedBytes = Number(existing?.savedBytes) || 0;
  let lastFlushAt = 0;

  const flush = async (force = false) => {
    const now = Date.now();
    if (!force && now - lastFlushAt < PROGRESS_FLUSH_MS) return;
    lastFlushAt = now;
    await updateRunSafe(runId, {
      total,
      current: Math.min(total || current, current),
      compressed,
      skipped,
      failed,
      savedBytes,
    });
  };

  const heartbeat = setInterval(() => {
    void updateRunSafe(runId, { updatedAt: new Date() });
  }, HEARTBEAT_MS);

  try {
    if (!fs.existsSync(rootDir)) {
      console.log(`[media-compress] 目录不存在，跳过: ${rootDir}`);
      const finishedAt = new Date();
      await updateRunSafe(runId, {
        status: 'success' as MediaCompressRunStatus,
        total: 0,
        current: 0,
        compressed: 0,
        skipped: 0,
        failed: 0,
        savedBytes: 0,
        finishedAt,
        durationMs: finishedAt.getTime() - startedMs,
      });
      return;
    }

    const ffmpegOk = hasFfmpeg();
    if (!ffmpegOk) {
      console.log('[media-compress] 未检测到 ffmpeg，本次只压缩图片');
    }

    const records = await HuiyanMediaCompress.find().lean();
    const recordMap = new Map<string, any>();
    for (const rec of records) recordMap.set(String(rec.path), rec);

    const rootResolved = path.resolve(rootDir);
    const isMediaFile = (file: string) => {
      const ext = path.extname(file).toLowerCase();
      return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext);
    };
    let mediaFiles: string[];
    if (resume) {
      const files: string[] = [];
      await walkFiles(rootDir, files);
      const needWork: string[] = [];
      for (const file of files) {
        if (!isMediaFile(file)) continue;
        const relPath = path.relative(rootDir, file).split(path.sep).join('/');
        const prev = recordMap.get(relPath);
        let stat: fs.Stats;
        try {
          stat = await fsp.stat(file);
        } catch {
          continue;
        }
        if (
          prev &&
          Number(prev.size) === stat.size &&
          Number(prev.mtimeMs) === stat.mtimeMs
        ) {
          continue;
        }
        const ext = path.extname(file).toLowerCase();
        if (IMAGE_EXTS.has(ext)) {
          let meta: sharp.Metadata = {};
          try {
            meta = await sharp(file, { failOn: 'none' }).metadata();
          } catch {
            // 元数据读取失败时继续尝试压缩
          }
          const maxEdge = Math.max(meta.width || 0, meta.height || 0);
          if (maxEdge <= IMAGE_MAX_DIM && stat.size <= IMAGE_SKIP_MAX_BYTES) {
            continue;
          }
        } else {
          const dims = videoDims(file);
          const maxEdge = dims ? Math.max(dims.width, dims.height) : 0;
          if (
            dims &&
            maxEdge <= VIDEO_MAX_DIM &&
            stat.size <= VIDEO_SKIP_MAX_BYTES
          ) {
            continue;
          }
        }
        needWork.push(file);
      }
      mediaFiles = needWork;
    } else if (targetFiles?.length) {
      mediaFiles = Array.from(new Set(targetFiles))
        .map((file) => path.resolve(file))
        .filter(
          (file) =>
            file.startsWith(rootResolved + path.sep) && isMediaFile(file),
        );
      total = mediaFiles.length;
    } else {
      const files: string[] = [];
      await walkFiles(rootDir, files);
      mediaFiles = files.filter(isMediaFile);
      total = mediaFiles.length;
    }
    await flush(true);

    const ops: any[] = [];
    const recordOp = (
      relPath: string,
      kind: 'image' | 'video',
      size: number,
      mtimeMs: number,
      status: 'compressed' | 'skipped' | 'failed',
      result?: CompressResult,
      error = '',
    ) => {
      const finalSize = result ? result.finalSize : size;
      const finalMtime = result ? result.finalMtimeMs : mtimeMs;
      ops.push({
        updateOne: {
          filter: { path: relPath },
          update: {
            $set: {
              kind,
              size: finalSize,
              mtimeMs: finalMtime,
              status,
              savedBytes: result?.savedBytes || 0,
              ...(result?.width !== undefined ? { width: result.width } : {}),
              ...(result?.height !== undefined
                ? { height: result.height }
                : {}),
              error,
              checkedAt: new Date(),
            },
          },
          upsert: true,
        },
      });
    };

    for (const file of mediaFiles) {
      const ext = path.extname(file).toLowerCase();
      const isImage = IMAGE_EXTS.has(ext);
      const kind: 'image' | 'video' = isImage ? 'image' : 'video';
      const relPath = path.relative(rootDir, file).split(path.sep).join('/');
      current += 1;
      let stat: fs.Stats;
      try {
        stat = await fsp.stat(file);
      } catch {
        skipped += 1;
        await flush();
        continue;
      }
      const prev = recordMap.get(relPath);
      if (
        prev &&
        Number(prev.size) === stat.size &&
        Number(prev.mtimeMs) === stat.mtimeMs
      ) {
        skipped += 1;
        await flush();
        continue;
      }

      if (!isImage && !ffmpegOk) {
        skipped += 1;
        await flush();
        continue;
      }

      try {
        if (isImage) {
          let meta: sharp.Metadata = {};
          try {
            meta = await sharp(file, { failOn: 'none' }).metadata();
          } catch {
            // 无法读取元数据时按未知尺寸处理，后续压缩会捕获具体错误
          }
          const maxEdge = Math.max(meta.width || 0, meta.height || 0);
          if (maxEdge <= IMAGE_MAX_DIM && stat.size <= IMAGE_SKIP_MAX_BYTES) {
            recordOp(relPath, kind, stat.size, stat.mtimeMs, 'skipped', {
              savedBytes: 0,
              finalSize: stat.size,
              finalMtimeMs: stat.mtimeMs,
              width: meta.width,
              height: meta.height,
            });
            skipped += 1;
            await flush();
            continue;
          }
          const result = await compressImage(file, stat.size, meta);
          recordOp(
            relPath,
            kind,
            stat.size,
            stat.mtimeMs,
            result.savedBytes > 0 ? 'compressed' : 'skipped',
            result,
          );
          if (result.savedBytes > 0) {
            compressed += 1;
            savedBytes += result.savedBytes;
          } else {
            skipped += 1;
          }
          await flush(result.savedBytes > 0);
        } else {
          const dims = videoDims(file);
          const maxEdge = dims ? Math.max(dims.width, dims.height) : 0;
          if (
            dims &&
            maxEdge <= VIDEO_MAX_DIM &&
            stat.size <= VIDEO_SKIP_MAX_BYTES
          ) {
            recordOp(relPath, kind, stat.size, stat.mtimeMs, 'skipped', {
              savedBytes: 0,
              finalSize: stat.size,
              finalMtimeMs: stat.mtimeMs,
              width: dims.width,
              height: dims.height,
            });
            skipped += 1;
            await flush();
            continue;
          }
          const result = await compressVideo(file, stat.size);
          recordOp(
            relPath,
            kind,
            stat.size,
            stat.mtimeMs,
            result.savedBytes > 0 ? 'compressed' : 'skipped',
            result,
          );
          if (result.savedBytes > 0) {
            compressed += 1;
            savedBytes += result.savedBytes;
          } else {
            skipped += 1;
          }
          await flush(result.savedBytes > 0);
        }
      } catch (err: any) {
        failed += 1;
        recordOp(
          relPath,
          kind,
          stat.size,
          stat.mtimeMs,
          'failed',
          undefined,
          err?.message || String(err),
        );
        console.error(
          `[media-compress] 处理失败 ${relPath}: ${err?.message || err}`,
        );
        await flush(true);
      }
    }

    for (let i = 0; i < ops.length; i += 500) {
      await HuiyanMediaCompress.bulkWrite(ops.slice(i, i + 500));
    }

    if (resume) {
      skipped = Math.max(0, total - compressed - failed);
      current = total;
    }
    const finishedAt = new Date();
    await updateRunSafe(runId, {
      status: 'success' as MediaCompressRunStatus,
      total,
      current,
      compressed,
      skipped,
      failed,
      savedBytes,
      finishedAt,
      durationMs: finishedAt.getTime() - startedMs,
    });

    console.log(
      `[media-compress] 完成：扫描 ${total} 个媒体，压缩 ${compressed} 个，跳过 ${skipped} 个（已压缩或已达标），失败 ${failed} 个，节省 ${(
        savedBytes /
        1024 /
        1024
      ).toFixed(1)}MB，耗时 ${((Date.now() - startedMs) / 1000).toFixed(1)}s`,
    );
  } catch (err: any) {
    const finishedAt = new Date();
    const message = err?.message || String(err);
    await updateRunSafe(runId, {
      status: 'failed' as MediaCompressRunStatus,
      total,
      current,
      compressed,
      skipped,
      failed,
      savedBytes,
      finishedAt,
      durationMs: finishedAt.getTime() - startedMs,
      error: message,
    });
    console.error(`[media-compress] run=${runId} 执行失败:`, message);
  } finally {
    clearInterval(heartbeat);
  }
}

export class MediaCompressBusyError extends Error {
  constructor(message = '已有媒体压缩任务正在运行') {
    super(message);
    this.name = 'MediaCompressBusyError';
  }
}

export async function startMediaCompressRun(
  trigger: MediaCompressRunTrigger,
  targetFiles?: string[],
) {
  await HuiyanMediaCompressRun.updateMany(
    {
      status: 'running',
      updatedAt: { $lt: new Date(Date.now() - STALE_RUN_MS) },
    },
    {
      $set: {
        status: 'failed',
        error: '任务超时中断',
        finishedAt: new Date(),
      },
    },
  );
  if (await HuiyanMediaCompressRun.exists({ status: 'running' })) {
    throw new MediaCompressBusyError();
  }

  let run: any;
  try {
    run = await HuiyanMediaCompressRun.create({
      trigger,
      status: 'running',
      startedAt: new Date(),
    });
  } catch (err: any) {
    if (err?.code === 11000) throw new MediaCompressBusyError();
    throw err;
  }

  const runId = String(run._id);
  executeCompress(runId, targetFiles).catch((err: any) => {
    console.error(
      `[media-compress] run=${runId} 执行异常:`,
      err?.message || err,
    );
  });
  return run;
}

export async function resumeMediaCompressRun(runId: string) {
  const run: any = await HuiyanMediaCompressRun.findById(runId).lean();
  if (!run) throw new Error('任务不存在');
  if (run.status === 'success') throw new Error('任务已完成，无需重试');
  if (run.status === 'running') {
    const updatedMs = new Date(run.updatedAt || 0).getTime();
    if (Date.now() - updatedMs < 60_000) {
      throw new MediaCompressBusyError('任务仍在运行中，请稍后再试');
    }
  } else if (
    await HuiyanMediaCompressRun.exists({
      status: 'running',
      _id: { $ne: run._id },
    })
  ) {
    throw new MediaCompressBusyError();
  }

  try {
    await HuiyanMediaCompressRun.updateOne(
      { _id: run._id },
      {
        $set: {
          status: 'running',
          updatedAt: new Date(),
          error: '',
        },
        $unset: { finishedAt: 1, durationMs: 1 },
      },
    );
  } catch (err: any) {
    if (err?.code === 11000) throw new MediaCompressBusyError();
    throw err;
  }

  executeCompress(runId, undefined, true).catch((err: any) => {
    console.error(
      `[media-compress] run=${runId} 重试执行异常:`,
      err?.message || err,
    );
  });
  return run;
}

export function triggerMediaCompressAfterIngest(
  reason: string,
  targetFiles?: string[],
) {
  void (async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        const run: any = await startMediaCompressRun('manual', targetFiles);
        console.log(`[media-compress] ${reason}后触发压缩（run=${run?._id}）`);
        return;
      } catch (err) {
        if (!(err instanceof MediaCompressBusyError)) {
          console.error(
            `[media-compress] ${reason}后触发压缩失败:`,
            (err as any)?.message || err,
          );
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 30_000));
      }
    }
    debug('[media-compress] %s后触发压缩重试超时，跳过本次触发', reason);
  })();
}

export function mediaCompressRunView(run: any) {
  const startedMs = run?.startedAt
    ? new Date(run.startedAt).getTime()
    : Date.now();
  const finishedMs = run?.finishedAt
    ? new Date(run.finishedAt).getTime()
    : Date.now();
  const elapsedMs = Math.max(0, finishedMs - startedMs);
  return {
    id: String(run?._id || ''),
    trigger: run?.trigger || 'manual',
    status: (run?.status || 'running') as MediaCompressRunStatus,
    total: Number(run?.total) || 0,
    current: Number(run?.current) || 0,
    compressed: Number(run?.compressed) || 0,
    skipped: Number(run?.skipped) || 0,
    failed: Number(run?.failed) || 0,
    savedBytes: Number(run?.savedBytes) || 0,
    startedAt: run?.startedAt ? new Date(run.startedAt).toISOString() : null,
    finishedAt: run?.finishedAt ? new Date(run.finishedAt).toISOString() : null,
    durationMs:
      run?.durationMs !== undefined && run?.durationMs !== null
        ? Number(run.durationMs)
        : elapsedMs,
    elapsedMs,
    error: run?.error || '',
  };
}
