(() => {
  if (globalThis.LingoLensShared) return;

  const DEFAULT_SETTINGS = Object.freeze({
    provider: "openai",
    endpoint: "https://api.openai.com/v1/chat/completions",
    model: "gpt-4o-mini",
    apiKey: "",
    sourceLanguage: "auto",
    targetLanguage: "zh-CN",
    autoTranslate: true,
    showOriginal: true,
    stream: true,
    maxSelectionLength: 2000,
    temperature: 0.2
  });

  const PUBLIC_SETTING_KEYS = Object.freeze([
    "provider",
    "model",
    "sourceLanguage",
    "targetLanguage",
    "autoTranslate",
    "showOriginal",
    "stream",
    "maxSelectionLength"
  ]);

  const REQUEST_SETTING_KEYS = Object.freeze([
    "endpoint",
    "model",
    "apiKey",
    "temperature"
  ]);

  const POPUP_MAX_TEXT_LENGTH = 10000;
  const SESSION_CACHE_KEY = "__ll_translation_cache_v1";
  const SESSION_DRAFT_KEY = "__ll_popup_draft_v1";

  // [code, fullLabel, shortLabel, promptName]
  const LANGUAGES = Object.freeze([
    Object.freeze(["auto", "自动识别", "自动", "auto-detected language"]),
    Object.freeze(["zh-CN", "简体中文", "简中", "Simplified Chinese (简体中文)"]),
    Object.freeze(["zh-TW", "繁体中文", "繁中", "Traditional Chinese (繁体中文)"]),
    Object.freeze(["en", "英语", "英语", "English"]),
    Object.freeze(["ja", "日语", "日语", "Japanese"]),
    Object.freeze(["ko", "韩语", "韩语", "Korean"]),
    Object.freeze(["fr", "法语", "法语", "French"]),
    Object.freeze(["de", "德语", "德语", "German"]),
    Object.freeze(["es", "西班牙语", "西语", "Spanish"]),
    Object.freeze(["ru", "俄语", "俄语", "Russian"]),
    Object.freeze(["pt", "葡萄牙语", "葡语", "Portuguese"]),
    Object.freeze(["it", "意大利语", "意语", "Italian"]),
    Object.freeze(["ar", "阿拉伯语", "阿语", "Arabic"])
  ]);

  const LANGUAGE_MAP = Object.freeze(
    Object.fromEntries(LANGUAGES.map(([code, label, shortLabel, promptName]) => [
      code,
      Object.freeze({ code, label, shortLabel, promptName })
    ]))
  );

  const PROVIDERS = Object.freeze({
    openai: Object.freeze({
      endpoint: "https://api.openai.com/v1/chat/completions",
      model: "gpt-4o-mini"
    }),
    deepseek: Object.freeze({
      endpoint: "https://api.deepseek.com/chat/completions",
      model: "deepseek-chat"
    }),
    openrouter: Object.freeze({
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      model: "openai/gpt-4o-mini"
    }),
    ollama: Object.freeze({
      endpoint: "http://localhost:11434/v1/chat/completions",
      model: "qwen2.5:7b"
    })
  });

  const VALID_PROVIDERS = new Set([...Object.keys(PROVIDERS), "custom"]);
  const IPV4_LOOPBACK_RE = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const IPV4_PRIVATE_RE = /^(?:10(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2}|192\.168(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2})$/;

  function normalizeText(value) {
    return String(value || "")
      .replace(/\u00a0/g, " ")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .trim();
  }

  function parseTemperature(value, fallback = DEFAULT_SETTINGS.temperature) {
    if (value === "" || value === null || value === undefined) return fallback;
    const num = Number(value);
    return Number.isFinite(num) ? num : NaN;
  }

  function parseEndpointUrl(endpoint) {
    try {
      const url = new URL(String(endpoint || "").trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      return url;
    } catch {
      return null;
    }
  }

  function stripBrackets(hostname) {
    const lower = String(hostname || "").toLowerCase();
    return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  }

  function isLoopbackHost(hostname) {
    const host = stripBrackets(hostname);
    return (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "::1" ||
      host === "0.0.0.0" ||
      IPV4_LOOPBACK_RE.test(host)
    );
  }

  function isPrivateNetworkHost(hostname) {
    const host = stripBrackets(hostname);
    return (
      isLoopbackHost(host) ||
      host.endsWith(".local") ||
      IPV4_PRIVATE_RE.test(host) ||
      /^f[cd][0-9a-f]{2}:/i.test(host) ||
      /^fe[89ab][0-9a-f]:/i.test(host)
    );
  }

  function isLocalEndpoint(endpoint) {
    const url = parseEndpointUrl(endpoint);
    return Boolean(url && isLoopbackHost(url.hostname));
  }

  function isLocalOrPrivateEndpoint(endpoint) {
    const url = parseEndpointUrl(endpoint);
    return Boolean(url && isPrivateNetworkHost(url.hostname));
  }

  function isKeyOptionalEndpoint(endpoint, provider) {
    return provider === "ollama" || isLocalOrPrivateEndpoint(endpoint);
  }

  function isInsecurePublicApiKey(endpoint, apiKey) {
    if (!String(apiKey || "").trim()) return false;
    const url = parseEndpointUrl(endpoint);
    if (!url) return false;
    return url.protocol === "http:" && !isPrivateNetworkHost(url.hostname);
  }

  function isValidSourceLanguage(code) {
    return Boolean(code && Object.prototype.hasOwnProperty.call(LANGUAGE_MAP, code));
  }

  function isValidTargetLanguage(code) {
    return Boolean(code && code !== "auto" && Object.prototype.hasOwnProperty.call(LANGUAGE_MAP, code));
  }

  function sanitizeSettings(raw = {}) {
    const source = raw && typeof raw === "object" ? raw : {};
    const provider = VALID_PROVIDERS.has(source.provider) ? source.provider : DEFAULT_SETTINGS.provider;
    const endpoint = typeof source.endpoint === "string" ? source.endpoint.trim() : DEFAULT_SETTINGS.endpoint;
    const model = typeof source.model === "string" ? source.model.trim() : DEFAULT_SETTINGS.model;
    const apiKey = typeof source.apiKey === "string" ? source.apiKey.trim() : DEFAULT_SETTINGS.apiKey;
    const sourceLanguage = isValidSourceLanguage(source.sourceLanguage)
      ? source.sourceLanguage
      : DEFAULT_SETTINGS.sourceLanguage;
    const targetLanguage = isValidTargetLanguage(source.targetLanguage)
      ? source.targetLanguage
      : DEFAULT_SETTINGS.targetLanguage;
    const autoTranslate = source.autoTranslate === undefined
      ? DEFAULT_SETTINGS.autoTranslate
      : Boolean(source.autoTranslate);
    const showOriginal = source.showOriginal === undefined
      ? DEFAULT_SETTINGS.showOriginal
      : Boolean(source.showOriginal);
    const stream = source.stream === undefined
      ? DEFAULT_SETTINGS.stream
      : Boolean(source.stream);

    const parsedMax = Number(source.maxSelectionLength);
    const maxSelectionLength = Number.isFinite(parsedMax) && parsedMax >= 100 && parsedMax <= POPUP_MAX_TEXT_LENGTH
      ? Math.round(parsedMax)
      : DEFAULT_SETTINGS.maxSelectionLength;

    const parsedTemp = parseTemperature(source.temperature, DEFAULT_SETTINGS.temperature);
    const temperature = Number.isFinite(parsedTemp) && parsedTemp >= 0 && parsedTemp <= 2
      ? Math.round(parsedTemp * 100) / 100
      : DEFAULT_SETTINGS.temperature;

    return {
      provider,
      endpoint,
      model,
      apiKey,
      sourceLanguage,
      targetLanguage,
      autoTranslate,
      showOriginal,
      stream,
      maxSelectionLength,
      temperature
    };
  }

  function validateSettings(raw = {}) {
    const settings = raw && typeof raw === "object" ? raw : {};
    const endpoint = String(settings.endpoint || "").trim();
    let url;
    try {
      url = new URL(endpoint);
    } catch {
      throw new Error("API 地址格式不正确");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("API 地址必须使用 HTTP 或 HTTPS");
    }
    if (!String(settings.model || "").trim()) {
      throw new Error("请填写模型名称");
    }
    if (isInsecurePublicApiKey(endpoint, settings.apiKey)) {
      throw new Error("非本地/内网接口携带 API 密钥时必须使用 HTTPS，以防密钥明文泄露");
    }

    const maxLength = Number(settings.maxSelectionLength);
    if (!Number.isFinite(maxLength) || maxLength < 100 || maxLength > POPUP_MAX_TEXT_LENGTH) {
      throw new Error(`划词长度限制应在 100 到 ${POPUP_MAX_TEXT_LENGTH} 之间`);
    }

    const temperature = parseTemperature(settings.temperature, DEFAULT_SETTINGS.temperature);
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      throw new Error("采样温度应在 0 到 2 之间");
    }

    if (settings.sourceLanguage !== undefined && !isValidSourceLanguage(settings.sourceLanguage)) {
      throw new Error("源语言选项无效");
    }
    if (settings.targetLanguage !== undefined && !isValidTargetLanguage(settings.targetLanguage)) {
      throw new Error("目标语言选项无效");
    }
  }

  function pickPublicSettings(settings) {
    const clean = sanitizeSettings(settings);
    const result = {};
    for (const key of PUBLIC_SETTING_KEYS) {
      result[key] = clean[key];
    }
    return result;
  }

  function isSettingsReady(settings) {
    if (!settings) return false;
    const endpoint = String(settings.endpoint || "").trim();
    const model = String(settings.model || "").trim();
    const apiKey = String(settings.apiKey || "").trim();
    if (!parseEndpointUrl(endpoint) || !model) return false;
    if (isInsecurePublicApiKey(endpoint, apiKey)) return false;
    return Boolean(apiKey || isKeyOptionalEndpoint(endpoint, settings.provider));
  }

  globalThis.LingoLensShared = Object.freeze({
    DEFAULT_SETTINGS,
    PUBLIC_SETTING_KEYS,
    REQUEST_SETTING_KEYS,
    POPUP_MAX_TEXT_LENGTH,
    SESSION_CACHE_KEY,
    SESSION_DRAFT_KEY,
    LANGUAGES,
    LANGUAGE_MAP,
    PROVIDERS,
    normalizeText,
    parseTemperature,
    parseEndpointUrl,
    isLocalEndpoint,
    isLocalOrPrivateEndpoint,
    isKeyOptionalEndpoint,
    isInsecurePublicApiKey,
    isValidSourceLanguage,
    isValidTargetLanguage,
    sanitizeSettings,
    validateSettings,
    pickPublicSettings,
    isSettingsReady
  });
})();
