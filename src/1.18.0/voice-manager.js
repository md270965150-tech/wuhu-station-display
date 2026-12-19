(() => {
  "use strict";

  function diag(stage, candidate = {}, details = {}) {
    try { recordVoiceProgress(stage,candidate,details); } catch {}
    try { globalThis.B30Diagnostic?.emit({stage,...candidate,source:'voice-manager',candidateSource:candidate?.source,
      frameId:candidate?.diagnosticFrameId||'',queueLength:announcementQueue.length,activeCount:activeCampaignCount,screenEnabled,announcementsPaused,
      pagesA:pagesForZone('A'),pagesB:pagesForZone('B'),settings:currentVoiceSettings||{},...details}); } catch {}
  }
  // Production installs voice-state-store.js before this manager. Legacy
  // standalone harnesses use the original atomic chrome.storage interface.
  const voiceState = globalThis.B30VoiceStateStore || chrome.storage.local;
  const SETTINGS_KEY = "b30VoiceAnnouncementSettings";
  const SCREEN_SETTINGS_KEY = "b30StationScreenSettingsV1";
  const LOG_KEY = "b30VoiceAnnouncementLogs";
  const HOLD_KEY = { A:"b30VoiceWithdrawnA1160", B:"b30VoiceWithdrawnB1160" };
  const withdrawn = { A:null, B:null }, pageStops = { A:false, B:false };
  const pendingHolds = new Map();
  let holdWriter = null;
  const JOURNAL_KEY = "b30VoiceTaskJournalV190";
  // Full checkpoints retain the historical array and the task identity/turn.
  // An older reader sees guarded, unresolved work as uncertain, never as a
  // license to replay. A matching v1.12 grant ledger enables precise restore.
  const JOURNAL_GRANTS_KEY = "b30VoiceTaskGrantsV1120";
  const grantEpoch = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  let grantSeq = 0, committedCheckpoint = 0, grantGeneration = "", checkpointRounds = new Map(), diskGrants = new Set();
  const recoverablePhase = s => ["pending","repeat-ready","preparing"].includes(s);
  const DURABLE_TIMEOUT_MS = 2200;
  // Only grant extra time after observing an actual slow COMMIT. Absence
  // of a reply alone must never trigger a longer queue-wide timeout.
  let slowCommitUntil = 0, slowCommitBudget = DURABLE_TIMEOUT_MS, slowWriteMs = 0;
  let activeJournalWrite = null, openReservationBatch = null;
  const lateAdmissionDelays = new WeakMap(), admissionOwners = new Map();
  const MAX_PERMIT_MS = 9000, MAX_RESERVE_MS = 4600; // SSE response budget is 5 s.
  const SLOW_COMMIT_MS = 900, MAX_PAIR_WAIT_MS = 1800, IDLE_PAIR_WAIT_MS = 260;
  const MANIFEST_TIMEOUT_MS = 2500;
  const WORKER_STARTED_AT = Date.now();
  const DEDUPE_KEY = "b30VoiceAnnouncementDedupe";
  const RECENT_VISITS_KEY = "b30VoiceRecentVisitsV196";
  const STORAGE_QUEUE_LIMIT = 128;
  const PREPARATION_RETRY_DELAYS = [750, 1800, 4000, 8000];
  const DEPARTURES_KEY = "b30VoiceDepartureHistory";
  const CORRECTIONS_KEY = "b30VoiceInferredDepartureCorrectionsV190";
  const DIAGNOSTIC_KEY = "b30VoiceAnnouncementDiagnostic";
  const SSE_DIAGNOSTIC_KEY = "b30VoiceSseDiagnostic";
  const DYNAMIC_CACHE_STATS_KEY = "b30VoiceDynamicCacheStats";
  const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";
  const PLAYER_RECOVERY_DELAYS = [1000, 2000, 2500, 2500];
  const OFFSCREEN_CONTROL_TIMEOUT_MS = 1200;
  const OFFSCREEN_COMMAND_TIMEOUT_MS = 25 * 1000;
  const OFFSCREEN_API_TIMEOUT_MS = 3000;
  // AUDIO_PLAYBACK can be reaped at ~30 s. Leave time for one cold
  // preparation, the durable permit and the first scheduled audio samples.
  const OFFSCREEN_QUIET_RENEW_MS = 19000;
  // A running Web Audio clock does not imply browser-observed output.
  // Reserve up to 15s for dispatch, durable permission and the sentence
  // ONLY on a non-output sink or following a narrowly observed reclaim.
  const RECLAIM_HORIZON_MS = 15000;
  let reclaimWatchUntil=0;
  function playerSample(r) {
    return r?.instanceId && Number.isFinite(r.playerAgeMs) && r.playerAgeMs>=0
      ? {id:r.instanceId,born:evidenceNow()-r.playerAgeMs,silentSink:r.silentSink===true} : null;
  }
  // Extra grant time is borrowed from the idle headroom, not appended
  // beyond the browser deadline. Normal disk / output keep their thresholds.
  function grantOverhead(now) {
    return now<slowCommitUntil ? Math.max(0, slowCommitBudget-DURABLE_TIMEOUT_MS) : 0;
  }
  function reclaimRisk(sample) {
    const now=evidenceNow();
    return sample && (sample.silentSink || now<reclaimWatchUntil)
      && now-sample.born>=RECLAIM_HORIZON_MS-grantOverhead(now);
  }
  const PLATE_MANIFEST_PATH = "audio/xiaoxiao/plates-a-v2/manifest.json";
  const LOG_LIMIT = 80;
  const DEDUPE_TTL_MS = 2 * 60 * 60 * 1000;
  // 同一在场趟次可能被SSE重放、页面列表或厂家更换记录ID再次报告。
  // 在15分钟展示生命周期内按车牌+分区只建立一次语音活动；如已收到
  // 与新入场相符的真实离场事件，candidateClearlyFollowsRecentDeparture
  // 仍允许车辆立即再次入场并播报。
  const PLATE_ZONE_COOLDOWN_MS = 15 * 60 * 1000;
  const SYSTEM_TTS_TIMEOUT_MS = 20 * 1000;
  const DIAGNOSTIC_TIMEOUT_MS = 30 * 1000;
  const ANNOUNCEMENT_ROUNDS = 5;
  const MAX_ANNOUNCEMENT_ROUNDS = 10;
  const VISIT_LIFETIME_MS = 15 * 60 * 1000;
  const ROUND_GAPS_MS = [8 * 1000, 13 * 1000, 13 * 1000, 13 * 1000];
  const MAX_ACTIVE_CAMPAIGNS_PER_ZONE = 32;
  const DEPARTURE_FADE_OUT_MS = 450;
  const RECENT_DEPARTURE_TTL_MS = DEDUPE_TTL_MS;
  const DEPARTURE_HISTORY_LIMIT = 5000;
  const PLAYBACK_TOMBSTONE_TTL_MS = 5 * 60 * 1000;
  const PROVINCES = "京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼";

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    repeatCount: ANNOUNCEMENT_ROUNDS,
    repeatCountA: ANNOUNCEMENT_ROUNDS,
    repeatCountB: 0,
    minPagesA: 1,
    maxPagesB: 2,
    rate: 0.85,
    pitch: 1,
    volume: 1,
    voiceName: "",
  });

  // A departure/correction flush only writes its own two keys. It may be outstanding
  // without taking ownership of the journal/dedupe/grant keys. Every writer of
  // overlapping keys still uses one serial lane until Chrome actually settles.
  const storeLanes = {
    journal: { q: [], busy: false, pending: 0, urgentBurst: 0 },
    history: { q: [], busy: false, pending: 0, urgentBurst: 0 },
  };
  let storageQueue = Promise.resolve(), resolveStorageIdle = null;
  let visitIndexes = null; // sole production writers are reserve/release/baseline on journal lane
  let logStorageQueue = Promise.resolve(), logStatusBatch = null;
  let storagePending = 0;
  let logStoragePending = 0;
  let journalLoadPromise = null;
  let recoveryPromise = null;
  let startupReconciled = false;
  let startupReconcilePromise = null;
  let startupCancelPending = null, startupStopAcknowledged = false, startupStopFailures = 0, startupStopRetryAt = 0;
  // Distinct from the recovery barrier; a lost reply is not proof that an
  // old recovery CANCEL cannot arrive. A page that accepted new production
  // must reject all old recovery commands, even from this same worker.
  const PRODUCTION_EPOCH = WORKER_STARTED_AT + 0.5;
  const completionById = new Map();
  let startupNeedsReconcile = false;
  const journal = new Map();
  const recoverableTasks = new Map();
  const playbackAuthorizationRequests = new Map();
  // Cross-zone priority: the A/B turn rotates *within* each tier, not ahead of
  // the first/next-round distinction. Under sustained load one overdue repeat
  // gets a turn after 12 actual first starts (24 while ready firsts have
  // waited 15 s). Preparation retries never move the gate; an idle speaker
  // can play eligible repeats immediately.
  const FIRST_TURN_BURST = 12, RUSH_BURST = 24, RUSH_WAIT_MS = 15000, REPEAT_OVERDUE_MS = 60000;
  let consecutiveFirstStarts = 0;
  function countStartedTurn(entry) {
    if (entry.countedRound === entry.roundIndex) return;
    entry.countedRound = entry.roundIndex;
    consecutiveFirstStarts = entry.roundIndex === 0
      ? Math.min(RUSH_BURST, consecutiveFirstStarts + 1) : 0;
  }
  let plateManifestPromise = null;
  let offscreenCreationPromise = null;
  let offscreenLifecycleMutation = null;
  let offscreenCommandLease = Promise.resolve();
  // Unlike cached hasDocument/STATUS, this capability is verified and consumed
  // by the receiver at the instant the next command is accepted.
  let handoffSlot=null, handoffRevision=0;
  function revokeHandoffSlot(){handoffSlot=null;handoffRevision++;}
  function stationHandoffCandidate(entry,payload){
    return !!entry?.record?.id && entry===currentAnnouncementEntry && !entry.finished && !entry.cancelled
      && !activeVoiceTest && !entry.testId && !payload.diagnosticMode && !payload.bypassCache
      && payload.requireAuthorization===true && !playerRecovery.blocked && !offscreenLifecycleMutation;
  }
  function acceptHandoffReceipt(r,entry,payload,attempt,revision){
    if(!stationHandoffCandidate(entry,payload)||revision!==handoffRevision || !attempt.authorized || attempt.invalidated
       || !r || r.epoch!==PRODUCTION_EPOCH || r.playbackId!==attempt.playbackId || r.attemptId!==attempt.attemptId
       || !r.instanceId || r.instanceId!==attempt.endedInstance || typeof r.ticket!=="string"
       || r.ticket.length>200 || !r.ticket.startsWith(r.instanceId+":"))return;
    handoffSlot={ticket:r.ticket,instanceId:r.instanceId,until:evidenceNow()+5000,sample:playerSample(r)};
  }
  let offscreenOperationSequence = 0;
  const playerRecovery = { blocked:false, failures:0, nextTick:0, probe:null, reason:"", since:0 };
  let announcementWorkerPromise = null;
  let announcementWakeResolver = null;
  let announcementSequence = 0;
  let nextAnnouncementZone = "A";
  let nextTurnRevision = 0;
  let activeCampaignCount = 0;
  let queueFullAttempts = 0;
  let lastQueueFullAt = 0;
  let currentAnnouncementEntry = null;
  let activeVoiceTest = null;
  // Best-effort audio preparation has no right to the speaker, a playback
  // permit, the task journal, or creation/renewal of the audio document.
  let voicePrefetchInFlight = null;
  let voicePrefetchKickPending = false;
  let localStandbyKick = false, localStandbyFlight = false;
  const voicePrefetchCooldownUntil = { A: 0, B: 0 };
  let announcementsPaused = false;
  let screenEnabled = true;
  let screenStateLoaded = false;
  let currentVoiceSettings = null;
  let voiceSettingsRevision = 0;
  let departureHistoryPromise = null;
  const announcementQueue = [];
  const activeCampaignsByPlate = new Map();
  const recentDeparturesByPlate = new Map();
  const recentDepartureVisits = new Map();
  const inferredDepartureCorrections = new Map();
  const playbackSnapshotsById = new Map();
  const playbackEventQueuesById = new Map();
  const cancelledPlaybackIds = new Map();
  const offscreenAttemptsById = new Map();

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalizeSettings(value) {
    const source = value && typeof value === "object" ? value : {};
    const count = (value, fallback) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value))
      ? clamp(Math.round(Number(value)), 0, MAX_ANNOUNCEMENT_ROUNDS) : fallback;
    const repeatCountA = count(source.repeatCountA, count(source.repeatCount, ANNOUNCEMENT_ROUNDS));
    return {
      enabled: source.enabled === true,
      // Legacy repeatCount migrates to A; B stays silent until explicitly set.
      repeatCount: repeatCountA,
      repeatCountA,
      repeatCountB: count(source.repeatCountB, 0),
      minPagesA: clamp(Math.round(Number(source.minPagesA)) || 1, 1, 20),
      // The old B minimum meant the opposite. Do not migrate it as a maximum.
      maxPagesB: source.maxPagesB !== null && source.maxPagesB !== undefined && source.maxPagesB !== "" && Number.isFinite(Number(source.maxPagesB))
        ? clamp(Math.round(Number(source.maxPagesB)), 1, 20) : DEFAULT_SETTINGS.maxPagesB,
      rate: clamp(Number(source.rate) || DEFAULT_SETTINGS.rate, 0.55, 1.35),
      pitch: clamp(Number(source.pitch) || DEFAULT_SETTINGS.pitch, 0.7, 1.3),
      volume: clamp(Number.isFinite(Number(source.volume)) ? Number(source.volume) : DEFAULT_SETTINGS.volume, 0, 1),
      voiceName: String(source.voiceName || "").trim().slice(0, 160),
    };
  }

  // Supplier timestamps identify a visit; receipt timestamps own its runtime
  // lifetime. Never synthesize receipt timing for legacy persisted candidates.
  function timingFields(value) {
    if (value?.timingVersion !== 198 || !["receipt", "snapshot-observed"].includes(value.timeBasis)) return {};
    const result = {};
    for (const key of ["operationalEntryAt", "operationalDepartureAt", "firstReceivedAt"]) {
      if (Number.isFinite(value[key]) && value[key] > 0) result[key] = value[key];
    }
    if (!result.operationalEntryAt && !result.operationalDepartureAt) return {};
    return { timingVersion: 198, timeBasis: value.timeBasis, ...result,
      ...(value.sourceChronologyUncertain === true ? { sourceChronologyUncertain: true } : {}) };
  }

  function operationalEntryTime(value) {
    return timingFields(value).operationalEntryAt;
  }

  function operationalDepartureTime(value) {
    return timingFields(value).operationalDepartureAt;
  }

  function visitOrderTime(value) {
    return operationalEntryTime(value) ?? value.entryAt;
  }

  function departureOrderTime(value) {
    return operationalDepartureTime(value) ?? (value.departureAt || value.detectedAt);
  }

  function normalizeCandidate(value) {
    const plate = String(value?.plate || "").replace(/[·•\s_-]/g, "").toUpperCase();
    const zone = String(value?.zone || "").toUpperCase();
    const eventKey = String(value?.eventKey || `${plate}|${zone}`).slice(0, 180);
    if (!/^[\u4e00-\u9fff][A-Z][A-Z0-9挂学警港澳使领]{5,6}$/.test(plate)) return null;
    if (!["A", "B"].includes(zone)) return null;
    return {
      plate,
      zone,
      eventKey,
      visitKey: String(value?.visitKey || "").slice(0, 240),
      recordId: String(value?.recordId || "").slice(0, 180),
      areaNo: String(value?.areaNo || "").slice(0, 180),
      ...timingFields(value),
      entryTime: String(value?.entryTime || "").slice(0, 32),
      entryAt: timestamp(value?.entryAt ?? value?.entryTime, Number(value?.detectedAt) || Date.now()),
      ageMinutes: Number.isFinite(Number(value?.ageMinutes)) ? Number(value.ageMinutes) : null,
      source: String(value?.source || "dom").slice(0, 40),
      detectedAt: Number(value?.detectedAt) || Date.now(),
      receivedAt: Number(value?.receivedAt) || Number(value?.detectedAt) || Date.now(),
      eventType: String(value?.eventType || "").slice(0, 32),
      liveEvent: value?.liveEvent === true,
      ...(Number.isSafeInteger(value?.arrivalZonePages) && value.arrivalZonePages > 0
        ? { arrivalZonePages:value.arrivalZonePages } : {}),
      diagnosticFrameId: String(value?.diagnosticFrameId || '').slice(0,180),
    };
  }

  // Voice eligibility is deliberately separate from vehicle validity: every
  // valid plate still belongs on the passenger screen and in departure data.
  function voiceEligibility(candidate) {
    if (!candidate.plate.startsWith("皖B")) return "ignored-plate-prefix";
    return "eligible";
  }

  function roundsForZone(settings, zone) {
    return zone === "B" ? settings.repeatCountB : settings.repeatCountA;
  }

  let currentPopulation = null, zonePageSnapshot = null;
  // The sender comes from Chrome, never from the page's payload. A connecting
  // or discarded second tab is not evidence that the first tab's cars left.
  // Keep a small, ephemeral list of fresh sources. Never sum pages or combine
  // rows across documents: one supplier list drives the current page gates.
  const populationSources = new Map();
  const POPULATION_TTL_MS = 30000, MAX_POPULATION_SOURCES = 8;
  let sourcedPopulation = false;
  const validSourceTime = (p, now) => p && p.at >= now - POPULATION_TTL_MS && p.at <= now + 1000;
  function sourceUnavailable() {
    return sourcedPopulation && !validSourceTime(currentPopulation, Date.now());
  }
  function selectPopulation() {
    const now = Date.now();
    let best = null;
    for (const [tabId, p] of populationSources) {
      if (!validSourceTime(p, now)) { populationSources.delete(tabId); continue; }
      if (!p.connected || !p.businessValid || !p.session || (!p.complete && !p.active.length)) continue;
      if (!best || (p.complete !== best.complete ? p.complete :
        Boolean(p.active.length) !== Boolean(best.active.length) ? p.active.length > 0 :
        p.lastValidAt !== best.lastValidAt ? p.lastValidAt > best.lastValidAt :
        p.at > best.at)) best = p;
    }
    currentPopulation = best;
    applyPopulation();
  }
  function applyPopulation() {
    void recoverAcceptedTasks().catch(() => undefined);
    enforcePageGates();
    wakeAnnouncementWorker();
  }
  function removePopulationSource(tabId) {
    if (!populationSources.delete(tabId)) return;
    selectPopulation();
  }
  function updatePopulation(value, source) {
    if (!value || !Array.isArray(value.active) || !Number.isFinite(Number(value.at))) return;
    const tabId = source?.tabId;
    const scoped = Number.isInteger(tabId) && tabId >= 0;
    if (!scoped && sourcedPopulation) return;
    const prior = scoped ? populationSources.get(tabId) : currentPopulation;
    const now = Date.now(), at = Number(value.at);
    // Ignore a delayed message from before a newer observation. A local clock
    // correction must not permanently pin a future timestamp.
    if (prior && at < prior.at && prior.at <= now + 1000) return;
    if (scoped && !validSourceTime({ at }, now)) return;
    const active = value.active.map(normalizeCandidate).filter(c => c && voiceEligibility(c) === "eligible");
    const p = { active, at, complete: value.complete === true, businessValid: value.businessValid === true,
      connected: value.connected === true, session: String(value.session || ""),
      snapshotAt: Number(value.snapshotAt) || 0,
      lastValidAt: Math.min(at, Number(value.lastValidAt) || Number(value.snapshotAt) || 0) };
    if (!scoped) { currentPopulation=p; applyPopulation(); return; }
    sourcedPopulation = true;
    p.documentId = String(source.documentId || "").slice(0, 80);
    if (!p.connected || !p.businessValid || !p.session) {
      // A retiring document cannot clear its already-active replacement.
      if (prior?.documentId && p.documentId && prior.documentId !== p.documentId) return;
      populationSources.delete(tabId);
    } else {
      populationSources.set(tabId, p);
      if (populationSources.size > MAX_POPULATION_SOURCES) {
        const oldest = [...populationSources].sort((a,b) => a[1].at - b[1].at)[0];
        populationSources.delete(oldest[0]);
      }
    }
    selectPopulation();
  }
  // A second live page may lag one frame. Do not combine lists into a
  // fictitious page count or allow contradictory directions for one visit.
  function locationStatus(c) {
    if (!sourcedPopulation) return "known";
    let present = false;
    const now = Date.now();
    for (const p of populationSources.values()) {
      if (!validSourceTime(p, now)) continue;
      for (const other of p.active) {
        if (other.plate !== c.plate) continue;
        if (samePopulationVisit(c, other)) present = true;
        if (other.zone !== c.zone && ((c.recordId && other.recordId === c.recordId)
          || (Number.isFinite(c.entryAt) && c.entryAt === other.entryAt))) return "conflict";
      }
    }
    return present ? "known" : "unknown";
  }
  function pageStatusAtArrival(settings, candidate) {
    // A durable receipt/outbox write may span a page change. An explicit
    // ineligible count from the verified live list cannot become eligible
    // after a departure. Never infer a count from an empty/unknown list.
    const pages = candidate.arrivalZonePages;
    if (pages && candidate.zone === "B" && pages > settings.maxPagesB) return "above-page-limit";
    if (pages && candidate.zone === "A" && pages < settings.minPagesA) return "below-page-threshold";
    return pageGateStatus(settings, candidate.zone);
  }
  function pagesForZone(zone) {
    if (!currentPopulation || sourceUnavailable()) return null;
    const now = Date.now(), population = currentPopulation, candidates = population.active;
    // Replacement snapshots invalidate immediately. An unchanged list is
    // reusable only up to its earliest vehicle expiry and never across a clock rollback.
    if (!zonePageSnapshot || zonePageSnapshot.population !== population || zonePageSnapshot.length !== candidates.length
        || now < zonePageSnapshot.since || now >= zonePageSnapshot.until) {
      const plates = { A:new Set(), B:new Set() };
      let until = Infinity;
      for (const c of candidates) {
        if (c.zone !== 'A' && c.zone !== 'B') continue;
        const expires = candidateExpiresAt(c);
        if (expires > now) { plates[c.zone].add(c.plate); until = Math.min(until, expires); }
      }
      zonePageSnapshot = {population, length:candidates.length, since:now, until,
        A:Math.ceil(plates.A.size/8), B:Math.ceil(plates.B.size/8)};
    }
    return zone === 'A' || zone === 'B' ? zonePageSnapshot[zone] : 0;
  }
  function pageGateStatus(settings, zone) {
    if (sourceUnavailable()) return "awaiting-page-count";
    const pages = pagesForZone(zone);
    if (zone === "B") {
      if (pages === null) return "awaiting-page-count";
      if (pages > settings.maxPagesB) return "above-page-limit";
      return pages > 0 ? "eligible" : "no-zone-vehicles";
    }
    const minimum = settings.minPagesA;
    // Legacy callers without a model snapshot retain the one-page default.
    // Higher gates fail closed until authoritative population is available.
    return (pages === null ? minimum <= 1 : pages >= minimum) ? "eligible" : "below-page-threshold";
  }
  function pageGateAllows(settings, zone) {
    return pageGateStatus(settings, zone) === "eligible";
  }

  // Only withdrawal events write these two small keys. They do not share
  // keys with the authorization journal and must not wait for a slow grant.
  // A restart can read a pending task written just before a rapid off/on
  // transition. Its original receipt, not its retry time, determines validity.
  function withdrawalStatus(candidate) {
    const hold = withdrawn[candidate?.zone], now = Date.now();
    if (!hold || hold.at > now + 1000 || now - hold.at >= VISIT_LIFETIME_MS) return "";
    const when = operationalEntryTime(candidate) ?? candidate.receivedAt;
    return Number.isFinite(when) && when < hold.at ? hold.reason : "";
  }
  // A cold worker can receive stop/disable before the first vehicle list.
  // Older readers do not know the withdrawal keys. Also retire matching
  // ungranted startup rows in their existing journal format. This never
  // blocks the physical stop or changes a current, granted or newer row.
  async function checkpointWithdrawnStartup() {
    await loadJournal();
    let changed = false;
    for (const [id, saved] of recoverableTasks) {
      if (!recoverablePhase(saved.phase) || journal.get(id) !== saved
        || !withdrawalStatus(saved.candidate)) continue;
      recoverableTasks.delete(id);
      journal.set(id, { ...saved, phase:"terminal", updatedAt:Date.now() });
      void safeUpdateLog(id, "recovery-skipped", "", {
        nextRoundAt:0, completionReason:"recovery-ineligible"
      });
      changed = true;
    }
    if (!changed) return;
    // Requests already waiting on this same cold read may also commit a
    // checkpoint. Give already queued arrivals priority over a cleanup-only
    // write. Only a confirmed full commit
    // AFTER we marked the terminal rows can substitute for this write.
    const after = grantSeq;
    await Promise.resolve();
    await withStorage(io => committedCheckpoint > after ? undefined : writeJournalCheckpoint(io),
      storeEvidenceContext("journal", "withdrawn-startup"));
  }
  function withdraw(zone, reason) {
    const at = Date.now();
    if (withdrawn[zone]?.at === at && withdrawn[zone].reason === reason) return;
    const row = withdrawn[zone] = { at, reason };
    pendingHolds.set(HOLD_KEY[zone], row);
    void checkpointWithdrawnStartup().catch(e => diag("voice-storage", {}, {
      operation:"withdrawn-startup", status:"error", reason:evidenceText(e?.message)
    }));
    if (holdWriter) return;
    holdWriter = Promise.resolve().then(async () => {
      while (pendingHolds.size) {
        const update = Object.fromEntries(pendingHolds);
        pendingHolds.clear();
        try { await voiceState.set(update); }
        catch (e) { diag("voice-storage", {}, { operation:"withdrawal", status:"error", reason:evidenceText(e?.message) }); }
      }
      holdWriter = null;
    });
  }
  // Keep the ORIGINAL admitted visit, never create one from a reconnect list.
  // Only the ungranted first turn can cross this preparation boundary.
  function beforeFirstPermit(entry) {
    return sourcedPopulation && entry?.record && entry === currentAnnouncementEntry
      && entry.roundIndex === 0 && !entry.firstStartedAt && !entry.audibleStarted
      && !entry.playbackAuthorized && !entry.roundMayHavePlayed && !entry.offscreenAttempt?.authorized
      && !entry.finished && !entry.cancelled && !entry.stopAfterCurrentRoundReason && !entry.absenceTimer;
  }

  function holdFirstForRoster(entry) {
    if (!beforeFirstPermit(entry)) return false;
    if (!entry.needsPresence) {
      entry.needsPresence = true;
      entry.rosterNotBefore = Math.max(entry.rosterNotBefore || 0, Date.now());
      diag("permit-resync",entry.candidate,{ logId:entry.record.id, status:"first-roster-pending" });
      // Store this gate once, never on each heartbeat. Don't overwrite a grant
      // being committed; its own post-write recheck decides before any reply.
      if (journal.get(entry.record.id)?.phase !== "authorized") {
        entry.confirmedRecoverableRound = null;
        void persistEntry(entry, "preparing").catch(() => undefined);
      }
    }
    return true;
  }

  // No message or system engine invocation for this attempt has been sent yet.
  function requireRosterBeforeDispatch(entry) {
    if (entry && (entry.needsPresence || sourceUnavailable()) && holdFirstForRoster(entry))
      throw retryableBeforePlayError("等待重连后的完整在场名单", "first-roster-pending");
  }

  // The roster disappeared after the first grant but before a start report.
  // Only the player which still owns this exact attempt may revoke that grant.
  // Keep the durable authorization fence intact until both replies and the
  // idle check agree. A new worker cannot infer silence from an empty player.
  const ROSTER_STOP = "roster-gap-after-current";
  function requestRosterStop(entry) {
    const a = entry.offscreenAttempt;
    if (!sourceUnavailable() || entry !== currentAnnouncementEntry || entry.roundIndex !== 0
        || !a?.authorized || a.invalidated || !a.operationId || !a.attemptId
        || a.playbackId !== entry.playbackId || !entry.playbackAuthorized
        || entry.audibleStarted || entry.firstStartedAt || entry.absenceTimer) return false;
    if (a.rosterStop && entry.stopAfterCurrentRoundReason === ROSTER_STOP) {
      a.rosterStop.at = Math.max(a.rosterStop.at, Date.now());
      return true;
    }
    if (entry.stopAfterCurrentRoundReason || entry.pageGateProbe) return false;
    // Do not consume the independent page gate. A real page/zone change
    // arriving before the roster reply must still be able to stop us.
    entry.stopAfterCurrentRoundReason = ROSTER_STOP;
    const query = boundedOffscreenControl({type:"B30_OFFSCREEN_PAGE_GATE", rosterCut:true,
      playbackId:a.playbackId, attemptId:a.attemptId, operationId:a.operationId}).catch(() => null);
    a.rosterStop = {at:Date.now(), query};
    query.then(result => {
      if (result?.ok !== true || result.preserved !== false || result.rosterProof
          || entry.finished || entry.cancelled || entry.offscreenAttempt !== a
          || a.invalidated || entry.playbackId !== a.playbackId) return;
      // Cancelled too close to the first sample, or no trustworthy proof:
      // preserve the original no-replay rule. Do not report a page overflow.
      void cancelCampaigns([entry], Date.now() >= entry.expiresAt ? "expired" : "page-unavailable");
    }).catch(() => undefined);
    return true;
  }

  async function recheckRosterStop(entry, a, reply) {
    const p = a.rosterStop;
    if (!p || reply?.ok !== false || reply.status !== "cancelled" || !reply.instanceId
        || !["never-scheduled","stopped-ahead"].includes(reply.rosterProof)) return false;
    const exact = r => r?.attemptId === a.attemptId && r?.operationId === a.operationId
      && r?.playbackId === a.playbackId && r?.instanceId === reply.instanceId;
    const stillCurrent = () => entry && entry === currentAnnouncementEntry && entry.offscreenAttempt === a
      && a.authorized && !a.invalidated && entry.playbackId === a.playbackId && entry.roundIndex === 0
      && entry.playbackAuthorized && entry.stopAfterCurrentRoundReason === ROSTER_STOP
      && !entry.audibleStarted && !entry.firstStartedAt && !entry.cancelled && !entry.finished && !entry.absenceTimer
      && Date.now() >= p.at && Date.now() < entry.expiresAt && screenEnabled && !announcementsPaused
      && currentVoiceSettings?.enabled && roundsForZone(currentVoiceSettings,entry.candidate.zone)>0
      && !departureBlocksCandidate(entry.candidate);
    if (!exact(reply) || !stillCurrent()) return false;
    const gate = await p.query;
    if (gate?.ok !== true || gate.status !== "cancelled-before-start" || gate.preserved !== false
        || !exact(gate) || gate.rosterProof !== reply.rosterProof || !stillCurrent()) return false;
    const idle = await boundedOffscreenControl({type:"B30_OFFSCREEN_STATUS"}).catch(() => null);
    if (idle?.ok !== true || idle.instanceId !== reply.instanceId || idle.activeCount !== 0
        || idle.pendingCount !== 0 || !stillCurrent()) return false;
    // The old operation is cancelled. Its captured cancellation also guards
    // any late async continuation. Require a *new* verified full roster; the
    // caller will re-enter the existing bounded retry lane, never play here.
    a.invalidated = true;
    a.authorized = entry.playbackAuthorized = entry.roundMayHavePlayed = false;
    entry.stopAfterCurrentRoundReason = "";
    entry.needsPresence = true;
    entry.rosterNotBefore = Math.max(p.at,entry.rosterNotBefore || 0);
    entry.confirmedRecoverableRound = null;
    diag("permit-retracted",entry.candidate,{logId:entry.record.id,playbackId:a.playbackId,
      attemptId:a.attemptId,reason:"roster-"+reply.rosterProof});
    return true;
  }

  function enforcePageGates() {
    if (!currentVoiceSettings) return;
    if (recoveryPopulationIsFresh()) {
      for (const zone of ["A","B"]) {
        const pages = pagesForZone(zone);
        if (!(pages > 0)) { pageStops[zone] = false; continue; }
        const state = pageGateStatus(currentVoiceSettings, zone);
        const stop = state === "above-page-limit" || state === "below-page-threshold";
        if (stop && !pageStops[zone]) withdraw(zone, state);
        pageStops[zone] = stop;
      }
    }
    const stopped = new Map();
    for (const entries of activeCampaignsByPlate.values()) for (const entry of entries) {
      if (entry.finished || entry.cancelled) continue;
      if (!entry.audibleStarted && Date.now() >= entry.expiresAt) {
        if (!stopped.has("expired")) stopped.set("expired", []);
        stopped.get("expired").push(entry);
        continue;
      }
      let status = pageGateStatus(currentVoiceSettings, entry.candidate.zone);
      // Losing the last transport is neither a zero-car snapshot nor a reason
      // to release a permit. Park undispatched work until a fresh visit check.
      if (status === "awaiting-page-count") {
        if (entry !== currentAnnouncementEntry) {
          entry.needsPresence = true;
          continue;
        }
        if (holdFirstForRoster(entry) || requestRosterStop(entry)) continue;
      }
      const presence = locationStatus(entry.candidate);
      if (sourcedPopulation && currentPopulation?.complete === false && status !== "above-page-limit"
          && presence !== "conflict" && !entry.absenceTimer) {
        // A delta may list the right plate but cannot release a roster hold.
        if (entry.needsPresence && entry.rosterNotBefore) continue;
        if (presence === "unknown" && holdFirstForRoster(entry)) continue;
      }
      // A replacing tab can publish legal deltas before its first roster.
      // Its omission is not an exit and cannot release a permit. Preserve
      // any stronger pending absence verdict from an earlier complete list.
      if (sourcedPopulation && currentPopulation?.complete === false && presence === "unknown"
          && entry !== currentAnnouncementEntry && status !== "above-page-limit" && !entry.absenceTimer) {
        entry.needsPresence = true;
        continue;
      }
      // The page first removes a car from the population and then sends its
      // explicit exit. Fence the queued trip immediately; give only the log
      // reason a short grace period. Never defer a real cancellation or
      // dispatch a missing car, even when no exit message follows.
      if (sourcedPopulation && presence === "unknown" && !entry.needsPresence
          && entry !== currentAnnouncementEntry && status !== "above-page-limit") {
        entry.needsPresence = true;
        // Keep the completed roster's absence verdict through a transport
        // loss during the 80ms window for the more precise exit reason.
        const missingOnComplete = currentPopulation?.complete === true;
        entry.absenceTimer = setTimeout(() => {
          entry.absenceTimer = null;
          if (!entry.cancelled && !entry.finished && entry.needsPresence
              && (missingOnComplete || !sourceUnavailable()))
            void cancelCampaigns([entry], "page-unavailable");
        }, 80);
        continue;
      }
      if (status === "eligible" && presence !== "known") status = "no-zone-vehicles";
      if (entry.needsPresence && status === "eligible") {
        if (!recoveryPopulationIsFresh()) continue;
        if (entry.rosterNotBefore && currentPopulation.snapshotAt < entry.rosterNotBefore) continue;
        if (!currentPopulation.active.some(c => samePopulationVisit(entry.candidate, c))) status = "no-zone-vehicles";
        else {
          entry.needsPresence = false;
          if (entry.rosterNotBefore) diag("permit-resync",entry.candidate,{
            logId:entry.record.id, status:"same-visit-confirmed" });
          clearTimeout(entry.absenceTimer);
          entry.absenceTimer = null;
        }
      }
      if (status === "eligible") continue;
      const reason = status === "above-page-limit" ? "page-limit"
        : status === "below-page-threshold" ? "page-threshold" : "page-unavailable";
      if (entry === currentAnnouncementEntry && (entry.audibleStarted === true || entry.playbackAuthorized === true)) {
        // Never cut a sentence that is already audible merely because the
        // population crossed a page gate. Latch the stop so a quick recovery
        // cannot resurrect any later repeat.
        entry.stopAfterCurrentRoundReason = reason + "-after-current";
        // A permit may already have reached WebAudio while its best-effort
        // started notification is still missing. Let the audio document decide
        // using the scheduled source clock; it cancels only an unstarted round.
        void persistEntry(entry, "terminal").catch(() => undefined);
        if (entry.playbackAuthorized && !entry.pageGateProbe) {
          entry.pageGateProbe = true;
          const playbackId = entry.playbackId;
          void boundedOffscreenControl({ type: "B30_OFFSCREEN_PAGE_GATE", playbackId }).then(result => {
            if (result?.ok === true && result.preserved === false && !entry.finished && !entry.cancelled
              && entry.playbackId === playbackId) void cancelCampaigns([entry], Date.now() >= entry.expiresAt ? "expired" : reason);
          }).catch(() => undefined);
        }
        continue;
      }
      if (!stopped.has(reason)) stopped.set(reason, []);
      stopped.get(reason).push(entry);
    }
    for (const [reason, entries] of stopped) void cancelCampaigns(entries, reason);
  }

  async function applyLiveVoiceSettings(settings) {
    const prior = currentVoiceSettings;
    for (const zone of ["A","B"]) {
      if (prior?.enabled === false && settings.enabled) withdraw(zone, "disabled-seen");
      else if (prior && !roundsForZone(prior, zone) && roundsForZone(settings, zone)) withdraw(zone, "ignored-zone");
      else if (!roundsForZone(settings, zone) && (!prior || roundsForZone(prior, zone))) withdraw(zone, "ignored-zone");
    }
    currentVoiceSettings = settings;
    voiceSettingsRevision += 1;
    enforcePageGates();
    announcementsPaused = !settings.enabled || !screenEnabled;
    const stopped = [];
    const stoppedAtRoundLimit = [];
    for (const entries of activeCampaignsByPlate.values()) {
      for (const entry of [...entries]) {
        if (entry.finished || entry.cancelled) continue;
        const limit = roundsForZone(settings, entry.candidate.zone);
        entry.settings.repeatCount = limit;
        if (!settings.enabled || limit === 0) stopped.push(entry);
        else if (entry.roundIndex >= limit) {
          if (entry !== currentAnnouncementEntry) completeDeferredRepeat(entry, "round-limit");
          else if (!entry.audibleStarted) stoppedAtRoundLimit.push(entry);
        }
      }
    }
    // A positive limit lets an already-started sentence finish. Zero stops
    // that zone immediately. Completed campaigns are never resurrected.
    if (stopped.length) await cancelCampaigns(stopped, "zone-disabled");
    if (stoppedAtRoundLimit.length) await cancelCampaigns(stoppedAtRoundLimit, "round-limit");
    wakeAnnouncementWorker();
  }

  function normalizeDeparture(value) {
    const plate = String(value?.plate || "").replace(/[·•\s_-]/g, "").toUpperCase();
    if (!/^[\u4e00-\u9fff][A-Z][A-Z0-9挂学警港澳使领]{5,6}$/.test(plate)) return null;
    return {
      plate,
      zone: String(value?.zone || "").toUpperCase(),
      visitKey: String(value?.visitKey || "").slice(0, 240),
      recordId: String(value?.recordId || "").slice(0, 180),
      areaNo: String(value?.areaNo || "").slice(0, 180),
      ...timingFields(value),
      entryTime: String(value?.entryTime || "").slice(0, 32),
      entryAt: timestamp(value?.entryAt ?? value?.entryTime, Number(value?.detectedAt) || Date.now()),
      departureTime: String(value?.departureTime || "").slice(0, 32),
      departureAt: timestamp(value?.departureAt ?? value?.departureTime, Number(value?.detectedAt) || Date.now()),
      eventKey: String(value?.eventKey || `departure|${plate}`).slice(0, 180),
      source: String(value?.source || "unknown").slice(0, 40),
      eventType: String(value?.eventType || "").slice(0, 32),
      detectedAt: Number(value?.detectedAt) || Date.now(),
    };
  }

  function campaignCancelledError() {
    const error = new Error("播报任务已取消");
    error.name = "B30CampaignCancellation";
    return error;
  }

  function isCampaignCancelled(error, entry) {
    return entry?.cancelled === true || ["B30CampaignCancellation", "B30DepartureCancellation"].includes(error?.name);
  }

  function assertCampaignActive(entry) {
    if (entry?.expiresAt && Date.now() >= entry.expiresAt && !entry.cancelled) {
      void cancelCampaigns([entry], "expired");
    }
    cancelReplacedBeforeStart(entry);
    if (entry?.cancelled) throw campaignCancelledError();
  }

  function timestamp(value, baseNow = Date.now()) {
    if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : NaN;
    const raw = String(value || "").trim();
    if (!raw) return NaN;
    const clock = raw.match(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
    if (clock) {
      const date = new Date(baseNow);
      date.setHours(Number(clock[1]), Number(clock[2]), Number(clock[3] || 0), 0);
      if (date.getTime() - baseNow > 12 * 60 * 60 * 1000) date.setDate(date.getDate() - 1);
      return date.getTime();
    }
    const date = Date.parse(raw.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T"));
    return Number.isFinite(date) ? date : NaN;
  }

  function candidateExpiresAt(candidate) {
    const enteredAt = operationalEntryTime(candidate) ?? (Number.isFinite(candidate.entryAt) ? candidate.entryAt
      : candidate.detectedAt - Math.max(0, Number(candidate.ageMinutes) || 0) * 60 * 1000);
    return enteredAt + VISIT_LIFETIME_MS;
  }

  function clockSeconds(value) {
    const match = String(value || "").match(/(?:^|\D)([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\D|$)/);
    return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] || 0) : NaN;
  }

  // Match screen-model's area comparison. Do not rewrite record IDs, visit
  // keys, persisted identities or timestamps from the original SSE event.
  const areaCode = value => String(value || "").normalize("NFKC").toUpperCase().replace(/\s+/g, "");
  function areasConflict(a, b) {
    if (!a || !b) return false;
    const left = areaCode(a), right = areaCode(b);
    return !!left && !!right && left !== right;
  }

  function departureMatchesCampaign(departure, entry) {
    const candidate = entry.candidate;
    if (departure.plate !== candidate.plate) return false;
    if (departure.zone && candidate.zone && departure.zone !== candidate.zone) return false;
    if (areasConflict(departure.areaNo, candidate.areaNo)) return false;
    const departureId = departure.recordId || (/^id:/.test(departure.visitKey) ? departure.visitKey.slice(3) : "");
    const candidateId = candidate.recordId || (/^id:/.test(candidate.visitKey) ? candidate.visitKey.slice(3) : "");
    if (departureId && candidateId && departureId !== candidateId) return false;
    const bothEntryTimes = Number.isFinite(departure.entryAt) && Number.isFinite(candidate.entryAt);
    const receiptDeparture = Number.isFinite(operationalDepartureTime(departure));
    if (receiptDeparture && !Number.isFinite(departure.departureAt)) return false;
    // Raw trip timestamps remain identity evidence even when box time rolls back.
    if (bothEntryTimes && (receiptDeparture ? departure.entryAt !== candidate.entryAt
      : Math.abs(departure.entryAt - candidate.entryAt) >= 1000)) return false;
    const sameId = Boolean(departureId && candidateId && departureId === candidateId);
    const sameArea = Boolean((departure.zone && candidate.zone && departure.zone === candidate.zone)
      || (areaCode(departure.areaNo) && areaCode(departure.areaNo) === areaCode(candidate.areaNo)));
    const strictVisit = sameId || (bothEntryTimes && sameArea);
    const backwards = Number.isFinite(departure.departureAt) && Number.isFinite(candidate.entryAt)
      && departure.departureAt < candidate.entryAt;
    if (backwards) {
      return receiptDeparture && departure.eventType === "carout"
        && departure.sourceChronologyUncertain === true && strictVisit;
    }
    // New receipt-timed traffic never uses a plate-only exit to cancel another
    // trip. Legacy rows retain their original behavior for migration safety.
    if (receiptDeparture) return strictVisit;
    if (bothEntryTimes || sameId) return true;
    if (departure.visitKey && candidate.visitKey && departure.visitKey === candidate.visitKey) return true;
    return Number.isFinite(departure.departureAt) && Number.isFinite(candidate.entryAt)
      && departure.departureAt >= candidate.entryAt;
  }

  function correctionKey(value) {
    return `${value.plate}|${value.zone}|${value.departureAt}`;
  }

  // Receipt evidence in memory alone is NOT a durable acknowledgement. Keep
  // proofs by object identity: replacing/evicting a row cannot inherit its ACK.
  const durableDepartureRows = new WeakSet();
  const departureRowWrites = new WeakMap();
  let openDepartureBatch = null;

  function departureVisitKey(d) {
    return `${d.plate}|${d.zone}|${d.recordId || d.visitKey}|${d.entryAt}|${d.departureAt}`;
  }

  function correctionCoversDeparture(c, d) {
    return !!c && d.eventType !== "carout" && correctionKey(c) === correctionKey(d)
      && !(c.recordId && d.recordId && c.recordId !== d.recordId)
      && !(c.visitKey && d.visitKey && c.visitKey !== d.visitKey)
      && !areasConflict(c.areaNo, d.areaNo)
      && !(Number.isFinite(c.entryAt) && Number.isFinite(d.entryAt) && Math.abs(c.entryAt - d.entryAt) >= 1000);
  }

  function departureRowCovers(actual, asked) {
    if (!actual || !asked) return false;
    if (actual === asked) return true;
    // Preserve exact legacy, ID-less payloads without accepting another
    // merely plate-matching observation as equivalent evidence.
    if (Object.keys(actual).length === Object.keys(asked).length
      && Object.keys(asked).every(k => Object.is(actual[k], asked[k]))) return true;
    if (Number.isFinite(actual.correctedAt)) {
      if (Number.isFinite(asked.correctedAt) && actual.correctedAt < asked.correctedAt) return false;
      return correctionCoversDeparture(actual, asked);
    }
    if (Number.isFinite(asked.correctedAt) || !Number.isFinite(asked.departureAt)) return false;
    if (areaCode(actual.areaNo) !== areaCode(asked.areaNo)
      || !["plate","zone","recordId","visitKey","entryAt","departureAt"].every(k => Object.is(actual[k], asked[k]))) return false;
    if (!asked.recordId && !asked.visitKey && !Number.isFinite(asked.entryAt)) return false;
    if (actual.eventType === "carout" && asked.eventType !== "carout") return true;
    return actual.eventType === asked.eventType && actual.detectedAt >= asked.detectedAt
      && ["timeBasis","timingVersion","operationalDepartureAt","sourceChronologyUncertain"].every(k => Object.is(actual[k], asked[k]));
  }

  function pruneDepartureMaps(now) {
    for (const [key, item] of inferredDepartureCorrections) {
      if (now - item.correctedAt >= RECENT_DEPARTURE_TTL_MS) inferredDepartureCorrections.delete(key);
    }
    for (const [plate, recorded] of recentDeparturesByPlate) {
      if (now - Number(recorded.detectedAt || 0) >= RECENT_DEPARTURE_TTL_MS) recentDeparturesByPlate.delete(plate);
    }
    for (const [key, recorded] of recentDepartureVisits) {
      if (now - Number(recorded.detectedAt || 0) >= RECENT_DEPARTURE_TTL_MS) recentDepartureVisits.delete(key);
    }
  }

  function rememberDeparture(departure, fromStorage = false, batchNow) {
    // Hydrating up to 5,000 rows synchronously used to rescan all three maps
    // for every single row. A single read batch has one time and one sweep.
    const now = batchNow ?? Date.now();
    if (batchNow === undefined) pruneDepartureMaps(now);
    const correction = inferredDepartureCorrections.get(correctionKey(departure));
    if (correctionCoversDeparture(correction, departure)) return correction;
    if (now - departure.detectedAt >= RECENT_DEPARTURE_TTL_MS) return;
    const key = departureVisitKey(departure);
    // Explicit carout is stronger than an untyped snapshot echo. Never let a
    // later weaker copy turn it into a removable inferred departure.
    const exactPrevious = recentDepartureVisits.get(key);
    if (exactPrevious && Object.keys(exactPrevious).length === Object.keys(departure).length
      && Object.keys(departure).every(field => Object.is(exactPrevious[field], departure[field]))) {
      departure = exactPrevious;
      if (fromStorage) durableDepartureRows.add(departure);
    } else if (exactPrevious && ((exactPrevious.eventType === "carout" && departure.eventType !== "carout")
      || (fromStorage && (exactPrevious.eventType === "carout" || departure.eventType !== "carout")))) {
      // A slow cold read must not overwrite explicit evidence received while
      // it was in progress, nor certify a newer row on that old read alone.
      departure = exactPrevious;
    } else if (fromStorage) durableDepartureRows.add(departure);
    recentDepartureVisits.set(key, departure);
    while (recentDepartureVisits.size > DEPARTURE_HISTORY_LIMIT) recentDepartureVisits.delete(recentDepartureVisits.keys().next().value);
    const previous = recentDeparturesByPlate.get(departure.plate);
    if (!previous || departureOrderTime(departure) >= departureOrderTime(previous)) {
      recentDeparturesByPlate.set(departure.plate, departure);
    }
    return departure;
  }

  function loadDepartureHistory() {
    if (!departureHistoryPromise) {
      departureHistoryPromise = boundedTask(voiceState.get([DEPARTURES_KEY, CORRECTIONS_KEY]), DURABLE_TIMEOUT_MS, "departure-read").then((stored) => {
        const now=Date.now();pruneDepartureMaps(now);
        for (const item of Array.isArray(stored[CORRECTIONS_KEY]) ? stored[CORRECTIONS_KEY] : []) {
          if (now - item.correctedAt < RECENT_DEPARTURE_TTL_MS) {
            inferredDepartureCorrections.set(correctionKey(item), item);
            durableDepartureRows.add(item);
          }
        }
        for (const value of Array.isArray(stored[DEPARTURES_KEY]) ? stored[DEPARTURES_KEY] : []) {
          const departure = normalizeDeparture(value);
          if (departure) rememberDeparture(departure, true, now);
        }
      }).catch((error) => { departureHistoryPromise = null; throw error; });
    }
    return departureHistoryPromise;
  }

  function persistDepartureHistory(row) {
    if (!row) return Promise.reject(new Error("[departure-history] missing-row"));
    if (durableDepartureRows.has(row)) return Promise.resolve();
    if (departureRowWrites.has(row)) return departureRowWrites.get(row);
    // All changes made before the write takes its snapshot can share the
    // original serialized flush. Changes arriving after that snapshot cannot.
    let batch = openDepartureBatch;
    if (!batch) {
      batch = { rows: new Set() };
      openDepartureBatch = batch;
      batch.promise = withStorage(async io => {
        await io("read",()=>loadDepartureHistory());
        if (openDepartureBatch === batch) openDepartureBatch = null;
        const now = Date.now(), covered = new Set();
        let allAlreadyDurable = true;
        // A shared flush does NOT grant a shared ACK: rows can expire, be
        // superseded/corrected, or be evicted by the history limit before capture.
        for (const asked of batch.rows) {
          const d = recentDepartureVisits.get(departureVisitKey(asked));
          const c = inferredDepartureCorrections.get(correctionKey(asked));
          const actual = d && now - d.detectedAt < RECENT_DEPARTURE_TTL_MS && departureRowCovers(d, asked) ? d
            : c && now - c.correctedAt < RECENT_DEPARTURE_TTL_MS && departureRowCovers(c, asked) ? c : null;
          if (actual) covered.add(asked);
          if (!actual || !durableDepartureRows.has(actual)) allAlreadyDurable = false;
        }
        if (allAlreadyDurable) return covered;
        const departures = [...recentDepartureVisits.values()].filter(item => now - item.detectedAt < RECENT_DEPARTURE_TTL_MS);
        const corrections = [...inferredDepartureCorrections.values()].filter(item => now - item.correctedAt < RECENT_DEPARTURE_TTL_MS);
        await io("write",()=>voiceState.set({ [DEPARTURES_KEY]: departures, [CORRECTIONS_KEY]: corrections }));
        for (const item of departures) durableDepartureRows.add(item);
        for (const item of corrections) durableDepartureRows.add(item);
        return covered;
      }, storeEvidenceContext("departure-history","update")).finally(() => {
        if (openDepartureBatch === batch) openDepartureBatch = null;
      });
    }
    batch.rows.add(row);
    const ownWrite = batch.promise.then(covered => {
      if (!covered.has(row)) throw new Error("[departure-history] row-not-in-committed-snapshot");
    }).finally(() => { if (departureRowWrites.get(row) === ownWrite) departureRowWrites.delete(row); });
    departureRowWrites.set(row, ownWrite);
    return ownWrite;
  }

  function matchingDeparture(candidate) {
    const now = Date.now();
    for (const d of recentDepartureVisits.values()) {
      if (d.plate === candidate.plate && now - d.detectedAt < RECENT_DEPARTURE_TTL_MS
        && departureMatchesCampaign(d, { candidate })) return d;
    }
    return null;
  }

  function departureBlocksCandidate(candidate) { return !!matchingDeparture(candidate); }

  function candidateClearlyFollowsRecentDeparture(candidate, priorVisit) {
    // B -> A -> B: an intervening A exit must not hide proof that the
    // previous B visit ended. Many site messages have no recordId; match
    // the exact previous raw entry, never just a plate or an older exit.
    const priorTime = operationalEntryTime(priorVisit);
    const newTime = operationalEntryTime(candidate);
    if (candidate.source === "sse" && candidate.eventType === "carin" && candidate.liveEvent === true
      && candidate.timeBasis === "receipt" && Number.isFinite(priorTime) && Number.isFinite(newTime)
      && Number.isFinite(priorVisit?.entryAt) && Number.isFinite(candidate.entryAt)
      && Math.abs(candidate.entryAt - priorVisit.entryAt) >= 1000
      && !(priorVisit.recordId && candidate.recordId && priorVisit.recordId === candidate.recordId)) {
      for (const d of recentDepartureVisits.values()) {
        if (d.plate !== candidate.plate || d.zone !== candidate.zone || d.eventType !== "carout"
          || d.timeBasis !== "receipt" || d.entryAt !== priorVisit.entryAt
          || (priorVisit.recordId && d.recordId && priorVisit.recordId !== d.recordId)
          || (candidate.recordId && d.recordId && candidate.recordId === d.recordId)
          || Date.now() - d.detectedAt >= RECENT_DEPARTURE_TTL_MS) continue;
        const out = operationalDepartureTime(d);
        if (out >= priorTime && out < newTime && newTime - out <= RECENT_DEPARTURE_TTL_MS
          && departureMatchesCampaign(d, {candidate:{...priorVisit,plate:candidate.plate,zone:candidate.zone}})) return true;
      }
    }
    if (Number.isFinite(priorTime) && Number.isFinite(newTime) && Number.isFinite(priorVisit?.entryAt))
      return false; // Do not use an older, unrelated exit when the last visit is known.
    const departure = recentDeparturesByPlate.get(candidate.plate);
    if (!departure) return false;
    if (Date.now() - departure.detectedAt >= RECENT_DEPARTURE_TTL_MS) return false;
    if (departure.zone && candidate.zone && departure.zone !== candidate.zone) return false;

    const candidateReceipt = operationalEntryTime(candidate);
    const departureReceipt = operationalDepartureTime(departure);
    if (Number.isFinite(candidateReceipt)) {
      // A baseline or a replay of the departed visit is never a new arrival.
      if (candidate.source !== "sse" || candidate.eventType !== "carin" || candidate.liveEvent !== true
        || candidate.timeBasis !== "receipt" || departure.eventType !== "carout"
        || !Number.isFinite(departureReceipt) || departureMatchesCampaign(departure, { candidate })) return false;
      if (Number.isFinite(candidate.entryAt) && Number.isFinite(departure.entryAt)
        && Math.abs(candidate.entryAt - departure.entryAt) < 1000) return false;
      const elapsed = candidateReceipt - departureReceipt;
      return elapsed > 0 && elapsed <= RECENT_DEPARTURE_TTL_MS;
    }
    const candidateTimestamp = candidate.entryAt;
    const departureTimestamp = departure.departureAt;
    if (Number.isFinite(candidateTimestamp) && Number.isFinite(departureTimestamp)) {
      const elapsedMs = candidateTimestamp - departureTimestamp;
      return elapsedMs > 0 && elapsedMs <= RECENT_DEPARTURE_TTL_MS;
    }

    const candidateClock = clockSeconds(candidate.entryTime);
    const departureClock = clockSeconds(departure.departureTime);
    if (!Number.isFinite(candidateClock) || !Number.isFinite(departureClock)) return false;
    let elapsedSeconds = candidateClock - departureClock;
    if (elapsedSeconds < 0) elapsedSeconds += 24 * 60 * 60;
    return elapsedSeconds > 0 && elapsedSeconds * 1000 <= RECENT_DEPARTURE_TTL_MS;
  }

  // Passive evidence only. No timer, new storage call, gate/queue mutation,
  // OS audio probe or asynchronous work on the public snapshot path.
  const voiceEvidence = {
    seq:0, tracked:new Map(), issues:[], lastFailure:null, lastProgress:null, stages:{},
    recovery:{stopStatus:"not-requested",lastAt:0,lastError:"",checks:0,transmissions:0},
    windowStart:null, emitted:0, suppressed:0,
    counts:{submitted:0,success:0,error:0,capacity:0,timeoutQueued:0,timeoutRunning:0,lateSuccess:0,lateError:0,skippedExpired:0,batchedArrivals:0,pairedGrants:0,coveredWrites:0,slowWrites:0},
  };
  const evidenceStages = new Set(["manager-received","manager-admission","queued","preparation-start",
    "playback-dispatch","permit","preparation-end","playback-event-received","preparation-retry",
    "campaign-terminal","system-engine-event","system-engine-failure"]);
  const evidenceNow = () => globalThis.performance?.now?.() ?? Date.now();
  const evidenceMs = v => Math.max(0, Math.round(v));
  const evidenceText = v => {
    if(typeof v!=="string")return "";
    const core = globalThis.B30DiagnosticCore;
    if (typeof core?.clean === "function") {
      try { return core.clean({error:v.slice(0,360)}).error.slice(0,160); }
      catch { return "[redacted]"; }
    }
    return v.slice(0,360).replace(/(?:https?|wss?):\/\/[^\s]+/gi,"[URL]").replace(/(?:authorization|cookie|token|secret|api[_-]?key)\s*[:=]\s*[^\s;]+/gi,"[redacted]").slice(0,160);
  };
  function evidenceRef(c, d) {
    const ref={};
    for(const [k,v] of [["plate",c?.plate],["zone",c?.zone],["recordId",c?.recordId],["logId",d?.logId],["playbackId",d?.playbackId],["attemptId",d?.attemptId]]) if(typeof v==="string"&&v)ref[k]=evidenceText(v);
    if(Number.isFinite(d?.round))ref.round=d.round;
    return ref;
  }
  function recordVoiceProgress(stage,c,d){
    if(!evidenceStages.has(stage))return;
    const info={at:Date.now(),stage,...evidenceRef(c,d),status:evidenceText(d?.status),reason:evidenceText(d?.reason)};
    if(typeof d?.allowed==="boolean")info.allowed=d.allowed;
    if(Number.isFinite(d?.attempt))info.attempt=d.attempt;
    voiceEvidence.lastProgress=info;
    voiceEvidence.stages[stage]=info;
  }
  function storeEvidenceContext(operation,phase,entry,candidate=entry?.candidate,logId=entry?.record?.id){
    const match=entry?.playbackId?.match(/-round-(\d+)$/);
    return {operation,phase,...(entry?{roundsCompleted:entry.roundIndex}:{}),...evidenceRef(candidate,{logId,playbackId:entry?.playbackId,
      attemptId:entry?.offscreenAttempt?.attemptId,round:entry ? (match?Number(match[1]):entry.roundIndex+1) : undefined})};
  }
  function storageSample(t,status,now=evidenceNow()){
    const end=t.end ?? now;
    return {...t.meta,operationId:t.id,storageLane:t.lane,status,at:Date.now(),budgetMs:t.budgetMs || DURABLE_TIMEOUT_MS,
      ioStage:t.io || (t.started===null?"waiting":"working"),
      elapsedMs:evidenceMs(end-t.enter),queueWaitMs:evidenceMs((t.started??end)-t.enter),
      operationMs:t.started===null?0:evidenceMs(end-t.started),
      readMs:evidenceMs(t.read+(t.io==="read"?end-t.ioAt:0)),
      writeMs:evidenceMs(t.write+(t.io==="write"?end-t.ioAt:0)),pendingCount:storagePending};
  }
  function persistedEvidence(row,stage){
    // 12 supplemental events per 10s, including late settlements and startup
    // issues; ordinary successful storage operations do not emit any event.
    const now=evidenceNow();
    if(voiceEvidence.windowStart===null||now-voiceEvidence.windowStart>=10000||now<voiceEvidence.windowStart){
      voiceEvidence.windowStart=now;voiceEvidence.emitted=0;
    }
    if(voiceEvidence.emitted>=12){voiceEvidence.suppressed++;return;}
    voiceEvidence.emitted++;
    try {globalThis.B30Diagnostic?.emit({stage,source:"voice-manager",workerStartedAt:WORKER_STARTED_AT,...row});}catch{}
  }
  function storageIssue(t,status,error){
    try{
      const row=storageSample(t,status);
      if(status==="timeout-queued"||status==="capacity"){
        const owner=[...voiceEvidence.tracked.values()].find(v=>v.lane===t.lane && v.started!==null);
        if(owner){
          const o=storageSample(owner,"running");
          Object.assign(row,{blockerId:o.operationId,blockerOperation:o.operation,blockerPhase:o.phase,blockerIoStage:o.ioStage,blockerRunMs:o.operationMs});
        }
      }
      if(error)row.error=evidenceText(String(error?.message||error));
      voiceEvidence.issues.push(row);if(voiceEvidence.issues.length>48)voiceEvidence.issues.shift();
      if(["timeout-queued","timeout-running","capacity","error","late-error"].includes(status))voiceEvidence.lastFailure=row;
      persistedEvidence(row,"voice-storage");
    }catch{}
  }
  function recoveryEvidence(status,error){
    try{
      const r=voiceEvidence.recovery;
      r.lastAt=Date.now();r.lastError=error?evidenceText(String(error?.message||error)):"";
      if(status!=="check-failed")r.stopStatus=status;
      if(status==="check-failed"||status==="stop-rejected"||status==="reconciled"){
        persistedEvidence({at:r.lastAt,status,error:r.lastError,attempt:r.checks,pendingCount:r.transmissions},"voice-recovery-check");
      }
    }catch{}
  }
  function queueRef(entry){
    if(!entry)return null;
    return {...evidenceRef(entry.candidate,{logId:entry.record?.id,playbackId:entry.playbackId,round:entry.roundIndex+1,
      attemptId:entry.offscreenAttempt?.attemptId}),receivedAt:Number(entry.candidate?.receivedAt)||0,
      readyAt:Number(entry.readyAt)||0,retries:Number(entry.preparationRetries)||0,
      authorized:entry.playbackAuthorized===true,audibleStarted:entry.audibleStarted===true,roundMayHavePlayed:entry.roundMayHavePlayed===true};
  }
  function diagnosticVoiceSnapshot(){
    try{
      const now=Date.now(), byZone={A:0,B:0};let oldest=0;
      for(const e of announcementQueue){if(e.candidate?.zone==="A"||e.candidate?.zone==="B")byZone[e.candidate.zone]++;
        const since=Number(e.candidate?.receivedAt);if(since>0)oldest=Math.max(oldest,Math.max(0,now-since));}
      let active=null;const waiting=[],running=[];
      for(const t of voiceEvidence.tracked.values()){
        if(t.started!==null){const row=storageSample(t,t.timedOut?"timeout-running":"running");running.push(row);if(!active||t.lane==="journal")active=row;}
        else if(waiting.length<6)waiting.push(storageSample(t,t.timedOut?"timeout-queued":"queued"));
      }
      const clone=x=>x?{...x}:null;
      return {ok:true,sampledAt:now,workerStartedAt:WORKER_STARTED_AT,queue:{length:announcementQueue.length,byZone,head:queueRef(announcementQueue[0]),oldestWaitMs:oldest},
        current:queueRef(currentAnnouncementEntry),lastProgress:clone(voiceEvidence.lastProgress),
        playerRecovery:{blocked:playerRecovery.blocked, probing:!!playerRecovery.probe, since:playerRecovery.since,
          reclaimWatchMs:Math.max(0,Math.ceil(reclaimWatchUntil-evidenceNow())),
          failures:playerRecovery.failures, retryInMs:Math.max(0,Math.ceil(playerRecovery.nextTick-evidenceNow())), reason:playerRecovery.reason},
        lastProgressByStage:Object.fromEntries(Object.entries(voiceEvidence.stages).map(([k,v])=>[k,clone(v)])),
        recovery:{needed:startupNeedsReconcile,completed:startupReconciled,pending:!!startupReconcilePromise,...voiceEvidence.recovery},
        storage:{budgetMs:DURABLE_TIMEOUT_MS,pending:storagePending,active,running,waiting,lastFailure:clone(voiceEvidence.lastFailure),
          recentIssues:voiceEvidence.issues.map(clone),counters:{...voiceEvidence.counts},suppressedEvents:voiceEvidence.suppressed},
        speakerVerified:false};
    }catch{return {ok:false,status:"manager-snapshot-unavailable",speakerVerified:false};}
  }

  function noteJournalWrite(t) {
    if (t.lane !== "journal" || !t.write) return;
    if (t.write <= 500) slowCommitUntil = 0;
    if (t.write < SLOW_COMMIT_MS || t.write > MAX_PERMIT_MS - 300) return;
    // A standalone permit can be queued behind one running write. React only
    // to successful commits, not an unresponsive API or an isolated read.
    voiceEvidence.counts.slowWrites++;
    slowWriteMs = t.write;
    slowCommitUntil = evidenceNow() + 15000;
    slowCommitBudget = Math.min(MAX_PERMIT_MS, Math.ceil(2 * t.write + 600));
  }

  function shouldWaitForWriter() {
    if (!activeJournalWrite) return false;
    const now = evidenceNow();
    if (now >= slowCommitUntil) return activeJournalWrite.timedOut;
    // Dispatch only when the remaining write and the next grant should fit
    // in the bounded permit window. A slow write cannot consume retry slots
    // for every following car while the journal is still locked.
    return 2 * slowWriteMs - (now - activeJournalWrite.ioAt) > MAX_PERMIT_MS - 500;
  }

  let tailMissUntil=0;
  function pairDelay(lane) {
    // A completed, already fenced round may share its final strict
    // transaction with a waiting first. ONLY that terminal job waits, never
    // a permit, cancellation, repeat, admission or a speculative next car.
    if (lane === storeLanes.journal && lane.q.length === 1 && lane.q[0].tailPair &&
        lane.urgentBurst < 3 && evidenceNow() >= slowCommitUntil && evidenceNow() >= tailMissUntil) {
      const now = Date.now();
      const waiting=announcementQueue.slice();
      sortAnnouncementQueue(waiting);
      const next=waiting[0];
      // Only affirmative, unexpired silent prefetch receipts qualify. Never
      // hold a journal job for a network miss, a repeat or a cold candidate.
      const age=evidenceNow()-next?.warmReadyTick;
      if (age>=0 && age<12000 && !next.needsPresence && eligibleQueuedFirst(next,now)) {
        lane.q[0].pairWindow=true;
        return lane.q[0].tailPair;
      }
    }
    if (lane !== storeLanes.journal || !lane.q[0]?.checkpoint || lane.urgentBurst >= 3
      || evidenceNow() >= slowCommitUntil || lane.q.some(j => j.urgent)) return 0;
    const current = currentAnnouncementEntry;
    let delay = IDLE_PAIR_WAIT_MS;
    if (current && !current.finished && current.audibleStarted) {
      const eta = (current.expectedAudioEnd || 0) - evidenceNow();
      if (current.cancelled || eta < -180 || eta > MAX_PAIR_WAIT_MS - 300) return 0;
      delay = eta + 300;
    }
    // Only coalesce if another car can use the checkpoint. Never wait for
    // a speculative arrival. A duration hint is not proof of playback.
    const due = Date.now() + delay;
    if (announcementQueue.some(e => e !== current && !e.needsPresence && !e.finished && !e.cancelled && e.readyAt <= due)) return delay;
    for (const row of journal.values()) if (row.phase === "pending") return delay;
    return 0;
  }

  function startStoreLane(lane) {
    if(lane.busy)return;
    lane.busy=true;
    void Promise.resolve().then(async()=>{
      while(lane.q.length) {
        const delay = pairDelay(lane);
        if (delay > 0) {
          await new Promise(resolve => {
            const timer = setTimeout(wake, delay);
            function wake() { clearTimeout(timer); lane.wake = null; resolve(); }
            lane.wake = wake;
          });
          if (!lane.q.length) break; // waiting jobs may have expired
        }
        // Grants preempt waiting jobs, never an in-flight transaction. Under
        // confirmed slow writes one head checkpoint may include the exact
        // authorization row. Never allow another admission to jump this grant.
        let index = 0;
        if (lane.urgentBurst < 3) {
          const i = lane.q.findIndex(j => j.urgent);
          if (i > 0 && (evidenceNow() < slowCommitUntil || lane.q[0].tailPair) && lane.q[0].checkpoint && !lane.q[i].paired) {
            lane.q[i].paired = true;
          } else if (i > 0) index = i;
        }
        const job=lane.q.splice(index,1)[0];
        // No quick grant (e.g. a cache miss): back off instead of paying
        // the coalescing window repeatedly on the same busy speaker.
        if (job.pairWindow && !lane.q.some(j=>j.urgent)) tailMissUntil=evidenceNow()+30000;
        lane.urgentBurst=job.urgent?lane.urgentBurst+1:0;
        try {job.resolve(await job.run());} catch(e){job.reject(e);}
      }
      lane.urgentBurst=0;lane.busy=false;
    });
  }

  function withStorage(mutator, meta={operation:"other",phase:"unspecified"},reservationLate=null,permitBudgetMs=DURABLE_TIMEOUT_MS) {
    const ev=voiceEvidence, t={id:`store-${WORKER_STARTED_AT}-${++ev.seq}`,meta,enter:evidenceNow(),started:null,end:null,io:null,ioAt:0,read:0,write:0,timedOut:false};
    ev.counts.submitted++;
    t.lane=meta.operation==="departure-history"?"history":"journal";
    const lane=storeLanes[t.lane],urgent=meta.operation==="journal"&&meta.phase==="authorized";
    const reserve = meta.operation === "reserve";
    const checkpoint = reserve || meta.operation === "journal";
    if (t.lane === "journal" && !checkpoint) openReservationBatch = null; // dedupe ordering barrier
    t.budgetMs = urgent ? permitBudgetMs
      : reserve && evidenceNow() < slowCommitUntil ? Math.min(MAX_RESERVE_MS, slowCommitBudget) : DURABLE_TIMEOUT_MS;
    const limit=t.lane==="journal"&&!urgent?STORAGE_QUEUE_LIMIT-4:STORAGE_QUEUE_LIMIT;
    if (lane.pending >= limit) {ev.counts.capacity++;storageIssue(t,"capacity");return Promise.reject(new Error("[durable-storage] queue-capacity"));}
    if(!storagePending)storageQueue=new Promise(resolve=>{resolveStorageIdle=resolve;});
    storagePending += 1;lane.pending++;
    ev.tracked.set(t.id,t);
    let started = false, expired = false, graceTimer = null;
    // Observe the original API promise; never replace it, retry it, or await a diagnostic.
    const io=(kind, fn)=>{
      t.io=kind;t.ioAt=evidenceNow();
      if (kind === "write" && t.lane === "journal") activeJournalWrite = t;
      const finish = () => {
        t[kind] += Math.max(0, evidenceNow() - t.ioAt);
        t.io = null;
        if (activeJournalWrite === t) { activeJournalWrite = null; wakeAnnouncementWorker(); }
      };
      try{const p=fn();Promise.resolve(p).then(finish,finish);return p;}catch(error){finish();throw error;}
    };
    let job;
    const operation = new Promise((resolve,reject)=>{
      job = { resolve, reject, urgent, checkpoint, tailPair:meta.tailPair||0, run: async () => {
        started = true;
        clearTimeout(graceTimer);
        t.started = evidenceNow();
        const result = await mutator(io, t.timedOut);
        noteJournalWrite(t);
        return result;
      }};
      lane.q.push(job);
      if (urgent || lane.q[0]?.tailPair) lane.wake?.();
      startStoreLane(lane);
    }).finally(() => {
      storagePending--;lane.pending--;t.end=evidenceNow();ev.tracked.delete(t.id);
      if(!storagePending && resolveStorageIdle){resolveStorageIdle();resolveStorageIdle=null;}
    });
    operation.then(value=>{
      ev.counts.success++;
      if(t.timedOut){ev.counts.lateSuccess++;storageIssue(t,"late-success");
        // Only admitted-but-not-enqueued work may be reconciled. A late grant
        // must NEVER issue a permit; callers already invalidated that attempt.
        if (reservationLate) {try{reservationLate(value, evidenceMs(t.end - t.enter));}catch{}}
      }
    }, error=>{
      if(expired&&!started)return;
      ev.counts.error++;
      if(t.timedOut){ev.counts.lateError++;storageIssue(t,"late-error",error);}else storageIssue(t,"error",error);
    });
    // A started Chrome write keeps ownership until it settles. Never reset the
    // chain on timeout: a late write must not overtake a newer admission.
    return boundedTask(operation, t.budgetMs, "durable-storage", ()=>{
      t.timedOut=true;
      if(started)ev.counts.timeoutRunning++;else ev.counts.timeoutQueued++;
      storageIssue(t,started?"timeout-running":"timeout-queued");
      if (!started) {
        const drop = () => {
          const index = lane.q.indexOf(job);
          if (index < 0) return;
          lane.q.splice(index, 1);
          expired = true;
          ev.counts.skippedExpired++;
          job.reject(new Error("[durable-storage] queued-operation-expired"));
        };
        // A measured disk commit can outlast the SSE reply window. Keep the
        // original order for at most one measured write, never for a permit.
        // The caller still times out normally. These admissions must prove
        // exact fresh presence both before and after the late transaction.
        if (reserve && evidenceNow() < slowCommitUntil && slowWriteMs > MAX_RESERVE_MS) {
          graceTimer = setTimeout(drop, Math.min(MAX_PERMIT_MS, slowWriteMs + 500) - t.budgetMs);
        } else drop();
      }
    });
  }

  function withLogStorage(mutator, statusBatch = false) {
    if (!statusBatch) logStatusBatch = null; // insertion/clear is a sequencing boundary
    if (logStoragePending >= STORAGE_QUEUE_LIMIT) {
      diag('voice-log-capacity', {}, { reason: 'log-write-backlog', pendingCount: logStoragePending });
      return Promise.resolve();
    }
    logStoragePending += 1;
    const operation = logStorageQueue.catch(() => undefined).then(mutator)
      .finally(() => { logStoragePending -= 1; });
    logStorageQueue = operation.catch(() => undefined);
    return operation;
  }

  function boundedTask(operation, timeoutMs, label, onBudget) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        callback(value);
      };
      const timer = setTimeout(() => {if (!settled && onBudget) {try {onBudget();} catch {}} finish(reject, new Error(`[${label}] timeout`));}, timeoutMs);
      Promise.resolve(operation).then(value => finish(resolve, value), error => finish(reject, error));
    });
  }

  async function loadJournal() {
    if (!journalLoadPromise) {
      journalLoadPromise = boundedTask(voiceState.get([JOURNAL_KEY,JOURNAL_GRANTS_KEY,HOLD_KEY.A,HOLD_KEY.B]), DURABLE_TIMEOUT_MS, "journal-read")
        .then(stored => {
          for (const zone of ["A", "B"]) {
            const saved = stored[HOLD_KEY[zone]];
            if (Number.isFinite(saved?.at) && saved.at <= Date.now() + 1000
              && saved.at > (withdrawn[zone]?.at || 0)
              && ["disabled-seen","ignored-zone","above-page-limit","below-page-threshold"].includes(saved.reason))
              withdrawn[zone] = saved;
          }
          let latestTurn = null;
          const ledger = stored[JOURNAL_GRANTS_KEY];
          const validLedger = ledger?.schema === 1 && typeof ledger.g === "string" && ledger.g.length > 0
            && Array.isArray(ledger.ids) && ledger.ids.every(id => typeof id === "string");
          grantGeneration = validLedger ? ledger.g : "";
          diskGrants = new Set(validLedger ? ledger.ids : []);
          checkpointRounds = new Map();
          for (let item of Array.isArray(stored[JOURNAL_KEY]) ? stored[JOURNAL_KEY] : []) {
            if (!item?.id || !normalizeCandidate(item.candidate)) continue;
            if (item.guard112) {
              const {guard112, ...clean} = item;
              // Terminal from an older version after downgrade remains terminal;
              // never use a stale sidecar to reopen a visit it has retired.
              if (clean.phase === "authorized" && validLedger && guard112.g === grantGeneration
                  && recoverablePhase(guard112.p) && Number.isInteger(clean.roundsCompleted)) {
                checkpointRounds.set(clean.id, clean.roundsCompleted);
                if (!diskGrants.has(clean.id)) clean.phase = guard112.p;
                else if (ledger.turn?.id === clean.id && ["A","B"].includes(ledger.turn.z)
                    && Number.isFinite(ledger.turn.rev) && Number.isFinite(ledger.turn.at)) {
                  clean.nextZone=ledger.turn.z;clean.nextTurnRevision=ledger.turn.rev;clean.updatedAt=ledger.turn.at;
                }
              }
              item = clean;
            }
            journal.set(item.id, item);
            if (["A", "B"].includes(item.nextZone) && (!latestTurn
              || (Number(item.nextTurnRevision) || 0) > (Number(latestTurn.nextTurnRevision) || 0)
              || ((Number(item.nextTurnRevision) || 0) === (Number(latestTurn.nextTurnRevision) || 0)
                && Number(item.updatedAt) > Number(latestTurn.updatedAt)))) latestTurn = item;
            if (["pending", "repeat-ready", "preparing", "authorized", "inflight"].includes(item.phase)) {
              startupNeedsReconcile = true;
              recoverableTasks.set(item.id, item);
            }
          }
          // The latest completed sentence can belong to a terminal task.
          // Restore the single speaker's turn once from all durable progress,
          // never from each pending row's unrelated insertion order.
          if (latestTurn) {
            nextAnnouncementZone = latestTurn.nextZone;
            nextTurnRevision = Number(latestTurn.nextTurnRevision) || 0;
          }
        }).catch(error => { journalLoadPromise = null; throw error; });
    }
    await journalLoadPromise;
  }

  function journalValues() {
    const now = Date.now(), cutoff = now - DEDUPE_TTL_MS;
    for (const [id, item] of journal) {
      if (item.phase === "terminal" && Number(item.updatedAt) < cutoff) { journal.delete(id); continue; }
      let row = item;
      if (item.phase !== "terminal" && now >= candidateExpiresAt(item.candidate)) {
        row = { ...item, phase: "terminal", updatedAt: now };
        journal.set(id, row);
        recoverableTasks.delete(id);
      }
      if (row.phase === "terminal" && row.record && row.candidate) {
        // A finished row is never enqueued again (also in 1.10.3). Keep its
        // visit identity, chronology, completed count and fair-turn watermark.
        // Speech text, retry plans and diagnostics already have their own log.
        const c = row.candidate;
        journal.set(id, { id, phase: "terminal", updatedAt: row.updatedAt, roundsCompleted: row.roundsCompleted,
          nextZone: row.nextZone, nextTurnRevision: row.nextTurnRevision,
          candidate: { plate: c.plate, zone: c.zone, eventKey: c.eventKey, visitKey: c.visitKey,
            entryAt: c.entryAt, recordId: c.recordId, receivedAt: c.receivedAt, detectedAt: c.detectedAt,
            diagnosticFrameId: c.diagnosticFrameId, ...timingFields(c) } });
      }
    }
    return [...journal.values()];
  }

  // All calls run on the serialized durable queue. Do NOT publish a memory
  // generation until its real multi-key write settles (not the caller timeout).
  async function writeJournalCheckpoint(io, extra = {}) {
    const seq = ++grantSeq;
    const g = grantEpoch + "-" + seq.toString(36);
    const rounds = new Map(), rows = journalValues().map(r => {
      if (!recoverablePhase(r.phase)) return r;
      rounds.set(r.id, r.roundsCompleted);
      return {...r, phase:"authorized", guard112:{g, p:r.phase}};
    });
    await io("write", () => voiceState.set({...extra, [JOURNAL_KEY]:rows,
      [JOURNAL_GRANTS_KEY]:{schema:1, g, ids:[]}}));
    committedCheckpoint = seq;
    grantGeneration=g; checkpointRounds=rounds; diskGrants=new Set();
  }

  async function writeGrant(io, row) {
    // Only a small receipt, no old completed vehicles and no reserialization
    // of the full journal on the latency-critical authorization path.
    const ids = new Set(diskGrants);ids.add(row.id);
    // Keep the latest fair-turn watermark that the older full authorization
    // snapshot would have carried, including after an unclean restart.
    const turn={id:row.id,z:row.nextZone,rev:row.nextTurnRevision,at:row.updatedAt};
    await io("write", () => voiceState.set({[JOURNAL_GRANTS_KEY]:
      {schema:1, g:grantGeneration, ids:[...ids],turn}}));
    diskGrants=ids;
  }

  function entryJournal(entry, phase) {
    return { id: entry.record.id, phase, candidate: entry.candidate, record: entry.record,
      roundsCompleted: entry.roundIndex, readyAt: entry.readyAt,
      durationMs: entry.durationMs, lastMode: entry.lastMode, fallbackReason: entry.fallbackReason,
      firstPreparationStartedAt: entry.firstPreparationStartedAt || 0,
      firstPreparedAt: entry.firstPreparedAt || 0, firstStartedAt: entry.firstStartedAt || 0,
      preparationRetries: entry.preparationRetries || 0,
      ...(entry.rosterNotBefore ? {rosterNotBefore:entry.rosterNotBefore} : {}),
      nextZone: nextAnnouncementZone, nextTurnRevision, updatedAt: Date.now() };
  }

  function persistEntry(entry, phase, metrics = null, completed = false) {
    // Mutate the authoritative memory state immediately, before awaiting I/O.
    // Every serialized write reads that latest state, so a late cancellation or
    // completion cannot be overwritten by an earlier queued progress snapshot.
    if (entry.finished || entry.cancelled || entry.stopAfterCurrentRoundReason) phase = "terminal";
    const id = entry.record.id, round = entry.roundIndex;
    const submitted = entryJournal(entry, phase), after = grantSeq;
    journal.set(id, submitted);
    // Admission (or the previous completed-round checkpoint) already records
    // precisely this unplayed round. Preparation cannot emit sound. Similarly
    // a granted permit is already a no-replay fence, even without a start callback.
    // Do not wait for the global disk twice to prove the very same boundary.
    if (phase === "preparing" && entry.confirmedRecoverableRound === round) return Promise.resolve();
    if (phase === "inflight" && entry.playbackAuthorized === true) return Promise.resolve();
    if (phase === "authorized" || phase === "terminal") entry.confirmedRecoverableRound = null;
    const meta=storeEvidenceContext("journal",phase,entry);
    if (completed && phase==="terminal" && entry.playbackAuthorized === true &&
        !entry.cancelled && !entry.stopAfterCurrentRoundReason && entry.dispatchLeadMs>=0 && entry.dispatchLeadMs<180)
      meta.tailPair=Math.min(210,Math.max(120,Math.ceil(entry.dispatchLeadMs*1.4+40)));
    const entered=metrics?evidenceNow():0;
    return withStorage(async io => {
      const started=metrics?evidenceNow():0;
      if (metrics) metrics.queueWaitMs=evidenceMs(started-entered);
      const row = journal.get(id);
      if (phase === "authorized") {
        if (row !== submitted || row.phase !== "authorized" || row.roundsCompleted !== round)
          throw new Error("[durable-storage] authorization-superseded");
        if (!row.candidate || Date.now() >= candidateExpiresAt(row.candidate))
          throw new Error("[durable-storage] authorization-expired");
      }
      // A full snapshot started AFTER this immutable row was staged and
      // committed successfully. The same object (or compacted terminal row)
      // is still current. This is a real durable fence, not a timed-out write.
      const covered = committedCheckpoint > after && (row === submitted
        || (phase === "terminal" && row?.phase === "terminal"));
      if (covered) {
        if(metrics)metrics.phase="covered";
        voiceEvidence.counts.coveredWrites++;
        if (phase === "authorized") voiceEvidence.counts.pairedGrants++;
      } else if (phase === "authorized" && grantGeneration && checkpointRounds.get(id) === round) {
        if(metrics)metrics.phase="grant";
        await writeGrant(io, row);
      } else {
        if(metrics)metrics.phase="checkpoint";
        await writeJournalCheckpoint(io);
      }
      if(metrics) metrics.operationMs=evidenceMs(evidenceNow()-started);
      // This runs even after a caller's budget expired. Only a still-current
      // recoverable row can supply proof; late callbacks never release a permit.
      if ((phase === "preparing" || phase === "repeat-ready") && journal.get(id) === row
        && row?.phase === phase && row.roundsCompleted === round) entry.confirmedRecoverableRound = round;
    }, meta, null, entry.offscreenAttempt?.permitBudgetMs);
  }

  function backoffStartupStop(status, error) {
    startupStopAcknowledged = false;
    startupStopFailures = Math.min(startupStopFailures + 1, 4);
    const delay = 1000 * 2 ** (startupStopFailures - 1);
    startupStopRetryAt = evidenceNow() + delay;
    voiceEvidence.recovery.retryDelayMs = delay;
    recoveryEvidence(status, error);
  }

  function requestStartupStop() {
    if (startupCancelPending) return startupCancelPending;
    if (evidenceNow() < startupStopRetryAt) {
      recoveryEvidence("retry-backoff");
      throw uncertainPlaybackError(new Error("旧音频停止握手正在退避，等待下一次恢复检查"));
    }
    voiceEvidence.recovery.transmissions++;
    recoveryEvidence("stop-requested");
    const raw = Promise.resolve().then(() => chrome.runtime.sendMessage({
      type:"B30_OFFSCREEN_CANCEL", all:true, recoveryEpoch:WORKER_STARTED_AT
    }));
    startupCancelPending = raw;
    // Only the ACTUAL Chrome promise can retire this command. Caller timeout,
    // lost status messages or an absent page observation cannot grant a retry
    // while the destructive command is still in flight.
    raw.then(r => {
      if (startupCancelPending !== raw) return;
      startupCancelPending=null;
      if (r?.ok === true) {
        startupStopAcknowledged=true;recoveryEvidence("stop-acknowledged");
      } else backoffStartupStop("stop-negative", r?.error || r?.status);
    }, error => {
      if (startupCancelPending !== raw) return;
      startupCancelPending=null;backoffStartupStop("stop-rejected",error);
    });
    return raw;
  }

  async function reconcileStartupAudio() {
    if (startupReconciled || !startupNeedsReconcile) return;
    if (startupReconcilePromise) return startupReconcilePromise;
    voiceEvidence.recovery.checks++;
    startupReconcilePromise = (async () => {
      if (startupCancelPending) {
        const result=await boundedTask(startupCancelPending, OFFSCREEN_CONTROL_TIMEOUT_MS, "startup-cancel");
        if (result?.ok !== true) throw uncertainPlaybackError(new Error("旧音频停止命令未获确认"));
      }
      if (await hasOffscreenDocument()) {
        if (!startupStopAcknowledged) {
          const stopped=await boundedTask(requestStartupStop(), OFFSCREEN_CONTROL_TIMEOUT_MS, "startup-cancel");
          if (stopped?.ok !== true) throw uncertainPlaybackError(new Error("旧音频未确认停止"));
        }
        let status=await boundedOffscreenControl({type:"B30_OFFSCREEN_STATUS"});
        const idle=s=>s?.ok===true && s.pendingCount===0 && s.activeCount===0;
        if (!idle(status)) {
          await new Promise(resolve=>setTimeout(resolve,60));
          status=await boundedOffscreenControl({type:"B30_OFFSCREEN_STATUS"});
        }
        if (!idle(status)) {
          // A clearly live old task after an ACK can need another cancellation,
          // but unknown/missing status is observational only: recheck, don't
          // infer the previous destructive command failed or release the gate.
          if (status?.ok === true && (status.pendingCount>0 || status.activeCount>0))
            backoffStartupStop("stop-still-busy");
          throw uncertainPlaybackError(new Error("旧音频页面未确认空闲"));
        }
      }
      try {chrome.tts.stop();} catch { /* Stop an earlier system fallback. */ }
      startupReconciled=true;voiceEvidence.recovery.retryDelayMs=0;recoveryEvidence("reconciled");
    })().catch(error=>{recoveryEvidence("check-failed",error);throw error;}).finally(()=>{startupReconcilePromise=null;});
    return startupReconcilePromise;
  }

  function samePopulationVisit(candidate, present) {
    if (candidate.plate !== present.plate || candidate.zone !== present.zone
      || areasConflict(candidate.areaNo, present.areaNo)) return false;
    if (!Number.isFinite(candidate.entryAt) || !Number.isFinite(present.entryAt)) return false;
    if (Number.isFinite(operationalEntryTime(candidate)) || Number.isFinite(operationalEntryTime(present))) {
      if (candidate.entryAt !== present.entryAt) return false;
    } else if (Math.abs(candidate.entryAt - present.entryAt) >= 1000) return false;
    return !(candidate.recordId && present.recordId && candidate.recordId !== present.recordId);
  }

  function recoveryPopulationIsFresh() {
    const pop = currentPopulation;
    return pop?.complete && pop.businessValid && pop.connected && pop.session
      && pop.snapshotAt > 0 && pop.snapshotAt <= Date.now() + 1000
      && pop.at >= WORKER_STARTED_AT && pop.at <= Date.now() + 1000 && Date.now() - pop.at <= 30000;
  }

  // Match the passenger model's supersession rule conservatively. A plate,
  // page count, changed ID or a snapshot-only observation is not sufficient.
  // Require a newer live receipt AND distinct trip evidence, with no matching
  // old visit in the latest complete, connected and business-valid population.
  function replacedByLiveVisit(c) {
    if (!c?.recordId || c.timeBasis !== "receipt" || !Number.isFinite(c.operationalEntryAt)
      || !Number.isFinite(c.entryAt) || !recoveryPopulationIsFresh()
      || currentPopulation.at < c.receivedAt
      || Math.max(currentPopulation.snapshotAt, currentPopulation.lastValidAt || 0) < c.operationalEntryAt) return false;
    let newer = false;
    for (const present of currentPopulation.active) {
      if (present.plate !== c.plate) continue;
      if (samePopulationVisit(c, present)) return false;
      if (present.timeBasis === "receipt" && present.recordId && present.recordId !== c.recordId
        && present.operationalEntryAt > c.operationalEntryAt && present.operationalEntryAt <= currentPopulation.at
        && Number.isFinite(present.entryAt) && present.entryAt - c.entryAt >= 1000) newer = true;
    }
    return newer;
  }

  function cancelReplacedBeforeStart(entry) {
    if (entry?.record && !entry.cancelled && !entry.finished && !entry.playbackAuthorized
      && !entry.audibleStarted && replacedByLiveVisit(entry.candidate)) {
      void cancelCampaigns([entry], "superseded").catch(() => undefined);
    }
  }

  function recoverAcceptedTasks() {
    if (recoveryPromise) return recoveryPromise;
    recoveryPromise = (async () => {
      await loadJournal();
      if (!recoverableTasks.size || !recoveryPopulationIsFresh()) return;
      await loadScreenState();
      await loadDepartureHistory();
      const settings = await liveSettings();
      await reconcileStartupAudio();
      if (!recoveryPopulationIsFresh()) return;
      let retiredOnRecovery = false;
      for (const [id, saved] of [...recoverableTasks]) {
        const candidate = normalizeCandidate(saved.candidate);
        const canRestore = ["pending", "repeat-ready", "preparing"].includes(saved.phase) && candidate
          && !(candidate.timingVersion === 198 && candidate.timeBasis === "snapshot-observed")
          && Date.now() < candidateExpiresAt(candidate) && voiceEligibility(candidate) === "eligible"
          && screenEnabled && settings.enabled && !announcementsPaused
          && !withdrawalStatus(candidate) && locationStatus(candidate) === "known"
          && saved.roundsCompleted < roundsForZone(settings, candidate.zone)
          && !departureBlocksCandidate(candidate) && pageGateAllows(settings, candidate.zone)
          && currentPopulation.active.some(present => samePopulationVisit(candidate, present));
        if (canRestore && saved.rosterNotBefore && currentPopulation.snapshotAt < saved.rosterNotBefore) continue;
        if (!canRestore) {
          retiredOnRecovery = true;
          recoverableTasks.delete(id);
          journal.set(id, { ...saved, phase: "terminal", updatedAt: Date.now() });
          void safeUpdateLog(id, "recovery-skipped", "", { nextRoundAt: 0,
            completionReason: ["inflight", "authorized"].includes(saved.phase) ? "uncertain-inflight-no-replay" : "recovery-ineligible" });
          continue;
        }
        try {
          const completion = enqueueAnnouncement(saved.record, candidate, settings, { ...saved, deferStart: true });
          recoverableTasks.delete(id);
          void completion.catch(() => undefined);
        } catch (error) {
          // Keep the durable recovery owner when live arrivals already filled
          // the zone. The next population heartbeat retries this same task.
          diag('recovery-wait', candidate, { logId: id, reason: error?.name === 'B30VoiceQueueFull' ? 'queue-full' : 'enqueue-failed' });
        }
      }
      // Restoring a pending task to memory does not change its disk state.
      // Only an actual retirement needs a recovery checkpoint.
      try { if (retiredOnRecovery) await withStorage(io=>writeJournalCheckpoint(io),storeEvidenceContext("recovery","checkpoint")); }
      finally {
        // Every recoverable row is visible before the first zone is selected.
        // Playback still requires its own durable inflight write before sound.
        wakeAnnouncementWorker();
        if (announcementQueue.length) void runAnnouncementWorker();
      }
    })().finally(() => { recoveryPromise = null; });
    return recoveryPromise;
  }

  // A stop is a live safety restriction even if the preference write fails.
  // Self-checks and display reconnects must not revive an older disk value.
  // The next confirmed setting replaces the restriction. No optimistic enable.
  let muting = { all:false, A:false, B:false };
  function restrictedSettings(value) {
    const next = normalizeSettings(value);
    if (muting.all) next.enabled = false;
    if (muting.A) next.repeatCount = next.repeatCountA = 0;
    if (muting.B) next.repeatCountB = 0;
    return next;
  }

  async function getSettings() {
    const revision = voiceSettingsRevision;
    const stored = await boundedTask(chrome.storage.local.get(SETTINGS_KEY), DURABLE_TIMEOUT_MS, "settings-read");
    if (!currentVoiceSettings || (revision === voiceSettingsRevision && !pendingSettings))
      currentVoiceSettings = restrictedSettings(stored[SETTINGS_KEY]);
    return { ...currentVoiceSettings };
  }

  // Live changes follow confirmed settings. Stops take effect immediately.
  // A normal arrival must not queue two unrelated storage reads per trip.
  let settingsLoad = null;
  function liveSettings() {
    if (currentVoiceSettings) return Promise.resolve({...currentVoiceSettings});
    if (!settingsLoad) settingsLoad = getSettings().finally(() => { settingsLoad = null; });
    return settingsLoad.then(settings => ({...(currentVoiceSettings || settings)}));
  }

  async function loadScreenState() {
    if (!screenStateLoaded) {
      const stored = await boundedTask(chrome.storage.local.get(SCREEN_SETTINGS_KEY), DURABLE_TIMEOUT_MS, "screen-read");
      // A storage event delivered during this read is newer than its snapshot.
      if (!screenStateLoaded) {
        screenEnabled = stored[SCREEN_SETTINGS_KEY]?.enabled !== false;
        screenStateLoaded = true;
      }
    }
    return screenEnabled;
  }

  // Serialize settings writes but never queue the emergency stop itself.
  // Increases (including turning a zone back on) require a successful write;
  // a delayed earlier "enable" cannot override a newer stop request.
  let settingsTail = Promise.resolve(), settingsIntent = 0, pendingSettings = 0;
  // Chrome can deliver the storage event after set() has resolved, including
  // after another save. Consume only outstanding echoes of our own writes.
  const settingEchoes = [];
  function discardSettingEcho(echo) {
    const i = settingEchoes.indexOf(echo);
    if (i >= 0) settingEchoes.splice(i, 1);
  }
  function commitSettings(settings) {
    const intent = ++settingsIntent;
    pendingSettings++;
    const task = settingsTail.then(async () => {
      const next = settings || { ...(await getSettings()), enabled:false };
      const echo = { key:JSON.stringify(next), at:Date.now() };
      settingEchoes.push(echo);
      if (settingEchoes.length > 16) settingEchoes.shift();
      try { await chrome.storage.local.set({ [SETTINGS_KEY]: next }); }
      catch (error) { discardSettingEcho(echo); throw error; }
      if (intent === settingsIntent) {
        muting = { all:false, A:false, B:false };
        await applyLiveVoiceSettings(next);
      }
      return next;
    }).finally(() => { pendingSettings--; });
    settingsTail = task.catch(() => undefined);
    return task;
  }
  async function saveSettings(value) {
    const settings = normalizeSettings(value), previous = currentVoiceSettings;
    let stopped;
    if (!settings.enabled) stopped = stopAll("settings-disabled", false);
    else if (settings.repeatCountA === 0 || settings.repeatCountB === 0) {
      if (!settings.repeatCountA) muting.A = true;
      if (!settings.repeatCountB) muting.B = true;
      if (!settings.repeatCountA && (!previous || previous.repeatCountA)) withdraw("A","ignored-zone");
      if (!settings.repeatCountB && (!previous || previous.repeatCountB)) withdraw("B","ignored-zone");
      if (previous && ((!settings.repeatCountA && previous.repeatCountA) || (!settings.repeatCountB && previous.repeatCountB))) {
        const a = settings.repeatCountA ? previous.repeatCountA : 0;
        stopped = applyLiveVoiceSettings({ ...previous, repeatCount:a, repeatCountA:a,
          repeatCountB:settings.repeatCountB ? previous.repeatCountB : 0 });
      }
    }
    await Promise.all([commitSettings(settings), stopped]);
    return settings;
  }

  function pruneDedupe(value, now = Date.now()) {
    const source = value && typeof value === "object" ? value : {};
    return Object.fromEntries(
      Object.entries(source)
        .filter(([, timestamp]) => now - Number(timestamp || 0) < DEDUPE_TTL_MS)
        .slice(-500),
    );
  }

  async function visitIndexSnapshot(io) {
    if(!visitIndexes)visitIndexes=await io("read",()=>voiceState.get([DEDUPE_KEY,RECENT_VISITS_KEY]));
    return visitIndexes;
  }
  function visitIndexCommitted(update) {
    // Never publish a speculative read/modify/write to subsequent calls. This
    // function runs on the real committed operation, even after a caller timeout.
    visitIndexes={...visitIndexes,...update};
  }
  function lateAdmissionCommitted(result, elapsedMs) {
    const id=result?.record?.id, saved=id&&journal.get(id), c=saved?.candidate;
    if(!saved||saved.phase!=="pending"||completionById.has(id)||recoverableTasks.has(id))return;
    const departure = matchingDeparture(c);
    const withdrawnStatus = withdrawalStatus(c);
    if (departure || withdrawnStatus || Date.now() >= candidateExpiresAt(c)) {
      const status = departure ? "cancelled-departure" : withdrawnStatus || "expired";
      journal.set(id, { ...saved, phase:"terminal", updatedAt:Date.now() });
      void safeUpdateLog(id, status, "", { roundsCompleted:0, nextRoundAt:0,
        ...(departure ? { departureAt:departure.detectedAt } : {}) });
      void withStorage(io => writeJournalCheckpoint(io), storeEvidenceContext("journal", status, null, c, id)).catch(() => undefined);
      return;
    }
    if (saved.record && elapsedMs > 0) lateAdmissionDelays.set(saved.record, elapsedMs);
    // The original request never got an ACK. Do not blindly enqueue stale or
    // departed work: use the existing restart path (complete, connected, valid,
    // recent population AND the exact same trip, age/pages/settings/exit fences).
    // Otherwise leave ownership with the original persistent SSE outbox.
    if(!recoveryPopulationIsFresh() || !currentPopulation.active.some(p=>samePopulationVisit(c,p)) ||
       currentPopulation.at < Number(c.receivedAt || 0)) return;
    if([...(activeCampaignsByPlate.get(c.plate)||[])].some(e=>!e.finished && !e.cancelled && !samePopulationVisit(e.candidate,c)))return;
    recoverableTasks.set(id,saved);
    diag("admission-late-commit",c,{logId:id,reason:"persisted-after-deadline-visit-confirmed"});
    void recoverAcceptedTasks().catch(()=>{});
  }

  function journalId(candidate) {
    let hash = 2166136261;
    for (const character of candidate.eventKey) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return `v190-${candidate.plate}-${candidate.zone}-${candidate.entryAt}-${(hash >>> 0).toString(36)}`;
  }

  function stageReservation({ candidate, announce }, now, dedupe, recentVisits) {
    const plateZoneKey = `recent:${candidate.plate}|${candidate.zone}`;
    const plateZoneCoolingDown = now - Number(dedupe[plateZoneKey] || 0) < PLATE_ZONE_COOLDOWN_MS;
    // An ID change alone can be a replay. Require a different raw entry time
    // as well as a later first receipt when the box clock has rolled back.
    const priorVisit = recentVisits[plateZoneKey] || [...journal.values()]
      .filter(item => item.candidate?.plate === candidate.plate && item.candidate?.zone === candidate.zone)
      .sort((a, b) => Number(visitOrderTime(b.candidate)) - Number(visitOrderTime(a.candidate)))[0]?.candidate;
    const distinctNewVisit = candidate.source === "sse" && candidate.liveEvent === true && candidate.eventType === "carin"
      && candidate.recordId && priorVisit?.recordId && candidate.recordId !== priorVisit.recordId
      && Number.isFinite(priorVisit.entryAt) && Number.isFinite(candidate.entryAt)
      && (Number.isFinite(operationalEntryTime(candidate))
        ? candidate.timeBasis === "receipt" && Math.abs(candidate.entryAt - priorVisit.entryAt) >= 1000
          && operationalEntryTime(candidate) > (operationalEntryTime(priorVisit)
            ?? Number(priorVisit.receivedAt || priorVisit.detectedAt || priorVisit.at || Infinity))
        : candidate.entryAt - priorVisit.entryAt >= 1000);
    // 同一辆车可能在上一趟离场后几十秒内再次真实入场。精确事件键仍然
    // 去重，但当新入场时间明确晚于最近离场时间时，不能被同区冷却吞掉。
    // A high-volume site can evict an exact key from the short dedupe map
    // before its task identity expires. Never replace a still-known visit
    // (particularly authorized/terminal) with a fresh pending reservation.
    const knownVisit = journal.get(journalId(candidate));
    if (knownVisit || dedupe[candidate.eventKey]
      || (plateZoneCoolingDown && !distinctNewVisit && !candidateClearlyFollowsRecentDeparture(candidate, priorVisit))) {
      const stamp = Number(dedupe[candidate.eventKey] || knownVisit?.updatedAt || dedupe[plateZoneKey]) || 0;
      diag('dedupe-hit',candidate,{reason:dedupe[candidate.eventKey]?'exact-event-key':knownVisit?'existing-task':'plate-zone-cooldown',
        sourceAt:stamp,elapsedMs:Math.max(0,now-stamp),status:dedupe[candidate.eventKey]?'eventKey':knownVisit?'taskId':'plate|zone'});
      return { duplicate: true, pending: knownVisit?.phase === "pending" && !recoverableTasks.has(knownVisit.id) ? knownVisit : null };
    }
    if (announce) {
      const zoneCount = [...journal.values()].filter(item => item.phase !== "terminal"
        && item.candidate.zone === candidate.zone && Date.now() < candidateExpiresAt(item.candidate)).length;
      if (zoneCount >= MAX_ACTIVE_CAMPAIGNS_PER_ZONE) return { queueFull: true };
    }
    dedupe[candidate.eventKey] = now;
    dedupe[plateZoneKey] = now;
    recentVisits[plateZoneKey] = { at: now, entryAt: candidate.entryAt, recordId: candidate.recordId, ...timingFields(candidate) };
    const result = { duplicate: false, reservedAt: now };
    if (announce) {
      const record = {
        id: journalId(candidate),
        engineVersion: "1.9.9",
        at: now,
        receivedAt: candidate.receivedAt, detectedAt: candidate.detectedAt, queuedAt: now,
        plate: candidate.plate,
        zone: candidate.zone,
        entryTime: candidate.entryTime,
        source: candidate.source,
        status: "queued",
        text: buildSpeechText(candidate),
      };
      result.record = record;
      journal.set(record.id, { id: record.id, phase: "pending", candidate, record,
        roundsCompleted: 0, readyAt: now, nextZone: nextAnnouncementZone, nextTurnRevision, updatedAt: now });
    }
    return result;
  }

  async function commitReservations(io, batch, late) {
    const stored = await visitIndexSnapshot(io), now = Date.now();
    if (batch === openReservationBatch) openReservationBatch = null;
    const dedupe = pruneDedupe(stored[DEDUPE_KEY], now);
    const recentVisits = Object.fromEntries(Object.entries(stored[RECENT_VISITS_KEY] || {})
      .filter(([, value]) => value && now - Number(value.at) < DEDUPE_TTL_MS).slice(-500));
    const results = [], records = [];
    try {
      // Only consecutive reservations not yet captured share one strict
      // transaction. Apply cooldown, capacity and visit identity in input order.
      for (const item of batch.items) {
        if (late) {
          const c = item.candidate, settings = currentVoiceSettings;
          if (!item.announce || !recoveryPopulationIsFresh() || currentPopulation.at < c.receivedAt
            || !currentPopulation.active.some(p => samePopulationVisit(c, p))
            || withdrawalStatus(c) || !settings?.enabled || !screenEnabled || announcementsPaused || !roundsForZone(settings, c.zone)
            || !pageGateAllows(settings, c.zone) || departureBlocksCandidate(c) || now >= candidateExpiresAt(c)) {
            results.push(null);
            continue;
          }
        }
        const result = stageReservation(item, now, dedupe, recentVisits);
        if (result.record) records.push(result.record);
        results.push(result);
      }
      if (results.some(r => r?.reservedAt)) {
        const many = batch.items.length > 1;
        const update = { [DEDUPE_KEY]: many ? pruneDedupe(dedupe, now) : dedupe,
          [RECENT_VISITS_KEY]: many ? Object.fromEntries(Object.entries(recentVisits).slice(-500)) : recentVisits };
        if (records.length) await writeJournalCheckpoint(io, update);
        else await io("write", () => voiceState.set(update));
        visitIndexCommitted(update);
        voiceEvidence.counts.batchedArrivals += batch.items.length - 1;
      }
    } catch (error) {
      // No partial admissions or ACKs. Failed writes retain no optimistic
      // dedupe state; SSE may retry every individual delivery.
      for (const record of records) journal.delete(record.id);
      visitIndexes = null;
      throw error;
    }
    if (records.length) {
      void withLogStorage(async () => {
        const storedLogs = await chrome.storage.local.get(LOG_KEY);
        const logs = Array.isArray(storedLogs[LOG_KEY]) ? storedLogs[LOG_KEY] : [];
        for (const record of records) if (!logs.some(item => item.id === record.id)) logs.unshift(record);
        await chrome.storage.local.set({ [LOG_KEY]: logs.slice(0, LOG_LIMIT) });
      }).catch(() => undefined);
    }
    return results;
  }

  async function reserveEvent(candidate, announce) {
    await loadJournal();
    const id = journalId(candidate), row = journal.get(id);
    // Simultaneous retransmissions share this exact trip's durable outcome,
    // not an optimistic ACK. A rejected commit rejects every attached sender.
    const owner = admissionOwners.get(id);
    if (owner) {
      const first = await owner;
      if (first.queueFull) return first;
      diag("dedupe-hit", candidate, { reason:"same-admission", status:"taskId" });
      return { duplicate:true, pending:null };
    }
    // Only an already admitted owner may shortcut the queue. An in-flight
    // reservation is provisional until its actual transaction commits.
    if (row && (row.phase !== "pending" || completionById.has(id) || recoverableTasks.has(id))) {
      diag("dedupe-hit", candidate, { reason:"existing-task", sourceAt:Number(row.updatedAt) || 0, status:"taskId" });
      return { duplicate:true, pending:null };
    }
    let batch = openReservationBatch;
    if (!batch || batch.items.length >= MAX_ACTIVE_CAMPAIGNS_PER_ZONE) {
      batch = { items:[] };
      openReservationBatch = batch;
      batch.promise = withStorage((io, late) => commitReservations(io, batch, late),
        storeEvidenceContext("reserve", "reserve", null, candidate, id),
        (results, elapsedMs) => results.forEach(result => lateAdmissionCommitted(result, elapsedMs))).finally(() => {
          if (batch === openReservationBatch) openReservationBatch = null;
        });
    }
    const index = batch.items.push({ candidate, announce }) - 1;
    const task = batch.promise.then(rows => rows[index]);
    admissionOwners.set(id, task);
    try { return await task; }
    finally { admissionOwners.delete(id); }
  }

  async function releaseReservation(candidate, reservedAt) {
    return withStorage(async io => {
      const stored = await visitIndexSnapshot(io);
      const dedupe = pruneDedupe(stored[DEDUPE_KEY]);
      for (const key of [candidate.eventKey, `recent:${candidate.plate}|${candidate.zone}`]) {
        if (dedupe[key] === reservedAt) delete dedupe[key];
      }
      try {await io("write",()=>voiceState.set({ [DEDUPE_KEY]: dedupe }));}
      catch(e){visitIndexes=null;throw e;}
      visitIndexCommitted({[DEDUPE_KEY]:dedupe});
    },storeEvidenceContext("release","release",null,candidate,journalId(candidate)));
  }

  function spokenPlate(plate) {
    return smoothSpokenPlate(plate);
  }

  function smoothSpokenPlate(plate) {
    const digits = "零一二三四五六七八九";
    const normalized = String(plate || "").replace(/[·•\s_-]/g, "").toUpperCase();
    // Match the approved Xiaoxiao whole-sentence preview and Bridge exactly.
    // Every letter remains Latin; adjacent spoken digits stay continuous.
    const tokens = [];
    let digitRun = "";
    for (const character of normalized) {
      if (/^[0-9]$/.test(character)) digitRun += digits[Number(character)];
      else {
        if (digitRun) { tokens.push(digitRun); digitRun = ""; }
        tokens.push(character);
      }
    }
    if (digitRun) tokens.push(digitRun);
    return tokens.join(" ");
  }

  function buildSystemSpeechText(candidate) {
    return `请车牌号为${smoothSpokenPlate(candidate.plate)}的乘客，前往${candidate.zone}区乘车。`;
  }

  function naturalPlate(plate) {
    return String(plate || "").replace(/[·•\s_-]/g, "").toUpperCase();
  }

  // Keep the original Native request sentence; Bridge owns final pronunciation.
  function buildSpeechText(candidate) {
    return `请车牌号为${naturalPlate(candidate.plate)}的乘客，前往${candidate.zone}区乘车。`;
  }

  function tokenAudioPath(character) {
    if (/^[A-Z]$/.test(character)) return `audio/xiaoxiao/letters/${character.toLowerCase()}.mp3`;
    if (/^[0-9]$/.test(character)) return `audio/xiaoxiao/digits/${character}.mp3`;
    const provinceIndex = PROVINCES.indexOf(character);
    if (provinceIndex >= 0) return `audio/xiaoxiao/provinces/p${String(provinceIndex).padStart(2, "0")}.mp3`;
    return "";
  }

  function buildTokenFallbackSegments(candidate) {
    const tokens = Array.from(candidate.plate);
    const paths = tokens.map(tokenAudioPath);
    if (paths.some((path) => !path)) return [];
    return [
      { path: "audio/xiaoxiao/phrases/please_plate_number_is.mp3", gapAfterMs: 20 },
      ...paths.map((path, index) => ({ path, gapAfterMs: index < paths.length - 1 ? 65 : 95 })),
      { path: "audio/xiaoxiao/phrases/passengers_go_to.mp3", gapAfterMs: 20 },
      { path: `audio/xiaoxiao/zones/${candidate.zone.toLowerCase()}.mp3`, gapAfterMs: 0 },
    ];
  }

  async function loadPlateManifest() {
    if (!plateManifestPromise) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      plateManifestPromise = boundedTask(fetch(chrome.runtime.getURL(PLATE_MANIFEST_PATH), {
        cache: "no-store", ...(controller ? { signal: controller.signal } : {}),
      })
        .then((response) => {
          if (!response.ok) throw new Error(`voice manifest ${response.status}`);
          return response.json();
        })
        .then((payload) => ({
          version: Number(payload?.version) || 0,
          expectedCount: Math.max(0, Number(payload?.expectedCount) || 0),
          generatedCount: Math.max(0, Number(payload?.generatedCount) || 0),
          failedCount: Math.max(0, Number(payload?.failedCount) || 0),
          plates: payload?.plates && typeof payload.plates === "object" ? payload.plates : {},
        }))
        , MANIFEST_TIMEOUT_MS, "plate-manifest")
        .catch((error) => {
          controller?.abort();
          plateManifestPromise = null;
          return { version: 0, expectedCount: 0, generatedCount: 0, failedCount: 0, plates: {}, error: String(error?.message || error) };
        });
    }
    return plateManifestPromise;
  }

  async function audioPlan(candidate) {
    // Every A/B plate now uses the chosen Xiaoxiao whole-sentence path. Old
    // bundled A recordings have not been auditioned for this pronunciation and
    // must not bypass the versioned dynamic cache. Keep token audio strictly as
    // the existing native-failure fallback; queues and cancellation are unchanged.
    return {
      mode: candidate.zone === "B" ? "zone-b-local" : "token-fallback",
      remoteEligible: true,
      speechText: buildSpeechText(candidate),
      segments: buildTokenFallbackSegments(candidate),
    };
  }

  async function offscreenApi(operation, label, mutation = false) {
    if (mutation && offscreenLifecycleMutation) {
      throw uncertainPlaybackError(new Error("[offscreen-api] 上一次音频页面创建或关闭尚未完成"));
    }
    const pending = Promise.resolve().then(operation);
    if (mutation) {
      offscreenLifecycleMutation = pending;
      // The underlying API may settle after our deadline. Keep its ownership
      // until then, so a late close can never destroy a replacement document.
      const release = () => { if (offscreenLifecycleMutation === pending) offscreenLifecycleMutation = null; };
      void pending.then(release, release);
    }
    let timer;
    try {
      return await Promise.race([pending, new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`[offscreen-api] ${label} timeout`)), OFFSCREEN_API_TIMEOUT_MS);
      })]);
    } catch (error) {
      throw uncertainPlaybackError(error);
    } finally { clearTimeout(timer); }
  }

  function canObservePlayer() {
    return Boolean(chrome.offscreen?.hasDocument ||
      (chrome.offscreen?.createDocument && (chrome.runtime?.getContexts || globalThis.clients?.matchAll)));
  }

  async function hasOffscreenDocument() {
    if (chrome.offscreen?.hasDocument) return offscreenApi(() => chrome.offscreen.hasDocument(), "hasDocument");
    if (chrome.runtime?.getContexts) {
      const contexts = await offscreenApi(() => chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)],
      }), "getContexts");
      return contexts.length > 0;
    }
    if (globalThis.clients?.matchAll) {
      const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
      const windowClients = await offscreenApi(() => globalThis.clients.matchAll({
        includeUncontrolled: true,
        type: "window",
      }), "matchAll");
      return windowClients.some((client) => client.url === offscreenUrl);
    }
    return false;
  }

  async function ensureOffscreenDocument(knownAbsent = false) {
    if (!chrome.offscreen?.createDocument) throw new Error("Chrome版本不支持离屏音频播放");
    if (!knownAbsent && await hasOffscreenDocument()) return;
    if (!offscreenCreationPromise) {
      offscreenCreationPromise = offscreenApi(() => chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ["AUDIO_PLAYBACK"],
        justification: "播放场站车辆到达本地自然语音",
      }), "createDocument", true).catch((error) => {
        if (!/single offscreen|already exists/i.test(String(error?.message || error))) throw error;
      }).finally(() => { offscreenCreationPromise = null; });
    }
    await offscreenCreationPromise;
  }

  function withOffscreenLease(operation) {
    const result = offscreenCommandLease.catch(() => undefined).then(operation);
    offscreenCommandLease = result.catch(() => undefined);
    return result;
  }

  function boundedOffscreenMessage(message, timeoutMs, command = false) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        callback(value);
      };
      const timer = setTimeout(() => {
        const error = new Error(`[${command ? "offscreen-response-timeout" : "offscreen-control"}] ${message.type} timeout`);
        if (command) error.name = "B30OffscreenResponseTimeout";
        finish(reject, error);
      }, timeoutMs);
      Promise.resolve().then(() => chrome.runtime.sendMessage(message))
        .then(value => finish(resolve, value), error => finish(reject, error));
    });
  }

  function boundedOffscreenControl(message) {
    return boundedOffscreenMessage(message, OFFSCREEN_CONTROL_TIMEOUT_MS);
  }

  function isOffscreenChannelFailure(error) {
    return error?.name === "B30OffscreenResponseTimeout"
      || /message (?:port|channel).*closed|(?:receiving end|receiver) does not exist|could not establish connection|extension context invalidated|asynchronous response.*channel closed/i
      .test(String(error?.message || error));
  }

  function uncertainPlaybackError(error) {
    const failure = new Error(`[offscreen-playback-uncertain] 音频通道状态未确认，已停止后续派发，无法确认完整播放；不自动重播：${String(error?.message || error).slice(0, 220)}`);
    failure.name = "B30PlaybackUncertain";
    return failure;
  }

  function retryableBeforePlayError(error, reason = "preparation-temporary-failure") {
    const failure = new Error(`[before-play-retryable] ${String(error?.message || error).slice(0, 220)}`);
    failure.name = "B30PlaybackRetryable";
    failure.reason = reason;
    failure.safeNotStarted = true;
    return failure;
  }

  function traceOffscreenLifecycle(status, details = {}) {
    try {
      const result = globalThis.B30NativeVoiceTransport?.recordTrace?.({
        at: Date.now(), stage: "offscreen-lifecycle", status, ...details,
      });
      if (result?.catch) void result.catch(() => undefined);
    } catch { /* Diagnostics must never hold the speaker. */ }
  }

  function holdPlayer(error, failedProbe = false) {
    revokeHandoffSlot();
    const s=playerRecovery;
    if (s.blocked && !failedProbe) return;
    if (!s.blocked) s.since=Date.now();
    s.blocked=true; s.failures=Math.min(s.failures+1,PLAYER_RECOVERY_DELAYS.length);
    s.reason=String(error?.message||error).slice(0,220);
    const wait=PLAYER_RECOVERY_DELAYS[s.failures-1]; s.nextTick=evidenceNow()+wait;
    traceOffscreenLifecycle(failedProbe?"recovery-probe-deferred":"recovery-hold",{reason:s.reason,durationMs:wait});
  }

  function requireIdleStatus(status) {
    if (status?.ok!==true || status.pendingCount!==0 || status.activeCount!==0)
      throw uncertainPlaybackError(new Error("[offscreen-status] 旧播放器未确认空闲"));
  }

  // Both probes run under the same dispatch lease. Even the short cache
  // flush can straddle Chrome's lifetime deadline. Do not turn an ambiguous
  // control failure into permission to talk via another output path.
  async function probeIdleBeforeDispatch(renewCheck = "") {
    const query = {type:"B30_OFFSCREEN_STATUS"};
    let status, recreated = false;
    try { status = await boundedOffscreenControl(renewCheck ? {...query,renewCheck} : query); }
    catch (error) {
      // Chrome may reclaim the document between hasDocument() and the probe.
      // Recreate only once absence is observed; an unresponsive live document
      // may still contain sound and is never closed speculatively.
      if (isOffscreenChannelFailure(error) && canObservePlayer() && !await hasOffscreenDocument()) {
        recreated=true;
        await ensureOffscreenDocument(true);
        traceOffscreenLifecycle("recreated-after-probe", { error: String(error?.message || error) });
        try { status=await boundedOffscreenControl(query); }
        catch (secondError) { throw uncertainPlaybackError(secondError); }
      } else {
        // A page with unknown status might still be audible.
        throw uncertainPlaybackError(error);
      }
    }
    requireIdleStatus(status);
    if (renewCheck) {
      const samePlayer = status.instanceId===renewCheck;
      if (!status.instanceId || (recreated ? samePlayer : !samePlayer))
        throw uncertainPlaybackError(new Error("音频页身份变化与预期不符，等待重新核对"));
    }
    return {status,recreated};
  }

  async function prepareOffscreenDocument(forceRenew = false) {
    if (offscreenLifecycleMutation) {
      throw uncertainPlaybackError(new Error("[offscreen-api] 上一次音频页面创建或关闭尚未结束，请等待浏览器完成"));
    }
    const existed = await hasOffscreenDocument();
    if (!existed) await ensureOffscreenDocument(true);
    const {status,recreated}=await probeIdleBeforeDispatch();
    const originalStillExists=existed && !recreated;
    // Chrome can close an AUDIO_PLAYBACK document in the gap between a
    // successful probe and the first audible sample. Only the receiver can
    // time its silence across worker restarts. Renew under the shared lease
    // BEFORE creating a dispatch/permit, never because a start ACK is missing.
    const aging = Number.isFinite(status.idleMs)
      && status.idleMs >= OFFSCREEN_QUIET_RENEW_MS-grantOverhead(evidenceNow());
    const atRisk = reclaimRisk(playerSample(status));
    if ((forceRenew || aging || atRisk) && originalStillExists && chrome.offscreen?.closeDocument && status.instanceId) {
      if (atRisk && !forceRenew) {
        const again=await probeIdleBeforeDispatch(status.instanceId);
        if (again.recreated) return playerSample(again.status);
      }
      try { await offscreenApi(() => chrome.offscreen.closeDocument(), "closeDocument", true); }
      catch (error) {
        // The browser may have reaped the exact idle page after its reply.
        // Never create a replacement under a timed-out, still-live close.
        if (offscreenLifecycleMutation || await hasOffscreenDocument()) throw error;
      }
      await ensureOffscreenDocument();
      let fresh;
      try {
        fresh = await boundedOffscreenControl({type:"B30_OFFSCREEN_STATUS"});
        requireIdleStatus(fresh);
        if ((aging || atRisk) && (!fresh.instanceId || fresh.instanceId === status.instanceId))
          throw Error("[offscreen-status] 空闲音频页面尚未完成更换");
      } catch (error) { throw uncertainPlaybackError(error); }
      traceOffscreenLifecycle(forceRenew ? "renewed-after-channel-error" : atRisk ? "renewed-before-reclaim" : "renewed-before-idle-expiry",
        {previousInstanceId:String(status.instanceId).slice(0,120), instanceId:fresh.instanceId, idleMs:status.idleMs,
          playerAgeMs:status.playerAgeMs,silentSink:status.silentSink===true});
      return playerSample(fresh);
    }
    return playerSample(status);
  }

  // One queue-wide, read-only recovery probe. A timed-out close/create retains
  // ownership until the actual Chrome operation settles; no later vehicle can
  // send PLAY, schedule fallback speech, or consume another retry just to probe.
  function probeSharedPlayer() {
    const s=playerRecovery;
    if (!s.blocked) return Promise.resolve(true);
    if (s.probe) return s.probe;
    if(evidenceNow()<s.nextTick) return Promise.resolve(false);
    s.probe=withOffscreenLease(async()=>{
      try{
        if(offscreenLifecycleMutation) throw Error("播放器创建或关闭仍在进行");
        if(await hasOffscreenDocument()) requireIdleStatus(await boundedOffscreenControl({type:"B30_OFFSCREEN_STATUS"}));
        s.blocked=false;s.failures=0;s.nextTick=0;s.reason="";s.since=0;
        traceOffscreenLifecycle("recovery-cleared"); return true;
      }catch(e){holdPlayer(e,true);return false;}
    }).finally(()=>{s.probe=null;});
    return s.probe;
  }

  async function stopExactOffscreenAttempt(attempt) {
    if (!await hasOffscreenDocument()) {attempt.observedMissing=true;return true;}
    try {
      const stopped = await boundedOffscreenControl({
        type: "B30_OFFSCREEN_CANCEL", playbackId: attempt.playbackId,
        operationId: attempt.operationId, attemptId: attempt.attemptId,
      });
      if (stopped?.ok === true && (stopped.matched === true
        || (stopped.pendingCount === 0 && stopped.activeCount === 0))) return true;
    } catch { /* Absence below can still prove the old audio page has gone. */ }
    const gone=!await hasOffscreenDocument();
    if(gone)attempt.observedMissing=true;
    return gone;
  }

  async function sendOffscreenPlayback(payload, entry) {
    requireRosterBeforeDispatch(entry);
    const requestedAt=Date.now();
    // Manual tests run only with no pending production. They must also be able
    // to clear a previously blocked idle player when there is no queue to wake
    // the worker; never wait on the shared probe from INSIDE its own lease.
    if (playerRecovery.blocked && !await probeSharedPlayer())
      throw uncertainPlaybackError(new Error("共享播放器正在恢复"));
    return withOffscreenLease(async () => {
      const leaseAt=Date.now();
      if (entry) assertCampaignActive(entry);
      if(playerRecovery.blocked) throw uncertainPlaybackError(new Error("共享播放器正在恢复"));
      const canHandoff=stationHandoffCandidate(entry,payload);
      let previous=canHandoff && handoffSlot && evidenceNow()<handoffSlot.until?handoffSlot:null;
      if(reclaimRisk(previous?.sample))previous=null;
      revokeHandoffSlot();
      const revision=handoffRevision;
      let sample=previous?previous.sample:await prepareOffscreenDocument();
      const documentReadyAt=Date.now();
      if (entry) assertCampaignActive(entry);
      const operationId = `op-${Date.now()}-${++offscreenOperationSequence}-${Math.random().toString(36).slice(2, 10)}`;
      // Retrying a lost browser channel does not grant another upstream budget.
      const deadlineAt = payload.type === "B30_OFFSCREEN_DYNAMIC_PLAY" ? Date.now() + 8000 : 0;
      for (let number = 0; number < 2; number += 1) {
        if (entry) assertCampaignActive(entry);
        requireRosterBeforeDispatch(entry);
        const attempt = { operationId, attemptId: `${operationId}:try${number}`, playbackId: payload.playbackId,
          authorized: false, invalidated: false };
        attempt.permitBudgetMs = entry?.roundIndex === 0 && evidenceNow() < slowCommitUntil
          ? slowCommitBudget : DURABLE_TIMEOUT_MS;
        offscreenAttemptsById.set(attempt.attemptId, attempt);
        attempt.dispatchTick=evidenceNow();
        if (entry) entry.offscreenAttempt = attempt;
        diag('playback-dispatch',entry?.candidate||{},{logId:entry?.record?.id||'',playbackId:payload.playbackId,operationId,attemptId:attempt.attemptId,deadlineAt,status:payload.type,
          ...(number===0?{queueWaitMs:Math.max(0,leaseAt-requestedAt),operationMs:Math.max(0,documentReadyAt-leaseAt)}:{})});
        try {
          const message={ ...payload, logId:entry?.record?.id||"", workerEpoch: PRODUCTION_EPOCH, operationId,
            attemptId:attempt.attemptId,permitReplyMs:attempt.permitBudgetMs+1300,stationHandoff:canHandoff,...(deadlineAt ? {deadlineAt}:{}) };
          let response;
          if(previous && number===0){
            const proof=previous;previous=null;
            response=await boundedOffscreenMessage({...message,type:"B30_OFFSCREEN_HANDOFF",playType:payload.type,
              handoffTicket:proof.ticket,handoffInstance:proof.instanceId},OFFSCREEN_COMMAND_TIMEOUT_MS,true);
            if(response?.status==="handoff-recheck" && response.safeNotStarted===true
                && !attempt.authorized && !entry?.playbackAuthorized && !entry?.audibleStarted) {
              diag("offscreen-lifecycle",entry.candidate,{status:"handoff-recheck",logId:entry.record.id,attemptId:attempt.attemptId});
              sample=await prepareOffscreenDocument();assertCampaignActive(entry);
              response=await boundedOffscreenMessage(message,OFFSCREEN_COMMAND_TIMEOUT_MS,true);
            }else if(!response || typeof response.ok!=="boolean" || response.status==="handoff-recheck"){
              throw new Error("message channel closed: invalid handoff response");
            }else if(response.ok===true){
              diag("offscreen-lifecycle",entry.candidate,{status:"confirmed-handoff",logId:entry.record.id,attemptId:attempt.attemptId});
            }
          }else response=await boundedOffscreenMessage(message,OFFSCREEN_COMMAND_TIMEOUT_MS,true);
          if(response?.ok===true)acceptHandoffReceipt(response.handoffReceipt,entry,payload,attempt,revision);
          if(!attempt.authorized&&response?.ok!==true)diag('preparation-end',entry?.candidate||{},{logId:entry?.record?.id||'',playbackId:payload.playbackId,operationId,attemptId:attempt.attemptId,status:'failed',reason:response?.error||response?.status||'no-response'});
          if (attempt.rosterStop && await recheckRosterStop(entry, attempt, response)) {
            throw retryableBeforePlayError("重连前已确认撤销，等待同一趟车在场", "first-roster-pending");
          }
          // A committed grant normally forbids retry. Only the exact, still
          // current player's final reply, before any source.start(), can
          // retract that fence. A missing, stale or generic failure cannot.
          const proofRequired = response?.reason === "authorization-transport-failed"
            || response?.reason === "authorization-window-expired"
            || response?.reason === "audio-clock-before-start";
          if (proofRequired && response.ok === false && response.status === "retryable-before-play"
            && response.retryable === true && response.safeNotStarted === true && response.noSourceScheduled === true
            && response.attemptId === attempt.attemptId && response.playbackId === attempt.playbackId
            && entry && entry === currentAnnouncementEntry && entry.offscreenAttempt === attempt
            && !attempt.invalidated && entry.playbackId === attempt.playbackId && entry.roundIndex === 0
            && !entry.audibleStarted && !entry.firstStartedAt && !entry.cancelled && !entry.finished) {
            attempt.invalidated = true;
            attempt.authorized = entry.playbackAuthorized = entry.roundMayHavePlayed = false;
            entry.confirmedRecoverableRound = null;
            diag("permit-retracted", entry.candidate, { logId:entry.record.id, playbackId:attempt.playbackId,
              attemptId:attempt.attemptId, reason:response.reason });
            const failure = retryableBeforePlayError(response.error || response.reason, response.reason);
            // Only this matched final no-source proof can enable the
            // shortened first cold retry. Generic playback errors cannot.
            if (response.reason === "audio-clock-before-start") failure.clockRetracted=true;
            if (response.reason === "authorization-window-expired") failure.permitAgeMs = response.permitAgeMs;
            throw failure;
          }
          if (response?.reason === "first-roster-pending" && attempt.rosterDenied && entry?.cancelled)
            throw campaignCancelledError();
          if (response?.reason === "first-roster-pending" && (!attempt.rosterDenied
            || response.attemptId !== attempt.attemptId || response.ok !== false
            || entry?.offscreenAttempt !== attempt || !beforeFirstPermit(entry)))
            throw uncertainPlaybackError(new Error("重连前的播放申请身份未确认"));
          if (!proofRequired && response?.status === "retryable-before-play" && response.retryable === true
            && response.safeNotStarted === true && !attempt.authorized
            && !entry?.playbackAuthorized && !entry?.audibleStarted) {
            // This is an explicit negative permit, not a lost positive reply.
            // Retire the attempt before releasing the shared speaker. A late
            // permission request cannot become valid during the later retry.
            attempt.invalidated = true;
            if (entry) entry.roundMayHavePlayed = false;
            throw retryableBeforePlayError(response.error || response.reason, response.reason);
          }
          if (response?.status === "authorization-uncertain") {
            attempt.invalidated = true;
            const stopped = await stopExactOffscreenAttempt(attempt);
            if (!attempt.authorized && !entry?.playbackAuthorized && !entry?.audibleStarted && stopped) {
              throw retryableBeforePlayError(response.error || "播放授权通信暂时失败", "authorization-transport-failed");
            }
            throw uncertainPlaybackError(new Error(response.error || "播放授权响应未确认"));
          }
          // A vehicle leaving mid-sentence is not a lost player. The fade
          // still owns the speaker. Release ONLY on the exact final response
          // plus an idle reply from the same instance, under the same lease.
          // Do not undo its permit or replay any part of the cancelled trip.
          if (attempt.authorized && entry?.cancelled && entry.cancelReason === "departure"
            && response?.ok === false && response.status === "cancelled"
            && response.playbackId === attempt.playbackId && response.attemptId === attempt.attemptId
            && response.operationId === operationId && response.instanceId
            && entry.offscreenAttempt === attempt && entry === currentAnnouncementEntry) {
            const idle = await boundedOffscreenControl({type:"B30_OFFSCREEN_STATUS"}).catch(()=>null);
            if (idle?.ok === true && idle.instanceId === response.instanceId
              && idle.pendingCount === 0 && idle.activeCount === 0) {
              diag("offscreen-lifecycle",entry.candidate,{status:"departure-idle-confirmed",
                logId:entry.record.id, playbackId:attempt.playbackId, attemptId:attempt.attemptId,
                operationId, instanceId:idle.instanceId});
              return response;
            }
          }
          // Offscreen业务失败通过正常消息响应返回，而不是Promise reject。
          // 若播放许可此前已经提交，该失败同样处于“可能已经出声”的
          // 不确定区间，必须在离开本层前阻断所有兜底。
          if (response?.ok !== true && (attempt.authorized || entry?.audibleStarted)) {
            traceOffscreenLifecycle("playback-uncertain", { operationId, attemptId: attempt.attemptId,
              playbackId: payload.playbackId, zone: payload.zone || entry?.candidate?.zone || "",
              authorized: attempt.authorized, started: entry?.audibleStarted === true,
              responseStatus: String(response?.status || "error").slice(0, 80),
              error: String(response?.error || "音频页返回失败").slice(0, 220) });
            throw uncertainPlaybackError(new Error(response?.error || "音频页返回失败"));
          }
          return response;
        } catch (error) {
          diag('preparation-attempt-error',entry?.candidate||{},{logId:entry?.record?.id||'',playbackId:payload.playbackId,operationId,attemptId:attempt.attemptId,reason:String(error?.message||error),authorized:attempt.authorized});
          if (error?.name === "B30PlaybackRetryable") throw error;
          if (error?.name === "B30PlaybackUncertain") throw error;
          // 播放许可是不可逆边界。许可提交后，即使返回的是普通播放
          // 超时/解码尾部异常而不是“消息通道关闭”，声音也可能已经
          // 完整或部分播出；此时绝不能再进入机械或系统兜底，否则同一
          // 轮会被听成两遍。
          if (!isOffscreenChannelFailure(error) && (attempt.authorized || entry?.audibleStarted)) {
            traceOffscreenLifecycle("playback-uncertain", { operationId, attemptId: attempt.attemptId,
              playbackId: payload.playbackId, zone: payload.zone || entry?.candidate?.zone || "",
              authorized: attempt.authorized, started: entry?.audibleStarted === true,
              error: String(error?.message || error) });
            throw uncertainPlaybackError(error);
          }
          if (!isOffscreenChannelFailure(error)) throw error;
          // Invalidate before I/O: even a very late old response can no longer
          // obtain a playback permit while we determine whether recovery is safe.
          attempt.invalidated = true;
          const lostAt=evidenceNow(),age=sample?lostAt-sample.born:-1;
          const stopped = await stopExactOffscreenAttempt(attempt);
          if (entry) assertCampaignActive(entry);
          if((attempt.authorized||entry?.audibleStarted) && attempt.observedMissing && !offscreenLifecycleMutation
              && error?.name!=="B30OffscreenResponseTimeout" && age>=28000 && age<=32000) {
            // Never replay the uncertain round. Guard only subsequent requests
            // for this worker, without refreshing the passenger page.
            reclaimWatchUntil=lostAt+300000;
            traceOffscreenLifecycle("reclaim-window-observed",{instanceId:sample.id,playerAgeMs:Math.floor(age),
              silentSink:sample.silentSink,zone:payload.zone,attemptId:attempt.attemptId});
          }
          // A start notification is best-effort. The synchronous permit commit
          // is the stronger evidence that sound may already have begun.
          if (attempt.authorized || entry?.audibleStarted || !stopped) {
            traceOffscreenLifecycle("playback-uncertain", { operationId, attemptId: attempt.attemptId,
              playbackId: payload.playbackId, zone: payload.zone || entry?.candidate?.zone || "",
              authorized: attempt.authorized, stopped, error: String(error?.message || error) });
            throw uncertainPlaybackError(error);
          }
          if (number > 0 || (deadlineAt && deadlineAt - Date.now() < 250)) throw error;
          sample=await prepareOffscreenDocument(true);
          traceOffscreenLifecycle("recovered-before-play", { operationId, attemptId: attempt.attemptId,
            playbackId: payload.playbackId, zone: payload.zone || entry?.candidate?.zone || "",
            deadlineAt, error: String(error?.message || error) });
        } finally {
          attempt.invalidated = true;
          offscreenAttemptsById.delete(attempt.attemptId);
          if (entry?.offscreenAttempt === attempt) entry.offscreenAttempt = null;
        }
      }
      throw new Error("[offscreen-recovery] 音频页面恢复未完成");
    }).catch(error=>{
      if (error?.name==="B30PlaybackUncertain") holdPlayer(error);
      throw error;
    });
  }

  async function playLocalPlan(plan, settings, entry = null) {
    if (!plan.segments.length) throw new Error("车牌包含本地语音库不支持的字符");
    if (entry) assertCampaignActive(entry);
    const response = await sendOffscreenPlayback({
      type: "B30_OFFSCREEN_PLAY",
      playbackId: entry?.playbackId || "",
      requireAuthorization: Boolean(entry),
      zone: entry?.candidate?.zone || "",
      plate: entry?.candidate?.plate || "",
      segments: plan.segments,
      volume: settings.volume,
    }, entry);
    if (response?.status === "cancelled") throw campaignCancelledError();
    if (!response?.ok) throw new Error(response?.error || "本地自然语音播放失败");
    return { ...response, mode: plan.mode };
  }

  async function playDynamicNatural(candidate, plan, settings, entry = null) {
    if (entry) assertCampaignActive(entry);
    const response = await sendOffscreenPlayback({
      type: "B30_OFFSCREEN_DYNAMIC_PLAY",
      playbackId: entry?.playbackId || "",
      requireAuthorization: Boolean(entry),
      plate: candidate.plate,
      zone: candidate.zone,
      text: plan.speechText,
      // Only production may choose a silent, local fallback before the native
      // deadline. A real waiting first shortens the grace period, not a test,
      // expired visit, disabled zone, or another vehicle's due repeat.
      ...(entry?.record && !entry.testId && !entry.diagnosticMode && plan.segments.length ? {
        busyFallback:plan.segments,
        naturalGrace:announcementQueue.some(e=>eligibleQueuedFirst(e,Date.now())) ? "busy" : "normal",
        keepForRepeat:entry.roundIndex + 1 < entry.settings.repeatCount,
      } : {}),
      volume: settings.volume,
      // This value is enforced again in offscreen.js. Keeping it in the message
      // makes the adapter contract explicit and easy to test.
      timeoutMs: entry?.diagnosticMode === "online" ? 12000 : 8000,
      ...(entry?.diagnosticMode === "online" ? {
        diagnosticMode: "online", bypassCache: true, forceRefresh: true, testId: entry.testId,
      } : {}),
    }, entry);
    if (response?.status === "cancelled") throw campaignCancelledError();
    if (!response?.ok) throw new Error(response?.error || "联网自然语音生成失败");
    return response;
  }

  const LOG_FIRST_FIELDS = ["receivedAt","queuedAt","firstPreparationStartedAt","firstPreparedAt","firstStartedAt"];
  async function updateLog(logId, status, errorMessage = "", details = null) {
    const saved=journal.get(logId);
    diag('campaign-status',saved?.candidate,{logId,status,reason:errorMessage,...details});
    // Control-panel rows are a latest-state view. Timelines above are still
    // emitted individually. Batch only contiguous log updates; an insertion
    // is a barrier so a new trip's updates cannot precede its own log record.
    let group = logStatusBatch;
    if (!group || (!group.rows.has(logId) && group.rows.size >= LOG_LIMIT)) {
      group = {rows:new Map(), promise:null};
      logStatusBatch = group;
      group.promise = withLogStorage(async () => {
        try {
          const stored = await chrome.storage.local.get(LOG_KEY);
          if (logStatusBatch === group) logStatusBatch = null;
          const logs = Array.isArray(stored[LOG_KEY]) ? stored[LOG_KEY] : [];
          let changed = false;
          for (const record of logs) {
            const patch = group.rows.get(record.id);
            if (!patch) continue;
            changed = true;
            for (const key of LOG_FIRST_FIELDS) if (record[key]) delete patch[key];
            Object.assign(record, patch);
          }
          if (changed) await chrome.storage.local.set({[LOG_KEY]:logs.slice(0,LOG_LIMIT)});
        } finally { if (logStatusBatch === group) logStatusBatch = null; }
      }, true);
      group.promise.then(() => { if (logStatusBatch === group) logStatusBatch = null; },
        () => { if (logStatusBatch === group) logStatusBatch = null; });
    }
    const patch = group.rows.get(logId) || {};
    patch.status = status;
    patch.updatedAt = Date.now();
    if (errorMessage) patch.errorMessage = String(errorMessage).slice(0,180);
    if (details && typeof details === "object") {
      for (const [key,value] of Object.entries(details))
        if (!LOG_FIRST_FIELDS.includes(key) || !patch[key]) patch[key]=value;
    }
    group.rows.set(logId,patch);
    return group.promise;
  }

  async function safeUpdateLog(logId, status, errorMessage = "", details = null) {
    try {
      void updateLog(logId, status, errorMessage, details).catch(() => undefined);
    } catch {
      // Logging is diagnostic only. A transient storage failure must never leave
      // an active campaign unresolved or cause a completed entry to play again.
    }
  }

  function createPlaybackSnapshot(entry) {
    const candidate = Object.freeze({
      plate: entry.candidate.plate,
      zone: entry.candidate.zone,
      eventKey: entry.candidate.eventKey,
      visitKey: entry.candidate.visitKey,
      recordId: entry.candidate.recordId,
      entryTime: entry.candidate.entryTime,
      entryAt: entry.candidate.entryAt,
      ...timingFields(entry.candidate),
    });
    return Object.freeze({
      playbackId: entry.playbackId,
      logId: entry.record.id,
      candidate,
      round: entry.roundIndex + 1,
      repeatCount: entry.settings.repeatCount,
    });
  }

  function registerPlaybackSnapshot(entry) {
    // A late end event from one repetition must never retire the next one's
    // banner. Cancellation remains scoped to the current visit and playback.
    entry.audibleStarted = false;
    entry.playbackAuthorized = false;
    entry.roundMayHavePlayed = false;
    entry.pageGateProbe = false;
    entry.prefetchWindowOpen = false;
    entry.prefetchWindowUsed = false;
    entry.playbackId = `campaign-${entry.record.id}-round-${entry.roundIndex + 1}`;
    const snapshot = createPlaybackSnapshot(entry);
    diag("round-open",entry.candidate,{logId:entry.record.id,playbackId:entry.playbackId,round:entry.roundIndex+1});
    playbackSnapshotsById.set(entry.playbackId, snapshot);
    return snapshot;
  }

  function releasePlaybackSnapshot(snapshot) {
    if (playbackSnapshotsById.get(snapshot.playbackId) === snapshot) {
      playbackSnapshotsById.delete(snapshot.playbackId);
    }
  }

  function prunePlaybackTombstones(now = Date.now()) {
    for (const [playbackId, cancelledAt] of cancelledPlaybackIds) {
      if (now - cancelledAt >= PLAYBACK_TOMBSTONE_TTL_MS) cancelledPlaybackIds.delete(playbackId);
    }
  }

  function markPlaybackCancelled(playbackId) {
    prunePlaybackTombstones();
    cancelledPlaybackIds.set(playbackId, Date.now());
  }

  function playbackWasCancelled(playbackId) {
    prunePlaybackTombstones();
    return cancelledPlaybackIds.has(playbackId);
  }

  function withPlaybackEventQueue(playbackId, operation) {
    const previous = playbackEventQueuesById.get(playbackId) || Promise.resolve();
    const queued = previous.catch(() => undefined).then(operation);
    let tracked;
    tracked = queued.finally(() => {
      if (playbackEventQueuesById.get(playbackId) === tracked) playbackEventQueuesById.delete(playbackId);
    });
    playbackEventQueuesById.set(playbackId, tracked);
    return tracked;
  }

  function screenVoiceEvent(snapshot, state, at) {
    return {
      state,
      playbackId: snapshot.playbackId,
      plate: snapshot.candidate.plate,
      zone: snapshot.candidate.zone,
      eventKey: snapshot.candidate.eventKey,
      visitKey: snapshot.candidate.visitKey,
      recordId: snapshot.candidate.recordId,
      entryTime: snapshot.candidate.entryTime,
      entryAt: snapshot.candidate.entryAt,
      ...timingFields(snapshot.candidate),
      round: snapshot.round,
      repeatCount: snapshot.repeatCount,
      at: Number(at) || Date.now(),
    };
  }

  async function broadcastScreenVoiceEvent(event, shouldDeliver = null) {
    let tabs;
    try {
      // Basic tab IDs are available without the optional `tabs` permission.
      // Sending to every ID reaches every matching B30 content script; tabs
      // without that script reject the message and are deliberately ignored.
      tabs = await boundedTask(chrome.tabs.query({}), OFFSCREEN_CONTROL_TIMEOUT_MS, "screen-tabs");
    } catch {
      return;
    }
    if (shouldDeliver && !shouldDeliver()) return;
    await Promise.allSettled(tabs.map(async (tab) => {
      if (!Number.isInteger(tab?.id)) return;
      if (shouldDeliver && !shouldDeliver()) return;
      try {
        await boundedTask(chrome.tabs.sendMessage(tab.id, {
          type: "B30_SCREEN_VOICE_EVENT",
          event,
        }), OFFSCREEN_CONTROL_TIMEOUT_MS, "screen-event");
      } catch {
        // The tab may be a browser page, may not contain B30, or may have
        // navigated between query and delivery. None should affect playback.
      }
    }));
  }

  async function handlePlaybackEvent(value) {
    const playbackId = String(value?.playbackId || "").trim().slice(0, 180);
    const state = String(value?.state || "");
    const observedSnapshot=playbackSnapshotsById.get(playbackId);
    diag("playback-event-received",observedSnapshot?.candidate||{},{playbackId,logId:observedSnapshot?.logId||"",status:state,sourceAt:value?.at,attemptId:value?.attemptId});
    if (!playbackId || !["started", "ended", "failed"].includes(state)) {
      return { ok: false, status: "invalid" };
    }
    return withPlaybackEventQueue(playbackId, async () => {
      if (playbackWasCancelled(playbackId)) return { ok: true, status: "cancelled-playback" };
      if (value?.attemptId) {
        const attempt = offscreenAttemptsById.get(String(value.attemptId));
        if (!attempt || attempt.invalidated || attempt.playbackId !== playbackId) {
          return { ok: true, status: "stale-attempt" };
        }
      }
      const snapshot = playbackSnapshotsById.get(playbackId);
      if (!snapshot) return { ok: true, status: "stale-playback" };
      if(state==="ended" && value?.instanceId && value?.attemptId){
        const a=offscreenAttemptsById.get(value.attemptId);
        if(a?.authorized && !a.invalidated && a.operationId===value.operationId && a.playbackId===playbackId
            && typeof value.instanceId==="string" && value.instanceId.length<=120)a.endedInstance=value.instanceId;
      }
      // A confirmed stopped failure retires only this banner. It never
      // completes a round or permits a replay.
      const event = screenVoiceEvent(snapshot, state === "failed" ? "cancelled" : state, value?.at);
      if (state === "started") {
        if (currentAnnouncementEntry?.playbackId === playbackId && !currentAnnouncementEntry.finished && !currentAnnouncementEntry.cancelled) {
          currentAnnouncementEntry.audibleStarted = true;
          const duration = value.plannedDurationMs;
          currentAnnouncementEntry.expectedAudioEnd = Number.isFinite(duration) && duration > 0 && duration <= 20000
            ? evidenceNow() + Math.max(0, duration - Math.max(0, Date.now() - event.at)) : 0;
          countStartedTurn(currentAnnouncementEntry);
          if (!currentAnnouncementEntry.firstStartedAt) {
            currentAnnouncementEntry.firstStartedAt = event.at;
            const receiptAt=Number(currentAnnouncementEntry.candidate?.receivedAt)||0;
            diag("playback-first-start",snapshot.candidate,{logId:snapshot.logId,playbackId,attemptId:value?.attemptId,round:snapshot.round,
              firstStartedAt:event.at,...(receiptAt>0?{elapsedMs:Math.max(0,event.at-receiptAt)}:{}),speakerVerified:false});
          }
          // Preparing/cancelling an inaudible attempt does not consume a zone
          // turn. A confirmed start offers the following full round to the
          // other zone; duplicate starts set the same value idempotently.
          nextAnnouncementZone = snapshot.candidate.zone === "A" ? "B" : "A";
          nextTurnRevision += 1;
          currentAnnouncementEntry.prefetchWindowOpen = true;
          scheduleVoicePrefetch();
          void persistEntry(currentAnnouncementEntry, "inflight").catch(() => undefined);
        }
        await Promise.all([
          safeUpdateLog(snapshot.logId, "speaking", "", {
            currentRound: snapshot.round,
            roundsCompleted: snapshot.round - 1,
            repeatCount: snapshot.repeatCount,
            nextRoundAt: 0,
            playbackStartedAt: event.at,
            firstStartedAt: event.at,
          }),
          broadcastScreenVoiceEvent(event, () => !playbackWasCancelled(playbackId)),
        ]);
      } else {
        if (currentAnnouncementEntry?.playbackId === playbackId) currentAnnouncementEntry.prefetchWindowOpen = false;
        await broadcastScreenVoiceEvent(event);
      }
      return { ok: true, status: state };
    });
  }

  function speechOptions(settings, enqueue, onEvent) {
    const options = {
      lang: "zh-CN",
      rate: settings.rate,
      pitch: settings.pitch,
      volume: settings.volume,
      enqueue,
      onEvent,
      requiredEventTypes: ["start", "end"],
    };
    if (settings.voiceName) options.voiceName = settings.voiceName;
    return options;
  }

  async function speakSystemOnce(text, settings, entry) {
    assertCampaignActive(entry);
    requireRosterBeforeDispatch(entry);
    // System TTS has no offscreen authorization handshake. Persist the same
    // conservative crash boundary before invoking its engine.
    try { await persistEntry(entry, "authorized"); }
    catch (error) {
      // No system-engine invocation has happened. A failed disk write must
      // not consume this round or be converted into a departure cancellation.
      if (!entry.finished && !entry.cancelled && !entry.playbackAuthorized && !entry.audibleStarted) {
        journal.set(entry.record.id, entryJournal(entry, "preparing"));
        throw retryableBeforePlayError(error, "authorization-storage-failed");
      }
      throw error;
    }
    assertCampaignActive(entry);
    requireRosterBeforeDispatch(entry);
    const live = currentVoiceSettings || settings;
    if (entry.finished || announcementsPaused || !screenEnabled || !live.enabled
      || entry.roundIndex >= roundsForZone(live, entry.candidate.zone)
      || entry.needsPresence || locationStatus(entry.candidate) !== "known"
      || departureBlocksCandidate(entry.candidate) || !pageGateAllows(live, entry.candidate.zone))
      throw campaignCancelledError();
    entry.roundMayHavePlayed = true;
    entry.playbackAuthorized = true;
    return new Promise((resolve, reject) => {
      let finished = false;
      let finishing = false;
      let started = false;
      let terminalEventQueued = false;
      let playbackEventQueue = Promise.resolve();
      const finish = (callback, value) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (entry.cancelSystemPlayback === cancelSystemPlayback) entry.cancelSystemPlayback = null;
        callback(value);
      };
      const queuePlaybackEvent = (state, at) => {
        playbackEventQueue = playbackEventQueue.then(() => handlePlaybackEvent({
          state,
          playbackId: entry.playbackId,
          at,
        })).catch(() => undefined);
      };
      const settleAfterEvents = (callback, value) => {
        if (finished || finishing) return;
        finishing = true;
        playbackEventQueue.finally(() => finish(callback, value));
      };
      const fail = (error, stop = false) => {
        if (finished || finishing) return;
        diag('system-engine-failure',entry.candidate,{logId:entry.record.id,playbackId:entry.playbackId,reason:String(error?.message||error),status:started?'after-start':'before-start'});
        if (started && !terminalEventQueued) {
          terminalEventQueued = true;
          queuePlaybackEvent("ended", Date.now());
        }
        settleAfterEvents(reject, error);
        if (stop) {
          try { chrome.tts.stop(); } catch { /* Best effort after timeout. */ }
        }
      };
      // Chrome's system engine may omit an interrupted callback after stop().
      // Release our worker directly so a departed vehicle cannot hold up the
      // next real arrival until the twenty-second watchdog fires.
      const cancelSystemPlayback = () => fail(campaignCancelledError());
      entry.cancelSystemPlayback = cancelSystemPlayback;
      const timer = setTimeout(() => fail(new Error("系统语音播放超时"), true), SYSTEM_TTS_TIMEOUT_MS);
      try {
        if (!entry.firstPreparedAt) entry.firstPreparedAt = Date.now();
        void safeUpdateLog(entry.record.id, "prepared", "", { firstPreparedAt: entry.firstPreparedAt });
        const speechResult = chrome.tts.speak(text, speechOptions(settings, true, (event) => {
          diag('system-engine-event',entry.candidate,{logId:entry.record.id,playbackId:entry.playbackId,status:event.type,reason:event.errorMessage||''});
          if (event.type === "start") {
            if (finished || finishing || terminalEventQueued) return;
            started = true;
            const startedAt = Date.now();
            queuePlaybackEvent("started", startedAt);
          }
          if (event.type === "end") {
            if (finished || finishing || terminalEventQueued) return;
            terminalEventQueued = true;
            const endedAt = Date.now();
            queuePlaybackEvent("ended", endedAt);
            settleAfterEvents(resolve, { mode: "system-tts" });
          }
          if (["error", "cancelled", "interrupted"].includes(event.type)) {
            fail(new Error(event.errorMessage || event.type));
          }
        }));
        if (speechResult && typeof speechResult.catch === "function") {
          speechResult.catch((error) => fail(error));
        }
      } catch (error) {
        fail(error);
      }
    });
  }

  async function speakAnnouncementRound(entry) {
    const { record, candidate, settings } = entry;
    assertCampaignActive(entry);
    const playbackSnapshot = registerPlaybackSnapshot(entry);
    scheduleLocalStandby();
    const failures = [];
    const failureText = () => failures.join("；").slice(0, 480);
    try {
      assertCampaignActive(entry);
      if (!entry.plan) entry.plan = await Promise.race([audioPlan(candidate), entry.cancelledPromise]);
      assertCampaignActive(entry);
      const plan = entry.plan;
      // Preparing is recoverable: neither WebAudio nor system TTS may start
      // until its separate durable authorization boundary is committed.
      try {
        await reconcileStartupAudio();
        if (entry.retryNeedsIdle) {
          try { if(await hasOffscreenDocument()) requireIdleStatus(await boundedOffscreenControl({type:"B30_OFFSCREEN_STATUS"})); }
          catch(error) {holdPlayer(error);throw error;}
        }
        entry.retryNeedsIdle = false;
        await persistEntry(entry, "preparing");
      } catch (error) { throw uncertainPlaybackError(error); }
      assertCampaignActive(entry);
      let result = null;
      let fallbackReason = "";
      if (plan.remoteEligible) {
        try {
          result = await playDynamicNatural(candidate, plan, settings, entry);
          assertCampaignActive(entry);
        } catch (remoteError) {
          if (isCampaignCancelled(remoteError, entry)) throw campaignCancelledError();
          if (["B30PlaybackUncertain", "B30PlaybackRetryable"].includes(remoteError?.name)) throw remoteError;
          diag("fallback-selection",candidate,{logId:record.id,playbackId:entry.playbackId,reason:String(remoteError?.message||remoteError),status:"token-fallback"});
          failures.push(`自然语音：${String(remoteError?.message || remoteError).slice(0, 220)}`);
          fallbackReason = failureText();
          // 仅确认尚未开播时，才允许走本地拼接链路。
          result = await playLocalPlan(plan, settings, entry);
          assertCampaignActive(entry);
          result.mode = "token-fallback";
        }
      } else {
        result = await playLocalPlan(plan, settings, entry);
        assertCampaignActive(entry);
      }
      return {
        mode: result?.mode || plan.mode,
        durationMs: Number(result?.durationMs) || 0,
        fallbackReason: fallbackReason || result?.fallbackReason || "",
        cacheWarning: result?.cacheWarning || "",
        onlineProof: result?.onlineProof || "",
      };
    } catch (localError) {
      if (isCampaignCancelled(localError, entry)) throw campaignCancelledError();
      if (["B30PlaybackUncertain", "B30PlaybackRetryable"].includes(localError?.name)) throw localError;
      diag("fallback-selection",candidate,{logId:record.id,playbackId:entry.playbackId,reason:String(localError?.message||localError),status:"system-tts-last-resort"});
      failures.push(`本地语音：${String(localError?.message || localError).slice(0, 220)}`);
      try {
        await speakSystemOnce(buildSystemSpeechText(candidate), settings, entry);
        assertCampaignActive(entry);
        return {
          mode: "system-tts-last-resort",
          durationMs: 0,
          fallbackReason: failureText(),
        };
      } catch (systemError) {
        if (isCampaignCancelled(systemError, entry)) throw campaignCancelledError();
        if (["B30PlaybackUncertain", "B30PlaybackRetryable"].includes(systemError?.name)) throw systemError;
        failures.push(`系统语音：${String(systemError?.message || systemError).slice(0, 220)}`);
        throw new Error(failureText());
      }
    } finally {
      releasePlaybackSnapshot(playbackSnapshot);
    }
  }

  async function recordCompletedVoiceUsage(entry, playback) {
    const service = globalThis.B30RecordsService;
    if (!service?.recordVoiceUsage || !entry?.playbackId) return;
    // This hook runs only after the full round has ended successfully. It is
    // therefore a usage counter, not a synthesis-attempt counter. Any storage
    // failure is isolated by the records service and never interrupts speech.
    const completedRound = entry.roundIndex + 1;
    await service.recordVoiceUsage({
      // The worker issues a round-specific playbackId, so every completed
      // configured round is counted once and duplicate callbacks for that
      // exact round remain idempotent.
      key: entry.playbackId,
      kind: "playback",
      playbackId: entry.playbackId,
      logId: entry.record?.id || "",
      at: Date.now(),
      plate: entry.candidate.plate,
      zone: entry.candidate.zone,
      entryAt: entry.candidate.entryAt,
      ...timingFields(entry.candidate),
      round: completedRound,
      mode: playback?.mode || "unknown",
      onlineProof: playback?.onlineProof || "",
      fallbackReason: playback?.fallbackReason || "",
    });
  }

  function wakeAnnouncementWorker() {
    if (!announcementWakeResolver) return;
    const resolve = announcementWakeResolver;
    announcementWakeResolver = null;
    resolve();
  }

  function waitForAnnouncementChange(delayMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (announcementWakeResolver === wake) announcementWakeResolver = null;
        resolve();
      }, Math.max(0, delayMs));
      const wake = () => {
        clearTimeout(timer);
        if (announcementWakeResolver === wake) announcementWakeResolver = null;
        resolve();
      };
      announcementWakeResolver = wake;
    });
  }

  function sortAnnouncementQueue(queue = announcementQueue) {
    const now = Date.now();
    const pageGates = new Map();
    const eligible = (entry) => {
      const settings = currentVoiceSettings || entry.settings;
      const zone = entry.candidate.zone;
      if (entry.finished || entry.cancelled || entry.needsPresence || now >= entry.expiresAt
        || !settings.enabled || !screenEnabled || announcementsPaused
        || entry.roundIndex >= roundsForZone(settings, zone)) return false;
      // A worker pass uses one live settings snapshot. Before that snapshot
      // exists, restored entries can have different gates; do not share them.
      if (!currentVoiceSettings) return pageGateAllows(settings, zone);
      if (!pageGates.has(zone)) pageGates.set(zone, pageGateAllows(settings, zone));
      return pageGates.get(zone);
    };
    const eligibleEntries = new Set();
    let burst = FIRST_TURN_BURST;
    for (const entry of queue) {
      if (!eligible(entry)) continue;
      eligibleEntries.add(entry);
      if (entry.roundIndex === 0 && entry.readyAt <= now &&
          now - entry.candidate.receivedAt >= RUSH_WAIT_MS) burst = RUSH_BURST;
    }
    const tier = entry => entry.roundIndex === 0 ? 1
      : consecutiveFirstStarts >= burst && now - entry.readyAt >= REPEAT_OVERDUE_MS ? 0 : 2;
    // Fair turns are for READY campaigns. A retry backoff or repeat gap is
    // private to its campaign; it cannot reserve this single speaker. If all
    // are waiting, put the earliest absolute deadline first, across both zones.
    queue.sort((left, right) => {
      const leftEligible = eligibleEntries.has(left);
      const rightEligible = eligibleEntries.has(right);
      if (leftEligible !== rightEligible) return leftEligible ? -1 : 1;
      if (leftEligible) {
        const leftReady = left.readyAt <= now, rightReady = right.readyAt <= now;
        if (leftReady !== rightReady) return leftReady ? -1 : 1;
        if (leftReady) {
          const priority = tier(left) - tier(right);
          if (priority) return priority;
          if (left.candidate.zone !== right.candidate.zone) {
            return left.candidate.zone === nextAnnouncementZone ? -1 : 1;
          }
          if (left.roundIndex === 0 && right.roundIndex === 0) {
            const ageOrder = left.candidate.receivedAt - right.candidate.receivedAt;
            if (ageOrder) return ageOrder;
          }
        }
      }
      return left.readyAt - right.readyAt || left.sequence - right.sequence;
    });

  }

  function eligibleQueuedFirst(e,now) {
    const c=e?.candidate, settings=currentVoiceSettings||e?.settings;
    return !!c && ["A","B"].includes(c.zone) && !e.finished && !e.cancelled && e.roundIndex===0
      && e.readyAt<=now && now<e.expiresAt && settings?.enabled && roundsForZone(settings,c.zone)>0
      && pageGateAllows(settings,c.zone) && !departureBlocksCandidate(c);
  }

  // One bounded, silent cache/segment job for at most the two near-term FIRST
  // turns. It may overlap a predecessor's network preparation or speech, but
  // never creates a player, touches the speaker, synthesizes, or orders the queue.
  function scheduleLocalStandby() {
    if(localStandbyKick || localStandbyFlight || !announcementQueue.length || !currentAnnouncementEntry) return;
    localStandbyKick=true;
    void Promise.resolve().then(async()=>{
      localStandbyKick=false;
      const owner=currentAnnouncementEntry;
      if(!owner || owner.cancelled || owner.finished || !screenEnabled || announcementsPaused || activeVoiceTest || localStandbyFlight) return;
      const now=Date.now(), waiting=announcementQueue.slice();
      sortAnnouncementQueue(waiting);
      const e=waiting.slice(0,2).find((x,i)=>eligibleQueuedFirst(x,now) && !x.localStandbyAttempted && !x.prefetchAttempted
        && !(i===0 && owner.prefetchWindowOpen && !owner.prefetchWindowUsed && !voicePrefetchInFlight && voicePrefetchCooldownUntil[x.candidate.zone]<=now));
      if(!e) return;
      localStandbyFlight=true; e.localStandbyAttempted=true;
      const c=e.candidate, operationId=`local-warm-${WORKER_STARTED_AT}-${++offscreenOperationSequence}`;
      try{
        const r=await boundedOffscreenMessage({type:"B30_LOCAL_VOICE_STANDBY",target:"offscreen",zone:c.zone,plate:c.plate,
          text:buildSpeechText(c),segments:buildTokenFallbackSegments(c),logId:e.record.id,operationId,
          workerEpoch:PRODUCTION_EPOCH,deadlineAt:now+2400},3100);
        if (r?.ok && r.status === "local-ready") {
          e.localReadyUntil = Date.now() + 12000; e.warmReadyTick=evidenceNow();
        }
        diag("voice-prefetch",c,{logId:e.record.id,operationId,status:"standby-"+evidenceText(r?.status||"unavailable")});
      }catch{/* Only a standby optimization. A missing audio page never triggers creation. */}
      finally{localStandbyFlight=false; scheduleLocalStandby();}
    }).catch(()=>{});
  }

  function scheduleVoicePrefetch() {
    scheduleLocalStandby();
    // Only borrow the time while a previous passenger announcement is already
    // sounding. An idle speaker, live test, or unconfirmed previous start never
    // waits for prefetch. At most one background operation (across both zones).
    const owner = currentAnnouncementEntry;
    if (!owner?.prefetchWindowOpen || owner.prefetchWindowUsed || !announcementQueue.length
      || voicePrefetchKickPending || voicePrefetchInFlight || !screenEnabled || announcementsPaused || activeVoiceTest) return;
    const issuedForPlaybackId = owner.playbackId;
    voicePrefetchKickPending = true;
    void Promise.resolve().then(async () => {
      voicePrefetchKickPending = false;
      if (owner !== currentAnnouncementEntry || owner.playbackId !== issuedForPlaybackId || owner.finished || owner.cancelled || !owner.prefetchWindowOpen
        || owner.prefetchWindowUsed || voicePrefetchInFlight || !screenEnabled || announcementsPaused || activeVoiceTest) return;
      // Predict the SAME next slot as speech arbitration on a copy. Never skip
      // a due repeat, disabled zone or higher-priority cold plate to fetch a
      // later row. New arrivals and setting changes can still reorder playback.
      const waiting = announcementQueue.slice();
      sortAnnouncementQueue(waiting);
      const e = waiting[0];
      const now = Date.now(), c = e?.candidate, settings = currentVoiceSettings || e?.settings;
      if (!c || !["A", "B"].includes(c.zone) || e.roundIndex !== 0 || e.prefetchAttempted
        || e.finished || e.cancelled || e.readyAt > now || e.expiresAt <= now || !settings?.enabled
        || roundsForZone(settings, c.zone) <= 0 || !pageGateAllows(settings, c.zone) || departureBlocksCandidate(c)
        || e.localReadyUntil > now || voicePrefetchCooldownUntil[c.zone] > now) return;
      const operationId = `warm-${WORKER_STARTED_AT}-${++offscreenOperationSequence}`;
      const ctx = {logId:e.record.id, operationId, round:1};
      owner.prefetchWindowUsed = true;
      e.prefetchAttempted = true;
      voicePrefetchInFlight = operationId;
      try {
        diag("voice-prefetch", c, {...ctx, status:"dispatched"});
        // Independent, SILENT message to an existing audio page. Do not use
        // sendOffscreenPlayback/withOffscreenLease: playback owns that lease.
        const reply = await boundedOffscreenMessage({
          type:"B30_PREFETCH_DYNAMIC_VOICE", target:"offscreen",
          plate:c.plate, zone:c.zone, text:buildSpeechText(c), segments:buildTokenFallbackSegments(c), logId:e.record.id, operationId,
          workerEpoch:PRODUCTION_EPOCH, timeoutMs:8000, deadlineAt:now+8000,
        }, 10500);
        if (reply?.ok !== true && ["busy","stale","deferred","silent-decoder-unavailable","unsupported"].includes(reply?.status)) {
          if (reply.status === "busy" || reply.status === "stale") e.prefetchAttempted = false;
          diag("voice-prefetch", c, {...ctx, status:"yielded", reason:evidenceText(reply.status), elapsedMs:Date.now()-now});
          return; // same speech window is used; no polling and no per-zone outage cooldown
        }
        if (reply?.ok !== true) throw new Error(reply?.error || reply?.status || "no-prefetch-response");
        if (["ready-cache","ready-generated"].includes(reply.status)) e.warmReadyTick=evidenceNow();
        diag("voice-prefetch", c, {...ctx, status:"ready", reason:evidenceText(reply.status), elapsedMs:Date.now()-now});
      } catch (error) {
        // Suppress another speculative call for this zone during an outage.
        // No periodic wakeup, retries, or change to its normal foreground path.
        voicePrefetchCooldownUntil[c.zone] = Date.now()+15000;
        diag("voice-prefetch", c, {...ctx, status:"failed", reason:evidenceText(String(error?.message||error)), elapsedMs:Date.now()-now});
      } finally {
        if (voicePrefetchInFlight === operationId) voicePrefetchInFlight = null;
        scheduleLocalStandby();
        // A later speaker may have started while this operation was in flight.
        // Only that NEW confirmed window can schedule a new successor.
        if (currentAnnouncementEntry !== owner || currentAnnouncementEntry?.playbackId !== issuedForPlaybackId) scheduleVoicePrefetch();
      }
    }).catch(() => { /* Speculative work cannot interfere with dispatch. */ });
  }

  function registerActiveCampaign(entry) {
    const active = activeCampaignsByPlate.get(entry.candidate.plate) || new Set();
    active.add(entry);
    activeCampaignsByPlate.set(entry.candidate.plate, active);
  }

  function unregisterActiveCampaign(entry) {
    const active = activeCampaignsByPlate.get(entry.candidate.plate);
    if (!active) return;
    active.delete(entry);
    if (!active.size) activeCampaignsByPlate.delete(entry.candidate.plate);
  }

  function finishCampaign(entry, callback, value) {
    if (entry.finished) return false;
    const diagnosticTerminal=value?.status||(value instanceof Error?'failed':entry.cancelled?'cancelled-'+entry.cancelReason:'completed');
    // Carry the task evidence in this same terminal event. A later rollup must
    // not infer an unplayed visit from the difference between two daily totals.
    diag("campaign-terminal",entry.candidate,{logId:entry.record.id,playbackId:entry.playbackId,
      status:diagnosticTerminal,reason:entry.cancelReason||diagnosticTerminal,
      firstStartedAt:entry.firstStartedAt||0,roundsCompleted:entry.roundIndex});
    entry.finished = true;
    clearTimeout(entry.expiryTimer);
    clearTimeout(entry.absenceTimer);
    unregisterActiveCampaign(entry);
    activeCampaignCount = Math.max(0, activeCampaignCount - 1);
    void persistEntry(entry, "terminal", null, diagnosticTerminal==="completed" && !!value?.mode).catch(() => undefined);
    callback(value);
    return true;
  }

  function completeDeferredRepeat(entry, reason = "round-limit") {
    const index = announcementQueue.indexOf(entry);
    if (index >= 0) announcementQueue.splice(index, 1);
    void safeUpdateLog(entry.record.id, "completed", "", {
      roundsCompleted: entry.roundIndex,
      repeatCount: entry.settings.repeatCount,
      nextRoundAt: 0,
      completionReason: reason,
    });
    finishCampaign(entry, entry.resolve, {
      mode: entry.lastMode, roundsCompleted: entry.roundIndex, status: "completed",
    });
  }

  function runAnnouncementWorker() {
    if (announcementWorkerPromise) return announcementWorkerPromise;
    announcementWorkerPromise = (async () => {
      while (announcementQueue.length) {
        sortAnnouncementQueue();
        const next = announcementQueue[0];
        if (sourceUnavailable() || next.needsPresence) {
          // The page updates every 15 s; reconnect or a real exit wakes this
          // immediately. Keep the normal task expiry and explicit stop paths.
          if (sourceUnavailable()) next.needsPresence = true;
          await waitForAnnouncementChange(5000);
          continue;
        }
        if (locationStatus(next.candidate) !== "known") {
          await cancelCampaigns([next], "page-unavailable");
          continue;
        }
        const delay = next.readyAt - Date.now();
        if (delay > 0) {
          await waitForAnnouncementChange(delay);
          continue;
        }
        if (shouldWaitForWriter()) {
          await waitForAnnouncementChange(1400);
          continue;
        }
        if (playerRecovery.blocked) {
          const wait=playerRecovery.nextTick-evidenceNow();
          if(wait>0) await waitForAnnouncementChange(Math.ceil(wait));
          else await probeSharedPlayer();
          // Population, cancellations, expiry and ordering can all change while
          // we are waiting: never resume with a stale reference to the old head.
          continue;
        }
        const entry = announcementQueue.shift();
        currentAnnouncementEntry = entry;
        diag("preparation-start",entry.candidate,{logId:entry.record.id,playbackId:entry.playbackId,round:entry.roundIndex+1,
          ...(entry.traceEnqueuedAt?{queueWaitMs:Math.max(0,Date.now()-entry.traceEnqueuedAt)}:{})});
        if (!entry.firstPreparationStartedAt) entry.firstPreparationStartedAt = Date.now();
        void safeUpdateLog(entry.record.id, "preparing", "", { firstPreparationStartedAt: entry.firstPreparationStartedAt });
        try {
          assertCampaignActive(entry);
          requireRosterBeforeDispatch(entry);
          if (!pageGateAllows(currentVoiceSettings || entry.settings, entry.candidate.zone)) {
            const status = pageGateStatus(currentVoiceSettings || entry.settings, entry.candidate.zone);
            await safeUpdateLog(entry.record.id, status, "", { roundsCompleted: entry.roundIndex, nextRoundAt: 0 });
            finishCampaign(entry, entry.resolve, { status, roundsCompleted: entry.roundIndex });
            continue;
          }
          const playback = await speakAnnouncementRound(entry);
          entry.preparationRetries = 0;
          // A successful completed round also confirms the turn if its start
          // notification was lost. Failure before sound leaves the turn intact.
          countStartedTurn(entry);
          nextAnnouncementZone = entry.candidate.zone === "A" ? "B" : "A";
          nextTurnRevision += 1;
          // Statistics persistence has its own durable outbox and retries.
          // A stalled disk must not hold the shared speaker or next arrival.
          void recordCompletedVoiceUsage(entry, playback).catch(() => undefined);
          assertCampaignActive(entry);
          entry.durationMs += playback.durationMs;
          entry.lastMode = playback.mode;
          if (playback.fallbackReason) entry.fallbackReason = playback.fallbackReason;
          if (playback.cacheWarning) entry.cacheWarning = playback.cacheWarning;
          const roundsCompleted = entry.roundIndex + 1;
          const stopAfterCurrentRoundReason = entry.stopAfterCurrentRoundReason || "";
          if (!stopAfterCurrentRoundReason && roundsCompleted < entry.settings.repeatCount && pageGateAllows(currentVoiceSettings || entry.settings, entry.candidate.zone)) {
            const gap = ROUND_GAPS_MS[entry.roundIndex] || ROUND_GAPS_MS[ROUND_GAPS_MS.length - 1];
            entry.roundIndex += 1;
            entry.readyAt = Date.now() + gap;
            entry.sequence = ++announcementSequence;
            // The completed round is not rolled back if its checkpoint is
            // delayed. Only the *next*, not-yet-started round may be retried.
            // The next preparing write must commit this same completed count
            // before another authorization can be granted.
            entry.roundMayHavePlayed = false;
            entry.playbackAuthorized = false;
            entry.audibleStarted = false;
            try { await persistEntry(entry, "repeat-ready"); }
            catch (error) { throw retryableBeforePlayError(error, "repeat-checkpoint-storage-failed"); }
            assertCampaignActive(entry);
            entry.traceEnqueuedAt=Date.now();
            announcementQueue.push(entry);
            diag("queued-repeat",entry.candidate,{logId:entry.record.id,playbackId:entry.playbackId,round:entry.roundIndex+1});
            await safeUpdateLog(entry.record.id, "waiting-repeat", "", {
              audioMode: entry.lastMode,
              durationMs: entry.durationMs,
              fallbackReason: entry.fallbackReason,
              cacheWarning: entry.cacheWarning || "",
              roundsCompleted,
              repeatCount: entry.settings.repeatCount,
              nextRoundAt: entry.readyAt,
            });
          } else {
            await safeUpdateLog(entry.record.id, "completed", "", {
              audioMode: entry.lastMode,
              durationMs: entry.durationMs,
              fallbackReason: entry.fallbackReason,
              cacheWarning: entry.cacheWarning || "",
              roundsCompleted,
              repeatCount: entry.settings.repeatCount,
              nextRoundAt: 0,
              completionReason: stopAfterCurrentRoundReason
                || (roundsCompleted >= entry.settings.repeatCount ? "round-limit" : "page-threshold"),
            });
            entry.roundIndex = roundsCompleted;
            finishCampaign(entry, entry.resolve, { mode: entry.lastMode, roundsCompleted });
          }
        } catch (error) {
          diag('preparation-end',entry.candidate,{logId:entry.record.id,playbackId:entry.playbackId,status:'terminal-error',reason:String(error?.message||error)});
          if (isCampaignCancelled(error, entry)) {
            if (!entry.finished) await safeUpdateLog(entry.record.id, `cancelled-${entry.cancelReason || "stopped"}`, "", {
              roundsCompleted: entry.roundIndex, nextRoundAt: 0,
            });
            finishCampaign(entry, entry.resolve, {
              mode: entry.lastMode,
              roundsCompleted: entry.roundIndex,
              status: `cancelled-${entry.cancelReason || "stopped"}`,
            });
          } else {
            const retryIndex = Number(entry.preparationRetries) || 0;
            const gate = pageGateStatus(currentVoiceSettings || entry.settings, entry.candidate.zone);
            // A positively identified unstarted first attempt may outlive the
            // population cache. Wait for a real new full roster rather than
            // counting a missing page count as failure or trusting a heartbeat.
            const expiredUnplayed = error?.name === "B30PlaybackRetryable"
              && error.reason === "authorization-window-expired" && error.safeNotStarted === true
              && entry.roundIndex === 0 && !entry.firstStartedAt && !entry.stopAfterCurrentRoundReason;
            const earlyClockRetry = retryIndex === 0 && error?.clockRetracted === true
              && error.name === "B30PlaybackRetryable" && error.safeNotStarted === true
              && error.reason === "audio-clock-before-start" && entry.roundIndex===0
              && !entry.firstStartedAt && !entry.stopAfterCurrentRoundReason;
            const retryDelay=earlyClockRetry?250:PREPARATION_RETRY_DELAYS[retryIndex];
            const waitingFirst = error?.name === "B30PlaybackRetryable" && error.safeNotStarted === true
              && error.reason === "first-roster-pending" && beforeFirstPermit(entry) && entry.needsPresence;
            // A suspended timer may wake AFTER a valid no-start reply.
            // A hard expiry takes precedence, even when no retry fits.
            if ((expiredUnplayed || waitingFirst) && Date.now() >= entry.expiresAt
                && !entry.roundMayHavePlayed && !entry.playbackAuthorized
                && !entry.audibleStarted && !entry.finished && !entry.cancelled) {
              void cancelCampaigns([entry], "expired");
              continue;
            }
            const needsRoster = expiredUnplayed && sourcedPopulation
              && (sourceUnavailable() || !Number.isFinite(error.permitAgeMs)
                  || error.permitAgeMs >= POPULATION_TTL_MS);
            if (["B30PlaybackUncertain", "B30PlaybackRetryable"].includes(error?.name) && !entry.roundMayHavePlayed
              && !entry.playbackAuthorized && !entry.audibleStarted && !entry.finished
              && retryIndex < PREPARATION_RETRY_DELAYS.length
              && Date.now() + retryDelay < entry.expiresAt
              && (error?.reason !== "authorization-window-expired" || expiredUnplayed)
              && (gate === "eligible" || waitingFirst || (needsRoster && gate === "awaiting-page-count"))) {
              if (needsRoster) {
                // Allow a just-received roster racing the reply by up to 1 s.
                const since = Date.now() - 1000;
                if (!recoveryPopulationIsFresh() || currentPopulation.snapshotAt < since) {
                  entry.needsPresence = true;
                  entry.rosterNotBefore = since;
                  diag("permit-resync",entry.candidate,{logId:entry.record.id,status:"awaiting-fresh-snapshot"});
                }
              }
              entry.preparationRetries = retryIndex + 1;
              entry.retryNeedsIdle = true;
              // A checkpoint retry must not shorten the original 8/13-second
              // repeat gap; backoff only postpones a round, never advances it.
              entry.readyAt = Math.max(Number(entry.readyAt) || 0, Date.now() + retryDelay);
              entry.sequence = ++announcementSequence;
              // Re-arm the unplayed round on the serial lane, without
              // parking the speaker behind a retry checkpoint. Dispatch
              // rechecks the confirmed round before requesting any permit.
              void persistEntry(entry, "preparing").catch(() => undefined);
              if (!entry.cancelled && !entry.finished) {
                entry.traceEnqueuedAt=Date.now();
                announcementQueue.push(entry);
                diag('preparation-retry', entry.candidate, { logId: entry.record.id, attempt: entry.preparationRetries, reason: String(error?.message || error) });
                const detail = error?.reason === "first-roster-pending"
                  ? "首播前连接中断，将核对完整名单后重试。" : String(error?.message || error);
                void safeUpdateLog(entry.record.id, 'waiting-retry', detail, { nextRoundAt: entry.readyAt });
                continue;
              }
            }
            await safeUpdateLog(entry.record.id, "failed", error?.message || String(error), {
              roundsCompleted: entry.roundIndex,
              repeatCount: entry.settings.repeatCount,
              nextRoundAt: 0,
            });
            finishCampaign(entry, entry.reject, error);
          }
        } finally {
          if (currentAnnouncementEntry === entry) currentAnnouncementEntry = null;
        }
      }
    })().finally(() => {
      announcementWorkerPromise = null;
      announcementWakeResolver = null;
      if (announcementQueue.length) void runAnnouncementWorker();
      else if (!recoverableTasks.size) nextAnnouncementZone = "A";
    });
    return announcementWorkerPromise;
  }

  function enqueueAnnouncement(record, candidate, settings, restored = null) {
    if (completionById.has(record.id)) {diag('queue-reused',candidate,{logId:record.id,reason:'existing-completion'});return completionById.get(record.id);}
    settings = { ...(currentVoiceSettings || settings) };
    settings.repeatCount = roundsForZone(settings, candidate.zone);
    const retire = (status) => {
      diag('queue-retired',candidate,{logId:record.id,reason:status,status});
      journal.set(record.id, { ...journal.get(record.id), phase: "terminal", updatedAt: Date.now() });
      void withStorage(io=>writeJournalCheckpoint(io),storeEvidenceContext("journal","retired",null,candidate,record.id)).catch(() => undefined);
      const result = Promise.resolve({ status, roundsCompleted: 0 });
      result.admissionStatus = status;
      return result;
    };
    if (departureBlocksCandidate(candidate)) return retire("cancelled-departure");
    const withdrawnStatus = withdrawalStatus(candidate);
    if (withdrawnStatus) return retire(withdrawnStatus);
    if (!sourceUnavailable() && locationStatus(candidate) !== "known") return retire("no-zone-vehicles");
    if (!settings.repeatCount) return retire("ignored-zone");
    if (announcementsPaused || !screenEnabled || !settings.enabled) return retire("disabled-seen");
    if (Date.now() >= candidateExpiresAt(candidate)) return retire("expired");
    const gate = pageGateStatus(settings, candidate.zone);
    const hold = sourcedPopulation && gate === "awaiting-page-count";
    if (gate !== "eligible" && !hold) return retire(gate);
    const zoneCampaignCount = [...activeCampaignsByPlate.values()].reduce((total, entries) => total
      + [...entries].filter(item => !item.finished && !item.cancelled && item.candidate.zone === candidate.zone).length, 0);
    if (zoneCampaignCount >= MAX_ACTIVE_CAMPAIGNS_PER_ZONE) {
      diag('queue-rejected',candidate,{logId:record.id,reason:'queue-full',status:'queue-full'});
      const error = new Error("分区播报队列暂满，允许重试");
      error.name = "B30VoiceQueueFull";
      throw error;
    }
    activeCampaignCount += 1;
    const completion = new Promise((resolve, reject) => {
      const entry = {
        record,
        candidate,
        settings,
        expiresAt: candidateExpiresAt(candidate),
        needsPresence: hold,
        rosterNotBefore: Number(restored?.rosterNotBefore) || 0,
        playbackId: `campaign-${record.id}`,
        plan: null,
        roundIndex: Number(restored?.roundsCompleted) || 0,
        // enqueueAnnouncement is reached only after a durable reservation (or
        // a previously committed recoverable row found on startup).
        confirmedRecoverableRound: Number(restored?.roundsCompleted) || 0,
        readyAt: Math.max(Date.now(), Number(restored?.readyAt) || 0),
        firstPreparationStartedAt: Number(restored?.firstPreparationStartedAt) || 0,
        firstPreparedAt: Number(restored?.firstPreparedAt) || 0,
        firstStartedAt: Number(restored?.firstStartedAt) || 0,
        preparationRetries: Number(restored?.preparationRetries) || 0,
        retryNeedsIdle: restored?.phase === "preparing",
        sequence: ++announcementSequence,
        durationMs: Number(restored?.durationMs) || 0,
        lastMode: restored?.lastMode || "",
        fallbackReason: "",
        stopAfterCurrentRoundReason: "",
        cancelled: false,
        finished: false,
        resolve,
        reject,
      };
      entry.cancelledPromise = new Promise((_resolve, reject) => { entry.cancelPreparation = () => reject(campaignCancelledError()); });
      void entry.cancelledPromise.catch(() => undefined);
      registerActiveCampaign(entry);
      entry.expiryTimer = setTimeout(() => { void cancelCampaigns([entry], "expired"); },
        Math.max(0, entry.expiresAt - Date.now()));
      entry.traceEnqueuedAt=Date.now();
      announcementQueue.push(entry);
      const lateAdmissionMs = lateAdmissionDelays.get(record);
      diag("queued", entry.candidate, { logId:record.id, playbackId:entry.playbackId, restored:!!restored, round:entry.roundIndex+1,
        ...(lateAdmissionMs ? { reason:"late-admission-recovered", elapsedMs:lateAdmissionMs } : {}) });
      if (lateAdmissionMs) void safeUpdateLog(record.id, "queued", "", { lateAdmissionMs });
      if (!restored?.deferStart) {
        wakeAnnouncementWorker();
        void runAnnouncementWorker();
        scheduleVoicePrefetch();
      }
    });
    completionById.set(record.id, completion);
    while (completionById.size > 512) completionById.delete(completionById.keys().next().value);
    return completion;
  }

  async function cancelOffscreenPlayback(playbackId, all = false, fadeOutMs = 0) {
    revokeHandoffSlot();
    try {
      if (!await hasOffscreenDocument()) return false;
      const response = await boundedOffscreenControl({
        type: "B30_OFFSCREEN_CANCEL",
        playbackId,
        all,
        fadeOutMs: clamp(Number(fadeOutMs) || 0, 0, 1000),
      });
      return response?.ok === true;
    } catch {
      return false;
    }
  }

  async function handleDeparture(value) {
    const departure = normalizeDeparture(value);
    diag("departure",departure||{},{reason:departure?"received":"invalid"});
    if (!departure) return { ok: false, status: "invalid", retryable: false };
    if (departure.eventType !== "carout") {
      // The first delivery after a worker restart can be an old inferred
      // outList row. Hydrate its durable closure correction before admitting
      // it to memory or cancelling a visit. Explicit carout retains the
      // synchronous cancellation path below and never waits on this read.
      try { await loadDepartureHistory(); }
      catch (error) {
        if (Date.now() - departure.detectedAt >= RECENT_DEPARTURE_TTL_MS) {
          return { ok: true, durable: false, retryable: false, status: "expired", plate: departure.plate, cancelledCampaigns: 0 };
        }
        return { ok: false, durable: false, retryable: true, status: "departure-persistence-failed",
          plate: departure.plate, cancelledCampaigns: 0, error: String(error?.message || error) };
      }
    }
    const historyRow = rememberDeparture(departure);
    const corrected = Number.isFinite(historyRow?.correctedAt);
    const active = [...(activeCampaignsByPlate.get(departure.plate) || [])]
      .filter((entry) => !corrected && !entry.finished && !entry.cancelled && departureMatchesCampaign(departure, entry));
    // Cancellation starts synchronously; durable acknowledgment is separate.
    const cancelled = cancelCampaigns(active, "departure", departure);
    try {
      if (!departureRowCovers(historyRow, departure)) throw new Error("[departure-history] no-matching-proof");
      await persistDepartureHistory(historyRow);
      await cancelled;
      return { ok: true, durable: true, status: active.length ? "cancelled" : "no-active-campaign",
        plate: departure.plate, cancelledCampaigns: active.length };
    } catch (error) {
      if (Date.now() - departure.detectedAt >= RECENT_DEPARTURE_TTL_MS) {
        await cancelled;
        return { ok: true, durable: false, retryable: false, status: "expired", plate: departure.plate, cancelledCampaigns: active.length };
      }
      void cancelled.catch(() => undefined);
      return { ok: false, durable: false, retryable: true, status: "departure-persistence-failed",
        plate: departure.plate, cancelledCampaigns: active.length, error: String(error?.message || error) };
    }
  }

  async function clearInferredDeparture(value) {
    const candidate = normalizeCandidate(value);
    const correctedDeparture = normalizeDeparture(value);
    if (!candidate || !Number.isFinite(candidate.entryAt) || !Number.isFinite(correctedDeparture?.departureAt)) return { ok: false, status: "invalid", retryable: false };
    await loadDepartureHistory();
    const correction = { ...correctedDeparture, correctedAt: Date.now() };
    inferredDepartureCorrections.set(correctionKey(correctedDeparture), correction);
    let removed = 0;
    for (const [key, departure] of recentDepartureVisits) {
      if (correctionCoversDeparture(correction, departure)) {
        recentDepartureVisits.delete(key); removed += 1;
      }
    }
    recentDeparturesByPlate.clear();
    for (const departure of recentDepartureVisits.values()) {
      const previous = recentDeparturesByPlate.get(departure.plate);
      if (!previous || departureOrderTime(departure) >= departureOrderTime(previous)) recentDeparturesByPlate.set(departure.plate, departure);
    }
    try { await persistDepartureHistory(correction); return { ok: true, status: "corrected", removed }; }
    catch (error) { return { ok: false, status: "correction-persistence-failed", retryable: true, error: String(error?.message || error) }; }
  }

  async function cancelCampaigns(entries, reason, source = {}) {
    const active = entries.filter((entry) => !entry.finished && !entry.cancelled);
    const now = Date.now();
    const cancellationEvents = active.map((entry) => ({
      playbackId: entry.playbackId,
      snapshot: playbackSnapshotsById.get(entry.playbackId) || createPlaybackSnapshot(entry),
    }));
    for (const entry of active) {
      diag("cancel",entry.candidate,{logId:entry.record.id,playbackId:entry.playbackId,reason});
      entry.cancelled = true;
      entry.cancelledAt = now;
      entry.cancelReason = reason;
      entry.departureSource = source.source || "";
      markPlaybackCancelled(entry.playbackId);
      entry.cancelSystemPlayback?.();
      entry.cancelPreparation?.();
      const index = announcementQueue.indexOf(entry);
      if (index >= 0) announcementQueue.splice(index, 1);
      void safeUpdateLog(entry.record.id, `cancelled-${reason}`, "", {
        roundsCompleted: entry.roundIndex,
        repeatCount: entry.settings.repeatCount,
        nextRoundAt: 0,
        cancelledAt: now,
        cancellationReason: reason,
        ...(reason === "departure" ? { departureAt: source.departureAt || now, departureSource: source.source || "" } : {}),
      });
      finishCampaign(entry, entry.resolve, {
        mode: entry.lastMode, roundsCompleted: entry.roundIndex, status: `cancelled-${reason}`,
      });
    }
    wakeAnnouncementWorker();

    if (currentAnnouncementEntry && active.includes(currentAnnouncementEntry)) {
      try { chrome.tts.stop(); } catch { /* Offscreen playback remains the primary path. */ }
    }
    // Send audio cancellation and screen cancellation concurrently. Slow I/O on
    // either path must not prevent the other path from receiving the stop.
    const fadeOutMs = reason === "departure" ? DEPARTURE_FADE_OUT_MS : 0;
    await Promise.all([...active.map((entry) => cancelOffscreenPlayback(entry.playbackId, false, fadeOutMs)),
      ...cancellationEvents.map(({ playbackId, snapshot }) => (
      withPlaybackEventQueue(playbackId, () => (
        broadcastScreenVoiceEvent({ ...screenVoiceEvent(snapshot, "cancelled", now), reason })
      ))
    ))]);
    return active.length;
  }

  async function cancelVisit(value) {
    const visit = normalizeDeparture(value);
    if (!visit) return { ok: false, status: "invalid" };
    const entries = [...(activeCampaignsByPlate.get(visit.plate) || [])]
      .filter((entry) => departureMatchesCampaign(visit, entry));
    const cancelledCampaigns = await cancelCampaigns(entries, "expired");
    return { ok: true, status: "cancelled-expired", cancelledCampaigns };
  }

  async function cancelVoiceTest(testId = "") {
    const test = activeVoiceTest;
    if (!test || (testId && test.testId !== testId)) return { ok: true, status: "no-active-test" };
    test.cancelled = true;
    markPlaybackCancelled(test.playbackId);
    clearTimeout(test.expiryTimer);
    activeVoiceTest = null;
    await cancelOffscreenPlayback(test.playbackId);
    return { ok: true, status: "test-cancelled" };
  }

  async function stopAll(reason = "manual-stop", persistDisabled = true) {
    announcementsPaused = true;
    if (reason !== "screen-disabled") {
      muting.all = true;
      if (currentVoiceSettings?.enabled) {
        currentVoiceSettings = { ...currentVoiceSettings, enabled:false };
        voiceSettingsRevision++;
      }
    }
    withdraw("A", "disabled-seen");
    withdraw("B", "disabled-seen");
    for (const [id, item] of recoverableTasks) {
      journal.set(id, { ...item, phase: "terminal", updatedAt: Date.now() });
    }
    if (recoverableTasks.size) {
      recoverableTasks.clear();
      void withStorage(io=>writeJournalCheckpoint(io),storeEvidenceContext("journal","stop-all")).catch(() => undefined);
    }
    if (reason === "screen-disabled") persistDisabled = false;
    const entries = [...activeCampaignsByPlate.values()].flatMap((set) => [...set]);
    const stopped = cancelCampaigns(entries, reason === "settings-disabled" ? reason : "manual-stop");
    const testStopped = cancelVoiceTest();
    try { chrome.tts.stop(); } catch { /* Native/local cancellation continues. */ }
    const offscreenStopped = cancelOffscreenPlayback("", true);
    if (persistDisabled) await commitSettings(null);
    const cancelledCampaigns = await stopped;
    await Promise.all([testStopped, offscreenStopped]);
    return { ok: true, status: "stopped", cancelledCampaigns };
  }

  async function admitCandidate(value, population, waitForCompletion = false, source) {
    updatePopulation(population, source);
    const candidate = normalizeCandidate(value);
    diag('manager-received',candidate||{},{});
    const observed=result=>{diag('manager-admission',candidate||{},{status:result.status,reason:result.status,logId:result.logId||'',allowed:result.accepted===true});return result;};
    if (!candidate) return observed({ ok: false, status: "invalid" });
    if (candidate.timingVersion === 198 && candidate.timeBasis === "snapshot-observed") {
      return observed({ ok: true, status: "baseline-only", accepted: false });
    }
    // Only 皖B vehicles use the speaker. Apply this before any speech
    // reservation, queue work, online synthesis or interruption of a test.
    const eligibility = voiceEligibility(candidate);
    if (eligibility !== "eligible") return observed({ ok: true, status: eligibility });
    if (Date.now() >= candidateExpiresAt(candidate)) return observed({ ok: true, status: "expired", roundsCompleted: 0 });
    const [, , settings] = await Promise.all([loadScreenState(), loadDepartureHistory(), liveSettings()]);
    if (departureBlocksCandidate(candidate)) return observed({ ok: true, status: "cancelled-departure", roundsCompleted: 0 });
    if (replacedByLiveVisit(candidate)) return observed({ ok:true, status:"superseded", retryable:false });
    if (locationStatus(candidate) === "conflict") {
      diag("delivery-filter", candidate, { reason:"conflicting-zone-for-visit" });
      return observed({ok:true, status:"invalid", retryable:false});
    }
    if (announcementsPaused || !screenEnabled) settings.enabled = false;
    const zoneRounds = roundsForZone(settings, candidate.zone);
    const initialGate = withdrawalStatus(candidate) || pageStatusAtArrival(settings, candidate);
    const allowedByPages = initialGate === "eligible";
    if (settings.enabled && zoneRounds > 0 && initialGate === "awaiting-page-count") {
      return observed({ ok: false, status: "awaiting-page-count", retryable: true });
    }
    const reservation = await reserveEvent(candidate, settings.enabled && zoneRounds > 0 && allowedByPages);
    if (reservation.duplicate) {
      // A caller may lose its acknowledgment while the atomic durable admission
      // finishes later. Reuse exactly that pending task, never a new identity.
      if (reservation.pending && !departureBlocksCandidate(candidate) && settings.enabled && screenEnabled
        && zoneRounds > 0 && allowedByPages && Date.now() < candidateExpiresAt(candidate)) {
        const completion = enqueueAnnouncement(reservation.pending.record, reservation.pending.candidate, settings, reservation.pending);
        if (completion.admissionStatus) return observed({ ok: true, status: completion.admissionStatus, accepted: false });
        if (waitForCompletion) {
          const playback = await completion;
          return observed({ ok: true, status: playback.status || "completed", roundsCompleted: playback.roundsCompleted });
        }
        void completion.catch(() => undefined);
        return observed({ ok: true, status: "accepted", accepted: true, durable: true, logId: reservation.pending.id });
      }
      return observed({ ok: true, status: "duplicate" });
    }
    if (reservation.queueFull) {
      queueFullAttempts += 1;
      lastQueueFullAt = Date.now();
      return observed({ ok: false, status: "queue-full", retryable: true });
    }
    if (!zoneRounds) return observed({ ok: true, status: "ignored-zone" });
    if (!settings.enabled) return observed({ ok: true, status: "disabled-seen" });
    if (!allowedByPages) return observed({ ok: true, status: initialGate });
    // An exit often empties a whole zone while admission is committing.
    // A genuine departure must not be reported as an operator disabling speech.
    const blocked = () => {
      const latest = currentVoiceSettings || settings;
      const departed = matchingDeparture(candidate);
      if (departed) return { status:"cancelled-departure", departureAt:departed.detectedAt };
      if (replacedByLiveVisit(candidate)) return { status:"superseded" };
      const withdrawnStatus = withdrawalStatus(candidate);
      if (withdrawnStatus) return { status:withdrawnStatus };
      if (Date.now() >= candidateExpiresAt(candidate)) return { status:"expired" };
      if (announcementsPaused || !screenEnabled || !latest.enabled) return { status:"disabled-seen" };
      if (!roundsForZone(latest, candidate.zone)) return { status:"ignored-zone" };
      const gate = pageGateStatus(latest, candidate.zone);
      return gate === "eligible" || (sourcedPopulation && gate === "awaiting-page-count") ? null : { status:gate };
    };
    const retire = async ({ status, departureAt }) => {
      const id = reservation.record.id;
      journal.set(id, { ...journal.get(id), phase:"terminal", updatedAt:Date.now() });
      await withStorage(io => writeJournalCheckpoint(io), storeEvidenceContext("journal", status, null, candidate, id));
      const logStatus = status === "superseded" ? "cancelled-superseded" : status;
      void safeUpdateLog(id, logStatus, "", { roundsCompleted:0, repeatCount:zoneRounds, nextRoundAt:0,
        ...(departureAt ? { departureAt } : {}) });
      return observed({ ok:true, status, roundsCompleted:0, logId:id, retryable:false });
    };
    let reason = blocked();
    if (reason) return retire(reason);
    // A new operational event owns the shared speaker; a preview never delays it.
    await cancelVoiceTest();
    const older = [...(activeCampaignsByPlate.get(candidate.plate) || [])]
      .filter((entry) => Number.isFinite(visitOrderTime(entry.candidate)) && Number.isFinite(visitOrderTime(candidate))
        && visitOrderTime(candidate) > visitOrderTime(entry.candidate)
        && !samePopulationVisit(candidate, entry.candidate));
    if (older.length) await cancelCampaigns(older, "superseded");
    reason = blocked();
    if (reason) return retire(reason);
    try {
      const completion = enqueueAnnouncement(reservation.record, candidate, settings);
      if (completion.admissionStatus) return observed({ ok: true, status: completion.admissionStatus, accepted: false });
      if (!waitForCompletion) {
        // Observe errors even after the transport has received its durable ack.
        void completion.catch(error => safeUpdateLog(reservation.record.id, "failed", error?.message || String(error)));
        return observed({ ok: true, status: "accepted", accepted: true, durable: true, logId: reservation.record.id });
      }
      const playback = await completion;
      return observed({
        ok: true,
        status: playback.status || "completed",
        text: reservation.record.text,
        audioMode: playback.mode,
        roundsCompleted: playback.roundsCompleted,
      });
    } catch (error) {
      if (error?.name === "B30VoiceQueueFull") {
        await releaseReservation(candidate, reservation.reservedAt);
        await safeUpdateLog(reservation.record.id, "queue-full", "分区播报队列暂满，等待重试");
        return observed({ ok: false, status: "queue-full", retryable: true });
      }
      await safeUpdateLog(reservation.record.id, "failed", error?.message || String(error));
      return observed({ ok: false, status: "tts-error" });
    }
  }

  function acceptCandidate(value, population, source) { return admitCandidate(value, population, false, source); }
  function handleCandidate(value, population) { return admitCandidate(value, population, true); }

  async function markBaseline(candidates) {
    const normalized = (Array.isArray(candidates) ? candidates : []).map(normalizeCandidate)
      .filter((candidate) => candidate && voiceEligibility(candidate) === "eligible");
    if (!normalized.length) return { ok: true, count: 0 };
    return withStorage(async io => {
      const stored = await visitIndexSnapshot(io);
      const dedupe = pruneDedupe(stored[DEDUPE_KEY]);
      const now = Date.now();
      for (const candidate of normalized) {
        dedupe[candidate.eventKey] = now;
        dedupe[`recent:${candidate.plate}|${candidate.zone}`] = now;
      }
      try {await io("write",()=>voiceState.set({ [DEDUPE_KEY]: dedupe }));}
      catch(e){visitIndexes=null;throw e;}
      visitIndexCommitted({[DEDUPE_KEY]:dedupe});
      return { ok: true, count: normalized.length };
    },storeEvidenceContext("baseline","dedupe"));
  }

  // Older content scripts may still send credentials, query strings or
  // fragments. Retain only the diagnostic origin and route before storage.
  function diagnosticRoute(raw) {
    if (typeof raw !== "string" || !raw) return "";
    try {
      const relative = /^\/(?![\/\\])/.test(raw);
      const u = relative ? new URL(raw, "https://invalid.local") : new URL(raw);
      if (!/^https?:$/.test(u.protocol)) return "";
      return ((relative ? "" : u.origin) + u.pathname).slice(0, 240);
    } catch { return ""; }
  }

  async function saveDiagnostic(value) {
    const diagnostic = {
      at: Date.now(),
      lastScanAt: Number(value?.lastScanAt) || Date.now(),
      candidateCount: Math.max(0, Math.round(Number(value?.candidateCount) || 0)),
      freshCount: Math.max(0, Math.round(Number(value?.freshCount) || 0)),
      observerActive: value?.observerActive === true,
      pageUrl: diagnosticRoute(value?.pageUrl),
    };
    await chrome.storage.local.set({ [DIAGNOSTIC_KEY]: diagnostic });
    return diagnostic;
  }

  async function saveSseDiagnostic(value) {
    const diagnostic = {
      at: Date.now(),
      state: ["connecting", "connected", "reconnecting", "disconnected", "degraded"].includes(String(value?.state))
        ? String(value.state)
        : "unknown",
      endpoint: diagnosticRoute(value?.endpoint),
      lastEventAt: Number(value?.lastEventAt) || 0,
      lastChunkAt: Math.max(0, Number(value?.lastChunkAt) || 0),
      lastFrameAt: Math.max(0, Number(value?.lastFrameAt) || 0),
      lastHeartbeatAt: Math.max(0, Number(value?.lastHeartbeatAt) || 0),
      lastValidAt: Math.max(0, Number(value?.lastValidAt) || 0),
      transportConnected: value?.transportConnected === true,
      businessState: String(value?.businessState || "unknown").slice(0, 40),
      reconnectCount: Math.max(0, Math.round(Number(value?.reconnectCount) || 0)),
      error: evidenceText(value?.error),
      pageUrl: diagnosticRoute(value?.pageUrl),
    };
    await chrome.storage.local.set({ [SSE_DIAGNOSTIC_KEY]: diagnostic });
    return diagnostic;
  }

  async function getVoices() {
    const voices = await chrome.tts.getVoices();
    return voices
      .filter((voice) => /^zh(?:-|$)/i.test(String(voice.lang || "")))
      .map((voice) => ({ voiceName: voice.voiceName || "", lang: voice.lang || "", remote: voice.remote === true }));
  }

  async function getReport() {
    await boundedTask(logStorageQueue, DURABLE_TIMEOUT_MS, "report-logs").catch(() => undefined);
    const stored = await chrome.storage.local.get([
      SETTINGS_KEY,
      LOG_KEY,
      DIAGNOSTIC_KEY,
      SSE_DIAGNOSTIC_KEY,
      DYNAMIC_CACHE_STATS_KEY,
    ]);
    const voiceLibrary = await loadPlateManifest();
    const index = visitIndexes || await boundedTask(voiceState.get([DEDUPE_KEY]), DURABLE_TIMEOUT_MS, "report-dedupe").catch(() => ({}));
    const settings = normalizeSettings(stored[SETTINGS_KEY]);
    return {
      settings,
      voiceEngineVersion: "1.9.9",
      capabilities: { bNaturalSynthesis: true, bPageGate: "max", vehicleSource: "sse-only", domVehicleRecognition: false },
      bPageGate: {
        pages: pagesForZone("B"), maximum: settings.maxPagesB,
        state: !screenEnabled || !settings.enabled || !settings.repeatCountB ? "disabled" : pageGateStatus(settings, "B"),
      },
      queueSummary: {
        queueFullAttempts, lastQueueFullAt,
        currentZone: currentAnnouncementEntry?.candidate?.zone || "",
        preparingFirstMs: currentAnnouncementEntry && !currentAnnouncementEntry.audibleStarted
          && !currentAnnouncementEntry.finished && !currentAnnouncementEntry.cancelled
          && currentAnnouncementEntry.roundIndex === 0
          ? Math.max(0, Date.now() - currentAnnouncementEntry.candidate.receivedAt) : 0,
        waitingA: announcementQueue.filter(entry => !entry.finished && !entry.cancelled && entry.candidate.zone === "A").length,
        waitingB: announcementQueue.filter(entry => !entry.finished && !entry.cancelled && entry.candidate.zone === "B").length,
        activePhase: currentAnnouncementEntry ? (currentAnnouncementEntry.audibleStarted ? "playing" : "preparing") : "idle",
        oldestFirstWaitMs: announcementQueue.filter(entry => !entry.finished && !entry.cancelled && entry.roundIndex === 0)
          .reduce((max, entry) => Math.max(max, Date.now() - entry.candidate.receivedAt), 0),
      },
      logs: Array.isArray(stored[LOG_KEY]) ? stored[LOG_KEY].slice(0, LOG_LIMIT) : [],
      dedupeCount: Object.keys(pruneDedupe(index[DEDUPE_KEY])).length,
      diagnostic: { mode: "sse-only", enabled: false, observerActive: false, lastScanAt: 0, candidateCount: 0, freshCount: 0 },
      sseDiagnostic: stored[SSE_DIAGNOSTIC_KEY] || null,
      voices: await getVoices().catch(() => []),
      voiceLibrary: {
        version: voiceLibrary.version,
        expectedCount: voiceLibrary.expectedCount,
        generatedCount: voiceLibrary.generatedCount,
        failedCount: voiceLibrary.failedCount,
        error: voiceLibrary.error || "",
      },
      dynamicVoiceCache: {
        count: Math.max(0, Number(stored[DYNAMIC_CACHE_STATS_KEY]?.count) || 0),
        bytes: Math.max(0, Number(stored[DYNAMIC_CACHE_STATS_KEY]?.bytes) || 0),
        maxRecords: 40000,
        maxBytes: 2 * 1024 * 1024 * 1024,
        maxAgeDays: 0,
        lastCleanupAt: Number(stored[DYNAMIC_CACHE_STATS_KEY]?.lastCleanupAt) || 0,
        lastGeneratedAt: Number(stored[DYNAMIC_CACHE_STATS_KEY]?.lastGeneratedAt) || 0,
        lastGeneratedPlate: String(stored[DYNAMIC_CACHE_STATS_KEY]?.lastGeneratedPlate || ""),
        lastGeneratedZone: ["A", "B"].includes(stored[DYNAMIC_CACHE_STATS_KEY]?.lastGeneratedZone) ? stored[DYNAMIC_CACHE_STATS_KEY].lastGeneratedZone : "",
        lastHitAt: Number(stored[DYNAMIC_CACHE_STATS_KEY]?.lastHitAt) || 0,
        lastHitPlate: String(stored[DYNAMIC_CACHE_STATS_KEY]?.lastHitPlate || ""),
        lastHitZone: ["A", "B"].includes(stored[DYNAMIC_CACHE_STATS_KEY]?.lastHitZone) ? stored[DYNAMIC_CACHE_STATS_KEY].lastHitZone : "",
        lastFallbackAt: Number(stored[DYNAMIC_CACHE_STATS_KEY]?.lastFallbackAt) || 0,
        lastFallbackPlate: String(stored[DYNAMIC_CACHE_STATS_KEY]?.lastFallbackPlate || ""),
        lastFallbackZone: ["A", "B"].includes(stored[DYNAMIC_CACHE_STATS_KEY]?.lastFallbackZone) ? stored[DYNAMIC_CACHE_STATS_KEY].lastFallbackZone : "",
        lastStatus: String(stored[DYNAMIC_CACHE_STATS_KEY]?.lastStatus || "idle"),
        lastPlate: String(stored[DYNAMIC_CACHE_STATS_KEY]?.lastPlate || ""),
        lastError: String(stored[DYNAMIC_CACHE_STATS_KEY]?.lastError || ""),
      },
    };
  }

  async function testVoice(value, preview = {}) {
    if (activeCampaignCount || currentAnnouncementEntry || activeVoiceTest) {
      return { ok: false, status: "production-busy", error: "正在处理现场播报，请稍后再测试" };
    }
    const settings = normalizeSettings(value || await getSettings());
    const candidate = normalizeCandidate({
      plate: preview?.plate || "皖BDA0358",
      zone: preview?.zone || "A",
      eventKey: "voice-test",
    });
    if (!candidate) throw new Error("试听车牌或区域无效");
    if (voiceEligibility(candidate) !== "eligible") throw new Error("语音仅播报皖B车牌，请使用皖B车牌试听");
    if (activeCampaignCount || currentAnnouncementEntry || activeVoiceTest) {
      return { ok: false, status: "production-busy", error: "正在处理现场播报，请稍后再测试" };
    }
    const testId = String(preview.testId || `${Date.now()}-${++announcementSequence}`).slice(0, 120);
    const test = { testId, playbackId: `test-${testId}`, candidate, cancelled: false,
      diagnosticMode: preview.forceOnline || preview.diagnosticMode === "online" ? "online" : "local" };
    activeVoiceTest = test;
    test.expiryTimer = setTimeout(() => { void cancelVoiceTest(testId); },
      test.diagnosticMode === "online" ? DIAGNOSTIC_TIMEOUT_MS : SYSTEM_TTS_TIMEOUT_MS);
    const text = buildSpeechText(candidate);
    try {
      const plan = await audioPlan(candidate);
      assertCampaignActive(test);
      let playback;
      if (test.diagnosticMode === "online") {
        // A connectivity test must not quietly become a cached/local success.
        playback = await playDynamicNatural(candidate, { ...plan, speechText: text }, settings, test);
      } else if (candidate.zone === "B") {
        playback = await playDynamicNatural(candidate, plan, settings, test);
      } else {
        playback = await playLocalPlan(plan, settings, test);
      }
      assertCampaignActive(test);
      return {
        ...playback, ok: true, text, testId, diagnosticMode: test.diagnosticMode,
        audioMode: playback.mode,
        fallbackReason: String(playback.fallbackReason || "").slice(0, 220),
      };
    } catch (error) {
      if (test.cancelled) return { ok: false, status: "test-cancelled", error: "测试已取消", testId };
      throw error;
    } finally {
      clearTimeout(test.expiryTimer);
      if (activeVoiceTest === test) activeVoiceTest = null;
    }
  }

  async function clearLogs() {
    if (logStoragePending >= STORAGE_QUEUE_LIMIT) throw new Error("最近播报日志正在保存，请稍后再清空");
    await withLogStorage(() => chrome.storage.local.set({ [LOG_KEY]: [] }));
    return { ok: true };
  }

  function authorizePlayback(playbackId, attemptId = "") {
    // Duplicate IPC for one attempt shares the same decision. In particular,
    // a second failing write must not turn a granted permit into a safe retry.
    const key = `${String(playbackId)}|${String(attemptId)}`;
    if (playbackAuthorizationRequests.has(key)) return playbackAuthorizationRequests.get(key);
    const task = authorizePlaybackOnce(playbackId, attemptId)
      .finally(() => { if (playbackAuthorizationRequests.get(key) === task) playbackAuthorizationRequests.delete(key); });
    playbackAuthorizationRequests.set(key, task);
    return task;
  }

  async function authorizePlaybackOnce(playbackId, attemptId = "") {
    const test = activeVoiceTest?.playbackId === playbackId ? activeVoiceTest : null;
    const entry = test || currentAnnouncementEntry;
    const attempt = attemptId ? offscreenAttemptsById.get(String(attemptId)) : null;
    const eligible = (checkHeld = false) => {
      const settings = currentVoiceSettings || entry?.settings;
      const live = test ? activeVoiceTest === test && !test.cancelled && !activeCampaignCount
        : entry && currentAnnouncementEntry === entry && entry.playbackId === playbackId && !entry.finished && !entry.cancelled
          && settings?.enabled && !announcementsPaused && screenEnabled && entry.roundIndex < roundsForZone(settings, entry.candidate.zone)
          && Date.now() < candidateExpiresAt(entry.candidate) && !departureBlocksCandidate(entry.candidate)
          && (!entry.rosterNotBefore || !!attemptId) && !playbackWasCancelled(playbackId)
          && (checkHeld ? entry.needsPresence && beforeFirstPermit(entry)
            : !entry.needsPresence && locationStatus(entry.candidate) === "known"
              && pageGateAllows(settings, entry.candidate.zone));
      return Boolean(live && (!attemptId || (attempt && offscreenAttemptsById.get(String(attemptId)) === attempt
        && !attempt.invalidated && attempt.playbackId === playbackId && entry?.offscreenAttempt === attempt)));
    };
    if (!test) cancelReplacedBeforeStart(entry);
    let allowed = eligible(), persistenceFailed = false;
    const metrics={};
    if (allowed && !test && !attempt?.authorized && !entry.playbackAuthorized) {
      entry.dispatchLeadMs=evidenceNow()-attempt?.dispatchTick;
      try { await persistEntry(entry, "authorized", metrics); }
      catch { persistenceFailed = true; }
      // Cancellation, supersession and page gates may change during the write.
      cancelReplacedBeforeStart(entry);
      allowed = !persistenceFailed && eligible();
    }
    // An exact negative response is not a lost positive one. A reconnected
    // player must make a new request; never authorize a stale attempt.
    if (!allowed && !test && entry?.playbackId === playbackId && sourceUnavailable())
      holdFirstForRoster(entry);
    const rosterDenied = !allowed && !test && !!attempt && eligible(true);
    if (rosterDenied) attempt.rosterDenied = true;
    const retryable = rosterDenied || (persistenceFailed && !allowed && eligible()
      && !attempt?.authorized && !entry?.playbackAuthorized && !entry?.audibleStarted);
    if (retryable) {
      // The permission has never been sent. An already-started Chrome write
      // still owns its serial slot; keep a recoverable memory phase so the
      // next serialized checkpoint supersedes a late authorized snapshot.
      if (attempt) attempt.invalidated = true;
      entry.roundMayHavePlayed = false;
      journal.set(entry.record.id, entryJournal(entry, "preparing"));
    }
    if (allowed) {
      if (attempt) attempt.authorized = true;
      entry.roundMayHavePlayed = true;
      entry.playbackAuthorized = true;
      if (!entry.firstPreparedAt) entry.firstPreparedAt = Date.now();
      if (entry.record) void safeUpdateLog(entry.record.id, "prepared", "", { firstPreparedAt: entry.firstPreparedAt });
    }
    const settings = currentVoiceSettings || entry?.settings;
    const permitReason=allowed?'authorized':test?'test-not-authorized':!entry?'no-current-campaign':entry.playbackId!==playbackId?'playback-id-mismatch':entry.cancelled||entry.finished?'cancelled-or-finished':!settings?.enabled||announcementsPaused||!screenEnabled?'disabled':Date.now()>=candidateExpiresAt(entry.candidate)?'expired':departureBlocksCandidate(entry.candidate)?'departed':!pageGateAllows(settings,entry.candidate.zone)?pageGateStatus(settings,entry.candidate.zone):entry.roundIndex>=roundsForZone(settings,entry.candidate.zone)?'round-limit':'stale-attempt';
    const reason = rosterDenied ? "first-roster-pending" : persistenceFailed ? "authorization-storage-failed" : permitReason;
    diag("permit",entry?.candidate||{},{...metrics,playbackId,attemptId,logId:entry?.record?.id||"",allowed,reason,round:(entry?.roundIndex||0)+1});
    diag("preparation-end",entry?.candidate||{},{playbackId,logId:entry?.record?.id||"",status:allowed?"ready":"rejected"});
    return { ok: true, allowed, reason, retryable, safeNotStarted: retryable };
  }

  globalThis.B30VoiceManager = {
    diagnosticVoiceSnapshot,
    diagnosticState:()=>({queueLength:announcementQueue.length,activeCount:activeCampaignCount,storagePending,logStoragePending,storageQueueLimit:STORAGE_QUEUE_LIMIT,pagesA:pagesForZone("A"),pagesB:pagesForZone("B"),current:currentAnnouncementEntry?{logId:currentAnnouncementEntry.record.id,playbackId:currentAnnouncementEntry.playbackId,zone:currentAnnouncementEntry.candidate.zone,audibleStarted:currentAnnouncementEntry.audibleStarted,authorized:currentAnnouncementEntry.playbackAuthorized}:null,screenEnabled,announcementsPaused}),
    authorizePlayback,
    acceptCandidate,
    clearInferredDeparture,
    DEFAULT_SETTINGS,
    audioPlan,
    buildSpeechText,
    buildSystemSpeechText,
    smoothSpokenPlate,
    buildTokenFallbackSegments,
    clearLogs,
    cancelVisit,
    cancelVoiceTest,
    getReport,
    getSettings,
    canObservePlayer,
    hasOffscreenDocument,
    handleCandidate,
    updatePopulation,
    removePopulationSource,
    pagesForZone,
    handleDeparture,
    handlePlaybackEvent,
    markBaseline,
    saveDiagnostic,
    saveSseDiagnostic,
    saveSettings,
    spokenPlate,
    stopAll,
    testVoice,
  };

  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[SCREEN_SETTINGS_KEY]) {
      const previousScreen = screenEnabled;
      screenEnabled = changes[SCREEN_SETTINGS_KEY].newValue?.enabled !== false;
      if (screenEnabled && (!previousScreen || changes[SCREEN_SETTINGS_KEY].oldValue?.enabled === false)) {
        withdraw("A", "disabled-seen");
        withdraw("B", "disabled-seen");
      }
      diag('screen-setting-changed',{},{screenEnabled});
      screenStateLoaded = true;
      if (!screenEnabled) void stopAll("screen-disabled", false);
      else void getSettings().then((settings) => {
        if (screenEnabled) announcementsPaused = !settings.enabled;
      });
    }
    if (!changes[SETTINGS_KEY]) return;
    // Our own commit applies the latest intent. An old onChanged may arrive
    // while a newer stop is already in effect.
    const next = normalizeSettings(changes[SETTINGS_KEY].newValue);
    const key = JSON.stringify(next);
    const echo = settingEchoes.find(item => item.key === key && Date.now() - item.at < 15000);
    if (echo) { discardSettingEcho(echo); return; }
    if (pendingSettings && next.enabled) return;
    muting = { all:false, A:false, B:false };
    void applyLiveVoiceSettings(next);
    const enabled = changes[SETTINGS_KEY].newValue?.enabled === true;
    announcementsPaused = !enabled || !screenEnabled;
    if (!enabled && changes[SETTINGS_KEY].oldValue?.enabled === true) void stopAll("settings-disabled", false);
  });
})();
