"use strict";
let localImportAccounts = [];
let localImportSelected = null;
let localImportJob = null;
let localImportStarting = false;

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

function updateLocalExportButton() {
  const btn = $("startLocalExport");
  if (!btn) return;
  btn.disabled =
    localImportStarting || localImportJob?.status === "running";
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
    ? job.phase === "reading" || job.phase === "parsing"
      ? "解析中"
      : "导出中"
    : done
      ? "已完成"
      : "导出失败";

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
  if (job.outputDir) {
    msg.hidden = false;
    msg.innerHTML = `输出目录：<b>${esc(job.outputDir)}</b>
      <button type="button" data-copy-out style="padding:3px 9px;font-size:12px;margin-left:8px">复制</button>`;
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
  updateLocalExportButton();
}

async function pollLocalImportJob(force = false) {
  if (!force && localImportJob && localImportJob.status !== "running") return;
  try {
    const res = await fetch("/api/admin/ai/local-import/status");
    const payload = await res.json();
    if (!res.ok || !payload.success) return;
    renderLocalJob(payload.data?.job || null);
  } catch {}
}

async function loadLocalImport() {
  const list = $("localAccountList");
  if (!localImportAccounts.length) {
    list.innerHTML = `<div class="empty">加载中…</div>`;
  }
  try {
    const res = await fetch("/api/admin/ai/local-import/accounts");
    const payload = await res.json();
    if (!res.ok || !payload.success) {
      throw new Error(payload.message || "读取账号目录失败");
    }
    const data = payload.data || {};
    localImportAccounts = Array.isArray(data.accounts) ? data.accounts : [];
    $("localDataHint").textContent = `读取目录：${data.rootPath || ""}`;
    $("localOutHint").textContent = `输出到桌面：${data.outputRoot || "桌面"}`;
    if (localImportSelected) {
      const stillExists = localImportAccounts.some(
        (a) => localAccountKey(a) === localImportSelected.key,
      );
      if (!stillExists) localImportSelected = null;
    }
    renderLocalAccounts();
    updateLocalExportButton();
    if (localImportSelected) {
      $("localExportHint").textContent = `已选择：${localImportSelected.account} / ${localImportSelected.file}`;
    } else {
      $("localExportHint").textContent =
        "选择账号对应的 .isar 文件后开始解析导出";
    }
  } catch (err) {
    localImportAccounts = [];
    list.innerHTML = `<div class="empty">${esc(err?.message || "读取账号目录失败")}</div>`;
    $("localDataHint").textContent = "读取汇言本地账号目录失败";
    $("localOutHint").textContent = "";
  }
  await pollLocalImportJob(true);
}

async function startLocalImportExport() {
  if (!localImportSelected) {
    toast("请先选择账号文件");
    return;
  }
  if (localImportStarting || localImportJob?.status === "running") return;
  localImportStarting = true;
  updateLocalExportButton();
  try {
    const res = await fetch("/api/admin/ai/local-import/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        folder: localImportSelected.folder,
        file: localImportSelected.file,
      }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) {
      throw new Error(payload.message || "启动导出失败");
    }
    renderLocalJob(payload.data?.job || null);
    toast("已开始导出");
  } catch (err) {
    toast(err?.message || "启动导出失败");
  } finally {
    localImportStarting = false;
    updateLocalExportButton();
  }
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
  $("localExportHint").textContent = `已选择：${acc.account} / ${acc.file}`;
});
$("refreshLocalAccounts").addEventListener("click", loadLocalImport);
$("startLocalExport").addEventListener("click", startLocalImportExport);
$("localJobCard").addEventListener("click", (e) => {
  if (e.target.closest("[data-copy-out]") && localImportJob?.outputDir) {
    copyText(localImportJob.outputDir);
  }
});
