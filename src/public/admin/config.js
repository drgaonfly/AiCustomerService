"use strict";
let providerPresets = {};
let providerList = [];
let dirty = false;
let liveModels = [];
let modelsError = "";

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

function renderConfig(data) {
  const siteName = data.websiteName || "AI 客服管理";
  document.title = siteName;
  const siteHeading = $("siteName");
  if (siteHeading) siteHeading.textContent = siteName;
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
["baseUrl", "knowledge", "model", "basePrice"].forEach((id) => {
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
$("refreshModels").addEventListener("click", fetchModels);
$("enabled").addEventListener("change", () => {
  // 开关单独保存，避免用户忘记点保存
  saveConfig();
});
