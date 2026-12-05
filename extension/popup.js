const {
  DEFAULT_SETTINGS,
  POPUP_MAX_TEXT_LENGTH,
  SESSION_DRAFT_KEY,
  LANGUAGES,
  PROVIDERS,
  parseTemperature,
  sanitizeSettings,
  isSettingsReady
} = globalThis.LingoLensShared;

const elements = Object.fromEntries([
  "connectionState", "sourceLanguage", "swapLanguages", "targetLanguage", "sourceText",
  "clearTextButton", "characterCount", "characterLimit", "translateButton", "resultPanel",
  "resultStatus", "resultText", "copyButton", "translateMessage", "settingsForm", "provider",
  "model", "endpoint", "apiKey", "toggleApiKey", "autoTranslate", "showOriginal", "stream",
  "maxSelectionLength", "temperature", "settingsMessage", "testButton", "saveButton"
].map((id) => [id, document.getElementById(id)]));

let settings = { ...DEFAULT_SETTINGS };
let activePort = null;
let translating = false;
let busySettingsAction = false;
let copyTimer = null;
let copyPreviousStatus = "译文";
let draftSaveTimer = null;

init();

async function init() {
  populateLanguages();
  elements.characterLimit.textContent = String(POPUP_MAX_TEXT_LENGTH);
  bindEvents();

  const [loadedSettings, draftData] = await Promise.all([
    chrome.runtime.sendMessage({ type: "GET_SETTINGS" })
      .catch((error) => ({ error: error?.message || "无法读取扩展设置" })),
    chrome.storage?.session?.get(SESSION_DRAFT_KEY).catch(() => null)
  ]);

  if (draftData && typeof draftData[SESSION_DRAFT_KEY] === "string" && draftData[SESSION_DRAFT_KEY]) {
    elements.sourceText.value = draftData[SESSION_DRAFT_KEY].slice(0, POPUP_MAX_TEXT_LENGTH);
  }

  if (!loadedSettings || loadedSettings.error) {
    setMessage(elements.translateMessage, loadedSettings?.error || "无法读取扩展设置", "error");
    applySettings(DEFAULT_SETTINGS);
    return;
  }

  applySettings(sanitizeSettings(loadedSettings));
}

function populateLanguages() {
  for (const [code, label] of LANGUAGES) {
    elements.sourceLanguage.add(new Option(label, code));
    if (code !== "auto") {
      elements.targetLanguage.add(new Option(label, code));
    }
  }
}

function bindEvents() {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => switchTab(tab.dataset.tab));
  });

  elements.sourceText.addEventListener("input", () => {
    updateCharacterCount();
    scheduleDraftSave();
  });

  elements.sourceText.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (!translating) translate();
    }
  });

  elements.clearTextButton.addEventListener("click", clearSourceText);
  elements.swapLanguages.addEventListener("click", swapLanguages);

  elements.translateButton.addEventListener("click", () => {
    if (translating) {
      cancelTranslation();
    } else {
      translate();
    }
  });

  elements.copyButton.addEventListener("click", copyTranslation);
  elements.settingsForm.addEventListener("submit", saveSettingsFromForm);
  elements.testButton.addEventListener("click", testConnection);
  elements.provider.addEventListener("change", applyProviderPreset);
  elements.endpoint.addEventListener("input", syncProviderFromEndpoint);
  elements.toggleApiKey.addEventListener("click", toggleApiKeyVisibility);

  elements.targetLanguage.addEventListener("change", () => {
    settings.targetLanguage = elements.targetLanguage.value;
    updateSwapButtonState();
    chrome.storage.local.set({ targetLanguage: elements.targetLanguage.value }).catch(() => {});
  });

  elements.sourceLanguage.addEventListener("change", () => {
    settings.sourceLanguage = elements.sourceLanguage.value;
    updateSwapButtonState();
    chrome.storage.local.set({ sourceLanguage: elements.sourceLanguage.value }).catch(() => {});
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.targetLanguage?.newValue && changes.targetLanguage.newValue !== elements.targetLanguage.value) {
      elements.targetLanguage.value = changes.targetLanguage.newValue;
      settings.targetLanguage = changes.targetLanguage.newValue;
      updateSwapButtonState();
    }
    if (changes.sourceLanguage?.newValue && changes.sourceLanguage.newValue !== elements.sourceLanguage.value) {
      elements.sourceLanguage.value = changes.sourceLanguage.newValue;
      settings.sourceLanguage = changes.sourceLanguage.newValue;
      updateSwapButtonState();
    }
  });
}

function switchTab(name) {
  document.querySelectorAll(".tab").forEach((tab) => {
    const active = tab.dataset.tab === name;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".view").forEach((view) => view.classList.remove("is-active"));
  document.getElementById(`${name}View`)?.classList.add("is-active");
}

function applySettings(value) {
  settings = sanitizeSettings(value);
  elements.sourceLanguage.value = settings.sourceLanguage;
  elements.targetLanguage.value = settings.targetLanguage;
  elements.provider.value = settings.provider;
  elements.model.value = settings.model;
  elements.endpoint.value = settings.endpoint;
  elements.apiKey.value = settings.apiKey;
  elements.autoTranslate.checked = settings.autoTranslate;
  elements.showOriginal.checked = settings.showOriginal;
  elements.stream.checked = settings.stream;
  elements.maxSelectionLength.value = String(settings.maxSelectionLength);
  elements.temperature.value = String(settings.temperature);
  updateConnectionState();
  updateCharacterCount();
  updateSwapButtonState();
}

function collectSettings() {
  return {
    provider: elements.provider.value,
    endpoint: elements.endpoint.value.trim(),
    model: elements.model.value.trim(),
    apiKey: elements.apiKey.value.trim(),
    sourceLanguage: elements.sourceLanguage.value,
    targetLanguage: elements.targetLanguage.value,
    autoTranslate: elements.autoTranslate.checked,
    showOriginal: elements.showOriginal.checked,
    stream: elements.stream.checked,
    maxSelectionLength: Number(elements.maxSelectionLength.value),
    temperature: parseTemperature(elements.temperature.value, DEFAULT_SETTINGS.temperature)
  };
}

function hasUnsavedFormChanges(draft) {
  const keys = [
    "provider", "endpoint", "model", "apiKey",
    "autoTranslate", "showOriginal", "stream", "maxSelectionLength", "temperature"
  ];
  return keys.some((key) => draft[key] !== settings[key]);
}

function setSettingsBusy(busy) {
  busySettingsAction = busy;
  elements.testButton.disabled = busy;
  elements.saveButton.disabled = busy;
}

async function saveSettingsFromForm(event) {
  event.preventDefault();
  if (busySettingsAction) return false;
  setSettingsBusy(true);
  setMessage(elements.settingsMessage, "正在保存…");
  try {
    const response = await chrome.runtime.sendMessage({
      type: "SAVE_SETTINGS",
      settings: collectSettings()
    });
    if (!response?.ok) {
      setMessage(elements.settingsMessage, response?.error || "保存失败", "error");
      return false;
    }
    applySettings(response.settings);
    setMessage(elements.settingsMessage, "已保存", "success");
    return true;
  } catch (error) {
    setMessage(elements.settingsMessage, error?.message || "保存失败", "error");
    return false;
  } finally {
    setSettingsBusy(false);
  }
}

async function testConnection() {
  if (busySettingsAction) return;
  const draft = collectSettings();
  setSettingsBusy(true);
  setMessage(elements.settingsMessage, "正在测试连接（不会覆盖已保存配置）…");
  try {
    const response = await chrome.runtime.sendMessage({
      type: "TEST_CONNECTION",
      settings: draft
    });
    if (!response?.ok) {
      setMessage(elements.settingsMessage, response?.error || "连接失败", "error");
      setConnectionBadge("error", "连接失败");
      return;
    }
    const unsaved = hasUnsavedFormChanges(draft);
    setConnectionBadge("ready", unsaved ? "测试通过 · 未保存" : "连接正常");
    const suffix = unsaved ? "（有未保存更改，请点击保存）" : "";
    setMessage(elements.settingsMessage, `连接正常：${response.translation}${suffix}`, "success");
  } catch (error) {
    setMessage(elements.settingsMessage, error?.message || "连接失败", "error");
    setConnectionBadge("error", "连接失败");
  } finally {
    setSettingsBusy(false);
  }
}

function closeActivePort() {
  if (!activePort) return;
  const port = activePort;
  activePort = null;
  try { port.postMessage({ type: "CANCEL" }); } catch {}
  try { port.disconnect(); } catch {}
}

function cancelTranslation() {
  closeActivePort();
  setTranslating(false);
  elements.resultPanel.classList.remove("is-streaming");
  if (elements.resultText.textContent) {
    setResultStatus("译文 · 已停止");
  } else {
    setMessage(elements.translateMessage, "已取消翻译");
  }
}

function translate() {
  if (translating) return;
  const text = elements.sourceText.value.trim();
  if (!text) {
    setMessage(elements.translateMessage, "请输入需要翻译的内容", "error");
    elements.sourceText.focus();
    return;
  }
  if (text.length > POPUP_MAX_TEXT_LENGTH) {
    setMessage(elements.translateMessage, `文本过长，最多支持 ${POPUP_MAX_TEXT_LENGTH} 个字符`, "error");
    return;
  }

  closeActivePort();
  clearCopyTimer();
  setTranslating(true);
  setMessage(elements.translateMessage, "");
  elements.resultText.textContent = "";
  elements.resultPanel.hidden = true;
  elements.resultPanel.classList.remove("is-streaming");

  let port;
  try {
    port = chrome.runtime.connect({ name: "lingolens-translate" });
  } catch (error) {
    setTranslating(false);
    setMessage(elements.translateMessage, error?.message || "无法连接后台服务", "error");
    return;
  }

  activePort = port;
  const requestId = Date.now();
  let hasChunk = false;
  let settled = false;

  port.onMessage.addListener((msg) => {
    if (!msg || msg.type === "PING") return;

    if (msg.type === "THINKING") {
      if (!hasChunk) setMessage(elements.translateMessage, "模型思考中…");
      return;
    }

    if (msg.type === "CHUNK" && msg.delta) {
      if (!hasChunk) {
        hasChunk = true;
        setMessage(elements.translateMessage, "");
        elements.resultPanel.hidden = false;
        elements.resultPanel.classList.add("is-streaming");
        setResultStatus("正在接收译文…");
      }
      elements.resultText.textContent += msg.delta;
      elements.resultText.scrollTop = elements.resultText.scrollHeight;
      return;
    }

    if (msg.type === "DONE") {
      settled = true;
      if (activePort === port) activePort = null;
      try { port.disconnect(); } catch {}
      setTranslating(false);
      elements.resultPanel.classList.remove("is-streaming");
      elements.resultText.textContent = msg.translation;
      elements.resultPanel.hidden = false;
      setMessage(elements.translateMessage, "");
      if (msg.cached) {
        setResultStatus("译文 · 缓存");
      } else if (Number.isFinite(msg.durationMs) && msg.durationMs > 0) {
        const dur = msg.durationMs < 1000 ? `${Math.round(msg.durationMs)}ms` : `${(msg.durationMs / 1000).toFixed(1)}s`;
        setResultStatus(`译文 · ${dur}`);
      } else {
        setResultStatus("译文");
      }
      return;
    }

    if (msg.type === "ERROR") {
      settled = true;
      if (activePort === port) activePort = null;
      try { port.disconnect(); } catch {}
      setTranslating(false);
      elements.resultPanel.classList.remove("is-streaming");
      setMessage(elements.translateMessage, msg.error || "翻译失败", "error");
    }
  });

  port.onDisconnect.addListener(() => {
    if (activePort === port) activePort = null;
    if (settled || !translating) return;
    setTranslating(false);
    elements.resultPanel.classList.remove("is-streaming");
    setMessage(elements.translateMessage, "翻译连接已中断，请重试", "error");
  });

  try {
    port.postMessage({
      type: "TRANSLATE",
      requestId,
      payload: {
        text,
        sourceLanguage: elements.sourceLanguage.value,
        targetLanguage: elements.targetLanguage.value
      }
    });
  } catch (error) {
    closeActivePort();
    setTranslating(false);
    setMessage(elements.translateMessage, error?.message || "发送翻译请求失败", "error");
  }
}

function swapLanguages() {
  const src = elements.sourceLanguage.value;
  const tgt = elements.targetLanguage.value;
  if (src === "auto") return;

  elements.sourceLanguage.value = tgt;
  elements.targetLanguage.value = src;
  settings.sourceLanguage = tgt;
  settings.targetLanguage = src;
  chrome.storage.local.set({ sourceLanguage: tgt, targetLanguage: src }).catch(() => {});

  if (!elements.resultPanel.hidden && elements.resultText.textContent.trim()) {
    const prevResult = elements.resultText.textContent.trim();
    elements.sourceText.value = prevResult.slice(0, POPUP_MAX_TEXT_LENGTH);
    updateCharacterCount();
    scheduleDraftSave();
  }
  updateSwapButtonState();
}

function updateSwapButtonState() {
  const isAuto = elements.sourceLanguage.value === "auto";
  elements.swapLanguages.disabled = isAuto;
  elements.swapLanguages.title = isAuto ? "请先选择具体源语言后再互换" : "互换源语言与目标语言";
}

function clearSourceText() {
  if (translating) {
    closeActivePort();
    setTranslating(false);
    elements.resultPanel.classList.remove("is-streaming");
  }
  clearCopyTimer();
  elements.sourceText.value = "";
  elements.resultText.textContent = "";
  elements.resultPanel.hidden = true;
  setMessage(elements.translateMessage, "");
  updateCharacterCount();
  saveDraftNow("");
  elements.sourceText.focus();
}

function scheduleDraftSave() {
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  const text = elements.sourceText.value;
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = null;
    saveDraftNow(text);
  }, 250);
}

function saveDraftNow(text) {
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
  }
  if (!chrome.storage?.session) return;
  if (!text) {
    chrome.storage.session.remove(SESSION_DRAFT_KEY).catch(() => {});
    return;
  }
  chrome.storage.session.set({
    [SESSION_DRAFT_KEY]: text.slice(0, POPUP_MAX_TEXT_LENGTH)
  }).catch(() => {});
}

function applyProviderPreset() {
  const preset = PROVIDERS[elements.provider.value];
  if (!preset) return;
  elements.endpoint.value = preset.endpoint;
  elements.model.value = preset.model;
}

function syncProviderFromEndpoint() {
  const currentPreset = PROVIDERS[elements.provider.value];
  if (!currentPreset) return;
  if (elements.endpoint.value.trim() !== currentPreset.endpoint) {
    elements.provider.value = "custom";
  }
}

function toggleApiKeyVisibility() {
  const visible = elements.apiKey.type === "text";
  elements.apiKey.type = visible ? "password" : "text";
  elements.toggleApiKey.textContent = visible ? "显示" : "隐藏";
}

function clearCopyTimer() {
  if (copyTimer) {
    clearTimeout(copyTimer);
    copyTimer = null;
  }
}

function setResultStatus(text) {
  clearCopyTimer();
  copyPreviousStatus = text;
  elements.resultStatus.textContent = text;
}

async function copyTranslation() {
  if (!elements.resultText.textContent) return;
  try {
    await navigator.clipboard.writeText(elements.resultText.textContent);
    if (!copyTimer) copyPreviousStatus = elements.resultStatus.textContent || "译文";
    clearCopyTimer();
    elements.resultStatus.textContent = "已复制";
    copyTimer = setTimeout(() => {
      copyTimer = null;
      if (elements.resultStatus.textContent === "已复制") {
        elements.resultStatus.textContent = copyPreviousStatus;
      }
    }, 1200);
  } catch {
    setMessage(elements.translateMessage, "复制失败，请手动选中复制", "error");
  }
}

function setTranslating(active) {
  translating = active;
  elements.translateButton.classList.toggle("is-canceling", active);
  elements.translateButton.querySelector(".button-label").textContent = active ? "取消翻译" : "翻译";
  elements.translateButton.querySelector(".button-spinner").hidden = !active;
}

function updateCharacterCount() {
  const count = elements.sourceText.value.length;
  elements.characterCount.textContent = String(count);
  elements.characterCount.style.color = count > POPUP_MAX_TEXT_LENGTH ? "var(--danger)" : "";
  elements.clearTextButton.hidden = count === 0;
}

function setConnectionBadge(state, text) {
  const suffix = state === "ready" ? " is-ready" : state === "error" ? " is-error" : "";
  elements.connectionState.className = `connection-state${suffix}`;
  elements.connectionState.lastChild.textContent = text;
}

function updateConnectionState() {
  const ready = isSettingsReady(settings);
  setConnectionBadge(ready ? "ready" : "idle", ready ? "已配置" : "未配置");
}

function setMessage(element, text, type = "") {
  element.textContent = text;
  element.className = `inline-message${type ? ` is-${type}` : ""}`;
}
