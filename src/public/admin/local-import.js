"use strict";
const PRESET_DATA_PATH = "%APPDATA%\\com.huiyan.app\\v3\\data";
const LOCAL_AGENT_BASE = "http://127.0.0.1:17888";
const LOCAL_AGENT_TOKEN = "li_9f3c2a7e1b6d4f80a5c2e7d1b9f0436c";
const LOCAL_HELPER_STATE_KEY = "huiyanLocalHelper.v1";

let localImportAccounts = [];
let localImportAccountsSig = "";
let localImportSelectedKeys = new Set();
let localImportJob = null;
let localAgentConnected = false;
let localAgentInited = false;
let localImportScanning = false;
let localUploadXhr = null;
let localUploadingKey = "";
let localHelperBusy = false;
let localHelperAbort = null;
let localHelperRetryTimer = null;
let localAgentEvents = null;

function loadLocalHelperState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_HELPER_STATE_KEY) || "{}");
    return {
      running: Boolean(parsed.running),
      selectedKeys: Array.isArray(parsed.selectedKeys) ? parsed.selectedKeys.map(String) : [],
      fingerprints:
        parsed.fingerprints && typeof parsed.fingerprints === "object"
          ? parsed.fingerprints
          : {},
    };
  } catch {
    return { running: false, selectedKeys: [], fingerprints: {} };
  }
}

const localHelperState = loadLocalHelperState();
localImportSelectedKeys = new Set(localHelperState.selectedKeys);

function saveLocalHelperState() {
  localHelperState.selectedKeys = [...localImportSelectedKeys];
  try {
    localStorage.setItem(LOCAL_HELPER_STATE_KEY, JSON.stringify(localHelperState));
  } catch {
    // 本地存储不可用时仅保留内存状态
  }
}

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

function localFileFingerprint(acc) {
  return `${Number(acc.size) || 0}:${Number(acc.lastModified) || 0}`;
}

function localAccountsSignature(accounts) {
  return accounts
    .map((acc) => `${localAccountKey(acc)}:${acc.size}:${acc.lastModified}`)
    .join("|");
}

function normalizeAgentAccounts(accounts) {
  return (Array.isArray(accounts) ? accounts : []).map((acc) => ({
    ...acc,
    lastModified:
      Number(acc.lastModified) || Date.parse(acc.mtime || "") || 0,
  }));
}

async function localAgentFetch(pathname, options = {}) {
  return fetch(`${LOCAL_AGENT_BASE}${pathname}`, {
    cache: "no-store",
    ...options,
    headers: {
      "X-Local-Agent-Token": LOCAL_AGENT_TOKEN,
      ...(options.headers || {}),
    },
  });
}

async function localAgentJson(pathname, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res;
    try {
      res = await localAgentFetch(pathname, { signal: ctrl.signal });
    } catch (err) {
      const offline = new Error(
        err?.name === "AbortError"
          ? "连接本地小助手超时"
          : "无法连接本地小助手",
      );
      offline.agentOffline = true;
      throw offline;
    }
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload?.success) {
      const agentErr = new Error(
        payload?.message || `本地小助手返回 HTTP ${res.status}`,
      );
      agentErr.agentError = true;
      throw agentErr;
    }
    return payload.data;
  } finally {
    clearTimeout(timer);
  }
}

function setLocalStatus(state, text) {
  const el = $("localDirStatus");
  if (!el) return;
  el.className = `status${state === "on" ? " on" : state === "off" ? " off" : ""}`;
  el.textContent = text;
}

function updateLocalStatusBadge() {
  if (!localAgentConnected) {
    setLocalStatus(
      localAgentInited ? "off" : "wait",
      localAgentInited ? "未连接" : "连接中…",
    );
    return;
  }
  setLocalStatus("on", localHelperState.running ? "自动导入中" : "本地助手已连接");
}

function applyDisconnected(err) {
  localAgentConnected = false;
  localAgentInited = true;
  localImportAccounts = [];
  localImportAccountsSig = "";
  const help = $("localAgentHelp");
  if (help) help.hidden = false;
  const info = $("localDirInfo");
  if (info) {
    info.textContent = err?.message
      ? `本地小助手连接失败：${err.message}`
      : "本地小助手未连接";
  }
  const list = $("localAccountList");
  if (list) {
    list.innerHTML = `<div class="empty">本地小助手未运行，请先双击 start-local-import-agent.bat 启动</div>`;
  }
  updateLocalStatusBadge();
  updateLocalExportHint();
  updateLocalExportButton();
}

function renderLocalAccounts() {
  const list = $("localAccountList");
  if (!localAgentConnected) {
    list.innerHTML = `<div class="empty">本地小助手未运行，请先双击 start-local-import-agent.bat 启动</div>`;
    return;
  }
  if (!localImportAccounts.length) {
    list.innerHTML = `<div class="empty">该目录下没有可导入的 .isar 账号文件</div>`;
    return;
  }
  list.innerHTML = localImportAccounts
    .map((acc) => {
      const key = localAccountKey(acc);
      const checked = localImportSelectedKeys.has(key) ? " checked" : "";
      const fp = localFileFingerprint(acc);
      const hasRecord =
        localHelperState.fingerprints[key] !== undefined &&
        localHelperState.fingerprints[key] !== null &&
        localHelperState.fingerprints[key] !== "";
      const synced = hasRecord && localHelperState.fingerprints[key] === fp;
      const uploading = localUploadingKey === key;
      const syncText = uploading
        ? `<span class="local-sync-pending">上传中</span>`
        : synced
          ? `<span class="local-sync-ok">已同步</span>`
          : hasRecord
            ? `<span class="local-sync-pending">有更新</span>`
            : "";
      return `<label class="bot local-account${checked ? " selected" : ""}" data-account-key="${esc(key)}">
        <input type="checkbox" name="localAccount" value="${esc(key)}"${checked} />
        <div class="info">
          <div class="name">账号 ${esc(acc.account)} <span class="local-notes">笔记 ${Number(acc.notesCount) || 0} 条</span>${syncText}</div>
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

function selectedLocalAccounts() {
  return localImportAccounts.filter((acc) =>
    localImportSelectedKeys.has(localAccountKey(acc)),
  );
}

function hasPendingLocalUpload() {
  return localImportAccounts.some(
    (acc) =>
      localImportSelectedKeys.has(localAccountKey(acc)) &&
      localHelperState.fingerprints[localAccountKey(acc)] !==
        localFileFingerprint(acc),
  );
}

function clearLocalHelperRetry() {
  if (localHelperRetryTimer) {
    clearTimeout(localHelperRetryTimer);
    localHelperRetryTimer = null;
  }
}

function scheduleLocalHelperRetry(delayMs = 5000) {
  if (!localHelperState.running || localHelperRetryTimer) return;
  localHelperRetryTimer = setTimeout(() => {
    localHelperRetryTimer = null;
    void localHelperTick();
  }, delayMs);
}

function updateLocalExportHint() {
  const hint = $("localExportHint");
  if (!hint) return;
  if (!localAgentConnected) {
    hint.textContent = "请先启动本地小助手程序并刷新连接";
    return;
  }
  const selected = selectedLocalAccounts();
  if (!selected.length) {
    hint.textContent = "请勾选一个或多个需要自动导入的账号";
    return;
  }
  const names = selected.map((acc) => acc.account).join("、");
  hint.textContent = localHelperState.running
    ? `自动导入中：${names}`
    : `已选择 ${selected.length} 个账号：${names}`;
}

function updateLocalExportButton() {
  const btn = $("toggleLocalHelper");
  if (!btn) return;
  if (localHelperState.running) {
    btn.textContent = "停止自动导入";
    btn.classList.remove("gold");
    btn.classList.add("danger");
    btn.disabled = false;
    return;
  }
  btn.textContent = "启动自动导入";
  btn.classList.remove("danger");
  btn.classList.add("gold");
  btn.disabled =
    !localAgentConnected ||
    !selectedLocalAccounts().length ||
    localImportScanning;
}

function applyAgentSnapshot(data) {
  const accounts = normalizeAgentAccounts(data?.accounts);
  localAgentConnected = true;
  localAgentInited = true;
  const help = $("localAgentHelp");
  if (help) help.hidden = true;
  const info = $("localDirInfo");
  if (info) {
    info.textContent = `读取目录：${data?.rootPath || PRESET_DATA_PATH}，共 ${accounts.length} 个账号 ISAR`;
  }
  applyLocalAccounts(accounts);
  updateLocalStatusBadge();
  if (localHelperState.running) void localHelperTick();
}

function applyAgentDirectoryError(message) {
  localAgentConnected = true;
  localAgentInited = true;
  const help = $("localAgentHelp");
  if (help) help.hidden = true;
  const info = $("localDirInfo");
  if (info) info.textContent = `读取本地目录失败：${message}`;
  localImportAccounts = [];
  localImportAccountsSig = "";
  const list = $("localAccountList");
  if (list) {
    list.innerHTML = `<div class="empty">读取本地目录失败，请检查汇言本地数据目录</div>`;
  }
  updateLocalStatusBadge();
  updateLocalExportHint();
  updateLocalExportButton();
}

function handleAgentPayload(payload) {
  if (!payload?.success) {
    applyAgentDirectoryError(payload?.message || "读取本地目录失败");
    return;
  }
  applyAgentSnapshot(payload.data);
}

function connectLocalAgentEvents() {
  if (localAgentEvents) return;
  const es = new EventSource(
    `${LOCAL_AGENT_BASE}/events?token=${encodeURIComponent(LOCAL_AGENT_TOKEN)}`,
  );
  localAgentEvents = es;
  es.addEventListener("snapshot", (event) => {
    let payload = null;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    handleAgentPayload(payload);
  });
  es.onopen = () => {
    if (!localAgentConnected) void refreshLocalAgentAccounts(false);
  };
  es.onerror = () => {
    if (localAgentConnected) {
      applyDisconnected(new Error("与本地小助手的连接已断开"));
    }
  };
}

function applyLocalAccounts(accounts) {
  localImportAccounts = accounts;
  const sig = localAccountsSignature(accounts);
  if (sig !== localImportAccountsSig) {
    localImportAccountsSig = sig;
    renderLocalAccounts();
  }
  updateLocalExportHint();
  updateLocalExportButton();
}

async function refreshLocalAgentAccounts(manual = false) {
  if (localImportScanning) return false;
  localImportScanning = true;
  updateLocalExportButton();
  try {
    const data = await localAgentJson(
      `/accounts${manual ? "?refresh=1" : ""}`,
      6000,
    );
    applyAgentSnapshot(data);
    return true;
  } catch (err) {
    if (err?.agentError) {
      applyAgentDirectoryError(err.message);
    } else {
      applyDisconnected(err);
    }
    if (manual) toast(err?.message || "读取本地目录失败");
    return false;
  } finally {
    localImportScanning = false;
    updateLocalExportButton();
  }
}

async function readServerLocalJob() {
  try {
    const res = await fetch("/api/admin/ai/local-import/status");
    const payload = await res.json();
    if (!res.ok || !payload.success) return null;
    const job = payload.data?.job || null;
    renderLocalJob(job);
    return job;
  } catch {
    return null;
  }
}

function uploadLocalAccount(acc, file) {
  return new Promise((resolve) => {
    if (!file) {
      resolve({ ok: false, message: "文件不存在" });
      return;
    }
    const form = new FormData();
    form.append("file", file, acc.file || file.name);
    const xhr = new XMLHttpRequest();
    localUploadXhr = xhr;
    localUploadingKey = localAccountKey(acc);
    renderLocalAccounts();
    xhr.open("POST", "/api/admin/ai/local-import/import");
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
      $("localUploadHint").textContent =
        pct >= 100
          ? `账号 ${acc.account} 上传完成，正在解析…`
          : `账号 ${acc.account} 上传中 ${pct}%`;
    };
    xhr.onload = () => {
      localUploadXhr = null;
      let payload = null;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        // 非 JSON 响应按上传失败处理
      }
      if (xhr.status < 200 || xhr.status >= 300 || !payload?.success) {
        const message = payload?.message || "上传失败";
        resolve({
          ok: false,
          message,
          busy: message.includes("已有导入任务"),
        });
        return;
      }
      $("localUploadHint").textContent = `账号 ${acc.account} 上传完成，正在解析…`;
      renderLocalJob(payload.data?.job || null);
      toast(`已自动上传 ${acc.account}，正在解码导入`);
      resolve({ ok: true, job: payload.data?.job || null });
    };
    xhr.onerror = () => {
      localUploadXhr = null;
      resolve({ ok: false, message: "网络错误" });
    };
    xhr.onabort = () => {
      localUploadXhr = null;
      resolve({ ok: false, ignored: true });
    };
    xhr.send(form);
  });
}

async function localHelperTick() {
  if (!localHelperState.running || localHelperBusy || !localAgentConnected) {
    return;
  }
  localHelperBusy = true;
  clearLocalHelperRetry();
  try {
    const pending = localImportAccounts.find(
      (acc) =>
        localImportSelectedKeys.has(localAccountKey(acc)) &&
        localHelperState.fingerprints[localAccountKey(acc)] !==
          localFileFingerprint(acc),
    );
    if (!pending) return;

    const job = await readServerLocalJob();
    if (job && job.status === "running") {
      scheduleLocalHelperRetry();
      return;
    }
    if (!localHelperState.running) return;

    const key = localAccountKey(pending);
    const fp = localFileFingerprint(pending);
    $("localUploadHint").textContent = `账号 ${pending.account} 有更新，正在读取 ISAR…`;

    const ctrl = new AbortController();
    localHelperAbort = ctrl;
    let res;
    try {
      res = await localAgentFetch(
        `/file?folder=${encodeURIComponent(pending.folder)}&file=${encodeURIComponent(pending.file)}`,
        { signal: ctrl.signal },
      );
    } catch (err) {
      if (err?.name === "AbortError") {
        if (!localHelperState.running) {
          $("localUploadHint").textContent = "";
          return;
        }
        throw err;
      }
      const offline = new Error("无法连接本地小助手");
      offline.agentOffline = true;
      throw offline;
    }
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const payload = await res.json();
        if (payload?.message) message = payload.message;
      } catch {
        // 使用状态码提示
      }
      throw new Error(`读取 ISAR 失败：${message}`);
    }
    const blob = await res.blob();
    localHelperAbort = null;
    if (!localHelperState.running) {
      $("localUploadHint").textContent = "";
      return;
    }

    const file = new File([blob], pending.file, {
      type: "application/octet-stream",
    });
    $("localUploadHint").textContent = `账号 ${pending.account} 已读取，正在上传…`;
    const result = await uploadLocalAccount(pending, file);
    if (!localHelperState.running && result?.ignored) {
      $("localUploadHint").textContent = "";
      return;
    }
    if (result?.ok) {
      localHelperState.fingerprints[key] = fp;
      saveLocalHelperState();
      localUploadingKey = "";
      localImportAccountsSig = "";
      renderLocalAccounts();
      updateLocalExportHint();
    } else if (result?.busy) {
      $("localUploadHint").textContent = "已有导入任务进行中，等待完成后继续…";
    } else if (!result?.ignored) {
      $("localUploadHint").textContent = `账号 ${pending.account} 上传失败：${
        result?.message || "未知错误"
      }，稍后重试`;
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      if (!localHelperState.running) {
        $("localUploadHint").textContent = "";
      }
    } else if (err?.agentOffline) {
      applyDisconnected(err);
    } else {
      $("localUploadHint").textContent = `自动检查失败：${err?.message || "未知错误"}`;
    }
  } finally {
    localHelperAbort = null;
    if (localUploadingKey) {
      localUploadingKey = "";
      renderLocalAccounts();
    }
    localHelperBusy = false;
    updateLocalExportButton();
    if (localHelperState.running && hasPendingLocalUpload()) {
      scheduleLocalHelperRetry();
    }
  }
}

function toggleLocalHelper() {
  if (localHelperState.running) {
    localHelperState.running = false;
    saveLocalHelperState();
    clearLocalHelperRetry();
    if (localHelperAbort) {
      try {
        localHelperAbort.abort();
      } catch {
        // 忽略中止异常
      }
    }
    if (localUploadXhr) {
      try {
        localUploadXhr.abort();
      } catch {
        // 忽略中止异常
      }
    }
    $("localUploadHint").textContent = "";
    updateLocalStatusBadge();
    updateLocalExportHint();
    updateLocalExportButton();
    toast("已停止自动导入");
    return;
  }
  if (!localAgentConnected) {
    toast("请先启动本地小助手程序");
    return;
  }
  if (!selectedLocalAccounts().length) {
    toast("请先勾选需要自动导入的账号");
    return;
  }
  localHelperState.running = true;
  saveLocalHelperState();
  updateLocalStatusBadge();
  updateLocalExportHint();
  updateLocalExportButton();
  clearLocalHelperRetry();
  void localHelperTick();
  toast("已启动自动导入，将自动检查已勾选 ISAR 的更新");
}

async function pollLocalImportJob(force = false) {
  if (!force && localImportJob?.status !== "running") return;
  try {
    const res = await fetch("/api/admin/ai/local-import/status");
    const payload = await res.json();
    if (!res.ok || !payload.success) return;
    renderLocalJob(payload.data?.job || null);
  } catch {
    // 轮询失败时等待下次刷新
  }
}

async function loadLocalImport() {
  updateLocalStatusBadge();
  updateLocalExportHint();
  updateLocalExportButton();
  connectLocalAgentEvents();
  await refreshLocalAgentAccounts(false);
  await pollLocalImportJob(true);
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
      : "导入中"
    : done
      ? "已完成"
      : "导入失败";

  $("localJobNum").textContent = `${job.notesDone || 0} / ${job.notesFound || 0}`;
  let pct = 0;
  if (done) {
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
    `<div class="stat">已导入笔记<b>${job.notesDone || 0} / ${job.notesFound || 0}</b></div>`,
    `<div class="stat">媒体成功<b>${job.mediaDone || 0} / ${job.mediaTotal || 0}</b></div>`,
  ];
  if (job.mediaFailed) {
    stats.push(`<div class="stat">媒体失败<b>${job.mediaFailed}</b></div>`);
  }
  $("localJobStats").innerHTML = stats.join("");

  $("localJobCurrent").textContent =
    running && job.currentTitle ? `当前：${job.currentTitle}` : "";

  const msg = $("localJobMessage");
  if (job.message) {
    msg.hidden = false;
    msg.textContent = job.message;
  } else {
    msg.hidden = true;
    msg.textContent = "";
  }

  const errBox = $("localJobError");
  if (job.error) {
    errBox.hidden = false;
    errBox.textContent = `导入失败：${job.error}`;
  } else {
    errBox.hidden = true;
    errBox.textContent = "";
  }
  if (!running && !localUploadXhr && !localUploadingKey) {
    $("localUploadHint").textContent = "";
  }
  updateLocalExportButton();
}

$("localAccountList").addEventListener("change", (e) => {
  const cb = e.target.closest('input[name="localAccount"]');
  if (!cb) return;
  const key = cb.value;
  if (cb.checked) localImportSelectedKeys.add(key);
  else localImportSelectedKeys.delete(key);
  saveLocalHelperState();
  document.querySelectorAll(".local-account").forEach((row) => {
    row.classList.toggle(
      "selected",
      localImportSelectedKeys.has(row.dataset.accountKey || ""),
    );
  });
  updateLocalExportHint();
  updateLocalExportButton();
  if (localHelperState.running && cb.checked) void localHelperTick();
});
$("refreshLocalAccounts").addEventListener("click", async () => {
  await refreshLocalAgentAccounts(true);
});
$("toggleLocalHelper").addEventListener("click", toggleLocalHelper);
if ($("copyPresetPath")) {
  $("copyPresetPath").addEventListener("click", () => copyText(PRESET_DATA_PATH));
}

void loadLocalImport();
