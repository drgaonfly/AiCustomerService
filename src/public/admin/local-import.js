"use strict";
const LOCAL_DIR_DB = "huiyanLocalImport";
const LOCAL_DIR_STORE = "handles";
const LOCAL_DIR_KEY = "dataDir";
const PRESET_DATA_PATH = "%APPDATA%\\com.huiyan.app\\v3\\data";
const MEDIA_NOTE_TYPES = new Set([
  "NOTE_TYPE_IMAGE",
  "NOTE_TYPE_VIDEO",
  "NOTE_TYPE_ZSVIDEO",
  "NOTE_TYPE_AUDIO",
]);

let localImportDirHandle = null;
let localImportAccounts = [];
let localImportSelected = null;
let localImportJob = null;
let localImportStarting = false;
let localImportScanning = false;
let localUploadXhr = null;
const localNotesCountCache = new Map();

function localFmtSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function localAccountKey(acc) {
  return `${acc.folder}/${acc.file}`;
}

function openLocalDirDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LOCAL_DIR_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(LOCAL_DIR_STORE)) {
        req.result.createObjectStore(LOCAL_DIR_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getStoredDirHandle() {
  const db = await openLocalDirDb();
  return new Promise((resolve, reject) => {
    let result = null;
    const tx = db.transaction(LOCAL_DIR_STORE, "readonly");
    const req = tx.objectStore(LOCAL_DIR_STORE).get(LOCAL_DIR_KEY);
    req.onsuccess = () => {
      result = req.result || null;
    };
    tx.oncomplete = () => {
      db.close();
      resolve(result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function saveStoredDirHandle(handle) {
  const db = await openLocalDirDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCAL_DIR_STORE, "readwrite");
    tx.objectStore(LOCAL_DIR_STORE).put(handle, LOCAL_DIR_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function deleteStoredDirHandle() {
  const db = await openLocalDirDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCAL_DIR_STORE, "readwrite");
    tx.objectStore(LOCAL_DIR_STORE).delete(LOCAL_DIR_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function ensureDirPermission(handle, request) {
  const opts = { mode: "read" };
  let perm = await handle.queryPermission(opts);
  if (perm !== "granted" && request) {
    perm = await handle.requestPermission(opts);
  }
  return perm;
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
      if (text[i] === "{") {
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
        } else if (ch === "\\") {
          esc = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end === -1) continue;

    const jsonStr = text.slice(start, end);
    if (!jsonStr.includes("NOTE_TYPE_")) continue;
    let obj = null;
    try {
      obj = JSON.parse(jsonStr);
    } catch {
      continue;
    }
    if (!obj || !Array.isArray(obj.items)) continue;

    const upIdMatch = jsonStr.match(/"upId"\s*:\s*(\d+)/);
    let dedupKey = upIdMatch ? upIdMatch[1] : String(obj.upId || "");
    if (!dedupKey) {
      let title = "";
      let textPart = "";
      let mediaUrl = "";
      for (const item of obj.items) {
        const type = item.type || "";
        if (type === "NOTE_TYPE_TITLE" && item.content && !title) {
          title = String(item.content).trim();
        } else if (type === "NOTE_TYPE_TEXT" && item.content && !textPart) {
          textPart = String(item.content).trim();
        } else if (
          MEDIA_NOTE_TYPES.has(type) &&
          typeof item.content === "string" &&
          !mediaUrl
        ) {
          mediaUrl = item.content.trim();
        }
      }
      dedupKey = `${title}|${textPart.slice(0, 40)}|${mediaUrl}`;
    }
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    count += 1;
  }
  return count;
}

async function readFileNotesCount(file, folderName, fileName) {
  const cacheKey = `${folderName}/${fileName}:${file.size}:${file.lastModified}`;
  let notesCount = localNotesCountCache.get(cacheKey);
  if (notesCount === undefined) {
    const text = await file.text();
    notesCount = countNotesFromIsarText(text);
    localNotesCountCache.set(cacheKey, notesCount);
  }
  return notesCount;
}

function setLocalDirStatus(state, text) {
  const el = $("localDirStatus");
  if (!el) return;
  el.className = `status${state === "on" ? " on" : state === "off" ? " off" : ""}`;
  el.textContent = text;
}

function renderLocalAccounts() {
  const list = $("localAccountList");
  if (!localImportAccounts.length) {
    list.innerHTML = `<div class="empty">该目录下没有可导入的 .isar 账号文件</div>`;
    return;
  }
  list.innerHTML = localImportAccounts
    .map((acc) => {
      const key = localAccountKey(acc);
      const checked =
        localImportSelected && localImportSelected.key === key ? " checked" : "";
      return `<label class="bot local-account${checked ? " selected" : ""}" data-account-key="${esc(key)}">
        <input type="radio" name="localAccount" value="${esc(key)}"${checked} />
        <div class="info">
          <div class="name">账号 ${esc(acc.account)} <span class="local-notes">笔记 ${Number(acc.notesCount) || 0} 条</span></div>
          <div class="sub">
            <span>${esc(acc.file)}</span>
            <span>·</span>
            <span>${esc(localFmtSize(acc.size))}</span>
            <span>·</span>
            <span>修改时间 ${esc(fmtTime(acc.mtime))}</span>
          </div>
        </div>
      </label>`;
    })
    .join("");
}

function updateLocalExportHint() {
  const hint = $("localExportHint");
  if (!hint) return;
  hint.textContent = localImportSelected
    ? `已选择：${localImportSelected.account} / ${localImportSelected.file}`
    : "选择账号后开始上传解析并导出 zip";
}

function updateLocalExportButton() {
  const btn = $("startLocalExport");
  if (!btn) return;
  btn.disabled =
    !localImportSelected ||
    localImportScanning ||
    localImportStarting ||
    localImportJob?.status === "running";
}

async function loadAccountsFromHandle(handle) {
  localImportScanning = true;
  updateLocalExportButton();
  setLocalDirStatus("wait", "读取中…");
  const list = $("localAccountList");
  list.innerHTML = `<div class="empty">正在读取账号与笔记数量…</div>`;
  try {
    const accounts = [];
    for await (const [folderName, folderHandle] of handle.entries()) {
      if (folderHandle.kind !== "directory") continue;
      for await (const [fileName, fileHandle] of folderHandle.entries()) {
        if (fileHandle.kind !== "file" || !/\.isar$/i.test(fileName)) continue;
        const file = await fileHandle.getFile();
        const notesCount = await readFileNotesCount(file, folderName, fileName);
        accounts.push({
          account: folderName,
          folder: folderName,
          file: fileName,
          size: file.size,
          mtime: new Date(file.lastModified).toISOString(),
          notesCount,
          fileHandle,
        });
      }
    }
    accounts.sort((a, b) => b.mtime.localeCompare(a.mtime));
    localImportAccounts = accounts;
    localImportDirHandle = handle;
    setLocalDirStatus("on", "已连接");
    $("localDirInfo").textContent = `已记住目录：${handle.name}，共 ${accounts.length} 个账号`;
    if (localImportSelected) {
      const key = localImportSelected.key;
      const still = accounts.find((a) => localAccountKey(a) === key);
      localImportSelected = still ? { ...still, key } : null;
    }
    renderLocalAccounts();
    updateLocalExportHint();
    await pollLocalImportJob(true);
  } catch (err) {
    if (err?.name === "NotFoundError") {
      localImportDirHandle = null;
      localImportAccounts = [];
      localImportSelected = null;
      await deleteStoredDirHandle().catch(() => {});
      setLocalDirStatus("off", "目录失效");
      $("localDirInfo").textContent =
        "记住的目录已不可用，请重新点击「读取预设目录」选择";
      list.innerHTML = `<div class="empty">目录不可用，请重新选择</div>`;
      updateLocalExportHint();
      return;
    }
    throw err;
  } finally {
    localImportScanning = false;
    updateLocalExportButton();
  }
}

async function loadAccountsFromFiles(files) {
  localImportScanning = true;
  updateLocalExportButton();
  setLocalDirStatus("wait", "读取中…");
  const list = $("localAccountList");
  list.innerHTML = `<div class="empty">正在读取账号与笔记数量…</div>`;
  try {
    const accounts = [];
    for (const file of files) {
      const parts = (file.webkitRelativePath || "").split("/").filter(Boolean);
      if (parts.length < 2) continue;
      const fileName = parts[parts.length - 1];
      if (!/\.isar$/i.test(fileName)) continue;
      const folderName = parts[parts.length - 2];
      const notesCount = await readFileNotesCount(file, folderName, fileName);
      accounts.push({
        account: folderName,
        folder: folderName,
        file: fileName,
        size: file.size,
        mtime: new Date(file.lastModified).toISOString(),
        notesCount,
        file,
      });
    }
    accounts.sort((a, b) => b.mtime.localeCompare(a.mtime));
    localImportAccounts = accounts;
    setLocalDirStatus("on", "已读取");
    $("localDirInfo").textContent = `本次读取共 ${accounts.length} 个账号（当前浏览器不支持记住目录）`;
    if (localImportSelected) {
      const key = localImportSelected.key;
      const still = accounts.find((a) => localAccountKey(a) === key);
      localImportSelected = still ? { ...still, key } : null;
    }
    renderLocalAccounts();
    updateLocalExportHint();
    await pollLocalImportJob(true);
  } catch (err) {
    setLocalDirStatus("off", "读取失败");
    $("localDirInfo").textContent = `读取目录失败：${err?.message || "未知错误"}`;
    list.innerHTML = `<div class="empty">读取失败，请重试</div>`;
    updateLocalExportHint();
    toast(err?.message || "读取本地数据目录失败");
  } finally {
    localImportScanning = false;
    updateLocalExportButton();
  }
}

async function pollLocalImportJob(force = false) {
  if (!force && localImportJob?.status !== "running") return;
  try {
    const res = await fetch("/api/admin/ai/local-import/status");
    const payload = await res.json();
    if (!res.ok || !payload.success) return;
    renderLocalJob(payload.data?.job || null);
  } catch {}
}

async function loadLocalImport() {
  if (!window.showDirectoryPicker) {
    if (!localImportAccounts.length) {
      setLocalDirStatus("wait", "未连接");
      $("localDirInfo").textContent =
        "当前浏览器不支持记住目录，点击「读取预设目录」选择文件夹（仅本次有效）；建议使用 Chrome / Edge";
      $("localAccountList").innerHTML = `<div class="empty">点击「读取预设目录」选择本地数据文件夹</div>`;
      updateLocalExportHint();
      updateLocalExportButton();
    }
    await pollLocalImportJob(true);
    return;
  }
  try {
    let handle = localImportDirHandle;
    if (!handle) {
      handle = await getStoredDirHandle();
      if (handle) localImportDirHandle = handle;
    }
    if (!handle) {
      setLocalDirStatus("wait", "未连接");
      $("localDirInfo").textContent = "";
      $("localAccountList").innerHTML = `<div class="empty">尚未读取本地数据目录，点击「读取预设目录」开始</div>`;
      updateLocalExportHint();
      updateLocalExportButton();
      await pollLocalImportJob(true);
      return;
    }
    const perm = await ensureDirPermission(handle, false);
    if (perm !== "granted") {
      setLocalDirStatus("wait", "待授权");
      $("localDirInfo").textContent =
        "已记住数据目录，点击「读取预设目录」授权后读取";
      $("localAccountList").innerHTML = `<div class="empty">已记住数据目录，点击「读取预设目录」授权访问</div>`;
      updateLocalExportHint();
      updateLocalExportButton();
      await pollLocalImportJob(true);
      return;
    }
    await loadAccountsFromHandle(handle);
  } catch (err) {
    if (err?.name === "NotFoundError") {
      localImportDirHandle = null;
      localImportAccounts = [];
      localImportSelected = null;
      await deleteStoredDirHandle().catch(() => {});
      setLocalDirStatus("off", "目录失效");
      $("localDirInfo").textContent =
        "记住的目录已不可用，请重新点击「读取预设目录」选择";
      $("localAccountList").innerHTML = `<div class="empty">目录不可用，请重新选择</div>`;
      updateLocalExportHint();
      updateLocalExportButton();
      return;
    }
    toast(err?.message || "读取本地数据目录失败");
  }
}

async function pickLocalDir() {
  if (localImportScanning) return;
  if (!window.showDirectoryPicker) {
    const input = $("localFolderInput");
    input.value = "";
    input.click();
    return;
  }
  $("pickLocalDir").disabled = true;
  $("localDirInfo").textContent = "正在打开文件夹选择窗口…";
  try {
    let handle = localImportDirHandle;
    if (handle) {
      const perm = await ensureDirPermission(handle, true);
      if (perm !== "granted") {
        $("localDirInfo").textContent =
          "需要授权访问本地数据目录，请重新点击「读取预设目录」";
        toast("需要授权访问本地数据目录");
        return;
      }
    } else {
      handle = await window.showDirectoryPicker({
        id: "huiyan-data-dir",
        mode: "read",
      });
      await saveStoredDirHandle(handle);
    }
    await loadAccountsFromHandle(handle);
  } catch (err) {
    if (err?.name === "AbortError") {
      $("localDirInfo").textContent = "";
      return;
    }
    const message = err?.message || "读取本地数据目录失败";
    $("localDirInfo").textContent = `读取目录失败：${message}`;
    toast(message);
  } finally {
    $("pickLocalDir").disabled = false;
    updateLocalExportButton();
  }
}

async function startLocalImportExport() {
  if (!localImportSelected?.fileHandle && !localImportSelected?.file) {
    toast("请先选择账号文件");
    return;
  }
  if (localImportStarting || localImportJob?.status === "running") return;
  localImportStarting = true;
  updateLocalExportButton();
  $("localUploadHint").textContent = "上传中 0%";
  try {
    const file =
      localImportSelected.file || (await localImportSelected.fileHandle.getFile());
    const form = new FormData();
    form.append("file", file, localImportSelected.file || file.name);
    const xhr = new XMLHttpRequest();
    localUploadXhr = xhr;
    xhr.open("POST", "/api/admin/ai/local-import/export");
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
      $("localUploadHint").textContent =
        pct >= 100 ? "上传完成，正在解析…" : `上传中 ${pct}%`;
    };
    await new Promise((resolve) => {
      xhr.onload = () => {
        let payload = null;
        try {
          payload = JSON.parse(xhr.responseText);
        } catch {}
        $("localUploadHint").textContent = "";
        if (xhr.status < 200 || xhr.status >= 300 || !payload?.success) {
          toast(payload?.message || "上传失败");
          resolve();
          return;
        }
        renderLocalJob(payload.data?.job || null);
        toast("已开始解析导出");
        resolve();
      };
      xhr.onerror = () => {
        $("localUploadHint").textContent = "";
        toast("上传失败");
        resolve();
      };
      xhr.send(form);
    });
  } catch (err) {
    $("localUploadHint").textContent = "";
    toast(err?.message || "上传失败");
  } finally {
    localUploadXhr = null;
    localImportStarting = false;
    updateLocalExportButton();
  }
}

function renderLocalJob(job) {
  localImportJob = job || null;
  const card = $("localJobCard");
  if (!card) return;
  if (!job) {
    card.hidden = true;
    updateLocalExportButton();
    return;
  }
  card.hidden = false;
  const running = job.status === "running";
  const done = job.status === "done";
  const state = $("localJobState");
  state.className = `status${running ? " running" : done ? " on" : " off"}`;
  state.textContent = running
    ? ["starting", "reading", "parsing"].includes(job.phase)
      ? "解析中"
      : job.phase === "zipping"
        ? "打包中"
        : "导出中"
    : done
      ? "已完成"
      : "导出失败";

  $("localJobNum").textContent = `${job.notesDone || 0} / ${job.notesFound || 0}`;
  let pct = 0;
  if (done) {
    pct = 100;
  } else if (running && job.phase === "zipping") {
    pct = 100;
  } else if (running && job.notesFound) {
    if (job.mediaTotal) {
      pct = Math.round(
        ((job.mediaDone + job.mediaFailed) / job.mediaTotal) * 100,
      );
    } else {
      pct = Math.round((job.notesDone / job.notesFound) * 100);
    }
  }
  $("localJobBar").style.width = `${Math.max(0, Math.min(100, pct))}%`;

  const stats = [
    `<div class="stat">笔记<b>${job.notesDone || 0} / ${job.notesFound || 0}</b></div>`,
    `<div class="stat">媒体成功<b>${job.mediaDone || 0} / ${job.mediaTotal || 0}</b></div>`,
  ];
  if (job.mediaFailed) {
    stats.push(`<div class="stat">媒体失败<b>${job.mediaFailed}</b></div>`);
  }
  $("localJobStats").innerHTML = stats.join("");

  $("localJobCurrent").textContent =
    running && job.currentTitle ? `当前：${job.currentTitle}` : "";

  const msg = $("localJobMessage");
  if (done && job.downloadUrl) {
    msg.hidden = false;
    msg.innerHTML = `已生成：<b>${esc(job.artifactName || "")}</b>${
      job.artifactSize ? `（${localFmtSize(job.artifactSize)}）` : ""
    }<a class="local-download-btn" href="${esc(job.downloadUrl)}" download="${esc(
      job.artifactName || "",
    )}">下载 zip</a>`;
  } else if (job.message) {
    msg.hidden = false;
    msg.textContent = job.message;
  } else {
    msg.hidden = true;
    msg.innerHTML = "";
  }

  const errBox = $("localJobError");
  if (job.error) {
    errBox.hidden = false;
    errBox.textContent = `导出失败：${job.error}`;
  } else {
    errBox.hidden = true;
    errBox.textContent = "";
  }
  if (!running && !localImportStarting && !localUploadXhr) {
    $("localUploadHint").textContent = "";
  }
  updateLocalExportButton();
}

$("localAccountList").addEventListener("change", (e) => {
  const radio = e.target.closest('input[name="localAccount"]');
  if (!radio) return;
  const acc = localImportAccounts.find(
    (a) => localAccountKey(a) === radio.value,
  );
  if (!acc) return;
  localImportSelected = { ...acc, key: localAccountKey(acc) };
  document.querySelectorAll(".local-account").forEach((row) => {
    row.classList.toggle("selected", row.dataset.accountKey === radio.value);
  });
  updateLocalExportHint();
  updateLocalExportButton();
});
$("localFolderInput").addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (!files.length) return;
  await loadAccountsFromFiles(files);
});
$("pickLocalDir").addEventListener("click", pickLocalDir);
$("refreshLocalAccounts").addEventListener("click", loadLocalImport);
$("startLocalExport").addEventListener("click", startLocalImportExport);
$("copyPresetPath").addEventListener("click", () => copyText(PRESET_DATA_PATH));
