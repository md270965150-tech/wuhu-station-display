(function (root) {
  "use strict";

  const HOUR_MS = 60 * 60 * 1000;
  const MAX_AGE_MS = 45 * 60 * 1000;
  const MAX_FUTURE_CLOCK_SKEW_MS = 60 * 1000;
  const SAMPLE_COUNT = 3;
  const HIGH_RAIN_PROBABILITY = 70;
  const PUBLIC_RAIN_REMINDER = "未来时段易有雨，请带伞";
  const localTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  function isTimestamp(value) {
    return typeof value === "number" && Number.isSafeInteger(value) &&
      value >= 0 && value <= 8640000000000000;
  }

  function isProbability(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
  }

  function summarizeUpcomingRain(hourly, nowMs = Date.now()) {
    if (!isTimestamp(nowMs) || !hourly || typeof hourly !== "object") return null;
    const times = hourly.time;
    const probabilities = hourly.precipitation_probability;
    if (!Array.isArray(times) || !Array.isArray(probabilities) ||
      times.length !== probabilities.length || times.length < SAMPLE_COUNT) return null;

    const windowStart = Math.ceil(nowMs / HOUR_MS) * HOUR_MS;
    const windowEnd = windowStart + SAMPLE_COUNT * HOUR_MS;
    if (!isTimestamp(windowEnd)) return null;
    const samples = new Map();

    // Open-Meteo hourly probabilities describe the preceding hour. For a request
    // at 18:12, use 20:00, 21:00 and 22:00 for the full 19:00-22:00 window;
    // the 19:00 sample includes an already elapsed part of the current hour.
    // Unix-second timestamps avoid the host OS timezone and midnight ambiguity.
    for (let index = 0; index < times.length; index += 1) {
      const seconds = times[index];
      if (typeof seconds !== "number" || !Number.isSafeInteger(seconds)) return null;
      const sampleEnd = seconds * 1000;
      if (!isTimestamp(sampleEnd) || sampleEnd % HOUR_MS !== 0) return null;
      if (sampleEnd <= windowStart || sampleEnd > windowEnd) continue;
      if (samples.has(sampleEnd) || !isProbability(probabilities[index])) return null;
      samples.set(sampleEnd, probabilities[index]);
    }

    if (samples.size !== SAMPLE_COUNT) return null;
    for (let offset = 1; offset <= SAMPLE_COUNT; offset += 1) {
      if (!samples.has(windowStart + offset * HOUR_MS)) return null;
    }
    return {
      schemaVersion: 1,
      windowStart,
      windowEnd,
      fetchedAt: nowMs,
      probabilityMax: Math.max(...samples.values()),
      sampleCount: SAMPLE_COUNT,
    };
  }

  function isUsableSummary(summary, nowMs) {
    if (!summary || typeof summary !== "object" || Array.isArray(summary) ||
      !isTimestamp(nowMs) || summary.schemaVersion !== 1 || summary.sampleCount !== SAMPLE_COUNT ||
      !isTimestamp(summary.windowStart) || !isTimestamp(summary.windowEnd) ||
      !isTimestamp(summary.fetchedAt) || !isProbability(summary.probabilityMax)) return false;
    if (summary.windowStart % HOUR_MS !== 0 ||
      summary.windowEnd - summary.windowStart !== SAMPLE_COUNT * HOUR_MS ||
      summary.windowStart !== Math.ceil(summary.fetchedAt / HOUR_MS) * HOUR_MS) return false;

    const age = nowMs - summary.fetchedAt;
    return age >= -MAX_FUTURE_CLOCK_SKEW_MS && age <= MAX_AGE_MS &&
      summary.windowEnd > nowMs && nowMs < summary.windowStart + HOUR_MS;
  }

  function formatShanghaiTime(timestamp, includeSeconds = false) {
    const parts = {};
    for (const part of localTimeFormatter.formatToParts(timestamp)) {
      if (part.type !== "literal") parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}` +
      (includeSeconds ? `:${parts.second}` : "");
  }

  function describeUpcomingRain(summary, nowMs = Date.now()) {
    if (!isUsableSummary(summary, nowMs)) return "";
    return `预报时段（北京时间/Asia/Shanghai）：${formatShanghaiTime(summary.windowStart)}—${formatShanghaiTime(summary.windowEnd)}；` +
      `最高逐小时降水概率：${summary.probabilityMax}%；` +
      `本机更新时间：${formatShanghaiTime(summary.fetchedAt, true)}；` +
      "取三个完整小时段的最高值，不是三小时内至少降一次雨的联合概率。";
  }

  function getRainReminder(summary, nowMs = Date.now()) {
    const detail = describeUpcomingRain(summary, nowMs);
    if (!detail || summary.probabilityMax < HIGH_RAIN_PROBABILITY) return null;
    return { text: PUBLIC_RAIN_REMINDER, detail };
  }

  root.B30WeatherForecast = Object.freeze({
    summarizeUpcomingRain,
    getRainReminder,
    describeUpcomingRain,
  });
})(globalThis);
