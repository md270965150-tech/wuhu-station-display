(() => {
  "use strict";
  // The content script may be reinjected while its isolated world is alive.
  if (globalThis.B30SseReaderTest?.readStream) return;

  const eventClock = globalThis.B30EventClock;
  // Compare the same representation as the screen model. Do not rewrite
  // supplier identifiers, event keys or the durable deduplication namespace.
  const area = globalThis.B30ScreenModel?.normalizeAreaNo
    || (value => String(value || "").normalize("NFKC").toUpperCase().replace(/\s+/g, ""));
  const runtimeEntryAt = candidate => eventClock?.arrivalTime(candidate) ?? Number(candidate?.entryAt);
  const runtimeDepartureAt = candidate => eventClock?.departureTime(candidate) ?? Number(candidate?.departureAt);
  let frameReceiptCapture = null;
  const observeArrival = (candidate, now, baseline = false) => eventClock?.annotateArrival(candidate, now, { baseline, receiptCapture: frameReceiptCapture }) || candidate;
  const observeDeparture = (candidate, now, baseline = false) => eventClock?.annotateDeparture(candidate, now, { baseline }) || candidate;

  const SSE_PATH = "/ParkMonitorBoard/SSE";
  const MAX_EVENT_AGE_MS = 45 * 1000;
  const MAX_ACTIVE_AGE_MS = 15 * 60 * 1000;
  const MAX_SNAPSHOT_DEPARTURE_AGE_MS = 2 * 60 * 60 * 1000;
  const FUTURE_TOLERANCE_MS = 60 * 1000;
  const DEDUPE_TTL_MS = 2 * 60 * 60 * 1000;
  const STATUS_INTERVAL_MS = 15 * 1000;
  const HANDSHAKE_TIMEOUT_MS = 6500;
  const FIRST_FRAME_TIMEOUT_MS = 90000;
  const READER_GAP_MS = 6 * STATUS_INTERVAL_MS;
  const FIRST_RETRY_MS = 1500;
  const MAX_RETRY_MS = 6000;
  // Arrival and departure keys share this set. 600 entries was less than two
  // hours of the observed peak traffic and let reconnect replays become fresh.
  const MAX_SEEN_EVENTS = 6000;
  const MAX_FRAME_BUFFER_CHARS = 2 * 1024 * 1024;
  const CLOCK_ONLY_TIME = /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

  const seenEvents = new Map();
  // Receipt dedupe and acknowledged delivery are different responsibilities.
  const pendingDeliveries = new Map();
  const OUTBOX_PREFIX = "b30SseOutbox190:";
  const DELIVERY_TIMEOUT_MS = 5000;
  const RESTORE_BATCH_SIZE = 32;
  const RESTORE_BUDGET_MS = 5000;
  const ARRIVAL_TERMINAL_STATUSES = new Set([
    "duplicate", "invalid", "expired", "baseline-only", "disabled-seen", "ignored-zone", "ignored-plate-prefix",
    "below-page-threshold", "above-page-limit", "no-zone-vehicles", "cancelled-departure", "ignored-non-sse-source",
  ]);
  const readerStartedAt = Date.now();
  const readerSession = `${readerStartedAt.toString(36)}-${Math.random().toString(36).slice(2)}`;
  let connectionSession = "";
  // Session-local evidence only: a later untyped snapshot can repeat a known
  // carclose OutTime. Preserve its semantics instead of relabeling it an exit.
  const closureEvidence = new Map();
  const KNOWN_CAR_EVENTS = new Set(["carin", "carout", "carclose"]);
  let reconnectCount = 0;
  let lastEventAt = 0;
  let lastChunkAt = 0;
  let lastFrameAt = 0;
  let lastHeartbeatAt = 0;
  let lastHeartbeatMono = null;
  let lastValidAt = 0;
  let transportConnected = false;
  let businessState = "unverified";
  let businessError = "";
  let rejectedFrames = 0;
  let observedHeartbeatIntervals = [];
  let learnedIdleMs = 0;
  let lastStatusAt = 0;
  let lastStatusState = "";
  let stopped = false;
  let activeController = null;
  let paused = false;
  let offline = false;
  let lastOfflineHintAt = null;
  let needsActiveSnapshot = false;
  let snapshotRetryMs = 5000;
  let resumeConnection = null;
  let retryImmediately = false;
  let outboxRestorePending = true;

  function normalizePlate(value) {
    return String(value || "").replace(/[·•\s_-]/g, "").toUpperCase();
  }

  function parseTime(value, baseNow = Date.now()) {
    const sharedParser = globalThis.B30ScreenModel?.parseTimestamp;
    if (typeof sharedParser === "function") {
      const shared = Number(sharedParser(value, baseNow));
      // Do not let Date.parse normalize an impossible date rejected by the
      // shared strict parser (for example February30 becoming a March date).
      return Number.isFinite(shared) ? shared : NaN;
    }
    const text = String(value || "").trim();
    if (!text) return NaN;
    const clock = text.match(/^(?:([01]?\d|2[0-3])):([0-5]\d)(?::([0-5]\d))?$/);
    if (clock) {
      const date = new Date(baseNow + 8 * 60 * 60000);
      date.setUTCHours(Number(clock[1]), Number(clock[2]), Number(clock[3] || 0), 0);
      return date.getTime() - 8 * 60 * 60000;
    }
    const timestamp = Date.parse(text);
    return Number.isFinite(timestamp) ? timestamp : NaN;
  }

  function resolveEventTime(value, baseNow = Date.now()) {
    let timestamp = parseTime(value, baseNow);
    if (!Number.isFinite(timestamp)) return NaN;
    if (CLOCK_ONLY_TIME.test(String(value || "").trim()) && timestamp - baseNow > 12 * 60 * 60 * 1000) {
      timestamp -= 24 * 60 * 60 * 1000;
    }
    return timestamp;
  }

  function findZone(value) {
    const text = String(value || "").trim().toUpperCase();
    if (text === "A" || text === "B") return text;
    const match = text.match(/([AB])\s*区|(?:ZONE|AREA)\s*[-:_]?\s*([AB])(?:\b|$)/i);
    return (match?.[1] || match?.[2] || "").toUpperCase();
  }

  function pruneSeen(now = Date.now()) {
    for (const [key, timestamp] of seenEvents) {
      if (now - timestamp >= DEDUPE_TTL_MS) seenEvents.delete(key);
    }
    while (seenEvents.size > MAX_SEEN_EVENTS) {
      const oldestKey = seenEvents.keys().next().value;
      if (!oldestKey) break;
      seenEvents.delete(oldestKey);
    }
  }

  function pruneClosureEvidence(now = Date.now()) {
    for (const [key, value] of closureEvidence) {
      if (now - value.receivedAt >= DEDUPE_TTL_MS
        || now - runtimeDepartureAt(value) > MAX_SNAPSHOT_DEPARTURE_AGE_MS) closureEvidence.delete(key);
    }
    while (closureEvidence.size > MAX_SEEN_EVENTS) closureEvidence.delete(closureEvidence.keys().next().value);
  }

  function rememberClosure(closure, now) {
    const key = JSON.stringify([closure.plate, closure.zone, closure.areaNo, closure.entryAt,
      closure.departureAt, closure.recordId]);
    closureEvidence.set(key, { ...closure, receivedAt: now });
    pruneClosureEvidence(now);
  }

  function exactClosureMatch(closure, departure) {
    if (closure.plate !== departure.plate || closure.departureAt !== departure.departureAt) return false;
    // The live close supplies the trip timestamp. Historical snapshot rows
    // may omit it; exact plate + area + OutTime still identifies that inferred
    // exit, while any supplied conflicting trip identity must remain intact.
    if (!Number.isFinite(closure.entryAt)
      || (Number.isFinite(departure.entryAt) && closure.entryAt !== departure.entryAt)) return false;
    const sharedArea = (closure.zone && departure.zone && closure.zone === departure.zone)
      || (closure.areaNo && departure.areaNo && area(closure.areaNo) === area(departure.areaNo));
    return Boolean(sharedArea && !(closure.zone && departure.zone && closure.zone !== departure.zone)
      && !(closure.areaNo && departure.areaNo && area(closure.areaNo) !== area(departure.areaNo))
      && !(closure.recordId && departure.recordId && closure.recordId !== departure.recordId));
  }

  function isKnownClosure(departure) {
    return [...closureEvidence.values()].some(closure => exactClosureMatch(closure, departure));
  }

  // Reject malformed identity values before any String(...) or URI encoding.
  // Arrays/objects can otherwise look like a real plate, a valid exit time,
  // or a shared "[object Object]" order. Ignore unrelated vendor metadata.
  const VEHICLE_FIELD = /^(?:(?:ParkOrder_)?(?:CarNo|ParkAreaName|ParkAreaNo|EnterTime|OutTime|InPasswayNo|OutPasswayNo)|AreaName|AreaNo|PlateNo|plate|eventType|departureAt|departureTimestamp|departedAt|exitAt)$|(?:^|_)(?:Record|Order)?ID$|(?:Exit|Leave|Departure|Depart|ParkOut|ActualOut)(?:Time|Date)?$|(?:In|Enter)(?:Passway|Channel)(?:No|Code)?$|(?:离场|出场).*时间/i;
  function validRowFields(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    for (const key of Object.keys(value)) {
      const v = value[key];
      if (v == null || Number.isSafeInteger(v)) continue;
      if (typeof v === "string" && !/[\uD800-\uDFFF]/u.test(v)) continue;
      if (!VEHICLE_FIELD.test(key)) continue;
      // A false flag such as IsExit is not a timestamp, even though its
      // name matches the fallback suffix search for vendor exit fields.
      if (v === false && /(?:Exit|Leave|Departure|Depart|ParkOut|ActualOut)$/i.test(key)) continue;
      if (Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER && /(?:time|date|at|timestamp|时间)$/i.test(key)) continue;
      return false;
    }
    return true;
  }

  function rowEventType(value, envelopeType) {
    if (!validRowFields(value)) return null;
    const envelope = String(envelopeType || "message").trim().toLowerCase();
    const body = String(value?.eventType || "").trim().toLowerCase();
    if (KNOWN_CAR_EVENTS.has(envelope) && KNOWN_CAR_EVENTS.has(body) && envelope !== body) return null;
    const type = KNOWN_CAR_EVENTS.has(envelope) ? envelope : (KNOWN_CAR_EVENTS.has(body) ? body : envelope);
    const hasExit = Boolean(departureTimeValue(value));
    return (type === "carin" && hasExit) || (type === "carout" && !hasExit) ? null : type;
  }

  function parseActiveVehiclePayload(value, now = Date.now(), maxAgeMs = MAX_ACTIVE_AGE_MS, allowTemporalOutliers = false) {
    if (!validRowFields(value)) return null;
    // An explicit exit timestamp is never an arrival, even if that timestamp
    // is invalid or outside the retained departure-history window.
    if (departureTimeValue(value)) return null;
    const plate = normalizePlate(value.ParkOrder_CarNo || value.CarNo);
    const zoneName = String(value.ParkOrder_ParkAreaName || value.ParkAreaName || value.AreaName || "").trim();
    const entryTime = String(value.ParkOrder_EnterTime || value.EnterTime || "").trim();
    const areaNo = firstPayloadValue(value, ["ParkOrder_ParkAreaNo", "ParkAreaNo", "AreaNo"]);
    const zone = findZone(zoneName) || findZone(areaNo);
    const recordId = firstPayloadValue(
      value,
      ["ParkOrder_Id", "ParkOrder_ID", "ParkOrder_RecordId", "ParkOrder_RecordID", "ParkOrder_OrderId", "ParkOrder_OrderID", "RecordId", "RecordID", "OrderId", "OrderID", "Id", "ID"],
      /(?:^|_)(?:Record|Order)?ID$/i,
    );
    const inPasswayNo = firstPayloadValue(
      value,
      ["ParkOrder_InPasswayNo", "InPasswayNo"],
      /(?:In|Enter)(?:Passway|Channel)(?:No|Code)?$/i,
    );
    const entryTimestamp = resolveEventTime(entryTime, now);
    if (!/^[\u4e00-\u9fff][A-Z][A-Z0-9挂学警港澳使领]{5,6}$/.test(plate)) return null;
    if (!zone || !entryTime || !Number.isFinite(entryTimestamp)) return null;
    const ageMs = now - entryTimestamp;
    if (!allowTemporalOutliers && (ageMs < -FUTURE_TOLERANCE_MS || ageMs >= maxAgeMs)) return null;
    const visitKey = recordId
      ? `id:${recordId}`
      : `visit:${plate}|${entryTimestamp}|${areaNo || zone}`;
    return {
      plate,
      zone,
      zoneName,
      areaNo,
      recordId,
      inPasswayNo,
      entryTime,
      entryAt: entryTimestamp,
      ageMinutes: Math.max(0, ageMs / 60000),
      visitKey,
      eventKey: `${visitKey}|${zone}`,
      detectedAt: now,
      receivedAt: now,
      source: "sse",
    };
  }

  function parseVehiclePayload(value, now = Date.now()) {
    return parseActiveVehiclePayload(value, now, MAX_EVENT_AGE_MS);
  }

  function firstPayloadValue(value, exactNames, keyPattern, zeroIsEmpty = false) {
    for (const name of exactNames) {
      if (zeroIsEmpty && !value?.[name]) continue;
      const text = String(value?.[name] ?? "").trim();
      if (text) return text;
    }
    if (!keyPattern) return "";
    for (const [key, raw] of Object.entries(value || {})) {
      if (!keyPattern.test(key) || (zeroIsEmpty && !raw)) continue;
      const text = String(raw ?? "").trim();
      if (text) return text;
    }
    return "";
  }

  function parseActualDeparturePayload(value, eventType = "message", now = Date.now(), maxAgeMs = Number.POSITIVE_INFINITY, receiptTiming = false) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    // Observed carclose messages carry OutTime but represent a separate
    // supplier close operation. Until its physical meaning is confirmed, it
    // must not appear as an actual exit or cancel another visit by plate.
    eventType = rowEventType(value, eventType);
    if (!eventType || eventType === "carclose") return null;
    const plate = normalizePlate(value.ParkOrder_CarNo || value.CarNo || value.PlateNo || value.plate);
    if (!/^[\u4e00-\u9fff][A-Z][A-Z0-9挂学警港澳使领]{5,6}$/.test(plate)) return null;

    const departureTime = departureTimeValue(value);
    // The deployed B30 model exposes a real ParkOrder_OutTime for departures.
    // Do not cancel from a status/event label alone because reconnects can
    // replay an old "departed" state without a trustworthy event timestamp.
    if (!departureTime) return null;

    const departureTimestamp = resolveEventTime(departureTime, now);
    if (!Number.isFinite(departureTimestamp)) return null;
    const ageMs = now - departureTimestamp;
    if (!receiptTiming && (ageMs < -FUTURE_TOLERANCE_MS || ageMs > maxAgeMs)) return null;
    const zoneName = String(value.ParkOrder_ParkAreaName || value.ParkAreaName || value.AreaName || "").trim();
    const areaNo = firstPayloadValue(value, ["ParkOrder_ParkAreaNo", "ParkAreaNo", "AreaNo"]);
    const zone = findZone(zoneName) || findZone(areaNo);
    const outPasswayNo = firstPayloadValue(value, ["ParkOrder_OutPasswayNo", "OutPasswayNo"]);
    const entryTime = String(value.ParkOrder_EnterTime || value.EnterTime || "").trim();
    const entryAt = entryTime ? resolveEventTime(entryTime, now) : NaN;
    // A corrupt supplied entry time must not degrade an exact visit match to
    // a broad same-plate cancellation. Missing entry time is handled below.
    if (entryTime && !Number.isFinite(entryAt)) return null;
    const sourceChronologyUncertain = Number.isFinite(entryAt) && departureTimestamp < entryAt;
    // Only a physical exit with a supplied trip identity may reach the model's
    // strict exact-match check after a supplier clock rollback. Never by plate alone.
    if (sourceChronologyUncertain && (!receiptTiming || eventType !== "carout" || !(zone || areaNo))) return null;
    const recordId = firstPayloadValue(
      value,
      ["ParkOrder_Id", "ParkOrder_ID", "ParkOrder_RecordId", "ParkOrder_RecordID", "ParkOrder_OrderId", "ParkOrder_OrderID", "RecordId", "RecordID", "OrderId", "OrderID", "Id", "ID"],
      /(?:^|_)(?:Record|Order)?ID$/i,
    );
    return {
      plate,
      zone,
      zoneName,
      areaNo,
      outPasswayNo,
      recordId,
      entryTime,
      entryAt: Number.isFinite(entryAt) ? entryAt : undefined,
      departureTime,
      departureAt: departureTimestamp,
      sourceChronologyUncertain,
      visitKey: recordId
        ? `id:${recordId}`
        : (Number.isFinite(entryAt) ? `visit:${plate}|${entryAt}|${areaNo || zone || "no-area"}` : ""),
      eventKey: `departure|${recordId || plate}|${Number.isFinite(entryAt) ? entryAt : ""}|${departureTimestamp}|${outPasswayNo || areaNo || zone}|${eventType === "carout" ? "carout" : "inferred"}`,
      detectedAt: now,
      receivedAt: now,
      eventType: String(eventType || "message").trim().toLowerCase(),
      source: "sse",
    };
  }

  function departureTimeValue(value) {
    return firstPayloadValue(
      value,
      [
        "ParkOrder_ExitTime",
        "ParkOrder_LeaveTime",
        "ParkOrder_OutTime",
        "ParkOrder_DepartureTime",
        "ParkOrder_ParkOutTime",
        "ParkOrder_ActualOutTime",
        "ExitTime", "exitTime", "LeaveTime", "leaveTime",
        "OutTime",
        "outTime", "DepartureTime", "departureTime", "departureAt",
        "departureTimestamp", "departedAt", "exitAt",
      ],
      /(?:Exit|Leave|Departure|Depart|ParkOut|ActualOut)(?:Time|Date)?$|(?:离场|出场).*时间/i,
      true, // preserve the existing numeric-zero "no exit" sentinel
    );
  }

  function parseDeparturePayload(value, eventType = "message", now = Date.now()) {
    return parseActualDeparturePayload(value, eventType, now, MAX_SNAPSHOT_DEPARTURE_AGE_MS);
  }

  function snapshotPayload(eventType, payload, now = Date.now()) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const owns = (name) => Object.prototype.hasOwnProperty.call(payload, name);
    const inListPresent = owns("inList") || owns("InList");
    const outListPresent = owns("outList") || owns("OutList");
    const inList = owns("inList") ? payload.inList : payload.InList;
    const outList = owns("outList") ? payload.outList : payload.OutList;
    const isSnapshot = String(eventType || "").toLowerCase() === "init" || inListPresent || outListPresent;
    if (!isSnapshot) return null;
    const active = [];
    const departures = [];
    let activeRejectedCount = inListPresent && !Array.isArray(inList) ? 1 : 0;
    let activeExpiredCount = 0;
    let activeFutureCount = 0;
    let departureRejectedCount = outListPresent && !Array.isArray(outList) ? 1 : 0;
    let departureExpiredCount = 0;
    for (const value of Array.isArray(inList) ? inList : []) {
      const type = rowEventType(value, eventType);
      if (!type) { activeRejectedCount += 1; continue; }
      if (type === "carclose") {
        const rawClosure = parseActualDeparturePayload({ ...value, eventType: "closure-validation" }, "closure-validation", now, Infinity, Boolean(eventClock));
        const closure = rawClosure ? observeDeparture(rawClosure, now, true) : null;
        if (closure) applyClosure(closure, now); else activeRejectedCount += 1;
        continue;
      }
      // Supplier reconnects can briefly leave a physically departed row in
      // inList. Its real exit wins over the containing list name.
      if (departureTimeValue(value)) {
        const rawDeparture = parseActualDeparturePayload(value, eventType, now, Infinity, Boolean(eventClock));
        const departure = rawDeparture ? observeDeparture(rawDeparture, now, true) : null;
        if (!departure) activeRejectedCount += 1;
        else if (now - runtimeDepartureAt(departure) > MAX_SNAPSHOT_DEPARTURE_AGE_MS) departureExpiredCount += 1;
        else departures.push(departure);
        continue;
      }
      const rawActive = parseActiveVehiclePayload(value, now, Infinity, true);
      const parsed = rawActive ? observeArrival(rawActive, now, true) : null;
      if (!parsed) {
        activeRejectedCount += 1;
      } else if (runtimeEntryAt(parsed) - now > FUTURE_TOLERANCE_MS) {
        activeFutureCount += 1;
        activeRejectedCount += 1;
      } else if (now - runtimeEntryAt(parsed) >= MAX_ACTIVE_AGE_MS) {
        // An intentionally expired valid row is not a schema/parse error.
        activeExpiredCount += 1;
      } else {
        active.push(parsed);
      }
    }
    for (const value of Array.isArray(outList) ? outList : []) {
      const type = rowEventType(value, eventType);
      if (type === "carclose") {
        const rawClosure = parseActualDeparturePayload({ ...value, eventType: "closure-validation" }, "closure-validation", now, Infinity, Boolean(eventClock));
        const closure = rawClosure ? observeDeparture(rawClosure, now, true) : null;
        if (closure) applyClosure(closure, now); else departureRejectedCount += 1;
        continue;
      }
      const rawDeparture = parseActualDeparturePayload(value, eventType, now, Infinity, Boolean(eventClock));
      const parsed = rawDeparture ? observeDeparture(rawDeparture, now, true) : null;
      if (!parsed) departureRejectedCount += 1;
      else if (now - runtimeDepartureAt(parsed) > MAX_SNAPSHOT_DEPARTURE_AGE_MS) departureExpiredCount += 1;
      else departures.push(parsed);
    }
    return {
      active,
      departures,
      hasActiveList: Array.isArray(inList),
      hasDepartureList: Array.isArray(outList) || departures.length > 0,
      activeComplete: Array.isArray(inList) && activeRejectedCount === 0,
      departureComplete: Array.isArray(outList) && departureRejectedCount === 0,
      activeRejectedCount,
      activeExpiredCount,
      activeFutureCount,
      departureRejectedCount,
      departureExpiredCount,
      businessValid: (Array.isArray(inList) || Array.isArray(outList)) && activeRejectedCount === 0 && departureRejectedCount === 0,
      receivedAt: now,
      source: "sse-snapshot",
    };
  }

  function parseSseFrame(frame) {
    const lines = String(frame || "").replace(/\r\n?/g, "\n").split("\n");
    let eventType = "message";
    const dataLines = [];
    let hasComment = false;
    for (const line of lines) {
      if (!line) continue;
      if (line.startsWith(":")) { hasComment = true; continue; }
      const separator = line.indexOf(":");
      const field = separator < 0 ? line : line.slice(0, separator);
      let value = separator < 0 ? "" : line.slice(separator + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventType = value || "message";
      if (field === "data") dataLines.push(value);
    }
    return { eventType, data: dataLines.join("\n"), heartbeat: hasComment || /^(?:ping|heartbeat|keepalive)$/i.test(eventType) };
  }

  function framePayloadValues(eventType, payload) {
    if (eventType === "init") {
      const outList = payload?.outList || payload?.OutList;
      // Initial snapshots contain both inList and outList. Only recent outList
      // rows are relevant here: replaying inList would announce every vehicle
      // already on screen after each SSE reconnect.
      return Array.isArray(outList) ? outList : [];
    }
    return Array.isArray(payload) ? payload : [payload];
  }

  function sendMessage(message) {
    return new Promise((resolve) => {
      if (!chrome.runtime?.id) return resolve(null);
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value || null);
      };
      const timer = setTimeout(() => finish(null), DELIVERY_TIMEOUT_MS);
      try {
        chrome.runtime.sendMessage(message, response => finish(chrome.runtime.lastError ? null : response));
      } catch { finish(null); }
    });
  }

  function outboxStorage(method, argument, lateSuccess, timeoutMs = DELIVERY_TIMEOUT_MS) {
    return new Promise(resolve => {
      const storage = chrome.storage?.local;
      if (!storage?.[method]) return resolve(null);
      let settled = false;
      const finish = (value, failed = false) => {
        if (settled) { if (!failed) lateSuccess?.(); return; }
        settled = true; clearTimeout(timer); resolve(value);
      };
      const timer = setTimeout(() => finish(null, true), Math.max(1, Math.min(DELIVERY_TIMEOUT_MS, timeoutMs)));
      try {
        const callback = value => finish(chrome.runtime.lastError ? null : value, Boolean(chrome.runtime.lastError));
        const pending = method === "getKeys" ? storage[method](callback) : storage[method](argument, callback);
        if (pending?.then) pending.then(value => finish(value), () => finish(null, true));
      } catch { finish(null, true); }
    });
  }

  function finishDelivery(entry, diagnosticReason="finished") {
    if (pendingDeliveries.get(entry.key) !== entry) return;
    diag("delivery-terminal",entry.candidate,{frameId:entry.candidate.diagnosticFrameId||"",reason:diagnosticReason,attempt:entry.attempt,expiresAt:entry.expiresAt});
    pendingDeliveries.delete(entry.key);
    entry.finished = true;
    if (entry.type === "B30_VOICE_ARRIVAL_CANDIDATE" && (/^ack-/.test(diagnosticReason)
      || ["departure-before-acceptance", "recovery-not-present", "delivery-lifetime-expired"].includes(diagnosticReason))) {
      eventClock?.settleArrival(entry.candidate);
    }
    clearTimeout(entry.timer);
    // A fast acknowledgement cannot delete a key before its write completes.
    void entry.persisted.then(() => outboxStorage("remove", entry.storageKey)).then(result=>{if(result===null)diag('delivery-storage-failed',entry.candidate,{reason:'outbox-remove'});});
  }

  function arrivalDeliveryDeadline(candidate) {
    const entered = runtimeEntryAt(candidate), received = Number(candidate?.receivedAt);
    if (!Number.isFinite(entered) || !Number.isFinite(received)) return 0;
    // This is a retry budget for an already observed live arrival, never a new
    // freshness rule or permission to announce the initial inList baseline.
    return Math.min(entered + MAX_ACTIVE_AGE_MS, received + MAX_ACTIVE_AGE_MS);
  }

  function readyDeliveryPopulation(population, restored) {
    const now = Date.now(), at = Number(population?.at), snapshotAt = Number(population?.snapshotAt);
    return population?.complete === true && population.businessValid === true && population.connected === true
      && Array.isArray(population.active) && Boolean(population.session) && population.session === connectionSession
      && Number.isFinite(at) && at >= readerStartedAt && at <= now + 1000 && now - at <= 30000
      && snapshotAt > 0 && snapshotAt <= now + 1000 && (!restored || snapshotAt >= readerStartedAt);
  }

  function sameDeliveryVisit(candidate, active) {
    return active.plate === candidate.plate && active.zone === candidate.zone
      && Number.isFinite(Number(active.entryAt)) && (candidate.timingVersion === 198
        ? Number(active.entryAt) === Number(candidate.entryAt)
        : Math.abs(Number(active.entryAt) - Number(candidate.entryAt)) < 1000)
      && !(active.areaNo && candidate.areaNo && area(active.areaNo) !== area(candidate.areaNo))
      && !(active.recordId && candidate.recordId && active.recordId !== candidate.recordId);
  }

  // Capture the gate at the actual entry, before the receipt ledger or
  // outbox can wait on disk. Never infer "zero pages" from a partial view.
  // The current population still has to pass the regular manager checks.
  function arrivalZonePages(candidate) {
    if (!candidate.plate.startsWith("皖B") || businessState !== "valid" || !transportConnected) return;
    const population = globalThis.B30StationScreen?.getVoicePopulation?.();
    if (!readyDeliveryPopulation(population, true)) return;
    const plates = new Set(), now = Date.now();
    let present = false;
    for (const active of population.active) {
      if (active?.zone !== candidate.zone || !active.plate?.startsWith("皖B")) continue;
      if (!(runtimeEntryAt(active) + MAX_ACTIVE_AGE_MS > now)) continue;
      if (sameDeliveryVisit(candidate, active)) present = true;
      plates.add(active.plate);
    }
    if (present) return Math.ceil(plates.size / 8);
  }

  function deliver(entry) {
    if (stopped || pendingDeliveries.get(entry.key) !== entry) return;
    if (Date.now() >= entry.expiresAt) { finishDelivery(entry,"delivery-lifetime-expired"); return; }
    const message = { type: entry.type, candidate: entry.candidate };
    if (entry.type === "B30_VOICE_ARRIVAL_CANDIDATE") {
      // Acquisition/rendering can start immediately, but a replay must not
      // outrun restoration and replace the original first-receipt identity.
      if (outboxRestorePending) {
        entry.timer = setTimeout(() => deliver(entry), Math.min(500, entry.expiresAt - Date.now())); return;
      }
      // A second open tab may have obtained a durable ACK while this one's
      // reply was lost. Fast-path only the same visit, never a plate match.
      if (entry.attempt > 0 && eventClock?.hasArrivalAck?.(entry.candidate)) {
        finishDelivery(entry, "prior-ack-other-page"); return;
      }
      if (eventClock && entry.candidate.timingVersion === 198 && !entry.clockDurable) {
        if (!entry.clockPersisting) {
          entry.clockPersisting = true;
          void eventClock.ensureDurable(entry.candidate).catch(() => false).then(ok => {
            entry.clockPersisting = false;
            if (pendingDeliveries.get(entry.key) !== entry || stopped) return;
            if (ok) {
              if (entry.candidate.deliverySettled || entry.candidate.timeBasis === "snapshot-observed") {
                finishDelivery(entry, "prior-ack-or-snapshot");
                return;
              }
              entry.expiresAt = Math.min(entry.expiresAt, arrivalDeliveryDeadline(entry.candidate));
              entry.clockDurable = true;
              deliver(entry);
            }
            else {
              entry.clockWaits = (entry.clockWaits || 0) + 1;
              const delay = entry.clockWaits === 1 ? 1600 : entry.clockWaits === 2 ? 3200 : 5000;
              diag("delivery-clock-wait", entry.candidate, { reason: "first-receipt-not-durable", attempt: entry.clockWaits, delayMs: delay });
              entry.timer = setTimeout(() => deliver(entry), Math.min(delay, Math.max(1, entry.expiresAt - Date.now())));
            }
          });
        }
        return;
      }
      try { message.population = globalThis.B30StationScreen?.getVoicePopulation?.(); }
      catch {
        diag("delivery-recovery-wait",entry.candidate,{reason:"population-unavailable"});
        entry.timer = setTimeout(() => deliver(entry), Math.min(1500, entry.expiresAt - Date.now())); return;
      }
      const ready = readyDeliveryPopulation(message.population, entry.restored);
      const needsPresence = entry.restored || Date.now() - Number(entry.candidate.receivedAt) >= MAX_EVENT_AGE_MS;
      if (needsPresence && !ready) {
        diag("delivery-recovery-wait",entry.candidate,{reason:"awaiting-fresh-snapshot"});
        entry.timer = setTimeout(() => deliver(entry), Math.min(5000, entry.expiresAt - Date.now())); return;
      }
      if (ready && (needsPresence || entry.attempt > 0 || entry.clockWaits > 0)) {
        const present = message.population.active.some(active => sameDeliveryVisit(entry.candidate, active));
        if (!present) { finishDelivery(entry,"recovery-not-present"); return; }
      }
    }
    diag("delivery-send",entry.candidate,{frameId:entry.candidate.diagnosticFrameId||"",attempt:entry.attempt,restored:entry.restored,expiresAt:entry.expiresAt});
    void sendMessage(message).then(response => {
      if (pendingDeliveries.get(entry.key) !== entry) return;
      // Generic false/error/null replies do not prove durable acceptance.
      diag("delivery-ack",entry.candidate,{frameId:entry.candidate.diagnosticFrameId||"",status:response?.status||"no-response",allowed:response?.ok===true,logId:response?.logId||"",attempt:entry.attempt});
      const arrival = entry.type === "B30_VOICE_ARRIVAL_CANDIDATE";
      const accepted = response?.ok === true && response.accepted === true && response.durable === true;
      const terminal = response?.ok === true && ARRIVAL_TERMINAL_STATUSES.has(response.status);
      if (arrival ? accepted || terminal || response?.retryable === false : response?.ok === true || response?.retryable === false) {
        finishDelivery(entry,"ack-"+(response.status||"terminal")); return;
      }
      entry.attempt += 1;
      diag("delivery-retry",entry.candidate,{attempt:entry.attempt,reason:response?.status||"no-response"});
      // Keep the same event/receipt through slow storage or a worker restart.
      // Later retries require a verified, still-present visit and back off.
      const delay = arrival ? [1000, 2200, 4000, 6000, 10000][Math.min(entry.attempt - 1, 4)] : Math.min(30000, 2000 * 2 ** Math.min(entry.attempt - 1, 4));
      const remaining = entry.expiresAt - Date.now();
      if (remaining <= 0) { finishDelivery(entry,"delivery-lifetime-expired"); return; }
      entry.timer = setTimeout(() => deliver(entry), Math.min(delay, remaining));
    });
  }

  function queueDelivery(type, candidate, expiresAt, restored = null) {
    const key = `${type}|${candidate.eventKey}`;
    if (pendingDeliveries.has(key)) {
      diag("delivery-filter",candidate,{reason:"pending-duplicate",restored:!!restored});
      // Multiple tabs may have persisted the same event under independent
      // keys. Retain one pending record; backend acceptance is idempotent.
      const existing = pendingDeliveries.get(key);
      if (restored && Number(candidate.receivedAt) < Number(existing.candidate.receivedAt)) {
        existing.candidate = { ...candidate };
        existing.expiresAt = Math.min(existing.expiresAt, expiresAt);
        existing.restored = true;
        existing.persisted = outboxStorage("set", { [existing.storageKey]: {
          type, candidate: existing.candidate, expiresAt: existing.expiresAt, deliveryPolicy: 196,
        } }, () => { if (existing.finished) void outboxStorage("remove", existing.storageKey); });
      }
      if (restored && restored !== existing.storageKey) {
        // Keep the old durable copy if canonicalization could not be saved.
        void existing.persisted.then(result => { if (result !== null) return outboxStorage("remove", restored); });
      }
      return;
    }
    if (Date.now() >= expiresAt) {diag("delivery-filter",candidate,{reason:"already-expired"});return;}
    while (pendingDeliveries.size >= MAX_SEEN_EVENTS) finishDelivery(pendingDeliveries.values().next().value,"outbox-capacity");
    const storageKey = restored || `${OUTBOX_PREFIX}${readerSession}:${encodeURIComponent(key)}`;
    const entry = { key, type, candidate: { ...candidate }, expiresAt, storageKey, attempt: 0, timer: 0, restored: Boolean(restored), finished: false };
    pendingDeliveries.set(key, entry);
    diag("delivery-queued",candidate,{restored:!!restored,expiresAt,queueLength:pendingDeliveries.size});
    entry.persisted = outboxStorage("set", { [storageKey]: { type, candidate: entry.candidate, expiresAt, deliveryPolicy: 196 } }, () => {
      // A Chrome write may finish after our timeout and after acknowledgement.
      // Its eventual success must not recreate an already completed outbox key.
      if (entry.finished) void outboxStorage("remove", storageKey);
    });
    void entry.persisted.then(result=>{if(result===null)diag('delivery-storage-failed',candidate,{reason:'outbox-persist'});});
    deliver(entry);
  }

  async function restoreOutbox() {
    const deadline = Date.now() + RESTORE_BUDGET_MS;
    const remaining = () => Math.max(1, deadline - Date.now());
    const exhausted = () => {
      if (Date.now() < deadline) return false;
      diag("delivery-recovery-wait",{},{reason:"restore-budget-exhausted; durable-records-retained"});return true;
    };
    // Current Chrome supports key-only enumeration. The old-Chrome fallback
    // runs once at reader startup and releases unrelated values immediately.
    let keys;
    if (typeof chrome.storage?.local?.getKeys === "function") keys = await outboxStorage("getKeys", undefined, undefined, remaining());
    else {
      let all = await outboxStorage("get", null, undefined, remaining());
      keys = all ? Object.keys(all) : null;
      all = null;
    }
    if (exhausted()) return;
    if (!Array.isArray(keys)) { diag("delivery-storage-failed",{},{reason:"outbox-restore-enumeration"}); return; }
    const ownKeys = keys.filter(key => key.startsWith(OUTBOX_PREFIX));
    const records = [];
    for (let offset = 0; offset < ownKeys.length && records.length < MAX_SEEN_EVENTS; offset += RESTORE_BATCH_SIZE) {
      if (exhausted()) return;
      const selected = ownKeys.slice(offset, offset + Math.min(RESTORE_BATCH_SIZE, MAX_SEEN_EVENTS - records.length));
      const stored = await outboxStorage("get", selected, undefined, remaining());
      if (exhausted()) return;
      if (!stored) { diag("delivery-storage-failed",{},{reason:"outbox-restore-batch"}); continue; }
      for (const key of selected) if (stored[key]) records.push([key, stored[key]]);
    }
    if (ownKeys.length > MAX_SEEN_EVENTS) diag("delivery-recovery-wait",{},{reason:"restore-capacity; additional-durable-records-retained"});
    const now = Date.now();
    // Earliest receipt wins if several tabs persisted the same event.
    records.sort((left, right) => Number(left[1]?.candidate?.receivedAt) - Number(right[1]?.candidate?.receivedAt));
    for (const [key, value] of records) {
      if (exhausted()) return;
      if (!key.startsWith(OUTBOX_PREFIX)) continue;
      const candidate = value?.candidate;
      const allowed = ["B30_VOICE_ARRIVAL_CANDIDATE", "B30_VOICE_DEPARTURE_CANDIDATE", "B30_VOICE_CLOSURE_CORRECTION"].includes(value?.type);
      const receipt = Number(candidate?.receivedAt);
      const arrival = value?.type === "B30_VOICE_ARRIVAL_CANDIDATE";
      const expiresAt = arrival ? arrivalDeliveryDeadline(candidate) : Math.min(Number(value?.expiresAt) || 0, receipt + DEDUPE_TTL_MS);
      // Only persisted, genuinely captured arrivals are eligible; the snapshot
      // gate in deliver() rechecks their exact visit before any recovery send.
      const legacyExpired = arrival && value.deliveryPolicy !== 196 && !(Number(value.expiresAt) > now);
      if (!allowed || !candidate?.eventKey || (arrival && candidate.source !== "sse") || !Number.isFinite(receipt) || receipt > now || expiresAt <= now || legacyExpired) {
        diag("delivery-recovery-drop",candidate||{},{reason:"invalid-or-expired"});
        void outboxStorage("remove", key); continue;
      }
      diag("delivery-recovered",candidate,{expiresAt});
      seenEvents.set(candidate.eventKey, receipt);
      queueDelivery(value.type, candidate, expiresAt, key);
    }
    pruneSeen(now);
  }

  function sendStatus(state, error = "") {
    const now = Date.now();
    const details = {
      state, error, at: now, transportConnected, lastChunkAt, lastFrameAt,
      lastHeartbeatAt, lastValidAt, businessState, rejectedFrames,
      heartbeatTimeoutMs: businessState === "valid" ? streamIdleLimit() : FIRST_FRAME_TIMEOUT_MS, session: connectionSession,
    };
    try { globalThis.B30StationScreen?.setConnectionStatus(details); } catch { /* Screen is optional. */ }
    if (state === lastStatusState && now - lastStatusAt < STATUS_INTERVAL_MS) return;
    lastStatusAt = now;
    lastStatusState = state;
    diag('sse-status',{},{status:state,error,frameId:''});
    try { globalThis.B30RecordCapture?.status(details); } catch { /* Recorder is independent. */ }
    void sendMessage({
      type: "B30_VOICE_SSE_STATUS",
      diagnostic: {
        ...details,
        endpoint: new URL(SSE_PATH, location.origin).href,
        lastEventAt,
        reconnectCount,
        error: String(error || "").slice(0, 180),
        // Keep the existing field for old diagnostic readers, but never
        // persist URL parameters or fragments from the host page.
        pageUrl: location.origin + (location.pathname || "/ParkMonitorBoard/Index"),
      },
    });
  }

  function sendLiveStatus() {
    sendStatus(businessState === "invalid" ? "degraded" : (businessState === "valid" ? "connected" : "connecting"), businessError);
  }

  function recordBusinessValidation(valid, message = "") {
    // A good single-car delta is useful, but cannot restore missing page
    // counts after the model explicitly rejected a complete active list.
    if (valid && needsActiveSnapshot) {
      businessState = "invalid";
      businessError = "正在等待完整车辆名单；已保留此前可信的车辆信息";
      sendLiveStatus();
      return;
    }
    // Some screen versions revoke their full-list guarantee on a single
    // malformed delta too. Probe only on a real valid→invalid transition.
    const complete = () => {
      try { return globalThis.B30StationScreen?.getVoicePopulation?.()?.complete; }
      catch { return undefined; }
    };
    const hadList = !valid && !needsActiveSnapshot && businessState === "valid" && complete() === true;
    businessState = valid ? "valid" : "invalid";
    businessError = valid ? "" : message;
    if (valid) lastValidAt = Date.now();
    else rejectedFrames += 1;
    sendLiveStatus();
    if (hadList && complete() === false) needsActiveSnapshot = true;
  }

  function sendDepartureCandidate(departure, now) {
    for (const entry of pendingDeliveries.values()) {
      if (entry.type !== "B30_VOICE_ARRIVAL_CANDIDATE") continue;
      const candidate = entry.candidate;
      if (departure.plate !== candidate.plate || (departure.zone && departure.zone !== candidate.zone)
        || (departure.areaNo && candidate.areaNo && area(departure.areaNo) !== area(candidate.areaNo))
        || (departure.recordId && candidate.recordId && departure.recordId !== candidate.recordId)
        || !Number.isFinite(Number(departure.departureAt))) continue;
      if (Number.isFinite(departure.entryAt) && (departure.timingVersion === 198
        ? departure.entryAt !== Number(candidate.entryAt)
        : Math.abs(departure.entryAt - Number(candidate.entryAt)) >= 1000)) continue;
      const exactId = departure.recordId && candidate.recordId && departure.recordId === candidate.recordId;
      const exactTuple = Number.isFinite(departure.entryAt) && departure.entryAt === Number(candidate.entryAt)
        && ((departure.zone && departure.zone === candidate.zone) || (departure.areaNo && area(departure.areaNo) === area(candidate.areaNo)));
      if (departure.timingVersion === 198 && !(exactId || exactTuple)) continue;
      if (Number(departure.departureAt) < Number(candidate.entryAt)
        && !(departure.sourceChronologyUncertain && departure.eventType === "carout" && (exactId || exactTuple))) continue;
      finishDelivery(entry,"departure-before-acceptance");
    }
    pruneSeen(now);
    if (seenEvents.has(departure.eventKey)) {diag("departure-filter",departure,{reason:"seen"});return;}
    diag("sse-departure",departure);
    seenEvents.set(departure.eventKey, now);
    // Exact departures remain useful throughout the retained visit history.
    const exact = Number.isFinite(departure.entryAt) && Boolean(departure.zone || departure.areaNo);
    queueDelivery("B30_VOICE_DEPARTURE_CANDIDATE", departure, now + (exact ? DEDUPE_TTL_MS : MAX_EVENT_AGE_MS));
  }

  function sendArrivalCandidate(candidate) {
    try {
      const pages = arrivalZonePages(candidate);
      if (pages) candidate.arrivalZonePages = pages;
    } catch { /* No reliable admission-time population. Keep the live gate. */ }
    queueDelivery("B30_VOICE_ARRIVAL_CANDIDATE", candidate, arrivalDeliveryDeadline(candidate));
  }

  function applyClosure(closure, now) {
    rememberClosure(closure, now);
    if (closure.visitKey) seenEvents.set(`${closure.visitKey}|${closure.zone}`, now);
    if (!Number.isFinite(closure.entryAt) || !(closure.zone || closure.areaNo)) {diag("closure-filter",closure,{reason:"missing-visit"});return;}
    for (const entry of pendingDeliveries.values()) {
      if (entry.type === "B30_VOICE_DEPARTURE_CANDIDATE" && entry.candidate.eventType !== "carout"
        && exactClosureMatch(closure, entry.candidate)) finishDelivery(entry);
    }
    try { globalThis.B30StationScreen?.handleClosure?.(closure); } catch { /* Screen is optional. */ }
    const candidate = { ...closure, eventType: "carclose", eventKey: `closure|${closure.eventKey}` };
    if (seenEvents.has(candidate.eventKey)) {diag("closure-filter",candidate,{reason:"seen"});return;}
    seenEvents.set(candidate.eventKey, now);
    queueDelivery("B30_VOICE_CLOSURE_CORRECTION", candidate, now + DEDUPE_TTL_MS);
  }

  function invalidRowReason(value, type, now) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return "invalid-object";
    if (!validRowFields(value)) return "invalid-field-type";
    const plate = normalizePlate(value.ParkOrder_CarNo || value.CarNo || (type !== "carin" && (value.PlateNo || value.plate)));
    if (!/^[\u4e00-\u9fff][A-Z][A-Z0-9挂学警港澳使领]{5,6}$/.test(plate)) return "invalid-plate";
    const entry = String(value.ParkOrder_EnterTime || value.EnterTime || "").trim();
    const out = departureTimeValue(value);
    if (out) {
      if (!Number.isFinite(resolveEventTime(out, now))) return "invalid-departure-time";
      if (entry && !Number.isFinite(resolveEventTime(entry, now))) return "invalid-entry-time";
      if (entry && resolveEventTime(out, now) < resolveEventTime(entry, now)) return "unverified-source-chronology";
    } else {
      if (!entry || !Number.isFinite(resolveEventTime(entry, now))) return "invalid-entry-time";
      const zone = findZone(value.ParkOrder_ParkAreaName || value.ParkAreaName || value.AreaName)
        || findZone(value.ParkOrder_ParkAreaNo || value.ParkAreaNo || value.AreaNo);
      if (!zone) return "unrecognized-zone";
    }
    return "invalid-row";
  }

  let diagnosticFrameSequence=0,diagnosticFrameId="";
  function diag(stage,candidate={},details={}) {try{globalThis.B30Diagnostic?.emit({stage,source:"sse",frameId:diagnosticFrameId,...candidate,...details});}catch{}}
  function handleData(eventType, data) {
    frameReceiptCapture = globalThis.B30BeijingClock?.capture?.() || null;
    diagnosticFrameId="sse-"+readerSession+":"+(++diagnosticFrameSequence);
    diag("sse-received",{},{eventType,receivedAt:Date.now(),rows:typeof data==="string"?data.length:0});
    if (!data) {diag("sse-filter",{},{reason:"empty-data"});return;}
    try { globalThis.B30RecordCapture?.capture(eventType, data); } catch { /* Recorder is independent. */ }
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      diag("sse-filter",{},{reason:"parse-failed"});
      recordBusinessValidation(false, "收到的数据无法解析；保留此前有效车辆信息");
      return;
    }
    const now = Date.now();
    const envelopeType = String(eventType || "message").trim().toLowerCase();
    if (KNOWN_CAR_EVENTS.has(envelopeType) && payload && typeof payload === "object"
      && ["inList", "InList", "outList", "OutList"].some(key => Object.prototype.hasOwnProperty.call(payload, key))) {
      diag("sse-filter",{},{reason:"single-car-with-list"});
      recordBusinessValidation(false, "单车事件包含列表快照字段；保留此前有效车辆信息");
      return;
    }
    const snapshot = snapshotPayload(eventType, payload, now);
    if (snapshot) {
      pruneClosureEvidence(now);
      // Filtering a positively identified supplier close is a semantic
      // exclusion, not malformed data; keep snapshot completeness unchanged.
      snapshot.departures = snapshot.departures.filter(departure => departure.eventType === "carout" || !isKnownClosure(departure));
      snapshot.session = connectionSession;
      for(const active of snapshot.active)diag("snapshot-baseline",active,{reason:"baseline-no-announcement"});
      // Snapshots establish an arrival baseline, including after reconnect.
      // A following carin replay of the same trip is not a new notification.
      pruneSeen(now);
      for (const active of snapshot.active) seenEvents.set(active.eventKey, now);
      let result;
      try { result = globalThis.B30StationScreen?.handleSnapshot(snapshot); }
      catch { result = { businessValid: false, activeComplete: false }; }
      const valid = snapshot.businessValid && result?.businessValid !== false
        && !(snapshot.activeComplete && result?.activeComplete === false);
      // A valid out-list-only delta neither establishes nor revokes the roster.
      // An explicitly rejected snapshot can already have revoked it in the
      // screen model, before recordBusinessValidation observes the transition.
      if (snapshot.hasActiveList || !valid) {
        const previous = needsActiveSnapshot;
        needsActiveSnapshot = !valid || !snapshot.activeComplete;
        if (!needsActiveSnapshot) {
          snapshotRetryMs = 5000;
          if (previous) diag("snapshot",{},{reason:"snapshot-recovered",complete:true});
        }
      }
      diag("snapshot",{},{rows:snapshot.active.length,businessValid:valid,complete:snapshot.activeComplete && result?.activeComplete !== false,
        ...(result?.identityConflict ? {reason:"snapshot-identity-conflict"} : {})});
      for (const departure of snapshot.departures) {
        sendDepartureCandidate(departure, now);
      }
      if (snapshot.active.length || snapshot.departures.length || snapshot.businessValid) lastEventAt = now;
      recordBusinessValidation(valid, "车辆快照不完整或身份冲突；保留此前可信的车辆信息");
      return;
    }
    const values = Array.isArray(payload) ? payload : [payload];
    let validCount = 0;
    let rejectedCount = 0;
    for (const value of values) {
      const typedEvent = rowEventType(value, envelopeType);
      if (!typedEvent) {
        diag("sse-filter",{},{reason:validRowFields(value) ? "invalid-event-type" : "invalid-field-type"});
        rejectedCount += 1;
        continue;
      }
      if (typedEvent === "carclose") {
        // Validate the close payload without claiming an actual departure.
        // The recorder above keeps the full frame. Existing screen/voice
        // 15-minute expiry remains responsible for silent removal.
        const rawClosure = value && typeof value === "object"
          ? parseActualDeparturePayload({ ...value, eventType: "closure-validation" }, "closure-validation", now, Infinity, Boolean(eventClock)) : null;
        const closure = rawClosure ? observeDeparture(rawClosure, now) : null;
        diag("sse-closure",closure||{},{reason:closure?"supplier-close":"invalid-closure",validationReason:closure?"":invalidRowReason(value,typedEvent,now)});
        if (closure) {
          validCount += 1;
          lastEventAt = now;
          applyClosure(closure, now);
        } else rejectedCount += 1;
        continue;
      }
      const rawDeparture = parseActualDeparturePayload(value, typedEvent, now, MAX_SNAPSHOT_DEPARTURE_AGE_MS, Boolean(eventClock));
      const actualDeparture = rawDeparture ? observeDeparture(rawDeparture, now) : null;
      if (actualDeparture) {
        validCount += 1;
        pruneClosureEvidence(now);
        if (typedEvent !== "carout" && isKnownClosure(actualDeparture)) {
          diag("sse-filter",actualDeparture,{reason:"known-closure"});
          lastEventAt = now;
          continue;
        }
        try { globalThis.B30StationScreen?.handleDeparture(actualDeparture); } catch { /* Screen is optional. */ }
        lastEventAt = now;
        sendDepartureCandidate(actualDeparture, now);
        continue;
      }
      const useReceiptClock = Boolean(eventClock) && typedEvent === "carin";
      const rawActive = parseActiveVehiclePayload(value, now, MAX_ACTIVE_AGE_MS, useReceiptClock);
      const active = rawActive ? (useReceiptClock ? observeArrival(rawActive, now) : rawActive) : null;
      if (!active) {
        // Well-formed historical rows outside display/history windows are
        // intentional temporal exclusions, not a broken supplier schema.
        const oldDeparture = parseActualDeparturePayload(value, typedEvent, now, Infinity);
        const oldActive = parseActiveVehiclePayload(value, now, Infinity);
        diag("sse-filter",oldDeparture||oldActive||{},{reason:oldDeparture||oldActive?"outside-temporal-window":"invalid-row",validationReason:oldDeparture||oldActive?"":invalidRowReason(value,typedEvent,now)});
        if (oldDeparture || oldActive) validCount += 1;
        else rejectedCount += 1;
        continue;
      }
      validCount += 1;
      lastEventAt = now;
      pruneSeen(now);
      if (now - runtimeEntryAt(active) >= MAX_ACTIVE_AGE_MS) {
        diag("sse-filter", active, { reason: "observed-visit-expired" });
        continue;
      }
      const previouslySeen = seenEvents.has(active.eventKey) || active.previouslyObserved === true;
      const liveEvent = typedEvent === "carin";
      // Acquisition is not delivery. Retry a previously observed live trip that
      // never durably reached the manager; its original clock and key are retained.
      const retryUnsettledLive = liveEvent && active.timingVersion === 198
        && active.timeBasis === "receipt" && active.previouslyObserved === true && active.deliverySettled !== true;
      // Only typed carin uses first-observation timing. Initial snapshots and
      // previously observed arrivals never gain a new announcement on replay.
      // Untyped legacy messages retain their original vendor-time freshness.
      const fresh = (!previouslySeen || retryUnsettledLive) && (liveEvent || now - runtimeEntryAt(active) <= MAX_EVENT_AGE_MS);
      const candidate = { ...active, eventType: typedEvent, liveEvent, diagnosticFrameId };
      if (candidate.timingVersion === 198 && Math.abs(candidate.sourceTimeDeltaMs) > FUTURE_TOLERANCE_MS) {
        diag("source-clock-warning", candidate, { reason: "source-time-differs; receipt-timing-used", timeSource: "receipt-not-verified-entry-time" });
      }
      diag("seen-fresh",candidate,{seen:previouslySeen,fresh,timeSource:candidate.timingVersion === 198 ? "first-observed-device-clock" : (liveEvent?"receipt-device-clock-uncalibrated":"vendor-entry-clock-uncalibrated")});
      let accepted;
      try { accepted = globalThis.B30StationScreen?.handleArrival(candidate, { fresh, suppressArrivalLabel: previouslySeen }); } catch { /* Screen is optional. */ }
      diag("model-action",candidate,{action:accepted?.action||"screen-unavailable",fresh});
      if (accepted?.reason === "conflicting_identity") {
        rejectedCount += 1;
        diag("sse-filter",candidate,{reason:"conflicting-identity"});
        continue;
      }
      seenEvents.set(candidate.eventKey, now);
      if (!fresh) {diag("sse-filter",candidate,{reason:previouslySeen?"seen":"not-fresh"});continue;}
      if (accepted && accepted.action !== "inserted" && !(retryUnsettledLive && accepted.action === "updated")) {
        diag("sse-filter",candidate,{reason:"model-action-"+accepted.action});continue;
      }
      sendArrivalCandidate(candidate);
    }
    recordBusinessValidation(validCount > 0 && rejectedCount === 0, "车辆事件含无效字段；未替换此前有效车辆信息");
  }

  function observeHeartbeat(now, mono = now) {
    if (lastHeartbeatMono !== null && mono > lastHeartbeatMono) {
      const elapsed = mono - lastHeartbeatMono;
      if (elapsed >= 1000) observedHeartbeatIntervals.push(elapsed);
      observedHeartbeatIntervals = observedHeartbeatIntervals.slice(-6);
      if (observedHeartbeatIntervals.length >= 2) {
        learnedIdleMs = Math.max(90000, Math.max(...observedHeartbeatIntervals) * 3 + 10000);
      }
    }
    lastHeartbeatAt = now;
    lastHeartbeatMono = mono;
  }

  function streamIdleLimit() {
    // No car events is NOT evidence of a failed connection. A watchdog is
    // only armed after observed keepalives, or explicit deployment policy.
    const configured = Number(globalThis.B30_SSE_POLICY?.streamIdleTimeoutMs);
    if (Number.isFinite(configured) && configured >= 60000) return configured;
    // Carry only the learned cadence across a reconnect. Computing a new
    // interval across the outage itself would incorrectly lengthen the guard.
    return learnedIdleMs;
  }

  const mono = () => globalThis.performance?.now?.() ?? Date.now();

  async function readStream(response) {
    if (!response.body) throw new Error("SSE响应没有可读数据流");
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let endedWithCR = false;
    let frameMono = mono(), unverifiedSince = frameMono;
    let lastReaderTick = frameMono;
    // After a suspension either a read or the delayed watchdog may run first.
    // A gap in BOTH is not a heartbeat interval. Discard only that interval;
    // never infer a disconnect, reset the learned guard, or replay a list here.
    const noteReaderTick = now => {
      const gap = now - lastReaderTick;
      lastReaderTick = now;
      if (gap < READER_GAP_MS) return;
      lastHeartbeatMono = null;
      diag("sse-link", {}, { reason: "reader-task-gap", frameId: "",
        idleMs: Math.round(gap), budgetMs: READER_GAP_MS });
    };
    let stalledError = null;
    // A number of feeds send the full list only when a stream opens. Allow
    // in-stream correction first. If none comes, close this reader and use
    // the existing single reconnect loop, never a second SSE subscription.
    let repairTimer = null;
    function syncRepair() {
      if (!needsActiveSnapshot) {
        if (repairTimer !== null) clearTimeout(repairTimer);
        repairTimer = null;
      } else if (repairTimer === null) {
        repairTimer = setTimeout(() => {
          if (stopped || paused || offline || !needsActiveSnapshot || stalledError) return;
          diag("snapshot",{},{reason:"snapshot-repair-reconnect",durationMs:snapshotRetryMs,complete:false});
          snapshotRetryMs = Math.min(90000, snapshotRetryMs * 3);
          stalledError = new Error("车辆名单仍不完整，正在重连获取完整名单");
          void reader.cancel().catch(() => {});
        }, snapshotRetryMs);
      }
    }
    syncRepair();
    const watchdog = setInterval(() => {
      const verified = businessState === "valid";
      const limit = verified ? streamIdleLimit() : FIRST_FRAME_TIMEOUT_MS;
      // Transport comments cannot validate a never-initialized or corrupt
      // vehicle feed. A valid empty snapshot, however, may stay idle. Use
      // monotonic time so correcting the PC clock is not a stream failure.
      const now = mono();
      noteReaderTick(now);
      const idle = now - (verified ? frameMono : unverifiedSince);
      if (repairTimer === null && limit && idle >= limit) {
        diag("sse-link", {}, { reason: verified ? "frame-stalled" : "data-unverified-timeout",
          frameId: "", idleMs: Math.round(idle), budgetMs: limit });
        stalledError = new Error(verified ? "SSE长时间未收到完整帧，正在重连" : "SSE长时间未收到有效车辆数据，正在重连");
        void reader.cancel().catch(() => {});
        return;
      }
      sendLiveStatus();
    }, STATUS_INTERVAL_MS);
    try {
      while (!stopped && !paused) {
        const { value, done } = await reader.read();
        if (stalledError) throw stalledError;
        if (done || stopped || paused) break;
        lastChunkAt = Date.now();
        let text = decoder.decode(value, { stream: true });
        if (!text) continue;
        // CR, LF and CRLF are all SSE line endings, including split CR/LF.
        if (endedWithCR && text[0] === "\n") text = text.slice(1);
        endedWithCR = text.endsWith("\r");
        const scanAt = Math.max(0, buffer.length - 1);
        buffer += text.replace(/\r\n?/g, "\n");
        let boundary = buffer.indexOf("\n\n", scanAt);
        while (boundary >= 0) {
          if (boundary > MAX_FRAME_BUFFER_CHARS) throw new Error("SSE单帧超过安全大小限制");
          const parsed = parseSseFrame(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf("\n\n");
          if (!parsed.heartbeat && !parsed.data) continue;
          lastFrameAt = Date.now();
          frameMono = mono();
          noteReaderTick(frameMono);
          if (parsed.heartbeat) observeHeartbeat(lastFrameAt, frameMono);
          if (parsed.data && !/^(?:ping|heartbeat|keepalive)$/i.test(parsed.eventType)) {
            const verified = businessState === "valid";
            handleData(parsed.eventType, parsed.data);
            syncRepair();
            if (verified && businessState !== "valid") unverifiedSince = frameMono;
          }
        }
        if (buffer.length > MAX_FRAME_BUFFER_CHARS) throw new Error("SSE单帧超过安全大小限制");
        sendLiveStatus();
      }
    } finally {
      clearInterval(watchdog);
      if (repairTimer !== null) clearTimeout(repairTimer);
      try { void reader.cancel().catch(() => {}); } catch { /* Network may already be gone. */ }
      try { reader.releaseLock(); } catch { /* Reader cleanup is best effort. */ }
    }
    throw new Error("SSE连接已结束");
  }

  function waitForRetry(delay) {
    return new Promise(resolve => {
      const finish = () => {
        if (resumeConnection !== finish) return;
        resumeConnection = null;
        clearTimeout(timer);
        resolve();
      };
      const timer = delay === null ? null : setTimeout(finish, delay);
      resumeConnection = finish;
    });
  }

  function wakeReader() {
    if (stopped || paused) return;
    if (resumeConnection) { resumeConnection(); return; }
    if (activeController && (!transportConnected || activeController.signal.aborted)) {
      retryImmediately = true;
      activeController.abort();
    }
  }

  async function connect() {
    const endpoint = new URL(SSE_PATH, location.origin).href;
    let retryMs = FIRST_RETRY_MS;
    while (!stopped) {
      if (paused) { await waitForRetry(null); continue; }
      // A browser offline hint is not conclusive for a local station network.
      // If no online event follows, let the single normal reader test its own
      // endpoint again. Do not poll after pagehide or spawn a
      // second connection. A positive signal still wakes the delay immediately.
      let missedOnline = false;
      if (offline) {
        const waitingSince = mono();
        await waitForRetry(FIRST_RETRY_MS);
        if (stopped || paused) continue;
        missedOnline = offline;
        offline = false;
        if (missedOnline) diag("sse-link", {}, { reason: "offline-retry", frameId: "",
          budgetMs: FIRST_RETRY_MS, idleMs: Math.max(0, Math.round(mono() - waitingSince)) });
      }
      connectionSession = `${readerSession}:${reconnectCount}`;
      const controller = activeController = new AbortController();
      transportConnected = false;
      businessState = "unverified";
      businessError = "";
      lastHeartbeatAt = 0;
      lastHeartbeatMono = null;
      observedHeartbeatIntervals = [];
      let handshakeTimer;
      try {
        sendStatus(reconnectCount ? "reconnecting" : "connecting",
          missedOnline ? "未收到网络恢复通知，正在重试车辆数据连接" : "");
        handshakeTimer = setTimeout(() => controller.abort(), HANDSHAKE_TIMEOUT_MS);
        const response = await fetch(endpoint, {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          mode: "same-origin",
          referrerPolicy: "origin",
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        clearTimeout(handshakeTimer);
        if (controller.signal.aborted || stopped || paused) throw new Error("SSE连接已取消");
        if (!response.ok) throw new Error(`SSE HTTP ${response.status}`);
        const contentType = String(response.headers.get("content-type") || "");
        if (!/^text\/event-stream(?:\s*;|$)/i.test(contentType.trim())) throw new Error(`SSE类型异常：${contentType || "未知"}`);
        retryMs = FIRST_RETRY_MS;
        transportConnected = true;
        lastChunkAt = Date.now();
        // HTTP 200 proves a transport, not a valid vehicle feed.
        sendLiveStatus();
        await readStream(response);
      } catch (error) {
        clearTimeout(handshakeTimer);
        transportConnected = false;
        controller.abort(); // Also close non-SSE/HTTP error bodies never handed to readStream.
        activeController = null;
        if (stopped) break;
        reconnectCount += 1;
        sendStatus("disconnected", offline ? "浏览器提示离线，稍后重试车辆数据连接"
          : paused ? "页面暂停，恢复后重连"
          : error?.name === "AbortError" ? "SSE连接建立超时，正在自动重连" : (error?.message || String(error)));
        const immediate = retryImmediately;
        retryImmediately = false;
        // Keep total timeout + retry below ten seconds during a black hole.
        // A refused connection uses a slower backoff to avoid hammering B30.
        if (!paused && !offline && !immediate) await waitForRetry(error?.name === "AbortError" ? FIRST_RETRY_MS : retryMs);
        retryMs = Math.min(MAX_RETRY_MS, Math.round(retryMs * 1.8));
      }
    }
  }

  window.addEventListener("offline", () => {
    if (stopped || offline) return;
    // Coalesce repeated notices from one transition, including notices after
    // a fast reconnect. Never delay the pending retry or mask stream errors.
    const now = mono();
    if (lastOfflineHintAt !== null && now >= lastOfflineHintAt && now - lastOfflineHintAt < MAX_RETRY_MS) return;
    lastOfflineHintAt = now;
    offline = true;
    diag("sse-link", {}, { reason: "browser-offline", frameId: "" });
    if (!paused) resumeConnection?.();
    activeController?.abort();
  });
  window.addEventListener("online", () => {
    if (stopped) return;
    if (lastOfflineHintAt !== null) diag("sse-link", {}, { reason: "browser-online", frameId: "" });
    lastOfflineHintAt = null;
    offline = false;
    wakeReader();
  });
  window.addEventListener("pagehide", () => {
    paused = true;
    activeController?.abort();
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    paused = false;
    wakeReader();
  });
  window.addEventListener("beforeunload", () => {
    stopped = true;
    activeController?.abort();
    resumeConnection?.();
  });

  void Promise.resolve(eventClock?.ready).then(() => restoreOutbox()).catch(() => {
    diag("delivery-storage-failed",{},{reason:"outbox-restore-unexpected"});
  }).finally(() => {
    outboxRestorePending = false;
    for (const entry of pendingDeliveries.values()) {
      if (entry.type !== "B30_VOICE_ARRIVAL_CANDIDATE") continue;
      clearTimeout(entry.timer);
      deliver(entry);
    }
  });
  void Promise.resolve(eventClock?.ready).then(() => connect());

  globalThis.B30SseReaderTest = {
    findZone,
    framePayloadValues,
    handleData,
    normalizePlate,
    parseSseFrame,
    parseTime,
    parseDeparturePayload,
    parseActualDeparturePayload,
    parseActiveVehiclePayload,
    parseVehiclePayload,
    resolveEventTime,
    snapshotPayload,
    observeHeartbeat,
    streamIdleLimit,
    readStream,
  };
})();
