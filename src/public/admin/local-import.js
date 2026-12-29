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
let localUploadingKey = "";
let localManualBusy = false;

function loadLocalHelperState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_HELPER_STATE_KEY) || "{}");
    return {
      selectedKeys: Array.isArray(parsed.selectedKeys)
        ? parsed.selectedKeys.map(String)
        : [],
    };
  } catch {
    return { selectedKeys: [] };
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
  const running = localManualBusy || localImportJob?.status === "running";
  setLocalStatus("on", running ? "导入中" : "本地助手已连接");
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
  updateLocalImportButton();
}

function renderLocalAccounts() {
  const list = $("localAccountList");
  if (!list) return;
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
      const uploading = localUploadingKey === key;
      return `<label class="bot local-account${checked ? " selected" : ""}" data-account-key="${esc(key)}">
        <input type="checkbox" name="localAccount" value="${esc(key)}"${checked} />
        <div class="info">
          <div class="name">账号 ${esc(acc.account)} <span class="local-notes">笔记 ${Number(acc.notesCount) || 0} 条</span>${uploading ? `<span class="local-sync-pending">上传中</span>` : ""}</div>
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

function updateLocalExportHint() {
  const hint = $("localExportHint");
  if (!hint) return;
  if (!localAgentConnected) {
    hint.textContent = "请先启动本地小助手程序并刷新连接";
    return;
  }
  const selected = selectedLocalAccounts();
  if (!selected.length) {
    hint.textContent = "请勾选一个或多个需要导入的账号";
    return;
  }
  const names = selected.map((acc) => acc.account).join("、");
  hint.textContent = `已选择 ${selected.length} 个账号：${names}`;
}

function updateLocalImportButton() {
  const btn = $("startLocalImportBtn");
  if (!btn) return;
  const running = localManualBusy || localImportJob?.status === "running";
  btn.textContent = running ? "导入中…" : "开始导入";
  btn.disabled =
    !localAgentConnected ||
    !selectedLocalAccounts().length ||
    localImportScanning ||
    running;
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
  updateLocalImportButton();
}

function applyLocalAccounts(accounts) {
  localImportAccounts = accounts;
  const sig = localAccountsSignature(accounts);
  if (sig !== localImportAccountsSig) {
    localImportAccountsSig = sig;
    renderLocalAccounts();
  }
  updateLocalExportHint();
  updateLocalImportButton();
}

async function refreshLocalAgentAccounts(manual = false) {
  if (localImportScanning) return false;
  localImportScanning = true;
  updateLocalImportButton();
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
    updateLocalImportButton();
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

function uploadLocalAccount(acc, file, options) {
  return new Promise((resolve) => {
    if (!file) {
      resolve({ ok: false, message: "文件不存在" });
      return;
    }
    const form = new FormData();
    form.append("file", file, acc.file || file.name);
    form.append("priceTag", String(options.priceTag));
    form.append("windowMinutes", String(options.windowMinutes));
    const xhr = new XMLHttpRequest();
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
      let payload = null;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        // 非 JSON 响应按上传失败处理
      }
      if (xhr.status < 200 || xhr.status >= 300 || !payload?.success) {
        resolve({
          ok: false,
          message: payload?.message || "上传失败",
          busy: String(payload?.message || "").includes("已有导入任务"),
        });
        return;
      }
      $("localUploadHint").textContent = `账号 ${acc.account} 上传完成，正在解析…`;
      renderLocalJob(payload.data?.job || null);
      toast(`已上传 ${acc.account}，正在解码导入`);
      resolve({ ok: true, job: payload.data?.job || null });
    };
    xhr.onerror = () => {
      resolve({ ok: false, message: "网络错误" });
    };
    xhr.send(form);
  });
}

async function waitServerJobFinished() {
  for (;;) {
    const job = await readServerLocalJob();
    if (!job || job.status !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function startLocalImportManual() {
  if (localManualBusy) return;
  if (!localAgentConnected) {
    toast("请先启动本地小助手程序");
    return;
  }
  const selected = selectedLocalAccounts();
  if (!selected.length) {
    toast("请先勾选需要导入的账号");
    return;
  }
  const priceInput = document.querySelector(
    'input[name="localImportPriceTag"]:checked',
  );
  const priceTag = Number(priceInput?.value || 2);
  const windowMinutes = Number($("localImportMinutes")?.value);
  if (!Number.isFinite(windowMinutes) || windowMinutes <= 0) {
    toast("请输入有效的分钟数");
    return;
  }

  localManualBusy = true;
  updateLocalStatusBadge();
  updateLocalImportButton();
  let completed = 0;
  try {
    for (let i = 0; i < selected.length; i++) {
      const acc = selected[i];
      const key = localAccountKey(acc);
      $("localUploadHint").textContent = `正在读取账号 ${acc.account} 的 ISAR（${i + 1} / ${selected.length}）…`;
      localUploadingKey = key;
      renderLocalAccounts();

      let res;
      try {
        res = await localAgentFetch(
          `/file?folder=${encodeURIComponent(acc.folder)}&file=${encodeURIComponent(acc.file)}`,
        );
      } catch {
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
      const file = new File([blob], acc.file, {
        type: "application/octet-stream",
      });
      $("localUploadHint").textContent = `账号 ${acc.account} 正在上传…`;
      const result = await uploadLocalAccount(acc, file, {
        priceTag,
        windowMinutes,
      });
      localUploadingKey = "";
      renderLocalAccounts();
      if (!result?.ok) {
        throw new Error(result?.message || "上传失败");
      }
      const job = await waitServerJobFinished();
      if (!job) throw new Error("未获取到导入结果");
      if (job.status === "error") {
        throw new Error(job.error || "导入失败");
      }
      completed += 1;
      await loadLocalImportHistory();
      $("localUploadHint").textContent = `账号 ${acc.account} 导入完成`;
      toast(`账号 ${acc.account} 导入完成`);
    }
    $("localUploadHint").textContent = `已完成 ${completed} 个账号导入`;
    toast("导入完成");
  } catch (err) {
    if (err?.agentOffline) {
      applyDisconnected(err);
    }
    $("localUploadHint").textContent = `导入失败：${err?.message || "未知错误"}`;
    toast(err?.message || "导入失败");
    void loadLocalImportHistory();
  } finally {
    localManualBusy = false;
    localUploadingKey = "";
    renderLocalAccounts();
    updateLocalStatusBadge();
    updateLocalExportHint();
    updateLocalImportButton();
  }
}

const LOCAL_RUN_STATUS_LABEL = { success: "成功", failed: "失败" };
const LOCAL_RUN_STATUS_CLS = { success: "on", failed: "off" };

async function pollLocalImportJob(force = false) {
  if (!force && localImportJob?.status !== "running") return;
  try {
    const prevStatus = localImportJob?.status || "";
    const res = await fetch("/api/admin/ai/local-import/status");
    const payload = await res.json();
    if (!res.ok || !payload.success) return;
    const job = payload.data?.job || null;
    renderLocalJob(job);
    if (prevStatus === "running" && job && job.status !== "running") {
      void loadLocalImportHistory();
    }
  } catch {
    // 轮询失败时等待下次刷新
  }
}

function renderLocalImportRuns(history) {
  const list = Array.isArray(history) ? history : [];
  const box = $("localImportRuns");
  if (!box) return;
  if (!list.length) {
    box.innerHTML = `<div class="empty">暂无导入记录</div>`;
    return;
  }
  box.innerHTML = list
    .map((r) => {
      const status = r.status === "success" ? "success" : "failed";
      const regions = (Array.isArray(r.regions) ? r.regions : []).map((x) => {
        const name = String(x.city || x.province || "未知地区").trim();
        const count = Number(x.count) || 0;
        if (x.beforeDedupe !== undefined && x.beforeDedupe !== null) {
          return `${name} 去重前 ${Number(x.beforeDedupe) || 0} 条 / 去重后 ${count} 条`;
        }
        return `${name} ${count} 条`;
      });
      const tagLabel =
        r.priceTag === 1 ? "中圈" : r.priceTag === 2 ? "大圈" : "";
      const windowLabel =
        Number(r.windowMinutes) > 0 ? `最近 ${r.windowMinutes} 分钟` : "";
      const subParts = [
        `账号 ${r.account || r.file || "-"}`,
        tagLabel,
        windowLabel,
        `地区 ${regions.length ? regions.join("、") : "-"}`,
        `成功 ${Number(r.noteCount) || 0} 条`,
        `媒体 ${Number(r.mediaDone) || 0} / ${Number(r.mediaTotal) || 0}`,
        Number(r.mediaFailed) ? `媒体失败 ${r.mediaFailed}` : "",
        `耗时 ${fmtDuration(r.durationMs)}`,
      ].filter(Boolean);
      return `<div class="run-item">
        <div class="run-main">
          <div class="run-title">
            <span class="status ${LOCAL_RUN_STATUS_CLS[status]}"><span class="dot"></span>${esc(LOCAL_RUN_STATUS_LABEL[status])}</span>
            <span>${esc(fmtDateTime(r.finishedAt || r.startedAt))}</span>
          </div>
          <div class="run-sub">${esc(subParts.join(" · "))}${r.error ? ` · ${esc(r.error)}` : ""}</div>
        </div>
      </div>`;
    })
    .join("");
}

async function loadLocalImportHistory() {
  const box = $("localImportRuns");
  try {
    const res = await fetch("/api/admin/ai/local-import/history");
    const payload = await res.json();
    if (!res.ok || !payload.success) {
      throw new Error(payload.message || "加载失败");
    }
    renderLocalImportRuns(payload.data?.history || []);
  } catch (err) {
    if (box) {
      box.innerHTML = `<div class="empty">${esc(
        err?.message || "加载导入记录失败",
      )}</div>`;
    }
  }
}

async function loadLocalImport() {
  updateLocalStatusBadge();
  updateLocalExportHint();
  updateLocalImportButton();
  await refreshLocalAgentAccounts(false);
  await pollLocalImportJob(true);
  await loadLocalImportHistory();
}

function renderLocalJob(job) {
  localImportJob = job || null;
  const card = $("localJobCard");
  if (!card) return;
  if (!job) {
    card.hidden = true;
    updateLocalStatusBadge();
    updateLocalImportButton();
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

  const tagLabel = job.priceTag === 1 ? "中圈" : "大圈";
  const stats = [
    `<div class="stat">分类<b>${tagLabel}</b></div>`,
    `<div class="stat">时间<b>最近 ${Number(job.windowMinutes) || 0} 分钟</b></div>`,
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
  if (!running && !localManualBusy && !localUploadingKey) {
    $("localUploadHint").textContent = "";
  }
  updateLocalStatusBadge();
  updateLocalImportButton();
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
  updateLocalImportButton();
});
$("refreshLocalAccounts").addEventListener("click", async () => {
  await refreshLocalAgentAccounts(true);
});
$("startLocalImportBtn").addEventListener("click", startLocalImportManual);
if ($("refreshLocalImportRuns")) {
  $("refreshLocalImportRuns").addEventListener("click", loadLocalImportHistory);
}
if ($("copyPresetPath")) {
  $("copyPresetPath").addEventListener("click", () => copyText(PRESET_DATA_PATH));
}

void loadLocalImport();
