const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = Number(process.env.LOCAL_IMPORT_PORT) || 17888;
const AGENT_TOKEN = 'li_9f3c2a7e1b6d4f80a5c2e7d1b9f0436c';

const countCache = new Map();
const sseClients = new Set();
let scanning = false;
let rootWatcher = null;
let scanDebounceTimer = null;
let snapshot = { rootPath: localDataRoot(), accounts: [], scannedAt: '', error: '' };

function localDataRoot() {
  if (process.env.LOCAL_IMPORT_ROOT) return process.env.LOCAL_IMPORT_ROOT;
  const appData =
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'com.huiyan.app', 'v3', 'data');
}

function countNotesFromIsarText(text) {
  const seen = new Set();
  const marker = '"items":[';
  let searchPos = 0;
  let count = 0;

  while (true) {
    const idx = text.indexOf(marker, searchPos);
    if (idx === -1) break;
    searchPos = idx + marker.length;

    let start = -1;
    for (let i = idx - 1; i >= Math.max(0, idx - 512); i--) {
      if (text[i] !== '{') continue;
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
    let obj;
    try {
      obj = JSON.parse(jsonStr);
    } catch {
      continue;
    }
    if (!obj || !Array.isArray(obj.items)) continue;

    const upIdMatch = jsonStr.match(/"upId"\s*:\s*(\d+)/);
    let key = upIdMatch ? upIdMatch[1] : String(obj.upId || '');
    if (!key) {
      let title = '';
      let textPart = '';
      let mediaUrl = '';
      for (const item of obj.items) {
        const type = item.type || '';
        if (type === 'NOTE_TYPE_TITLE' && item.content && !title) {
          title = String(item.content).trim();
        } else if (type === 'NOTE_TYPE_TEXT' && item.content && !textPart) {
          textPart = String(item.content).trim();
        } else if (
          type.startsWith('NOTE_TYPE_') &&
          typeof item.content === 'string' &&
          (item.content.startsWith('http://') ||
            item.content.startsWith('https://')) &&
          !mediaUrl
        ) {
          mediaUrl = item.content.trim();
        }
      }
      key = `${title}|${textPart.slice(0, 40)}|${mediaUrl}`;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    count += 1;
  }

  return count;
}

async function countNotesCached(fullPath, stat) {
  const cached = countCache.get(fullPath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.notesCount;
  }
  const text = await fs.promises.readFile(fullPath, 'utf8');
  const notesCount = countNotesFromIsarText(text);
  countCache.set(fullPath, {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    notesCount,
  });
  return notesCount;
}

async function listLocalAccountFiles() {
  const root = localDataRoot();
  if (!fs.existsSync(root)) {
    throw new Error(`未找到汇言本地数据目录：${root}`);
  }
  const entries = await fs.promises.readdir(root, { withFileTypes: true });
  const accounts = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const files = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const item of files) {
      if (!item.isFile() || !/\.isar$/i.test(item.name)) continue;
      const fullPath = path.join(dir, item.name);
      const stat = await fs.promises.stat(fullPath);
      const notesCount = await countNotesCached(fullPath, stat);
      accounts.push({
        account: entry.name,
        folder: entry.name,
        file: item.name,
        size: stat.size,
        lastModified: Math.trunc(stat.mtimeMs),
        mtime: stat.mtime.toISOString(),
        notesCount,
      });
    }
  }
  accounts.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return { rootPath: root, accounts };
}

function resolveAccountFile(folder, file) {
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

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, X-Local-Agent-Token',
  );
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function snapshotPayload() {
  if (snapshot.error) {
    return { success: false, message: snapshot.error };
  }
  return {
    success: true,
    data: {
      rootPath: snapshot.rootPath,
      accounts: snapshot.accounts,
      scannedAt: snapshot.scannedAt,
    },
  };
}

function writeSseSnapshot(res) {
  res.write(`event: snapshot\ndata: ${JSON.stringify(snapshotPayload())}\n\n`);
}

function broadcastSnapshot() {
  for (const res of sseClients) {
    try {
      writeSseSnapshot(res);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function scanNow() {
  if (scanning) return snapshot;
  scanning = true;
  try {
    const data = await listLocalAccountFiles();
    snapshot = {
      rootPath: data.rootPath,
      accounts: data.accounts,
      scannedAt: new Date().toISOString(),
      error: '',
    };
  } catch (err) {
    snapshot = {
      rootPath: localDataRoot(),
      accounts: [],
      scannedAt: new Date().toISOString(),
      error: err?.message || '读取本地目录失败',
    };
  } finally {
    scanning = false;
    broadcastSnapshot();
  }
  return snapshot;
}

function scheduleScan() {
  if (scanDebounceTimer) clearTimeout(scanDebounceTimer);
  scanDebounceTimer = setTimeout(() => {
    scanDebounceTimer = null;
    void scanNow();
  }, 400);
}

function startRootWatcher() {
  const root = localDataRoot();
  try {
    rootWatcher = fs.watch(root, { recursive: true }, (_eventType, filename) => {
      if (filename && !/\.isar$/i.test(String(filename))) return;
      scheduleScan();
    });
    rootWatcher.on('error', (err) => {
      console.error(`目录监听异常：${err?.message || err}`);
    });
  } catch (err) {
    console.error(`无法监听目录 ${root}：${err?.message || err}`);
  }
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const reqToken =
    req.headers['x-local-agent-token'] || url.searchParams.get('token');
  if (reqToken !== AGENT_TOKEN) {
    sendJson(res, 401, { success: false, message: '本地小助手鉴权失败' });
    return;
  }
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        success: true,
        data: {
          rootPath: localDataRoot(),
          scannedAt: snapshot.scannedAt,
        },
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/accounts') {
      if (url.searchParams.get('refresh') === '1' || !snapshot.scannedAt) {
        await scanNow();
      }
      const payload = snapshotPayload();
      sendJson(res, payload.success ? 200 : 400, payload);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
      res.write(': connected\n\n');
      sseClients.add(res);
      if (snapshot.scannedAt) writeSseSnapshot(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/file') {
      const { fullPath, fileName } = resolveAccountFile(
        url.searchParams.get('folder'),
        url.searchParams.get('file'),
      );
      const stat = await fs.promises.stat(fullPath);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', stat.size);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      );
      res.setHeader('Cache-Control', 'no-store');
      fs.createReadStream(fullPath).pipe(res);
      return;
    }
    sendJson(res, 404, { success: false, message: '接口不存在' });
  } catch (err) {
    sendJson(res, 400, {
      success: false,
      message: err?.message || '本地小助手处理失败',
    });
  }
});

server.on('error', (err) => {
  if (err?.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，本地小助手可能已经在运行。`);
  } else {
    console.error('本地小助手启动失败：', err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('本地导入小助手已启动');
  console.log(`监听地址：http://${HOST}:${PORT}`);
  console.log(`读取目录：${localDataRoot()}`);
  console.log('请保持此窗口开启；在后台「本地导入」页点击刷新即可连接。');
  void scanNow();
  startRootWatcher();
});
