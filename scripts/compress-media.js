#!/usr/bin/env node
/**
 * 压缩 tmp 目录下超过 Telegram 发送限制的图片/视频（只处理超限文件）。
 * 图片：> 10MB 或 宽+高 > 10000 时用 sharp 缩放/重编码，原文件名覆盖，DB localMedia 路径不变。
 * 视频：> 50MB 时用 ffmpeg 压缩（服务器需安装 ffmpeg，未安装则跳过视频）。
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

const PHOTO_LIMIT = 10 * 1024 * 1024;
const IMAGE_TARGET = Math.floor(9.5 * 1024 * 1024);
const PHOTO_MAX_DIMENSION_SUM = 10000;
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
    { maxDim: 2048, quality: 82 },
    { maxDim: 1600, quality: 72 },
    { maxDim: 1280, quality: 62 },
  ];
  let best = null;
  for (const attempt of attempts) {
    const buf = await renderImage(file, ext, attempt.maxDim, attempt.quality);
    if (!best || buf.length < best.length) best = buf;
    if (buf.length <= IMAGE_TARGET) break;
  }
  if (!best || best.length >= size) return false;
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
  return true;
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
      "scale='min(1280,iw)':-2",
      '-c:v',
      'libx264',
      '-crf',
      '26',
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
          resolve(false);
          return;
        }
        await fsp.rename(tmpFile, file);
        console.log(
          `[media-compress] 视频 ${path.relative(rootDir, file)} ${(
            size / 1024 / 1024
          ).toFixed(2)}MB -> ${(stat.size / 1024 / 1024).toFixed(2)}MB`,
        );
        resolve(true);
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
        const dimSum = (meta.width || 0) + (meta.height || 0);
        const oversized =
          size > PHOTO_LIMIT || dimSum > PHOTO_MAX_DIMENSION_SUM;
        if (!oversized) continue;
        if (await compressImage(file, size, meta)) compressed += 1;
      } else if (isVideo) {
        if (size <= VIDEO_LIMIT) continue;
        if (!ffmpegOk) {
          console.log(
            `[media-compress] 跳过超限视频（无 ffmpeg）: ${path.relative(
              rootDir,
              file,
            )}`,
          );
          continue;
        }
        if (await compressVideo(file, size)) compressed += 1;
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
    `[media-compress] 完成：扫描 ${scanned} 个媒体，压缩 ${compressed} 个，失败 ${failed} 个，耗时 ${(
      (Date.now() - started) /
      1000
    ).toFixed(1)}s`,
  );
}

main().catch((err) => {
  console.error('[media-compress] 运行失败:', err?.message || err);
  process.exit(1);
});
