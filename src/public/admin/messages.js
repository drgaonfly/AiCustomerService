"use strict";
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

function msgUserMatches(u, query) {
  const q = String(query || "").trim().toLowerCase().replace(/^@+/, "");
  if (!q) return true;
  const fields = [
    u.displayName,
    u.userName,
    u.firstName,
    u.lastName,
    u.telegramUserId,
    u.botName,
    u.botUserName,
  ].map((v) => String(v || "").trim().toLowerCase().replace(/^@+/, ""));
  const fullName = [u.firstName, u.lastName].filter(Boolean).join(" ").trim().toLowerCase();
  return fields.some((f) => f && f.includes(q)) || (fullName && fullName.includes(q));
}

function msgBotLabel(u) {
  const handle = String(u.botUserName || "").trim().replace(/^@+/, "");
  if (handle) return `🤖 @${handle}`;
  if (u.botName) return `🤖 ${u.botName}`;
  return "🤖 未知机器人";
}

function renderMessageUsers() {
  const list = $("userList");
  if (!msgUsers.length) {
    list.innerHTML = `<div class="empty">暂无消息</div>`;
    return;
  }
  const query = $("msgSearch") ? $("msgSearch").value : "";
  const filtered = msgUsers.filter((u) => msgUserMatches(u, query));
  if (!filtered.length) {
    list.innerHTML = `<div class="empty">未找到匹配「${esc(String(query).trim())}」的用户</div>`;
    return;
  }
  list.innerHTML = filtered
    .map((u) => {
      const active = u.conversationId === selectedUserId ? " active" : "";
      const botLabel = msgBotLabel(u);
      return `<button type="button" class="user-item${active}" data-uid="${esc(u.conversationId)}" title="${esc(botLabel)} · ID ${esc(u.telegramUserId)}">
        <div class="uname">${esc(u.displayName)}</div>
        ${u.userName ? `<div class="u-sub">@${esc(u.userName)}</div>` : ""}
        <div class="umeta"><span class="u-bot">${esc(botLabel)}</span><span>${u.total} 条 · ${esc(fmtChatTime(u.lastAt))}</span></div>
        <div class="umeta"><span>ID ${esc(u.telegramUserId)}</span></div>
      </button>`;
    })
    .join("");
}

function renderChatView() {
  const view = $("chatView");
  const user = msgUsers.find((u) => u.conversationId === selectedUserId);
  if (!user) {
    view.innerHTML = `<div class="empty">选择左侧用户查看对话</div>`;
    return;
  }
  const uname = String(user.userName || "").trim().replace(/^@+/, "");
  const fullName = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  const head = `<div class="chat-user-head">
    <div class="chat-user-name">${esc(fullName || user.displayName)}</div>
    <div class="chat-user-sub">
      ${uname ? `<button type="button" class="chat-user-uname" data-copy="@${esc(uname)}" title="点击复制 @${esc(uname)}">@${esc(uname)}</button>` : ""}
      <span>ID ${esc(user.telegramUserId)}</span>
      <span>${esc(msgBotLabel(user))}</span>
    </div>
  </div>`;
  if (!user.messages.length) {
    view.innerHTML = head + `<div class="empty">暂无消息</div>`;
    return;
  }
  view.innerHTML = head + user.messages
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
  const query = $("msgSearch") ? $("msgSearch").value : "";
  const matches = msgUsers.filter((u) => msgUserMatches(u, query));
  if (!matches.some((u) => u.conversationId === selectedUserId)) {
    selectedUserId = matches.length ? matches[0].conversationId : "";
  }
  $("msgStats").innerHTML =
    `<span class="stat">用户<b>${data.totalUsers ?? 0}</b></span>` +
    `<span class="stat">会话<b>${data.totalConversations ?? msgUsers.length}</b></span>` +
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

$("userList").addEventListener("click", (e) => {
  const item = e.target.closest(".user-item");
  if (!item) return;
  selectedUserId = item.dataset.uid || "";
  renderMessageUsers();
  renderChatView();
});
$("refreshMessages").addEventListener("click", loadMessages);
$("chatView").addEventListener("click", (e) => {
  const copyEl = e.target.closest("[data-copy]");
  if (!copyEl) return;
  copyText(copyEl.dataset.copy || "");
});
if ($("msgSearch")) {
  $("msgSearch").addEventListener("input", () => {
    const query = $("msgSearch").value;
    const matches = msgUsers.filter((u) => msgUserMatches(u, query));
    if (!matches.some((u) => u.conversationId === selectedUserId)) {
      selectedUserId = matches.length ? matches[0].conversationId : "";
    }
    renderMessageUsers();
    renderChatView();
  });
}
