"use strict";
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

$("refreshAnalytics").addEventListener("click", loadAnalytics);
