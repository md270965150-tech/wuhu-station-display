(() => {
  "use strict";
  // News is one complete, stationary headline. The renderer fits longer titles
  // into two lines; publisher and display share one whole-item deadline.
  // Dwell time uses stable 12/16/20-second headline-length bands.
  // Notices and urgent alerts retain their existing semantic pagination.
  const normalize = value => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  function split(text, capacity, weight = () => 1) {
    const chars = Array.from(normalize(text)), pages = [];
    while (chars.length) {
      let end = 0, used = 0;
      while (end < chars.length && used + weight(chars[end]) <= capacity) used += weight(chars[end++]);
      if (end === chars.length) break;
      const limit = Math.max(1, end);
      for (let i = limit - 1; i >= Math.floor(limit * .6); i--) {
        if (/[，。；！？、：,.!?;:\s]/.test(chars[i])) { end = i + 1; break; }
      }
      pages.push(chars.splice(0, Math.max(1, end)).join(""));
    }
    if (chars.length || !pages.length) pages.push(chars.join(""));
    return pages;
  }
  function pageIndexAt(plan, elapsedMs) {
    const elapsed = Math.max(0, Number(elapsedMs) || 0);
    const index = plan.pages.findIndex(page => elapsed < page.endMs);
    return index < 0 ? plan.pages.length - 1 : index;
  }
  function plan(payload = {}) {
    const news = payload.kind === "news", title = normalize(payload.title);
    let meta = normalize(payload.meta || payload.subtitle);
    let publisher = normalize(payload.publisher), publishedText = normalize(payload.publishedText);
    if (news && !publisher && !publishedText) {
      const separator = meta.lastIndexOf(" · ");
      publisher = separator < 0 ? meta : meta.slice(0, separator);
      publishedText = separator < 0 ? "" : meta.slice(separator + 3);
    }
    if (news) meta = [publisher, publishedText].filter(Boolean).join(" · ");
    const readingTitleSegments = split(title, news ? 32 : 40), readingMetaSegments = split(meta, 66);
    const readingPublisherSegments = split(publisher, 11);
    // Publication dates contain narrow digits and punctuation. These generous
    // upper bounds keep a full date together without discounting wide letters.
    const readingPublishedSegments = split(publishedText, 12, char => /[0-9]/.test(char) ? .65 : /[\s:/.-]/.test(char) ? .55 : 1);
    const count = news ? Math.max(readingTitleSegments.length, readingPublisherSegments.length, readingPublishedSegments.length)
      : Math.max(readingTitleSegments.length, readingMetaSegments.length);
    const config = globalThis.B30_WEATHER_CONFIG || {};
    const defaultSeconds = payload.kind === "reminder" ? Number(config.noticeItemSeconds) || 8 : Number(config.newsItemSeconds) || 12;
    const headlineLength = Array.from(title).length;
    const perPageMs = news ? (headlineLength <= 32 ? 12000 : headlineLength <= 56 ? 16000 : 20000)
      : Math.max(8000, Math.min(60000, Number(payload.perPageMs || payload.durationMs) || defaultSeconds * 1000));
    const readingSegments = Array.from({ length: count }, (_, i) => ({
      title: readingTitleSegments[Math.min(i, readingTitleSegments.length - 1)],
      meta: readingMetaSegments[Math.min(i, readingMetaSegments.length - 1)],
      publisher: readingPublisherSegments[Math.min(i, readingPublisherSegments.length - 1)],
      publishedText: readingPublishedSegments[Math.min(i, readingPublishedSegments.length - 1)],
    }));
    let durationMs = 0;
    readingSegments.forEach(page => {
      page.durationMs = perPageMs;
      page.startMs = durationMs;
      durationMs += page.durationMs;
      page.endMs = durationMs;
    });
    if (news) durationMs = perPageMs;
    const pages = news ? [{ title, meta, publisher, publishedText, startMs: 0, endMs: durationMs, durationMs }] : readingSegments;
    const titlePages = news ? [title] : readingTitleSegments, metaPages = news ? [meta] : readingMetaSegments;
    const publisherPages = news ? [publisher] : readingPublisherSegments, publishedPages = news ? [publishedText] : readingPublishedSegments;
    const labelMeta = normalize(payload.labelMeta);
    return { title, meta, publisher, publishedText, labelMeta, titlePages, metaPages, publisherPages, publishedPages, pages, perPageMs, durationMs,
      key: JSON.stringify([payload.kind || "reminder", payload.label || "", labelMeta, title, meta, publisher, publishedText]) };
  }
  function createClock() {
    let current = null;
    return {
      publish(payload, now) {
        const next = plan(payload);
        if (current?.plan.key === next.key && now < current.deadlineAt) return current;
        // A resumed item continues its original semantic page and whole-item
        // progress. Time spent reading an interrupting alert is not consumed.
        const elapsedMs = Math.max(0, Math.min(next.durationMs - 1, Number(payload.resumeElapsedMs) || 0));
        current = { plan: next, startedAt: now - elapsedMs, deadlineAt: now + next.durationMs - elapsedMs };
        return current;
      },
      current: () => current,
      remaining: now => current ? Math.max(0, current.deadlineAt - now) : 0,
    };
  }
  function splitNotice(value) {
    const text = String(value ?? "").trim();
    const separator = text.search(/[｜|]/);
    return separator < 0 ? [text, ""] : [text.slice(0, separator).trim(), text.slice(separator + 1).trim()];
  }
  const OLD_MAIN = ["车辆到达后，请前往对应分区上车", "车辆到达后，请按照车牌对应区尽快上车", "请核对车牌后上车，请勿在车道内候车"];
  const DEFAULT_MAIN = "请核对车牌，前往对应分区上车";
  function migrateMain(value) { return OLD_MAIN.includes(value) ? DEFAULT_MAIN : value; }
  function migrateNotice(value) {
    if (OLD_MAIN.includes(value)) return DEFAULT_MAIN;
    return OLD_MAIN.some(main => value === `${main}｜文明乘车，有序出行`) ? `${DEFAULT_MAIN}｜文明乘车，有序出行` : value;
  }
  // Countdown only. Never use this value as a receipt timestamp, date,
  // weather observation, speech deadline, or clock calibration.
  const perf=globalThis.performance;
  const origin=typeof perf?.now==='function'?Date.now()-perf.now():null;
  const displayNow=()=>origin===null?Date.now():Math.round(origin+perf.now());
  globalThis.B30BulletinLayout = Object.freeze({ plan, pageIndexAt, createClock, displayNow, splitText: split, splitNotice, migrateMain, migrateNotice });
})();
