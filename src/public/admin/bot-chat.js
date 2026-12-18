"use strict";

const CHAT_BOT_ID = new URLSearchParams(location.search).get("botId") || "";
let chatUsers = [];
let chatSelectedUid = "";

const CHAT_KIND_LABELS = {
  text: "文本",
  command: "命令",
  card: "卡片",
  photo: "图片",
  video: "视频",
  media: "媒体",
  error: "错误",
};

function chatEsc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function chatFmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${hm}`;
}

function chatUserMatches(u, query) {
  const q = String(query || "").trim().toLowerCase().replace(/^@+/, "");
  if (!q) return true;
  const fields = [u.displayName, u.userName, u.firstName, u.lastName, u.telegramUserId].map((v) =>
    String(v || "").trim().toLowerCase().replace(/^@+/, ""),
  );
  const fullName = [u.firstName, u.lastName].filter(Boolean).join(" ").trim().toLowerCase();
  return fields.some((f) => f && f.includes(q)) || (fullName && fullName.includes(q));
}

function renderChatUserList() {
  const list = document.getElementById("chatUserList");
  const query = document.getElementById("chatUserSearch").value;
  const filtered = chatUsers.filter((u) => chatUserMatches(u, query));
  if (!chatUsers.length) {
    list.innerHTML = `<div class="empty">暂无聊天记录</div>`;
    return;
  }
  if (!filtered.length) {
    list.innerHTML = `<div class="empty">未找到匹配「${chatEsc(String(query).trim())}」的用户</div>`;
    return;
  }
  list.innerHTML = filtered
    .map((u) => {
      const active = u.telegramUserId === chatSelectedUid ? " active" : "";
      return `<button type="button" class="user-item${active}" data-uid="${chatEsc(u.telegramUserId)}">
        <div class="uname">${chatEsc(u.displayName || `用户 ${u.telegramUserId}`)}</div>
        <div class="u-preview">${chatEsc(u.lastContent || "")}</div>
        <div class="umeta"><span>ID ${chatEsc(u.telegramUserId)}</span><span>${u.total} 条 · ${chatEsc(chatFmtTime(u.lastAt))}</span></div>
      </button>`;
    })
    .join("");
}

function renderChatMessages(messages) {
  const view = document.getElementById("chatView");
  if (!chatSelectedUid) {
    view.innerHTML = `<div class="empty">选择左侧用户查看对话</div>`;
    return;
  }
  if (!messages.length) {
    view.innerHTML = `<div class="empty">暂无消息</div>`;
    return;
  }
  view.innerHTML = messages
    .map((m) => {
      const side = m.direction === "bot" ? "bot" : "user";
      const who = side === "bot" ? "Bot" : "用户";
      const kindLabel = CHAT_KIND_LABELS[m.kind] || m.kind || "文本";
      return `<div class="msg-row ${side}">
        <div class="msg-meta">
          <span>${who}</span>
          <span class="msg-kind">${chatEsc(kindLabel)}</span>
          <span>${chatEsc(chatFmtTime(m.createdAt))}</span>
        </div>
        <div class="msg-bubble">${chatEsc(m.content)}</div>
      </div>`;
    })
    .join("");
  view.scrollTop = view.scrollHeight;
}

async function loadChatMessages() {
  const view = document.getElementById("chatView");
  if (!chatSelectedUid) {
    view.innerHTML = `<div class="empty">选择左侧用户查看对话</div>`;
    return;
  }
  view.innerHTML = `<div class="empty">加载中…</div>`;
  const uid = chatSelectedUid;
  try {
    const res = await fetch(
      `/api/admin/ai/bots/${encodeURIComponent(CHAT_BOT_ID)}/chat/messages?userId=${encodeURIComponent(uid)}`,
    );
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    if (chatSelectedUid !== uid) return;
    renderChatMessages(Array.isArray(payload.data?.messages) ? payload.data.messages : []);
  } catch (err) {
    if (chatSelectedUid !== uid) return;
    view.innerHTML = `<div class="empty">${chatEsc(err?.message || "加载消息失败")}</div>`;
  }
}

function renderChatUsers() {
  const query = document.getElementById("chatUserSearch").value;
  const matches = chatUsers.filter((u) => chatUserMatches(u, query));
  if (!matches.some((u) => u.telegramUserId === chatSelectedUid)) {
    chatSelectedUid = matches.length ? matches[0].telegramUserId : "";
  }
  renderChatUserList();
  loadChatMessages();
}

async function loadBotChat() {
  const list = document.getElementById("chatUserList");
  const view = document.getElementById("chatView");
  if (!CHAT_BOT_ID) {
    list.innerHTML = `<div class="empty">缺少机器人 ID</div>`;
    view.innerHTML = `<div class="empty">请从 Bot 管理进入</div>`;
    return;
  }
  list.innerHTML = `<div class="empty">加载中…</div>`;
  view.innerHTML = `<div class="empty">加载中…</div>`;
  try {
    const res = await fetch(
      `/api/admin/ai/bots/${encodeURIComponent(CHAT_BOT_ID)}/chat/users`,
    );
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    const data = payload.data || {};
    const bot = data.bot || {};
    const label = bot.botName || bot.userName || "机器人";
    document.getElementById("chatTitle").textContent = `聊天记录 · ${label}`;
    document.title = `聊天记录 · ${label}`;
    chatUsers = Array.isArray(data.users) ? data.users : [];
    document.getElementById("chatStats").innerHTML =
      `<span class="stat">用户<b>${data.totalUsers ?? chatUsers.length}</b></span>` +
      `<span class="stat">最近消息<b>${data.totalMessages ?? 0}</b></span>`;
    const query = document.getElementById("chatUserSearch").value;
    const matches = chatUsers.filter((u) => chatUserMatches(u, query));
    chatSelectedUid = matches.length ? matches[0].telegramUserId : "";
    renderChatUserList();
    loadChatMessages();
  } catch (err) {
    const msg = chatEsc(err?.message || "加载聊天记录失败");
    list.innerHTML = `<div class="empty">${msg}</div>`;
    view.innerHTML = `<div class="empty">${msg}</div>`;
  }
}

document.getElementById("chatUserList").addEventListener("click", (e) => {
  const item = e.target.closest(".user-item");
  if (!item) return;
  chatSelectedUid = item.dataset.uid || "";
  renderChatUserList();
  loadChatMessages();
});
document.getElementById("chatUserSearch").addEventListener("input", () => {
  renderChatUsers();
});
document.getElementById("refreshChat").addEventListener("click", loadBotChat);

loadBotChat();
