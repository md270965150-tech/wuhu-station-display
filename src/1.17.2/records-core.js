/* Independent, event-sourced vehicle ledger. Never imports public display state. */
(function (root) {
  'use strict';
  const DAY = 86400000, TZ = 28800000;
  const DEFAULTS = Object.freeze({ enabled: true, exportMinutes: 5, retentionDays: 90, longStayMinutes: 120 });
  // Keep malformed timestamps out of date-based keys and exported filenames.
  // Date.parse alone silently accepts nonexistent dates such as February 30.
  const from = Date.parse('0000-01-01T00:00:00Z') - TZ, until = Date.UTC(10000,0,1) - TZ;
  const localIso = t => Number.isFinite(t) && t >= from && t < until ? new Date(t + TZ).toISOString() : '';
  const day = t => localIso(t).slice(0, 10);
  const stamp = t => localIso(t).slice(0, 19).replace('T', ' ');
  function midnight(d) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return NaN;
    const t = Date.parse(`${d}T00:00:00+08:00`);
    return day(t) === d ? t : NaN;
  }
  function settings(v = {}) {
    const pick = (key, min, max) => Number.isFinite(Number(v[key])) ? Math.min(max, Math.max(min, Math.round(Number(v[key])))) : DEFAULTS[key];
    return { enabled: v.enabled !== false, exportMinutes: pick('exportMinutes', 1, 60), retentionDays: pick('retentionDays', 0, 3650), longStayMinutes: pick('longStayMinutes', 16, 10080) };
  }
  function canonical(v) {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
    return JSON.stringify(v) ?? 'null';
  }
  const plate = v => String(v ?? '').normalize('NFKC').toUpperCase().replace(/[·•\s_-]/g, '');
  const validPlate = v => /^[\u4e00-\u9fff][A-Z][A-Z0-9挂学警港澳使领]{5,6}$/.test(v);
  const malformedField = Symbol('invalid-vehicle-field');
  function wireText(v,k) {
    if(v==null)return '';
    if(typeof v==='string'&&!/[\uD800-\uDFFF]/u.test(v))return v.trim();
    if(Number.isSafeInteger(v)||Number.isFinite(v)&&Math.abs(v)<=Number.MAX_SAFE_INTEGER&&/(?:time|date|at|timestamp|时间)$/i.test(k))return String(v);
    throw malformedField;
  }
  function field(o, names, re) {
    for (const k of names) {const text=wireText(o[k],k);if(text)return text;}
    if (re) for (const k of Object.keys(o)) if (re.test(k)) {
      // 与 SSE 一致：厂商布尔状态 IsExit:false 不是离场时间。
      if (o[k]===false && /(?:Exit|Leave|Departure|Depart|ParkOut|ActualOut)$/i.test(k)) continue;
      const text=wireText(o[k],k);if(text)return text;
    }
    return '';
  }
  function time(raw) {
    if (raw == null || raw === '') return null;
    const s = String(raw).trim();
    if (/^\d{10}(?:\.\d+)?$/.test(s) || /^\d{13}$/.test(s)) return Number(s) * (/^\d{13}$/.test(s) ? 1 : 1000);
    // Do not invent a date or seconds for clock-only/minute-only data.
    const m = s.match(/^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?$/i);
    if (!m || +m[4] > 23 || +m[5] > 59 || +m[6] > 59) return null;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    const check = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (check.toISOString().slice(0, 10) !== date) return null;
    const t = Date.parse(`${date}T${m[4]}:${m[5]}:${m[6]}${m[7] ? m[7].slice(0, 4) : ''}${m[8] || '+08:00'}`);
    return Number.isFinite(t) ? t : null;
  }
  function zone(v) { const s = String(v || '').trim().toUpperCase(); return /^[AB]$/.test(s) ? s : (s.match(/([AB])\s*区|(?:ZONE|AREA)\s*[-:_]?\s*([AB])(?:\b|$)/)?.slice(1).find(Boolean) || ''); }
  function normalize(raw, hint, receivedAt, source, vendorEventType = '') {
    try{return normalizeRow(raw,hint,receivedAt,source,vendorEventType);}
    catch(e){
      if(e!==malformedField)throw e;
      // The frame is stored verbatim. Isolate only this row, with no ID or
      // time that could close or validate a different, otherwise sound trip.
      const bad=normalizeRow({},'unknown',receivedAt,'malformed','');
      bad.issues=['车辆字段类型或编码异常，未参与入离场配对'];
      bad.invalidFieldDay=bad.receivedDay;
      return bad;
    }
  }
  function normalizeRow(raw, hint, receivedAt, source, vendorEventType) {
    const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const knownTypes=['carin','carout','carclose'], bodyType=wireText(o.eventType,'eventType').toLowerCase();
    const typeConflict=knownTypes.includes(vendorEventType)&&knownTypes.includes(bodyType)&&vendorEventType!==bodyType;
    if(!knownTypes.includes(vendorEventType)&&knownTypes.includes(bodyType))vendorEventType=bodyType;
    const p = plate(field(o, ['ParkOrder_CarNo', 'CarNo', 'PlateNo', 'plate']));
    const entryRaw = field(o, ['ParkOrder_EnterTime', 'EnterTime', 'entryTime']);
    const exitRaw = field(o, ['ParkOrder_ExitTime','ParkOrder_LeaveTime','ParkOrder_OutTime','ParkOrder_DepartureTime','ParkOrder_ParkOutTime','ParkOrder_ActualOutTime','ExitTime','exitTime','LeaveTime','leaveTime','OutTime','outTime','DepartureTime','departureTime','departureAt','departureTimestamp','departedAt','exitAt'], /(?:Exit|Leave|Departure|Depart|ParkOut|ActualOut)(?:Time|Date)?$|(?:离场|出场).*时间/i);
    const entryAt = time(entryRaw), exitAt = time(exitRaw);
    const areaRaw = field(o, ['ParkOrder_ParkAreaName','ParkAreaName','AreaName','zone']);
    const areaNo = field(o, ['ParkOrder_ParkAreaNo','ParkAreaNo','AreaNo']);
    const z = zone(areaRaw) || zone(areaNo);
    const kind = vendorEventType === 'carclose' ? 'close' : vendorEventType === 'carout' ? 'exit' : vendorEventType === 'carin' ? 'entry' : exitRaw || hint === 'exit' ? 'exit' : hint === 'entry' || entryRaw ? 'entry' : 'unknown';
    const recordId = field(o, ['ParkOrder_Id','ParkOrder_ID','ParkOrder_RecordId','ParkOrder_RecordID','ParkOrder_OrderId','ParkOrder_OrderID','RecordId','RecordID','OrderId','OrderID','Id','ID'], /(?:^|_)(?:Record|Order)?ID$/i);
    const inGate = field(o, ['ParkOrder_InPasswayName','InPasswayName','ParkOrder_InPasswayNo','InPasswayNo','EnterChannel'], /(?:In|Enter)(?:Passway|Channel)(?:Name|No|Code)?$/i);
    const outGate = field(o, ['ParkOrder_OutPasswayName','OutPasswayName','ParkOrder_OutPasswayNo','OutPasswayNo','ExitChannel'], /(?:Out|Exit)(?:Passway|Channel)(?:Name|No|Code)?$/i);
    const issues = [];
    if(typeConflict)issues.push('SSE事件类型与正文事件类型冲突');
    if(vendorEventType==='carin'&&exitRaw)issues.push('入场事件带有离场时间，事件类型与字段冲突');
    if (!validPlate(p)) issues.push('车牌缺失或格式无法识别');
    if (kind === 'unknown') issues.push('无法识别事件类型');
    if (kind === 'entry' && !z) issues.push('入场区域无法识别');
    if (kind === 'entry' && entryAt === null || entryRaw && entryAt === null) issues.push('入场时间缺失、无日期/秒或格式异常');
    if ((kind === 'exit' || kind === 'close') && exitAt === null) issues.push(kind === 'close' ? '厂家关闭时间缺失或格式异常' : '离场时间缺失、无日期/秒或格式异常');
    if (entryAt !== null && exitAt !== null && exitAt < entryAt) issues.push('离场早于入场');
    if ([entryAt,exitAt].some(t => t !== null && t > receivedAt + 60000)) issues.push('厂家时间晚于接收时间超过1分钟');
    return { plate: p, zone: z, areaRaw, areaNo, kind, recordId, entryRaw, exitRaw, entryAt, exitAt, inGate, outGate, issues, receivedAt, receivedDay: day(receivedAt), source, vendorEventType };
  }
  function parseFrame(frame) {
    let payload;
    try { payload = JSON.parse(frame.data); } catch { return [normalize({}, 'unknown', frame.receivedAt, 'malformed')]; }
    const vendorEventType = String(frame.eventType || 'message').trim().toLowerCase();
    const result = [], push = (v, hint, source) => result.push(normalize(v, hint, frame.receivedAt, source, vendorEventType));
    if(['carin','carout','carclose'].includes(vendorEventType)&&payload&&typeof payload==='object'&&!Array.isArray(payload)&&
      ['inList','InList','outList','OutList'].some(k=>k in payload)){
      const invalid=normalize(payload,'unknown',frame.receivedAt,'malformed',vendorEventType);
      invalid.issues.push('单车事件含列表快照，事件封装冲突');return [invalid];
    }
    if (payload && !Array.isArray(payload) && typeof payload === 'object' && ['inList','InList','outList','OutList'].some(k => k in payload)) {
      for (const [keys, hint] of [[['inList','InList'],'entry'],[['outList','OutList'],'exit']]) {
        const k = keys.find(k => k in payload);
        if (!k) continue;
        if (!Array.isArray(payload[k])) push({}, 'unknown', 'malformed-snapshot');
        else payload[k].forEach(v => push(v, hint, 'snapshot'));
      }
    } else {
      const hint = /^(exit|out|leave|departure)$/i.test(frame.eventType || '') ? 'exit' : '';
      (Array.isArray(payload) ? payload : [payload]).forEach(v => push(v, hint, 'event'));
    }
    return result;
  }
  function eventIdentity(e) {
    // Receipt time, wrapper (snapshot/live) and replay position are not identities.
    const { receivedAt, receivedDay, source, issues, observationIssues, observationFrameKeys, key, frameKey, vendorEventType, confirmationReceivedAt, confirmationFrameKey, ...fields } = e;
    return canonical(fields);
  }
  const goodEntry = e => e.kind === 'entry' && validPlate(e.plate) && !!e.zone && e.entryAt !== null;
  // A reconnect snapshot cannot establish continuity before collection began.
  function coveredBetween(coverage, start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return false;
    if ((coverage.losses || []).some(g => g.start <= end && g.end >= start)) return false;
    const live = new Set(Object.values(coverage.sessions || {})
      .filter(s => s.connected && s.at <= end && end - s.at <= 60000).map(s => s.runId));
    const runs = (coverage.runs || []).map(r => ({ start:r.start, end:live.has(r.id) ? Math.max(r.end,end) : r.end }))
      .sort((a,b) => a.start-b.start);
    let cursor = start, found = false;
    for (const r of runs) {
      if (r.end < cursor) continue;
      if (r.start > cursor) break;
      found = true; cursor = Math.max(cursor,r.end);
      if (cursor >= end) return true;
    }
    return found && cursor >= end;
  }
  function derive(events, options = {}) {
    const groups = new Map();
    for (const e of events) { if (!groups.has(e.plate)) groups.set(e.plate,[]); groups.get(e.plate).push(e); }
    if (groups.size > 1) return [...groups.values()].flatMap(group => derive(group, options));
    // A list observation of a known carclose does not turn closure into a
    // physical exit. Apply this with all evidence, independent of receipt order.
    const closures = events.filter(e => e.kind === 'close' || e.vendorEventType === 'carclose');
    const effective = events.map(e => (e.vendorEventType === 'carclose' ||
      (e.source === 'snapshot' && e.kind === 'exit' && closures.some(c => c.plate === e.plate && c.zone === e.zone &&
        c.exitAt !== null && c.exitAt === e.exitAt && (!e.entryRaw || e.entryAt === c.entryAt) &&
        (!e.recordId || !c.recordId || e.recordId === c.recordId)))) ? {...e,kind:'close'} : e);
    const sorted = effective.sort((a,b) => a.receivedAt - b.receivedAt || a.key.localeCompare(b.key));
    const visits = [];
    const create = (e, observed) => ({ id: `visit:${e.key}`, plate: e.plate, day: day(e.entryAt ?? e.exitAt ?? e.receivedAt), zone: e.zone,
      recordId: e.recordId, entryAt: e.entryAt, exitAt: null, inGate: e.inGate, outGate: '', entryReceivedAt: observed ? e.receivedAt : null,
      exitReceivedAt: null, firstReceivedAt: e.receivedAt, observed, issues: [...e.issues], eventKeys: [e.key], source: e.source,
      note: observed && e.source === 'snapshot' ? '首次从厂家快照采集；不代表采集覆盖此前时段' : '', suppliedExitAt: null, entryRaw: e.entryRaw, exitRaw: '',
      closureAt:null, closureReceivedAt:null, closureRaw:'', vendorEventTypes:e.vendorEventType ? [e.vendorEventType] : [], entryConflict:false });
    const addType = (v,e) => { if(e.vendorEventType && !v.vendorEventTypes.includes(e.vendorEventType))v.vendorEventTypes.push(e.vendorEventType); };
    function addOrphan(v) {
      const prior = v.exitAt !== null && visits.find(o => !o.observed && o.exitAt === v.exitAt && o.entryAt === v.entryAt && o.zone === v.zone && (!o.recordId || !v.recordId || o.recordId === v.recordId));
      if (!prior) { visits.push(v); return; }
      prior.eventKeys.push(...v.eventKeys); prior.issues.push(...v.issues); prior.recordId ||= v.recordId; prior.outGate ||= v.outGate;
      prior.exitReceivedAt = Math.min(prior.exitReceivedAt ?? Infinity, v.exitReceivedAt ?? Infinity);
      if (v.pairingDiagnostics) prior.pairingDiagnostics = [...(prior.pairingDiagnostics || []), ...v.pairingDiagnostics];
      if (v.note && !prior.note.includes(v.note)) prior.note = [prior.note, v.note].filter(Boolean).join('；');
    }
    const tuple = (v,e) => e.entryAt !== null && !!e.zone && v.entryAt === e.entryAt && v.zone === e.zone;
    for (const e of sorted.filter(e => e.kind !== 'exit' && e.kind !== 'close')) {
      let same = e.recordId ? visits.filter(v => v.recordId === e.recordId) : [];
      if (!same.length && goodEntry(e)) same = visits.filter(v => tuple(v,e) && (!v.recordId || !e.recordId || v.recordId === e.recordId));
      if (same.length === 1) {
        const v = same[0]; v.eventKeys.push(e.key); addType(v,e);
        if (v.entryAt !== e.entryAt || v.zone !== e.zone) v.issues.push('同一厂家记录ID的入场时间或区域冲突');
        v.issues.push(...e.issues); v.recordId ||= e.recordId; v.inGate ||= e.inGate;
        // When the same trip was first discovered from a list snapshot and a
        // later individual SSE event confirms it, expose the stronger entry
        // evidence without deleting the original snapshot event.
        if (e.source === 'event' && v.source !== 'event') v.source = 'event';
      } else visits.push(create(e, goodEntry(e)));
    }
    // Different IDs at exactly the same plate/time/zone cannot be adjudicated from a replay.
    for (const v of visits) if (visits.some(o => o !== v && v.entryAt !== null && o.entryAt === v.entryAt && o.zone === v.zone)) v.issues.push('同一车牌同时存在多个入场身份，需核实');
    // Vendor time, not receipt order, determines which trip an exit can close.
    for (const e of sorted.filter(e => e.kind === 'exit').sort((a,b) =>
      (a.exitAt ?? a.receivedAt) - (b.exitAt ?? b.receivedAt) || a.receivedAt-b.receivedAt || a.key.localeCompare(b.key))) {
      let candidates = e.recordId ? visits.filter(v => v.observed && v.recordId === e.recordId) : [];
      if (!candidates.length && e.entryAt !== null) candidates = visits.filter(v => v.observed && tuple(v,e) && (!e.recordId || !v.recordId || v.recordId === e.recordId));
      let continuousMatch = false;
      let pairingDiagnostic = null;
      if (!candidates.length && !e.recordId && !e.entryRaw && e.exitAt !== null && e.zone && !e.issues.length) {
        const possible = visits.filter(v => v.observed && v.entryReceivedAt !== null && v.zone === e.zone &&
          !v.issues.length && (v.exitAt === null || v.exitAt === e.exitAt) && v.entryAt <= e.exitAt &&
          v.entryReceivedAt <= e.exitAt + 1000 && v.entryReceivedAt <= e.receivedAt);
        if (possible.length === 1 && coveredBetween(options.coverage || {}, possible[0].entryReceivedAt, e.receivedAt)) {
          candidates = possible; continuousMatch = true;
        } else {
          pairingDiagnostic = { eventKey:e.key, code:possible.length === 1 ? 'coverage-unconfirmed' : possible.length > 1 ? 'multiple-candidates' : 'no-eligible-entry',
            candidateVisitIds:possible.map(v => v.id), checkedFrom:possible.length === 1 ? possible[0].entryReceivedAt : null, checkedThrough:e.receivedAt };
        }
      }
      if (candidates.length !== 1) {
        // Complete supplier exit rows provide entry evidence in their own
        // right. Missing timestamps are never synthesized from receipt time.
        if (!candidates.length && validPlate(e.plate) && e.zone && e.entryAt !== null &&
          e.exitAt !== null && e.exitAt >= e.entryAt && !e.issues.length) {
          const complete = create(e, true);
          complete.entryReceivedAt = null;
          complete.entryEvidence = 'exit-record';
          complete.matchMethod = 'supplier-complete';
          complete.exitAt = e.exitAt; complete.suppliedExitAt = e.exitAt;
          complete.exitRaw = e.exitRaw; complete.outGate = e.outGate; complete.exitReceivedAt = e.receivedAt;
          complete.note = '厂家离场记录自带完整入/出场时间；未独立采集入场，次数按该凭据统计';
          visits.push(complete); continue;
        }
        const orphan = create(e, false); orphan.exitAt = e.exitAt; orphan.suppliedExitAt = e.exitAt; orphan.exitRaw = e.exitRaw; orphan.outGate = e.outGate; orphan.exitReceivedAt = e.receivedAt;
        orphan.note = candidates.length > 1 ? '离场存在多个候选趟次，未强行配对' : '未收到可可靠对应的入场事件；离场携带的入场时间仅作原始凭据';
        if (pairingDiagnostic) {
          orphan.pairingDiagnostics = [pairingDiagnostic];
          orphan.note = pairingDiagnostic.code === 'coverage-unconfirmed'
            ? '已有同牌同区入场，但从入场接收到离场接收期间未确认连续采集，未配对'
            : pairingDiagnostic.code === 'multiple-candidates'
              ? '已有多个同牌同区候选入场，无法唯一匹配，未强行配对'
              : '未找到满足分区、时间及身份条件的入场凭据，未配对';
        }
        if (candidates.length > 1) orphan.issues.push('离场匹配不唯一');
        addOrphan(orphan); continue;
      }
      const v = candidates[0];
      const conflict = e.entryRaw && e.entryAt !== v.entryAt || e.zone && e.zone !== v.zone || e.exitAt !== null && e.exitAt < v.entryAt;
      if (conflict || e.issues.length) {
        const orphan = create(e, false); orphan.exitAt = e.exitAt; orphan.exitReceivedAt = e.receivedAt; orphan.outGate = e.outGate; orphan.exitRaw = e.exitRaw;
        orphan.issues.push('离场凭据与入场不一致，未配对'); addOrphan(orphan); continue;
      }
      v.eventKeys.push(e.key); addType(v,e); v.exitReceivedAt = Math.min(v.exitReceivedAt ?? Infinity, e.receivedAt); v.outGate ||= e.outGate; v.exitRaw ||= e.exitRaw;
      if (continuousMatch) {
        v.matchMethod = 'continuous-unique';
        const note = '无厂家ID的离场按同牌同区唯一未闭合入场配对；期间采集连续，使用厂家真实出入时间';
        if (!v.note.includes(note)) v.note = [v.note,note].filter(Boolean).join('；');
      } else v.matchMethod ||= e.recordId ? 'supplier-id' : 'entry-time-zone';
      if (v.suppliedExitAt !== null && v.suppliedExitAt !== e.exitAt) { v.issues.push('同一趟次收到多个不同离场时间'); v.exitAt = null; }
      else if (!v.issues.includes('同一趟次收到多个不同离场时间')) v.exitAt = e.exitAt;
      v.suppliedExitAt ??= e.exitAt;
    }
    // Closure is evidence of a manufacturer state change, NOT evidence of a
    // vehicle crossing the exit. Preserve it separately even after real carout.
    for (const e of sorted.filter(e => e.kind === 'close').sort((a,b)=>Number(!a.entryRaw)-Number(!b.entryRaw)||(a.exitAt ?? a.receivedAt)-(b.exitAt ?? b.receivedAt))) {
      let candidates = e.recordId ? visits.filter(v=>v.observed && v.recordId===e.recordId) : [];
      if(!candidates.length && e.entryAt!==null)candidates=visits.filter(v=>v.observed && tuple(v,e) && (!e.recordId || !v.recordId || e.recordId===v.recordId));
      if(!candidates.length && !e.entryRaw && e.exitAt!==null)candidates=visits.filter(v=>v.zone===e.zone && v.closureAt===e.exitAt);
      let v=candidates.length===1?candidates[0]:null;
      if(!v){
        v=create(e,validPlate(e.plate)&&!!e.zone&&e.entryAt!==null&&!e.issues.length);
        v.entryReceivedAt=null;v.entryEvidence='closure-record';visits.push(v);
        if(candidates.length>1)v.issues.push('厂家关闭匹配不唯一');
      }
      if((e.entryRaw && e.entryAt!==v.entryAt)||(e.zone&&e.zone!==v.zone))v.issues.push('厂家关闭凭据与入场不一致');
      if(v.closureAt!==null&&v.closureAt!==e.exitAt)v.issues.push('同一趟次收到多个不同厂家关闭时间');
      v.closureAt ??= e.exitAt;v.closureRaw ||= e.exitRaw;
      v.closureReceivedAt=Math.min(v.closureReceivedAt??Infinity,e.receivedAt);
      if(!v.eventKeys.includes(e.key))v.eventKeys.push(e.key);addType(v,e);v.issues.push(...e.issues);
      const note='厂家carclose关闭记录；不据此认定实际离场，不计入已完成停留统计';
      if(!v.note.includes(note))v.note=[v.note,note].filter(Boolean).join('；');
    }
    // Different timestamps can be repeated recognition of one trip. Keep all
    // evidence, flag ambiguous episodes, and resolve only when actual exit
    // evidence proves the earlier episode ended before the later entry.
    const observed=visits.filter(v=>v.observed&&v.entryAt!==null).sort((a,b)=>a.entryAt-b.entryAt);
    for(let i=0;i<observed.length;i++)for(let j=i+1;j<observed.length;j++){
      const a=observed[i],b=observed[j], boundary=a.exitAt??a.closureAt;
      if(boundary!==null&&boundary<=b.entryAt)continue;
      a.entryConflict=true;b.entryConflict=true;
      const issue='同牌前次入场尚未结束又收到新入场，趟次待核实';
      a.issues.push(issue);b.issues.push(issue);
    }
    for (const v of visits) {
      if (v.observed && visits.some(o => o !== v && o.observed && v.entryAt === o.entryAt && v.zone === o.zone)) {
        v.issues.push('同一车牌同时存在多个入场身份，需核实');
      }
      v.issues = [...new Set(v.issues)];
    }
    // An exact repeated observation of an ALREADY CLOSED, independently
    // evidenced trip is not an unknown trip needing continuity-based pairing.
    // Reconcile after all exits/conflicts so delayed complete evidence works
    // too. Keep raw events/frames and original entry/exit receipt times intact.
    const byKey = new Map(sorted.map(e => [e.key, e])), absorbed = new Set();
    for (const orphan of visits) {
      if (orphan.observed || orphan.issues.length || orphan.entryAt !== null || orphan.exitAt === null) continue;
      const observations = orphan.eventKeys.map(key => byKey.get(key));
      if (!observations.length || !observations.every(e => e && e.kind === 'exit' && e.source === 'snapshot' &&
        !e.recordId && !e.entryRaw && !e.issues.length && e.zone && validPlate(e.plate) &&
        e.exitAt === orphan.exitAt && e.zone === orphan.zone && e.plate === orphan.plate)) continue;
      const closed = visits.filter(v => v.observed && v.plate === orphan.plate && v.zone === orphan.zone && v.exitAt === orphan.exitAt);
      if (closed.length !== 1) continue;
      const target = closed[0];
      if (target.issues.length || !Number.isFinite(target.entryAt) || target.entryAt > target.exitAt || target.suppliedExitAt !== target.exitAt) continue;
      const evidence = target.eventKeys.map(key => byKey.get(key)).filter(Boolean);
      const strong = evidence.some(e => e.kind === 'exit' && !e.issues.length && e.plate === target.plate &&
        e.zone === target.zone && e.exitAt === target.exitAt && (e.entryAt === target.entryAt || (e.recordId && e.recordId === target.recordId)));
      if (!strong) continue;
      // Explicit conflicting supplier area/channel data is not discarded.
      if (observations.some(e => evidence.some(proof => (e.areaNo && proof.areaNo && e.areaNo !== proof.areaNo) ||
        (e.outGate && proof.kind === 'exit' && proof.outGate && e.outGate !== proof.outGate)))) continue;
      target.eventKeys = [...new Set([...target.eventKeys, ...orphan.eventKeys])];
      target.vendorEventTypes = [...new Set([...target.vendorEventTypes,...orphan.vendorEventTypes])];
      target.duplicateExitObservations = [...(target.duplicateExitObservations || []), ...observations.map(e => ({
        eventKey:e.key, receivedAt:e.receivedAt, method:'completed-exit-replay'
      }))];
      const note = '同牌同区同一厂家离场时刻的快照重复观察已归并；原始事件保留，不新增趟次';
      if (!target.note.includes(note)) target.note = [target.note, note].filter(Boolean).join('；');
      absorbed.add(orphan.id);
    }
    for (const v of visits) {
      // A contradictory replay is diagnostic evidence, not a reason to
      // discard an earlier valid observation of the same supplier event.
      v.observationIssues = [...new Set(v.eventKeys.flatMap(key => byKey.get(key)?.observationIssues || []))];
      if (v.observationIssues.length) v.note = [v.note, '重复观察诊断（保留有效凭据）：' + v.observationIssues.join('；')].filter(Boolean).join('；');
    }
    return visits.filter(v => !absorbed.has(v.id));
  }
  const reportStatus = report => canonical(report.rows.map(v => [v.id,v.status]));
  function report(visits, date, now, config = DEFAULTS, coverage = {}) {
    const rows = visits.filter(v => v.day === date).map(v => ({ ...v, issues: [...v.issues] })).sort((a,b) => (a.entryAt ?? a.exitAt ?? a.firstReceivedAt) - (b.entryAt ?? b.exitAt ?? b.firstReceivedAt) || a.id.localeCompare(b.id));
    const counts = new Map(), zones = new Map(), dayZoneOrdinals = { A:0, B:0 }, hours = Array.from({length:24}, (_,hour)=>({hour,total:0,A:0,B:0})), stays = [];
    for (const v of rows) {
      v.ordinal = null; v.zoneOrdinal = null; v.aDayOrdinal = null; v.bDayOrdinal = null; v.minutes = null;
      if (v.observed) {
        counts.set(v.plate, (counts.get(v.plate)||0)+1); v.ordinal = counts.get(v.plate);
        const k = `${v.plate}|${v.zone}`; zones.set(k,(zones.get(k)||0)+1); v.zoneOrdinal = zones.get(k);
        if (v.zone === 'A' || v.zone === 'B') {
          dayZoneOrdinals[v.zone] += 1;
          if (v.zone === 'A') v.aDayOrdinal = dayZoneOrdinals.A;
          else v.bDayOrdinal = dayZoneOrdinals.B;
        }
        const h = new Date(v.entryAt + TZ).getUTCHours(); hours[h].total++; if (v.zone === 'A' || v.zone === 'B') hours[h][v.zone]++;
      }
      const reliable = v.observed && !v.issues.length && v.exitAt !== null && v.entryAt !== null && v.exitAt >= v.entryAt;
      if (reliable) { v.minutes = (v.exitAt-v.entryAt)/60000; stays.push(v.minutes); }
      v.status = v.issues.length ? '事件异常' : reliable ? '已离场' : v.closureAt != null ? '厂家关闭待核实' : !v.observed ? '缺少入场记录' : now-v.entryAt >= config.longStayMinutes*60000 ? '长时间未收到离场' : '在场';
    }
    stays.sort((a,b)=>a-b);
    return { date, generatedAt: now, rows, hours, coverage, config, summary: {
      entries: rows.filter(v=>v.observed).length, vehicles: counts.size, A: rows.filter(v=>v.observed&&v.zone==='A').length, B: rows.filter(v=>v.observed&&v.zone==='B').length,
      completed: stays.length, mean: stays.length ? stays.reduce((a,b)=>a+b,0)/stays.length : null,
      median: stays.length ? (stays[Math.floor((stays.length-1)/2)]+stays[Math.floor(stays.length/2)])/2 : null,
      repeatVehicles: [...counts.values()].filter(n=>n>1).length, anomalies: rows.filter(v=>['事件异常','缺少入场记录','长时间未收到离场'].includes(v.status)).length,
      inPark: rows.filter(v=>['在场','长时间未收到离场'].includes(v.status)).length,
      vendorClosed:rows.filter(v=>v.status==='厂家关闭待核实').length,
      entryConflicts:rows.filter(v=>v.entryConflict).length
    }};
  }
  function coverageFor(date, coverage, now) {
    const start = midnight(date), end = Math.min(start + DAY, now), first = coverage.startedAt ?? now;
    const liveRuns = new Set(Object.values(coverage.sessions||{}).filter(s=>s.connected && s.at<=now && now-s.at<=60000).map(s=>s.runId));
    const runs = (coverage.runs||[]).map(r=>({start:Math.max(start,r.start),end:Math.min(end,liveRuns.has(r.id)?Math.max(r.end,now):r.end)})).filter(r=>r.end>r.start).sort((a,b)=>a.start-b.start);
    const merged=[];
    for(const r of runs) { const prev=merged.at(-1); if(prev&&r.start<=prev.end) prev.end=Math.max(prev.end,r.end); else merged.push({...r}); }
    const gaps=[]; let cursor=start;
    for(const r of merged) { if(r.start>cursor) gaps.push({start:cursor,end:r.start,reason:r.start<=first?'尚未开始采集':'未确认连续接收（断线、关闭或暂停）'}); cursor=Math.max(cursor,r.end); }
    if(cursor<end) gaps.push({start:cursor,end,reason:cursor<first?'尚未开始采集':'未确认连续接收（断线、关闭或暂停）'});
    for(const loss of coverage.losses||[])if(loss.start<end&&loss.end>start)gaps.push({start:Math.max(start,loss.start),end:Math.min(end,loss.end),reason:loss.reason});
    gaps.sort((a,b)=>a.start-b.start);
    return { startedAt:first, coveredThrough:end, gaps, complete:gaps.length===0, lastReceivedAt:coverage.lastReceivedAt||null,
      note:'次数仅指当天被采集到的入场。连接记录只证明采集链路状态；没有厂家历史补发承诺，不能保证补回关机/断网期间的数据。' };
  }
  const api = { DAY,TZ,DEFAULTS,day,stamp,midnight,settings,canonical,plate,validPlate,time,zone,parseFrame,eventIdentity,derive,report,reportStatus,coverageFor,coveredBetween };
  if(typeof module==='object'&&module.exports) module.exports=api; root.B30RecordsCore=api;
})(globalThis);
