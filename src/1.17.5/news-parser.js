(() => {
  "use strict";

  const NAMED_ENTITIES = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: " ",
    middot: "·",
  };

  const NAVIGATION_TITLE = /^(首页|更多|更多内容|加载更多|新闻中心|时政|国内|国际|社会|图片|视频|专题|上一页|下一页|返回顶部)$/;

  function entityPoint(code) {
    // A malformed entity taints just its headline, never the remaining feed.
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : "\uFFFD";
  }
  function decodeEntities(value) {
    return String(value || "")
      .replace(/&#(\d+);/g, (_match, code) => entityPoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_match, code) => entityPoint(Number.parseInt(code, 16)))
      .replace(/&([a-z]+);/gi, (match, name) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
  }

  function cleanTitle(html) {
    if (typeof html !== "string" || html.length > 32768) return "";
    return decodeEntities(html)
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<!--([\s\S]*?)-->/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/[\s　]+/g, " ")
      .trim();
  }

  function isAllowedHost(hostname, allowedHosts = []) {
    return allowedHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
  }

  function timestampFromParts(year, month, day, hour = "00", minute = "00", second = "00") {
    const normalized = [year, month, day, hour, minute, second].map(String);
    const [yyyy, mm, dd, hh, min, ss] = [
      normalized[0],
      normalized[1].padStart(2, "0"),
      normalized[2].padStart(2, "0"),
      normalized[3].padStart(2, "0"),
      normalized[4].padStart(2, "0"),
      normalized[5].padStart(2, "0"),
    ];
    if (Number(hh) > 23 || Number(min) > 59 || Number(ss) > 59) return null;
    const validationDate = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd)));
    if (validationDate.getUTCFullYear() !== Number(yyyy)
      || validationDate.getUTCMonth() + 1 !== Number(mm)
      || validationDate.getUTCDate() !== Number(dd)) return null;
    const value = new Date(`${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}+08:00`).getTime();
    if (!Number.isFinite(value)) return null;
    return value;
  }

  const beijingYear = timestamp => new Date(timestamp + 8 * 3600000).getUTCFullYear();

  function inferShortDate(month, day, now = Date.now()) {
    const currentYear = beijingYear(now);
    let candidate = timestampFromParts(currentYear, month, day);
    if (!candidate) return null;
    // A December page opened in early January must not be interpreted as a date
    // eleven months in the future. Prefer the closest non-future occurrence.
    if (candidate - now > 7 * 86_400_000) candidate = timestampFromParts(currentYear - 1, month, day);
    return candidate;
  }

  function extractUrlTimestamp(url) {
    const href = url.href;
    const patterns = [
      /(?:\/|t)(20\d{2})(\d{2})(\d{2})(?:\/|_|\D)/,
      /\/(20\d{2})\/(\d{2})\/(\d{2})(?:\/|\D)/,
      /\/(20\d{2})\/(\d{2})-(\d{2})(?:\/|\D)/,
      /\/(20\d{2})\/(\d{2})(\d{2})(?:\/|\D)/,
    ];
    for (const pattern of patterns) {
      const match = href.match(pattern);
      if (!match) continue;
      const value = timestampFromParts(match[1], match[2], match[3]);
      if (value) return { value, precision: "day", evidence: "url" };
    }
    return null;
  }

  function extractContextTimestamp(contextHtml, now = Date.now()) {
    const plain = cleanTitle(contextHtml).slice(0, 700);
    const publication = plain.match(/(?:发布时间|发布日期|发布于|更新于|更新时间)\s*[:：]?\s*((?:20\d{2})[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:\s*\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)?)/)?.[1];
    // Labeled event dates must never silently become the article's publication date.
    const eventDate = "(?:20\\d{2})[-/.年]\\d{1,2}[-/.月]\\d{1,2}日?(?:[ T]*\\d{1,2}[:：]\\d{2}(?:[:：]\\d{2})?)?";
    const context = publication || plain
      .replace(new RegExp("(?:管制时间|运营调整时间|活动时间|展期|有效期)\\s*[:：]?\\s*" + eventDate + "(?:\\s*(?:至|到|—|~|～)\\s*" + eventDate + ")?", "g"), " ")
      .replace(new RegExp("(?:生效时间|生效日期|开始时间|起始时间|结束时间|截止时间|截止日期|报名截止|有效期至|有效期起|展期起|展期止)\\s*[:：]?\\s*" + eventDate, "g"), " ");
    const fullDateTime = context.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s*(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?/);
    if (fullDateTime) {
      const value = timestampFromParts(fullDateTime[1], fullDateTime[2], fullDateTime[3], fullDateTime[4], fullDateTime[5], fullDateTime[6] || "00");
      return value ? { value, precision: "minute", evidence: "nearby-text" } : null;
    }

    const fullDate = context.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/);
    if (fullDate) {
      const value = timestampFromParts(fullDate[1], fullDate[2], fullDate[3]);
      return value ? { value, precision: "day", evidence: "nearby-text" } : null;
    }

    const shortDate = context.match(/(?:^|[\s（(\[])(\d{1,2})[-/.月](\d{1,2})日?(?:[\s）)\]]|$)/);
    if (shortDate) {
      const value = inferShortDate(shortDate[1], shortDate[2], now);
      return value ? { value, precision: "day", evidence: "nearby-text" } : null;
    }
    return null;
  }

  function extractPublishedAt(url, contextHtml, now = Date.now()) {
    const nearby = extractContextTimestamp(contextHtml, now);
    if (nearby?.precision === "minute") return nearby;
    return extractUrlTimestamp(url) || nearby;
  }

  function extractAnchorPublicationTime(anchorHtml, tag) {
    // Opt in only for a source whose list item has its own semantic time field.
    // Missing or ambiguous fields must not borrow a summary/event/neighbor date.
    if (tag !== "time") return null;
    const html = String(anchorHtml || "")
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ");
    const openings = html.match(/<time\b[^>]*>/gi) || [];
    const closings = html.match(/<\/time\s*>/gi) || [];
    const fields = [...html.matchAll(/<time\b[^>]*>([\s\S]*?)<\/time\s*>/gi)];
    if (openings.length !== 1 || closings.length !== 1 || fields.length !== 1) return null;
    const value = cleanTitle(fields[0][1]);
    // A unique element is not sufficient if its text still contains multiple
    // dates or prose. Require one complete visible publication date/time.
    if (!/^20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:[ T]+\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)?$/.test(value)) return null;
    const timestamp = extractStructuredTimestamp(value);
    return timestamp ? { ...timestamp, evidence: "anchor-time" } : null;
  }

  function extractStructuredTimestamp(value) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      const millis = value < 100_000_000_000 ? value * 1000 : value;
      if (Number.isFinite(new Date(millis).getTime())) return { value: millis, precision: "minute", evidence: "structured-feed" };
    }
    if (typeof value === "string" && /^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) {
      // Date.parse silently rolls some invalid calendar dates into next month.
      if (!timestampFromParts(value.slice(0,4),value.slice(5,7),value.slice(8,10),value.slice(11,13),value.slice(14,16))) return null;
      const millis = Date.parse(value);
      return Number.isFinite(millis) ? { value: millis, precision: "minute", evidence: "structured-feed" } : null;
    }
    const match = String(value || "").match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?[ T]*(?:(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?)?/);
    if (!match) return null;
    const timestamp = timestampFromParts(match[1], match[2], match[3], match[4] || "00", match[5] || "00", match[6] || "00");
    if (!timestamp) return null;
    return {
      value: timestamp,
      precision: match[4] ? "minute" : "day",
      evidence: "structured-feed",
    };
  }

  function extractEventWindow(text, structured = {}) {
    const plain = cleanTitle(text).slice(0, 1000);
    const datePattern = "((?:20\\d{2})[-/.年]\\d{1,2}[-/.月]\\d{1,2}日?(?:[ T]*\\d{1,2}[:：]\\d{2}(?:[:：]\\d{2})?)?)";
    const fromLabel = new RegExp("(?:生效时间|生效日期|开始时间|起始时间|有效期起|展期起)\\s*[:：]?\\s*" + datePattern);
    const untilLabel = new RegExp("(?:结束时间|截止时间|截止日期|报名截止|有效期至|展期止)\\s*[:：]?\\s*" + datePattern);
    const firstDate = (keys) => {
      for (const key of keys) {
        const found = extractStructuredTimestamp(structured?.[key]);
        if (found) return found;
      }
      return null;
    };
    let from = firstDate(["validFrom", "valid_from", "effective_from", "effectiveStart", "start_time"]);
    let until = firstDate(["validUntil", "valid_until", "effective_until", "effectiveEnd", "end_time"]);
    let evidence = from || until ? "structured-event-window" : "";
    if (!from) {
      from = extractStructuredTimestamp(plain.match(fromLabel)?.[1]);
      if (from) evidence = evidence || "labeled-event-window";
    }
    if (!until) {
      until = extractStructuredTimestamp(plain.match(untilLabel)?.[1]);
      if (until) evidence = evidence || "labeled-event-window";
    }
    // Explicit full-date ranges are accepted only after a named event-window label.
    // No month/day year guesses, "today" guesses, or inferred activity end dates.
    const range = plain.match(new RegExp("(?:管制时间|运营调整时间|活动时间|展期|有效期)\\s*[:：]?\\s*" + datePattern + "\\s*(?:至|到|—|~|～)\\s*" + datePattern));
    if (range) {
      from = from || extractStructuredTimestamp(range[1]);
      until = until || extractStructuredTimestamp(range[2]);
      if (from || until) evidence = evidence || "labeled-event-window";
    }
    const result = {};
    if (from) { result.validFrom = from.value; result.validFromPrecision = from.precision; }
    if (until) {
      result.validUntil = until.value + (until.precision === "day" ? 86_400_000 : 0);
      result.validUntilPrecision = until.precision;
    }
    if (evidence) result.validityEvidence = evidence;
    return result;
  }

  function isFreshDatedUrl(url, now = Date.now()) {
    const extracted = extractUrlTimestamp(url);
    if (!extracted) return false;
    const currentYear = beijingYear(now);
    return beijingYear(extracted.value) >= currentYear - 1;
  }

  function matchesPath(url, source) {
    const fragments = source.pathFragments || (source.pathFragment ? [source.pathFragment] : []);
    const prefixes = source.pathPrefixes || [];
    if (!fragments.length && !prefixes.length) return true;
    return fragments.some((fragment) => url.pathname.includes(fragment))
      || prefixes.some((prefix) => url.pathname.startsWith(prefix));
  }

  function canonicalUrl(url) {
    const canonical = new URL(url.href);
    canonical.hash = "";
    for (const key of [...canonical.searchParams.keys()]) {
      if (/^(?:utm_|spm|from|source|share|timestamp|ref)/i.test(key)) canonical.searchParams.delete(key);
    }
    return canonical.href;
  }

  function nearbyHtml(html, start, end) {
    const beforeWindow = html.slice(Math.max(0, start - 260), start);
    const afterWindow = html.slice(end, Math.min(html.length, end + 360));
    // Stop at another item/anchor: its date must not be borrowed by this headline.
    const before = beforeWindow.split(/<\/a>|<\/?(?:li|tr|article)\b[^>]*>/i).pop();
    const after = afterWindow.split(/<a\b|<\/?(?:li|tr|article)\b/i)[0];
    return `${before} ${after}`;
  }

  function extractCctvJsonp(text, source, now = Date.now()) {
    const raw = String(text || "").trim();
    const wrapper = raw.match(/^[^(]*\(([\s\S]*)\)\s*;?\s*$/);
    if (!wrapper) return [];
    let payload;
    try {
      payload = JSON.parse(wrapper[1]);
    } catch {
      return [];
    }
    const rows = Array.isArray(payload?.data?.list) ? payload.data.list : [];
    const results = [];
    const seenTitles = new Set();
    const seenUrls = new Set();
    for (const row of rows) {
      if (results.length >= Number(source.limit || 50)) break;
      if (typeof row?.url !== "string" || !row.url.trim() || row.url.length > 2048) continue;
      const title = cleanTitle(row.title);
      if (title.length < Number(source.minExtractTitleLength || 8) || title.length > Number(source.maxExtractTitleLength || 160)) continue;
      if (globalThis.B30NewsTextDecoder?.isCorruptText(title)) continue;
      if (!/[\u4e00-\u9fff]/.test(title) || NAVIGATION_TITLE.test(title)) continue;
      let url;
      try {
        url = new URL(row.url, source.url);
      } catch {
        continue;
      }
      if (url.protocol !== "https:" || url.username || url.password || url.port || !isAllowedHost(url.hostname, source.allowedHosts)) continue;
      const normalizedUrl = canonicalUrl(url);
      const normalizedTitle = title.replace(/[\s　]+/g, " ");
      if (seenTitles.has(normalizedTitle) || seenUrls.has(normalizedUrl)) continue;
      const timestamp = extractStructuredTimestamp(row?.focus_date) || extractUrlTimestamp(url);
      seenTitles.add(normalizedTitle);
      seenUrls.add(normalizedUrl);
      results.push({
        source: source.publisher || source.label,
        publisher: source.publisher || source.label,
        sourceLabel: source.label || source.publisher,
        sourceId: source.id || source.dimension,
        channel: source.channel || "general",
        dimension: source.dimension,
        category: source.category || "general",
        title: normalizedTitle,
        url: normalizedUrl,
        publishedAt: timestamp?.value ?? null,
        publishedPrecision: timestamp?.precision || "unknown",
        dateEvidence: timestamp?.evidence || "missing",
        ...extractEventWindow(normalizedTitle, row),
        fetchedAt: now,
      });
    }
    return results;
  }

  function extractStructuredSourceJson(text, source, now = Date.now()) {
    let payload;
    try { payload = JSON.parse(String(text || "")); } catch { return []; }
    const publicInfo = source.format === "wuhu-public-json";
    const rows = publicInfo ? payload?.data : payload;
    if (!Array.isArray(rows)) return [];
    const results = [], seenTitles = new Set(), seenUrls = new Set();
    for (const row of rows) {
      if (results.length >= Number(source.limit || 50)) break;
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      if (publicInfo && (row.isPublish !== 1 || row.isInvalid !== 0)) continue;
      const title = cleanTitle(publicInfo ? row.title : row.TITLE);
      if (title.length < Number(source.minExtractTitleLength || 8) || title.length > Number(source.maxExtractTitleLength || 160)) continue;
      if (globalThis.B30NewsTextDecoder?.isCorruptText(title)) continue;
      if (!/[\u4e00-\u9fff]/.test(title) || NAVIGATION_TITLE.test(title)) continue;
      const link = publicInfo ? row.link : row.URL;
      if (typeof link !== "string" || link.length > 2048 || !link.trim()) continue;
      let url;
      try { url = new URL(decodeEntities(link.trim()), source.url); } catch { continue; }
      if (url.protocol !== "https:" || url.username || url.password || url.port || !isAllowedHost(url.hostname, source.allowedHosts) || !matchesPath(url, source)) continue;
      const normalizedUrl = canonicalUrl(url), normalizedTitle = title.replace(/[\s　]+/g, " ");
      if (seenTitles.has(normalizedTitle) || seenUrls.has(normalizedUrl)) continue;
      // These verified feeds have explicit publication fields. Never use fetch
      // time, updateDate, or a headline/URL date to make an old item look new.
      const publication = publicInfo ? row.publishDate : row.DOCRELPUBTIME;
      const publicationText = typeof publication === "string" ? publication.trim() : "";
      const timestamp = /^20\d{2}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(publicationText)
        ? extractStructuredTimestamp(publicationText) : null;
      seenTitles.add(normalizedTitle);
      seenUrls.add(normalizedUrl);
      results.push({
        source: source.publisher || source.label,
        publisher: source.publisher || source.label,
        sourceLabel: source.label || source.publisher,
        sourceId: source.id || source.dimension,
        channel: source.channel || "general",
        dimension: source.dimension,
        category: source.category || "general",
        title: normalizedTitle,
        url: normalizedUrl,
        publishedAt: timestamp?.value ?? null,
        publishedPrecision: timestamp?.precision || "unknown",
        dateEvidence: timestamp?.evidence || "missing",
        ...extractEventWindow(normalizedTitle, row),
        fetchedAt: now,
      });
    }
    return results;
  }

  function extractNews(html, source, now = Date.now()) {
    if (source?.format === "cctv-jsonp") return extractCctvJsonp(html, source, now);
    if (["gov-json", "wuhu-public-json"].includes(source?.format)) return extractStructuredSourceJson(html, source, now);
    const results = [];
    const seenTitles = new Set();
    const seenUrls = new Set();
    // Ignore templates and examples. A dated headline in hidden source text
    // must not win over a visible item in the publication list.
    html = String(html || "").replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
    // Scan start/end tags once. A missing closing tag must not combine
    // one headline with the next article's URL or publication evidence.
    const anchorPattern = /<a(?=[\s>])[^<>]*>|<\/a\s*>/gi;
    let match, open;
    while ((match = anchorPattern.exec(html)) && results.length < Number(source.limit || 50)) {
      if (match[0][1] !== "/") { open = match; continue; }
      const tag = open;
      open = null;
      if (!tag || tag[0].length > 4096 || match.index - tag.index > 32768) continue;
      const openingTag = tag[0], body = html.slice(tag.index + openingTag.length, match.index);
      const attrs = Object.create(null);
      for (const attr of openingTag.matchAll(/\s([:\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
        attrs[attr[1].toLowerCase()] ??= attr[2] ?? attr[3] ?? attr[4] ?? "";
      }
      const link = attrs.href, anchorTitle = attrs.title;
      if (!link || link.length > 2048 || !link.trim() || "hidden" in attrs ||
          /^true$/i.test(attrs["aria-hidden"]) || /(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.style)) continue;
      const taggedHeadline = source.headlineTag
        ? body.match(new RegExp(`<${source.headlineTag}\\b[^>]*>([\\s\\S]*?)<\\/${source.headlineTag}>`, "i"))?.[1]
        : "";
      const title = cleanTitle(taggedHeadline || (source.preferAnchorTitle && anchorTitle ? anchorTitle : body));
      if (title.length < Number(source.minExtractTitleLength || 8) || title.length > Number(source.maxExtractTitleLength || 160)) continue;
      if (globalThis.B30NewsTextDecoder?.isCorruptText(title)) continue;
      if (!/[\u4e00-\u9fff]/.test(title) || NAVIGATION_TITLE.test(title)) continue;

      let url;
      try {
        url = new URL(decodeEntities(link), source.url);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) continue;
      if (!isAllowedHost(url.hostname, source.allowedHosts)) continue;
      if (!matchesPath(url, source)) continue;
      if (source.freshDatedUrl && !isFreshDatedUrl(url, now)) continue;

      const normalized = title.replace(/[\s　]+/g, " ");
      const normalizedUrl = canonicalUrl(url);
      if (seenTitles.has(normalized) || seenUrls.has(normalizedUrl)) continue;

      const context = nearbyHtml(html, tag.index, anchorPattern.lastIndex);
      const timestamp = source.publicationTimeTag
        ? extractAnchorPublicationTime(body, source.publicationTimeTag)
        : extractPublishedAt(url, context, now);
      const attributes = {};
      for (const attr of openingTag.matchAll(/\bdata-(valid-from|valid-until|effective-from|effective-until)\s*=\s*["']([^"']+)["']/gi)) {
        attributes[attr[1].toLowerCase().replace(/-/g, "_")] = decodeEntities(attr[2]);
      }
      seenTitles.add(normalized);
      seenUrls.add(normalizedUrl);
      results.push({
        source: source.publisher || source.label,
        publisher: source.publisher || source.label,
        sourceLabel: source.label || source.publisher,
        sourceId: source.id || source.dimension,
        channel: source.channel || "general",
        dimension: source.dimension,
        category: source.category || "general",
        title: normalized,
        url: normalizedUrl,
        publishedAt: timestamp?.value ?? null,
        publishedPrecision: timestamp?.precision || "unknown",
        dateEvidence: timestamp?.evidence || "missing",
        ...extractEventWindow(`${normalized} ${context}`, attributes),
        fetchedAt: now,
      });
    }
    return results;
  }

  globalThis.B30NewsParser = Object.freeze({
    cleanTitle,
    extractNews,
    extractCctvJsonp,
    extractPublishedAt,
    extractEventWindow,
  });
})();
