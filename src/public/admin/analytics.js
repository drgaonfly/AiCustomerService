"use strict";
let provinceRows = [];
let provinceRowsByTag = {};
let citiesByProvince = {};
let citiesByProvinceByTag = {};
let analyticsBySource = {};
let analyticsPriceTag = "all";
let analyticsSource = "all";
const ALL_REGION = "全国";
let analyticsSelectedProvince = ALL_REGION;
let analyticsRequestSeq = 0;

function fmtRatio(ratio) {
  const n = Number(ratio);
  if (!Number.isFinite(n) || n <= 0) return "0%";
  const pct = n * 100;
  return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

function tagCountOf(list, priceTag) {
  const hit = (Array.isArray(list) ? list : []).find(
    (r) => Number(r.priceTag) === Number(priceTag),
  );
  return Number(hit?.count) || 0;
}

function renderAnalyticsPriceTags(items, sources) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    $("analyticsPriceTags").innerHTML = `<div class="empty">暂无分类数据</div>`;
    return;
  }
  const scraperTags = sources?.scraper?.priceTags || [];
  const localTags = sources?.local?.priceTags || [];
  const max = Math.max(...list.map((r) => Number(r.count) || 0), 1);
  $("analyticsPriceTags").innerHTML = list
    .map((r) => {
      const count = Number(r.count) || 0;
      const width = Math.max(2, Math.round((count / max) * 100));
      const scraperCount = tagCountOf(scraperTags, r.priceTag);
      const localCount = tagCountOf(localTags, r.priceTag);
      return `<div class="analytics-tag-row">
        <div class="tag-name">${esc(r.label || r.priceTag)}</div>
        <div class="dist-bar"><i style="width:${width}%"></i></div>
        <div class="tag-val"><b>${count}</b>${esc(fmtRatio(r.ratio))}<span class="tag-split">爬虫 ${scraperCount} · 本地导入 ${localCount}</span></div>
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

function currentSourceData() {
  if (analyticsSource === "all") {
    return {
      provinces: provinceRows,
      provincesByTag: provinceRowsByTag,
      citiesByProvince,
      citiesByProvinceByTag,
    };
  }
  return (
    analyticsBySource?.[analyticsSource] || {
      provinces: [],
      provincesByTag: {},
      citiesByProvince: {},
      citiesByProvinceByTag: {},
    }
  );
}

function currentProvinceRows() {
  const data = currentSourceData();
  if (analyticsPriceTag === "all") return data.provinces || [];
  const rows = data.provincesByTag?.[analyticsPriceTag];
  return Array.isArray(rows) ? rows : [];
}

function currentCitiesByProvince() {
  const data = currentSourceData();
  if (analyticsPriceTag === "all") return data.citiesByProvince || {};
  return data.citiesByProvinceByTag?.[analyticsPriceTag] || {};
}

function heatRgb(t) {
  const stops = [
    [26, 33, 44],
    [57, 50, 35],
    [139, 101, 48],
    [233, 184, 114],
  ];
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = stops[i];
  const b = stops[i + 1];
  const rgb = a.map((v, idx) => Math.round(v + (b[idx] - v) * f));
  return `rgb(${rgb.join(",")})`;
}

function renderProvinceList() {
  const el = $("analyticsProvinceList");
  const rows = currentProvinceRows();
  if (!rows.length) {
    el.innerHTML = `<div class="empty">暂无省份数据</div>`;
    return;
  }
  const keyword = ($("analyticsProvinceSearch").value || "").trim().toLowerCase();
  const filtered = keyword
    ? rows.filter((r) =>
        String(r.province || "").toLowerCase().includes(keyword),
      )
    : rows;
  const showAll = !keyword || ALL_REGION.toLowerCase().includes(keyword);
  if (!filtered.length && !showAll) {
    el.innerHTML = `<div class="empty">未找到匹配省份</div>`;
    return;
  }
  const max = Math.max(...rows.map((r) => Number(r.count) || 0), 1);
  const logMax = Math.log1p(max);
  const total = rows.reduce((sum, r) => sum + (Number(r.count) || 0), 0);
  const allHtml = showAll
    ? `<button type="button" class="province-heat nationwide${analyticsSelectedProvince === ALL_REGION ? " active" : ""}" data-province="${ALL_REGION}" title="${ALL_REGION}：${total} albums">
        <span class="province-heat-name">${ALL_REGION}</span>
        <span class="province-heat-val">${total}</span>
      </button>`
    : "";
  el.innerHTML =
    allHtml +
    filtered
      .map((r) => {
        const name = String(r.province || "未知");
        const count = Number(r.count) || 0;
        const t = logMax > 0 ? Math.log1p(count) / logMax : 0;
        const bg = heatRgb(t);
        const color = t > 0.82 ? "#241a08" : "#e8edf4";
        const active = name === analyticsSelectedProvince ? " active" : "";
        return `<button type="button" class="province-heat${active}" data-province="${esc(name)}" style="background:${bg};color:${color}" title="${esc(name)}：${count} albums">
        <span class="province-heat-name">${esc(name)}</span>
        <span class="province-heat-val">${count}</span>
      </button>`;
      })
      .join("");
}

function cityRowsForProvince(cityMap, province) {
  if (province !== ALL_REGION) {
    return Array.isArray(cityMap[province]) ? cityMap[province] : [];
  }
  const totals = new Map();
  for (const list of Object.values(cityMap)) {
    if (!Array.isArray(list)) continue;
    for (const r of list) {
      const name = String(r.city || "未知");
      totals.set(name, (totals.get(name) || 0) + (Number(r.count) || 0));
    }
  }
  return [...totals.entries()]
    .filter(([, count]) => count > 0)
    .map(([city, count]) => ({ city, count }))
    .sort((a, b) => b.count - a.count);
}

function renderCityList() {
  const el = $("analyticsCityList");
  const title = $("analyticsCityTitle");
  const meta = $("analyticsCityCount");
  const province = analyticsSelectedProvince;
  title.textContent = province ? `${province} · 城市` : "城市";
  const cityMap = currentCitiesByProvince();
  const rows = cityRowsForProvince(cityMap, province);
  meta.textContent = rows.length ? `${rows.length} 个城市` : "";
  if (!province) {
    el.innerHTML = `<div class="empty">请选择左侧省份</div>`;
    return;
  }
  if (!rows.length) {
    el.innerHTML = `<div class="empty">暂无城市数据</div>`;
    return;
  }
  const max = Math.max(...rows.map((r) => Number(r.count) || 0), 1);
  el.innerHTML = rows
    .map((r) => {
      const name = String(r.city || "未知");
      const count = Number(r.count) || 0;
      const width = Math.max(2, Math.round((count / max) * 100));
      return `<div class="city-row">
        <div class="city-name" title="${esc(name)}">${esc(name)}</div>
        <div class="dist-bar"><i style="width:${width}%"></i></div>
        <div class="city-count"><b>${count}</b></div>
      </div>`;
    })
    .join("");
}

function renderRegionDistribution() {
  const rows = currentProvinceRows();
  if (
    analyticsSelectedProvince !== ALL_REGION &&
    !rows.some((r) => r.province === analyticsSelectedProvince)
  ) {
    analyticsSelectedProvince = ALL_REGION;
  }
  renderProvinceList();
  renderCityList();
}

function localRunRegionsText(run) {
  return (Array.isArray(run?.regions) ? run.regions : [])
    .map((x) => {
      const name = String(x.city || x.province || "未知地区").trim();
      const count = Number(x.count) || 0;
      if (x.beforeDedupe !== undefined && x.beforeDedupe !== null) {
        return `${name} 去重前 ${Number(x.beforeDedupe) || 0} / 去重后 ${count}`;
      }
      return `${name} ${count} 条`;
    })
    .join("、");
}

function localRunStatus(status) {
  return status === "success"
    ? { label: "成功", cls: "on" }
    : { label: "失败", cls: "off" };
}

function localRunTagLabel(priceTag) {
  return priceTag === 1 ? "中圈" : priceTag === 2 ? "大圈" : "";
}

function renderAnalyticsLocalLatest(run) {
  const box = $("analyticsLocalLatest");
  if (!box) return;
  if (!run) {
    box.innerHTML = `<div class="empty">暂无导入记录</div>`;
    return;
  }
  const status = localRunStatus(run.status);
  const noteCount = Number(run.noteCount) || 0;
  const mediaDone = Number(run.mediaDone) || 0;
  const mediaTotal = Number(run.mediaTotal) || 0;
  const mediaFailed = Number(run.mediaFailed) || 0;
  const tagLabel = localRunTagLabel(run.priceTag);
  const windowLabel =
    Number(run.windowMinutes) > 0 ? `最近 ${run.windowMinutes} 分钟` : "";
  const regionsText = localRunRegionsText(run);
  box.innerHTML = `<div class="change-cards">
    <div class="change-card add">
      <div class="k">导入成功</div>
      <div class="v">${noteCount}</div>
      <div class="r">${esc(tagLabel || "本地导入")}</div>
    </div>
    <div class="change-card upd">
      <div class="k">媒体成功</div>
      <div class="v">${mediaDone}</div>
      <div class="r">共 ${mediaTotal} 个媒体</div>
    </div>
    <div class="change-card${mediaFailed ? " del" : ""}">
      <div class="k">媒体失败</div>
      <div class="v">${mediaFailed}</div>
      <div class="r">${mediaFailed ? "需检查失败媒体" : "无失败"}</div>
    </div>
    <div class="change-card">
      <div class="k">耗时</div>
      <div class="v" style="font-size:15px">${esc(fmtDuration(run.durationMs))}</div>
      <div class="r">${esc(fmtDateTime(run.startedAt))}</div>
    </div>
  </div>
  ${regionsText ? `<div class="hint" style="margin-top:8px;line-height:1.6">地区：${esc(regionsText)}</div>` : ""}
  <div class="hint" style="margin-top:8px;line-height:1.6">
    最近导入：${esc(fmtDateTime(run.finishedAt || run.startedAt))} ·
    <span class="status ${status.cls}"><span class="dot"></span>${esc(status.label)}</span>
    · 账号 ${esc(run.account || run.file || "-")}${tagLabel ? ` · ${esc(tagLabel)}` : ""}${windowLabel ? ` · ${esc(windowLabel)}` : ""}
  </div>
  ${run.error ? `<div class="now warn" style="margin-top:8px">导入失败：${esc(run.error)}</div>` : ""}`;
}

function renderAnalyticsLocalRuns(runs) {
  const list = Array.isArray(runs) ? runs : [];
  const box = $("analyticsLocalRuns");
  if (!box) return;
  if (!list.length) {
    box.innerHTML = `<div class="empty">暂无导入记录</div>`;
    return;
  }
  box.innerHTML = list
    .map((r) => {
      const status = localRunStatus(r.status);
      const regionsText = localRunRegionsText(r);
      const tagLabel = localRunTagLabel(r.priceTag);
      const subParts = [
        `账号 ${r.account || r.file || "-"}`,
        tagLabel,
        regionsText ? `地区 ${regionsText}` : "",
        `导入 ${Number(r.noteCount) || 0} 条`,
        `媒体 ${Number(r.mediaDone) || 0} / ${Number(r.mediaTotal) || 0}`,
        Number(r.mediaFailed) ? `媒体失败 ${r.mediaFailed}` : "",
        `耗时 ${fmtDuration(r.durationMs)}`,
      ].filter(Boolean);
      return `<div class="run-item">
        <div class="run-main">
          <div class="run-title">
            <span class="status ${status.cls}"><span class="dot"></span>${esc(status.label)}</span>
            <span>${esc(fmtDateTime(r.finishedAt || r.startedAt))}</span>
          </div>
          <div class="run-sub">${esc(subParts.join(" · "))}</div>
          ${r.error ? `<div class="run-error">${esc(r.error)}</div>` : ""}
        </div>
        <div class="run-right">${esc(Number(r.noteCount) || 0)} 条</div>
      </div>`;
    })
    .join("");
}

function renderAnalytics(data) {
  const ov = data.overview || {};
  const sources = ov.sources || {};
  const scraperOv = sources.scraper || {};
  const localOv = sources.local || {};
  $("analyticsSummary").innerHTML = [
    `<span class="stat">总数据量<b>${ov.total ?? 0}</b></span>`,
    `<span class="stat">爬虫数据<b>${scraperOv.total ?? 0}</b></span>`,
    `<span class="stat">本地导入<b>${localOv.total ?? 0}</b></span>`,
    `<span class="stat">覆盖省份<b>${ov.provinceCount ?? 0}</b></span>`,
    `<span class="stat">覆盖城市<b>${ov.cityCount ?? 0}</b></span>`,
    `<span class="stat">最近爬虫同步<b>${esc(ov.lastSyncedAt ? fmtDateTime(ov.lastSyncedAt) : "暂无")}</b></span>`,
    `<span class="stat">最近本地导入<b>${esc(localOv.lastSyncedAt ? fmtDateTime(localOv.lastSyncedAt) : "暂无")}</b></span>`,
  ].join("");
  $("analyticsUpdatedAt").textContent = `刷新于 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
  renderAnalyticsPriceTags(ov.priceTags || [], sources);
  renderAnalyticsLatest(data.latestRun || null);
  renderAnalyticsLocalLatest(data.latestLocalRun || null);
  provinceRows = Array.isArray(data.provinces) ? data.provinces : [];
  provinceRowsByTag = data.provincesByTag || {};
  citiesByProvince = data.citiesByProvince || {};
  citiesByProvinceByTag = data.citiesByProvinceByTag || {};
  analyticsBySource = data.bySource || {};
  renderRegionDistribution();
  renderAnalyticsRuns(data.recentRuns || []);
  renderAnalyticsLocalRuns(data.recentLocalRuns || []);
}

async function loadAnalytics() {
  const seq = ++analyticsRequestSeq;
  try {
    const res = await fetch("/api/admin/ai/analytics");
    const payload = await res.json();
    if (!res.ok || !payload.success) throw new Error(payload.message || "加载失败");
    if (seq !== analyticsRequestSeq) return;
    renderAnalytics(payload.data || {});
  } catch (err) {
    if (seq !== analyticsRequestSeq) return;
    $("analyticsSummary").innerHTML = `<div class="empty">${esc(err?.message || "加载数据分析失败")}</div>`;
  }
}

$("refreshAnalytics").addEventListener("click", loadAnalytics);
$("analyticsPriceTagFilter").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-tag]");
  if (!btn) return;
  const tag = btn.dataset.tag || "all";
  if (tag === analyticsPriceTag) return;
  analyticsPriceTag = tag;
  $("analyticsPriceTagFilter").querySelectorAll("button[data-tag]").forEach((b) => {
    b.classList.toggle("active", b === btn);
  });
  renderRegionDistribution();
});
$("analyticsSourceFilter").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-source]");
  if (!btn) return;
  const source = btn.dataset.source || "all";
  if (source === analyticsSource) return;
  analyticsSource = source;
  $("analyticsSourceFilter").querySelectorAll("button[data-source]").forEach((b) => {
    b.classList.toggle("active", b === btn);
  });
  renderRegionDistribution();
});
$("analyticsProvinceSearch").addEventListener("input", renderProvinceList);
$("analyticsProvinceList").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-province]");
  if (!btn) return;
  const province = btn.dataset.province || "";
  if (province === analyticsSelectedProvince) return;
  analyticsSelectedProvince = province;
  renderProvinceList();
  renderCityList();
});
