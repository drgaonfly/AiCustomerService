import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const MEDIA_KEY =
  'dc7f7fbb4f36fbb43071882d4a1ae7a514996adcb21464e6988eccaa64aa3ed3';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MEDIA_NOTE_TYPES = new Set([
  'NOTE_TYPE_IMAGE',
  'NOTE_TYPE_VIDEO',
  'NOTE_TYPE_ZSVIDEO',
  'NOTE_TYPE_AUDIO',
]);

export interface LocalAccountFile {
  account: string;
  folder: string;
  file: string;
  size: number;
  mtime: string;
  notesCount: number;
}

export interface LocalImportJob {
  id: string;
  status: 'running' | 'done' | 'error';
  phase: string;
  account: string;
  file: string;
  outputDir: string;
  notesFound: number;
  notesDone: number;
  mediaTotal: number;
  mediaDone: number;
  mediaFailed: number;
  currentTitle: string;
  message: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

let currentJob: LocalImportJob | null = null;

function localDataRoot(): string {
  return path.join(
    os.homedir(),
    'AppData',
    'Roaming',
    'com.huiyan.app',
    'v3',
    'data',
  );
}

function desktopDir(): string {
  const home = os.homedir();
  const candidates = [
    path.join(home, 'OneDrive', '桌面', 'local_house'),
    path.join(home, 'OneDrive', 'Desktop', 'local_house'),
    path.join(home, 'Desktop', 'local_house'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[2];
}

export async function listLocalAccountFiles(): Promise<{
  rootPath: string;
  outputRoot: string;
  accounts: LocalAccountFile[];
}> {
  const root = localDataRoot();
  if (!fs.existsSync(root)) {
    throw new Error(`未找到汇言本地数据目录：${root}`);
  }
  const entries = await fs.promises.readdir(root, { withFileTypes: true });
  const accounts: LocalAccountFile[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const files = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const item of files) {
      if (!item.isFile() || !/\.isar$/i.test(item.name)) continue;
      const fullPath = path.join(dir, item.name);
      const stat = await fs.promises.stat(fullPath);
      const text = await fs.promises.readFile(fullPath, 'utf8');
      const notes = extractNotesFromIsarText(text);
      accounts.push({
        account: entry.name,
        folder: entry.name,
        file: item.name,
        size: stat.size,
        mtime: stat.mtime.toISOString(),
        notesCount: notes.length,
      });
    }
  }
  accounts.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return { rootPath: root, outputRoot: desktopDir(), accounts };
}

function resolveAccountFile(
  folder: string,
  file: string,
): {
  fullPath: string;
  folderName: string;
  fileName: string;
} {
  const root = path.resolve(localDataRoot());
  const folderName = path.basename(String(folder || ''));
  const fileName = path.basename(String(file || ''));
  if (!folderName || !fileName || !/\.isar$/i.test(fileName)) {
    throw new Error('请选择有效的账号 .isar 文件');
  }
  const fullPath = path.resolve(root, folderName, fileName);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error('文件路径无效');
  }
  if (!fs.existsSync(fullPath)) {
    throw new Error(`文件不存在：${fullPath}`);
  }
  return { fullPath, folderName, fileName };
}

function xorRepeat(dataBuf: Buffer, keyBuf: Buffer): Buffer {
  const out = Buffer.allocUnsafe(dataBuf.length);
  const klen = keyBuf.length;
  for (let i = 0; i < dataBuf.length; i++) {
    out[i] = dataBuf[i] ^ keyBuf[i % klen];
  }
  return out;
}

function decryptMedia(urlStr: string, rawBuf: Buffer): Buffer {
  const keyPath = urlStr.split('/').slice(3).join('/');
  const hmac = crypto
    .createHmac('sha256', Buffer.from(MEDIA_KEY, 'utf8'))
    .update(keyPath, 'utf8')
    .digest();
  const headerLen = rawBuf[0];
  const cipher = rawBuf.subarray(headerLen + 1);
  return xorRepeat(cipher, hmac);
}

function formatUnixTime(ts: any): string {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const ms = n > 1e12 ? n : n * 1000;
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

function sanitizeFileName(
  name: string,
  fallback = 'note',
  maxLen = 40,
): string {
  const cleaned = Array.from(String(name || ''))
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || '<>:"/\\|?*'.includes(ch) ? '_' : ch;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!cleaned) return fallback;
  const sliced = Array.from(cleaned)
    .slice(0, maxLen)
    .join('')
    .trim()
    .replace(/[. ]+$/g, '');
  return sliced || fallback;
}

export function extractNotesFromIsarText(text: string): any[] {
  const notes: any[] = [];
  const seen = new Set<string>();
  const marker = '"items":[';
  let searchPos = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const idx = text.indexOf(marker, searchPos);
    if (idx === -1) break;
    searchPos = idx + marker.length;

    let start = -1;
    for (let i = idx - 1; i >= Math.max(0, idx - 512); i--) {
      const ch = text[i];
      if (ch === '{') {
        const head = text.slice(i, idx + marker.length);
        if (
          head.includes('"createTime"') ||
          head.includes('"upId"') ||
          head.includes('"deleteTime"') ||
          i === idx - 1
        ) {
          start = i;
          break;
        }
      }
    }
    if (start === -1) continue;

    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    const limit = Math.min(text.length, start + 200000);

    for (let i = start; i < limit; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) {
          esc = false;
        } else if (ch === '\\') {
          esc = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end === -1) continue;

    const jsonStr = text.slice(start, end);
    if (!jsonStr.includes('NOTE_TYPE_')) continue;

    let obj: any;
    try {
      obj = JSON.parse(jsonStr);
    } catch {
      continue;
    }
    if (!obj || !Array.isArray(obj.items)) continue;

    const upIdMatch = jsonStr.match(/"upId"\s*:\s*(\d+)/);
    const upId = upIdMatch ? upIdMatch[1] : String(obj.upId || '');

    const parsed = normalizeNote(obj, upId);
    const dedupKey =
      parsed.upId ||
      `${parsed.title}|${parsed.text.slice(0, 40)}|${
        parsed.media[0]?.url || ''
      }`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    notes.push(parsed);
  }

  return notes;
}

function normalizeNote(raw: any, upId: string): any {
  const titles: string[] = [];
  const texts: string[] = [];
  const locations: any[] = [];
  const media: any[] = [];

  for (const item of raw.items) {
    const type = item.type || '';
    if (type === 'NOTE_TYPE_TITLE') {
      if (item.content) titles.push(String(item.content).trim());
    } else if (type === 'NOTE_TYPE_TEXT') {
      if (item.content) texts.push(String(item.content).trim());
    } else if (type === 'NOTE_TYPE_LOCATION') {
      locations.push({
        title: item.title || '',
        subTitle: item.subTitle || '',
        coordinates: item.content || '',
      });
    } else if (MEDIA_NOTE_TYPES.has(type) && typeof item.content === 'string') {
      const url = item.content.trim();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        const entry: any = { type, url, file: null, status: 'pending' };
        if (item.duration) entry.duration = item.duration;
        if (item.aspectRatio) entry.aspectRatio = item.aspectRatio;
        if (item.verifyVideo) entry.verifyVideo = true;
        media.push(entry);
      }
    }
  }

  const fallbackTitle =
    texts[0]?.split(/\r?\n/)[0] || `note_${upId || Date.now()}`;
  const title = titles[0] || fallbackTitle;

  return {
    upId,
    createTime: formatUnixTime(raw.createTime),
    updateTime: formatUnixTime(raw.updateTime),
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    offShelf: Boolean(raw.offShelf),
    title,
    text: texts.join('\n\n'),
    locations,
    media,
  };
}

function formatNoteTxt(note: any): string {
  const lines: string[] = [];
  lines.push(`标题：${note.title}`);
  if (note.upId) lines.push(`upId：${note.upId}`);
  if (note.tags.length > 0) lines.push(`标签：${note.tags.join(', ')}`);
  if (note.createTime) lines.push(`创建时间：${note.createTime}`);
  if (note.updateTime) lines.push(`更新时间：${note.updateTime}`);
  if (note.locations.length > 0) {
    for (const loc of note.locations) {
      lines.push(
        `位置：${[loc.title, loc.subTitle, loc.coordinates]
          .filter(Boolean)
          .join(' | ')}`,
      );
    }
  }
  lines.push('');
  if (note.text) {
    lines.push('正文：');
    lines.push(note.text);
    lines.push('');
  }
  lines.push(`媒体（共 ${note.media.length} 项）：`);
  for (let i = 0; i < note.media.length; i++) {
    const m = note.media[i];
    const flags: string[] = [];
    if (m.duration) flags.push(`${m.duration}s`);
    if (m.verifyVideo) flags.push('验证视频');
    const tagStr = flags.length ? ` [${flags.join(', ')}]` : '';
    const fileStr = m.file ? ` -> ${m.file}` : ` (${m.status})`;
    lines.push(`  ${i + 1}. [${m.type}]${tagStr}${fileStr}`);
    lines.push(`     ${m.url}`);
  }
  return lines.join('\n') + '\n';
}

interface DownloadCacheEntry {
  ok: boolean;
  path?: string;
  status: string;
}

async function downloadAndDecrypt(
  url: string,
  destPath: string,
  tmpDir: string,
  cache: Map<string, DownloadCacheEntry>,
): Promise<{ ok: boolean; size?: number; status?: string }> {
  const cached = cache.get(url);
  if (cached) {
    if (cached.ok && cached.path && fs.existsSync(cached.path)) {
      await fs.promises.copyFile(cached.path, destPath);
      return { ok: true, size: fs.statSync(destPath).size };
    }
    return { ok: false, status: cached.status };
  }

  const rawTmp = path.join(
    tmpDir,
    `m_${Date.now()}_${crypto.randomInt(1e6)}.enc`,
  );
  try {
    const { stdout } = await execFileAsync(
      'curl',
      ['-skL', '-A', UA, '-o', rawTmp, '-w', '%{http_code}', url],
      { encoding: 'utf8' },
    );
    const status = Number(String(stdout).trim());
    if (status !== 200) {
      const label = `HTTP ${status}`;
      cache.set(url, { ok: false, status: label });
      return { ok: false, status: label };
    }
    const encBuf = await fs.promises.readFile(rawTmp);
    const decBuf = decryptMedia(url, encBuf);
    await fs.promises.writeFile(destPath, decBuf);
    cache.set(url, { ok: true, path: destPath, status: 'ok' });
    return { ok: true, size: decBuf.length };
  } catch (err: any) {
    const message = err?.message || String(err);
    cache.set(url, { ok: false, status: message });
    return { ok: false, status: message };
  } finally {
    await fs.promises.rm(rawTmp, { force: true }).catch(() => {});
  }
}

async function runExport(
  job: LocalImportJob,
  fullPath: string,
  folderName: string,
): Promise<void> {
  const tmpDir = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'isar-export-'),
  );
  try {
    job.phase = 'reading';
    job.message = '正在读取 .isar 文件…';
    const isarCopy = path.join(tmpDir, path.basename(fullPath));
    await fs.promises.copyFile(fullPath, isarCopy);
    const text = await fs.promises.readFile(isarCopy, 'utf8');

    job.phase = 'parsing';
    job.message = '正在解析笔记数据…';
    const notes = extractNotesFromIsarText(text);
    job.notesFound = notes.length;
    job.mediaTotal = notes.reduce(
      (sum, note) => sum + (Array.isArray(note.media) ? note.media.length : 0),
      0,
    );
    if (!notes.length) {
      job.status = 'done';
      job.phase = 'done';
      job.message = '该 .isar 文件中没有找到笔记数据';
      job.finishedAt = new Date().toISOString();
      return;
    }

    job.phase = 'exporting';
    job.outputDir = path.join(desktopDir(), `isar_export_${folderName}`);
    await fs.promises.mkdir(job.outputDir, { recursive: true });
    const index: any[] = [];
    const cache = new Map<string, DownloadCacheEntry>();

    for (let n = 0; n < notes.length; n++) {
      const note = notes[n];
      job.currentTitle = note.title || '';
      job.message = `正在导出第 ${n + 1} / ${notes.length} 条：${note.title}`;
      const num = String(n + 1).padStart(3, '0');
      const folder = `${num}_${sanitizeFileName(note.title, `note_${num}`)}`;
      const noteDir = path.join(job.outputDir, folder);
      await fs.promises.mkdir(noteDir, { recursive: true });
      const localMap = new Map<
        string,
        { file: string | null; status: string }
      >();

      for (let i = 0; i < note.media.length; i++) {
        const item = note.media[i];
        if (localMap.has(item.url)) {
          const prev = localMap.get(item.url)!;
          item.file = prev.file;
          item.status = prev.status;
          if (prev.status === 'ok') job.mediaDone += 1;
          else job.mediaFailed += 1;
          continue;
        }
        let baseName = `file_${i + 1}`;
        try {
          baseName = path.basename(new URL(item.url).pathname) || baseName;
        } catch {
          // ignore invalid URL
        }
        const safeName = `${String(i + 1).padStart(2, '0')}_${sanitizeFileName(
          baseName,
          `file_${i + 1}`,
          80,
        )}`;
        const destPath = path.join(noteDir, safeName);
        const res = await downloadAndDecrypt(item.url, destPath, tmpDir, cache);
        if (res.ok) {
          item.file = safeName;
          item.status = 'ok';
          job.mediaDone += 1;
        } else {
          const status = `failed: ${res.status}`;
          item.status = status;
          job.mediaFailed += 1;
        }
        localMap.set(item.url, { file: item.file, status: item.status });
      }

      const meta = { ...note, folder };
      await fs.promises.writeFile(
        path.join(noteDir, 'note.json'),
        JSON.stringify(meta, null, 2),
        'utf8',
      );
      await fs.promises.writeFile(
        path.join(noteDir, 'note.txt'),
        formatNoteTxt(meta),
        'utf8',
      );

      index.push({
        index: n + 1,
        folder,
        upId: note.upId,
        title: note.title,
        tags: note.tags,
        createTime: note.createTime,
        locations: note.locations,
        mediaTotal: note.media.length,
        mediaDownloaded: note.media.filter((x: any) => x.status === 'ok')
          .length,
        mediaFailed: note.media.filter((x: any) =>
          String(x.status).startsWith('failed'),
        ).length,
      });
      job.notesDone = n + 1;
    }

    await fs.promises.writeFile(
      path.join(job.outputDir, 'notes_index.json'),
      JSON.stringify(index, null, 2),
      'utf8',
    );
    job.status = 'done';
    job.phase = 'done';
    job.currentTitle = '';
    job.message = `已导出 ${notes.length} 条到桌面：${job.outputDir}`;
    job.finishedAt = new Date().toISOString();
  } finally {
    await fs.promises
      .rm(tmpDir, { recursive: true, force: true })
      .catch(() => {});
  }
}

export async function startLocalIsarExport(
  folder: string,
  file: string,
): Promise<LocalImportJob> {
  if (currentJob?.status === 'running') {
    throw new Error('已有导出任务正在进行，请等待完成');
  }
  const { fullPath, folderName, fileName } = resolveAccountFile(folder, file);
  const job: LocalImportJob = {
    id: crypto.randomUUID(),
    status: 'running',
    phase: 'starting',
    account: folderName,
    file: fileName,
    outputDir: '',
    notesFound: 0,
    notesDone: 0,
    mediaTotal: 0,
    mediaDone: 0,
    mediaFailed: 0,
    currentTitle: '',
    message: '正在启动导出…',
    startedAt: new Date().toISOString(),
  };
  currentJob = job;

  runExport(job, fullPath, folderName).catch((err: any) => {
    job.status = 'error';
    job.phase = 'error';
    job.error = err?.message || String(err);
    job.message = `导出失败：${job.error}`;
    job.finishedAt = new Date().toISOString();
  });

  return { ...job };
}

export function getLocalImportJob(): LocalImportJob | null {
  return currentJob ? { ...currentJob } : null;
}
