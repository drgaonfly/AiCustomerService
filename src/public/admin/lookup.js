"use strict";
let lookupSeq = 0;
let lookupMedia = [];
let viewerIndex = 0;

const LOOKUP_CONTACT_LABELS = {
  wechat: "微信",
  qq: "QQ",
  tg: "Telegram",
  phone: "电话",
  helper: "客服",
  cloudChat: "云聊",
  startChat: "直聊",
  uu: "UU",
  other: "其他",
};

function lkAgeText(it) {
  const raw = it?.age;
  const n = Number(String(raw ?? "").trim());
  if (!Number.isFinite(n) || n <= 0) return raw ? String(raw) : "";
  const year = new Date().getFullYear();
  const plausible = (a) => a >= 18 && a <= 60;
  let age = 0;
  if (n <= 99) {
    const fromBirth = year - (n >= 50 ? 1900 + n : 2000 + n);
    if (plausible(fromBirth)) age = fromBirth;
  } else if (n > 1900) {
    const fromBirth = year - n;
    if (plausible(fromBirth)) age = fromBirth;
  } else if (plausible(n)) {
    age = n;
  }
  return age ? `${age} 岁（原始值 ${raw}）` : String(raw);
}

function lkFmtDate(v) {
  if (!v) return "";
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  return d.toLocaleString("zh-CN", { hour12: false });
}

function lkField(label, value, full) {
  if (value === null || value === undefined || String(value).trim() === "") return "";
  return `<div class="lk-field${full ? " full" : ""}"><div class="lk-k">${esc(label)}</div><div class="lk-v">${value}</div></div>`;
}

function lkPriceText(it) {
  const parts = [];
  const price = Number(it?.price);
  if (Number.isFinite(price) && price > 0) parts.push(`价格 ¥${price}`);
  const priceP = Number(it?.priceP);
  const durP = Number(it?.pricePDuration);
  if (Number.isFinite(priceP) && priceP > 0) {
    parts.push(`价格P ¥${priceP}${durP > 0 ? ` / ${durP} 分钟` : ""}`);
  }
  const pricePP = Number(it?.pricePP);
  const durPP = Number(it?.pricePPDuration);
  if (Number.isFinite(pricePP) && pricePP > 0) {
    parts.push(`价格PP ¥${pricePP}${durPP > 0 ? ` / ${durPP} 分钟` : ""}`);
  }
  return parts.join(" · ");
}

function lkAccountFromCode(code) {
  const s = String(code ?? "").trim().replace(/^[Tt]\s*/, "");
  const m = /^(.+)-\d+$/.exec(s);
  return m ? m[1] : "";
}

function lkContactsHtml(it, account) {
  const rows = [];
  const push = (label, value) => {
    rows.push(
      `<button type="button" class="lk-field lk-copy-field" data-copy="${esc(value)}" title="点击复制"><div class="lk-k">${esc(label)} <span class="lk-copy-hint">复制</span></div><div class="lk-v">${esc(value)}</div></button>`,
    );
  };
  const accountValue = String(account ?? "").trim();
  if (accountValue) push("账号", accountValue);
  const c = it?.contact;
  if (c && typeof c === "object" && !Array.isArray(c)) {
    Object.entries(LOOKUP_CONTACT_LABELS).forEach(([k, label]) => {
      const v = c[k];
      if (typeof v === "string" || typeof v === "number") {
        if (String(v).trim() !== "") push(label, String(v).trim());
      }
    });
    Object.keys(c).forEach((k) => {
      if (k in LOOKUP_CONTACT_LABELS) return;
      const v = c[k];
      if (typeof v === "string" || typeof v === "number") {
        if (String(v).trim() !== "") push(k, String(v).trim());
      }
    });
  }
  if (!rows.length) return `<div class="hint" style="margin:0">暂无联系方式</div>`;
  return `<div class="lk-grid">${rows.join("")}</div>`;
}

function lkMediaHtml(album) {
  const images = (Array.isArray(album?.images) ? album.images : []).filter((m) => m && m.url);
  const videos = (Array.isArray(album?.videos) ? album.videos : []).filter((m) => m && m.url);
  lookupMedia = [
    ...images.map((m) => ({ type: "image", url: m.url })),
    ...videos.map((m) => ({ type: "video", url: m.url })),
  ];
  const blocks = [];
  if (images.length) {
    blocks.push(
      `<div class="lk-sec-title">图片（${images.length}）</div><div class="lk-media">` +
        images
          .map(
            (m, i) =>
              `<button type="button" class="lk-thumb-btn" data-viewer-index="${i}"><img class="lk-thumb" src="${esc(m.url)}" alt="" loading="lazy" /></button>`,
          )
          .join("") +
        `</div>`,
    );
  }
  if (videos.length) {
    const offset = images.length;
    blocks.push(
      `<div class="lk-sec-title">视频（${videos.length}）</div><div class="lk-media">` +
        videos
          .map(
            (m, i) =>
              `<button type="button" class="lk-thumb-btn" data-viewer-index="${offset + i}"><video class="lk-thumb" src="${esc(m.url)}" preload="metadata" muted></video><span class="lk-play">▶</span></button>`,
          )
          .join("") +
        `</div>`,
    );
  }
  return blocks.join("");
}

function renderLookupResult(data) {
  const el = $("lookupResult");
  const album = data?.album || {};
  const tags = (Array.isArray(album.serviceTags) ? album.serviceTags : []).filter(Boolean);
  const loc = [album.province, album.city, album.area].filter(Boolean).join(" ");
  const tagLabel = Number(data?.priceTag) === 1 ? "中圈" : "大圈";

  const specs = [lkAgeText(album)];
  if (Number(album.height) > 0) specs.push(`身高 ${album.height} cm`);
  if (album.bust) specs.push(`胸围 ${album.bust} 杯`);
  if (Number(album.weight) > 0) specs.push(`体重 ${album.weight} kg`);

  const fields = [
    lkField("年龄", esc(lkAgeText(album))),
    lkField("身高", Number(album.height) > 0 ? `${esc(album.height)} cm` : ""),
    lkField("胸围", album.bust ? `${esc(album.bust)} 杯` : ""),
    lkField("体重", Number(album.weight) > 0 ? `${esc(album.weight)} kg` : ""),
    lkField("地区", esc(loc)),
    lkField("分类", esc(tagLabel)),
    lkField("价格", esc(lkPriceText(album))),
    lkField("浏览量", Number(album.views) > 0 ? esc(String(album.views)) : ""),
    lkField("上传时间", esc(album.createTime || "")),
    lkField("更新时间", esc(album.updateTime || "")),
    lkField("同步时间", esc(lkFmtDate(data?.syncedAt))),
    lkField("首次入库", esc(lkFmtDate(data?.firstSeenAt))),
    lkField("最近见到", esc(lkFmtDate(data?.lastSeenAt))),
    lkField("标签", tags.length ? tags.map((t) => `<span class="lk-chip">${esc(t)}</span>`).join("") : "", true),
    lkField("描述", album.description ? esc(String(album.description)).replace(/\n/g, "<br/>") : "", true),
  ]
    .filter(Boolean)
    .join("");

  el.innerHTML = `<div class="lookup-result">
    <div class="lk-head">
      <span class="lk-name">${esc(album.name || "未命名")}</span>
      <span class="lk-tag${Number(data?.priceTag) === 1 ? "" : " dq"}">${esc(tagLabel)}</span>
      ${album.isVerify ? `<span class="lk-tag dq">已认证</span>` : ""}
      ${album.isTop ? `<span class="lk-tag dq">置顶</span>` : ""}
    </div>
    <div class="lk-grid">${fields}</div>
    <div class="lk-sec-title">联系方式</div>
    ${lkContactsHtml(album, data?.isLocal ? lkAccountFromCode(album.id || album.albumId) : "")}
    ${lkMediaHtml(album)}
    <!-- <details class="lk-raw"><summary>原始数据 JSON</summary><pre>${esc(JSON.stringify(album, null, 2))}</pre></details> -->
  </div>`;
}

function stopViewerMedia() {
  const stage = $("viewerStage");
  stage.querySelectorAll("video").forEach((v) => {
    try { v.pause(); } catch {}
  });
}

function renderViewer() {
  const item = lookupMedia[viewerIndex];
  const stage = $("viewerStage");
  stopViewerMedia();
  if (!item) return;
  stage.innerHTML =
    item.type === "video"
      ? `<video src="${esc(item.url)}" controls autoplay playsinline></video>`
      : `<img src="${esc(item.url)}" alt="" />`;
  $("viewerCount").textContent = `${viewerIndex + 1} / ${lookupMedia.length}`;
  const multi = lookupMedia.length > 1;
  $("viewerPrev").hidden = !multi;
  $("viewerNext").hidden = !multi;
}

function openViewer(index) {
  if (!lookupMedia.length) return;
  viewerIndex = index;
  renderViewer();
  $("mediaViewer").hidden = false;
  document.body.style.overflow = "hidden";
}

function closeViewer() {
  stopViewerMedia();
  $("viewerStage").innerHTML = "";
  $("mediaViewer").hidden = true;
  document.body.style.overflow = "";
}

function stepViewer(delta) {
  if (lookupMedia.length <= 1) return;
  viewerIndex = (viewerIndex + delta + lookupMedia.length) % lookupMedia.length;
  renderViewer();
}

$("viewerPrev").addEventListener("click", () => stepViewer(-1));
$("viewerNext").addEventListener("click", () => stepViewer(1));
$("mediaViewer").addEventListener("click", (e) => {
  if (e.target.closest("[data-viewer-close]")) closeViewer();
});
document.addEventListener("keydown", (e) => {
  if ($("mediaViewer").hidden) return;
  if (e.key === "Escape") closeViewer();
  else if (e.key === "ArrowLeft") stepViewer(-1);
  else if (e.key === "ArrowRight") stepViewer(1);
});
$("lookupResult").addEventListener("click", (e) => {
  const copyBtn = e.target.closest("[data-copy]");
  if (copyBtn) {
    copyText(copyBtn.dataset.copy || "");
    return;
  }
  const btn = e.target.closest("[data-viewer-index]");
  if (!btn) return;
  openViewer(Number(btn.dataset.viewerIndex));
});

async function runLookup() {
  const input = $("lookupId");
  const id = input.value.trim();
  if (!id) {
    toast("请输入编号");
    input.focus();
    return;
  }
  const seq = ++lookupSeq;
  const btn = $("lookupBtn");
  btn.disabled = true;
  $("lookupResult").innerHTML = `<div class="empty">查询中…</div>`;
  try {
    const res = await fetch(`/api/admin/ai/albums/lookup?id=${encodeURIComponent(id)}`);
    const payload = await res.json();
    if (seq !== lookupSeq) return;
    if (!res.ok || !payload.success) throw new Error(payload.message || "查询失败");
    renderLookupResult(payload.data || {});
  } catch (err) {
    if (seq !== lookupSeq) return;
    $("lookupResult").innerHTML = `<div class="empty">${esc(err?.message || "查询失败")}</div>`;
  } finally {
    if (seq === lookupSeq) btn.disabled = false;
  }
}

$("lookupBtn").addEventListener("click", runLookup);
$("lookupId").addEventListener("keydown", (e) => {
  if (e.key === "Enter") runLookup();
});
