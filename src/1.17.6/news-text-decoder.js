(() => {
  "use strict";

  const UTF8 = "utf-8";
  const GB18030 = "gb18030";
  const MAX_SNIFF_BYTES = 16 * 1024;
  const HARD_CORRUPTION = /\uFFFD|锟斤拷|(?:Ã[\u0080-\u00BF])|(?:Â[\u0080-\u00BF])|(?:â(?:€|€™|€œ|€˜|€¦))/;
  const CONTROL_CORRUPTION = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
  const CP1252_BYTES = new Map([
    [0x20AC, 0x80], [0x201A, 0x82], [0x0192, 0x83], [0x201E, 0x84],
    [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02C6, 0x88],
    [0x2030, 0x89], [0x0160, 0x8A], [0x2039, 0x8B], [0x0152, 0x8C],
    [0x017D, 0x8E], [0x2018, 0x91], [0x2019, 0x92], [0x201C, 0x93],
    [0x201D, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
    [0x02DC, 0x98], [0x2122, 0x99], [0x0161, 0x9A], [0x203A, 0x9B],
    [0x0153, 0x9C], [0x017E, 0x9E], [0x0178, 0x9F],
  ]);

  function bytesOf(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    throw new TypeError("news body must be an ArrayBuffer or Uint8Array");
  }

  function normalizeEncoding(value) {
    const label = String(value || "").trim().replace(/["']/g, "").toLowerCase();
    if (!label) return "";
    if (["utf8", "utf-8", "unicode-1-1-utf-8"].includes(label)) return UTF8;
    if (["gb2312", "gb_2312", "gbk", "cp936", "ms936", "x-gbk", "gb18030"].includes(label)) return GB18030;
    if (["big5", "big5-hkscs", "cn-big5", "x-x-big5"].includes(label)) return "big5";
    if (["utf-16", "utf-16le", "unicode", "ucs-2"].includes(label)) return "utf-16le";
    if (["utf-16be", "unicodefffe"].includes(label)) return "utf-16be";
    return "";
  }

  function charsetFromContentType(value) {
    const match = String(value || "").match(/(?:^|;)\s*charset\s*=\s*["']?([^;\s"']+)/i);
    return normalizeEncoding(match?.[1]);
  }

  function bomEncoding(bytes) {
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return UTF8;
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) return "utf-16le";
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return "utf-16be";
    return "";
  }

  function asciiSniff(bytes) {
    let result = "";
    const limit = Math.min(bytes.length, MAX_SNIFF_BYTES);
    for (let index = 0; index < limit; index += 1) {
      const value = bytes[index];
      result += value < 0x80 ? String.fromCharCode(value) : " ";
    }
    return result;
  }

  function charsetFromMeta(bytes) {
    const head = asciiSniff(bytes);
    for (const meta of head.match(/<meta\b[^>]*>/gi) || []) {
      const direct = meta.match(/\bcharset\s*=\s*["']?([^\s"'/>;]+)/i)?.[1];
      const httpEquiv = /\bhttp-equiv\s*=\s*["']?content-type/i.test(meta)
        ? meta.match(/\bcontent\s*=\s*["'][^"']*?charset\s*=\s*([^\s;"']+)/i)?.[1]
        : "";
      const encoding = normalizeEncoding(direct || httpEquiv);
      if (encoding) return encoding;
    }
    return "";
  }

  function repairReversibleMojibake(value) {
    const text = String(value || "");
    if (!text || /[\u3400-\u9FFF]/.test(text)) return "";
    const suspicious = (text.match(/[\u00C0-\u00FF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u2013-\u2026]/g) || []).length;
    if (suspicious < 3) return "";
    const bytes = [];
    for (const character of text) {
      const codePoint = character.codePointAt(0);
      if (codePoint <= 0xFF) bytes.push(codePoint);
      else if (CP1252_BYTES.has(codePoint)) bytes.push(CP1252_BYTES.get(codePoint));
      else return "";
    }
    try {
      const repaired = new TextDecoder(UTF8, { fatal: true }).decode(Uint8Array.from(bytes));
      const chineseCount = (repaired.match(/[\u3400-\u9FFF]/g) || []).length;
      return chineseCount >= 4 && !HARD_CORRUPTION.test(repaired) && !CONTROL_CORRUPTION.test(repaired)
        ? repaired
        : "";
    } catch {
      return "";
    }
  }

  function isCorruptText(value, headline = true) {
    const text = String(value || "");
    if (!text) return false;
    if (headline && /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text)) return true;
    if (HARD_CORRUPTION.test(text) || CONTROL_CORRUPTION.test(text)) return true;
    if (repairReversibleMojibake(text)) return true;
    const replacementLike = (text.match(/[�□]/g) || []).length;
    return replacementLike > 0;
  }

  function hasUsefulChineseText(value) {
    const text = String(value || "");
    return text.length >= 8 && /[\u3400-\u9FFF]/.test(text) && !isCorruptText(text, false);
  }

  function tryDecode(bytes, encoding) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      return hasUsefulChineseText(text) ? text : "";
    } catch {
      return "";
    }
  }

  function decodeHtml(value, options = {}) {
    const bytes = bytesOf(value);
    const bom = bomEncoding(bytes);
    const header = charsetFromContentType(options.contentType);
    const meta = charsetFromMeta(bytes);
    const hint = normalizeEncoding(options.encodingHint);
    const attempts = [];
    const add = (encoding, evidence) => {
      if (!encoding || attempts.some((item) => item.encoding === encoding)) return;
      attempts.push({ encoding, evidence });
    };

    // A valid UTF-8 stream is unambiguous and must win over stale or generic
    // server headers. BOM remains authoritative for UTF-16 pages.
    if (bom) add(bom, "bom");
    if (!bom || bom === UTF8) add(UTF8, bom === UTF8 ? "bom" : "strict-utf8");
    add(header, "content-type");
    add(meta, "html-meta");
    add(hint, "source-hint");
    add(GB18030, "gb18030-fallback");
    add("big5", "big5-fallback");

    for (const attempt of attempts) {
      const text = tryDecode(bytes, attempt.encoding);
      if (text) return { text, encoding: attempt.encoding, evidence: attempt.evidence };
    }
    throw new Error("NEWS_DECODE_FAILED: no supported lossless Chinese decoding");
  }

  function decodeEntities(value) {
    const named = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", middot: "·" };
    const numericEntity = (digits, radix) => {
      const codePoint = Number.parseInt(digits, radix);
      // A malformed upstream entity must invalidate just this title candidate,
      // not throw and prevent recovery from a valid og:title/h1 on the page.
      return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10FFFF
        && !(codePoint >= 0xD800 && codePoint <= 0xDFFF) ? String.fromCodePoint(codePoint) : "\uFFFD";
    };
    return String(value || "")
      .replace(/&#(\d+);/g, (_match, code) => numericEntity(code, 10))
      .replace(/&#x([0-9a-f]+);/gi, (_match, code) => numericEntity(code, 16))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match);
  }

  function cleanCandidate(value) {
    return decodeEntities(value)
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/[\s　]+/g, " ")
      .trim();
  }

  function extractArticleTitle(html) {
    const source = String(html || "");
    const candidates = [];
    for (const tag of source.match(/<meta\b[^>]*>/gi) || []) {
      const attributes = {};
      for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g)) attributes[match[1].toLowerCase()] = match[3];
      const key = String(attributes.property || attributes.name || "").toLowerCase();
      if (["og:title", "twitter:title", "title"].includes(key) && attributes.content) candidates.push(attributes.content);
    }
    const heading = source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    const documentTitle = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    if (heading) candidates.push(heading);
    if (documentTitle) candidates.push(documentTitle);
    for (const candidate of candidates) {
      const title = cleanCandidate(candidate).replace(/\s*[-_—|｜]\s*(?:央广网|央视网|新华网|中国新闻网)\s*$/i, "").trim();
      const length = Array.from(title).length;
      if (length >= 8 && length <= 160 && /[\u3400-\u9FFF]/.test(title) && !isCorruptText(title)) return title;
    }
    return "";
  }

  globalThis.B30NewsTextDecoder = Object.freeze({
    normalizeEncoding,
    charsetFromContentType,
    charsetFromMeta,
    isCorruptText,
    repairReversibleMojibake,
    decodeHtml,
    extractArticleTitle,
  });
})();
