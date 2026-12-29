"use strict";
const MC_STATUS_LABEL = { running: "压缩中", success: "已完成", failed: "失败" };
const MC_STATUS_CLS = { running: "running", success: "on", failed: "off" };

function fmtBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function setMcBadge(el, status) {
  const st = status || "";
  el.className = "status " + (MC_STATUS_CLS[st] || "");
  el.innerHTML = `<span class="dot"></span>${esc(MC_STATUS_LABEL[st] || "暂无任务")}`;
}

function renderMcRuns(history) {
  const list = Array.isArray(history) ? history : [];
  if (!list.length) {
    $("mcRuns").innerHTML = `<div class="empty">暂无任务记录</div>`;
    return;
  }
  $("mcRuns").innerHTML = list
    .map((r) => {
      const total = Number(r.total) || 0;
      const current = Number(r.current) || 0;
      const label = MC_STATUS_LABEL[r.status] || r.status;
      const pct = r.status === "success"
        ? "100%"
        : total > 0
          ? `${Math.min(100, Math.round((current / total) * 100))}%`
          : "-";
      const subParts = [
        `本轮新增 ${total}`,
        `压缩 ${r.compressed ?? 0}`,
        `跳过 ${r.skipped ?? 0}（已达标/无需压缩）`,
        r.failed ? `失败 ${r.failed}` : "",
        `节省 ${fmtBytes(r.savedBytes)}`,
        `耗时 ${fmtDuration(r.durationMs ?? r.elapsedMs)}`,
      ].filter(Boolean);
      return `<div class="run-item">
        <div class="run-main">
          <div class="run-title">
            <span class="status ${MC_STATUS_CLS[r.status] || ""}"><span class="dot"></span>${esc(label)}</span>
            <span>${esc(fmtDateTime(r.startedAt))}</span>
          </div>
          <div class="run-sub">${esc(subParts.join(" · "))}${r.error ? ` · ${esc(r.error)}` : ""}</div>
        </div>
        <div class="run-right">
          <span>${esc(pct)}</span>
          ${
            r.status === "running" || r.status === "failed"
              ? `<button type="button" class="mc-retry" data-mc-retry="${esc(r.id)}" style="margin-left:8px;padding:3px 8px;font-size:12px">重试</button>`
              : ""
          }
        </div>
      </div>`;
    })
    .join("");
}

function renderMediaCompress(data) {
  const totals = data.totals || {};
  $("mcTotals").innerHTML = [
    `<span class="stat">已压缩文件<b>${totals.compressedFiles ?? 0}</b></span>`,
    `<span class="stat">跳过（已达标）<b>${totals.skippedFiles ?? 0}</b></span>`,
    `<span class="stat">失败<b>${totals.failedFiles ?? 0}</b></span>`,
    `<span class="stat">累计节省<b>${esc(fmtBytes(totals.savedBytes))}</b></span>`,
  ].join("");

  renderMcRuns(data.history || []);

  const task = data.currentRun || data.lastRun || null;
  if (!task) {
    setMcBadge($("mcBadge"), "");
    setMcBadge($("mcTaskState"), "");
    $("mcBar").style.width = "0%";
    $("mcProgressNum").textContent = "0 / 0";
    $("mcStats").innerHTML = "";
    $("mcTaskHint").textContent = "暂无压缩任务，同步或本地导入有新文件时自动压缩";
    $("mcError").hidden = true;
    return;
  }

  setMcBadge($("mcBadge"), task.status);
  setMcBadge($("mcTaskState"), task.status);

  const total = Number(task.total) || 0;
  const current = Number(task.current) || 0;
  const percent = task.status === "success"
    ? 100
    : total > 0
      ? Math.min(100, Math.max(0, Math.round((current / total) * 100)))
      : 0;
  $("mcBar").style.width = `${percent}%`;
  $("mcProgressNum").textContent = total > 0
    ? `${current} / ${total}`
    : `${current} / …`;

  const statParts = [
    `<span class="stat">本轮新增媒体<b>${total}</b></span>`,
    `<span class="stat">已压缩<b>${task.compressed ?? 0}</b></span>`,
    `<span class="stat">跳过（已达标/无需压缩）<b>${task.skipped ?? 0}</b></span>`,
    `<span class="stat">失败<b>${task.failed ?? 0}</b></span>`,
    `<span class="stat">本轮节省<b>${esc(fmtBytes(task.savedBytes))}</b></span>`,
    `<span class="stat">触发<b>${task.trigger === "schedule" ? "定时" : "入库触发"}</b></span>`,
  ];
  if (task.status === "running") {
    statParts.push(`<span class="stat">已耗时<b>${esc(fmtDuration(task.elapsedMs))}</b></span>`);
  } else if (task.startedAt) {
    statParts.push(`<span class="stat">耗时<b>${esc(fmtDuration(task.durationMs ?? task.elapsedMs))}</b></span>`);
  }
  $("mcStats").innerHTML = statParts.join("");

  let hint = "";
  if (task.status === "running") {
    hint = "只处理本轮新增的媒体文件，不会重新扫描历史文件；已达标（图片最长边≤1080 且 ≤500KB，视频≤720P 且 ≤20MB）的文件会跳过。";
  } else if (task.status === "success") {
    hint = `本轮完成：处理新增媒体 ${total} 个，压缩 ${task.compressed ?? 0} 个，跳过 ${task.skipped ?? 0} 个（已达标或无需压缩），失败 ${task.failed ?? 0} 个，节省 ${fmtBytes(task.savedBytes)}。`;
  } else if (task.status === "failed") {
    hint = "任务失败，已处理的数据不受影响；下次入库触发后会继续处理。";
  }
  $("mcTaskHint").textContent = hint;

  const errBox = $("mcError");
  if (task.error) {
    errBox.hidden = false;
    errBox.textContent = `错误：${task.error}`;
  } else {
    errBox.hidden = true;
    errBox.textContent = "";
  }
}

async function loadMediaCompress() {
  try {
    const res = await fetch("/api/admin/ai/media-compress");
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    renderMediaCompress(payload.data);
  } catch (err) {
    $("mcTaskHint").textContent = err?.message || "加载媒体压缩状态失败";
  }
}

$("refreshMediaCompress").addEventListener("click", loadMediaCompress);

$("mcRuns").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-mc-retry]");
  if (!btn) return;
  const id = btn.getAttribute("data-mc-retry");
  btn.disabled = true;
  btn.textContent = "重试中…";
  try {
    const res = await fetch(
      `/api/admin/ai/media-compress/runs/${encodeURIComponent(id)}/retry`,
      { method: "POST" },
    );
    const payload = await res.json();
    if (!res.ok || !payload.success) {
      throw new Error(payload.message || "重试失败");
    }
  } catch (err) {
    alert(err?.message || "重试失败");
  }
  await loadMediaCompress();
});
