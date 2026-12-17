(function (root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.B30ScreenModel = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MINUTE_MS = 60 * 1000;
  const BEIJING_OFFSET_MS = 8 * 60 * MINUTE_MS;
  const DEFAULT_ACTIVE_TIMEOUT_MS = 15 * MINUTE_MS;
  const DEFAULT_HISTORY_TTL_MS = 2 * 60 * MINUTE_MS;
  const FUTURE_TOLERANCE_MS = MINUTE_MS;
  const PLATE_PATTERN = /^[\u4e00-\u9fff][A-Z][A-Z0-9\u6302\u5b66\u8b66\u6e2f\u6fb3\u4f7f\u9886]{5,6}$/;

  const FIELD_NAMES = Object.freeze({
    recordId: [
      "ParkOrder_ID",
      "ParkOrder_Id",
      "ParkOrderId",
      "ParkOrder_OrderId",
      "ParkOrder_OrderID",
      "ParkOrder_RecordId",
      "ParkOrder_RecordID",
      "OrderId",
      "OrderID",
      "RecordID",
      "RecordId",
      "recordId",
      "VisitId",
      "visitId",
      "ID",
      "Id",
      "id",
    ],
    plate: [
      "ParkOrder_CarNo",
      "CarNo",
      "carNo",
      "PlateNo",
      "plateNo",
      "plate",
      "LicensePlate",
      "licensePlate",
      "VehicleNo",
      "vehicleNo",
    ],
    zone: [
      "ParkOrder_ParkAreaName",
      "ParkAreaName",
      "parkAreaName",
      "AreaName",
      "areaName",
      "ZoneName",
      "zoneName",
      "zone",
      "area",
      "partition",
    ],
    areaNo: [
      "ParkOrder_ParkAreaNo",
      "ParkAreaNo",
      "parkAreaNo",
      "AreaNo",
      "areaNo",
      "ZoneNo",
      "zoneNo",
    ],
    entryTime: [
      "ParkOrder_EnterTime",
      "EnterTime",
      "enterTime",
      "EntryTime",
      "entryTime",
      "entryAt",
      "entryTimestamp",
      "enteredAt",
      "ArrivalTime",
      "arrivalTime",
      "arrivalAt",
    ],
    departureTime: [
      "ParkOrder_ExitTime",
      "ParkOrder_LeaveTime",
      "ParkOrder_OutTime",
      "ParkOrder_DepartureTime",
      "ParkOrder_ParkOutTime",
      "ParkOrder_ActualOutTime",
      "ExitTime",
      "exitTime",
      "LeaveTime",
      "leaveTime",
      "OutTime",
      "outTime",
      "DepartureTime",
      "departureTime",
      "departureAt",
      "departureTimestamp",
      "departedAt",
      "exitAt",
    ],
    visitKey: ["visitKey", "key"],
    source: ["source", "Source"],
  });

  function firstValue(object, names) {
    if (!object || typeof object !== "object") return undefined;
    for (const name of names) {
      const value = object[name];
      if (value === undefined || value === null) continue;
      if (typeof value === "string" && !value.trim()) continue;
      return value;
    }
    return undefined;
  }

  function toText(value) {
    if (value === undefined || value === null) return "";
    const text = String(value);
    return typeof text.normalize === "function" ? text.normalize("NFKC").trim() : text.trim();
  }

  function normalizePlate(value) {
    return toText(value)
      .toUpperCase()
      .replace(/[\s\u00b7\u2022\u30fb\uff65._\-\u2013\u2014]/g, "");
  }

  function isValidPlate(value) {
    return PLATE_PATTERN.test(normalizePlate(value));
  }

  function normalizeZone(value) {
    const text = toText(value).toUpperCase();
    if (text === "A" || text === "B") return text;

    let match = text.match(/([AB])\s*\u533a/);
    if (match) return match[1];
    match = text.match(/(?:\u533a\u57df|\u5206\u533a)\s*[-:_]?\s*([AB])(?:\b|$)/);
    if (match) return match[1];
    match = text.match(/(?:ZONE|AREA)\s*[-:_]?\s*([AB])(?:\b|$)/);
    if (match) return match[1];
    match = text.match(/(?:^|[^A-Z0-9])([AB])(?:[^A-Z0-9]|$)/);
    return match ? match[1] : "";
  }

  function normalizeAreaNo(value) {
    return toText(value).toUpperCase().replace(/\s+/g, "");
  }

  function normalizeRecordId(value) {
    return toText(value);
  }

  function numberToEpoch(value) {
    if (!Number.isFinite(value)) return NaN;
    // B30 may expose either Unix seconds or JavaScript milliseconds.
    return Math.abs(value) < 100000000000 ? value * 1000 : value;
  }

  function localDateEpoch(match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4] || 0);
    const minute = Number(match[5] || 0);
    const second = Number(match[6] || 0);
    const millisecond = Number(String(match[7] || "").padEnd(3, "0").slice(0, 3) || 0);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
      return NaN;
    }

    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
    if (
      date.getUTCFullYear() !== year
      || date.getUTCMonth() !== month - 1
      || date.getUTCDate() !== day
      || date.getUTCHours() !== hour
      || date.getUTCMinutes() !== minute
      || date.getUTCSeconds() !== second
    ) {
      return NaN;
    }
    // Unzoned supplier dates are station-local Beijing timestamps, matching
    // the ledger. A different Windows timezone must not shift them eight hours.
    return date.getTime() - BEIJING_OFFSET_MS;
  }

  /**
   * Convert B30 time values to epoch milliseconds. Clock-only values are based
   * on `baseNow`; shortly after midnight, a 23:xx value is rolled back to the
   * previous calendar day instead of being treated as almost 24 hours ahead.
   */
  function parseTimestamp(value, baseNow) {
    const now = Number.isFinite(baseNow) ? baseNow : Date.now();
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : NaN;
    if (typeof value === "number") return numberToEpoch(value);

    const text = toText(value);
    if (!text) return NaN;
    if (/^-?\d+(?:\.\d+)?$/.test(text)) return numberToEpoch(Number(text));

    const dotNet = text.match(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/i);
    if (dotNet) return numberToEpoch(Number(dotNet[1]));

    const clock = text.match(/^(?:([01]?\d|2[0-3])):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/);
    if (clock) {
      const date = new Date(now + BEIJING_OFFSET_MS);
      date.setUTCHours(Number(clock[1]), Number(clock[2]), Number(clock[3] || 0), Number(String(clock[4] || "").padEnd(3, "0").slice(0, 3) || 0));
      let timestamp = date.getTime() - BEIJING_OFFSET_MS;
      if (timestamp - now > 12 * 60 * MINUTE_MS) {
        date.setUTCDate(date.getUTCDate() - 1);
        timestamp = date.getTime() - BEIJING_OFFSET_MS;
      }
      return timestamp;
    }

    // Date.parse is inconsistent for a space-separated local timestamp in
    // older Chromium builds, so parse that common B30 form explicitly.
    const localDate = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i);
    if (localDate) {
      // Date.parse silently rolls e.g. February 30 or hour 24 into the next
      // day when an ISO zone suffix is present. Validate the civil date first.
      const local = localDateEpoch(localDate), zone = localDate[8];
      if (!zone || !Number.isFinite(local)) return local;
      if (/^z$/i.test(zone)) return local + BEIJING_OFFSET_MS;
      const hours = Number(zone.slice(1, 3)), minutes = Number(zone.slice(-2));
      if (hours > 23 || minutes > 59) return NaN;
      return local + BEIJING_OFFSET_MS - (zone[0] === "-" ? -1 : 1) * (hours * 60 + minutes) * MINUTE_MS;
    }

    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function makeCompoundKey(plate, entryAt, areaNo) {
    if (!plate || !Number.isFinite(entryAt) || !areaNo) return null;
    return `visit:${plate}|${Math.trunc(entryAt)}|${areaNo}`;
  }

  function makeVisitKey(record, baseNow) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const recordId = normalizeRecordId(firstValue(record, FIELD_NAMES.recordId));
    if (recordId) return `id:${recordId}`;
    const explicitKey = toText(firstValue(record, FIELD_NAMES.visitKey));
    if (/^(?:id|visit):/.test(explicitKey)) return explicitKey;
    const plate = normalizePlate(firstValue(record, FIELD_NAMES.plate));
    const entryAt = parseTimestamp(firstValue(record, FIELD_NAMES.entryTime), baseNow);
    const areaNo = normalizeAreaNo(firstValue(record, FIELD_NAMES.areaNo));
    return makeCompoundKey(plate, entryAt, areaNo);
  }

  // Source timestamps remain immutable visit identity. Only the locally stamped
  // v198 observation clock may drive ordering and the operational lifetime.
  function timingFields(record) {
    if (record?.timingVersion !== 198
      || !["receipt", "snapshot-observed"].includes(record.timeBasis)) return {};
    const fields = {};
    for (const key of ["operationalEntryAt", "operationalDepartureAt", "firstReceivedAt"]) {
      if (Number.isFinite(record[key]) && record[key] > 0) fields[key] = record[key];
    }
    if (!Number.isFinite(fields.operationalEntryAt) && !Number.isFinite(fields.operationalDepartureAt)) return {};
    return { timingVersion: 198, timeBasis: record.timeBasis, ...fields,
      sourceChronologyUncertain: record.sourceChronologyUncertain === true };
  }

  function operationalEntry(record) {
    const timing = timingFields(record);
    return Number.isFinite(timing.operationalEntryAt) ? timing.operationalEntryAt : record?.entryAt;
  }

  function operationalDeparture(record) {
    const timing = timingFields(record);
    return Number.isFinite(timing.operationalDepartureAt) ? timing.operationalDepartureAt : record?.departureAt;
  }

  function mergeTiming(previous, next) {
    const old = timingFields(previous), fresh = timingFields(next);
    if (old.timingVersion !== 198) return fresh;
    if (fresh.timingVersion !== 198) return old;
    const merged = { ...old, ...fresh };
    for (const key of ["operationalEntryAt", "operationalDepartureAt", "firstReceivedAt"]) {
      const values = [old[key], fresh[key]].filter(Number.isFinite);
      if (values.length) merged[key] = Math.min(...values);
    }
    // A snapshot must not downgrade a previously observed live trip.
    merged.timeBasis = old.timeBasis === "receipt" || fresh.timeBasis === "receipt" ? "receipt" : "snapshot-observed";
    return merged;
  }

  function exactDepartureIdentity(departure, visit) {
    if (!visit || !departure.plate || departure.plate !== visit.plate) return false;
    if (departure.zone && visit.zone && departure.zone !== visit.zone) return false;
    if (departure.areaNo && visit.areaNo && departure.areaNo !== visit.areaNo) return false;
    if (departure.recordId && visit.recordId && departure.recordId !== visit.recordId) return false;
    if (Number.isFinite(departure.entryAt) && Number.isFinite(visit.entryAt) && departure.entryAt !== visit.entryAt) return false;
    if (departure.recordId && visit.recordId && departure.recordId === visit.recordId) return true;
    return Number.isFinite(departure.entryAt) && departure.entryAt === visit.entryAt
      && Boolean((departure.areaNo && departure.areaNo === visit.areaNo) || (departure.zone && departure.zone === visit.zone));
  }

  function conflictingArrival(visit, arrival) {
    // One supplier record ID cannot silently switch plate, trip or zone.
    // Missing fields may still be filled by a stronger observation.
    return Boolean(visit?.recordId && visit.recordId === arrival.recordId && (
      (visit.plate && visit.plate !== arrival.plate)
      || (visit.zone && visit.zone !== arrival.zone)
      || (visit.areaNo && arrival.areaNo && visit.areaNo !== arrival.areaNo)
      || (Number.isFinite(visit.entryAt) && visit.entryAt !== arrival.entryAt)
    ));
  }

  function allowsRollback(departure) {
    return timingFields(departure).timingVersion === 198
      && Number.isFinite(timingFields(departure).operationalDepartureAt)
      && departure.sourceChronologyUncertain === true && departure.eventType === "carout";
  }

  function normalizeArrival(record, baseNow) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const plate = normalizePlate(firstValue(record, FIELD_NAMES.plate));
    const zoneValue = firstValue(record, FIELD_NAMES.zone);
    const zone = normalizeZone(zoneValue);
    const areaNo = normalizeAreaNo(firstValue(record, FIELD_NAMES.areaNo));
    const entryValue = firstValue(record, FIELD_NAMES.entryTime);
    const entryAt = parseTimestamp(entryValue, baseNow);
    const explicitKey = toText(firstValue(record, FIELD_NAMES.visitKey));
    let recordId = normalizeRecordId(firstValue(record, FIELD_NAMES.recordId));
    if (!recordId && explicitKey.startsWith("id:") && explicitKey.length > 3) recordId = explicitKey.slice(3);
    const key = recordId
      ? `id:${recordId}`
      : (/^(?:id|visit):/.test(explicitKey) ? explicitKey : makeCompoundKey(plate, entryAt, areaNo));

    if (!isValidPlate(plate) || !zone || !Number.isFinite(entryAt) || !key) return null;
    return {
      key,
      recordId,
      plate,
      zone,
      zoneName: toText(zoneValue),
      areaNo,
      entryAt,
      entryTime: toText(entryValue),
      ...timingFields(record),
      source: toText(firstValue(record, FIELD_NAMES.source)) || "sse",
    };
  }

  function normalizeDeparture(record, baseNow) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    if (String(record.eventType || "").trim().toLowerCase() === "carclose") return null;
    const now = Number.isFinite(baseNow) ? baseNow : Date.now();
    const explicitKey = toText(firstValue(record, FIELD_NAMES.visitKey));
    let recordId = normalizeRecordId(firstValue(record, FIELD_NAMES.recordId));
    if (!recordId && explicitKey.startsWith("id:") && explicitKey.length > 3) recordId = explicitKey.slice(3);
    const plate = normalizePlate(firstValue(record, FIELD_NAMES.plate));
    const zoneValue = firstValue(record, FIELD_NAMES.zone);
    const zone = normalizeZone(zoneValue);
    const areaNo = normalizeAreaNo(firstValue(record, FIELD_NAMES.areaNo));
    const entryValue = firstValue(record, FIELD_NAMES.entryTime);
    const entryAt = entryValue === undefined ? NaN : parseTimestamp(entryValue, now);
    const departureValue = firstValue(record, FIELD_NAMES.departureTime);
    // Calling depart() is not proof of a physical exit. Only a payload carrying
    // a real exit timestamp may remove a vehicle or enter recentDepartures.
    if (departureValue === undefined) return null;
    const departureAt = parseTimestamp(departureValue, now);
    const key = recordId
      ? `id:${recordId}`
      : (/^(?:id|visit):/.test(explicitKey) ? explicitKey : makeCompoundKey(plate, entryAt, areaNo));

    if (!Number.isFinite(departureAt)) return null;
    if (entryValue !== undefined && !Number.isFinite(entryAt)) return null;
    if (Number.isFinite(entryAt) && departureAt < entryAt && !allowsRollback(record)) return null;
    if (!key && !isValidPlate(plate)) return null;
    if (plate && !isValidPlate(plate)) return null;
    return {
      key,
      recordId,
      plate,
      zone,
      zoneName: toText(zoneValue),
      areaNo,
      entryAt,
      entryTime: toText(entryValue),
      departureAt,
      departureTime: departureValue === undefined ? "" : toText(departureValue),
      eventType: String(record.eventType || "").trim().toLowerCase(),
      ...timingFields(record),
      source: toText(firstValue(record, FIELD_NAMES.source)) || "sse",
    };
  }

  function cloneVisit(visit) {
    if (!visit) return null;
    return {
      key: visit.key,
      ...timingFields(visit),
      recordId: visit.recordId || "",
      plate: visit.plate || "",
      zone: visit.zone || "",
      zoneName: visit.zoneName || "",
      areaNo: visit.areaNo || "",
      entryAt: Number.isFinite(visit.entryAt) ? visit.entryAt : null,
      entryTime: visit.entryTime || "",
      status: visit.status,
      baseline: Boolean(visit.baseline),
      source: visit.source || "sse",
      detectedAt: Number.isFinite(visit.detectedAt) ? visit.detectedAt : null,
      updatedAt: Number.isFinite(visit.updatedAt) ? visit.updatedAt : null,
      timedOutAt: Number.isFinite(visit.timedOutAt) ? visit.timedOutAt : null,
      departureAt: Number.isFinite(visit.departureAt) ? visit.departureAt : null,
      departureTime: visit.departureTime || "",
    };
  }

  function cloneDeparture(departure) {
    if (!departure) return null;
    return {
      eventKey: departure.eventKey,
      ...timingFields(departure),
      visitKey: departure.visitKey || "",
      recordId: departure.recordId || "",
      plate: departure.plate || "",
      zone: departure.zone || "",
      zoneName: departure.zoneName || "",
      areaNo: departure.areaNo || "",
      entryAt: Number.isFinite(departure.entryAt) ? departure.entryAt : null,
      entryTime: departure.entryTime || "",
      departureAt: departure.departureAt,
      departureTime: departure.departureTime || "",
      status: "departed_actual",
      eventType: departure.eventType || "",
      source: departure.source || "sse",
      recordedAt: departure.recordedAt,
    };
  }

  function finiteDuration(value, fallback, name) {
    if (value === Infinity) return Infinity;
    if (value === undefined) return fallback;
    if (!Number.isFinite(value) || value < 0) throw new TypeError(`${name} must be a non-negative finite number or Infinity`);
    return value;
  }

  function compareActive(left, right) {
    return operationalEntry(right) - operationalEntry(left) || left.key.localeCompare(right.key);
  }

  function compareDeparture(left, right) {
    return operationalDeparture(right) - operationalDeparture(left)
      || right.recordedAt - left.recordedAt
      || left.eventKey.localeCompare(right.eventKey);
  }

  class ScreenModel {
    constructor(options) {
      const config = options && typeof options === "object" ? options : {};
      this.activeTimeoutMs = finiteDuration(config.activeTimeoutMs, DEFAULT_ACTIVE_TIMEOUT_MS, "activeTimeoutMs");
      this.historyTtlMs = finiteDuration(config.historyTtlMs, DEFAULT_HISTORY_TTL_MS, "historyTtlMs");
      this._visits = new Map();
      this._recentDepartures = new Map();
    }

    _now(value) {
      return Number.isFinite(value) ? value : Date.now();
    }

    _fingerprint() {
      const visits = [];
      for (const visit of this._visits.values()) {
        visits.push(JSON.stringify({
          key: visit.key,
          ...timingFields(visit),
          canonicalKey: visit.canonicalKey || "",
          genericCutoff: Boolean(visit.genericCutoff),
          departureEventKey: visit.departureEventKey || "",
          recordId: visit.recordId || "",
          plate: visit.plate || "",
          zone: visit.zone || "",
          zoneName: visit.zoneName || "",
          areaNo: visit.areaNo || "",
          entryAt: Number.isFinite(visit.entryAt) ? visit.entryAt : null,
          entryTime: visit.entryTime || "",
          status: visit.status,
          baseline: Boolean(visit.baseline),
          source: visit.source || "",
          timedOutAt: Number.isFinite(visit.timedOutAt) ? visit.timedOutAt : null,
          departureAt: Number.isFinite(visit.departureAt) ? visit.departureAt : null,
          departureTime: visit.departureTime || "",
        }));
      }
      const departures = [];
      for (const value of this._recentDepartures.values()) {
        departures.push(JSON.stringify({
          eventKey: value.eventKey,
          ...timingFields(value),
          visitKey: value.visitKey || "",
          recordId: value.recordId || "",
          plate: value.plate || "",
          zone: value.zone || "",
          zoneName: value.zoneName || "",
          areaNo: value.areaNo || "",
          entryAt: Number.isFinite(value.entryAt) ? value.entryAt : null,
          entryTime: value.entryTime || "",
          departureAt: value.departureAt,
          departureTime: value.departureTime || "",
          source: value.source || "",
          recordedAt: value.recordedAt,
        }));
      }
      return `${visits.sort().join("\u0002")}\u0003${departures.sort().join("\u0002")}`;
    }

    _resolveCanonical(visit) {
      let current = visit || null;
      const seen = new Set();
      while (current?.canonicalKey && current.canonicalKey !== current.key && !seen.has(current.key)) {
        seen.add(current.key);
        const next = this._visits.get(current.canonicalKey);
        if (!next) break;
        current = next;
      }
      if (current?.recordId) {
        const byId = this._visits.get(`id:${current.recordId}`);
        if (byId) current = byId;
      }
      return current;
    }

    _canonicalRank(visit) {
      if (!visit) return 9;
      if (visit.key.startsWith("id:")) return 0;
      if (visit.recordId) return 1;
      if (visit.key.startsWith("visit:")) return 2;
      return 3;
    }

    _bestCanonical(visits) {
      const unique = new Map();
      for (const value of visits) {
        const resolved = this._resolveCanonical(value);
        if (resolved) unique.set(resolved.key, resolved);
      }
      return Array.from(unique.values()).sort((left, right) => (
        this._canonicalRank(left) - this._canonicalRank(right)
        || left.key.localeCompare(right.key)
      ))[0] || null;
    }

    _findEquivalent(arrival) {
      const matches = [];
      for (const rawVisit of this._visits.values()) {
        if (rawVisit.genericCutoff) continue;
        const visit = this._resolveCanonical(rawVisit);
        if (!visit) continue;
        if (visit.plate !== arrival.plate || visit.entryAt !== arrival.entryAt) continue;
        if (visit.recordId && arrival.recordId && visit.recordId !== arrival.recordId) continue;
        if (visit.areaNo && arrival.areaNo && visit.areaNo !== arrival.areaNo) continue;
        matches.push(visit);
      }
      return this._bestCanonical(matches);
    }

    _findAmbiguousDepartureTombstone(arrival) {
      for (const visit of this._visits.values()) {
        if (visit.status !== "departed_actual" || !visit.genericCutoff) continue;
        // An observation timestamp is not source chronology. Without exact
        // trip identity, a local exit receipt cannot block another arrival.
        if (timingFields(visit).timingVersion === 198) continue;
        if (!Number.isFinite(operationalDeparture(visit)) || operationalEntry(arrival) > operationalDeparture(visit)) continue;
        if (visit.plate !== arrival.plate) continue;
        if (visit.areaNo && arrival.areaNo && visit.areaNo !== arrival.areaNo) continue;
        if (visit.zone && arrival.zone && visit.zone !== arrival.zone) continue;
        return visit;
      }
      return null;
    }

    _enrichTerminal(terminal, arrival, now) {
      if (terminal.genericCutoff) {
        const knownCanonical = terminal.canonicalKey && this._visits.get(terminal.canonicalKey);
        if (knownCanonical && knownCanonical.key === arrival.key) {
          return this._enrichTerminal(knownCanonical, arrival, now);
        }
        if (knownCanonical) return terminal;

        const marker = { ...terminal, canonicalKey: arrival.key, updatedAt: now };
        this._visits.set(marker.key, marker);
        const enriched = {
          ...terminal,
          ...mergeTiming(terminal, arrival),
          key: arrival.key,
          canonicalKey: arrival.key,
          genericCutoff: false,
          recordId: arrival.recordId,
          plate: arrival.plate,
          zone: arrival.zone || terminal.zone,
          zoneName: arrival.zoneName || terminal.zoneName,
          areaNo: arrival.areaNo || terminal.areaNo,
          entryAt: arrival.entryAt,
          entryTime: arrival.entryTime,
          updatedAt: now,
        };
        this._visits.set(enriched.key, enriched);
        for (const [eventKey, departure] of this._recentDepartures) {
          if (departure.eventKey !== terminal.departureEventKey && departure.visitKey !== terminal.key) continue;
          this._recentDepartures.set(eventKey, {
            ...departure,
            visitKey: enriched.key,
            recordId: enriched.recordId,
            plate: enriched.plate,
            zone: enriched.zone,
            zoneName: enriched.zoneName,
            areaNo: enriched.areaNo,
            entryAt: enriched.entryAt,
            entryTime: enriched.entryTime,
          });
        }
        return enriched;
      }

      terminal = this._resolveCanonical(terminal) || terminal;
      const canonicalKey = arrival.recordId
        ? arrival.key
        : (terminal.recordId ? `id:${terminal.recordId}` : terminal.key);
      const merged = {
        ...terminal,
        ...mergeTiming(terminal, arrival),
        key: canonicalKey,
        canonicalKey,
        genericCutoff: false,
        recordId: terminal.recordId || arrival.recordId,
        plate: terminal.plate || arrival.plate,
        zone: terminal.zone || arrival.zone,
        zoneName: terminal.zoneName || arrival.zoneName,
        areaNo: terminal.areaNo || arrival.areaNo,
        entryAt: Number.isFinite(terminal.entryAt) ? terminal.entryAt : arrival.entryAt,
        entryTime: terminal.entryTime || arrival.entryTime,
        updatedAt: now,
      };
      if (terminal.key !== canonicalKey) {
        this._visits.set(terminal.key, { ...terminal, canonicalKey, updatedAt: now });
      }
      this._visits.set(canonicalKey, merged);
      if (arrival.key !== canonicalKey) this._visits.set(arrival.key, { ...merged, key: arrival.key, canonicalKey });

      for (const [eventKey, departure] of this._recentDepartures) {
        if (
          departure.eventKey !== terminal.departureEventKey
          && departure.visitKey !== terminal.key
          && departure.visitKey !== arrival.key
          && departure.visitKey !== canonicalKey
        ) continue;
        this._recentDepartures.set(eventKey, {
          ...departure,
          visitKey: canonicalKey,
          recordId: departure.recordId || arrival.recordId,
          plate: departure.plate || arrival.plate,
          zone: departure.zone || arrival.zone,
          zoneName: departure.zoneName || arrival.zoneName,
          areaNo: departure.areaNo || arrival.areaNo,
          entryAt: Number.isFinite(departure.entryAt) ? departure.entryAt : arrival.entryAt,
          entryTime: departure.entryTime || arrival.entryTime,
        });
      }
      return merged;
    }

    _upsert(record, now, baseline) {
      let arrival = normalizeArrival(record, now);
      if (!arrival) return { changed: false, action: "ignored", reason: "invalid_record", visit: null, removed: [] };
      if (operationalEntry(arrival) - now > FUTURE_TOLERANCE_MS) {
        return { changed: false, action: "ignored", reason: "future_record", visit: null, removed: [] };
      }

      const direct = this._visits.get(arrival.key);
      let existing = (direct ? this._resolveCanonical(direct) : null)
        || this._findEquivalent(arrival)
        || this._findAmbiguousDepartureTombstone(arrival);
      if (conflictingArrival(existing, arrival)) {
        return { changed: false, action: "ignored", reason: "conflicting_identity", visit: cloneVisit(existing), removed: [] };
      }
      if (existing && existing.status !== "active" && !(baseline && existing.status === "snapshot_stale")) {
        const before = this._fingerprint();
        const enriched = this._enrichTerminal(existing, arrival, now);
        return {
          changed: before !== this._fingerprint(),
          action: "ignored",
          reason: existing.status === "timed_out"
            ? "timed_out"
            : (existing.status === "superseded"
              ? "superseded_visit"
              : (existing.status === "snapshot_stale" ? "snapshot_stale" : "departure_tombstone")),
          visit: cloneVisit(enriched),
          removed: [],
        };
      }
      if (existing) arrival = { ...arrival, ...mergeTiming(existing, arrival) };
      if (baseline && timingFields(arrival).timeBasis === "snapshot-observed") {
        const live = [...this._visits.values()].find(visit => visit.status === "active"
          && visit.plate === arrival.plate && visit.key !== existing?.key
          && timingFields(visit).timeBasis === "receipt");
        if (live) return { changed: false, action: "ignored", reason: "baseline_conflicts_live_visit", visit: cloneVisit(live), removed: [] };
      }
      // Once a visit has a supplier record ID, a later tuple-only replay may
      // enrich it but must never downgrade its canonical primary key.
      if (existing?.recordId && !arrival.recordId) {
        arrival = { ...arrival, key: existing.key, recordId: existing.recordId };
      }

      if (!existing) {
        let latestKnown = null;
        for (const rawVisit of this._visits.values()) {
          if (rawVisit.genericCutoff) continue;
          const visit = this._resolveCanonical(rawVisit);
          if (!visit || visit.plate !== arrival.plate || !Number.isFinite(visit.entryAt)) continue;
          // An unmatched exit has a supplier entry time but no receipt of
          // that entry. Never compare this source timestamp with the new
          // local receipt when both clocks independently prove a later trip.
          if (!baseline && visit.status === "departed_actual" && visit.departureExplicit === true
            && visit.timingVersion === 198 && visit.timeBasis === "receipt" && !visit.sourceChronologyUncertain
            && !Number.isFinite(visit.operationalEntryAt) && Number.isFinite(visit.operationalDepartureAt)
            && arrival.timingVersion === 198 && arrival.timeBasis === "receipt"
            && arrival.operationalEntryAt >= visit.operationalDepartureAt
            && Number.isFinite(visit.departureAt) && visit.entryAt <= visit.departureAt
            && arrival.entryAt - visit.departureAt >= 1000
            && !visit.recordId && !arrival.recordId && (visit.zone || visit.areaNo)) continue;
          if (!latestKnown || operationalEntry(visit) > operationalEntry(latestKnown)) latestKnown = visit;
        }
        if (latestKnown && operationalEntry(latestKnown) > operationalEntry(arrival)) {
          this._visits.set(arrival.key, {
            ...arrival,
            canonicalKey: arrival.key,
            genericCutoff: false,
            status: "superseded",
            baseline: Boolean(baseline),
            detectedAt: now,
            updatedAt: now,
            timedOutAt: null,
            departureAt: null,
            departureTime: "",
            terminalAt: now,
          });
          return {
            changed: false,
            action: "ignored",
            reason: "older_visit",
            visit: cloneVisit(latestKnown),
            removed: [],
          };
        }
      }

      const removed = [];
      for (const [key, visit] of this._visits) {
        if (visit.status !== "active" || visit.plate !== arrival.plate) continue;
        if (existing && key === existing.key) continue;
        if (operationalEntry(visit) > operationalEntry(arrival)) {
          return {
            changed: false,
            action: "ignored",
            reason: "older_visit",
            visit: cloneVisit(visit),
            removed: [],
          };
        }
        this._visits.set(key, {
          ...visit,
          status: "superseded",
          updatedAt: now,
          terminalAt: now,
        });
        removed.push(cloneVisit(visit));
      }

      const expired = this.activeTimeoutMs !== Infinity && now - operationalEntry(arrival) >= this.activeTimeoutMs;
      const previousKey = existing ? existing.key : "";
      const previous = existing ? cloneVisit(existing) : null;
      if (existing && existing.key !== arrival.key) this._visits.delete(existing.key);

      const visit = {
        ...(existing || {}),
        ...arrival,
        key: arrival.key,
        canonicalKey: arrival.key,
        genericCutoff: false,
        status: expired ? "timed_out" : "active",
        baseline: Boolean(baseline) && existing?.baseline !== false,
        detectedAt: existing?.detectedAt || now,
        updatedAt: now,
        timedOutAt: expired ? (existing?.timedOutAt || now) : null,
        departureAt: null,
        departureTime: "",
      };
      this._visits.set(visit.key, visit);

      const changed = !previous
        || previousKey !== visit.key
        || previous.plate !== visit.plate
        || previous.zone !== visit.zone
        || previous.zoneName !== visit.zoneName
        || previous.areaNo !== visit.areaNo
        || previous.entryAt !== visit.entryAt
        || operationalEntry(previous) !== operationalEntry(visit)
        || previous.timeBasis !== visit.timeBasis
        || previous.status !== visit.status
        || previous.baseline !== visit.baseline
        || removed.length > 0;
      return {
        changed,
        action: expired ? "timed_out" : (previous ? "updated" : "inserted"),
        reason: expired ? "active_timeout" : "",
        visit: cloneVisit(visit),
        removed,
      };
    }

    _findDepartureVisit(departure) {
      if (departure.key && this._visits.has(departure.key)) {
        return this._resolveCanonical(this._visits.get(departure.key));
      }

      if (departure.plate && Number.isFinite(departure.entryAt)) {
        const exactMatches = [];
        for (const rawVisit of this._visits.values()) {
          if (rawVisit.genericCutoff) continue;
          const visit = this._resolveCanonical(rawVisit);
          if (!visit) continue;
          if (visit.plate !== departure.plate || visit.entryAt !== departure.entryAt) continue;
          if (departure.areaNo && visit.areaNo && departure.areaNo !== visit.areaNo) continue;
          if (departure.recordId && visit.recordId && departure.recordId !== visit.recordId) continue;
          exactMatches.push(visit);
        }
        const exact = this._bestCanonical(exactMatches);
        if (exact) return exact;
      }

      // A snapshot out row may omit ID and entry time. If this exact physical
      // exit was already tombstoned and later enriched by its arrival row,
      // resolve back to that tombstone instead of creating a second identity.
      if (departure.plate) {
        const departedMatches = [];
        for (const rawVisit of this._visits.values()) {
          const visit = this._resolveCanonical(rawVisit);
          if (!visit) continue;
          if (visit.status !== "departed_actual" || visit.plate !== departure.plate) continue;
          if (visit.departureAt !== departure.departureAt) continue;
          if (departure.areaNo && visit.areaNo && departure.areaNo !== visit.areaNo) continue;
          if (departure.zone && visit.zone && departure.zone !== visit.zone) continue;
          if (departure.recordId && visit.recordId && departure.recordId !== visit.recordId) continue;
          departedMatches.push(visit);
        }
        const departed = this._bestCanonical(departedMatches);
        if (departed) return departed;
      }

      if (!departure.plate) return null;
      // Clock-independent events require exact identity for cancellation;
      // a receipt timestamp never authorizes a plate-only match.
      if (timingFields(departure).timingVersion === 198) return null;
      const candidates = [];
      for (const rawVisit of this._visits.values()) {
        if (rawVisit.genericCutoff) continue;
        const visit = this._resolveCanonical(rawVisit);
        if (!visit) continue;
        if (visit.status !== "active" && visit.status !== "timed_out") continue;
        if (visit.plate !== departure.plate) continue;
        if (departure.areaNo && visit.areaNo && departure.areaNo !== visit.areaNo) continue;
        if (departure.zone && visit.zone && departure.zone !== visit.zone) continue;
        if (departure.recordId && visit.recordId && departure.recordId !== visit.recordId) continue;
        // An explicit entry time identifies one visit, never a later visit of
        // the same plate. Do not broaden a failed exact match into plate-only.
        if (Number.isFinite(departure.entryAt) && visit.entryAt !== departure.entryAt) continue;
        if (allowsRollback(departure) && !exactDepartureIdentity(departure, visit)) continue;
        if (visit.entryAt > departure.departureAt && !(allowsRollback(departure) && exactDepartureIdentity(departure, visit))) continue;
        candidates.push(visit);
      }
      const unique = new Map();
      for (const candidate of candidates) unique.set(candidate.key, candidate);
      const active = Array.from(unique.values()).filter((visit) => visit.status === "active");
      if (active.length === 1) return active[0];
      if (active.length > 1) return active.sort(compareActive)[0];
      const inactive = Array.from(unique.values());
      return inactive.length === 1 ? inactive[0] : null;
    }

    _departureEventKey(departure, visitKey) {
      if (visitKey) return `departure:${visitKey}`;
      return `departure:event:${departure.plate || "unknown"}|${Math.trunc(departure.departureAt)}|${departure.areaNo || ""}`;
    }

    _depart(record, now) {
      const departure = normalizeDeparture(record, now);
      if (!departure) {
        return { changed: false, action: "ignored", reason: "invalid_record", removed: false, departure: null };
      }
      if (operationalDeparture(departure) - now > FUTURE_TOLERANCE_MS) {
        return { changed: false, action: "ignored", reason: "future_record", removed: false, departure: null };
      }

      const keyedVisit = departure.key && this._visits.get(departure.key);
      if (keyedVisit && (
        (departure.plate && keyedVisit.plate && departure.plate !== keyedVisit.plate)
        || (departure.zone && keyedVisit.zone && departure.zone !== keyedVisit.zone)
        || (departure.areaNo && keyedVisit.areaNo && departure.areaNo !== keyedVisit.areaNo)
        || (Number.isFinite(departure.entryAt) && Number.isFinite(keyedVisit.entryAt) && departure.entryAt !== keyedVisit.entryAt)
      )) {
        return { changed: false, action: "ignored", reason: "conflicting_identity", removed: false, departure: null };
      }

      let matched = this._findDepartureVisit(departure);
      if (timingFields(departure).timingVersion === 198 && !exactDepartureIdentity(departure, matched)) {
        if (keyedVisit) return { changed: false, action: "ignored", reason: "imprecise_identity", removed: false, departure: null };
        matched = null;
        if (!departure.recordId && !(departure.plate && Number.isFinite(departure.entryAt) && (departure.areaNo || departure.zone))) {
          departure.key = null;
        }
      }
      if (allowsRollback(departure) && !exactDepartureIdentity(departure, matched)) {
        return { changed: false, action: "ignored", reason: "unverified_clock_rollback", removed: false, departure: null };
      }
      if (matched && Number.isFinite(matched.entryAt) && departure.departureAt < matched.entryAt
        && !(allowsRollback(departure) && exactDepartureIdentity(departure, matched))) {
        return { changed: false, action: "ignored", reason: "invalid_chronology", removed: false, departure: null };
      }
      const visitKey = departure.recordId
        ? `id:${departure.recordId}`
        : (matched?.recordId ? `id:${matched.recordId}` : (matched?.key || departure.key || ""));
      const eventKey = matched?.departureEventKey || this._departureEventKey(departure, visitKey);
      const wasActive = matched?.status === "active";
      const previousDeparture = this._recentDepartures.get(eventKey);
      const alreadyRecorded = Boolean(previousDeparture);
      const terminalAt = matched?.status === "departed_actual" && Number.isFinite(matched.terminalAt)
        ? matched.terminalAt
        : now;
      const genericCutoff = Boolean(matched?.genericCutoff) || (!matched && !departure.key);
      const terminal = {
        ...(matched || {}),
        ...mergeTiming(matched, departure),
        key: visitKey || `departure:${departure.plate || "unknown"}|${Math.trunc(departure.departureAt)}|${departure.areaNo || ""}`,
        canonicalKey: genericCutoff ? (matched?.canonicalKey || "") : (visitKey || ""),
        genericCutoff,
        recordId: departure.recordId || matched?.recordId || "",
        plate: departure.plate || matched?.plate || "",
        zone: departure.zone || matched?.zone || "",
        zoneName: departure.zoneName || matched?.zoneName || "",
        areaNo: departure.areaNo || matched?.areaNo || "",
        entryAt: Number.isFinite(departure.entryAt) ? departure.entryAt : matched?.entryAt,
        entryTime: departure.entryTime || matched?.entryTime || "",
        status: "departed_actual",
        baseline: matched?.baseline || false,
        source: departure.source || matched?.source || "sse",
        detectedAt: matched?.detectedAt || now,
        updatedAt: now,
        timedOutAt: matched?.timedOutAt || null,
        departureAt: departure.departureAt,
        departureTime: departure.departureTime,
        departureEventKey: eventKey,
        departureExplicit: departure.eventType === "carout" || matched?.departureExplicit === true,
        terminalAt,
      };
      if (matched && matched.key !== terminal.key) {
        this._visits.set(matched.key, {
          ...matched,
          status: "departed_actual",
          canonicalKey: terminal.key,
          genericCutoff: false,
          departureAt: terminal.departureAt,
          departureTime: terminal.departureTime,
          departureEventKey: eventKey,
          updatedAt: now,
          terminalAt,
        });
      }
      this._visits.set(terminal.key, terminal);
      for (const [key, marker] of this._visits) {
        if (!marker.genericCutoff || marker.canonicalKey !== terminal.key) continue;
        this._visits.set(key, {
          ...marker,
          departureAt: terminal.departureAt,
          departureTime: terminal.departureTime,
          departureEventKey: eventKey,
          updatedAt: now,
        });
      }

      const recent = {
        eventKey,
        ...timingFields(terminal),
        visitKey: terminal.key,
        recordId: terminal.recordId,
        plate: terminal.plate,
        zone: terminal.zone,
        zoneName: terminal.zoneName,
        areaNo: terminal.areaNo,
        entryAt: terminal.entryAt,
        entryTime: terminal.entryTime,
        departureAt: terminal.departureAt,
        departureTime: terminal.departureTime,
        status: "departed_actual",
        eventType: terminal.departureExplicit ? "carout" : departure.eventType,
        source: terminal.source,
        recordedAt: this._recentDepartures.get(eventKey)?.recordedAt || now,
      };
      this._recentDepartures.set(eventKey, recent);

      const departureChanged = !previousDeparture
        || previousDeparture.visitKey !== recent.visitKey
        || previousDeparture.recordId !== recent.recordId
        || previousDeparture.plate !== recent.plate
        || previousDeparture.zone !== recent.zone
        || previousDeparture.zoneName !== recent.zoneName
        || previousDeparture.areaNo !== recent.areaNo
        || previousDeparture.entryAt !== recent.entryAt
        || previousDeparture.entryTime !== recent.entryTime
        || previousDeparture.departureAt !== recent.departureAt
        || previousDeparture.departureTime !== recent.departureTime
        || previousDeparture.eventType !== recent.eventType;

      return {
        changed: wasActive || departureChanged,
        action: alreadyRecorded ? "duplicate_departure" : "departed_actual",
        reason: "",
        removed: wasActive,
        departure: cloneDeparture(recent),
      };
    }

    _prune(now) {
      if (this.historyTtlMs === Infinity) return 0;
      let count = 0;
      for (const [key, visit] of this._visits) {
        if (visit.status === "active") continue;
        const terminalAt = Number.isFinite(visit.terminalAt)
          ? visit.terminalAt
          : (Number.isFinite(visit.timedOutAt) ? visit.timedOutAt : visit.updatedAt);
        if (Number.isFinite(terminalAt) && now - terminalAt >= this.historyTtlMs) {
          this._visits.delete(key);
          count += 1;
        }
      }
      for (const [eventKey, departure] of this._recentDepartures) {
        if (now - departure.recordedAt >= this.historyTtlMs) {
          this._recentDepartures.delete(eventKey);
          count += 1;
        }
      }
      return count;
    }

    _sweep(now) {
      const timedOut = [];
      if (this.activeTimeoutMs !== Infinity) {
        for (const [key, visit] of this._visits) {
          if (visit.status !== "active" || now - operationalEntry(visit) < this.activeTimeoutMs) continue;
          const next = {
            ...visit,
            status: "timed_out",
            updatedAt: now,
            timedOutAt: now,
            terminalAt: now,
          };
          this._visits.set(key, next);
          timedOut.push(cloneVisit(next));
        }
      }
      const pruned = this._prune(now);
      return { changed: timedOut.length > 0 || pruned > 0, timedOut, pruned };
    }

    /** Rebuild from an SSE init payload (or directly from an inList array). */
    init(snapshot, nowValue) {
      const now = this._now(nowValue);
      const before = this._fingerprint();
      const arraySnapshot = Array.isArray(snapshot);
      const payload = arraySnapshot ? { inList: snapshot } : (snapshot || {});
      const hasOwn = (name) => Object.prototype.hasOwnProperty.call(payload, name);
      const inList = hasOwn("inList")
        ? payload.inList
        : (hasOwn("InList") ? payload.InList : (hasOwn("active") ? payload.active : payload.Active));
      const outList = hasOwn("outList")
        ? payload.outList
        : (hasOwn("OutList") ? payload.OutList : (hasOwn("departures") ? payload.departures : payload.Departures));
      const activePropertyPresent = arraySnapshot || ["inList", "InList", "active", "Active"].some(hasOwn);
      const departurePropertyPresent = ["outList", "OutList", "departures", "Departures"].some(hasOwn);
      const hasActiveList = payload.hasActiveList !== false
        && Array.isArray(inList)
        && (payload.hasActiveList === true || activePropertyPresent);
      const hasDepartureList = payload.hasDepartureList !== false
        && Array.isArray(outList)
        && (payload.hasDepartureList === true || departurePropertyPresent);
      const arrivals = hasActiveList && Array.isArray(inList) ? inList : [];
      const departures = hasDepartureList && Array.isArray(outList) ? outList : [];
      let invalidIn = (activePropertyPresent && !Array.isArray(inList) ? 1 : 0)
        + Math.max(0, Number(payload.activeRejectedCount) || 0);
      let invalidOut = (departurePropertyPresent && !Array.isArray(outList) ? 1 : 0)
        + Math.max(0, Number(payload.departureRejectedCount) || 0);
      let departuresAdded = 0;
      const previousActive = new Map();

      this._prune(now);
      for (const [key, visit] of this._visits) {
        if (visit.status !== "active") continue;
        previousActive.set(key, visit);
      }

      let preparedArrivals = [];
      const snapshotIds = new Map();
      const disputedIds = new Set();
      for (const record of arrivals) {
        let normalized = normalizeArrival(record, now);
        if (!normalized || operationalEntry(normalized) - now > FUTURE_TOLERANCE_MS) {
          invalidIn += 1;
          continue;
        }
        if (!normalized.recordId) {
          const previous = Array.from(previousActive.values()).find((visit) => (
            visit.recordId
            && visit.plate === normalized.plate
            && visit.entryAt === normalized.entryAt
            && (!visit.areaNo || !normalized.areaNo || visit.areaNo === normalized.areaNo)
          ));
          if (previous) normalized = { ...normalized, key: `id:${previous.recordId}`, recordId: previous.recordId };
        }
        const previous = previousActive.get(normalized.key) || this._findEquivalent(normalized);
        if (conflictingArrival(snapshotIds.get(normalized.key), normalized)) disputedIds.add(normalized.key);
        if (conflictingArrival(previous, normalized)
          || disputedIds.has(normalized.key)
          || conflictingArrival(this._visits.get(normalized.key), normalized)) {
          // An inconsistent list is not authoritative for removing other rows.
          invalidIn += 1;
          continue;
        }
        if (normalized.recordId) snapshotIds.set(normalized.key, normalized);
        if (previous) normalized = { ...normalized, ...mergeTiming(previous, normalized) };
        preparedArrivals.push(normalized);
      }

      // An outList row wins if a reconnect snapshot briefly contains the same
      // visit in both lists. Processing departures first creates the tombstone.
      for (const record of departures) {
        const result = this._depart(record, now);
        if (result.reason === "invalid_record") invalidOut += 1;
        else if (result.action === "departed_actual") departuresAdded += 1;
      }

      // Rows received together have no reliable encounter order. If a plate
      // still occupies both zones after exact exits, never choose by list
      // position. Keep the existing trusted visit and merge unrelated rows.
      const zones = new Map(), disputedPlates = new Set();
      for (const arrival of preparedArrivals) {
        if (disputedIds.has(arrival.key)) continue;
        const known = this._visits.get(arrival.key);
        if (known && known.status !== "active" && known.status !== "snapshot_stale") continue;
        const zone = zones.get(arrival.plate);
        if (zone && zone !== arrival.zone) disputedPlates.add(arrival.plate);
        else zones.set(arrival.plate, arrival.zone);
      }
      if (disputedIds.size || disputedPlates.size) {
        const count = preparedArrivals.length;
        preparedArrivals = preparedArrivals.filter(v => !disputedIds.has(v.key) && !disputedPlates.has(v.plate));
        invalidIn += count - preparedArrivals.length;
      }

      // A syntactically valid [] is authoritative. A list that lost rows in
      // parsing is not: merge good rows, retain unseen trusted visits, and let
      // the normal 15-minute sweep expire them without inventing departures.
      const uncertainBaselineConflict = preparedArrivals.some(arrival =>
        timingFields(arrival).timeBasis === "snapshot-observed" && [...previousActive.values()].some(visit =>
          timingFields(visit).timeBasis === "receipt" && visit.plate === arrival.plate
          && visit.key !== arrival.key && !(visit.entryAt === arrival.entryAt
            && (!visit.areaNo || !arrival.areaNo || visit.areaNo === arrival.areaNo)
            && (!visit.recordId || !arrival.recordId || visit.recordId === arrival.recordId))));
      const activeComplete = hasActiveList && payload.activeComplete !== false && invalidIn === 0 && !uncertainBaselineConflict;
      if (activeComplete) {
        for (const [key, visit] of this._visits) {
          if (visit.status !== "active") continue;
          const included = preparedArrivals.some((arrival) => (
            arrival.key === visit.key
            || (
              arrival.plate === visit.plate
              && arrival.entryAt === visit.entryAt
              && (!arrival.areaNo || !visit.areaNo || arrival.areaNo === visit.areaNo)
              && (!arrival.recordId || !visit.recordId || arrival.recordId === visit.recordId)
            )
          ));
          if (included) {
            this._visits.delete(key);
          } else if (timingFields(visit).timeBasis === "receipt" && preparedArrivals.some(arrival =>
            arrival.plate === visit.plate && timingFields(arrival).timeBasis === "snapshot-observed")) {
            // An unknown-age baseline is weaker than a positively observed live
            // trip. Do not replace that trip using a historical source clock.
            continue;
          } else {
            this._visits.set(key, {
              ...visit,
              status: "snapshot_stale",
              updatedAt: now,
              terminalAt: now,
            });
          }
        }
      }

      let rebuilt = 0;
      let timedOut = 0;
      for (const normalized of preparedArrivals) {
        const result = this._upsert(normalized, now, true);
        if (result.reason === "invalid_record") invalidIn += 1;
        else if (result.action === "timed_out") timedOut += 1;
        else if (result.action === "inserted" || result.action === "updated") rebuilt += 1;
      }
      const maintenance = this._sweep(now);
      timedOut += maintenance.timedOut.length;

      // A repeated init frame is a rebuild, not a new observation. Preserve
      // bookkeeping timestamps when the canonical row itself did not change.
      for (const [key, visit] of this._visits) {
        if (visit.status !== "active") continue;
        const previous = previousActive.get(key);
        if (
          !previous
          || previous.plate !== visit.plate
          || previous.zone !== visit.zone
          || previous.zoneName !== visit.zoneName
          || previous.areaNo !== visit.areaNo
          || previous.entryAt !== visit.entryAt
          || previous.entryTime !== visit.entryTime
          || previous.source !== visit.source
        ) {
          continue;
        }
        this._visits.set(key, {
          ...visit,
          detectedAt: previous.detectedAt,
          updatedAt: previous.updatedAt,
        });
      }

      const active = this.getActive();
      return {
        changed: before !== this._fingerprint(),
        rebuilt,
        timedOut,
        departuresAdded,
        invalidIn,
        invalidOut,
        identityConflict: disputedIds.size > 0 || disputedPlates.size > 0,
        activeComplete,
        mergeOnly: hasActiveList && !activeComplete,
        activeCounts: { A: active.A.length, B: active.B.length },
      };
    }

    upsert(record, nowValue) {
      const now = this._now(nowValue);
      const maintenance = this._sweep(now);
      const result = this._upsert(record, now, false);
      return { ...result, maintenance };
    }

    depart(record, nowValue) {
      const now = this._now(nowValue);
      const maintenance = this._sweep(now);
      const result = this._depart(record, now);
      return { ...result, maintenance };
    }

    correctClosure(record, nowValue) {
      const now = this._now(nowValue);
      const closure = normalizeDeparture({ ...record, eventType: "closure-validation" }, now);
      if (!closure || !closure.plate || !Number.isFinite(closure.entryAt) || !(closure.zone || closure.areaNo)) {
        return { changed: false, corrected: 0 };
      }
      const matches = departure => departure.plate === closure.plate
        && (!Number.isFinite(departure.entryAt) || departure.entryAt === closure.entryAt)
        && departure.departureAt === closure.departureAt
        && ((closure.zone && departure.zone === closure.zone) || (closure.areaNo && departure.areaNo === closure.areaNo))
        && !(closure.zone && departure.zone && closure.zone !== departure.zone)
        && !(closure.areaNo && departure.areaNo && closure.areaNo !== departure.areaNo)
        && !(closure.recordId && departure.recordId && closure.recordId !== departure.recordId);
      const correctedKeys = new Set();
      for (const [key, departure] of this._recentDepartures) {
        if (departure.eventType === "carout" || !matches(departure)) continue;
        const visit = this._visits.get(departure.visitKey);
        if (this._resolveCanonical(visit)?.departureExplicit) continue;
        this._recentDepartures.delete(key);
        correctedKeys.add(key);
      }
      for (const [key, visit] of this._visits) {
        if (!correctedKeys.has(visit.departureEventKey) || visit.departureExplicit
          || this._resolveCanonical(visit)?.departureExplicit || !matches(visit)) continue;
        // Correct the false history now; only a later complete active baseline
        // may put the visit back on screen. No arrival or speech is synthesized.
        this._visits.set(key, { ...visit, status: "snapshot_stale", baseline: true,
          genericCutoff: false, departureAt: null, departureTime: "", departureEventKey: "",
          departureExplicit: false, updatedAt: now, terminalAt: now });
      }
      this._sweep(now);
      return { changed: correctedKeys.size > 0, corrected: correctedKeys.size };
    }

    sweep(nowValue) {
      return this._sweep(this._now(nowValue));
    }

    getActive(zoneValue, { encounterOrder = false } = {}) {
      const grouped = { A: [], B: [] };
      for (const visit of this._visits.values()) {
        if (visit.status !== "active" || !grouped[visit.zone]) continue;
        grouped[visit.zone].push(cloneVisit(visit));
      }
      // Passenger rows establish their own first-receipt order. All existing
      // model consumers (including voice) keep the original operational order.
      if (!encounterOrder) {
        grouped.A.sort(compareActive);
        grouped.B.sort(compareActive);
      }

      if (zoneValue === undefined || zoneValue === null || zoneValue === "") return grouped;
      const zone = normalizeZone(zoneValue);
      return zone ? grouped[zone] : [];
    }

    getRecentDepartures(limitValue) {
      const limit = limitValue === undefined
        ? Infinity
        : Math.max(0, Math.trunc(Number(limitValue) || 0));
      return Array.from(this._recentDepartures.values())
        .sort(compareDeparture)
        .slice(0, limit)
        .map(cloneDeparture);
    }

    getState() {
      const active = this.getActive();
      return {
        active,
        recentDepartures: this.getRecentDepartures(),
        counts: {
          A: active.A.length,
          B: active.B.length,
          recentDepartures: this._recentDepartures.size,
        },
      };
    }
  }

  function createScreenModel(options) {
    return new ScreenModel(options);
  }

  return Object.freeze({
    DEFAULT_ACTIVE_TIMEOUT_MS,
    DEFAULT_HISTORY_TTL_MS,
    ScreenModel,
    createScreenModel,
    isValidPlate,
    makeVisitKey,
    normalizeAreaNo,
    normalizeArrival,
    normalizeDeparture,
    normalizePlate,
    normalizeZone,
    parseTimestamp,
  });
});
