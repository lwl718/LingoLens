(() => {
  // Skip non-HTML documents (e.g. raw SVG, XML, RSS).
  if (!(document.documentElement instanceof HTMLElement)) return;

  const shared = globalThis.LingoLensShared;
  if (!shared) return;

  const {
    DEFAULT_SETTINGS,
    PUBLIC_SETTING_KEYS,
    LANGUAGES,
    normalizeText,
    pickPublicSettings
  } = shared;

  const previous = window.__lingolensLoaded;
  if (previous?.alive?.() === true) return;
  previous?.dispose?.();

  // Notify any leftover host from a previous Isolated World (e.g. after extension reload)
  // to run its own teardown immediately before removing stale DOM nodes.
  for (const stale of document.querySelectorAll("#lingolens-extension-host")) {
    try {
      stale.dispatchEvent(new CustomEvent("lingolens:dispose"));
      stale.remove();
    } catch {}
  }

  const CONTEXT_LOST = /Extension context invalidated/i;
  const PUBLIC_KEY_SET = new Set(PUBLIC_SETTING_KEYS);
  const LETTER_RE = /\p{L}/u;
  const PUBLIC_DEFAULTS = pickPublicSettings(DEFAULT_SETTINGS);

  let disposed = false;
  let watchdog = null;
  let settings = null;
  let settingsPromise = null;
  let ui = null;
  let uiReadyPromise = null;

  let currentText = "";
  let currentRect = null;
  let pinned = false;
  let userDragged = false;
  let requestSerial = 0;
  let selectionTimer = null;
  let copyTimer = null;
  let copyPreviousStatus = "";
  let clampRaf = null;
  let dragState = null;
  let suppressNextMouseUp = false;
  let lastPointer = null;
  let activePort = null;
  let resizeBound = false;
  let onRuntimeMessage = null;
  let onStorageChanged = null;
  const bindings = [];

  const bind = (node, type, handler, options) => {
    node.addEventListener(type, handler, options);
    bindings.push([node, type, handler, options]);
  };

  const alive = () => {
    try {
      return !disposed && Boolean(chrome?.runtime?.id);
    } catch {
      return false;
    }
  };

  function closeActivePort() {
    if (!activePort) return;
    const port = activePort;
    activePort = null;
    try { port.postMessage({ type: "CANCEL" }); } catch {}
    try { port.disconnect(); } catch {}
  }

  function startWatchdog() {
    if (watchdog || disposed) return;
    watchdog = setInterval(() => {
      if (!alive()) teardown();
    }, 1500);
  }

  function stopWatchdog() {
    if (!watchdog) return;
    clearInterval(watchdog);
    watchdog = null;
  }

  function onWindowResize() {
    scheduleClamp();
  }

  function attachResizeListener() {
    if (resizeBound) return;
    resizeBound = true;
    window.addEventListener("resize", onWindowResize, { passive: true });
  }

  function detachResizeListener() {
    if (!resizeBound) return;
    resizeBound = false;
    window.removeEventListener("resize", onWindowResize);
  }

  function teardown() {
    if (disposed) return;
    disposed = true;
    try { clearTimeout(selectionTimer); } catch {}
    try { clearTimeout(copyTimer); } catch {}
    if (clampRaf) {
      cancelAnimationFrame(clampRaf);
      clampRaf = null;
    }
    stopWatchdog();
    detachResizeListener();
    closeActivePort();
    dragState = null;

    for (const [node, type, handler, options] of bindings.splice(0)) {
      try { node.removeEventListener(type, handler, options); } catch {}
    }
    if (onRuntimeMessage) {
      try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch {}
    }
    if (onStorageChanged) {
      try { chrome.storage.onChanged.removeListener(onStorageChanged); } catch {}
    }
    if (ui?.host) {
      try { ui.host.remove(); } catch {}
    }
    ui = null;
    uiReadyPromise = null;
  }

  async function ensureSettings() {
    if (settings) return settings;
    if (!alive()) {
      teardown();
      return null;
    }
    if (!settingsPromise) {
      settingsPromise = (async () => {
        try {
          const stored = await chrome.storage.local.get(PUBLIC_SETTING_KEYS);
          if (disposed) return null;
          settings = pickPublicSettings({ ...PUBLIC_DEFAULTS, ...stored });
          if (ui) syncSettingsToUi();
          return settings;
        } catch (error) {
          if (!alive() || CONTEXT_LOST.test(String(error?.message || error))) {
            teardown();
            return null;
          }
          settings = { ...PUBLIC_DEFAULTS };
          return settings;
        } finally {
          settingsPromise = null;
        }
      })();
    }
    return settingsPromise;
  }

  function syncSettingsToUi() {
    if (!ui || !settings) return;
    ui.targetSelect.value = settings.targetLanguage;
    ui.originalNode.hidden = settings.showOriginal === false;
    ui.divider.hidden = settings.showOriginal === false;
    ui.providerNode.textContent = settings.model || "AI 翻译";
  }

  function ensureUI() {
    if (ui) return Promise.resolve(ui);
    if (uiReadyPromise) return uiReadyPromise;
    if (!alive()) {
      teardown();
      return Promise.resolve(null);
    }

    uiReadyPromise = new Promise((resolve) => {
      let cssUrl;
      try {
        cssUrl = chrome.runtime.getURL("content.css");
      } catch {
        teardown();
        resolve(null);
        return;
      }

      const host = document.createElement("div");
      host.id = "lingolens-extension-host";
      bind(host, "lingolens:dispose", teardown);

      const shadow = host.attachShadow({ mode: "closed" });

      // Prevent unstyled flash before external content.css resolves.
      const baseGuard = document.createElement("style");
      baseGuard.textContent = ":host{all:initial}[hidden]{display:none!important}";
      shadow.append(baseGuard);

      const stylesheet = document.createElement("link");
      stylesheet.rel = "stylesheet";
      stylesheet.href = cssUrl;
      shadow.append(stylesheet);

      const shell = document.createElement("div");
      shell.className = "ll-shell";
      shell.hidden = true;
      shell.innerHTML = `
        <section class="ll-panel" role="dialog" aria-label="LingoLens 翻译">
          <header class="ll-header">
            <div class="ll-brand"><span class="ll-mark">文</span><span>LingoLens</span></div>
            <div class="ll-header-actions">
              <select class="ll-target" aria-label="目标语言"></select>
              <button type="button" class="ll-icon-button" data-action="copy" title="复制译文" aria-label="复制译文">⧉</button>
              <button type="button" class="ll-icon-button" data-action="pin" title="固定窗口" aria-label="固定窗口" aria-pressed="false">⌖</button>
              <button type="button" class="ll-icon-button" data-action="close" title="关闭 (Esc)" aria-label="关闭">×</button>
            </div>
          </header>
          <div class="ll-body">
            <p class="ll-original" title="点击展开或折叠原文"></p>
            <div class="ll-divider"></div>
            <div class="ll-status" aria-live="polite"></div>
            <p class="ll-result"></p>
            <div class="ll-inline-actions">
              <button type="button" class="ll-action-chip" data-action="stop" hidden>停止</button>
              <button type="button" class="ll-action-chip" data-action="retry" hidden>重试</button>
            </div>
          </div>
          <footer class="ll-footer">
            <span class="ll-provider">AI 翻译</span>
            <span class="ll-hint">Esc 关闭</span>
          </footer>
        </section>
        <button type="button" class="ll-trigger" aria-label="翻译选中文字" title="翻译选中文字">译</button>
      `;
      shadow.append(shell);
      document.documentElement.append(host);

      const panel = shell.querySelector(".ll-panel");
      const header = shell.querySelector(".ll-header");
      const trigger = shell.querySelector(".ll-trigger");
      const targetSelect = shell.querySelector(".ll-target");
      const originalNode = shell.querySelector(".ll-original");
      const divider = shell.querySelector(".ll-divider");
      const resultNode = shell.querySelector(".ll-result");
      const statusNode = shell.querySelector(".ll-status");
      const stopButton = shell.querySelector('[data-action="stop"]');
      const retryButton = shell.querySelector('[data-action="retry"]');
      const pinButton = shell.querySelector('[data-action="pin"]');
      const providerNode = shell.querySelector(".ll-provider");
      const hintNode = shell.querySelector(".ll-hint");

      for (const [code, , shortLabel] of LANGUAGES) {
        if (code === "auto") continue;
        const option = document.createElement("option");
        option.value = code;
        option.textContent = shortLabel;
        targetSelect.append(option);
      }

      const instance = {
        host,
        shadow,
        shell,
        panel,
        header,
        trigger,
        targetSelect,
        originalNode,
        divider,
        resultNode,
        statusNode,
        stopButton,
        retryButton,
        pinButton,
        providerNode,
        hintNode
      };

      bindUiEvents(instance);

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (disposed) {
          try { host.remove(); } catch {}
          resolve(null);
          return;
        }
        ui = instance;
        if (settings) syncSettingsToUi();
        resolve(ui);
      };

      stylesheet.addEventListener("load", finish, { once: true });
      stylesheet.addEventListener("error", finish, { once: true });
      setTimeout(finish, 60);
    });

    return uiReadyPromise;
  }

  function bindUiEvents(nodes) {
    const { shell, panel, header, trigger, targetSelect, originalNode, pinButton } = nodes;

    bind(shell, "click", (event) => {
      if (disposed) return;
      const action = event.target.closest("[data-action]")?.dataset.action;
      if (!action) return;
      if (action === "close") hideWidget();
      if (action === "retry") requestTranslation();
      if (action === "stop") stopTranslation();
      if (action === "copy") copyResult();
      if (action === "pin") {
        pinned = !pinned;
        panel.classList.toggle("is-pinned", pinned);
        pinButton.setAttribute("aria-pressed", String(pinned));
        pinButton.title = pinned ? "取消固定" : "固定窗口";
      }
    });

    bind(originalNode, "click", () => {
      if (disposed) return;
      originalNode.classList.toggle("is-expanded");
      scheduleClamp();
    });

    bind(header, "pointerdown", (event) => {
      if (disposed) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (event.target.closest("button, select")) return;
      const shellRect = shell.getBoundingClientRect();
      dragState = {
        pointerId: event.pointerId,
        offsetX: event.clientX - shellRect.left,
        offsetY: event.clientY - shellRect.top
      };
      userDragged = true;
      panel.classList.add("is-dragging");
      try { header.setPointerCapture(event.pointerId); } catch {}
      event.preventDefault();
    });

    bind(header, "pointermove", (event) => {
      if (disposed || !dragState || event.pointerId !== dragState.pointerId) return;
      moveWidget(event.clientX - dragState.offsetX, event.clientY - dragState.offsetY);
    });

    const endDrag = (event) => {
      if (!dragState) return;
      if (event?.pointerId !== undefined && event.pointerId !== dragState.pointerId) return;
      const pid = dragState.pointerId;
      dragState = null;
      suppressNextMouseUp = true;
      setTimeout(() => { suppressNextMouseUp = false; }, 120);
      panel.classList.remove("is-dragging");
      try {
        if (header.hasPointerCapture(pid)) header.releasePointerCapture(pid);
      } catch {}
    };

    bind(header, "pointerup", endDrag);
    bind(header, "pointercancel", endDrag);
    bind(header, "lostpointercapture", endDrag);

    bind(trigger, "click", async () => {
      if (disposed) return;
      await ensureSettings();
      if (disposed) return;
      showPanelAndTranslate();
    });

    bind(targetSelect, "change", async () => {
      if (disposed) return;
      const currentSettings = await ensureSettings();
      if (disposed || !currentSettings) return;
      const nextLang = targetSelect.value;
      currentSettings.targetLanguage = nextLang;
      try {
        if (!alive()) {
          teardown();
          return;
        }
        await chrome.storage.local.set({ targetLanguage: nextLang });
      } catch (error) {
        if (!alive() || CONTEXT_LOST.test(String(error?.message || error))) {
          teardown();
          return;
        }
      }
      if (!disposed && currentText) requestTranslation();
    });
  }

  function isInsideHost(event) {
    return Boolean(ui?.host && event.composedPath().includes(ui.host));
  }

  bind(document, "mouseup", (event) => {
    if (disposed) return;
    if (dragState || suppressNextMouseUp) return;
    if (event.button !== 0) return;
    lastPointer = { x: event.clientX, y: event.clientY };
    if (isInsideHost(event)) return;
    scheduleSelectionRead(120);
  }, true);

  bind(document, "keyup", (event) => {
    if (disposed) return;
    if (isInsideHost(event)) return;
    if (event.key.startsWith("Arrow") || event.key === "Shift") {
      scheduleSelectionRead(100);
    }
  }, true);

  bind(document, "keydown", (event) => {
    if (disposed || event.key !== "Escape") return;
    if (!ui || ui.shell.hidden) return;
    // Close only when the full translation panel is open; never swallow Esc for the page.
    if (!ui.panel.hidden) {
      hideWidget();
    }
  }, true);

  bind(document, "pointerdown", (event) => {
    if (disposed || !ui || ui.shell.hidden || pinned) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (isInsideHost(event)) return;
    clearTimeout(selectionTimer);
    hideWidget();
  }, true);

  onStorageChanged = (changes, area) => {
    if (disposed || area !== "local" || !settings) return;
    let touched = false;
    for (const [key, change] of Object.entries(changes)) {
      if (!PUBLIC_KEY_SET.has(key)) continue;
      settings[key] = change.newValue;
      touched = true;
    }
    if (touched) {
      settings = pickPublicSettings(settings);
      if (ui) syncSettingsToUi();
    }
  };
  try { chrome.storage.onChanged.addListener(onStorageChanged); } catch {}

  onRuntimeMessage = (message) => {
    if (disposed || !message) return;
    if (message.type === "TRANSLATE_CURRENT_SELECTION") {
      openFromSelection();
    } else if (message.type === "OPEN_TRANSLATION") {
      openFromMessage(message.text);
    }
  };
  try { chrome.runtime.onMessage.addListener(onRuntimeMessage); } catch {}

  function scheduleSelectionRead(delay) {
    if (disposed) return;
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(handleSelection, delay);
  }

  async function handleSelection() {
    if (disposed) return;
    if (!alive()) {
      teardown();
      return;
    }
    // Synchronously read and filter selection FIRST so ordinary clicks do zero storage/DOM work.
    const selected = readSelection();
    if (!selected.text || !LETTER_RE.test(selected.text)) return;

    const currentSettings = await ensureSettings();
    if (disposed || !currentSettings) return;

    const limit = Number(currentSettings.maxSelectionLength) || DEFAULT_SETTINGS.maxSelectionLength;
    if (selected.text.length > limit) return;
    if (ui && selected.text === currentText && !ui.shell.hidden) return;

    const nodes = await ensureUI();
    if (disposed || !nodes) return;

    const keepPinnedPanel = pinned && !nodes.shell.hidden && !nodes.panel.hidden;
    if (keepPinnedPanel && !currentSettings.autoTranslate) {
      // Do not collapse an intentionally pinned panel into the trigger button.
      return;
    }

    currentText = selected.text;
    currentRect = selected.rect;
    if (!keepPinnedPanel) {
      userDragged = false;
      resetPinState();
    }
    if (currentSettings.autoTranslate) {
      showPanelAndTranslate();
    } else {
      showTrigger();
    }
  }

  async function openFromSelection() {
    if (disposed) return;
    if (!alive()) {
      teardown();
      return;
    }
    // Capture selection synchronously before awaiting settings/UI.
    const selected = readSelection();
    if (!selected.text) return;

    const [currentSettings, nodes] = await Promise.all([ensureSettings(), ensureUI()]);
    if (disposed || !currentSettings || !nodes) return;

    currentText = selected.text;
    currentRect = selected.rect;
    userDragged = false;
    resetPinState();
    showPanelAndTranslate();
  }

  async function openFromMessage(rawText) {
    if (disposed) return;
    if (!alive()) {
      teardown();
      return;
    }
    // Capture current selection rect synchronously before awaiting settings/UI.
    const selected = readSelection();
    const text = normalizeText(rawText || selected.text || "");
    if (!text) return;
    const rect = selected.rect || centeredRect();

    const [currentSettings, nodes] = await Promise.all([ensureSettings(), ensureUI()]);
    if (disposed || !currentSettings || !nodes) return;

    currentText = text;
    currentRect = rect;
    userDragged = false;
    resetPinState();
    showPanelAndTranslate();
  }

  function resetPinState() {
    pinned = false;
    if (!ui) return;
    ui.panel.classList.remove("is-pinned");
    ui.pinButton.setAttribute("aria-pressed", "false");
    ui.pinButton.title = "固定窗口";
  }

  function showTrigger() {
    if (disposed || !ui) return;
    ui.shell.hidden = false;
    ui.panel.hidden = true;
    ui.trigger.hidden = false;
    startWatchdog();
    attachResizeListener();
    positionWidget(38, 38);
  }

  function showPanelAndTranslate() {
    if (disposed || !ui || !currentText) return;
    syncSettingsToUi();
    ui.shell.hidden = false;
    ui.trigger.hidden = true;
    ui.panel.hidden = false;
    ui.originalNode.classList.remove("is-expanded");
    ui.originalNode.textContent = currentText;
    startWatchdog();
    attachResizeListener();
    if (!userDragged) {
      positionWidget(360, 220);
    }
    scheduleClamp();
    requestTranslation();
  }

  function setStatus(text, isError = false) {
    if (!ui) return;
    clearCopyTimer();
    ui.statusNode.textContent = text;
    ui.statusNode.classList.toggle("is-error", isError);
  }

  function clearCopyTimer() {
    if (copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
  }

  function stopTranslation() {
    if (disposed || !ui) return;
    requestSerial += 1;
    closeActivePort();
    ui.panel.classList.remove("is-loading", "is-streaming");
    ui.stopButton.hidden = true;
    ui.retryButton.hidden = false;
    setStatus(ui.resultNode.textContent ? "已停止输出" : "已取消翻译", false);
  }

  function requestTranslation() {
    if (disposed || !ui || !currentText) return;
    if (!alive()) {
      teardown();
      return;
    }

    const serial = ++requestSerial;
    closeActivePort();

    ui.panel.classList.add("is-loading");
    ui.panel.classList.remove("is-streaming");
    ui.resultNode.textContent = "";
    ui.retryButton.hidden = true;
    ui.stopButton.hidden = false;
    ui.hintNode.textContent = "Esc 关闭";
    setStatus("正在翻译…");

    let port;
    try {
      port = chrome.runtime.connect({ name: "lingolens-translate" });
    } catch (error) {
      if (!alive() || CONTEXT_LOST.test(String(error?.message || error))) {
        teardown();
        return;
      }
      showTranslationError(String(error?.message || "无法连接后台服务"));
      return;
    }

    activePort = port;
    let hasReceivedChunk = false;
    let settled = false;

    port.onMessage.addListener((msg) => {
      if (disposed || serial !== requestSerial || !ui) return;
      if (!msg || msg.type === "PING") return;

      if (msg.type === "THINKING") {
        if (!hasReceivedChunk) setStatus("模型思考中…");
        return;
      }

      if (msg.type === "CHUNK" && msg.delta) {
        if (!hasReceivedChunk) {
          hasReceivedChunk = true;
          ui.panel.classList.remove("is-loading");
          ui.panel.classList.add("is-streaming");
          setStatus("正在接收译文…");
        }
        ui.resultNode.textContent += msg.delta;
        scheduleClamp();
        return;
      }

      if (msg.type === "DONE") {
        settled = true;
        if (activePort === port) activePort = null;
        try { port.disconnect(); } catch {}
        ui.panel.classList.remove("is-loading", "is-streaming");
        ui.stopButton.hidden = true;
        ui.retryButton.hidden = true;
        ui.resultNode.textContent = msg.translation;
        if (msg.model) ui.providerNode.textContent = msg.model;
        if (msg.cached) {
          setStatus("已从缓存读取");
          ui.hintNode.textContent = "缓存";
        } else {
          setStatus("");
          ui.hintNode.textContent = formatDuration(msg.durationMs);
        }
        scheduleClamp();
        return;
      }

      if (msg.type === "ERROR") {
        settled = true;
        if (activePort === port) activePort = null;
        try { port.disconnect(); } catch {}
        showTranslationError(msg.error || "翻译失败，请检查 API 设置");
      }
    });

    port.onDisconnect.addListener(() => {
      if (activePort === port) activePort = null;
      if (disposed || settled || serial !== requestSerial) return;
      if (!alive()) {
        teardown();
        return;
      }
      showTranslationError("翻译连接意外中断，请重试");
    });

    try {
      port.postMessage({
        type: "TRANSLATE",
        requestId: serial,
        payload: {
          text: currentText,
          targetLanguage: ui.targetSelect.value
        }
      });
    } catch (error) {
      if (!alive() || CONTEXT_LOST.test(String(error?.message || error))) {
        teardown();
        return;
      }
      showTranslationError(String(error?.message || "发送翻译请求失败"));
    }
  }

  function showTranslationError(message) {
    if (!ui) return;
    ui.panel.classList.remove("is-loading", "is-streaming");
    ui.stopButton.hidden = true;
    ui.retryButton.hidden = false;
    setStatus(message, true);
    scheduleClamp();
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return "Esc 关闭";
    return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
  }

  async function copyResult() {
    if (disposed || !ui || !ui.resultNode.textContent) return;
    const text = ui.resultNode.textContent;
    let copied = false;

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      copied = fallbackCopyText(text);
    }

    if (disposed || !ui) return;
    if (copied) {
      const prevError = ui.statusNode.classList.contains("is-error");
      if (!copyTimer) copyPreviousStatus = prevError ? "" : ui.statusNode.textContent;
      clearCopyTimer();
      ui.statusNode.classList.remove("is-error");
      ui.statusNode.textContent = "已复制";
      copyTimer = setTimeout(() => {
        copyTimer = null;
        if (!disposed && ui && ui.statusNode.textContent === "已复制") {
          ui.statusNode.textContent = copyPreviousStatus;
        }
      }, 1200);
    } else {
      setStatus("复制失败，请手动选中复制", true);
    }
  }

  function fallbackCopyText(text) {
    if (!document.body) return false;
    const selection = window.getSelection();
    const savedRanges = [];
    if (selection) {
      for (let i = 0; i < selection.rangeCount; i += 1) {
        savedRanges.push(selection.getRangeAt(i).cloneRange());
      }
    }
    const activeEl = document.activeElement;
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;";
    document.body.append(area);
    let ok = false;
    try {
      area.focus({ preventScroll: true });
      area.select();
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    } finally {
      area.remove();
      if (selection) {
        try {
          selection.removeAllRanges();
          for (const range of savedRanges) selection.addRange(range);
        } catch {}
      }
      if (activeEl && typeof activeEl.focus === "function") {
        try { activeEl.focus({ preventScroll: true }); } catch {}
      }
    }
    return ok;
  }

  function readSelection() {
    const active = document.activeElement;
    if (
      active &&
      (active.tagName === "TEXTAREA" ||
        (active.tagName === "INPUT" && /^(text|search|url|email|tel)$/i.test(active.type)))
    ) {
      const start = active.selectionStart;
      const end = active.selectionEnd;
      if (Number.isInteger(start) && end > start) {
        const text = normalizeText(active.value.slice(start, end));
        if (!text) return { text: "", rect: null };
        const box = active.getBoundingClientRect();
        // Prefer pointer location inside large inputs/textareas so the popup stays near the cursor.
        if (
          lastPointer &&
          lastPointer.x >= box.left &&
          lastPointer.x <= box.right &&
          lastPointer.y >= box.top &&
          lastPointer.y <= box.bottom
        ) {
          return {
            text,
            rect: {
              left: lastPointer.x,
              right: lastPointer.x,
              top: lastPointer.y - 14,
              bottom: lastPointer.y + 8,
              width: 0,
              height: 22
            }
          };
        }
        return { text, rect: box };
      }
    }

    const selection = window.getSelection();
    const text = normalizeText(selection ? String(selection) : "");
    if (!text || !selection?.rangeCount) return { text: "", rect: null };
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width || rect.height) {
      return { text, rect };
    }
    if (lastPointer) {
      return {
        text,
        rect: {
          left: lastPointer.x,
          right: lastPointer.x,
          top: lastPointer.y - 14,
          bottom: lastPointer.y + 8,
          width: 0,
          height: 22
        }
      };
    }
    return { text, rect: centeredRect() };
  }

  function centeredRect() {
    return {
      left: window.innerWidth / 2,
      right: window.innerWidth / 2,
      top: window.innerHeight / 2,
      bottom: window.innerHeight / 2,
      width: 0,
      height: 0
    };
  }

  function positionWidget(width, height) {
    if (!ui) return;
    const rect = currentRect || centeredRect();
    const margin = 12;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    let left = Math.min(Math.max(margin, rect.left), maxLeft);
    let top = rect.bottom + 10;
    if (top + height > window.innerHeight - margin) {
      top = rect.top - height - 10;
    }
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    top = Math.min(Math.max(margin, top), maxTop);
    ui.shell.style.left = `${Math.round(left)}px`;
    ui.shell.style.top = `${Math.round(top)}px`;
  }

  function scheduleClamp() {
    if (disposed || !ui || ui.shell.hidden || clampRaf) return;
    clampRaf = requestAnimationFrame(() => {
      clampRaf = null;
      clampToViewport();
    });
  }

  function clampToViewport() {
    if (disposed || !ui || ui.shell.hidden || dragState) return;
    const widget = ui.panel.hidden ? ui.trigger : ui.panel;
    const rect = widget.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
    const clampedLeft = Math.round(Math.min(Math.max(margin, rect.left), maxLeft));
    const clampedTop = Math.round(Math.min(Math.max(margin, rect.top), maxTop));
    if (Math.abs(clampedLeft - rect.left) >= 1) {
      ui.shell.style.left = `${clampedLeft}px`;
    }
    if (Math.abs(clampedTop - rect.top) >= 1) {
      ui.shell.style.top = `${clampedTop}px`;
    }
  }

  function moveWidget(left, top) {
    if (!ui) return;
    const widget = ui.panel.hidden ? ui.trigger : ui.panel;
    const rect = widget.getBoundingClientRect();
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
    ui.shell.style.left = `${Math.round(Math.min(Math.max(margin, left), maxLeft))}px`;
    ui.shell.style.top = `${Math.round(Math.min(Math.max(margin, top), maxTop))}px`;
  }

  function hideWidget() {
    if (disposed) return;
    requestSerial += 1;
    closeActivePort();
    clearCopyTimer();
    stopWatchdog();
    detachResizeListener();
    pinned = false;
    dragState = null;
    if (!ui) return;
    ui.shell.hidden = true;
    ui.stopButton.hidden = true;
    ui.panel.classList.remove("is-pinned", "is-loading", "is-streaming", "is-dragging");
    ui.pinButton.setAttribute("aria-pressed", "false");
    ui.pinButton.title = "固定窗口";
  }

  window.__lingolensLoaded = { alive, dispose: teardown };
})();
