"use strict";
let provinceRows = [];
let provinceRowsByTag = {};
let cityRows = [];
let cityExpanded = false;
let analyticsPriceTag = "all";
let analyticsRequestSeq = 0;
let chinaMapPromise = null;
let chinaMapNames = {};
let provinceChart = null;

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

function renderCityRank() {
  renderDistList($("analyticsCities"), cityExpanded ? cityRows : cityRows.slice(0, 10));
  const btn = $("toggleCities");
  btn.hidden = cityRows.length <= 10;
  btn.textContent = cityExpanded ? "收起" : `展开全部（${cityRows.length}）`;
}

function normalizeProvinceName(name) {
  return String(name || "")
    .trim()
    .replace(/(壮族自治区|回族自治区|维吾尔自治区|特别行政区|自治区|省|市)$/, "");
}

function ensureChinaMap() {
  if (typeof echarts === "undefined") {
    return Promise.reject(new Error("图表库加载失败"));
  }
  if (!chinaMapPromise) {
    chinaMapPromise = fetch("/admin/vendor/china.json?v=20261217-12")
      .then((res) => {
        if (!res.ok) throw new Error("地图数据加载失败");
        return res.json();
      })
      .then((geo) => {
        geo.features = (geo.features || []).filter((f) => {
          const props = f?.properties || {};
          return props.name && props.adchar !== "JD";
        });
        geo.features.forEach((f) => {
          const g = f?.geometry;
          const name = f?.properties?.name;
          if (g?.type !== "MultiPolygon") return;
          if (name === "海南省" || name === "台湾省") {
            let best = null;
            let bestArea = -1;
            g.coordinates.forEach((poly) => {
              let mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity;
              const walk = (pt) => {
                if (typeof pt[0] === "number") {
                  mnx = Math.min(mnx, pt[0]);
                  mxx = Math.max(mxx, pt[0]);
                  mny = Math.min(mny, pt[1]);
                  mxy = Math.max(mxy, pt[1]);
                } else {
                  pt.forEach(walk);
                }
              };
              walk(poly);
              const area = (mxx - mnx) * (mxy - mny);
              if (area > bestArea) {
                bestArea = area;
                best = poly;
              }
            });
            g.coordinates = best ? [best] : [];
            return;
          }
          g.coordinates = g.coordinates.filter((poly) => {
            let mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity;
            const walk = (pt) => {
              if (typeof pt[0] === "number") {
                mnx = Math.min(mnx, pt[0]);
                mxx = Math.max(mxx, pt[0]);
                mny = Math.min(mny, pt[1]);
                mxy = Math.max(mxy, pt[1]);
              } else {
                pt.forEach(walk);
              }
            };
            walk(poly);
            const area = (mxx - mnx) * (mxy - mny);
            return !(mxy < 21.6 && area < 1);
          });
        });
        chinaMapNames = {};
        (geo.features || []).forEach((f) => {
          const full = f?.properties?.name;
          if (full) chinaMapNames[normalizeProvinceName(full)] = full;
        });
        echarts.registerMap("china", geo);
        return geo;
      })
      .catch((err) => {
        chinaMapPromise = null;
        throw err;
      });
  }
  return chinaMapPromise;
}

function buildProvinceMapData() {
  const values = new Map();
  currentProvinceRows().forEach((p) => {
    const full = chinaMapNames[normalizeProvinceName(p.province)];
    if (!full) return;
    const cur = values.get(full) || { count: 0, ratio: 0 };
    cur.count += Number(p.count) || 0;
    cur.ratio += Number(p.ratio) || 0;
    values.set(full, cur);
  });
  return Object.values(chinaMapNames).map((name) => {
    const item = values.get(name);
    return {
      name,
      value: item ? item.count : 0,
      ratio: item ? item.ratio : 0,
    };
  });
}

async function renderProvinceMap() {
  const el = $("analyticsProvinceMap");
  if (!el) return;
  try {
    await ensureChinaMap();
    if (!provinceChart) {
      provinceChart = echarts.init(el);
      window.addEventListener("resize", () => provinceChart?.resize());
    }
    const data = buildProvinceMapData();
    const max = Math.max(1, ...data.map((d) => d.value));
    provinceChart.setOption(
      {
        tooltip: {
          trigger: "item",
          backgroundColor: "#1f2732",
          borderColor: "#263140",
          borderWidth: 1,
          textStyle: { color: "#e8edf4", fontSize: 12 },
          formatter: (params) => {
            const val = Number(params.value) || 0;
            const ratio = Number(params.data?.ratio) || 0;
            return `${params.name}<br/>数量：${val}（${fmtRatio(ratio)}）`;
          },
        },
        visualMap: {
          min: 0,
          max,
          left: 10,
          bottom: 8,
          calculable: false,
          itemWidth: 10,
          itemHeight: 70,
          textStyle: { color: "#8b97a8", fontSize: 11 },
          inRange: { color: ["#1b2533", "#3a3222", "#8b6530", "#e9b872"] },
        },
        series: [
          {
            type: "map",
            map: "china",
            roam: false,
            zoom: 1.2,
            selectedMode: false,
            label: {
              show: true,
              color: "#e8edf4",
              fontSize: 10,
              lineHeight: 13,
              textBorderColor: "#141a22",
              textBorderWidth: 2,
              formatter: (params) => {
                const name = normalizeProvinceName(params.name);
                const val = Number(params.value) || 0;
                return val > 0 ? `${name}\n${val}` : name;
              },
            },
            itemStyle: {
              areaColor: "#1a212c",
              borderColor: "#2f3d50",
              borderWidth: 1,
            },
            emphasis: {
              label: {
                show: true,
                color: "#fff",
                fontSize: 10,
                formatter: (params) => {
                  const name = normalizeProvinceName(params.name);
                  const val = Number(params.value) || 0;
                  return val > 0 ? `${name}\n${val}` : name;
                },
              },
              itemStyle: {
                areaColor: "#c99547",
                borderColor: "#f2d49b",
                borderWidth: 1,
              },
            },
            data,
          },
        ],
      },
      true,
    );
    provinceChart.resize();
  } catch (err) {
    el.innerHTML = `<div class="empty">${esc(err?.message || "地图加载失败")}</div>`;
  }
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
  provinceRows = Array.isArray(data.provinces) ? data.provinces : [];
  provinceRowsByTag = data.provincesByTag || {};
  cityRows = (Array.isArray(data.cities) ? data.cities : []).map((c) => ({
    name: c.label || c.city,
    count: c.count,
    ratio: c.ratio,
  }));
  renderCityRank();
  renderProvinceMap();
  renderAnalyticsRuns(data.recentRuns || []);
}

function currentProvinceRows() {
  if (analyticsPriceTag === "all") return provinceRows;
  const rows = provinceRowsByTag?.[analyticsPriceTag];
  return Array.isArray(rows) ? rows : [];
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
  renderProvinceMap();
});
$("toggleCities").addEventListener("click", () => {
  cityExpanded = !cityExpanded;
  renderCityRank();
});
