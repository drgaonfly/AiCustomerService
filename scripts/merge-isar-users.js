"use strict";
const fs = require("fs");

const decodedPath = process.argv[2];
const outputPath = process.argv[3];

if (!decodedPath || !outputPath) {
  console.error(
    "Usage: node merge-isar-users.js <decoded.json> <recent_albums.json>",
  );
  process.exit(1);
}

const data = JSON.parse(fs.readFileSync(decodedPath, "utf8"));
const users = new Map();

function collectUser(user) {
  if (!user || typeof user !== "object" || !user.userId) return;
  const uid = String(user.userId);
  if (users.has(uid)) return;
  users.set(uid, {
    userId: user.userId,
    nickname: user.nickname,
    account: user.account,
    phone: user.phone,
    email: user.email,
    userNumber: user.userNumber,
    text_contacts: new Set(),
    media_count: 0,
    note_count: 0,
  });
}

const contactPattern =
  /(?:微信|VX|vx|V|v|微|TG|tg)(?:❤️|[:：\s＋+])*(@?[A-Za-z0-9_-]{5,25})|\b(1[3-9]\d{9})\b/g;

for (const channel of data.Channel || []) {
  collectUser(channel && channel.senderUser);
}

const notesBySender = new Map();
const droppedBySender = new Map();

for (const msg of data.Message || []) {
  collectUser(msg && msg.senderUser);
  const uid = msg && msg.sender !== undefined && msg.sender !== null
    ? String(msg.sender)
    : "";
  const t = msg && msg.typeInt;
  const content = (msg && msg.content) || "";

  if (t === 1 && users.has(uid)) {
    for (const match of content.matchAll(contactPattern)) {
      const val = match[1] || match[2];
      if (val) users.get(uid).text_contacts.add(val);
    }
  } else if (t === 2 && users.has(uid)) {
    users.get(uid).media_count += content
      .split(",")
      .filter((item) => item.trim()).length;
  } else if (t === 4 && users.has(uid)) {
    users.get(uid).media_count += 1;
  } else if (t === 9) {
    if (users.has(uid)) users.get(uid).note_count += 1;
    let noteObj;
    try {
      noteObj = JSON.parse(content);
    } catch {
      continue;
    }
    if (!noteObj || typeof noteObj !== "object") continue;

    const title = [];
    const texts = [];
    const images = [];
    const videos = [];
    const locs = [];
    for (const item of noteObj.items || []) {
      const itype = item && item.type;
      const ival = (item && item.content) || "";
      if (itype === "NOTE_TYPE_TITLE") title.push(ival);
      else if (itype === "NOTE_TYPE_TEXT") texts.push(ival);
      else if (itype === "NOTE_TYPE_IMAGE") images.push(ival);
      else if (itype === "NOTE_TYPE_VIDEO") {
        videos.push({
          url: ival,
          duration: item.duration,
          verify: Boolean(item.verifyVideo),
        });
      } else if (itype === "NOTE_TYPE_LOCATION") {
        locs.push({
          title: item.title,
          subTitle: item.subTitle,
          latlng: ival,
        });
      }
    }

    const toUnixSeconds = (value) => {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
    };
    const receivedTime = toUnixSeconds(msg.createTime);
    const note = {
      msgId: msg.msgId,
      createTime: toUnixSeconds(noteObj.createTime) || receivedTime,
      receivedTime: receivedTime || toUnixSeconds(noteObj.createTime),
      pairId: msg.pairId,
      sender: msg.sender,
      tags: noteObj.tags || [],
      title: title.join("\n"),
      text: texts.join("\n"),
      images,
      videos,
      locations: locs,
    };
    if (!locs.length) {
      if (!droppedBySender.has(uid)) droppedBySender.set(uid, []);
      droppedBySender.get(uid).push(note);
      continue;
    }

    if (users.has(uid)) {
      users.get(uid).media_count += images.length + videos.length;
    }
    if (!notesBySender.has(uid)) notesBySender.set(uid, []);
    notesBySender.get(uid).push(note);
  }
}

const merged = [];
const startArg = process.argv[4];
const endArg = process.argv[5];
const hasStart =
  startArg !== undefined && startArg !== "" && Number.isFinite(Number(startArg));
const hasEnd =
  endArg !== undefined && endArg !== "" && Number.isFinite(Number(endArg));
const minNoteTime = hasStart
  ? Number(startArg)
  : Math.floor(Date.now() / 1000) - 48 * 3600;
const maxNoteTime = hasEnd ? Number(endArg) : Number.POSITIVE_INFINITY;

function noteSortKey(note) {
  return String((note && note.msgId) ?? "").replace(/\D/g, "");
}

function noteContentKey(note) {
  return JSON.stringify({
    title: note.title || "",
    text: note.text || "",
    images: note.images || [],
    videos: (note.videos || []).map((item) => (item && item.url) || ""),
    locations: note.locations || [],
  });
}

function timeRangeNotes(list) {
  return (list || [])
    .filter((note) => {
      const t = Number(note.receivedTime) || Number(note.createTime);
      return t > 0 && t >= minNoteTime && t <= maxNoteTime;
    })
    .sort((a, b) => {
      const diff = Number(a.createTime) - Number(b.createTime);
      if (diff !== 0) return diff;
      const ka = noteSortKey(a);
      const kb = noteSortKey(b);
      if (ka.length !== kb.length) return ka.length - kb.length;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
}

function dedupeNotes(list) {
  const seenNoteKeys = new Set();
  return (list || []).filter((note) => {
    const key = noteContentKey(note);
    if (seenNoteKeys.has(key)) return false;
    seenNoteKeys.add(key);
    return true;
  });
}

function selectNotes(list) {
  return dedupeNotes(timeRangeNotes(list));
}

let unknownNoLocationBeforeDedupe = 0;
let unknownNoLocationAfterDedupe = 0;
for (const [uid, user] of users.entries()) {
  const account = String((user && user.account) ?? "").trim();
  if (!account) continue;
  const droppedInRange = timeRangeNotes(droppedBySender.get(uid) || []);
  unknownNoLocationBeforeDedupe += droppedInRange.length;
  unknownNoLocationAfterDedupe += dedupeNotes(droppedInRange).length;
  const notes = selectNotes(notesBySender.get(uid) || []);
  notes.forEach((note, index) => {
    merged.push({
      albumId: `${account}-${index + 1}`,
      account,
      userId: user.userId,
      nickname: user.nickname,
      phone: user.phone,
      email: user.email,
      userNumber: user.userNumber,
      text_contacts: Array.from(user.text_contacts).sort(),
      note,
    });
  });
}

fs.writeFileSync(
  outputPath,
  JSON.stringify(
    {
      albums: merged,
      unknownNoLocationBeforeDedupe,
      unknownNoLocationAfterDedupe,
    },
    null,
    2,
  ),
  "utf8",
);
console.log(
  `Wrote ${merged.length} albums (notes in selected time range, ${unknownNoLocationBeforeDedupe} -> ${unknownNoLocationAfterDedupe} notes without locations skipped) to ${outputPath}`,
);
