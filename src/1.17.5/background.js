try { importScripts("diagnostic-core.js", "diagnostic-agent.js"); } catch {}
try { importScripts("diagnostic-history.js"); } catch { /* An old/missing companion must not disable the primary log. */ }
try { importScripts("diagnostic-store.js"); } catch { /* Diagnostic errors never control speech. */ }
// Ledger failures are isolated from existing screen, network and speech services.
try { importScripts("records-core.js", "records-store.js", "records-xlsx.js", "records-service.js"); } catch (error) { console.error("B30 vehicle ledger unavailable", error); }
importScripts("native-voice-transport.js", "config.js", "news-text-decoder.js", "news-parser.js", "news-ranking.js", "china-aqi.js", "weather-forecast.js", "voice-state-store.js", "voice-manager.js");

try { importScripts("weather-diagnostics.js"); } catch { /* Diagnostics must never block the board or voice. */ }
try { importScripts("weather-refresh-engine.js"); } catch (error) { console.error("B30 weather recovery unavailable", error); }

try { importScripts("beijing-time-service.js"); } catch (error) { console.error("B30 network time unavailable", error); }

const WEATHER_CACHE_KEY = "b30WeatherLastSuccessV3";
const WARNING_CACHE_KEY = "b30OfficialWarningLastSuccess";
const WARNING_CACHE_MAX_MS = 60 * 60 * 1000;
let lastOfficialWarningSuccess = null;
const NEWS_CACHE_KEY = "b30NewsLastSuccess";
const NEWS_CACHE_SCHEMA_VERSION = 2;
const FULLSCREEN_STATE_KEY = "b30FullscreenSelfCheckState";
const FULLSCREEN_MONITOR_KEY = "b30FullscreenMonitorStats";
const FULLSCREEN_COOLDOWN_MS = 10 * 60 * 1000;
const FULLSCREEN_RETRY_MIN_MS = 30 * 1000;
const FULLSCREEN_RETRY_MAX_MS = 2 * 60 * 1000;
const FULLSCREEN_INTERACTION_WINDOW_MS = 20 * 1000;
const FULLSCREEN_EVENT_LIMIT = 80;
const B30_NATIVE_VOICE_HOST = "com.b30.voice_bridge";
const B30_DYNAMIC_VOICE_STATS_KEY = "b30VoiceDynamicCacheStats";
const B30_REMOTE_TTS_CONFIG_KEY = "b30VoiceRemoteTtsConfig";
const B30_DYNAMIC_STATS_FIELDS = new Set([
  "count", "bytes", "capacityDeleted", "lastCleanupAt", "lastCleanupDeleted",
  "maxRecords", "maxBytes", "maxAgeDays", "lastHitAt", "lastHitPlate",
  "lastGeneratedAt", "lastGeneratedPlate", "lastFallbackAt", "lastFallbackPlate",
  "lastStatus", "lastPlate", "lastError",
  "lastGeneratedZone", "lastHitZone", "lastFallbackZone",
]);
const B30_CACHE_POLICY = Object.freeze({maxAgeDays:0, maxRecords:40000, maxBytes:2 * 1024 ** 3});
let b30DynamicStatsStorageQueue = Promise.resolve(), b30PendingStatsBatch = null;

function sanitizeDynamicStatsPatch(value) {
  const source = value && typeof value === "object" ? value : {};
  const result = {};
  for (const [key, raw] of Object.entries(source)) {
    if (!B30_DYNAMIC_STATS_FIELDS.has(key)) continue;
    if (["lastGeneratedZone", "lastHitZone", "lastFallbackZone"].includes(key)) {
      result[key] = ["A", "B"].includes(raw) ? raw : "";
    } else if (["lastHitPlate", "lastGeneratedPlate", "lastFallbackPlate", "lastStatus", "lastPlate", "lastError"].includes(key)) {
      result[key] = String(raw || "").slice(0, key === "lastError" ? 180 : 40);
    } else {
      const number = Number(raw);
      if (Number.isFinite(number)) result[key] = Math.max(0, Math.round(number));
    }
  }
  // An older offscreen page may still send a plate/time without a zone.
  // Clear that event's previous zone instead of silently assigning it to a new car.
  for (const kind of ["Generated", "Hit", "Fallback"]) {
    if ((Object.hasOwn(result, `last${kind}Plate`) || Object.hasOwn(result, `last${kind}At`))
      && !Object.hasOwn(result, `last${kind}Zone`)) result[`last${kind}Zone`] = "";
  }
  return result;
}

function updateDynamicVoiceStats(patch) {
  const sanitized = sanitizeDynamicStatsPatch(patch);
  // Dashboard counters only; never coalesce durable playback permits, expiry or audio data.
  // Hold at most one accumulation batch behind a slow storage writer.
  if (b30PendingStatsBatch) {
    Object.assign(b30PendingStatsBatch.patch, sanitized);
    return b30PendingStatsBatch.completion;
  }
  const batch = { patch:sanitized };
  b30PendingStatsBatch = batch;
  batch.completion = b30DynamicStatsStorageQueue.catch(() => undefined).then(async () => {
    await new Promise(resolve => setTimeout(resolve, 100));
    b30PendingStatsBatch = null;
    const stored = await chrome.storage.local.get(B30_DYNAMIC_VOICE_STATS_KEY);
    const previous = stored[B30_DYNAMIC_VOICE_STATS_KEY] || {};
    const next = { ...previous, ...batch.patch, ...B30_CACHE_POLICY };
    if (Object.keys(next).some(k => !Object.is(next[k], previous[k]))) {
      await chrome.storage.local.set({ [B30_DYNAMIC_VOICE_STATS_KEY]: next });
    }
    return next;
  });
  b30DynamicStatsStorageQueue = batch.completion.catch(() => undefined);
  return batch.completion;
}

async function readDynamicVoiceStats() {
  await b30DynamicStatsStorageQueue.catch(() => undefined);
  const stored = await chrome.storage.local.get(B30_DYNAMIC_VOICE_STATS_KEY);
  return { ...(stored[B30_DYNAMIC_VOICE_STATS_KEY] || {}), ...B30_CACHE_POLICY };
}

async function readRemoteTtsConfig() {
  const stored = await chrome.storage.local.get(B30_REMOTE_TTS_CONFIG_KEY);
  const source = stored[B30_REMOTE_TTS_CONFIG_KEY] || {};
  return {
    endpoint: String(source.endpoint || "http://127.0.0.1:8767/api/b30-tts").slice(0, 180),
  };
}

const NEWS_SOURCES = [
  // 芜湖普通新闻池：芜湖新闻网“要闻”是主源，“大江资讯”只在主源
  // 不足本地目标数时补充，并继续执行标题党、天气稿和敏感内容过滤。
  {
    id: "wuhu-news-primary",
    label: "芜湖要闻",
    publisher: "芜湖新闻网",
    dimension: "local",
    channel: "localGeneral",
    pool: "local-news",
    refreshClass: "normal",
    category: "general",
    url: "https://www.wuhunews.cn/yaowen/",
    allowedHosts: ["wuhunews.cn"],
    limit: 50,
    quota: 8,
    maxAgeHours: 48,
    trustScore: 29,
    minScore: 40,
    filterWeatherNews: true,
  },
  {
    id: "wuhu-news-fallback",
    label: "芜湖要闻",
    publisher: "芜湖新闻网",
    dimension: "local",
    channel: "localGeneral",
    pool: "local-news",
    refreshClass: "normal",
    category: "general",
    url: "https://www.wuhunews.cn/djzx/index.html",
    pathFragment: "/djzx/",
    allowedHosts: ["wuhunews.cn"],
    limit: 40,
    quota: 8,
    maxAgeHours: 24,
    trustScore: 22,
    minScore: 44,
    filterWeatherNews: true,
    fallbackFor: "wuhu-news-primary",
    fallbackBelow: 4,
  },
  {
    id: "wuhu-government-departments",
    label: "芜湖要闻",
    publisher: "芜湖市人民政府",
    dimension: "local",
    channel: "localService",
    pool: "local-news",
    refreshClass: "normal",
    category: "general",
    url: "https://www.wuhu.gov.cn/xwzx/bmdt/index.html",
    pathFragment: "/xwzx/bmdt/",
    allowedHosts: ["wuhu.gov.cn"],
    limit: 36,
    quota: 8,
    maxAgeHours: 48,
    trustScore: 29,
    minScore: 48,
    requiredTitlePattern: /(交通|出行|公交|轨道|铁路|机场|道路|公路|客运|航道|教育|医疗|医保|养老|就业|招聘会|招聘服务|消费券|食品安全|公共服务|便民|图书馆|博物馆|文化场馆|应急|防汛)/,
  },
  {
    id: "wuhu-rail-operations",
    label: "芜湖要闻",
    publisher: "芜湖轨道交通",
    dimension: "transport-alert",
    channel: "serviceAlert",
    pool: "local-alert",
    refreshClass: "alert",
    alertAuthority: true,
    category: "transport",
    url: "https://www.wuhurailtransit.com/OperationalAnnouncements/list.aspx",
    headlineTag: "aside",
    publicationTimeTag: "time",
    pathFragments: ["/OperationalAnnouncements/", "/s/"],
    allowedHosts: ["wuhurailtransit.com", "mp.weixin.qq.com"],
    limit: 30,
    quota: 4,
    maxAgeHours: 24,
    trustScore: 30,
    minScore: 40,
    requiredTitlePattern: /(运营|停运|恢复|线路|车站|行车|客流|限流|出行|调整|延时|封闭|开放)/,
  },
  {
    id: "wuhu-transport-notices",
    label: "芜湖要闻",
    publisher: "芜湖市交通运输局",
    dimension: "transport-alert",
    channel: "serviceAlert",
    pool: "local-alert",
    refreshClass: "alert",
    alertAuthority: true,
    category: "transport",
    url: "https://jtj.wuhu.gov.cn/xwzx/tzgg/index.html",
    pathFragment: "/xwzx/tzgg/",
    allowedHosts: ["jtj.wuhu.gov.cn"],
    limit: 50,
    quota: 4,
    maxAgeHours: 24,
    trustScore: 30,
    minScore: 40,
    requiredTitlePattern: /(公交|客运|道路|公路|高速|桥|隧道|施工|封闭|交通|出行|班线|航道|航行|渡口|车站|线路|停运|恢复|管制|绕行|拥堵)/,
  },
  {
    id: "wuhu-traffic-police",
    label: "芜湖要闻",
    publisher: "芜湖交警",
    dimension: "transport-alert",
    channel: "serviceAlert",
    pool: "local-alert",
    refreshClass: "alert",
    alertAuthority: true,
    category: "transport",
    url: "https://gaj.wuhu.gov.cn/whjj/gsgg/index.html",
    pathFragment: "/whjj/gsgg/",
    allowedHosts: ["gaj.wuhu.gov.cn"],
    limit: 36,
    quota: 3,
    maxAgeHours: 24,
    trustScore: 30,
    minScore: 40,
    requiredTitlePattern: /(道路|公路|路段|施工|封闭|交通|出行|管制|绕行|拥堵|停车|安全提示)/,
  },
  {
    id: "wuhu-water-emergency",
    label: "芜湖应急提醒",
    publisher: "芜湖市水务局",
    dimension: "transport-alert",
    channel: "serviceAlert",
    pool: "local-alert",
    refreshClass: "alert",
    alertAuthority: true,
    category: "disaster",
    url: "https://shuiwuju.wuhu.gov.cn/",
    allowedHosts: ["shuiwuju.wuhu.gov.cn"],
    limit: 40,
    quota: 3,
    maxAgeHours: 24,
    trustScore: 30,
    minScore: 40,
    requiredTitlePattern: /(启动|终止|提升|降低|解除).{0,16}(应急响应|防汛响应|水旱灾害防御)|汛情|水情|山洪|洪水|内涝|台风|防汛|抗旱|水旱灾害/,
    excludedTitlePattern: /(采购|招标|中标|成交|询价|选聘|风险评估公众参与)/,
  },
  {
    id: "wuhu-emergency-alerts",
    label: "芜湖应急提醒",
    publisher: "芜湖市应急管理局",
    dimension: "transport-alert",
    channel: "serviceAlert",
    pool: "local-alert",
    refreshClass: "alert",
    alertAuthority: true,
    category: "disaster",
    url: "https://yjglj.wuhu.gov.cn/wuhu/site/label/8888?labelName=publicInfoList&siteId=6787891&organId=6596671&pageSize=20&pageIndex=1&isDate=true&dateFormat=yyyy-MM-dd&length=50&type=4&action=list&result=&isJson=true&keyWords=&isRel=true&catIds=&catId=6737861",
    format: "wuhu-public-json",
    minExtractTitleLength: 6,
    minTitleLength: 6,
    allowedHosts: ["yjglj.wuhu.gov.cn"],
    limit: 20,
    quota: 3,
    maxAgeHours: 24,
    trustScore: 30,
    minScore: 40,
    requiredTitlePattern: /(应急响应|预警|风险提示|安全提示|灾害|防汛|台风|暴雨|高温|大风|寒潮|地震|山洪|内涝|停产|停业|停课|转移)/,
  },
  {
    id: "wuhu-culture-events",
    label: "芜湖要闻",
    publisher: "芜湖市文化和旅游局",
    dimension: "culture",
    channel: "localService",
    pool: "local-service",
    refreshClass: "normal",
    category: "culture",
    url: "https://ct.wuhu.gov.cn/whsbwg/zlan/index.html",
    pathFragment: "/whsbwg/zlan/",
    allowedHosts: ["ct.wuhu.gov.cn"],
    limit: 30,
    quota: 2,
    maxAgeHours: 72,
    trustScore: 27,
    minScore: 40,
    requiredTitlePattern: /(预告|展览|演出|开放|预约|活动|讲座|展期|博物馆|图书馆|景区)/,
    excludedTitlePattern: /(回顾|圆满|闭幕|结束|成功举办)/,
  },
  {
    id: "wuhu-library-events",
    label: "芜湖要闻",
    publisher: "芜湖市图书馆",
    dimension: "culture",
    channel: "localService",
    pool: "local-service",
    refreshClass: "normal",
    category: "culture",
    url: "https://ct.wuhu.gov.cn/whstsg/hdxx/index.html",
    pathFragment: "/whstsg/hdxx/",
    allowedHosts: ["ct.wuhu.gov.cn"],
    limit: 30,
    quota: 2,
    maxAgeHours: 72,
    trustScore: 27,
    minScore: 40,
    requiredTitlePattern: /(预告|开放|预约|活动|讲座|展览|阅读|图书馆)/,
    excludedTitlePattern: /(回顾|圆满|闭幕|结束|成功举办)/,
  },
  {
    id: "xinhua-china",
    label: "中国要闻",
    publisher: "新华网",
    dimension: "china",
    channel: "national",
    pool: "china-news",
    refreshClass: "normal",
    category: "general",
    url: "https://www.news.cn/politics/szlb/index.html",
    freshDatedUrl: true,
    allowedHosts: ["news.cn", "xinhuanet.com"],
    limit: 36,
    quota: 8,
    maxAgeHours: 24,
    trustScore: 30,
    minScore: 42,
    excludedTitlePattern: /^(?:视频|微视频|直播|海报|图解|评论|漫评|观察|述评|社评)[丨｜|：:]/,
  },
  {
    id: "cctv-china",
    label: "中国要闻",
    publisher: "央视网",
    dimension: "china",
    channel: "national",
    pool: "china-news",
    refreshClass: "normal",
    category: "general",
    url: "https://news.cctv.com/2019/07/gaiban/cmsdatainterface/page/china_1.jsonp?cb=china",
    format: "cctv-jsonp",
    allowedHosts: ["cctv.com"],
    limit: 36,
    quota: 8,
    maxAgeHours: 24,
    trustScore: 29,
    minScore: 40,
  },
  {
    id: "chinanews-china",
    label: "中国要闻",
    publisher: "中国新闻网",
    dimension: "china",
    channel: "national",
    pool: "china-news",
    refreshClass: "normal",
    category: "general",
    url: "https://www.chinanews.com.cn/china.shtml",
    freshDatedUrl: true,
    allowedHosts: ["chinanews.com.cn"],
    limit: 40,
    quota: 8,
    maxAgeHours: 24,
    trustScore: 27,
    minScore: 40,
  },
  {
    id: "cnr-china",
    label: "中国要闻",
    publisher: "央广网",
    dimension: "china",
    channel: "national",
    pool: "china-news",
    refreshClass: "normal",
    category: "general",
    url: "https://www.cnr.cn/news/",
    allowedHosts: ["cnr.cn"],
    encodingHint: "gb18030",
    headlineTag: "strong",
    preferAnchorTitle: true,
    limit: 36,
    quota: 8,
    maxAgeHours: 24,
    trustScore: 29,
    minScore: 42,
    excludedTitlePattern: /^(?:视频|微视频|直播|海报|图解|评论|漫评|观察|述评|社评)[丨｜|：:]/,
  },
  {
    id: "gov-china-authority",
    label: "中国要闻",
    publisher: "中国政府网",
    dimension: "china",
    channel: "authorityNotice",
    pool: "china-authority",
    refreshClass: "authority",
    category: "policy",
    url: "https://www.gov.cn/lianbo/YAOWENLIEBIAO.json",
    format: "gov-json",
    allowedHosts: ["gov.cn"],
    limit: 30,
    quota: 2,
    maxAgeHours: 24,
    trustScore: 31,
    minScore: 48,
    requiredTitlePattern: /(发布|通知|政策|办法|条例|规定|应急|救援|公共服务|教育|医疗|医保|社保|交通|就业|养老|消费|食品安全|灾害|防汛|台风)/,
  },
  {
    id: "xinhua-world",
    label: "国际要闻",
    publisher: "新华网",
    dimension: "world",
    channel: "world",
    pool: "world-news",
    refreshClass: "normal",
    category: "world",
    url: "https://www.news.cn/world/jsxw/index.html",
    freshDatedUrl: true,
    allowedHosts: ["news.cn", "xinhuanet.com"],
    limit: 36,
    quota: 8,
    maxAgeHours: 36,
    trustScore: 30,
    minScore: 40,
    excludedTitlePattern: /^(?:视频|微视频|直播|海报|图解|评论|漫评|观察|述评|社评)[丨｜|：:]/,
  },
  {
    id: "cctv-world",
    label: "国际要闻",
    publisher: "央视网",
    dimension: "world",
    channel: "world",
    pool: "world-news",
    refreshClass: "normal",
    category: "world",
    url: "https://news.cctv.com/2019/07/gaiban/cmsdatainterface/page/world_1.jsonp?cb=world",
    format: "cctv-jsonp",
    allowedHosts: ["cctv.com"],
    limit: 36,
    quota: 8,
    maxAgeHours: 36,
    trustScore: 29,
    minScore: 40,
  },
  {
    id: "chinanews-world",
    label: "国际要闻",
    publisher: "中国新闻网",
    dimension: "world",
    channel: "world",
    pool: "world-news",
    refreshClass: "normal",
    category: "world",
    url: "https://www.chinanews.com.cn/world.shtml",
    freshDatedUrl: true,
    allowedHosts: ["chinanews.com.cn"],
    limit: 36,
    quota: 8,
    maxAgeHours: 36,
    trustScore: 27,
    minScore: 40,
  },
  {
    id: "mfa-consular-alerts",
    label: "旅客安全提示",
    publisher: "中国领事服务网",
    dimension: "world",
    channel: "serviceAlert",
    pool: "traveler-alert",
    refreshClass: "authority",
    alertAuthority: true,
    category: "traveler-safety",
    url: "https://cs.mfa.gov.cn/aqtx/",
    allowedHosts: ["mfa.gov.cn"],
    limit: 30,
    quota: 2,
    maxAgeHours: 36,
    trustScore: 31,
    minScore: 40,
    requiredTitlePattern: /(提醒中国公民|中国公民注意|暂勿前往|谨慎前往|避免前往|安全形势|安全提醒|领事提醒|防范.{0,16}(风险|诈骗|袭击|灾害)|撤离)/,
  },
];

function weatherText(code) {
  if (code === 0) return "晴";
  if (code === 1) return "晴间多云";
  if (code === 2) return "多云";
  if (code === 3) return "阴";
  if ([45, 48].includes(code)) return "雾";
  if ([51, 53, 55].includes(code)) return "毛毛雨";
  if ([56, 57, 66, 67].includes(code)) return "冻雨";
  if ([61, 63, 65].includes(code)) return "降雨";
  if ([80, 81, 82].includes(code)) return "阵雨";
  if ([71, 73, 75, 77].includes(code)) return "降雪";
  if ([85, 86].includes(code)) return "阵雪";
  if ([95, 96, 99].includes(code)) return "雷阵雨";
  return "天气良好";
}

async function readCache(key, maxHours, now) {
  const cached = (await readPublicSnapshot(key))[key];
  if (!Number.isFinite(now) || !Number.isSafeInteger(cached?.savedAt) || cached.savedAt <= 0 ||
      cached.savedAt > now + 60000 || now - cached.savedAt >= maxHours * 3600000) return null;
  return cached;
}

async function fetchText(url, timeoutMs = B30_WEATHER_CONFIG.requestTimeoutMs, headers = undefined) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-store", headers,
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    if (!response.ok) throw new Error(`http ${response.status}`);
    return await publicResponseBody(response, 2 * 1024 * 1024);
  } finally {
    clearTimeout(timer);
  }
}

function isAllowedNewsUrl(value, source) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && (source.allowedHosts || []).some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

// Article URLs arrive from external lists or an old cache. Matching a
// publisher's domain alone does not authorize a request to every subdomain.
let newsHostPermissions;
function authorizedNewsRequest(value,source) {
  if(typeof value!=="string"||value.length>2048||!isAllowedNewsUrl(value,source))return false;
  const origin=new URL(value).origin;
  newsHostPermissions ??= new Set(chrome.runtime.getManifest?.()?.host_permissions || []);
  return newsHostPermissions.size ? newsHostPermissions.has(origin+"/*") : origin===new URL(source.url).origin;
}

async function fetchNewsDocument(url, source, timeoutMs = B30_WEATHER_CONFIG.newsSourceTimeoutMs) {
  if (!authorizedNewsRequest(url, source)) throw new Error("NEWS_URL_REJECTED: host is outside the configured source");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, Number(timeoutMs || 5000)));
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-store", credentials:"omit", referrerPolicy:"no-referrer",
      redirect:url===source.url?"follow":"error" });
    if (!response.ok) throw new Error(`http ${response.status}`);
    if (!authorizedNewsRequest(response.url || url, source)) throw new Error("NEWS_REDIRECT_REJECTED: final host is outside the configured source");
    const bytes = await publicResponseBody(response, 4 * 1024 * 1024, false);
    const decoded = B30NewsTextDecoder.decodeHtml(bytes, {
      contentType: response.headers?.get?.("content-type") || "",
      encodingHint: source.encodingHint || "",
    });
    return { ...decoded, finalUrl: response.url || url, byteLength: bytes.byteLength };
  } finally {
    clearTimeout(timer);
  }
}

function isCorruptNewsItem(item) {
  const title = String(item?.title || "").trim();
  return !title || B30NewsTextDecoder.isCorruptText(title) || /\uFFFD|锟斤拷/.test(title);
}

function newsRepairKey(item) {
  const url = String(item?.url || "").trim();
  return url ? `${String(item?.sourceId || "")}|${url}` : "";
}

function configuredSourceForItem(item) {
  const byId = NEWS_SOURCES.find((source) => source.id === item?.sourceId);
  if (byId && isAllowedNewsUrl(item?.url, byId)) return byId;
  return NEWS_SOURCES.find((source) => isAllowedNewsUrl(item?.url, source)) || null;
}

function uniqueNewsRows(rows) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).filter((item) => {
    const key = newsRepairKey(item) || `${item?.publisher || item?.source || ""}|${item?.title || ""}|${item?.publishedAt || ""}`;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function repairAndSanitizeNewsCache(cached, now = Date.now()) {
  if (!cached || typeof cached !== "object") return null;
  const groups = ["items", "normalItems", "serviceAlerts"];
  const registry = new Map();
  const fallbackExpiry = Number(cached.savedAt || 0)
    + Math.max(0.01, Number(B30_WEATHER_CONFIG.newsCacheMaxHours || 2)) * 3600000;
  const itemExpiry = (item) => Number(item?.sourceCacheUntil || fallbackExpiry || 0);
  const register = (item, group, attempt = {}) => {
    if (!item || typeof item !== "object") return;
    const key = newsRepairKey(item);
    if (!key) return;
    const expiresAt = itemExpiry(item);
    const current = registry.get(key) || { item, groups: new Set(), lastAttemptAt: 0, lastError: "", expiresAt };
    current.groups.add(group);
    current.lastAttemptAt = Math.max(current.lastAttemptAt, Number(attempt.lastAttemptAt) || 0);
    current.lastError = String(attempt.lastError || current.lastError || "").slice(0, 120);
    current.expiresAt = Math.min(Number(current.expiresAt || expiresAt), expiresAt);
    registry.set(key, current);
  };
  for (const group of groups) for (const item of Array.isArray(cached[group]) ? cached[group] : []) register(item, group);
  for (const entry of Array.isArray(cached.quarantinedItems) ? cached.quarantinedItems : []) {
    const item = entry?.item || entry;
    const itemGroups = Array.isArray(entry?.groups) && entry.groups.length ? entry.groups : ["items", "normalItems"];
    for (const group of itemGroups.filter((name) => groups.includes(name))) register(item, group, entry);
  }

  const repairs = new Map();
  for (const [key, value] of registry) {
    if (!isCorruptNewsItem(value.item) || value.expiresAt <= now) continue;
    const repairedTitle = B30NewsTextDecoder.repairReversibleMojibake(value.item.title);
    if (!repairedTitle) continue;
    repairs.set(key, {
      ...value.item,
      title: repairedTitle,
      sourceEncoding: "utf-8",
      sourceEncodingEvidence: "legacy-reversible-mojibake",
      titleRepair: "reversible-mojibake",
    });
  }
  const candidates = [...registry.entries()]
    .filter(([key, value]) => isCorruptNewsItem(value.item)
      && value.expiresAt > now
      && !repairs.has(key)
      && configuredSourceForItem(value.item))
    .sort((left, right) => left[1].lastAttemptAt - right[1].lastAttemptAt)
    .slice(0, 2);
  await Promise.all(candidates.map(async ([key, value]) => {
    const source = configuredSourceForItem(value.item);
    value.lastAttemptAt = now;
    try {
      const document = await fetchNewsDocument(
        value.item.url,
        source,
        Math.min(3000, Number(B30_WEATHER_CONFIG.newsSourceTimeoutMs || 5000)),
      );
      const requestedUrl = new URL(value.item.url);
      const finalUrl = new URL(document.finalUrl || value.item.url);
      const sourceUrl = new URL(source.url);
      const normalizedPath = (url) => url.pathname.replace(/\/+$/, "") || "/";
      if (normalizedPath(requestedUrl) !== normalizedPath(sourceUrl)
        && normalizedPath(finalUrl) === normalizedPath(sourceUrl)) {
        throw new Error("NEWS_ARTICLE_REDIRECT_REJECTED: article redirected to the source index");
      }
      const title = B30NewsTextDecoder.extractArticleTitle(document.text);
      if (!title) throw new Error("NEWS_TITLE_REPAIR_FAILED: article has no reliable title");
      repairs.set(key, {
        ...value.item,
        title,
        sourceEncoding: document.encoding,
        sourceEncodingEvidence: `article-${document.evidence}`,
        titleRepair: "article-refetch",
      });
      value.lastError = "";
    } catch (error) {
      value.lastError = String(error?.message || error || "repair failed").slice(0, 120);
    }
  }));

  const result = { ...cached, schemaVersion: NEWS_CACHE_SCHEMA_VERSION };
  for (const group of groups) {
    result[group] = uniqueNewsRows((Array.isArray(cached[group]) ? cached[group] : []).flatMap((item) => {
      if (!isCorruptNewsItem(item)) return [item];
      const repaired = repairs.get(newsRepairKey(item));
      return repaired ? [repaired] : [];
    }));
  }
  for (const [key, value] of registry) {
    const repaired = repairs.get(key);
    if (!repaired) continue;
    for (const group of value.groups) {
      if (!groups.includes(group) || result[group].some((item) => newsRepairKey(item) === key)) continue;
      result[group].push(repaired);
    }
  }
  result.quarantinedItems = [...registry.entries()]
    .filter(([key, value]) => isCorruptNewsItem(value.item) && !repairs.has(key) && value.expiresAt > now)
    .slice(0, 12)
    .map(([, value]) => ({
      item: value.item,
      groups: [...value.groups],
      lastAttemptAt: value.lastAttemptAt || 0,
      ...(value.lastError ? { lastError: value.lastError } : {}),
    }));
  result.diagnostics = {
    ...(cached.diagnostics || {}),
    cacheRepair: {
      decoderVersion: NEWS_CACHE_SCHEMA_VERSION,
      detectedCount: [...registry.values()].filter((value) => isCorruptNewsItem(value.item)).length,
      repairedCount: repairs.size,
      quarantinedCount: result.quarantinedItems.length,
      checkedAt: now,
    },
  };
  return result;
}

function cachedRowsForSource(cached, source, now) {
  if (!cached) return [];
  const ttl = Math.max(0.01, Number(B30_WEATHER_CONFIG.newsCacheMaxHours || 2)) * 3600000;
  const rows = uniqueNewsRows([...(cached.normalItems || []), ...(cached.items || []), ...(cached.serviceAlerts || [])])
    .filter(item => item?.sourceId === source.id && !isCorruptNewsItem(item) && isAllowedNewsUrl(item.url, source))
    .map(item => {
      // A successful fetch from another publisher must never renew this one.
      const sourceFetchedAt = Number(item.sourceFetchedAt ?? item.fetchedAt ?? cached.savedAt);
      const sourceCacheUntil = Math.min(cached.savedAt + ttl, sourceFetchedAt + ttl, Number(item.sourceCacheUntil ?? Infinity));
      return { ...item, sourceFetchedAt, sourceCacheUntil, publisher:source.publisher || source.label,
        source:source.publisher || source.label, dimension:source.dimension, channel:source.channel || "general" };
    })
    .filter(item => Number.isSafeInteger(item.sourceFetchedAt) && item.sourceFetchedAt > 0 &&
      item.sourceFetchedAt <= Math.min(cached.savedAt,now) + 60000 &&
      Number.isFinite(item.sourceCacheUntil) && item.sourceCacheUntil > now);
  return B30NewsRanking.rankSourceItems(rows, source, now);
}

function warningType(title) {
  if (/雷电|强对流|雷暴大风|雷雨大风|冰雹/.test(title)) return "thunder";
  if (/暴雨|洪水|积涝/.test(title)) return "rain";
  if (/暴雪|降雪/.test(title)) return "snow";
  if (/道路结冰|冻雨|霜冻/.test(title)) return "ice";
  if (/高温/.test(title)) return "heat";
  if (/台风|大风/.test(title)) return "wind";
  if (/大雾|霾|沙尘/.test(title)) return "fog";
  if (/寒潮|低温/.test(title)) return "cold";
  return "warning";
}

// NMC titles may contain the previous level before “降级为/调整为”. Never
// infer the current grade from the highest-coloured word in the whole title.
function warningIdentity(title) {
  const text = title.replace(/\s+/g, "").split(/防御指南|防御措施|防范建议/)[0];
  const region = text.split(/气象台|气象局|发布|解除|预警/)[0]
    .match(/镜湖区|弋江区|鸠江区|湾沚区|繁昌区|南陵县|无为市|芜湖市?/g)?.pop();
  if (!region) return null;
  if (!/预警|警报/.test(text)) throw new Error("invalid");
  const parts = text.split(/调整为|变更为|降级为|升级为|改发|更新为|改为/);
  const current = parts.at(-1);
  // Longest names first so 雷暴大风 and 海上大风 never collapse into 大风.
  // The icon manifest regression test exercises every local hazard family.
  const hazard = /森林草原火险|道路结冰|雷雨大风|低温冰冻|低温冻害|地质灾害|山洪灾害|持续低温|森林火险|海上大雾|海上大风|空气污染|草原火险|道路结雪|雷暴大风|沙尘暴|干热风|强对流|强降温|强降雨|泥石流|重污染|冻雨|台风|暴雨|高温|寒潮|大雾|暴雪|大风|冰雹|干旱|雷电|霜冻|雪灾|严寒|低温|内涝|大雪|寒冷|沙尘|滑坡|降温|雷暴|霾/;
  const kind = current.match(hazard)?.[0] || text.match(hazard)?.[0] || "气象";
  const color = current.match(/(?:红|橙|黄|蓝)色(?=预警|警报|$)/g)?.pop() || "";
  const level = { 红色: "red", 橙色: "orange", 黄色: "yellow", 蓝色: "blue" }[color] || "unknown";
  return { key:region + ":" + kind, region, level, label:kind + color + "预警", type:warningType(kind),
    withdrawn:/解除|取消|终止|撤销/.test(text) };
}

function warningActions(title) {
  const first=warningIdentity(title);
  if(!first) return [];
  const body=title.replace(/\s+/g,"").split(/防御指南|防御措施|防范建议/)[0];
  const clauses=body.split(/(?:[，,；;。]|并且|并|同时)(?=(?:重新|继续)?(?:发布|改发|解除|取消|终止|撤销))/);
  if(clauses.length===1){
    // Never treat a multi-action sentence we cannot separate as an
    // authoritative empty list. Single upgrades/downgrades stay intact.
    if(first.withdrawn && /(?:预警|警报).*?(?:改发|发布|取消|解除|终止|撤销).*?(?:预警|警报)/.test(body)) throw new Error("invalid");
    return [first];
  }
  // Keep the source title verbatim for the ticker. Only unambiguous actions
  // from the same issuer get their own identities/colours and local icons.
  const actions=new Map();
  for(const [i,clause] of clauses.entries()){
    const id=warningIdentity(i===0?clause:first.region+"气象台"+clause);
    if(!id || id.region!==first.region || id.key.endsWith(":气象") || (!id.withdrawn&&id.level==="unknown"))
      throw new Error("invalid");
    actions.set(id.key,{...id,explicitAction:true});
  }
  return [...actions.values()];
}

function warningIssuedTime(raw, now) {
  const m = String(raw || "").trim().match(/^(20\d\d)[/-](\d{1,2})[/-](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) throw new Error("invalidTime");
  const parts = [m[1],m[2],m[3],m[4],m[5],m[6] || 0].map(Number);
  const [year,month,day,hour,minute,second] = parts;
  const local = new Date(Date.UTC(year,month-1,day,hour,minute,second));
  const check = [local.getUTCFullYear(),local.getUTCMonth()+1,local.getUTCDate(),local.getUTCHours(),local.getUTCMinutes(),local.getUTCSeconds()];
  if (check.some((v,i) => parts[i] !== v)) throw new Error("invalidTime");
  const at = local.getTime() - 8 * 3600000;
  if (at > now + 60000) throw new Error("future");
  // The provider's active list, not an estimated duration, owns normal
  // validity. A replay from a previous year is not a plausible live alert.
  if (now - at >= 365 * 86400000) throw new Error("stale");
  return at;
}

function activeWarningItems(latest) {
  return [...latest.values()].filter(item=>!item.withdrawn)
    .sort((a,b)=>b.score-a.score || b.issuedAt-a.issuedAt);
}

function localWarningRows(list, updatedAt, expiresAt, stale = false, now = updatedAt) {
  const latest = new Map(), uncertain = new Set();
  let invalid = "";
  for (const item of list) {
    const title = String(item?.title || "").trim();
    const issuedText = String(item?.issuetime || item?.issuedText || "");
    let actions, issuedAt;
    try {
      if (!title || title.length > 240 || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(title)) throw new Error("invalid");
      actions = warningActions(title);
      if (!actions.length) continue;
      issuedAt = warningIssuedTime(issuedText, updatedAt);
    } catch (error) {
      // An unrelated malformed row must not suppress a valid local warning.
      // A change with an untrusted time cannot refresh an older warning in
      // that same district and family. A cached fallback keeps its old TTL.
      for(const id of actions || [])uncertain.add(id.key);
      invalid ||= error.message;
      continue;
    }
    // A partial multi-page refresh can preserve an earlier signal. It never
    // extends that signal's TTL. Re-parsing a compound cached title must not
    // resurrect a sibling that was withdrawn after the original issue.
    const observed = stale ? Number(item.updatedAt ?? updatedAt) : updatedAt;
    const until = stale ? Math.min(expiresAt, Number(item.expiresAt ?? expiresAt), observed+WARNING_CACHE_MAX_MS) : expiresAt;
    if (!(observed>0 && observed<=updatedAt && issuedAt<=observed+60000 && until>now)) continue;
    for (const id of actions) {
      if(stale && item.warningIdentity && item.warningIdentity!==id.key) {
        // Older caches shortened this exact, single title. Never guess for
        // compound titles: their other component might have been withdrawn.
        if(actions.length!==1 || id.explicitAction || item.explicitAction ||
            id.key!==id.region+":低温冰冻" || item.warningIdentity!==id.region+":低温") continue;
      }
      const previous = latest.get(id.key);
      if (previous && (previous.issuedAt > issuedAt || (previous.issuedAt === issuedAt && previous.withdrawn))) continue;
      if (id.withdrawn) { latest.set(id.key,{withdrawn:true,issuedAt}); continue; }
      const level = id.level;
      const priority = ["red","orange"].includes(level) ? "critical" : "high";
      let url = "https://www.nmc.cn/publish/alarm.html";
      try {
        const parsed = new URL(item.url || url, "https://www.nmc.cn");
        if (parsed.origin === "https://www.nmc.cn" && !parsed.username && !parsed.password) url = parsed.href;
      } catch { /* The optional link is not the warning. */ }
      latest.set(id.key,{
        source: "官方气象预警", title, shortLabel:id.label, issuedAt, issuedText,
        warningRegion:id.region, warningIdentity:id.key, publishedPrecision:"minute",
        explicitAction:id.explicitAction===true,
        iconUrl:String(item.pic || item.iconUrl || ""),
        url,
        alertType:id.type, alertLevel:level, priority,
        repeatWeight:priority === "critical" ? 4 : level === "yellow" ? 3 : 2,
        score:level === "red" ? 1200 : level === "orange" ? 1150 : level === "yellow" ? 1100 : 1050,
        status:stale ? "stale" : "live", stale, updatedAt:observed, expiresAt:until,
      });
    }
  }
  for(const key of uncertain)if(!latest.get(key)?.withdrawn)latest.delete(key);
  if (invalid && !latest.size) throw new Error(invalid);
  return {invalid,latest,uncertain};
}

// The province-wide feed can span pages during severe weather. Use the
// original 9 s budget for ALL pages; never run concurrent continuation calls.
async function readWarningPages(started) {
  const params = new URLSearchParams({ pageNo: "1", pageSize: "100", signaltype: "", signallevel: "", province: "安徽省" });
  const rows=[], firstRows=new Set();
  let expected=0, pages=0;
  for(let n=1;n<=3;n++){
    const left=Math.floor(9000-(performance.now()-started));
    if(left<=0)break;
    params.set("pageNo",String(n));
    let page;
    try {
      const payload=JSON.parse(await fetchText("https://www.nmc.cn/rest/findAlarm?" + params, left,
        { Accept: "application/json, text/javascript, */*; q=0.01", "X-Requested-With": "XMLHttpRequest" }));
      page=payload?.data?.page;
      if(!Array.isArray(page?.list) || payload.success===false || Number(payload.code)<0 ||
         (Number(payload.code)>=400 && Number(payload.code)<=599))throw new Error("invalid");
    } catch(error) {
      if(n===1)throw error;
      break;
    }
    const positive=v=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):0;
    if (positive(page.pageNo) && Number(page.pageNo)!==n) break;
    expected=Math.max(expected,positive(page.total),positive(page.count));
    pages=Math.max(pages,positive(page.totalPage),positive(page.totalPages),positive(page.pages),positive(page.pageCount));
    if (page.list.length) {
      // A backend ignoring pageNo must not be able to "complete" a list
      // simply by sending the first 100 rows repeatedly.
      const first=page.list[0], key=JSON.stringify([first?.title,first?.issuetime,first?.url]);
      if(firstRows.has(key))break;
      firstRows.add(key);
      const room=300-rows.length;
      rows.push(...page.list.slice(0,room));
      if(page.list.length>room)break;
    }
    const more=expected>rows.length || pages>n || page.hasNext===true || page.hasNextPage===true ||
      (!expected && !pages && page.list.length===100 && page.hasNext!==false && page.hasNextPage!==false);
    if(!more)return {rows,partial:false};
    if(!page.list.length || rows.length>=300)break;
  }
  if(!rows.length)throw new Error("incompletePages");
  return {rows,partial:true};
}

async function cachedWarnings(now) {
  const cached=lastOfficialWarningSuccess || (await readPublicSnapshot(WARNING_CACHE_KEY))[WARNING_CACHE_KEY];
  const savedAt=Number(cached?.savedAt || 0);
  const expiresAt=Math.min(Number(cached?.expiresAt || savedAt+WARNING_CACHE_MAX_MS),savedAt+WARNING_CACHE_MAX_MS);
  let usable=Number.isFinite(now) && Array.isArray(cached?.items) && savedAt>0 && savedAt<=now &&
    Number.isFinite(expiresAt) && expiresAt>now;
  let items=[];
  if(usable) {
    try { items=activeWarningItems(localWarningRows(cached.items,savedAt,expiresAt,true,now).latest); }
    catch { usable=false; }
  }
  const withdrawn=new Map();
  if (usable && Array.isArray(cached.withdrawn)) {
    for(const row of cached.withdrawn.slice(0,300)){
      if(!Array.isArray(row))continue;
      const [key,issuedAt,until]=row;
      if(typeof key==="string" && key.length<=50 && Number.isSafeInteger(issuedAt) && issuedAt>0 &&
          issuedAt<=savedAt+60000 && Number.isSafeInteger(until) && until>now && until<=expiresAt)
        withdrawn.set(key,{withdrawn:true,issuedAt,expiresAt:until});
    }
  }
  return {items,savedAt,expiresAt,usable,present:Boolean(cached),withdrawn};
}

// Only an incomplete fetch has to arbitrate against the last valid records.
// A truncated, out-of-order feed must not downgrade, clear or resurrect a
// later signal. Keep just identity, publication time and TTL for a withdrawal.
function mergeIncompleteWarnings(latest,uncertain,previous) {
  const preserve=(key,prior)=>{
    const next=latest.get(key);
    if(!uncertain.has(key) && (!next || prior.issuedAt>next.issuedAt ||
        (prior.issuedAt===next.issuedAt && prior.withdrawn)))latest.set(key,prior);
  };
  for(const prior of previous.items)preserve(prior.warningIdentity,prior);
  for(const [key,prior] of previous.withdrawn)preserve(key,prior);
}

async function fetchOfficialWarnings() {
  const clock = weatherReferenceTime();
  const started = performance.now();
  const record = (status,reason,observedAt,cached = false) => {
    try {
      void globalThis.B30WeatherDiagnostics?.record({source:"warning",provider:"nmc",status,reason,cached,observedAt,
        durationMs:Math.round(performance.now() - started)})?.catch?.(() => {});
    } catch { /* Alert delivery is independent of diagnostics. */ }
  };
  try {
    const {rows,partial}=await readWarningPages(started);
    const savedAt = advanceWeatherReference(await clock).now;
    if (!Number.isFinite(savedAt)) throw new Error("clock");
    const expiresAt = savedAt + WARNING_CACHE_MAX_MS;
    const {latest,invalid,uncertain}=localWarningRows(rows,savedAt,expiresAt);
    if (partial) {
      if(!latest.size)throw new Error("incompletePages");
      mergeIncompleteWarnings(latest,uncertain,await cachedWarnings(savedAt));
    }
    const items=activeWarningItems(latest),withdrawn=[];
    for(const [key,item] of latest) {
      if(item.withdrawn)withdrawn.push([key,item.issuedAt,item.expiresAt || expiresAt]);
    }
    // A positive empty result is authoritative too. If persisting it fails,
    // evict the obsolete disk value rather than resurrect a withdrawn alert.
    lastOfficialWarningSuccess = {items,savedAt,expiresAt,withdrawn};
    persistPublicSnapshot(WARNING_CACHE_KEY, { [WARNING_CACHE_KEY]:lastOfficialWarningSuccess },
      () => chrome.storage.local.remove(WARNING_CACHE_KEY));
    const fallback=items.some(item=>item.stale);
    const reason=partial?"incompletePages":invalid || (items.length ? "fresh" : "emptyWarnings");
    record(partial||invalid ? "partial" : "success",reason,items[0]?.issuedAt,fallback);
    return {items,status:partial?"partial":items.length?"live":"empty",authoritative:!partial&&!invalid,stale:fallback,
      savedAt,expiresAt,internetOnline:true};
  } catch (error) {
    const now = advanceWeatherReference(await clock).now;
    const {items,savedAt,expiresAt,usable,present}=await cachedWarnings(now);
    const reason = error.name === "AbortError" ? "timeout" : error.name === "SyntaxError" ? "invalid"
      : /^http /.test(error.message) ? "http" : error.reason || (["invalidTime","invalid","future","clock","stale","incompletePages"].includes(error.message) ? error.message : "network");
    record("error", reason, items[0]?.issuedAt, usable && items.length > 0);
    return { items, status:usable ? "stale" : present && Number.isFinite(now) ? "expired" : "unavailable",
      authoritative:false, stale:usable, savedAt:savedAt || null, expiresAt:expiresAt || null, internetOnline:false };
  }
}

function buildWeatherUrl() {
  const params = new URLSearchParams({
    latitude: String(B30_WEATHER_CONFIG.latitude),
    longitude: String(B30_WEATHER_CONFIG.longitude),
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,rain,snowfall,weather_code,wind_speed_10m,is_day,visibility",
    daily: "temperature_2m_max,temperature_2m_min,uv_index_max",
    hourly: "precipitation_probability",
    timeformat: "unixtime",
    wind_speed_unit: "ms",
    timezone: "Asia/Shanghai",
    forecast_days: "2",
  });
  return `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
}

function buildAirQualityUrl() {
  const params = new URLSearchParams({
    latitude: String(B30_WEATHER_CONFIG.latitude),
    longitude: String(B30_WEATHER_CONFIG.longitude),
    current: "pm2_5,uv_index",
    timeformat: "unixtime",
    timezone: "Asia/Shanghai",
    forecast_days: "1",
  });
  return `https://air-quality-api.open-meteo.com/v1/air-quality?${params.toString()}`;
}

// Public data must remain usable while local storage is busy or unavailable.
// A read deadline does not attach a late callback to the live state.
async function readPublicSnapshot(keys, timeoutMs = 1000) {
  let timer;
  try {
    return await Promise.race([
      chrome.storage.local.get(keys),
      new Promise(resolve => { timer = setTimeout(() => resolve({}), timeoutMs); }),
    ]) || {};
  } catch { return {}; }
  finally { clearTimeout(timer); }
}

// Complete snapshots, not deltas: one outstanding write and at most the newest
// replacement per independent key. Never replay an unbounded queue after a stall.
const publicWrites = new Map();
function persistPublicSnapshot(key, values, onFailure) {
  const existing = publicWrites.get(key);
  const latest = { values, onFailure };
  if (existing) { existing.latest = latest; return; }
  const slot = { latest };
  publicWrites.set(key, slot);
  void Promise.resolve().then(async () => {
    try {
      while (slot.latest) {
        const next = slot.latest;
        slot.latest = null;
        try { await chrome.storage.local.set(next.values); }
        catch {
          if (next.onFailure && !slot.latest) {
            try { await next.onFailure(); } catch { /* The memory snapshot stays authoritative. */ }
          }
        }
      }
    } finally { publicWrites.delete(key); }
  });
}

// Bound decoded body size too: Content-Length may be absent or compressed.
async function publicResponseBody(response, maxBytes, text = true) {
  const tooLarge = () => Object.assign(new Error("public-response-too-large"), { reason: "tooLarge" });
  if (Number(response.headers?.get?.("content-length")) > maxBytes) {
    response.body?.cancel?.().catch(() => {});
    throw tooLarge();
  }
  if (!response.body?.getReader) {
    const value = text ? await response.text() : await response.arrayBuffer();
    if ((text ? value.length : value.byteLength) > maxBytes) throw tooLarge();
    return value;
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { void reader.cancel().catch(() => {}); throw tooLarge(); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let pos = 0;
  for (const part of parts) { bytes.set(part, pos); pos += part.byteLength; }
  return text ? new TextDecoder().decode(bytes) : bytes.buffer;
}

function weatherMetric(value, digits = 0) {
  if (typeof value !== "number" && !(typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 10 ** digits) / 10 ** digits : null;
}

const WEATHER_HEALTH_KEY = "b30WeatherHealthV1101";
const WEATHER_VALID_CODES = new Set([0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99]);
let weatherHealth = { healthy: false, consecutiveFailures: 0, lastAttemptAt: 0, lastSuccessAt: 0, observedAt: null, error: "not-requested", clockStatus: "unverified" };

function weatherTimestamp(seconds) {
  return typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0 && Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : null;
}

function weatherFreshAt(observedAt, now, minutes = 45) {
  return Number.isFinite(now) && typeof observedAt === "number" && Number.isFinite(observedAt) && observedAt > 0
    && observedAt <= now + 60000 && now - observedAt <= minutes * 60000;
}

function weatherNumber(value, min, max, digits = 0) {
  const number = weatherMetric(value, digits);
  return number !== null && Number(value) >= min && Number(value) <= max ? number : null;
}

// Hourly provincial bulletin is independent of the 15-minute weather model.
const CN_AQI_KEY = "b30OfficialWuhuAqiV1";
let cnAqiMemo = null;
async function getWuhuAqi() {
  const run = await B30WeatherRefresh.sync(["aqi"]);
  return (await run.complete).wpFields.cityAir;
}
// Unsupported declared units are missing, not unlabelled numbers. Older
// provider responses omit unit metadata; retain the requested defaults then.
// Visibility still requires a positive unit confirmation in metres.
function weatherMeasurement(data, key, unit, min, max, digits = 0) {
  const actual = data?.current_units?.[key];
  if (actual !== undefined && String(actual).trim().replace("µ", "μ") !== unit) return null;
  return weatherNumber(data?.current?.[key], min, max, digits);
}
function weatherTodayRange(data, now) {
  const daily = data?.daily || {}, units = data?.daily_units || {};
  const empty = { low: null, high: null };
  if (!Number.isFinite(now)) return empty;
  const day = ms => Math.floor((ms + 8 * 3600000) / 86400000);
  const today = day(now);
  const dates = daily.time;
  const index = dates === undefined ? (day(weatherTimestamp(data?.current?.time)) === today ? 0 : -1)
    : Array.isArray(dates) ? dates.findIndex(t => day(weatherTimestamp(t)) === today) : -1;
  if (index < 0) return empty;
  const read = key => Array.isArray(daily[key]) && (units[key] === undefined || units[key] === "°C")
    ? weatherNumber(daily[key][index], -90, 60) : null;
  const low = read("temperature_2m_min"), high = read("temperature_2m_max");
  return low === null || high === null || low > high ? empty : { low, high };
}
function normalizeWeatherData(data, air, fetchedAt) {
  const current = data?.current || {};
  const code = weatherMetric(current.weather_code);
  const known = WEATHER_VALID_CODES.has(code) && Number(current.weather_code) === code;
  const observedAt = weatherTimestamp(current.time);
  const airObservedAt = weatherTimestamp(air?.current?.time);
  const airFresh = weatherFreshAt(airObservedAt, fetchedAt, Number(B30_WEATHER_CONFIG.airMaxAgeMinutes || 60));
  return {
    location: B30_WEATHER_CONFIG.locationName,
    weatherCode: known ? code : null,
    condition: known ? weatherText(code) : "暂无",
    temperature: weatherMeasurement(data, "temperature_2m", "°C", -90, 60),
    apparentTemperature: weatherMeasurement(data, "apparent_temperature", "°C", -120, 100),
    precipitation: weatherMeasurement(data, "precipitation", "mm", 0, 1000, 2),
    rain: weatherMeasurement(data, "rain", "mm", 0, 1000, 2),
    snowfall: weatherMeasurement(data, "snowfall", "cm", 0, 1000, 2),
    windSpeed: weatherMeasurement(data, "wind_speed_10m", "m/s", 0, 150, 1),
    humidity: weatherMeasurement(data, "relative_humidity_2m", "%", 0, 100),
    visibilityMeters: data?.current_units?.visibility === "m" && typeof current.visibility === "number" && current.visibility >= 0
      ? weatherNumber(current.visibility, 0, 1000000) : null,
    ...(B30ChinaAir.fresh(cnAqiMemo,fetchedAt) || B30ChinaAir.empty),
    // Current UV cannot be inferred from the daily maximum.
    uvIndex: airFresh ? weatherNumber(air?.current?.uv_index, 0, 50) : null,
    pm25: airFresh ? weatherMeasurement(air, "pm2_5", "μg/m³", 0, 5000) : null,
    airObservedAt,
    airFresh,
    isDay: current.is_day === 1 ? true : current.is_day === 0 ? false : null,
    observedAt,
    rainForecast: data?.hourly_units?.precipitation_probability !== undefined &&
      data.hourly_units.precipitation_probability !== "%" ? null :
      B30WeatherForecast.summarizeUpcomingRain(data?.hourly, fetchedAt),
    ...weatherTodayRange(data, fetchedAt),
    savedAt: fetchedAt,
  };
}

function validWeatherCore(weather) {
  return weather && Number.isFinite(weather.temperature) && weather.temperature >= -90 && weather.temperature <= 60 && WEATHER_VALID_CODES.has(weather.weatherCode)
    && Number.isFinite(weather.observedAt) && weather.observedAt > 0;
}

function usableWeatherCache(saved, now) {
  const max = Math.max(0, Number(B30_WEATHER_CONFIG.cacheMaxHours || 12)) * 3600000;
  return Number.isFinite(now) && validWeatherCore(saved) && Number.isFinite(saved.savedAt)
    && saved.savedAt > 0 && saved.savedAt <= now + 60000 && now - saved.savedAt < max;
}

async function weatherReferenceTime() {
  const mono = globalThis.performance?.now?.();
  try {
    const service = globalThis.B30BeijingTimeService;
    const current = service?.status?.();
    const result = current?.ok ? current : await service?.getTime();
    if (current?.ok) void service.getTime().catch(() => {});
    const at = globalThis.performance?.now?.();
    if (result?.ok && ["synced", "holdover"].includes(result.status) && Number.isFinite(result.epochMs) && Number.isFinite(at)) {
      return { now: result.epochMs, clockStatus: result.status, monotonicAt: at, syncedAt: result.syncedAt ?? result.epochMs };
    }
  } catch { /* A failed calibration cannot qualify an observation or a cache hit. */ }
  return { now: null, clockStatus: "unavailable", monotonicAt: mono };
}

function advanceWeatherReference(reference) {
  const at = globalThis.performance?.now?.();
  const unavailable = { ...reference, now: null, clockStatus: "unavailable", monotonicAt: at };
  if (!Number.isFinite(reference.now) || !Number.isFinite(reference.monotonicAt) || !Number.isFinite(at)) return unavailable;
  const delta = at - reference.monotonicAt, now = reference.now + delta;
  return delta >= 0 && now - reference.syncedAt <= 86400000 ? { ...reference, now: Math.round(now), monotonicAt: at } : unavailable;
}

async function fetchWeather(onCore, keepSnapshotReader) {
  const run = await B30WeatherRefresh.sync(["core","air","aqi"], (lane, result) => {
    if (lane === "core" && result.ok && onCore) onCore(result);
  });
  if (keepSnapshotReader) keepSnapshotReader(run.current);
  if (run.initial.ok && onCore) onCore(run.initial);
  // Existing warning responses need only the core outcome: do not hold an
  // authoritative warning behind an unrelated slow air or city AQI source.
  return run.when("core");
}

async function fetchWeatherAndWarnings(onCore) {
  let currentWeather;
  const [weatherResult, warningResult] = await Promise.allSettled([fetchWeather(onCore, read=>{currentWeather=read;}), fetchOfficialWarnings()]);
  // Optional sources may have corrected an earlier observation while a slow
  // warning check was outstanding. Read memory at dispatch; no network, clock
  // recalibration, disk read or extra wait is introduced here.
  const weatherResponse = weatherResult.status === "fulfilled" ? currentWeather() : { ok: false, status: "hidden", internetOnline: false };
  const warningResponse = warningResult.status === "fulfilled" ? warningResult.value : { items: [], status: "unavailable", authoritative: false, stale: false, internetOnline: false };
  return {
    ...weatherResponse,
    officialWarnings: warningResponse.items,
    officialWarningStatus: warningResponse.status,
    officialWarningsAuthoritative: warningResponse.authoritative,
    officialWarningsStale: warningResponse.stale,
    officialWarningExpiresAt: warningResponse.expiresAt || null,
    internetOnline: Boolean(weatherResponse.internetOnline || warningResponse.internetOnline),
  };
}

// Service workers may be suspended between requests, so this is deliberately a
// small in-memory cache. The full mixed queue is still persisted in
// chrome.storage by fetchNews() and remains the last-resort offline fallback.
const newsSourceRuntime = new Map();

function newsSourceRefreshMs(source) {
  const minutes = source.refreshClass === "alert"
    ? B30_WEATHER_CONFIG.newsAlertRefreshMinutes
    : source.refreshClass === "authority"
      ? B30_WEATHER_CONFIG.newsAuthorityRefreshMinutes
      : B30_WEATHER_CONFIG.newsNormalRefreshMinutes;
  return Math.max(1, Number(minutes || 15)) * 60 * 1000;
}

function newsSourceCachedRows(previous, source, now) {
  const times = (previous.ranked || []).map((row) => Number(row.sourceFetchedAt || row.fetchedAt)).filter((value) => Number.isFinite(value) && value > 0);
  const lastSuccessAt = Number(previous.lastSuccessAt) || (times.length ? Math.max(...times) : 0);
  const sourceCacheUntil = lastSuccessAt + Math.max(0.01, Number(B30_WEATHER_CONFIG.newsCacheMaxHours || 2)) * 3600000;
  if (!lastSuccessAt || sourceCacheUntil <= now) return { ranked: [], lastSuccessAt };
  const ranked = B30NewsRanking.rankSourceItems(previous.ranked || [], source, now)
    .map((row) => ({ ...row, sourceFetchedAt: lastSuccessAt, sourceCacheUntil }));
  return { ranked, lastSuccessAt };
}

async function fetchRankedNewsSource(source, fetchedAt, deadline = Infinity) {
  const prior = newsSourceRuntime.get(source.id);
  // A corrected reference clock can make a previous successful refresh look
  // future-dated. Do not promote it or let its interval block fresh retrieval.
  const previous = prior && Number(prior.lastSuccessAt || 0) <= fetchedAt + 60000 ? prior : {
    ranked: [],
    failureCount: 0,
    nextFetchAt: 0,
    circuitUntil: 0,
  };
  const cached = newsSourceCachedRows(previous, source, fetchedAt);
  if (fetchedAt < previous.circuitUntil) {
    return { ranked: cached.ranked, lastSuccessAt: cached.lastSuccessAt, extractedCount: previous.extractedCount || 0, status: cached.ranked.length ? "circuit-cache" : "circuit-cache-expired", encoding: previous.encoding || "", encodingEvidence: previous.encodingEvidence || "" };
  }
  if ((previous.ranked.length || !previous.failureCount) && fetchedAt < previous.nextFetchAt) {
    return { ranked: cached.ranked, lastSuccessAt: cached.lastSuccessAt, extractedCount: previous.extractedCount || 0, status: cached.ranked.length ? "interval-cache" : "interval-cache-expired", encoding: previous.encoding || "", encodingEvidence: previous.encodingEvidence || "" };
  }

  try {
    const budget = Number.isFinite(deadline) ? deadline - performance.now() : Infinity;
    if (budget < 500) return { ...cached, status:cached.ranked.length ? "budget-cache" : "budget", extractedCount:0 };
    const document = await fetchNewsDocument(source.url, source, Math.min(budget, Number(B30_WEATHER_CONFIG.newsSourceTimeoutMs || 5000)));
    const extracted = B30NewsParser.extractNews(document.text, source, fetchedAt);
    const ranked = B30NewsRanking.rankSourceItems(extracted, source, fetchedAt).map((row) => ({
      ...row,
      sourceEncoding: document.encoding,
      sourceEncodingEvidence: document.evidence,
      sourceFetchedAt: fetchedAt,
      sourceCacheUntil: fetchedAt + Math.max(0.01, Number(B30_WEATHER_CONFIG.newsCacheMaxHours || 2)) * 3600000,
    }));
    newsSourceRuntime.set(source.id, {
      ranked,
      lastSuccessAt: fetchedAt,
      extractedCount: extracted.length,
      encoding: document.encoding,
      encodingEvidence: document.evidence,
      failureCount: 0,
      nextFetchAt: fetchedAt + newsSourceRefreshMs(source),
      circuitUntil: 0,
    });
    return { ranked, lastSuccessAt: fetchedAt, extractedCount: extracted.length, status: "live", encoding: document.encoding, encodingEvidence: document.evidence };
  } catch (error) {
    const failureCount = Number(previous.failureCount || 0) + 1;
    const threshold = Math.max(1, Number(B30_WEATHER_CONFIG.newsFailureThreshold || 2));
    const circuitUntil = failureCount >= threshold
      ? fetchedAt + Math.max(1, Number(B30_WEATHER_CONFIG.newsCircuitBreakMinutes || 30)) * 60 * 1000
      : 0;
    newsSourceRuntime.set(source.id, {
      ...previous,
      failureCount,
      circuitUntil,
      nextFetchAt: circuitUntil || fetchedAt + newsSourceRefreshMs(source),
    });
    return {
      ranked: cached.ranked,
      lastSuccessAt: cached.lastSuccessAt,
      extractedCount: previous.extractedCount || 0,
      status: cached.ranked.length ? "failure-cache" : "failed",
      encoding: previous.encoding || "",
      encodingEvidence: previous.encodingEvidence || "",
      error: String(error?.message || error || "fetch failed").slice(0, 160),
    };
  }
}

async function fetchNews() {
  // The page gives a request 45 s including clock, cache and fallback. Leave
  // room to return a usable partial result even if all providers are slow.
  const deadline = performance.now() + 41000;
  const sourceDiagnostics = [];
  let preparedCache = null;
  try {
    const reference = await weatherReferenceTime();
    const fetchedAt = advanceWeatherReference(reference).now;
    if (!Number.isFinite(fetchedAt)) throw new Error("clock");
    const sourceResults = new Map();
    const priorCache = await readCache(NEWS_CACHE_KEY, B30_WEATHER_CONFIG.newsCacheMaxHours, fetchedAt);
    if (priorCache) {
      try { preparedCache = await repairAndSanitizeNewsCache(priorCache, fetchedAt); } catch { preparedCache = null; }
    }
    const concurrency = Math.max(1, Math.min(2, Number(B30_WEATHER_CONFIG.newsSourceConcurrency || 2)));
    const fetchSourceList = async (sources) => {
      // Two workers, not batches of two: an unrelated slow host does not block
      // the free slot. Consume results in configuration order for stable ranking.
      let next = 0;
      const results = [];
      const take = async () => {
        while (next < sources.length) {
          const index = next++;
          results[index] = await fetchRankedNewsSource(sources[index], fetchedAt, deadline);
        }
      };
      await Promise.all(Array.from({length:Math.min(concurrency,sources.length)}, take));
      results.forEach((result,index) => {
        const source = sources[index];
        sourceResults.set(source.id, result);
        sourceDiagnostics.push({
          sourceId:source.id, publisher:source.publisher, pool:source.pool || "general",
          refreshClass:source.refreshClass || "normal", ok:result.status === "live" || result.status === "interval-cache", status:result.status,
          extractedCount:result.extractedCount, acceptedCount:result.ranked.length, lastSuccessAt:result.lastSuccessAt || null,
          ...(result.encoding ? { encoding:result.encoding, encodingEvidence:result.encodingEvidence || "" } : {}),
          ...(result.error ? { error:result.error } : {}),
        });
      });
    };
    await fetchSourceList(NEWS_SOURCES.filter((source) => !source.fallbackFor));
    const neededFallbacks = NEWS_SOURCES.filter((source) => source.fallbackFor
      && (sourceResults.get(source.fallbackFor)?.ranked.length || 0) < Number(source.fallbackBelow || 1));
    await fetchSourceList(neededFallbacks);
    for (const source of NEWS_SOURCES.filter((item) => item.fallbackFor && !neededFallbacks.includes(item))) {
      sourceDiagnostics.push({
        sourceId: source.id,
        publisher: source.publisher,
        pool: source.pool || "general",
        refreshClass: source.refreshClass || "normal",
        ok: true,
        status: "primary-active",
        extractedCount: 0,
        acceptedCount: 0,
      });
    }
    const queueAt = advanceWeatherReference(reference).now;
    if (!Number.isFinite(queueAt)) throw new Error("clock");
    const networkSeen = sourceDiagnostics.some(row => row.status === "live");
    for (const source of NEWS_SOURCES) {
      const result = sourceResults.get(source.id);
      if (!result || result.ranked.length || !["failed", "circuit-cache-expired", "interval-cache-expired", "budget"].includes(result.status)) continue;
      const repairedRows = cachedRowsForSource(preparedCache, source, queueAt);
      if (!repairedRows.length) continue;
      sourceResults.set(source.id, {
        ...result,
        ranked: repairedRows,
        lastSuccessAt: Math.max(...repairedRows.map((item) => Number(item.sourceFetchedAt || 0))),
        status: "repair-cache",
        encoding: repairedRows[0].sourceEncoding || result.encoding || "",
        encodingEvidence: repairedRows[0].sourceEncodingEvidence || result.encodingEvidence || "",
      });
      const diagnostic = sourceDiagnostics.find((item) => item.sourceId === source.id);
      if (diagnostic) {
        diagnostic.status = "repair-cache";
        diagnostic.acceptedCount = repairedRows.length;
        diagnostic.lastSuccessAt = Math.max(...repairedRows.map((item) => Number(item.sourceFetchedAt || 0)));
        diagnostic.repairedFromCache = repairedRows.filter((item) => item.titleRepair === "article-refetch").length;
      }
    }
    const rankedLists = NEWS_SOURCES.map((source) => {
      const result = sourceResults.get(source.id);
      if (!result) return [];
      if (source.fallbackFor && (sourceResults.get(source.fallbackFor)?.ranked.length || 0) >= Number(source.fallbackBelow || 1)) return [];
      return result.ranked;
    });
    const queue = B30NewsRanking.buildNewsQueue(rankedLists, {
      targetCount: B30_WEATHER_CONFIG.newsTargetCount || 12,
      maxCount: B30_WEATHER_CONFIG.newsMaxCount || 12,
      hardLimit: 16,
      dimensionTargets: B30_WEATHER_CONFIG.newsDimensionTargets || { local: 4, china: 4, world: 4 },
      localSourceCap: B30_WEATHER_CONFIG.newsLocalSourceCap || 3,
      sourceCap: B30_WEATHER_CONFIG.newsSourceCap || 2,
      fallbackSourceCap: B30_WEATHER_CONFIG.newsFallbackSourceCap || 3,
      publisherTotalCap: B30_WEATHER_CONFIG.newsPublisherTotalCap || 4,
      now: queueAt,
    });
    if (!queue.items.length) throw new Error("no qualified news");
    const liveKeys = new Set([...queue.items, ...queue.normalItems, ...queue.serviceAlerts].map(newsRepairKey).filter(Boolean));
    const quarantinedItems = (preparedCache?.quarantinedItems || [])
      .filter((entry) => !liveKeys.has(newsRepairKey(entry?.item || entry)));
    const news = {
      schemaVersion: NEWS_CACHE_SCHEMA_VERSION,
      items: queue.items,
      normalItems: queue.normalItems,
      serviceAlerts: queue.serviceAlerts,
      diagnostics: {
        ...queue.diagnostics,
        ...(preparedCache?.diagnostics?.cacheRepair ? { cacheRepair: preparedCache.diagnostics.cacheRepair } : {}),
        sources: sourceDiagnostics,
      },
      savedAt: Math.max(...queue.items.map((row) => Number(row.sourceFetchedAt || row.fetchedAt || 0))),
      quarantinedItems,
    };
    const live = queue.items.some(item => sourceResults.get(item.sourceId)?.status === "live");
    if (live || preparedCache?.diagnostics?.cacheRepair?.detectedCount) persistPublicSnapshot(NEWS_CACHE_KEY, { [NEWS_CACHE_KEY]:news });
    // An interval cache is not an outage. A failed news feed is not proof
    // that weather or the entire network is unavailable; do not probe NMC.
    return { ok:true, status:live ? "live" : "cached", ...news, ...(networkSeen ? { internetOnline:true } : {}) };
  } catch (error) {
    // Only cachedRowsForSource + the normal ranking pipeline may restore
    // stored headlines. Never return an unvalidated, expired raw mixed queue.
    return { ok:false, status:"hidden", items:[], normalItems:[], serviceAlerts:[],
      diagnostics:{ reason:error?.message === "clock" ? "clock" : "no-qualified-news", sources:sourceDiagnostics },
      ...(sourceDiagnostics.some(row => row.status === "live") ? { internetOnline:true } : {}) };
  }
}

let weatherRequest = null;
let newsRequest = null;
const fullscreenRequests = new Map();
let fullscreenMonitorQueue = Promise.resolve();
let fullscreenStateQueue = Promise.resolve();

function saveFullscreenWindowState(windowId, value) {
  const operation = fullscreenStateQueue.catch(() => undefined).then(async () => {
    const stored = await chrome.storage.local.get(FULLSCREEN_STATE_KEY);
    await chrome.storage.local.set({ [FULLSCREEN_STATE_KEY]: { ...(stored[FULLSCREEN_STATE_KEY] || {}), [String(windowId)]: value } });
  });
  fullscreenStateQueue = operation.catch(() => undefined);
  return operation;
}

function defaultFullscreenMonitorState() {
  return {
    version: 1,
    totalExits: 0,
    autoRecoverySuccess: 0,
    autoRecoveryFailed: 0,
    reasonCounts: {},
    windows: {},
    interactions: {},
    recentEvents: [],
    updatedAt: 0,
  };
}

function normalizeFullscreenMonitorState(value) {
  const defaults = defaultFullscreenMonitorState();
  if (!value || typeof value !== "object") return defaults;
  return {
    ...defaults,
    ...value,
    reasonCounts: value.reasonCounts && typeof value.reasonCounts === "object" ? value.reasonCounts : {},
    windows: value.windows && typeof value.windows === "object" ? value.windows : {},
    interactions: value.interactions && typeof value.interactions === "object" ? value.interactions : {},
    recentEvents: Array.isArray(value.recentEvents) ? value.recentEvents.slice(0, FULLSCREEN_EVENT_LIMIT) : [],
  };
}

function mutateFullscreenMonitorState(mutator) {
  const operation = fullscreenMonitorQueue
    .catch(() => undefined)
    .then(async () => {
      const stored = await chrome.storage.local.get(FULLSCREEN_MONITOR_KEY);
      const state = normalizeFullscreenMonitorState(stored[FULLSCREEN_MONITOR_KEY]);
      const result = await mutator(state);
      state.updatedAt = Date.now();
      await chrome.storage.local.set({ [FULLSCREEN_MONITOR_KEY]: state });
      return result;
    });
  fullscreenMonitorQueue = operation.catch(() => undefined);
  return operation;
}

async function readFullscreenMonitorState() {
  await fullscreenMonitorQueue.catch(() => undefined);
  const stored = await chrome.storage.local.get(FULLSCREEN_MONITOR_KEY);
  return normalizeFullscreenMonitorState(stored[FULLSCREEN_MONITOR_KEY]);
}

function fullscreenStateLabel(state) {
  return {
    fullscreen: "全屏",
    normal: "普通窗口",
    maximized: "最大化窗口",
    minimized: "窗口最小化",
  }[state] || "未知状态";
}

function inferFullscreenExit(browserWindow, interaction) {
  const interactionAge = Date.now() - Number(interaction?.at || 0);
  const recentInteraction = interactionAge >= 0 && interactionAge <= FULLSCREEN_INTERACTION_WINDOW_MS;
  if (browserWindow.state === "minimized") {
    return { key: "minimized", label: "窗口被最小化", confidence: "高" };
  }
  if (recentInteraction && interaction?.kind === "f11") {
    return { key: "recent-f11", label: "疑似按下F11退出全屏", confidence: "较高" };
  }
  if (recentInteraction && interaction?.kind === "double-click") {
    return { key: "recent-double-click", label: "疑似双击页面退出全屏", confidence: "较高" };
  }
  if (browserWindow.focused === false) {
    return { key: "focus-change", label: "疑似切换窗口或远程维护导致失焦", confidence: "中" };
  }
  if (browserWindow.state === "maximized") {
    return { key: "maximized", label: "退出全屏后变为最大化，原因未明确", confidence: "低" };
  }
  return { key: "unknown-active", label: "疑似快捷键、双击或远程操作退出", confidence: "低" };
}

function addFullscreenEvent(state, event) {
  state.recentEvents.unshift({
    id: `${event.at}-${Math.random().toString(36).slice(2, 8)}`,
    ...event,
  });
  state.recentEvents = state.recentEvents.slice(0, FULLSCREEN_EVENT_LIMIT);
}

function observeFullscreenState(windowId, browserWindow, source) {
  return mutateFullscreenMonitorState((state) => {
    const key = String(windowId);
    const previous = state.windows[key];
    const now = Date.now();
    let detected = false;

    const recordExit = (initialDetection = false) => {
      const reason = initialDetection
        ? { key: "initial-non-fullscreen", label: "首次检查时已经不是全屏", confidence: "低" }
        : inferFullscreenExit(browserWindow, state.interactions[key]);
      state.totalExits += 1;
      state.reasonCounts[reason.key] = Number(state.reasonCounts[reason.key] || 0) + 1;
      addFullscreenEvent(state, {
        at: now,
        type: "fullscreen-exit",
        windowId,
        fromState: previous?.lastState || "unknown",
        toState: browserWindow.state || "unknown",
        focused: browserWindow.focused !== false,
        source,
        reasonKey: reason.key,
        reasonLabel: reason.label,
        confidence: reason.confidence,
        recoveryStatus: browserWindow.state === "minimized"
          ? "skipped-minimized"
          : browserWindow.focused === false
            ? "skipped-unfocused"
            : "pending",
      });
      detected = true;
    };

    if (!previous && browserWindow.state !== "fullscreen") {
      recordExit(true);
    } else if (previous?.lastState === "fullscreen" && browserWindow.state !== "fullscreen") {
      recordExit(false);
    }

    state.windows[key] = {
      firstSeenAt: previous?.firstSeenAt || now,
      lastSeenAt: now,
      lastState: browserWindow.state || "unknown",
      focused: browserWindow.focused !== false,
      stateLabel: fullscreenStateLabel(browserWindow.state),
    };
    return { detected };
  });
}

function recordFullscreenInteraction(windowId, kind) {
  if (!Number.isInteger(windowId) || !["f11", "double-click"].includes(kind)) return Promise.resolve();
  return mutateFullscreenMonitorState((state) => {
    state.interactions[String(windowId)] = { kind, at: Date.now() };
  });
}

function markFullscreenRecoveryDeferred(windowId) {
  return mutateFullscreenMonitorState((state) => {
    const event = state.recentEvents.find((item) => item.windowId === windowId && item.type === "fullscreen-exit" && item.recoveryStatus === "pending");
    if (event) event.recoveryStatus = "cooldown";
  });
}

function recordFullscreenRecovery(windowId, success, errorMessage = "") {
  return mutateFullscreenMonitorState((state) => {
    if (success) state.autoRecoverySuccess += 1;
    else state.autoRecoveryFailed += 1;
    const event = state.recentEvents.find((item) => item.windowId === windowId && item.type === "fullscreen-exit" && ["pending", "cooldown", "failed"].includes(item.recoveryStatus));
    if (event) {
      event.recoveryStatus = success ? "success" : "failed";
      event.recoveredAt = Date.now();
      if (errorMessage) event.errorMessage = errorMessage.slice(0, 160);
    }
  });
}

function clearFullscreenReport() {
  return mutateFullscreenMonitorState((state) => {
    const windows = state.windows;
    const interactions = state.interactions;
    Object.assign(state, defaultFullscreenMonitorState(), { windows, interactions });
  });
}

function getWeatherAndWarnings(onCore) {
  if (!weatherRequest) {
    let coreReady;
    const core = new Promise(resolve => { coreReady = resolve; });
    const complete = fetchWeatherAndWarnings(coreReady).finally(() => { coreReady(null); weatherRequest = null; });
    weatherRequest = { core, complete };
  }
  if (onCore) void weatherRequest.core.then(result => { if (result) onCore(result); }).catch(() => {});
  return weatherRequest.complete;
}

function getNews() {
  if (!newsRequest) {
    newsRequest = fetchNews().finally(() => { newsRequest = null; });
  }
  return newsRequest;
}

async function ensureWindowFullscreen(windowId) {
  if (!Number.isInteger(windowId) || !chrome.windows?.get || !chrome.windows?.update) {
    return { ok: false, status: "unsupported", changed: false };
  }

  const browserWindow = await chrome.windows.get(windowId);
  await observeFullscreenState(windowId, browserWindow, "periodic-check");
  if (browserWindow.state === "fullscreen") {
    return { ok: true, status: "already-fullscreen", changed: false };
  }
  if (browserWindow.state === "minimized") {
    return { ok: true, status: "minimized", changed: false };
  }
  if (browserWindow.focused === false) {
    return { ok: true, status: "unfocused", changed: false };
  }

  const stored = await chrome.storage.local.get(FULLSCREEN_STATE_KEY);
  const state = stored[FULLSCREEN_STATE_KEY] || {};
  const previous = state[String(windowId)];
  // Legacy numeric entries represented attempts; retain their existing cooldown
  // once, while new entries distinguish successful recovery from failed calls.
  const lastSuccessAt = Number(typeof previous === "number" ? previous : previous?.lastSuccessAt || 0);
  const retryAt = Number(previous?.retryAt || 0);
  const failureCount = Math.max(0, Math.min(3, Number(previous?.failureCount || 0)));
  const now = Date.now();
  if (lastSuccessAt > 0 && now - lastSuccessAt < FULLSCREEN_COOLDOWN_MS) {
    await markFullscreenRecoveryDeferred(windowId);
    return { ok: true, status: "cooldown", changed: false, retryAfterMs: FULLSCREEN_COOLDOWN_MS - (now - lastSuccessAt) };
  }
  if (retryAt > now) return { ok: false, status: "retry-backoff", changed: false, retryAfterMs: Math.min(FULLSCREEN_RETRY_MAX_MS, retryAt - now) };
  // A short persisted lease also limits retries if the worker stops mid-call.
  await saveFullscreenWindowState(windowId, { lastSuccessAt, failureCount, retryAt: now + FULLSCREEN_RETRY_MIN_MS });

  let updatedWindow;
  try {
    updatedWindow = await chrome.windows.update(windowId, { state: "fullscreen" });
  } catch (error) {
    const nextFailureCount = Math.min(3, failureCount + 1);
    const retryAfterMs = Math.min(FULLSCREEN_RETRY_MAX_MS, FULLSCREEN_RETRY_MIN_MS * 2 ** (nextFailureCount - 1));
    await saveFullscreenWindowState(windowId, { lastSuccessAt, failureCount: nextFailureCount, retryAt: Date.now() + retryAfterMs });
    await recordFullscreenRecovery(windowId, false, String(error?.message || error || "unknown error")).catch(() => undefined);
    return { ok: false, status: "retry-backoff", changed: false, retryAfterMs };
  }
  await saveFullscreenWindowState(windowId, { lastSuccessAt: Date.now(), failureCount: 0, retryAt: 0 });
  await recordFullscreenRecovery(windowId, true).catch(() => undefined);
  await observeFullscreenState(windowId, updatedWindow || { state: "fullscreen", focused: true }, "automatic-recovery").catch(() => undefined);
  return { ok: true, status: "entered-fullscreen", changed: true };
}

function getFullscreenRequest(windowId) {
  if (!fullscreenRequests.has(windowId)) {
    const request = ensureWindowFullscreen(windowId)
      .finally(() => fullscreenRequests.delete(windowId));
    fullscreenRequests.set(windowId, request);
  }
  return fullscreenRequests.get(windowId);
}

// Read only. Never open a player, probe with test speech or release a permit.
// No visit data is sent to the board; any uncertainty leaves the banner alone.
async function confirmScreenIdle() {
  const noCurrent = () => globalThis.B30VoiceManager?.diagnosticState?.()?.current === null;
  if (!noCurrent() || !chrome.tts?.isSpeaking || !globalThis.B30VoiceManager?.canObservePlayer?.()) return false;
  const idle = async () => {
    if (await B30VoiceManager.hasOffscreenDocument()) {
      const status = await chrome.runtime.sendMessage({type:"B30_OFFSCREEN_STATUS"});
      if (!status?.ok || status.activeCount !== 0 || status.pendingCount !== 0) return false;
    }
    const quiet = await new Promise(resolve => chrome.tts.isSpeaking(
      speaking => resolve(!chrome.runtime.lastError && speaking === false)));
    return quiet && noCurrent();
  };
  let timer;
  try {
    return await Promise.race([idle(), new Promise(resolve => { timer = setTimeout(() => resolve(false), 2500); })]);
  } finally { clearTimeout(timer); }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "B30_SCREEN_FOCUS_CHECK") {
    if (sender?.id !== chrome.runtime.id || !Number.isInteger(sender?.tab?.id) || sender?.frameId !== 0) return false;
    confirmScreenIdle().then(idle => sendResponse({ok:true, idle}), () => sendResponse({ok:false, idle:false}));
    return true;
  }
  // 1.8.6: vehicle acquisition is SSE-only, even if an older page sends
  // a delayed DOM candidate during an extension upgrade. This is source
  // routing, not an authentication boundary. Playback/test controls stay live.
  const legacyDomMessage = ["B30_VOICE_BASELINE", "B30_VOICE_SCAN_STATUS"].includes(message?.type);
  const vehicleMessage = ["B30_VOICE_ARRIVAL_CANDIDATE", "B30_VOICE_DEPARTURE_CANDIDATE", "B30_VOICE_CLOSURE_CORRECTION"].includes(message?.type);
  const allowedSource = message?.candidate?.source === "sse"
    || (["B30_VOICE_DEPARTURE_CANDIDATE", "B30_VOICE_CLOSURE_CORRECTION"].includes(message?.type) && message?.candidate?.source === "sse-snapshot");
  if (legacyDomMessage || (vehicleMessage && !allowedSource)) {
    sendResponse({ ok: false, status: "ignored-non-sse-source", retryable: false });
    return false;
  }
  if (message?.type === "B30_GET_BEIJING_TIME") {
    if (sender?.id && sender.id !== chrome.runtime.id) return false;
    const service = globalThis.B30BeijingTimeService;
    if (!service) { sendResponse({ ok: false, status: "unavailable", error: "time-service-unavailable" }); return false; }
    // A valid anchor in this worker is safe immediately even while renewing.
    // Never restore a device-wall-clock offset from a previous worker or page.
    const warm = message.force !== true && service.status?.();
    if (warm?.ok) { sendResponse(warm); void service.getTime().catch(() => {}); return false; }
    service.getTime({ force: message.force === true }).then(sendResponse)
      .catch(() => sendResponse({ ok: false, status: "unavailable", error: "time-service-failed" }));
    return true;
  }
  if (message?.type === "B30_WEATHER_SYNC") {
    if (sender?.id && sender.id !== chrome.runtime.id) return false;
    const tab = sender?.tab?.id;
    const target = sender?.documentId ? {documentId:sender.documentId} : {frameId:sender?.frameId || 0};
    const publish = Number.isInteger(tab) ? (lane, result) => {
      void chrome.tabs.sendMessage(tab, {type:"B30_WEATHER_PARTIAL",lane,result},target).catch(()=>{});
    } : null;
    B30WeatherRefresh.sync(["core","air","aqi"], publish, `tab:${tab}:${sender?.documentId || sender?.frameId || 0}`, message.networkRestored === true)
      .then(run=>sendResponse(run.initial)).catch(()=>sendResponse(null));
    return true;
  }
  if (message?.type === "B30_GET_WUHU_AQI") {
    if (sender?.id && sender.id !== chrome.runtime.id) return false;
    getWuhuAqi().then(sendResponse).catch(()=>sendResponse(null));
    return true;
  }
  if (message?.type === "B30_GET_WEATHER") {
    const preview = Number.isInteger(sender?.tab?.id) && typeof message.startupId === "string" && message.startupId.length <= 80
      ? result => {
        const target = sender.documentId ? { documentId: sender.documentId } : { frameId: sender.frameId || 0 };
        void chrome.tabs.sendMessage(sender.tab.id, { type: "B30_WEATHER_STARTUP_CORE", startupId: message.startupId, result }, target).catch(() => {});
      } : null;
    getWeatherAndWarnings(preview).then(sendResponse).catch(() => sendResponse({ ok: false, status: "hidden", officialWarnings: [] }));
    return true;
  }
  if (message?.type === "B30_VOICE_BRIDGE_HEALTH") {
    B30NativeVoiceTransport.health()
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "B30_VOICE_REMOTE_CONFIG_GET") {
    readRemoteTtsConfig()
      .then((config) => sendResponse({ ok: true, config }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "B30_VOICE_USAGE_EVENT") {
    Promise.resolve()
      .then(() => B30RecordsService.recordVoiceUsage(message.event))
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "B30_VOICE_DYNAMIC_STATS_GET") {
    readDynamicVoiceStats()
      .then((stats) => sendResponse({ ok: true, stats }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "B30_VOICE_DYNAMIC_STATS_UPDATE") {
    updateDynamicVoiceStats(message.patch)
      .then((stats) => sendResponse({ ok: true, stats }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "B30_OFFSCREEN_PLAYBACK_EVENT") {
    B30VoiceManager.handlePlaybackEvent(message.event)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, status: "error", error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "B30_VOICE_PLAYBACK_AUTHORIZE") {
    Promise.resolve().then(() => B30VoiceManager.authorizePlayback(message.playbackId, message.attemptId))
      .then(sendResponse).catch(() => sendResponse({ allowed: false, status: "authorization-error" }));
    return true;
  }
  if (message?.type === "B30_VOICE_TRACE") {
    try { B30NativeVoiceTransport.recordTrace(message.event); } catch { /* optional diagnostic */ }
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type === "B30_VOICE_NATIVE_TTS") {
    const startedAt = Date.now();
    Promise.resolve()
      .then(() => B30NativeVoiceTransport.synthesize(message.payload))
      .then((response) => sendResponse({
        ...response,
        route: "offscreen-service-worker-native-host",
        routeElapsedMs: Date.now() - startedAt,
      }))
      .catch((error) => sendResponse({
        ok: false,
        route: "offscreen-service-worker-native-host",
        routeElapsedMs: Date.now() - startedAt,
        error: `后台→Native Host失败（${Date.now() - startedAt}ms）：${String(error?.message || error)}`,
        stage: error?.stage || "native-response", requestId: error?.requestId || "",
        zone: error?.zone || message.payload?.zone || "", deadlineAt: error?.deadlineAt,
        elapsedMs: error?.elapsedMs,
      }));
    return true;
  }
  if (message?.type === "B30_GET_NEWS") {
    getNews().then(sendResponse).catch(() => sendResponse({ ok: false, status: "hidden", items: [] }));
    return true;
  }
  if (message?.type === "B30_ENSURE_FULLSCREEN") {
    getFullscreenRequest(sender.tab?.windowId)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, status: "error", changed: false }));
    return true;
  }
  if (message?.type === "B30_FULLSCREEN_INTERACTION") {
    recordFullscreenInteraction(sender.tab?.windowId, message.kind)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "B30_GET_FULLSCREEN_REPORT") {
    readFullscreenMonitorState()
      .then((state) => sendResponse({ ok: true, state }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "B30_CLEAR_FULLSCREEN_REPORT") {
    clearFullscreenReport()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  // Attribute snapshots to the actual sending document, never to a field in
  // the payload. A refreshing or restored tab is not an empty parking area.
  if (message?.type === "B30_VOICE_POPULATION" || message?.type === "B30_VOICE_ARRIVAL_CANDIDATE") {
    if (["cached", "prerender", "pending_deletion"].includes(sender?.documentLifecycle)) {
      sendResponse({ok:false, status:"inactive-document", retryable:true});
      return false;
    }
    const source = {tabId: sender?.tab?.id, documentId: sender?.documentId || ""};
    if (message.type === "B30_VOICE_POPULATION") {
      Promise.resolve().then(() => B30VoiceManager.updatePopulation(message.population, source))
      .then((result) => sendResponse(result || { ok: true }))
      .catch(() => sendResponse({ ok: false, status: "error", retryable: true }));
      return true;
    }
    Promise.resolve().then(() => (B30VoiceManager.acceptCandidate || B30VoiceManager.handleCandidate).call(B30VoiceManager, message.candidate, message.population, source))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, status: "error", retryable: true }));
    return true;
  }
  if (message?.type === "B30_VOICE_DEPARTURE_CANDIDATE") {
    Promise.resolve().then(() => B30VoiceManager.handleDeparture(message.candidate))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, status: "error", retryable: true }));
    return true;
  }
  if (message?.type === "B30_VOICE_CLOSURE_CORRECTION") {
    Promise.resolve().then(() => B30VoiceManager.clearInferredDeparture(message.candidate))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, status: "error", retryable: true }));
    return true;
  }
  if (message?.type === "B30_VOICE_CANCEL_VISIT") {
    B30VoiceManager.cancelVisit(message.candidate)
      .then(sendResponse).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "B30_VOICE_STOP_ALL") {
    B30VoiceManager.stopAll(message.reason)
      .then(sendResponse).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (["B30_CANCEL_VOICE_TEST", "B30_VOICE_TEST_CANCEL"].includes(message?.type)) {
    B30VoiceManager.cancelVoiceTest(String(message.testId || ""))
      .then(sendResponse).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "B30_VOICE_SSE_STATUS") {
    B30VoiceManager.saveSseDiagnostic(message.diagnostic)
      .then((diagnostic) => sendResponse({ ok: true, diagnostic }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "B30_GET_VOICE_REPORT") {
    B30VoiceManager.getReport()
      .then((report) => sendResponse({ ok: true, report }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "B30_SAVE_VOICE_SETTINGS") {
    B30VoiceManager.saveSettings(message.settings)
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "B30_TEST_VOICE") {
    B30VoiceManager.testVoice(message.settings, {
      plate: message.plate, zone: message.zone, testId: message.testId,
      diagnosticMode: message.diagnosticMode, forceOnline: message.forceOnline === true,
    })
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, status: "test-failed", error: String(error?.message || error).slice(0, 220) }));
    return true;
  }
  if (message?.type === "B30_CLEAR_VOICE_LOGS") {
    B30VoiceManager.clearLogs()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

if (chrome.windows?.onBoundsChanged) {
  chrome.windows.onBoundsChanged.addListener((browserWindow) => {
    const windowId = browserWindow?.id;
    if (!Number.isInteger(windowId)) return;
    readFullscreenMonitorState()
      .then((state) => {
        if (!state.windows[String(windowId)]) return;
        return observeFullscreenState(windowId, browserWindow, "window-state-change");
      })
      .catch(() => undefined);
  });
}

function retireBoardSource(tabId) {
  // Session-local only: do not read tab titles, URLs or persist browsing data.
  try { globalThis.B30VoiceManager?.removePopulationSource?.(tabId)?.catch?.(()=>{}); }
  catch { /* Expiry is a second guard for a tab discarded during shutdown. */ }
}
chrome.tabs?.onRemoved?.addListener(retireBoardSource);
chrome.tabs?.onUpdated?.addListener((tabId, change) => {
  if (change?.status === "loading" || change?.discarded === true) retireBoardSource(tabId);
});
if (chrome.windows?.onRemoved) {
  chrome.windows.onRemoved.addListener((windowId) => {
    mutateFullscreenMonitorState((state) => {
      delete state.windows[String(windowId)];
      delete state.interactions[String(windowId)];
    }).catch(() => undefined);
  });
}
