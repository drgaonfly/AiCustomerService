import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { execFile, spawnSync } from 'child_process';
import { promisify } from 'util';
import sharp from 'sharp';
import HuiyanMediaCompress from '../models/huiyanMediaCompress';
import { HUIYAN_MEDIA_TMP_ROOT } from './huiyanMediaService';

const execFileAsync = promisify(execFile);

const IMAGE_MAX_DIM = 1080;
const IMAGE_TARGET = 450 * 1024;
const IMAGE_SKIP_MAX_BYTES = 500 * 1024;
const VIDEO_MAX_DIM = 1280;
const VIDEO_SKIP_MAX_BYTES = 20 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;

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

export async function compressPendingMedia(): Promise<{
  scanned: number;
  skipped: number;
  compressed: number;
  failed: number;
  savedBytes: number;
}> {
  const rootDir = HUIYAN_MEDIA_TMP_ROOT;
  const started = Date.now();
  const summary = {
    scanned: 0,
    skipped: 0,
    compressed: 0,
    failed: 0,
    savedBytes: 0,
  };
  if (!fs.existsSync(rootDir)) {
    console.log(`[media-compress] 目录不存在，跳过: ${rootDir}`);
    return summary;
  }
  const ffmpegOk = hasFfmpeg();
  if (!ffmpegOk) {
    console.log('[media-compress] 未检测到 ffmpeg，本次只压缩图片');
  }

  const records = await HuiyanMediaCompress.find().lean();
  const recordMap = new Map<string, any>();
  for (const rec of records) recordMap.set(String(rec.path), rec);

  const files: string[] = [];
  await walkFiles(rootDir, files);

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
            ...(result?.height !== undefined ? { height: result.height } : {}),
            error,
            checkedAt: new Date(),
          },
        },
        upsert: true,
      },
    });
  };

  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const isImage = IMAGE_EXTS.has(ext);
    const isVideo = VIDEO_EXTS.has(ext);
    if (!isImage && !isVideo) continue;
    const kind: 'image' | 'video' = isImage ? 'image' : 'video';
    const relPath = path.relative(rootDir, file).split(path.sep).join('/');
    summary.scanned += 1;
    let stat: fs.Stats;
    try {
      stat = await fsp.stat(file);
    } catch {
      continue;
    }
    const prev = recordMap.get(relPath);
    if (
      prev &&
      Number(prev.size) === stat.size &&
      Number(prev.mtimeMs) === stat.mtimeMs
    ) {
      summary.skipped += 1;
      continue;
    }

    if (isVideo && !ffmpegOk) {
      summary.skipped += 1;
      continue;
    }

    try {
      if (isImage) {
        let meta: sharp.Metadata = {};
        try {
          meta = await sharp(file, { failOn: 'none' }).metadata();
        } catch {}
        const maxEdge = Math.max(meta.width || 0, meta.height || 0);
        if (maxEdge <= IMAGE_MAX_DIM && stat.size <= IMAGE_SKIP_MAX_BYTES) {
          recordOp(relPath, kind, stat.size, stat.mtimeMs, 'skipped', {
            savedBytes: 0,
            finalSize: stat.size,
            finalMtimeMs: stat.mtimeMs,
            width: meta.width,
            height: meta.height,
          });
          summary.skipped += 1;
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
          summary.compressed += 1;
          summary.savedBytes += result.savedBytes;
        } else {
          summary.skipped += 1;
        }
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
          summary.skipped += 1;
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
          summary.compressed += 1;
          summary.savedBytes += result.savedBytes;
        } else {
          summary.skipped += 1;
        }
      }
    } catch (err: any) {
      summary.failed += 1;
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
    }
  }

  for (let i = 0; i < ops.length; i += 500) {
    await HuiyanMediaCompress.bulkWrite(ops.slice(i, i + 500));
  }

  console.log(
    `[media-compress] 完成：扫描 ${summary.scanned} 个媒体，新处理 ${
      summary.compressed
    } 个，跳过 ${summary.skipped} 个，节省 ${(
      summary.savedBytes /
      1024 /
      1024
    ).toFixed(1)}MB，失败 ${summary.failed} 个，耗时 ${(
      (Date.now() - started) /
      1000
    ).toFixed(1)}s`,
  );
  return summary;
}
