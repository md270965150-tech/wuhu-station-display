const extensionVersionNode = document.getElementById("extension-version");
if (extensionVersionNode) {
  const loadedManifest = globalThis.chrome?.runtime?.getManifest?.() || {};
  const loadedVersion = loadedManifest.version_name || loadedManifest.version || "未知";
  extensionVersionNode.textContent = `当前加载版本 ${loadedVersion}`;
}

const REASON_LABELS = {
  "initial-non-fullscreen": "首次检查时已经不是全屏",
  minimized: "窗口被最小化",
  "recent-f11": "疑似按下F11退出全屏",
  "recent-double-click": "疑似双击页面退出全屏",
  "focus-change": "疑似切换窗口或远程维护导致失焦",
  maximized: "退出全屏后变为最大化",
  "unknown-active": "疑似快捷键、双击或远程操作退出",
};

const RECOVERY_LABELS = {
  success: ["已自动恢复", "recovery-success"],
  failed: ["自动恢复失败", "recovery-failed"],
  cooldown: ["等待冷却后恢复", "recovery-wait"],
  pending: ["等待下一次检查", "recovery-wait"],
  "skipped-minimized": ["最小化状态未强制恢复", "recovery-wait"],
  "skipped-unfocused": ["失焦状态未抢占窗口", "recovery-wait"],
};

let currentState = null;
let currentVoiceReport = null;
let currentScreenSettings = null;
let activeVoiceTest = null;
let voiceSettingsDirty = false;
let screenDirty = false, screenBusy = false, voiceBusy = false;
let screenRevision = 0, voiceRevision = 0, voiceLoaded = false, volumeEdited = false;
const PANEL_REPLY_MS = 9000;
function lockScreenForm(locked) {
  for (const el of document.querySelectorAll("#screen-settings-form input,#screen-settings-form button")) el.disabled = locked;
}
function lockVoiceForm(locked) {
  for (const el of document.querySelectorAll("#voice-enabled,.voice-settings input,.voice-settings select,.voice-actions button")) {
    el.disabled = locked || (Boolean(activeVoiceTest) && el.id.startsWith("test-"));
  }
}
const diagnosticPlates = new Set();

const SCREEN_NOTICE_KEY = "b30CustomAnnouncementText";
const SCREEN_FONT_MODES = new Set(["standard", "compact", "large"]);

const VOICE_LOCAL_TEST_TIMEOUT_MS = 20000;
const VOICE_DYNAMIC_TEST_TIMEOUT_MS = 30000;

const VOICE_STATUS_LABELS = {
  queued: ["等待播报", "log-queued"],
  preparing: ["正在准备语音", "log-queued"],
  prepared: ["语音已准备", "log-queued"],
  speaking: ["正在播报", "log-speaking"],
  "waiting-retry": ["准备未完成，等待重试", "log-queued"],
  "waiting-repeat": ["等待下一轮", "log-queued"],
  "recovery-skipped": ["重启核对后已停止补播", "log-completed"],
  "cancelled-departure": ["车辆已离场，播报已停止", "log-completed"],
  "cancelled-superseded": ["同牌已再次入场，旧一趟已停止", "log-completed"],
  "cancelled-expired": ["已停止提示", "log-completed"],
  "cancelled-manual": ["管理员已停止播报", "log-completed"],
  "cancelled-round-limit": ["已达到调整后的播报次数", "log-completed"],
  "cancelled-zone-disabled": ["该区播报已关闭", "log-completed"],
  "cancelled-page-threshold": ["A区未达起播页数，已停止后续播报", "log-completed"],
  "cancelled-page-limit": ["B区超过页数上限，高峰停播", "log-completed"],
  "above-page-limit": ["B区超过页数上限，本车不播报", "log-completed"],
  "awaiting-page-count": ["等待分区页数，暂不播报", "log-completed"],
  "no-zone-vehicles": ["该区暂无可播车辆", "log-completed"],
  "below-page-threshold": ["A区未达起播页数", "log-completed"],
  "cancelled-page-unavailable": ["在场名单或上车区未确认，已停播", "log-completed"],
  completed: ["播报完成", "log-completed"],
  failed: ["播报失败", "log-failed"],
};

const AUDIO_MODE_LABELS = {
  "zone-b-local": "B区分段兜底（自然语音未成功）",
  "below-page-threshold": "未达播报页数门槛",
  "known-natural": "名单内连续自然语音",
  "cached-natural": "动态自然语音缓存",
  "dynamic-natural-cache": "动态自然语音缓存",
  "dynamic-natural-cached": "动态自然语音缓存",
  "online-natural-cache": "动态自然语音缓存",
  "generated-natural": "联网生成自然语音",
  "dynamic-natural-generated": "联网生成自然语音",
  "online-natural-generated": "联网生成自然语音",
  "token-fallback": "机械拼接兜底",
  "mechanical-fallback": "机械拼接兜底",
  "system-tts-last-resort": "系统语音兜底",
  "diagnostic-bridge-audio": "本机语音服务返回音频",
};

function freshDiagnosticPlate() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";
  // A fresh, syntactically valid mock plate avoids the previous fixed-plate
  // host cache. It is never submitted as a vehicle event or added to the list.
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const bytes = new Uint32Array(5);
    crypto.getRandomValues(bytes);
    const plate = `皖B${Array.from(bytes, (value) => alphabet[value % alphabet.length]).join("")}`;
    if (!diagnosticPlates.has(plate)) {
      diagnosticPlates.add(plate);
      return plate;
    }
  }
  throw new Error("测试车牌生成失败，请重新打开管理面板");
}

function onlineTestSummary(response) {
  if (!response?.ok) return { state: "failed", text: response?.error || "在线测试未完成；未验证在线合成能力。" };
  const mode = String(response.audioMode || "");
  if (response.onlineProof === "cache-hit" || /cache/i.test(mode)) {
    return { state: "warning", text: "音频可播放，但本机服务返回了缓存；不能据此判定微软在线服务此刻可用。" };
  }
  if (response.freshSynthesisConfirmed === true && response.onlineProof === "fresh-upstream"
    && response.browserCacheBypassed === true) {
    return { state: "success", text: "本次已绕过浏览器缓存，服务明确返回上游新合成完成，音频播放结束。仍请人工确认扬声器实际有声。" };
  }
  if (/fallback|token|system-tts/i.test(mode)) {
    return { state: "failed", text: `本次使用离线或系统兜底，在线合成未验证${response.fallbackReason ? `；${response.fallbackReason}` : ""}。` };
  }
  return { state: "warning", text: response.browserCacheBypassed === true
    ? "本次新测试车牌已返回可播放音频，浏览器缓存已绕过；当前本机语音桥未提供上游新合成凭据，因此仅确认音频链路，不宣称微软在线已验证。"
    : "音频已返回并播放，但未收到绕过缓存与上游新合成的完整凭据；仅确认音频链路，不宣称微软在线已验证。" };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const panelTime = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
function formatTime(timestamp) {
  if (!timestamp) return "--";
  const date = new Date(timestamp);
  return Number.isFinite(date.valueOf()) ? panelTime.format(date) : "--";
}

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== "");
}

// Read plate, zone and time from one observation; never borrow a zone from
// another occurrence of the same plate or a newer playback log.
function recentDynamicCacheEvent(source, lastResult, log, kind, status, timeAlias) {
  const prefix = kind[0].toUpperCase() + kind.slice(1);
  const candidates = [
    { plate: source[`last${prefix}Plate`], at: firstDefined(source[`last${prefix}At`], source[timeAlias]), zone: source[`last${prefix}Zone`] },
    source.lastStatus === status ? { plate: source.lastPlate, at: source[timeAlias], zone: source.lastZone } : {},
    { plate: lastResult[`${kind}Plate`], at: lastResult[`${kind}At`], zone: lastResult[`${kind}Zone`] },
    lastResult.mode === status ? { plate: lastResult.plate, at: lastResult.at, zone: lastResult.zone } : {},
    log || {},
  ];
  const event = candidates.find(item => item.plate || Number(item.at) > 0) || {};
  return {
    [`${kind}Plate`]: String(event.plate || ""),
    [`${kind}At`]: Number(event.at) || 0,
    [`${kind}Zone`]: ["A", "B"].includes(event.zone) ? event.zone : "",
  };
}

function dynamicCacheReport(report) {
  const raw = report?.dynamicVoiceCache
    || report?.dynamicCache
    || report?.cacheStats
    || report?.runtimeCache
    || report?.voiceCache
    || null;
  const source = raw || {};
  const logs = Array.isArray(report?.logs) ? report.logs : [];
  const generatedLog = logs.find((item) => /generated|online-natural/i.test(String(item?.audioMode || "")));
  const hitLog = logs.find((item) => /cache|cached-natural/i.test(String(item?.audioMode || "")));
  const fallbackLog = logs.find((item) => /fallback|token/i.test(String(item?.audioMode || "")));
  const lastResult = source.lastResult || source.lastResolution || report?.lastAudioResult || {};
  const rawEntries = firstDefined(source.count, source.entryCount, source.entriesCount, source.cachedCount, source.entries, 0);
  return {
    available: Boolean(raw),
    count: Array.isArray(rawEntries) ? rawEntries.length : Math.max(0, Number(rawEntries) || 0),
    bytes: Math.max(0, Number(firstDefined(source.bytes, source.totalBytes, 0)) || 0),
    maxRecords: 40000,
    maxBytes: 2 * 1024 ** 3,
    maxAgeDays: 0,
    ...recentDynamicCacheEvent(source, lastResult, generatedLog, "generated", "generated", "generatedAt"),
    ...recentDynamicCacheEvent(source, lastResult, hitLog, "hit", "cache-hit", "cacheHitAt"),
    ...recentDynamicCacheEvent(source, lastResult, fallbackLog, "fallback", "fallback", "fallbackAt"),
    cleanupAt: Number(firstDefined(source.lastCleanupAt, source.cleanedAt, 0)) || 0,
    removedCount: Math.max(0, Number(firstDefined(source.lastCleanupRemoved, source.removedCount, 0)) || 0),
    lastError: String(firstDefined(source.lastError, lastResult.error, "") || ""),
  };
}

function compactCacheEvent(plate, at, zone, emptyText = "暂无") {
  if (!plate && !at) return emptyText;
  const parts = [["A", "B"].includes(zone) ? `${zone}区` : "分区未记录"];
  if (plate) parts.push(plate);
  if (at) parts.push(formatTime(at).slice(6));
  return parts.join(" · ");
}

function currentWindowRecord(state) {
  return Object.values(state.windows || {}).sort((left, right) => Number(right.lastSeenAt || 0) - Number(left.lastSeenAt || 0))[0];
}

function renderStatus(state) {
  const record = currentWindowRecord(state);
  const dot = document.getElementById("status-dot");
  dot.className = "status-dot";
  if (!record) {
    document.getElementById("current-status").textContent = "尚未完成首次检查";
    document.getElementById("last-updated").textContent = "页面打开20秒后开始记录";
    return;
  }
  const isFullscreen = record.lastState === "fullscreen";
  dot.classList.add(isFullscreen ? "fullscreen" : "warning");
  document.getElementById("current-status").textContent = isFullscreen ? "最近一次检测：正常全屏" : `最近一次检测：${record.stateLabel || "非全屏"}`;
  document.getElementById("last-updated").textContent = `检测时间 ${formatTime(record.lastSeenAt)}`;
}

function renderReasons(state) {
  const rows = Object.entries(state.reasonCounts || {}).sort((left, right) => right[1] - left[1]);
  const container = document.getElementById("reason-list");
  if (!rows.length) {
    container.innerHTML = '<p class="empty">暂无记录</p>';
    return;
  }
  container.innerHTML = rows.map(([key, count]) => `
    <div class="reason-row">
      <span>${escapeHtml(REASON_LABELS[key] || key)}</span>
      <b>${Number(count) || 0} 次</b>
    </div>
  `).join("");
}

function renderEvents(state) {
  const events = (state.recentEvents || []).filter((item) => item.type === "fullscreen-exit");
  const container = document.getElementById("event-list");
  if (!events.length) {
    container.innerHTML = '<p class="empty">暂无退出全屏记录</p>';
    return;
  }
  container.innerHTML = events.map((event) => {
    const recovery = RECOVERY_LABELS[event.recoveryStatus] || ["状态待确认", "recovery-wait"];
    return `
      <article class="event">
        <div class="event-top">
          <span class="event-title">${escapeHtml(event.reasonLabel || "检测到非全屏")}</span>
          <time class="event-time">${escapeHtml(formatTime(event.at))}</time>
        </div>
        <div class="event-meta">
          可信度 <span class="confidence">${escapeHtml(event.confidence || "低")}</span>
          · ${escapeHtml(event.fromState || "unknown")} → ${escapeHtml(event.toState || "unknown")}
          · <span class="${recovery[1]}">${recovery[0]}</span>
        </div>
      </article>
    `;
  }).join("");
}

function render(state) {
  currentState = state;
  document.getElementById("total-exits").textContent = Number(state.totalExits || 0);
  document.getElementById("recovery-success").textContent = Number(state.autoRecoverySuccess || 0);
  document.getElementById("recovery-failed").textContent = Number(state.autoRecoveryFailed || 0);
  renderStatus(state);
  renderReasons(state);
  renderEvents(state);
}

function showToast(message, failed = false) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.style.color = failed ? "#ff9a89" : "#71e1ab";
  window.setTimeout(() => { if (toast.textContent === message) toast.textContent = ""; }, 2200);
}

function localStorageGet(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (stored) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(stored || {});
    });
  });
}

function localStorageSet(items) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

function boundedNumber(value, minimum, maximum, fallback) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return fallback;
  return Math.min(maximum, Math.max(minimum, numericValue));
}

function normalizedScreenText(value, fallback) {
  const text = String(value ?? "").trim();
  return text || fallback;
}

function normalizedZoneTitle(value, zone, fallback) {
  const title = normalizedScreenText(value, fallback);
  const compact = title.replace(/\s/g, "");
  // Only migrate shipped defaults; preserve every other administrator title.
  const oldDefaults = zone === "A"
    ? ["A区待上车车辆", "A区候车"]
    : ["B区候车", "B区待上车车辆"];
  return oldDefaults.includes(compact) ? `${zone}区上车` : title;
}

function normalizeScreenSettings(settings = {}) {
  const defaults = B30_SCREEN_CONFIG.defaultSettings;
  return {
    enabled: typeof settings.enabled === "boolean" ? settings.enabled : defaults.enabled,
    entryPageSeconds: boundedNumber(settings.entryPageSeconds, 2, 30, defaults.entryPageSeconds),
    departurePageSeconds: boundedNumber(settings.departurePageSeconds, 0.5, 10, defaults.departurePageSeconds),
    fontMode: SCREEN_FONT_MODES.has(settings.fontMode) ? settings.fontMode : defaults.fontMode,
    mainTitle: normalizedScreenText(settings.mainTitle, defaults.mainTitle),
    aTitle: normalizedZoneTitle(settings.aTitle, "A", defaults.aTitle),
    bTitle: normalizedZoneTitle(settings.bTitle, "B", defaults.bTitle),
    mainAnnouncement: normalizedScreenText(settings.mainAnnouncement, defaults.mainAnnouncement),
    auxiliaryAnnouncement: normalizedScreenText(settings.auxiliaryAnnouncement, defaults.auxiliaryAnnouncement),
  };
}

function renderScreenSettings(settings) {
  currentScreenSettings = settings;
  document.getElementById("screen-enabled").checked = settings.enabled;
  document.getElementById("screen-entry-seconds").value = String(settings.entryPageSeconds);
  document.getElementById("screen-departure-seconds").value = String(settings.departurePageSeconds);
  document.getElementById("screen-main-title").value = settings.mainTitle;
  document.getElementById("screen-a-title").value = settings.aTitle;
  document.getElementById("screen-b-title").value = settings.bTitle;
  document.getElementById("screen-main-announcement").value = settings.mainAnnouncement;
  document.getElementById("screen-auxiliary-announcement").value = settings.auxiliaryAnnouncement;
  const fontMode = document.querySelector(`input[name="screen-font-mode"][value="${settings.fontMode}"]`);
  if (fontMode) fontMode.checked = true;

  const badge = document.getElementById("screen-state-badge");
  badge.className = `screen-state-badge ${settings.enabled ? "enabled" : "disabled"}`;
  badge.textContent = settings.enabled ? "已启用" : "厂家页面";
  document.getElementById("screen-enabled-copy").textContent = settings.enabled
    ? "关闭后恢复厂家页面，并停止当前与待播语音"
    : "当前显示厂家页面，开启后恢复自定义大屏";
}

function renderPendingScreenToggle() {
  const enabled = document.getElementById("screen-enabled").checked;
  const badge = document.getElementById("screen-state-badge");
  badge.className = `screen-state-badge ${enabled ? "enabled" : "disabled"}`;
  badge.textContent = "待保存";
  document.getElementById("screen-enabled-copy").textContent = enabled
    ? "保存后启用自定义公众大屏"
    : "保存后恢复厂家页面，并停止当前与待播语音";
}

function screenSettingsFromForm() {
  const selectedFontMode = document.querySelector('input[name="screen-font-mode"]:checked')?.value;
  return normalizeScreenSettings({
    enabled: document.getElementById("screen-enabled").checked,
    entryPageSeconds: document.getElementById("screen-entry-seconds").value,
    departurePageSeconds: document.getElementById("screen-departure-seconds").value,
    fontMode: selectedFontMode,
    mainTitle: document.getElementById("screen-main-title").value,
    aTitle: document.getElementById("screen-a-title").value,
    bTitle: document.getElementById("screen-b-title").value,
    mainAnnouncement: document.getElementById("screen-main-announcement").value,
    auxiliaryAnnouncement: document.getElementById("screen-auxiliary-announcement").value,
  });
}

async function loadScreenSettings() {
  if (screenDirty || screenBusy) return;
  const seq = ++screenRevision;
  lockScreenForm(true);
  try {
    const stored = await withTimeout(localStorageGet(B30_SCREEN_SETTINGS_KEY), PANEL_REPLY_MS, "屏幕读取超时");
    if (seq !== screenRevision || screenDirty) return;
    renderScreenSettings(normalizeScreenSettings(stored[B30_SCREEN_SETTINGS_KEY]));
    lockScreenForm(false);
  } catch {
    if (seq !== screenRevision) return;
    document.getElementById("screen-state-badge").textContent = "待核对";
    document.getElementById("screen-enabled-copy").textContent = "设置未读到，已保护原值。请点右上角刷新。";
    showToast("公众大屏设置未读到，未覆盖原值", true);
  }
}

async function saveScreenSettings() {
  if (screenBusy || !currentScreenSettings || document.getElementById("save-screen").disabled) return false;
  const form = document.getElementById("screen-settings-form");
  if (!form.reportValidity()) {
    showToast("请检查公众大屏设置", true);
    return false;
  }
  const settings = screenSettingsFromForm();
  if (currentScreenSettings.enabled && !settings.enabled && !confirmDisableBoard()) return false;
  screenRevision++;
  screenBusy = true;
  lockScreenForm(true);
  const announcementText = `${settings.mainAnnouncement}｜${settings.auxiliaryAnnouncement}`;
  try {
    await withTimeout(localStorageSet({
      [B30_SCREEN_SETTINGS_KEY]: settings,
      [SCREEN_NOTICE_KEY]: announcementText,
    }), PANEL_REPLY_MS, "写入待确认");
    screenDirty = false;
    renderScreenSettings(settings);
    showToast(settings.enabled ? "公众大屏设置已保存" : "设置已保存，当前显示厂家页面");
    return true;
  } catch {
    showToast("设置写入未确认，请重新打开核对，勿连续点击", true);
    return false;
  } finally {
    screenBusy = false;
    lockScreenForm(false);
  }
}

function confirmDisableBoard() {
  return window.confirm("关闭自定义大屏会切回厂家页面，并停止当前和待播语音。确认关闭吗？");
}

async function disableCustomScreen() {
  if (screenBusy || !currentScreenSettings || !confirmDisableBoard()) return;
  screenRevision++;
  screenBusy = true;
  lockScreenForm(true);
  try {
    const stored = await withTimeout(localStorageGet(B30_SCREEN_SETTINGS_KEY), PANEL_REPLY_MS, "屏幕读取超时");
    const storedSettings = stored[B30_SCREEN_SETTINGS_KEY];
    const settings = {
      ...(storedSettings && typeof storedSettings === "object" ? storedSettings : B30_SCREEN_CONFIG.defaultSettings),
      enabled: false,
    };
    await withTimeout(localStorageSet({ [B30_SCREEN_SETTINGS_KEY]: settings }), PANEL_REPLY_MS, "关闭待确认");
    screenDirty = false;
    renderScreenSettings(normalizeScreenSettings(settings));
    showToast("自定义大屏已关闭，已恢复厂家页面");
  } catch {
    showToast("关闭未确认，请核对屏幕和现场声音", true);
  } finally {
    screenBusy = false;
    lockScreenForm(false);
  }
}

function setVoiceTestStatus(message, state = "idle") {
  const status = document.getElementById("voice-test-status");
  if (!status) return;
  status.textContent = message;
  status.className = `voice-test-status ${state}`;
}

function withTimeout(promise, timeoutMs, message) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => finish(reject, new Error(message)), timeoutMs);
    Promise.resolve(promise).then((value) => finish(resolve, value), (error) => finish(reject, error));
  });
}

function loadReport() {
  chrome.runtime.sendMessage({ type: "B30_GET_FULLSCREEN_REPORT" }, (response) => {
    const error = chrome.runtime.lastError;
    if (error || !response?.ok || !response.state) {
      showToast("记录读取失败，请重新加载插件", true);
      return;
    }
    render(response.state);
  });
}

function runtimeMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) return resolve(null);
      resolve(response || null);
    });
  });
}

function renderVoiceDiagnostic(report) {
  const sse = report.sseDiagnostic;
  const dot = document.getElementById("voice-status-dot");
  dot.className = "status-dot";
  const sseAge = Date.now() - Number(sse?.at || 0);
  const recent = sseAge >= 0 && sseAge < 35 * 1000;
  const healthy = recent && sse?.state === "connected" && sse?.businessState === "valid";
  const status = document.getElementById("voice-status");
  const detail = document.getElementById("voice-last-scan");
  if (healthy) {
    dot.classList.add("fullscreen");
    status.textContent = "仅SSE车辆数据 · 连接正常";
    detail.textContent = (sse.lastEventAt ? `最近车辆数据 ${formatTime(sse.lastEventAt)}` : "等待新车辆数据") + " · 页面车辆识别已关闭";
    return;
  }
  dot.classList.add("warning");
  status.textContent = recent && sse?.businessState === "invalid"
    ? "SSE车辆数据异常"
    : recent && ["connecting", "reconnecting"].includes(sse?.state)
      ? "SSE正在连接或重连"
      : recent && sse?.state === "disconnected"
        ? "SSE暂时断开，正在自动重连"
        : "尚未收到有效的SSE连接状态";
  detail.textContent = (sse?.error || "请确认网约车上车指引页面已打开") + " · 页面车辆识别已关闭，不从页面补报车辆";
}

function renderVoiceSettings(report) {
  if (voiceSettingsDirty) return;
  const settings = report.settings || {};
  document.getElementById("voice-enabled").checked = settings.enabled === true;
  document.getElementById("voice-repeat-a").value = String(settings.repeatCountA ?? settings.repeatCount ?? 5);
  document.getElementById("voice-repeat-b").value = String(settings.repeatCountB ?? 0);
  document.getElementById("voice-pages-a").value = String(settings.minPagesA ?? 1);
  document.getElementById("voice-max-pages-b").value = String(settings.maxPagesB ?? 2);
  const rate = document.getElementById("voice-rate");
  const selectedRate = String(settings.rate || 0.85);
  const custom = rate.querySelector("[data-custom]");
  if (custom) custom.remove();
  if (![...rate.options].some(o => o.value === selectedRate)) {
    const option = new Option("已保存 · " + selectedRate + " 倍", selectedRate);
    option.dataset.custom = "true";
    rate.appendChild(option);
  }
  rate.value = selectedRate;
  volumeEdited = false;
  document.getElementById("voice-volume").value = String(settings.volume ?? 1);
  document.getElementById("voice-volume-value").textContent = `${Math.round(Number(settings.volume ?? 1) * 100)}%`;

  const select = document.getElementById("voice-name");
  const currentName = settings.voiceName || "";
  select.replaceChildren(new Option("系统自动选择", ""));
  for (const voice of report.voices || []) {
    const remoteLabel = voice.remote ? "（在线）" : "（本机）";
    select.appendChild(new Option(`${voice.voiceName || voice.lang} ${remoteLabel}`, voice.voiceName || ""));
  }
  if (currentName && ![...select.options].some(o => o.value === currentName)) {
    select.appendChild(new Option(currentName + "（已保存，暂未列出）", currentName));
  }
  select.value = currentName;
}

function renderVoiceLibrary(report) {
  const library = report.voiceLibrary || {};
  const expected = Number(library.expectedCount || 0);
  const generated = Number(library.generatedCount || 0);
  const failed = Number(library.failedCount || 0);
  const badge = document.getElementById("voice-library-status");
  const detail = document.getElementById("voice-library-detail");
  badge.className = "library-badge";
  if (library.error) {
    badge.classList.add("warning");
    badge.textContent = "读取异常";
    detail.textContent = `名单内语音库无法读取；名单外仍按联网生成与机械拼接兜底（${library.error}）`;
    return;
  }
  if (expected > 0 && generated >= expected && failed === 0) {
    badge.classList.add("ready");
    badge.textContent = "完整可用";
    detail.textContent = `已内置 ${generated.toLocaleString("zh-CN")} 个车牌；名单外优先联网生成完整自然语音`;
    return;
  }
  if (expected === 0 && generated === 0 && failed === 0) {
    badge.classList.add("ready");
    badge.textContent = "瘦身版";
    detail.textContent = "未内置预生成车牌整句；A/B区优先动态自然语音，异常时使用本地片段和系统语音兜底";
    return;
  }
  badge.classList.add("warning");
  badge.textContent = generated > 0 ? "部分可用" : "等待语音库";
  detail.textContent = `本地自然语音 ${generated.toLocaleString("zh-CN")} / ${expected.toLocaleString("zh-CN")}，失败 ${failed}`;
}

function renderDynamicVoiceCache(report) {
  const cache = dynamicCacheReport(report);
  const count = document.getElementById("dynamic-cache-count");
  count.textContent = cache.available ? `${cache.count.toLocaleString("zh-CN")} 条` : "等待数据";
  count.className = `library-badge${cache.available ? " ready" : " warning"}`;
  document.getElementById("dynamic-cache-summary").textContent = !cache.available
    ? "当前后台尚未上报缓存统计；播报记录仍会显示实际播放方式"
    : cache.lastError
    ? `最近一次动态生成异常：${cache.lastError.slice(0, 56)}`
    : `已缓存音频约 ${(cache.bytes / 1e6).toFixed(1)} MB；同车牌、同分区再来时可复用`;
  document.getElementById("dynamic-cache-generated").textContent = compactCacheEvent(cache.generatedPlate, cache.generatedAt, cache.generatedZone);
  document.getElementById("dynamic-cache-hit").textContent = compactCacheEvent(cache.hitPlate, cache.hitAt, cache.hitZone);
  document.getElementById("dynamic-cache-fallback").textContent = compactCacheEvent(cache.fallbackPlate, cache.fallbackAt, cache.fallbackZone);
  document.getElementById("dynamic-cache-cleanup").textContent = cache.cleanupAt
    ? `${formatTime(cache.cleanupAt).slice(6)} · 删除${cache.removedCount}条`
    : "等待执行";
  document.getElementById("dynamic-cache-policy").textContent = `同一车牌按 A/B 区分别保存，不按天删除。最多 ${cache.maxRecords.toLocaleString("zh-CN")} 份或约 ${(cache.maxBytes / 1e9).toFixed(2)} GB；到上限优先清理最久没用的语音。`;
}

// Operator-only details. The first preparation timestamp marks a turn, not a disk read.
// Avoid attributing before/after-turn time to a single substage; restored older logs
// without all three consistent timestamps retain their original total only.
function firstVoiceTiming(record) {
  const {receivedAt:received,firstPreparationStartedAt:turn,firstStartedAt:started}=record;
  const valid=n=>Number.isSafeInteger(n)&&n>0;
  if(!valid(received)||!valid(started)||started<received)return {total:null,split:null};
  const sec=ms=>(ms/1000).toFixed(1);
  return {total:sec(started-received),split:valid(turn)&&turn>=received&&turn<=started?
    `收到至轮到准备 ${sec(turn-received)} 秒 · 轮到至开播 ${sec(started-turn)} 秒`:null};
}

function renderVoiceLogs(report) {
  const queue = report.queueSummary;
  const hint = document.getElementById("queue-hint");
  if (hint) {
    const waiting = Math.max(Number(queue?.oldestFirstWaitMs)||0, Number(queue?.preparingFirstMs)||0);
    const where = queue?.activePhase === "preparing" && queue?.currentZone ? queue.currentZone+"区正在准备语音。" : "";
    const settings = report.settings || {};
    let message = "";
    if (!settings.enabled) message = "语音总开关已关闭。";
    else if (settings.volume === 0) message = "当前音量为 0，软件有播放记录也可能听不到。";
    else if (!settings.repeatCountA && !settings.repeatCountB) message = "两区次数均为 0，当前不播报。";
    else if (waiting>=10000) message = where + "首播已等 " + Math.floor(waiting/1000) + " 秒。请先留证，再排查排队、准备和播放状态。";
    else if (queue?.activePhase === "idle" && !queue.waitingA && !queue.waitingB) message = "当前无待播任务。";
    hint.textContent = message;
    hint.hidden = !message;
    hint.dataset.attention = String(waiting>=10000 || (settings.enabled && settings.volume === 0));
  }
  const queueText = queue ? ` · 待播A ${Number(queue.waitingA || 0)} / B ${Number(queue.waitingB || 0)} · ${queue.activePhase === "playing" ? "正在播放" : queue.activePhase === "preparing" ? "准备语音" : "空闲"}${queue.oldestFirstWaitMs > 0 ? ` · 首遍最长等待${Math.floor(queue.oldestFirstWaitMs / 1000)}秒` : ""}` : "";
  document.getElementById("voice-dedupe-count").textContent = `已识别${Number(report.dedupeCount || 0)}个车辆事件${queueText}${queue?.queueFullAttempts ? ` · 本次后台队列满退回${Number(queue.queueFullAttempts)}次（含重试）` : ""}`;
  const container = document.getElementById("voice-log-list");
  const logs = Array.isArray(report.logs) ? report.logs : [];
  if (!logs.length) {
    container.innerHTML = '<p class="empty">暂无播报记录</p>';
    return;
  }
  container.innerHTML = logs.slice(0, 20).map((record) => {
    const status = record.status === "recovery-skipped" && record.completionReason === "uncertain-inflight-no-replay"
      ? ["重启前播放结果未确认，已停止补播", "log-failed"]
      : VOICE_STATUS_LABELS[record.status] || ["状态待确认", "log-queued"];
    const errorForDisplay = record.status === "waiting-retry" && /\[durable-storage\] timeout/i.test(record.errorMessage || "")
      ? "保存播报状态的等待超时；需查看异常诊断区分排队或实际读写。" : record.errorMessage;
    const {total:firstWait,split:firstSplit}=firstVoiceTiming(record);
    return `
      <article class="event voice-log">
        <div class="event-top">
          <span class="event-title">${escapeHtml(record.plate)} · <strong>${escapeHtml(record.zone)}区</strong></span>
          <time class="event-time">${escapeHtml(formatTime(record.at))}</time>
        </div>
        <div class="event-meta">
          ${record.entryTime ? `入场${escapeHtml(record.entryTime)} · ` : ""}<span class="${status[1]}">${status[0]}</span>
          ${record.repeatCount ? ` · 已播${Number(record.roundsCompleted || 0)}/${Number(record.repeatCount)}轮` : ""}
          ${record.audioMode ? `<span class="audio-mode">· ${escapeHtml(AUDIO_MODE_LABELS[record.audioMode] || record.audioMode)}</span>` : ""}
          ${errorForDisplay ? ` · ${escapeHtml(errorForDisplay)}` : ""}
        </div>
        ${record.fallbackReason ? `<div class="event-meta log-failed">自然语音失败原因：${escapeHtml(record.fallbackReason)}</div>` : ""}
        ${record.cacheWarning ? `<div class="event-meta">${/time(d )?out|超时/i.test(record.cacheWarning) ? "缓存操作超时，不代表没有缓存或音频损坏。 " : ""}${escapeHtml(record.cacheWarning)}</div>` : ""}
        ${Number(record.lateAdmissionMs)>0 ? `<div class="event-meta timing-detail">入队记录在 ${(Number(record.lateAdmissionMs)/1000).toFixed(1)} 秒后确认，已恢复调度。此时间已计入等待。</div>` : ""}
        ${firstWait !== null ? `<div class="event-meta">收到事件至首次软件开播：${firstWait} 秒</div>` : ""}
          ${firstSplit ? `<div class="event-meta">${escapeHtml(firstSplit)}</div>` : ""}
        <div class="event-meta">${record.engineVersion ? `语音模块 ${escapeHtml(record.engineVersion)}` : "历史记录：未记录语音模块版本"}</div>
      </article>
    `;
  }).join("");
}

function renderVoiceCapabilities(report) {
  const versionNode = document.getElementById("voice-engine-state");
  if (versionNode) {
    versionNode.textContent = report.capabilities?.bNaturalSynthesis && report.capabilities?.bPageGate === "max"
      ? `语音引擎 ${report.voiceEngineVersion || "未知"}（非插件版本） · B区支持整句自然语音及超过页数停播`
      : "尚未识别到新版B区语音模块，请重新加载完整扩展后刷新场站页面。";
  }
  const node = document.getElementById("voice-b-page-state");
  if (!node) return;
  const gate = report.bPageGate;
  if (!gate || gate.pages === null || gate.pages === undefined) {
    node.textContent = "B区页数尚未获取；请打开并刷新场站页面。";
    return;
  }
  const state = gate.state === "disabled" ? "自动语音已关闭"
    : gate.state === "above-page-limit" ? "超过上限，自动播报已暂停"
    : gate.state === "no-zone-vehicles" ? "暂无可播车辆"
    : "页数允许，新到场车辆可按设定次数播报";
  node.textContent = `当前生效：B区 ${gate.pages} 页，上限 ${gate.maximum} 页 · ${state}`;
}

function renderVoiceReport(report) {
  currentVoiceReport = report;
  renderVoiceCapabilities(report);
  renderVoiceDiagnostic(report);
  renderVoiceLibrary(report);
  renderDynamicVoiceCache(report);
  renderVoiceSettings(report);
  renderVoiceLogs(report);
}

async function loadVoiceReport() {
  if (voiceBusy) return;
  const seq = ++voiceRevision;
  if (!voiceLoaded) lockVoiceForm(true);
  const response = await withTimeout(runtimeMessage({ type: "B30_GET_VOICE_REPORT" }), PANEL_REPLY_MS, "语音状态读取超时").catch(()=>null);
  if (seq !== voiceRevision || voiceBusy) return;
  if (!response?.ok || !response.report?.settings) {
    voiceLoaded = false;
    lockVoiceForm(true);
    document.getElementById("voice-status").textContent = "语音状态未确认";
    document.getElementById("voice-status-dot").className = "status-dot warning";
    document.getElementById("voice-last-scan").textContent = "保留现有设置，请点刷新核对。停止按钮仍可用。";
    showToast("读取未确认，已禁止覆盖语音设置", true);
    return;
  }
  voiceLoaded = true;
  renderVoiceReport(response.report);
  lockVoiceForm(false);
}

function voiceSettingsFromForm() {
  return {
    enabled: document.getElementById("voice-enabled").checked,
    repeatCountA: Number(document.getElementById("voice-repeat-a").value),
    repeatCountB: Number(document.getElementById("voice-repeat-b").value),
    minPagesA: Number(document.getElementById("voice-pages-a").value),
    maxPagesB: Number(document.getElementById("voice-max-pages-b").value),
    rate: Number(document.getElementById("voice-rate").value),
    pitch: currentVoiceReport?.settings?.pitch ?? 1,
    volume: !volumeEdited && Number.isFinite(currentVoiceReport?.settings?.volume)
      ? currentVoiceReport.settings.volume : Number(document.getElementById("voice-volume").value),
    voiceName: document.getElementById("voice-name").value,
  };
}

async function saveVoiceSettings(showSuccess = true) {
  if (!voiceLoaded || voiceBusy) return false;
  const seq = ++voiceRevision;
  voiceBusy = true;
  lockVoiceForm(true);
  const response = await withTimeout(runtimeMessage({ type: "B30_SAVE_VOICE_SETTINGS", settings: voiceSettingsFromForm() }), PANEL_REPLY_MS, "语音设置保存超时").catch(()=>null);
  if (seq !== voiceRevision) return false;
  voiceBusy = false;
  if (!response?.ok || !response.settings) {
    voiceLoaded = voiceSettingsDirty = false;
    document.getElementById("voice-status").textContent = "设置写入未确认，正在核对";
    showToast("设置写入未确认，请核对实际开关和现场声音", true);
    void loadVoiceReport();
    return false;
  }
  if (currentVoiceReport) currentVoiceReport.settings = response.settings;
  voiceSettingsDirty = false;
  renderVoiceSettings(currentVoiceReport);
  lockVoiceForm(false);
  if (showSuccess) showToast(response.settings.enabled
    ? `已保存：A区${response.settings.repeatCountA || "关闭"}${response.settings.repeatCountA ? "次" : ""}，B区${response.settings.repeatCountB || "关闭"}${response.settings.repeatCountB ? "次" : ""}`
    : "语音已关闭，正在播放与待播任务均已停止");
  void loadVoiceReport();
  return true;
}

function setVoiceTestBusy(busy, mode = "") {
  const local = document.getElementById("test-voice");
  const online = document.getElementById("test-dynamic-voice");
  const localB = document.getElementById("test-b-voice");
  local.disabled = busy;
  online.disabled = busy;
  localB.disabled = busy;
  document.getElementById("test-b-online").disabled = busy;
  document.getElementById("test-b-online").textContent = busy && mode === "online-b" ? "B区在线合成中…" : "检测B区在线新合成";
  local.textContent = busy && mode === "local" ? "A区试听中…" : "试听A区语音";
  localB.textContent = busy && mode === "local-b" ? "B区试听中…" : "试听B区自然语音";
  online.textContent = busy && mode === "online" ? "在线检测中…" : "检测A区在线新合成";
  document.getElementById("cancel-voice-test").disabled = !busy;
  if (!voiceLoaded || voiceBusy) lockVoiceForm(true);
}

async function cancelVoiceTest(showResult = true) {
  const test = activeVoiceTest;
  if (!test) return;
  test.cancelled = true;
  try {
    const response = await withTimeout(runtimeMessage({ type: "B30_CANCEL_VOICE_TEST", testId: test.id }),
      3000, "取消测试的确认超时，请检查现场声音，必要时点击立即停止全部播报。");
    if (showResult) setVoiceTestStatus(response?.ok
      ? "测试已取消；现场车辆队列不受影响。"
      : "未收到取消测试的确认，请检查现场声音，必要时点击立即停止全部播报。", response?.ok ? "idle" : "warning");
  } catch (error) {
    if (showResult) setVoiceTestStatus(String(error?.message || error), "warning");
  } finally {
    if (activeVoiceTest === test) {
      activeVoiceTest = null;
      setVoiceTestBusy(false);
    }
  }
}

async function runVoiceTest(mode) {
  if (activeVoiceTest || !voiceLoaded || voiceBusy) return;
  const test = { id: `diagnostic-${Date.now()}-${crypto.randomUUID()}`, cancelled: false };
  activeVoiceTest = test;
  setVoiceTestBusy(true, mode);
  setVoiceTestStatus(mode === "local"
    ? "正在请求本地音频试听；现场正在播报或排队时不会插播测试。"
    : mode === "local-b" ? "正在试听B区整句自然语音；优先使用B区缓存，无缓存时连接微软合成。"
    : "正在用新模拟车牌检测自然语音，最多等待30秒；跳过浏览器缓存并单独显示新合成证据。", "running");
  const testTimeoutMs = mode !== "local" ? VOICE_DYNAMIC_TEST_TIMEOUT_MS : VOICE_LOCAL_TEST_TIMEOUT_MS;
  try {
    const response = await withTimeout(runtimeMessage({
      type: "B30_TEST_VOICE",
      settings: voiceSettingsFromForm(),
      plate: mode === "online" || mode === "online-b" ? freshDiagnosticPlate() : "皖BDA0358",
      zone: mode === "local-b" || mode === "online-b" ? "B" : "A",
      testId: test.id,
      diagnosticMode: mode === "online-b" ? "online" : (mode === "local-b" ? "local" : mode),
      forceOnline: mode === "online" || mode === "online-b",
    }), testTimeoutMs, `测试超过${testTimeoutMs / 1000}秒未完成，已请求取消，不影响现场车辆播报`);
    if (test.cancelled) return;
    if (["busy", "production-busy"].includes(response?.status)) {
      setVoiceTestStatus("现场车辆正在播报或等待播报，本次未插播测试。请在空闲时重试。", "warning");
      return;
    }
    if (["cancelled", "test-cancelled"].includes(response?.status)) {
      setVoiceTestStatus("测试已取消或让位于现场车辆播报。", "idle");
      return;
    }
    if (mode === "online" || mode === "online-b") {
      const result = onlineTestSummary(response);
      setVoiceTestStatus(`${mode === "online-b" ? "B区" : "A区"} · ${result.text}`, result.state);
      showToast(result.state === "success" ? "本次在线新合成已验证" : "检测完成，请查看详细结果", result.state === "failed");
    } else if (mode === "local-b") {
      const naturalOk = response?.ok && ["dynamic-natural-generated", "dynamic-natural-cached"].includes(response.audioMode);
      setVoiceTestStatus(naturalOk
        ? `B区微软整句自然语音播放结束（${response.audioMode === "dynamic-natural-cached" ? "缓存命中" : "本次新合成"}），请确认车牌及“前往B区乘车”读音。`
        : `B区自然语音试听未通过：${response?.error || "没有获得完整自然语音"}`, naturalOk ? "success" : "failed");
    } else {
      const localOk = response?.ok && response.audioMode === "known-natural";
      setVoiceTestStatus(localOk
        ? `A区完整本地语音播放结束；请确认扬声器有声、车牌和分区读音正确。此项不检测微软在线连接。`
        : `本地试听未通过：${response?.error || "未使用预期的完整本地音频，请检查音频文件和输出设备"}`, localOk ? "success" : "failed");
    }
  } catch (error) {
    if (!test.cancelled) {
      test.cancelled = true;
      void runtimeMessage({ type: "B30_CANCEL_VOICE_TEST", testId: test.id });
      setVoiceTestStatus(String(error?.message || error), "failed");
    }
  } finally {
    if (activeVoiceTest === test) {
      activeVoiceTest = null;
      setVoiceTestBusy(false);
    }
  }
}

function reportText(state) {
  const reasons = Object.entries(state.reasonCounts || {})
    .sort((left, right) => right[1] - left[1])
    .map(([key, count]) => `- ${REASON_LABELS[key] || key}：${count}次`)
    .join("\n") || "- 暂无";
  const events = (state.recentEvents || [])
    .filter((item) => item.type === "fullscreen-exit")
    .slice(0, 20)
    .map((item) => `- ${formatTime(item.at)}｜${item.reasonLabel}｜可信度${item.confidence}｜${RECOVERY_LABELS[item.recoveryStatus]?.[0] || "状态待确认"}`)
    .join("\n") || "- 暂无";
  return `芜湖站B30全屏运行报告\n生成时间：${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}\n\n发现非全屏：${state.totalExits || 0}次\n自动恢复成功：${state.autoRecoverySuccess || 0}次\n自动恢复失败：${state.autoRecoveryFailed || 0}次\n\n推测原因：\n${reasons}\n\n最近记录：\n${events}\n\n说明：原因根据Chrome窗口状态、焦点及近期F11/双击推测，不能替代Chrome崩溃报告或Windows事件日志。`;
}

document.querySelectorAll(".tab-button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".tab-button").forEach((item) => item.classList.toggle("active", item === button));
    document.querySelectorAll(".tab-panel").forEach((panel) => panel.classList.toggle("active", panel.id === button.dataset.tab));
  });
});

document.getElementById("screen-settings-form").addEventListener("input", () => {
  screenDirty = true;
  renderPendingScreenToggle();
});
document.getElementById("screen-settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void saveScreenSettings();
});
document.getElementById("screen-enabled").addEventListener("change", renderPendingScreenToggle);
document.getElementById("disable-screen").addEventListener("click", () => { void disableCustomScreen(); });
document.getElementById("voice-volume").addEventListener("input", (event) => {
  volumeEdited = true;
  document.getElementById("voice-volume-value").textContent = `${Math.round(Number(event.target.value) * 100)}%`;
});
document.getElementById("save-voice").addEventListener("click", () => { void saveVoiceSettings(true); });
for (const id of ["voice-repeat-a", "voice-repeat-b", "voice-pages-a", "voice-max-pages-b", "voice-rate", "voice-volume", "voice-name"]) {
  document.getElementById(id).addEventListener("input", () => { voiceSettingsDirty = true; });
  document.getElementById(id).addEventListener("change", () => { voiceSettingsDirty = true; });
}
document.getElementById("voice-enabled").addEventListener("change", () => { void saveVoiceSettings(true); });
document.getElementById("test-voice").addEventListener("click", () => { void runVoiceTest("local"); });
document.getElementById("test-b-online").addEventListener("click", () => { void runVoiceTest("online-b"); });
document.getElementById("test-b-voice").addEventListener("click", () => { void runVoiceTest("local-b"); });
document.getElementById("test-dynamic-voice").addEventListener("click", () => { void runVoiceTest("online"); });
document.getElementById("cancel-voice-test").addEventListener("click", () => { void cancelVoiceTest(); });
document.getElementById("stop-all-voice").addEventListener("click", async () => {
  const stop = document.getElementById("stop-all-voice");
  if (stop.disabled) return;
  stop.disabled = true;
  voiceRevision++;
  voiceBusy = true;
  lockVoiceForm(true);
  const test = activeVoiceTest;
  if (test) test.cancelled = true;
  try {
    const response = await withTimeout(runtimeMessage({ type: "B30_VOICE_STOP_ALL" }),
      5000, "停止指令确认超时，请检查扩展状态与现场声音");
    if (!response?.ok) return showToast("停止指令未确认，请检查扩展状态", true);
    document.getElementById("voice-enabled").checked = false;
    setVoiceTestStatus("已停止当前音频、清空待播任务并关闭语音；重新开启前不会播报新车。", "idle");
    showToast("全部播报已停止");
  } catch (error) {
    setVoiceTestStatus(String(error?.message || error), "warning");
    showToast("停止指令未确认，请检查现场声音", true);
  } finally {
    voiceBusy = voiceLoaded = voiceSettingsDirty = false;
    stop.disabled = false;
    if (activeVoiceTest === test) {
      activeVoiceTest = null;
      setVoiceTestBusy(false);
    }
    void loadVoiceReport();
  }
});
window.addEventListener("pagehide", () => {
  if (activeVoiceTest) {
    activeVoiceTest.cancelled = true;
    void runtimeMessage({ type: "B30_CANCEL_VOICE_TEST", testId: activeVoiceTest.id });
  }
});
document.getElementById("refresh-voice").addEventListener("click", () => { void loadVoiceReport(); });
document.getElementById("clear-voice-logs").addEventListener("click", async () => {
  if (!window.confirm("确认清空车辆语音播报记录吗？车辆去重状态不会清除。")) return;
  const response = await runtimeMessage({ type: "B30_CLEAR_VOICE_LOGS" });
  if (!response?.ok) return showToast("清空失败", true);
  showToast("播报记录已清空");
  void loadVoiceReport();
});

document.getElementById("refresh").addEventListener("click", () => {
  if (screenDirty || voiceSettingsDirty) showToast("已保留尚未保存的编辑");
  document.dispatchEvent(new Event("b30-retry-theme"));
  void loadScreenSettings();
  loadReport();
  void loadVoiceReport();
});
document.getElementById("copy-report").addEventListener("click", async () => {
  if (!currentState) return;
  try {
    await navigator.clipboard.writeText(reportText(currentState));
    showToast("报告已复制");
  } catch {
    showToast("复制失败，请稍后重试", true);
  }
});
document.getElementById("clear-report").addEventListener("click", () => {
  if (!window.confirm("确认清空全屏退出统计和历史记录吗？")) return;
  chrome.runtime.sendMessage({ type: "B30_CLEAR_FULLSCREEN_REPORT" }, (response) => {
    const error = chrome.runtime.lastError;
    if (error || !response?.ok) {
      showToast("清空失败", true);
      return;
    }
    showToast("记录已清空");
    loadReport();
  });
});

void loadScreenSettings();
loadReport();
void loadVoiceReport();
