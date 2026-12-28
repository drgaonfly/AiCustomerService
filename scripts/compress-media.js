#!/usr/bin/env node
/**
 * 压缩 tmp 目录下的本地图片/视频，减小 Mini App 加载体积。
 * 图片：最长边超过 1080 或体积超过 500KB 时缩放/重编码，原文件名覆盖，DB localMedia 路径不变。
 * 视频：最长边超过 1280 或体积超过 20MB 时压到 720P（最长边 1280）+ faststart。
 *
 * 用法：
 *   node scripts/compress-media.js
 *   node scripts/compress-media.js --root=/path/to/tmp
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile, spawnSync } = require('child_process');
const sharp = require('sharp');

const IMAGE_MAX_DIM = 1080;
const IMAGE_TARGET = 450 * 1024;
const IMAGE_SKIP_MAX_BYTES = 500 * 1024;
const VIDEO_MAX_DIM = 1280;
const VIDEO_SKIP_MAX_BYTES = 20 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv']);

function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 0) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else out[arg.slice(2)] = 'true';
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const rootDir = path.resolve(
  args.root || path.join(__dirname, '..', 'tmp'),
);

function hasFfmpeg() {
  const res = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  return !res.error && res.status === 0;
}

async function walkFiles(dir, out) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
}

function tmpPathFor(file, salt) {
  const dir = path.dirname(file);
  const ext = path.extname(file);
  const name = `.compress-${process.pid}-${salt}${ext}`;
  return path.join(dir, name);
}

async function renderImage(file, ext, maxDim, quality) {
  let pipeline = sharp(file, { failOn: 'none' })
    .rotate()
    .resize({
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

async function compressImage(file, size, meta) {
  const ext = path.extname(file).toLowerCase();
  const attempts = [
    { maxDim: 1080, quality: 80 },
    { maxDim: 960, quality: 72 },
    { maxDim: 800, quality: 64 },
  ];
  let best = null;
  for (const attempt of attempts) {
    const buf = await renderImage(file, ext, attempt.maxDim, attempt.quality);
    if (!best || buf.length < best.length) best = buf;
    if (buf.length <= IMAGE_TARGET) break;
  }
  if (!best || best.length >= size) return 0;
  const tmpFile = tmpPathFor(file, crypto.randomBytes(4).toString('hex'));
  try {
    await fsp.writeFile(tmpFile, best);
    await fsp.rename(tmpFile, file);
  } catch (err) {
    await fsp.rm(tmpFile, { force: true }).catch(() => {});
    throw err;
  }
  console.log(
    `[media-compress] 图片 ${path.relative(rootDir, file)} ${(
      size / 1024 / 1024
    ).toFixed(2)}MB -> ${(best.length / 1024 / 1024).toFixed(2)}MB` +
      (meta.width && meta.height ? ` (${meta.width}x${meta.height})` : ''),
  );
  return size - best.length;
}

function videoDims(file) {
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

function compressVideo(file, size) {
  return new Promise((resolve, reject) => {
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
      ...(ext === '.mp4' || ext === '.mov'
        ? ['-movflags', '+faststart']
        : []),
      tmpFile,
    ];
    execFile('ffmpeg', ffArgs, { maxBuffer: 16 * 1024 * 1024 }, async (err) => {
      if (err) {
        await fsp.rm(tmpFile, { force: true }).catch(() => {});
        reject(err);
        return;
      }
      try {
        const stat = await fsp.stat(tmpFile);
        if (stat.size >= size || stat.size > VIDEO_LIMIT) {
          await fsp.rm(tmpFile, { force: true }).catch(() => {});
          resolve(0);
          return;
        }
        await fsp.rename(tmpFile, file);
        console.log(
          `[media-compress] 视频 ${path.relative(rootDir, file)} ${(
            size / 1024 / 1024
          ).toFixed(2)}MB -> ${(stat.size / 1024 / 1024).toFixed(2)}MB`,
        );
        resolve(size - stat.size);
      } catch (e) {
        await fsp.rm(tmpFile, { force: true }).catch(() => {});
        reject(e);
      }
    });
  });
}

async function main() {
  const started = Date.now();
  if (!fs.existsSync(rootDir)) {
    console.log(`[media-compress] 目录不存在，跳过: ${rootDir}`);
    return;
  }
  const ffmpegOk = hasFfmpeg();
  if (!ffmpegOk) {
    console.log('[media-compress] 未检测到 ffmpeg，本次只压缩图片');
  }

  const files = [];
  await walkFiles(rootDir, files);

  let scanned = 0;
  let compressed = 0;
  let failed = 0;
  let savedBytes = 0;

  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const isImage = IMAGE_EXTS.has(ext);
    const isVideo = VIDEO_EXTS.has(ext);
    if (!isImage && !isVideo) continue;
    scanned += 1;
    try {
      const stat = await fsp.stat(file);
      const size = stat.size;
      if (isImage) {
        let meta = {};
        try {
          meta = await sharp(file, { failOn: 'none' }).metadata();
        } catch {}
        const maxEdge = Math.max(meta.width || 0, meta.height || 0);
        if (maxEdge <= IMAGE_MAX_DIM && size <= IMAGE_SKIP_MAX_BYTES) continue;
        const saved = await compressImage(file, size, meta);
        if (saved > 0) {
          compressed += 1;
          savedBytes += saved;
        }
      } else if (isVideo) {
        if (!ffmpegOk) {
          console.log(
            `[media-compress] 跳过视频（无 ffmpeg）: ${path.relative(
              rootDir,
              file,
            )}`,
          );
          continue;
        }
        const dims = videoDims(file);
        const maxEdge = dims ? Math.max(dims.width, dims.height) : 0;
        if (
          dims &&
          maxEdge <= VIDEO_MAX_DIM &&
          size <= VIDEO_SKIP_MAX_BYTES
        ) {
          continue;
        }
        const saved = await compressVideo(file, size);
        if (saved > 0) {
          compressed += 1;
          savedBytes += saved;
        }
      }
    } catch (err) {
      failed += 1;
      console.error(
        `[media-compress] 处理失败 ${path.relative(rootDir, file)}: ${
          err?.message || err
        }`,
      );
    }
  }

  console.log(
    `[media-compress] 完成：扫描 ${scanned} 个媒体，压缩 ${compressed} 个，节省 ${(
      savedBytes / 1024 / 1024
    ).toFixed(1)}MB，失败 ${failed} 个，耗时 ${(
      (Date.now() - started) /
      1000
    ).toFixed(1)}s`,
  );
}

main().catch((err) => {
  console.error('[media-compress] 运行失败:', err?.message || err);
  process.exit(1);
});
