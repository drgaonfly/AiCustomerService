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
  const fields = [u.displayName, u.userName, u.firstName, u.lastName, u.telegramUserId].map((v) =>
    String(v || "").trim().toLowerCase().replace(/^@+/, ""),
  );
  const fullName = [u.firstName, u.lastName].filter(Boolean).join(" ").trim().toLowerCase();
  return fields.some((f) => f && f.includes(q)) || (fullName && fullName.includes(q));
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

$("userList").addEventListener("click", (e) => {
  const item = e.target.closest(".user-item");
  if (!item) return;
  selectedUserId = item.dataset.uid || "";
  renderMessageUsers();
  renderChatView();
});
$("refreshMessages").addEventListener("click", loadMessages);
if ($("msgSearch")) {
  $("msgSearch").addEventListener("input", renderMessageUsers);
}
