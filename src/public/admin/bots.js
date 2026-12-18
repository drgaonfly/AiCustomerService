"use strict";
let botsById = new Map();
let editingBotId = "";
let editingKnowledgeBotId = "";
let botsData = null;

function botMatchesQuery(b, query) {
  const q = String(query || "").trim().toLowerCase().replace(/^@+/, "");
  if (!q) return true;
  const fields = [b.userName, b.botName, b.botLastName].map((v) =>
    String(v || "").trim().toLowerCase().replace(/^@+/, ""),
  );
  const fullName = [b.botName, b.botLastName].filter(Boolean).join(" ").trim().toLowerCase();
  return fields.some((f) => f && f.includes(q)) || (fullName && fullName.includes(q));
}

function renderBots(data) {
  botsData = data || {};
  const total = data.total ?? (Array.isArray(data.bots) ? data.bots.length : 0);
  const enabledCount = data.enabledCount ?? data.onlineCount ?? 0;
  $("botStats").innerHTML =
    `<span class="stat">机器人总数<b>${total}</b></span>` +
    `<span class="stat">已启用<b>${enabledCount}</b></span>` +
    `<span class="stat">最近活跃<b>${data.activeCount ?? 0}</b></span>`;
  const all = Array.isArray(data.bots) ? data.bots : [];
  const query = $("botSearch") ? $("botSearch").value : "";
  const list = all.filter((b) => botMatchesQuery(b, query));
  botsById = new Map(all.map((b) => [String(b.id), b]));
  if (!all.length) {
    $("botList").innerHTML = `<div class="empty">暂无机器人</div>`;
    return;
  }
  if (!list.length) {
    $("botList").innerHTML = `<div class="empty">未找到匹配「${esc(String(query).trim())}」的机器人</div>`;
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
      const chatLogEnabled = b.chatLogEnabled !== false;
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
            <button type="button" data-action="knowledge" data-id="${esc(b.id)}">知识库</button>
            <button type="button" data-action="chat" data-id="${esc(b.id)}">聊天记录</button>
            <label class="bot-log-switch" title="开启后会记录该机器人与用户的对话，关闭后不再记录新消息">
              <input type="checkbox" data-action="chat-log" data-id="${esc(b.id)}"${chatLogEnabled ? " checked" : ""} />
              <span class="track"></span>
              <span>记录</span>
            </label>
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
  const ownerUserName = $("newBotOwner").value.trim();
  if (!token) {
    toast("请输入 Bot Token");
    $("newBotToken").focus();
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
        ...(ownerUserName ? { ownerUserName } : {}),
      }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "创建失败");
    $("newBotToken").value = "";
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
  $("botEditSupport").value = b.supportUsername || "";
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

async function openBotKnowledgeModal(id) {
  const b = botsById.get(String(id));
  editingKnowledgeBotId = String(id);
  $("botKnowledgeName").textContent = b ? (b.botName || b.userName || "未命名机器人") : "";
  $("botKnowledgeContent").value = "";
  $("botKnowledgeContent").disabled = true;
  $("saveBotKnowledge").disabled = true;
  $("botKnowledgeModal").hidden = false;
  try {
    const res = await fetch(`/api/admin/ai/bots/${encodeURIComponent(id)}/knowledge`);
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    if (editingKnowledgeBotId !== String(id)) return;
    $("botKnowledgeContent").value = payload.data?.content || "";
    $("botKnowledgeContent").disabled = false;
    $("saveBotKnowledge").disabled = false;
    setTimeout(() => $("botKnowledgeContent").focus(), 30);
  } catch (err) {
    closeBotKnowledgeModal();
    toast(err?.message || "加载知识库失败");
  }
}

function closeBotKnowledgeModal() {
  editingKnowledgeBotId = "";
  $("botKnowledgeModal").hidden = true;
}

async function saveBotKnowledge() {
  if (!editingKnowledgeBotId) return;
  const btn = $("saveBotKnowledge");
  btn.disabled = true;
  try {
    const res = await fetch(
      `/api/admin/ai/bots/${encodeURIComponent(editingKnowledgeBotId)}/knowledge`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: $("botKnowledgeContent").value }),
      },
    );
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "保存失败");
    toast(payload.message || "知识库已保存");
    closeBotKnowledgeModal();
  } catch (err) {
    toast(err?.message || "保存失败");
    btn.disabled = false;
  }
}

async function clearBotKnowledge() {
  if (!editingKnowledgeBotId) return;
  if (!confirm("确定清空该机器人的专属知识库吗？清空后不可恢复。")) return;
  const btn = $("clearBotKnowledge");
  btn.disabled = true;
  try {
    const res = await fetch(
      `/api/admin/ai/bots/${encodeURIComponent(editingKnowledgeBotId)}/knowledge`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "" }),
      },
    );
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "清空失败");
    $("botKnowledgeContent").value = "";
    toast(payload.message || "知识库已清空");
    closeBotKnowledgeModal();
  } catch (err) {
    toast(err?.message || "清空失败");
    btn.disabled = false;
  }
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
        supportUsername: $("botEditSupport").value.trim(),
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

$("refreshBots").addEventListener("click", loadBots);
if ($("botSearch")) {
  $("botSearch").addEventListener("input", () => {
    if (botsData) renderBots(botsData);
  });
}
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
  if (action === "knowledge") {
    openBotKnowledgeModal(id);
    return;
  }
  if (action === "chat") {
    window.open(
      `/admin/bot-chat.html?botId=${encodeURIComponent(id)}`,
      "_blank",
    );
    return;
  }
  runBotAction(id, action);
});
$("botList").addEventListener("change", async (e) => {
  const input = e.target.closest('input[data-action="chat-log"]');
  if (!input) return;
  const id = input.dataset.id || "";
  const next = Boolean(input.checked);
  input.disabled = true;
  try {
    const res = await fetch(`/api/admin/ai/bots/${encodeURIComponent(id)}/chat/log`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: next }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "保存失败");
    const bot = botsById.get(String(id));
    if (bot) bot.chatLogEnabled = next;
    toast(next ? "已开启记录对话" : "已关闭记录对话");
  } catch (err) {
    input.checked = !next;
    toast(err?.message || "保存设置失败");
  } finally {
    input.disabled = false;
  }
});
$("botEditModal").addEventListener("click", (e) => {
  if (e.target.closest("[data-edit-close]")) closeBotEditModal();
});
$("saveBotEdit").addEventListener("click", saveBotEdit);
$("botKnowledgeModal").addEventListener("click", (e) => {
  if (e.target.closest("[data-knowledge-close]")) closeBotKnowledgeModal();
});
$("saveBotKnowledge").addEventListener("click", saveBotKnowledge);
$("clearBotKnowledge").addEventListener("click", clearBotKnowledge);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("botEditModal").hidden) closeBotEditModal();
  if (!$("botKnowledgeModal").hidden) closeBotKnowledgeModal();
});
$("newBotOwner").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addBot();
});
