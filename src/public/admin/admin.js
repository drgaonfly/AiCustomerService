"use strict";
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let toastTimer;
let providerPresets = {};
let providerList = [];
let dirty = false;

function renderProviderCards() {
  const selected = $("provider").value;
  $("providerCards").innerHTML = providerList
    .map((p) => `<button type="button" class="prov${p.value === selected ? " active" : ""}" data-provider="${esc(p.value)}">
      <div class="t">${esc(p.label)}</div>
      <div class="s">${esc(p.model)}</div>
    </button>`)
    .join("");
}

function updateNow() {
  const box = $("providerNow");
  const selected = $("provider").value;
  const preset = providerPresets[selected];
  const label = preset?.label || selected;
  const base = $("baseUrl").value.trim().replace(/\/+$/, "");
  const model = $("model").value.trim();
  const dirtyTag = dirty ? " · <span style=\"color:var(--gold)\">修改未保存</span>" : "";

  const warnings = [];
  let fixBtn = "";
  if (selected !== "custom" && preset && base && base !== preset.baseUrl) {
    warnings.push(`Base URL 与「${esc(label)}」默认地址不一致（默认 ${esc(preset.baseUrl)}）`);
    fixBtn = `<button type="button" class="fix" data-fix="url">恢复默认地址</button>`;
  }

  if (warnings.length) {
    box.className = "now warn";
    box.innerHTML = `⚠️ ${warnings.join("；")}${fixBtn}`;
  } else {
    box.className = "now";
    box.innerHTML = `当前服务商：<b>${esc(label)}</b> · 模型 <b>${esc(model || "未填")}</b>${dirtyTag}
      <div class="mono">${esc(base || "未填 Base URL")}</div>`;
  }
}

function markDirty() {
  dirty = true;
  updateNow();
}

let liveModels = [];
let modelsError = "";

function renderModelControl() {
  const preset = providerPresets[$("provider").value];
  const models = liveModels.length ? liveModels : (preset?.models || []);
  const sel = $("modelSelect");
  const input = $("model");
  if (`${$("provider").value}` === "custom" && !liveModels.length) {
    sel.style.display = "none";
    input.style.display = "";
  } else {
    const cur = input.value.trim();
    sel.style.display = "";
    sel.innerHTML = models
      .map((m) => `<option value="${esc(m)}">${esc(m)}</option>`)
      .join("") + `<option value="__custom__">自定义模型…</option>`;
    const isPreset = models.includes(cur);
    sel.value = isPreset ? cur : "__custom__";
    input.style.display = isPreset ? "none" : "";
    if (isPreset) input.value = cur;
  }
  $("modelHint").textContent = liveModels.length
    ? `已从接口获取 ${liveModels.length} 个当前可用模型`
    : modelsError || "内置常用模型；点「刷新模型列表」可获取当前账号实际可用模型";
}

async function fetchModels() {
  const btn = $("refreshModels");
  btn.disabled = true;
  try {
    const res = await fetch("/api/admin/ai/models");
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "获取模型失败");
    liveModels = Array.isArray(payload.data?.models) ? payload.data.models : [];
    modelsError = payload.data?.error || "";
  } catch (err) {
    liveModels = [];
    modelsError = err?.message || "获取模型失败";
  } finally {
    btn.disabled = false;
    renderModelControl();
  }
}

function selectProvider(value) {
  const preset = providerPresets[value];
  if (!preset) return;
  $("provider").value = value;
  if (value !== "custom") {
    $("baseUrl").value = preset.baseUrl || "";
    $("model").value = preset.model || "";
  }
  renderProviderCards();
  renderModelControl();
  dirty = true;
  updateNow();
  toast(`已切换为 ${preset.label}，默认模型 ${preset.model}（记得点保存）`);
}
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}

async function copyText(text) {
  if (!text) return;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    toast(`已复制 ${text}`);
  } catch {
    toast("复制失败");
  }
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const diff = Date.now() - d.getTime();
  if (diff < 60e3) return "刚刚";
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
  if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} 小时前`;
  return d.toLocaleString("zh-CN", { hour12: false });
}

function renderConfig(data) {
  $("enabled").checked = data.enabled !== false;
  const sel = $("provider");
  if (Array.isArray(data.providers)) {
    providerPresets = {};
    providerList = data.providers;
    data.providers.forEach((p) => { providerPresets[p.value] = p; });
  }
  sel.value = data.provider || "openai";
  renderProviderCards();
  dirty = false;
  $("apiKey").value = data.apiKeyValue || "";
  $("apiKey").type = "password";
  $("apiKey").placeholder = data.hasDbKey || data.hasEnvKey
    ? `当前来源：${data.source === "db" ? "后台配置" : ".env"}`
    : "未配置 API Key";
  $("clearKey").disabled = !data.hasDbKey;
  $("baseUrl").value = data.baseUrl || "";
  $("model").value = data.model || "";
  $("knowledge").value = data.knowledge || "";
  $("supportUsername").value = data.supportUsername || "";
  $("basePrice").value = data.basePrice || "";
  renderModelControl();
  updateNow();
  $("kbHint").textContent = data.knowledgeFromDb
    ? "当前使用后台保存的知识库内容"
    : "当前使用默认知识文件（保存后将使用此处内容）";

  const active = data.active;
  const st = $("configStatus");
  st.className = "status " + (active ? "on" : "off");
  st.textContent = active ? "运行中" : (data.enabled === false ? "已关闭" : "未配置 Key");
  const hs = $("headStatus");
  hs.className = "status " + (active ? "on" : "off");
  hs.innerHTML = `<span class="dot"></span>${active ? "AI 在线" : "AI 未启用"}`;
  $("updatedAt").textContent = data.updatedAt ? `上次保存：${fmtTime(data.updatedAt)}` : "";
}

async function loadConfig() {
  try {
    const res = await fetch("/api/admin/ai/config");
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    renderConfig(payload.data);
  } catch (err) {
    $("headStatus").className = "status off";
    $("headStatus").textContent = "加载失败";
    toast(err?.message || "加载配置失败");
  }
}

async function saveConfig() {
  const btn = $("save");
  btn.disabled = true;
  try {
    const selProvider = $("provider").value;
    const preset = providerPresets[selProvider];
    const baseVal = $("baseUrl").value.trim();
    const baseNorm = baseVal.replace(/\/+$/, "");
    if (selProvider !== "custom" && preset && baseNorm && baseNorm !== preset.baseUrl) {
      if (!confirm(`Base URL 与所选服务商「${preset.label}」不匹配，确定保存吗？`)) {
        btn.disabled = false;
        return;
      }
    }
    const body = {
      enabled: $("enabled").checked,
      provider: selProvider,
      baseUrl: baseVal,
      model: $("model").value.trim(),
      knowledge: $("knowledge").value,
      supportUsername: $("supportUsername").value.trim(),
      basePrice: $("basePrice").value.trim(),
    };
    const key = $("apiKey").value.trim();
    if (key) body.apiKey = key;
    const res = await fetch("/api/admin/ai/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "保存失败");
    renderConfig(payload.data);
    toast("已保存");
    fetchModels();
  } catch (err) {
    toast(err?.message || "保存失败");
  } finally {
    btn.disabled = false;
  }
}

async function clearKey() {
  if (!confirm("确定清除后台保存的 API Key 吗？（.env 中的 Key 不受影响）")) return;
  const btn = $("clearKey");
  btn.disabled = true;
  try {
    const res = await fetch("/api/admin/ai/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clearApiKey: true }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "清除失败");
    renderConfig(payload.data);
    toast("已清除后台 Key");
  } catch (err) {
    toast(err?.message || "清除失败");
    btn.disabled = false;
  }
}

let botsById = new Map();
let editingBotId = "";

function renderBots(data) {
  const total = data.total ?? (Array.isArray(data.bots) ? data.bots.length : 0);
  const enabledCount = data.enabledCount ?? data.onlineCount ?? 0;
  $("botStats").innerHTML =
    `<span class="stat">机器人总数<b>${total}</b></span>` +
    `<span class="stat">已启用<b>${enabledCount}</b></span>` +
    `<span class="stat">最近活跃<b>${data.activeCount ?? 0}</b></span>`;
  const list = Array.isArray(data.bots) ? data.bots : [];
  botsById = new Map(list.map((b) => [String(b.id), b]));
  if (!list.length) {
    $("botList").innerHTML = `<div class="empty">暂无机器人</div>`;
    return;
  }
  $("botList").innerHTML = list
    .map((b) => {
      const enabled = b.enabled !== false;
      const title = esc(b.botName || b.userName || "未命名机器人");
      const rawHandle = String(b.userName || "").trim().replace(/^@+/, "");
      const handle = rawHandle ? `@${rawHandle}` : "";
      const metaParts = [
        b.tokenMasked ? `Token ${esc(b.tokenMasked)}` : "",
        b.remark ? esc(b.remark) : "",
      ].filter(Boolean);
      const owner = b.owner || null;
      const ownerRaw = String(owner?.userName || "").trim().replace(/^@+/, "");
      const ownerHandle = ownerRaw ? `@${ownerRaw}` : "";
      const ownerName = [owner?.firstName, owner?.lastName].filter(Boolean).join(" ").trim();
      const ownerText = ownerHandle || ownerName || "未绑定";
      const modeText = b.mode === "polling" ? "轮询" : b.mode === "webhook" ? "Webhook" : "暂无活动";
      const statusText = !enabled ? "已停用" : b.active ? "在线" : "已启用";
      const statusCls = !enabled ? "off" : b.active ? "on" : "";
      const seen = enabled
        ? (b.lastSeenAt ? `最近活跃 ${fmtTime(b.lastSeenAt)}` : "暂无新消息")
        : "已停止接收消息";
      const restartLabel = enabled ? "重启" : "启用";
      return `<div class="bot">
        <button type="button" class="avatar"${handle ? ` data-copy="${esc(handle)}" title="点击复制 ${esc(handle)}"` : ' title="无 username"'}>${esc(title.slice(0, 1).toUpperCase())}</button>
        <div class="info">
          <div class="name">${title}${b.isCreatedByAdmin ? ' <span style="color:var(--gold);font-size:11px;font-weight:600">母机器人</span>' : ""}</div>
          <div class="sub">
            ${metaParts.length ? `<span class="sub-meta">${metaParts.join(" · ")}</span>` : ""}
          </div>
          <div class="sub owner-line">
            <span class="owner-prefix">主人</span>
            <span>${esc(ownerText)}</span>
          </div>
        </div>
        <div class="side">
          <span class="status ${statusCls}"><span class="dot"></span>${statusText}</span>
          <div>${modeText} · ${seen}</div>
          <div class="bot-actions">
            <button type="button" data-action="edit" data-id="${esc(b.id)}">编辑</button>
            <button type="button" data-action="restart" data-id="${esc(b.id)}">${restartLabel}</button>
            ${enabled ? `<button type="button" class="danger" data-action="stop" data-id="${esc(b.id)}">停用</button>` : ""}
            <button type="button" class="danger" data-action="delete" data-id="${esc(b.id)}">删除</button>
          </div>
        </div>
      </div>`;
    })
    .join("");
}

async function loadBots() {
  try {
    const res = await fetch("/api/admin/ai/bots");
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    renderBots(payload.data);
  } catch (err) {
    $("botList").innerHTML = `<div class="empty">${esc(err?.message || "加载机器人失败")}</div>`;
  }
}

async function addBot() {
  const token = $("newBotToken").value.trim();
  const userName = $("newBotUserName").value.trim();
  const ownerUserName = $("newBotOwner").value.trim();
  if (!token) {
    toast("请输入 Bot Token");
    $("newBotToken").focus();
    return;
  }
  if (!userName) {
    toast("请输入机器人用户名");
    $("newBotUserName").focus();
    return;
  }
  const btn = $("addBot");
  btn.disabled = true;
  try {
    const res = await fetch("/api/admin/ai/bots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        userName,
        ...(ownerUserName ? { ownerUserName } : {}),
      }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "创建失败");
    $("newBotToken").value = "";
    $("newBotUserName").value = "";
    $("newBotOwner").value = "";
    toast(payload.message || "机器人已创建");
    await loadBots();
  } catch (err) {
    toast(err?.message || "创建失败");
  } finally {
    btn.disabled = false;
  }
}

function openBotEditModal(id) {
  const b = botsById.get(String(id));
  if (!b) {
    toast("未找到机器人信息，请刷新后重试");
    return;
  }
  editingBotId = String(b.id);
  const label = b.botName || b.userName || "未命名机器人";
  $("botEditName").textContent = label;
  $("botEditMessage").value = b.message || "";
  const owner = b.owner || null;
  const ownerRaw = String(owner?.userName || "").trim().replace(/^@+/, "");
  $("botEditOwner").value = ownerRaw ? `@${ownerRaw}` : (owner?.telegramId || "");
  $("botEditModal").hidden = false;
  setTimeout(() => $("botEditMessage").focus(), 30);
}

function closeBotEditModal() {
  editingBotId = "";
  $("botEditModal").hidden = true;
}

async function saveBotEdit() {
  if (!editingBotId) return;
  const btn = $("saveBotEdit");
  btn.disabled = true;
  try {
    const res = await fetch(`/api/admin/ai/bots/${encodeURIComponent(editingBotId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: $("botEditMessage").value,
        ownerUserName: $("botEditOwner").value.trim(),
      }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "保存失败");
    toast(payload.message || "机器人已更新");
    closeBotEditModal();
    await loadBots();
  } catch (err) {
    toast(err?.message || "保存失败");
  } finally {
    btn.disabled = false;
  }
}

async function runBotAction(id, action) {
  if (action === "delete" && !confirm("确定删除该机器人吗？删除后不可恢复。")) return;
  if (action === "stop" && !confirm("确定停用该机器人吗？停用后将不再接收消息。")) return;
  const btn = $("botList").querySelector(`button[data-action="${action}"][data-id="${CSS.escape(id)}"]`);
  if (btn) btn.disabled = true;
  try {
    const url = action === "delete"
      ? `/api/admin/ai/bots/${encodeURIComponent(id)}`
      : `/api/admin/ai/bots/${encodeURIComponent(id)}/${action}`;
    const res = await fetch(url, { method: action === "delete" ? "DELETE" : "POST" });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "操作失败");
    toast(payload.message || "操作成功");
    await loadBots();
  } catch (err) {
    toast(err?.message || "操作失败");
    if (btn) btn.disabled = false;
  }
}

let syncDirty = false;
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
      const subParts = [
        `进度 ${prog}`,
        `保存 ${r.saved ?? 0}`,
        `新增 ${r.created ?? 0}`,
        `更新 ${r.updated ?? 0}`,
        r.removed ? `清理 ${r.removed}` : "",
        `耗时 ${fmtDuration(r.durationMs ?? r.elapsedMs)}`,
        r.trigger === "schedule" ? "定时" : "手动",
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
    hint = `任务失败，已保存的数据不受影响；可稍后重试。`;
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

$("save").addEventListener("click", saveConfig);
$("toggleKey").addEventListener("click", () => {
  const input = $("apiKey");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("toggleKey").textContent = show ? "🙈" : "👁";
  if (show && !input.value) toast("当前未配置 API Key");
});
$("clearKey").addEventListener("click", clearKey);
$("providerCards").addEventListener("click", (e) => {
  const card = e.target.closest(".prov");
  if (!card) return;
  const value = card.dataset.provider;
  if (value === $("provider").value) return;
  selectProvider(value);
});
$("providerNow").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-fix]");
  if (!btn) return;
  const fix = btn.dataset.fix;
  const preset = providerPresets[$("provider").value];
  if (fix === "url" && preset) {
    $("baseUrl").value = preset.baseUrl || "";
    markDirty();
  } else if (btn.dataset.provider) {
    selectProvider(btn.dataset.provider);
  }
});
["baseUrl", "knowledge", "model", "supportUsername", "basePrice"].forEach((id) => {
  $(id).addEventListener("input", markDirty);
});
$("modelSelect").addEventListener("change", () => {
  const v = $("modelSelect").value;
  if (v === "__custom__") {
    $("model").style.display = "";
    $("model").focus();
  } else {
    $("model").value = v;
    $("model").style.display = "none";
  }
  markDirty();
});
$("refreshBots").addEventListener("click", loadBots);
$("addBot").addEventListener("click", addBot);
$("toggleNewBotToken").addEventListener("click", () => {
  const input = $("newBotToken");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("toggleNewBotToken").textContent = show ? "🙈" : "👁";
});
$("botList").addEventListener("click", (e) => {
  const copyEl = e.target.closest("[data-copy]");
  if (copyEl) {
    copyText(copyEl.dataset.copy || "");
    return;
  }
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const action = btn.dataset.action || "";
  const id = btn.dataset.id || "";
  if (action === "edit") {
    openBotEditModal(id);
    return;
  }
  runBotAction(id, action);
});
$("botEditModal").addEventListener("click", (e) => {
  if (e.target.closest("[data-edit-close]")) closeBotEditModal();
});
$("saveBotEdit").addEventListener("click", saveBotEdit);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("botEditModal").hidden) closeBotEditModal();
});
$("newBotUserName").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addBot();
});
$("newBotOwner").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addBot();
});
$("refreshModels").addEventListener("click", fetchModels);
$("refreshSync").addEventListener("click", loadSync);
$("saveSync").addEventListener("click", saveSyncSetting);
$("stopSync").addEventListener("click", stopSyncTask);
$("syncRuns").addEventListener("click", (e) => {
  const btn = e.target.closest('button[data-action="delete-run"]');
  if (!btn || btn.disabled) return;
  deleteSyncRun(btn.dataset.id || "", btn);
});
["syncEnabled", "syncDailyTime", "syncBatchSize", "syncIntervalSec"].forEach((id) => {
  $(id).addEventListener("input", () => { syncDirty = true; });
  $(id).addEventListener("change", () => { syncDirty = true; });
});
$("syncPriceTags").addEventListener("change", () => { syncDirty = true; });
$("enabled").addEventListener("change", () => {
  // 开关单独保存，避免用户忘记点保存
  saveConfig();
});

let activeTab = "config";
let msgUsers = [];
let selectedUserId = "";

const KIND_LABELS = {
  text: "文本",
  command: "命令",
  card: "卡片",
  photo: "图片",
  video: "视频",
  media: "媒体",
  error: "错误",
};

function fmtChatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${hm}`;
}

function renderMessageUsers() {
  const list = $("userList");
  if (!msgUsers.length) {
    list.innerHTML = `<div class="empty">暂无消息</div>`;
    return;
  }
  list.innerHTML = msgUsers
    .map((u) => {
      const active = u.telegramUserId === selectedUserId ? " active" : "";
      const sub = u.userName ? `ID ${esc(u.telegramUserId)}` : "";
      return `<button type="button" class="user-item${active}" data-uid="${esc(u.telegramUserId)}">
        <div class="uname">${esc(u.displayName)}</div>
        <div class="umeta"><span>${sub || `ID ${esc(u.telegramUserId)}`}</span><span>${u.total} 条 · ${esc(fmtChatTime(u.lastAt))}</span></div>
      </button>`;
    })
    .join("");
}

function renderChatView() {
  const view = $("chatView");
  const user = msgUsers.find((u) => u.telegramUserId === selectedUserId);
  if (!user) {
    view.innerHTML = `<div class="empty">选择左侧用户查看对话</div>`;
    return;
  }
  if (!user.messages.length) {
    view.innerHTML = `<div class="empty">暂无消息</div>`;
    return;
  }
  view.innerHTML = user.messages
    .map((m) => {
      const side = m.direction === "bot" ? "bot" : "user";
      const who = side === "bot" ? "Bot" : "用户";
      const kindLabel = KIND_LABELS[m.kind] || m.kind || "文本";
      const botTag = side === "bot" && m.botUserName ? ` @${esc(m.botUserName)}` : "";
      return `<div class="msg-row ${side}">
        <div class="msg-meta">
          <span>${who}${botTag}</span>
          <span class="msg-kind">${esc(kindLabel)}</span>
          <span>${esc(fmtChatTime(m.createdAt))}</span>
        </div>
        <div class="msg-bubble">${esc(m.content)}</div>
      </div>`;
    })
    .join("");
  view.scrollTop = view.scrollHeight;
}

function renderMessages(data) {
  msgUsers = Array.isArray(data.users) ? data.users : [];
  if (!msgUsers.some((u) => u.telegramUserId === selectedUserId)) {
    selectedUserId = msgUsers.length ? msgUsers[0].telegramUserId : "";
  }
  $("msgStats").innerHTML =
    `<span class="stat">用户<b>${data.totalUsers ?? msgUsers.length}</b></span>` +
    `<span class="stat">最近消息<b>${data.totalMessages ?? 0}</b></span>`;
  renderMessageUsers();
  renderChatView();
}

async function loadMessages() {
  try {
    const res = await fetch("/api/admin/ai/messages?limit=1000");
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    renderMessages(payload.data);
  } catch (err) {
    $("userList").innerHTML = `<div class="empty">${esc(err?.message || "加载消息失败")}</div>`;
  }
}

function fmtRatio(ratio) {
  const n = Number(ratio);
  if (!Number.isFinite(n) || n <= 0) return "0%";
  const pct = n * 100;
  return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

function renderDistList(el, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    el.innerHTML = `<div class="empty">暂无数据</div>`;
    return;
  }
  const max = Math.max(...list.map((r) => Number(r.count) || 0), 1);
  el.innerHTML = list
    .map((r) => {
      const count = Number(r.count) || 0;
      const width = Math.max(2, Math.round((count / max) * 100));
      const name = r.name || "";
      return `<div class="dist-row">
        <div class="dist-name" title="${esc(name)}">${esc(name)}</div>
        <div class="dist-bar"><i style="width:${width}%"></i></div>
        <div class="dist-val"><b>${count}</b>${esc(fmtRatio(r.ratio))}</div>
      </div>`;
    })
    .join("");
}

function renderAnalyticsPriceTags(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    $("analyticsPriceTags").innerHTML = `<div class="empty">暂无分类数据</div>`;
    return;
  }
  const max = Math.max(...list.map((r) => Number(r.count) || 0), 1);
  $("analyticsPriceTags").innerHTML = list
    .map((r) => {
      const count = Number(r.count) || 0;
      const width = Math.max(2, Math.round((count / max) * 100));
      return `<div class="analytics-tag-row">
        <div class="tag-name">${esc(r.label || r.priceTag)}</div>
        <div class="dist-bar"><i style="width:${width}%"></i></div>
        <div class="tag-val"><b>${count}</b>${esc(fmtRatio(r.ratio))}</div>
      </div>`;
    })
    .join("");
}

function renderAnalyticsLatest(run) {
  const box = $("analyticsLatest");
  if (!run) {
    box.innerHTML = `<div class="empty">暂无同步记录</div>`;
    return;
  }
  const created = Number(run.created) || 0;
  const updated = Number(run.updated) || 0;
  const removed = Number(run.removed) || 0;
  const changeTotal = Number(run.changeTotal) || created + updated + removed;
  const ratios = run.ratios || {};
  const createdRatio = Number(ratios.created) || 0;
  const updatedRatio = Number(ratios.updated) || 0;
  const removedRatio = Number(ratios.removed) || 0;
  const net = created - removed;
  const statusLabel = SYNC_STATUS_LABEL[run.status] || run.status || "";
  box.innerHTML = `<div class="change-cards">
    <div class="change-card add">
      <div class="k">新增</div>
      <div class="v">${created}</div>
      <div class="r">占比 ${esc(fmtRatio(createdRatio))}</div>
    </div>
    <div class="change-card upd">
      <div class="k">更新</div>
      <div class="v">${updated}</div>
      <div class="r">占比 ${esc(fmtRatio(updatedRatio))}</div>
    </div>
    <div class="change-card del">
      <div class="k">删除/清理</div>
      <div class="v">${removed}</div>
      <div class="r">占比 ${esc(fmtRatio(removedRatio))}</div>
    </div>
    <div class="change-card">
      <div class="k">净变化</div>
      <div class="v" style="color:${net >= 0 ? "var(--green)" : "var(--red)"}">${net >= 0 ? "+" : ""}${net}</div>
      <div class="r">新增 - 清理</div>
    </div>
  </div>
  <div class="stacked">
    <i class="seg-add" style="width:${Math.max(0, createdRatio * 100)}%"></i>
    <i class="seg-upd" style="width:${Math.max(0, updatedRatio * 100)}%"></i>
    <i class="seg-del" style="width:${Math.max(0, removedRatio * 100)}%"></i>
  </div>
  <div class="legend">
    <span><i class="lg-add"></i>新增 ${esc(fmtRatio(createdRatio))}</span>
    <span><i class="lg-upd"></i>更新 ${esc(fmtRatio(updatedRatio))}</span>
    <span><i class="lg-del"></i>删除/清理 ${esc(fmtRatio(removedRatio))}</span>
  </div>
  <div class="hint" style="margin-top:10px;line-height:1.6">
    最近任务：${esc(fmtDateTime(run.startedAt))} · ${esc(statusLabel)} · 共 ${esc(changeTotal)} 项变动${
      run.trigger === "schedule" ? " · 定时" : " · 手动"
    }
  </div>`;
}

function renderAnalyticsRuns(runs) {
  const list = Array.isArray(runs) ? runs : [];
  if (!list.length) {
    $("analyticsRuns").innerHTML = `<div class="empty">暂无同步记录</div>`;
    return;
  }
  $("analyticsRuns").innerHTML = list
    .map((r) => {
      const label = SYNC_STATUS_LABEL[r.status] || r.status;
      const ratios = r.ratios || {};
      const subParts = [
        `新增 ${r.created ?? 0}（${fmtRatio(ratios.created)}）`,
        `更新 ${r.updated ?? 0}（${fmtRatio(ratios.updated)}）`,
        `清理 ${r.removed ?? 0}（${fmtRatio(ratios.removed)}）`,
        `耗时 ${fmtDuration(r.durationMs ?? r.elapsedMs)}`,
        r.trigger === "schedule" ? "定时" : "手动",
      ];
      return `<div class="run-item">
        <div class="run-main">
          <div class="run-title">
            <span class="status ${SYNC_STATUS_CLS[r.status] || ""}"><span class="dot"></span>${esc(label)}</span>
            <span>${esc(fmtDateTime(r.startedAt))}</span>
          </div>
          <div class="run-sub">${esc(subParts.join(" · "))}${r.error ? ` · ${esc(r.error)}` : ""}</div>
        </div>
        <div class="run-right">${esc(r.changeTotal ?? 0)} 变动</div>
      </div>`;
    })
    .join("");
}

function renderAnalytics(data) {
  const ov = data.overview || {};
  $("analyticsSummary").innerHTML = [
    `<span class="stat">总数据量<b>${ov.total ?? 0}</b></span>`,
    `<span class="stat">覆盖省份<b>${ov.provinceCount ?? 0}</b></span>`,
    `<span class="stat">覆盖城市<b>${ov.cityCount ?? 0}</b></span>`,
    `<span class="stat">最近同步<b>${esc(ov.lastSyncedAt ? fmtDateTime(ov.lastSyncedAt) : "暂无")}</b></span>`,
  ].join("");
  $("analyticsUpdatedAt").textContent = `刷新于 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
  renderAnalyticsPriceTags(ov.priceTags || []);
  renderAnalyticsLatest(data.latestRun || null);
  renderDistList(
    $("analyticsProvinces"),
    (Array.isArray(data.provinces) ? data.provinces : []).map((p) => ({
      name: p.province,
      count: p.count,
      ratio: p.ratio,
    })),
  );
  renderDistList(
    $("analyticsCities"),
    (Array.isArray(data.cities) ? data.cities : []).map((c) => ({
      name: c.label || c.city,
      count: c.count,
      ratio: c.ratio,
    })),
  );
  renderAnalyticsRuns(data.recentRuns || []);
}

async function loadAnalytics() {
  try {
    const res = await fetch("/api/admin/ai/analytics");
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    renderAnalytics(payload.data || {});
  } catch (err) {
    $("analyticsSummary").innerHTML = `<div class="empty">${esc(err?.message || "加载数据分析失败")}</div>`;
  }
}

function switchTab(name) {
  activeTab = name;
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === name);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${name}`);
  });
  if (name === "messages") loadMessages();
  if (name === "bots") loadBots();
  if (name === "sync") loadSync();
  if (name === "analytics") loadAnalytics();
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});
$("userList").addEventListener("click", (e) => {
  const item = e.target.closest(".user-item");
  if (!item) return;
  selectedUserId = item.dataset.uid || "";
  renderMessageUsers();
  renderChatView();
});
$("refreshMessages").addEventListener("click", loadMessages);
$("refreshAnalytics").addEventListener("click", loadAnalytics);

loadConfig().then(fetchModels);
loadBots();
loadSync();
setInterval(() => {
  loadBots();
  if (!dirty) loadConfig();
  if (activeTab === "messages") loadMessages();
  if (activeTab === "analytics") loadAnalytics();
}, 15000);
setInterval(() => {
  if (activeTab === "sync") loadSync();
}, 2000);
