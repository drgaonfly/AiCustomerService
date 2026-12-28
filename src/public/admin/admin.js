"use strict";
let activeTab = "config";

function switchTab(name) {
  activeTab = name;
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === name);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${name}`);
  });
  if (name === "messages") loadMessages();
  if (name === "bots") loadBots();
  if (name === "sync") loadSync();
  if (name === "media-compress") loadMediaCompress();
  if (name === "analytics") loadAnalytics();
  if (name === "local-import") loadLocalImport();
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

loadConfig().then(fetchModels);
loadBots();
loadSync();
setInterval(() => {
  loadBots();
  if (!dirty) loadConfig();
  if (activeTab === "messages") loadMessages();
  if (activeTab === "analytics") loadAnalytics();
}, 15000);
setInterval(() => {
  if (activeTab === "sync") loadSync();
  if (activeTab === "media-compress") loadMediaCompress();
  if (activeTab === "local-import") pollLocalImportJob();
}, 2000);
