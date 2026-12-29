"use strict";
let syncDirty = false;
let accountDirty = false;
const SYNC_STATUS_LABEL = { running: "同步中", success: "已完成", failed: "失败", stopped: "已停止" };
const SYNC_STATUS_CLS = { running: "running", success: "on", failed: "off", stopped: "" };

function fmtDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return "-";
  const s = Math.max(0, Math.round(Number(ms) / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m} 分 ${r} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 小时 ${m % 60} 分`;
}

function fmtDateTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "-";
  return d.toLocaleString("zh-CN", { hour12: false });
}

function fmtSyncClock(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "-";
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${hm}`;
}

function setSyncBadge(el, status) {
  const st = status || "";
  el.className = "status " + (SYNC_STATUS_CLS[st] || "");
  el.innerHTML = `<span class="dot"></span>${esc(SYNC_STATUS_LABEL[st] || "暂无任务")}`;
}

function renderSyncRuns(history) {
  const list = Array.isArray(history) ? history : [];
  if (!list.length) {
    $("syncRuns").innerHTML = `<div class="empty">暂无任务记录</div>`;
    return;
  }
  $("syncRuns").innerHTML = list
    .map((r) => {
      const total = Number(r.total) || 0;
      const current = Number(r.current) || 0;
      const prog = total > 0 ? `${current} / ${total}` : `${current}`;
      const label = SYNC_STATUS_LABEL[r.status] || r.status;
      const pct = total > 0
        ? `${Math.min(100, Math.round((current / total) * 100))}%`
        : (r.status === "success" ? "100%" : "-");
      const net = (Number(r.created) || 0) - (Number(r.removed) || 0);
      const subParts = [
        `进度 ${prog}`,
        `保存 ${r.saved ?? 0}`,
        `新增 ${r.created ?? 0}`,
        `更新 ${r.updated ?? 0}`,
        r.removed ? `清理 ${r.removed}` : "",
        `净增 ${net >= 0 ? "+" : ""}${net}`,
        `耗时 ${fmtDuration(r.durationMs ?? r.elapsedMs)}`,
      ].filter(Boolean);
      return `<div class="run-item">
        <div class="run-main">
          <div class="run-title">
            <span class="status ${SYNC_STATUS_CLS[r.status] || ""}"><span class="dot"></span>${esc(label)}</span>
            <span>${esc(fmtDateTime(r.startedAt))}</span>
          </div>
          <div class="run-sub">${esc(subParts.join(" · "))}${r.error ? ` · ${esc(r.error)}` : ""}</div>
        </div>
        <div class="run-right">
          <span>${esc(pct)}</span>
          ${r.status === "failed" ? `<button type="button" class="run-retry" data-action="retry-run" data-id="${esc(r.id)}">重试</button>` : ""}
          <button type="button" class="danger run-del" data-action="delete-run" data-id="${esc(r.id)}" ${r.status === "running" ? 'disabled title="运行中的任务需先停止"' : ""}>删除</button>
        </div>
      </div>`;
    })
    .join("");
}

function renderSync(data) {
  const cfg = data.config || {};
  if (!syncDirty) {
    $("syncEnabled").checked = cfg.enabled !== false;
    $("syncDailyTime").value = cfg.dailyTime || "03:00";
    $("syncBatchSize").value = cfg.batchSize ?? 20;
    $("syncIntervalSec").value = Math.max(3, Math.round((Number(cfg.intervalMs) || 3000) / 1000));
    const selectedTags = new Set((Array.isArray(cfg.priceTags) ? cfg.priceTags : [2]).map(Number));
    $("syncPriceTags").querySelectorAll("input[type=checkbox]").forEach((cb) => {
      cb.checked = selectedTags.has(Number(cb.value));
    });
  }
  $("syncConfigHint").textContent = cfg.updatedAt
    ? `上次保存：${fmtTime(cfg.updatedAt)}`
    : "使用默认设置，保存后生效";

  const acct = data.huiyanAccount || {};
  if (!accountDirty) {
    $("syncHuiyanUsername").value = acct.username || "";
    $("syncHuiyanPassword").value = "";
  }
  const acctHint = $("syncHuiyanHint");
  const acctBase = "定时爬取任务调用汇言接口登录时使用该账号；密码变更后在此修改并保存即可，保存后下次登录立即生效。";
  if (acct.source === "db") {
    acctHint.textContent = `当前使用后台配置的汇言账号（密码已保存，留空则保持原密码）。${acctBase}`;
    $("syncHuiyanPassword").placeholder = "留空则保持原密码";
  } else if (acct.source === "env") {
    acctHint.textContent = `当前使用 .env 中的汇言账号；在此保存后将优先使用后台配置。${acctBase}`;
    $("syncHuiyanPassword").placeholder = "请输入汇言密码";
  } else {
    acctHint.textContent = `当前未配置汇言账号，请填写账号和密码后保存。${acctBase}`;
    $("syncHuiyanPassword").placeholder = "请输入汇言密码";
  }

  const running = Boolean(data.running);
  const task = data.currentRun || data.lastRun || null;
  $("stopSync").hidden = !running;

  renderSyncRuns(data.history || []);

  if (!task) {
    setSyncBadge($("syncBadge"), "");
    setSyncBadge($("syncTaskState"), "");
    $("syncBar").style.width = "0%";
    $("syncProgressNum").textContent = "0 / 0";
    $("syncStats").innerHTML = "";
    $("syncTaskHint").textContent = "暂无同步任务，等待每日定时执行";
    $("syncError").hidden = true;
    return;
  }

  setSyncBadge($("syncBadge"), task.status);
  setSyncBadge($("syncTaskState"), task.status);

  const total = Number(task.total) || 0;
  const current = Number(task.current) || 0;
  const percent = task.status === "success"
    ? 100
    : total > 0
      ? Math.min(100, Math.max(0, Math.round((current / total) * 100)))
      : 0;
  $("syncBar").style.width = `${percent}%`;
  $("syncProgressNum").textContent = total > 0
    ? `${current} / ${total}`
    : `${current} / …`;

  const statParts = [];
  statParts.push(`<span class="stat">已保存<b>${task.saved ?? 0}</b></span>`);
  statParts.push(`<span class="stat">新增<b>${task.created ?? 0}</b></span>`);
  statParts.push(`<span class="stat">更新<b>${task.updated ?? 0}</b></span>`);
  statParts.push(`<span class="stat">批次<b>${task.batches ?? 0}</b></span>`);
  if (Number(task.page) > 0) {
    statParts.push(`<span class="stat">当前页<b>${task.page}${task.totalPages ? ` / ${task.totalPages}` : ""}</b></span>`);
  }
  if (Number(task.removed) > 0) {
    statParts.push(`<span class="stat">清理旧数据<b>${task.removed}</b></span>`);
  }
  if (Number(task.skipped) > 0) {
    statParts.push(`<span class="stat">跳过未选分类/异常<b>${task.skipped}</b></span>`);
  }
  statParts.push(`<span class="stat">触发<b>${task.trigger === "schedule" ? "定时" : "手动"}</b></span>`);
  if (task.status === "running") {
    statParts.push(`<span class="stat">已耗时<b>${esc(fmtDuration(task.elapsedMs))}</b></span>`);
    if (task.remainingMs !== null && task.remainingMs !== undefined) {
      statParts.push(`<span class="stat">预计剩余<b>${esc(fmtDuration(task.remainingMs))}</b></span>`);
    }
    if (task.estimatedEndAt) {
      statParts.push(`<span class="stat">预计完成<b>${esc(fmtSyncClock(task.estimatedEndAt))}</b></span>`);
    }
  } else if (task.startedAt) {
    statParts.push(`<span class="stat">耗时<b>${esc(fmtDuration(task.durationMs ?? task.elapsedMs))}</b></span>`);
    if (task.finishedAt) {
      statParts.push(`<span class="stat">完成于<b>${esc(fmtDateTime(task.finishedAt))}</b></span>`);
    }
  }
  $("syncStats").innerHTML = statParts.join("");

  let hint = "";
  if (task.status === "running") {
    hint = total > 0
      ? `正在分批抓取并保存，平台返回总数 ${total}；实际抓取数可能少于该数值，完成后会按实际结果更新进度。`
      : "正在连接平台获取任务信息…";
  } else if (task.status === "success") {
    hint = `同步完成，共抓取 ${current} 条，保存 ${task.saved ?? 0} 条（新增 ${task.created ?? 0}、更新 ${task.updated ?? 0}）${Number(task.removed) > 0 ? `，清理下架数据 ${task.removed} 条` : ""}。`;
  } else if (task.status === "stopped") {
    hint = `任务已停止，已保存 ${task.saved ?? 0} 条，已保存的数据不受影响。`;
  } else if (task.status === "failed") {
    hint = `任务失败，已保存的数据不受影响；可在下方失败记录中点击重试，从失败时的进度继续。`;
  }
  $("syncTaskHint").textContent = hint;

  const errBox = $("syncError");
  if (task.error) {
    errBox.hidden = false;
    errBox.textContent = `错误：${task.error}`;
  } else {
    errBox.hidden = true;
    errBox.textContent = "";
  }
}

async function loadSync() {
  try {
    const res = await fetch("/api/admin/ai/sync");
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    renderSync(payload.data);
  } catch (err) {
    $("syncTaskHint").textContent = err?.message || "加载同步状态失败";
  }
}

async function saveSyncSetting() {
  const dailyTime = $("syncDailyTime").value.trim();
  const batchSize = Number($("syncBatchSize").value);
  const intervalSec = Number($("syncIntervalSec").value);
  const priceTags = [...$("syncPriceTags").querySelectorAll("input[type=checkbox]")]
    .filter((cb) => cb.checked)
    .map((cb) => Number(cb.value));
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyTime)) {
    toast("请选择每天开始时间");
    return;
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    toast("每批条数需为 1-50 的整数");
    return;
  }
  if (!Number.isInteger(intervalSec) || intervalSec < 3 || intervalSec > 60) {
    toast("批次间隔需为 3-60 秒的整数");
    return;
  }
  if (!priceTags.length) {
    toast("请至少选择一个同步分类");
    return;
  }
  const btn = $("saveSync");
  btn.disabled = true;
  try {
    const res = await fetch("/api/admin/ai/sync/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled: $("syncEnabled").checked,
        dailyTime,
        batchSize,
        intervalMs: intervalSec * 1000,
        priceTags,
      }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "保存失败");
    syncDirty = false;
    toast("同步设置已保存");
    await loadSync();
  } catch (err) {
    toast(err?.message || "保存失败");
  } finally {
    btn.disabled = false;
  }
}

async function saveHuiyanAccount() {
  const username = $("syncHuiyanUsername").value.trim();
  const password = $("syncHuiyanPassword").value;
  if (!username) {
    toast("请输入汇言账号");
    $("syncHuiyanUsername").focus();
    return;
  }
  const btn = $("saveHuiyanAccount");
  btn.disabled = true;
  try {
    const body = { username };
    if (password.trim()) body.password = password;
    const res = await fetch("/api/admin/ai/sync/huiyan-account", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "保存失败");
    accountDirty = false;
    $("syncHuiyanPassword").value = "";
    toast("汇言账号已保存");
    await loadSync();
  } catch (err) {
    toast(err?.message || "保存失败");
  } finally {
    btn.disabled = false;
  }
}

async function stopSyncTask() {
  if (!confirm("确定停止当前同步任务吗？已保存的数据不受影响。")) return;
  const btn = $("stopSync");
  btn.disabled = true;
  try {
    const res = await fetch("/api/admin/ai/sync/stop", { method: "POST" });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "停止失败");
    toast(payload.message || "已请求停止");
    await loadSync();
  } catch (err) {
    toast(err?.message || "停止失败");
  } finally {
    btn.disabled = false;
  }
}

async function retrySyncRun(id, btn) {
  if (!id) return;
  if (!confirm("确定从失败时的进度继续重试该任务吗？已保存的数据不受影响。")) return;
  btn.disabled = true;
  try {
    const res = await fetch(`/api/admin/ai/sync/runs/${encodeURIComponent(id)}/retry`, {
      method: "POST",
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "重试失败");
    toast(payload.message || "已开始重试");
    await loadSync();
  } catch (err) {
    toast(err?.message || "重试失败");
    btn.disabled = false;
  }
}

async function deleteSyncRun(id, btn) {
  if (!id) return;
  if (!confirm("确定删除这条任务记录吗？")) return;
  btn.disabled = true;
  try {
    const res = await fetch(`/api/admin/ai/sync/runs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "删除失败");
    toast(payload.message || "任务记录已删除");
    await loadSync();
  } catch (err) {
    toast(err?.message || "删除失败");
    btn.disabled = false;
  }
}

$("refreshSync").addEventListener("click", loadSync);
$("saveSync").addEventListener("click", saveSyncSetting);
$("saveHuiyanAccount").addEventListener("click", saveHuiyanAccount);
["syncHuiyanUsername", "syncHuiyanPassword"].forEach((id) => {
  $(id).addEventListener("input", () => { accountDirty = true; });
});
$("stopSync").addEventListener("click", stopSyncTask);
$("syncRuns").addEventListener("click", (e) => {
  const retryBtn = e.target.closest('button[data-action="retry-run"]');
  if (retryBtn && !retryBtn.disabled) {
    retrySyncRun(retryBtn.dataset.id || "", retryBtn);
    return;
  }
  const btn = e.target.closest('button[data-action="delete-run"]');
  if (!btn || btn.disabled) return;
  deleteSyncRun(btn.dataset.id || "", btn);
});
["syncEnabled", "syncDailyTime", "syncBatchSize", "syncIntervalSec"].forEach((id) => {
  $(id).addEventListener("input", () => { syncDirty = true; });
  $(id).addEventListener("change", () => { syncDirty = true; });
});
$("syncPriceTags").addEventListener("change", () => { syncDirty = true; });
