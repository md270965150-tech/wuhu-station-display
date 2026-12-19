/* R8 native transport adapter. Chrome never connects to the upstream service. */
(() => {
  "use strict";
  const HOST = "com.b30.voice_bridge_ab";
  const LEGACY = "com.b30.voice_bridge";
  const TRACE_KEY = "b30NativeTransportTraceV184";
  const TRACE_LIMIT = 160, OPERATION_LIMIT = 64, RESULT_LIMIT = 16;
  const MAX_AUDIO_BASE64 = Math.ceil(512 * 1024 / 3) * 4;
  const pending = new Map(), operations = new Map(), results = new Map();
  const events = [];
  const breaker = () => ({ failures: 0, lastFailureAt: 0, blockedUntil: 0, reason: "" });
  const breakers = { A: breaker(), B: breaker() };
  const counter = () => ({ attempts: 0, completed: 0, generated: 0, failed: 0, circuitSkipped: 0, joined: 0, recovered: 0 });
  const counts = { A: counter(), B: counter(), diagnostic: counter() };
  const sessionStartedAt = Date.now();
  let persistTimer = null;
  let traceLoading = false, traceWriting = false, traceDirty = false;
  const profile = zone => `${zone === "A" ? "xiaoxiao-full-a-zone-v2" : "xiaoxiao-full-b-native-v1"}|zh-CN-XiaoxiaoNeural|-4%|-2Hz`;
  const redact = value => {
    // Keep the transport's legacy token filters (including compound names).
    // The optional shared policy also covers file paths and bearer credentials.
    const masked = String(value || "").replace(/(?:https?|wss?):\/\/\S+/gi, "[URL removed]")
      .replace(/\b(authorization|proxy-authorization|cookie|set-cookie)\s*[:=][^\r\n]*/gi, "$1=[redacted]")
      .replace(/(token|sec-ms-gec|cookie|authorization)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]");
    const scrub = globalThis.B30DiagnosticCore?.scrub;
    if (typeof scrub !== "function") return masked.slice(0, 260);
    try { return scrub(masked, 260); } catch { return "[redacted]"; }
  };
  const safeId = value => /^[a-zA-Z0-9_:.-]{1,160}$/.test(String(value || "")) ? String(value) : "";
  const campaignTraceId = value => /^(?:campaign-)?v190-皖B[A-Z0-9警]{5,6}-[AB]-[0-9]{1,16}-[a-z0-9]{1,12}(?:-round-\d{1,3})?$/.test(String(value||"")) ? String(value) : safeId(value);
  function fail(stage, detail, request) {
    stage = /^[a-z0-9_-]{1,64}$/i.test(String(stage || "")) ? String(stage) : "native-response";
    const error = new Error(`[${stage}] ${redact(detail)}`);
    error.stage = stage;
    if (request) {
      error.requestId = request.requestId;
      error.operationId = request.operationId || "";
      error.zone = request.zone;
      error.deadlineAt = request.deadlineAt;
      error.elapsedMs = Math.max(0, Date.now() - request.startedAt);
    }
    return error;
  }
  function enrich(error, request) {
    for (const [key, value] of Object.entries({ requestId: request.requestId, operationId: request.operationId || "", zone: request.zone,
      deadlineAt: request.deadlineAt, elapsedMs: Math.max(0, Date.now() - request.startedAt) })) error[key] = value;
    return error;
  }
  function diagnostics() {
    pruneOperations();
    return { version: "1.9.9", sessionStartedAt, countsScope: "service-worker-session", events: events.map(event => ({ ...event })),
      breakers: { A: { ...breakers.A }, B: { ...breakers.B } },
      counts: { A: { ...counts.A }, B: { ...counts.B }, diagnostic: { ...counts.diagnostic } },
      pendingCount: pending.size, recoverableCount: results.size };
  }
  function persistTrace() {
    if (!globalThis.chrome?.storage?.local?.set) return;
    traceDirty = true;
    if (traceLoading || traceWriting || persistTimer !== null) return;
    // Keep one replaceable snapshot, not a stack of full histories when
    // storage slows down. Neither generation nor playback waits for it.
    persistTimer = setTimeout(async () => {
      persistTimer = null;
      traceWriting = true;
      traceDirty = false;
      try { await chrome.storage.local.set({ [TRACE_KEY]: diagnostics() }); }
      catch { /* Diagnostics must never interrupt audio. */ }
      finally {
        traceWriting = false;
        if (traceDirty) persistTrace();
      }
    }, 400);
  }
  function cleanTrace(value) {
    if (!value || typeof value !== "object") return null;
    const event = { at: Number.isFinite(value.at) ? value.at : Date.now(), stage: redact(value.stage || "native").slice(0, 64) };
    if (["A", "B"].includes(value.zone)) event.zone = value.zone;
    const plate = String(value.plate || "").replace(/[·•\s_-]/g, "").toUpperCase();
    if (/^皖B[A-Z0-9警]{5,6}$/.test(plate)) event.plate = plate;
    for (const key of ["requestId", "operationId", "attemptId", "instanceId", "previousInstanceId", "playbackId"]) {
      const id = safeId(value[key]); if (id) event[key] = id;
    }
    for (const key of ["logId","playbackId"]) { const id=campaignTraceId(value[key]); if(id)event[key]=id; }
    if(/^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(String(value.extensionVersion||"")))event.extensionVersion=value.extensionVersion;
    for(const k of ["eventSession","traceId"]) { const id=safeId(value[k]);if(id)event[k]=id; }
    const linked=safeId(value.linkedOperationId); if(linked)event.linkedOperationId=linked;
    if(["foreground","prefetch","diagnostic"].includes(value.purpose))event.purpose=value.purpose;
    for(const key of ["ioStage","cacheSource","reason"])if(value[key])event[key]=redact(value[key]).slice(0,96);
    for (const key of ["elapsedMs", "deadlineAt", "audioBytes", "idleMs","budgetMs","remainingBudgetMs","openMs","rowMs","commitMs","lateByMs","cacheOrdinal","auditRunMs"]) if (Number.isFinite(value[key]) && value[key] >= 0) event[key] = value[key];
    for (const key of ["authorized", "stopped","lateTracked","auditAtStart","auditActive"]) if (typeof value[key] === "boolean") event[key] = value[key];
    for (const key of ["error", "status"]) if (value[key]) event[key] = redact(value[key]);
    return event;
  }
  function recordTrace(value) {
    try { globalThis.B30Diagnostic?.emit({source:value?.instanceId?'offscreen-runtime-proxy':"native-transport",...value}); } catch {}
    const event = cleanTrace(value); if (!event) return;
    events.push(event); if (events.length > TRACE_LIMIT) events.splice(0, events.length - TRACE_LIMIT);
    persistTrace();
  }
  function hydrateTrace() {
    if (!globalThis.chrome?.storage?.local?.get) return;
    traceLoading = true;
    let settled = false;
    const finish = stored => {
      if (settled) return; settled = true;
      clearTimeout(deadline);
      const prior = stored?.[TRACE_KEY]?.events;
      if (Array.isArray(prior)) {
        const merged = prior.slice(-TRACE_LIMIT).map(cleanTrace).filter(Boolean).concat(events);
        events.splice(0, events.length, ...merged.slice(-TRACE_LIMIT));
      }
      // Playback counters and circuit state belong to this worker session;
      // historical trace events alone survive a restart.
      traceLoading = false;
      if (events.length) persistTrace();
    };
    // A lost startup read must not suppress this worker’s entire trace.
    // A late response cannot overwrite events collected after the timeout.
    const deadline = setTimeout(() => {
      finish(null);
      recordTrace({ stage:"native-trace-load-timeout", status:"timeout", budgetMs:2200 });
    }, 2200);
    try {
      const loading = chrome.storage.local.get(TRACE_KEY, value => {
        const error = chrome.runtime.lastError;
        finish(error ? null : value);
      });
      if (loading?.then) loading.then(finish, () => finish(null));
    } catch { finish(null); }
  }
  function trace(request, stage, extra = {}) {
    recordTrace({ at: Date.now(), stage, zone: request.zone, plate: request.plate, requestId: request.requestId,
      operationId: request.operationId, ...(request.evidence||{}), deadlineAt: request.deadlineAt, elapsedMs: Math.max(0, Date.now() - request.startedAt), ...extra });
  }
  function normalize(value) {
    if (value?.action !== "tts" || !["A", "B"].includes(value.zone)) throw fail("validate", "分区必须为A或B");
    const plate = String(value.plate || "").replace(/[·•\s_-]/g, "").toUpperCase();
    if (!/^皖B[A-Z0-9]{5,6}$/.test(plate)) throw fail("validate", "无效车牌");
    const deadlineAt = Math.min(Date.now() + 8000, Number(value.deadlineAt) || Date.now() + 8000);
    if (deadlineAt <= Date.now()) throw fail("native-timeout", "请求已超过总截止时间");
    if (value.operationId && !safeId(value.operationId)) throw fail("validate", "无效合成任务标识");
    return { action: "tts", protocol: 2, plate, zone: value.zone, profile: profile(value.zone),
      requestId: crypto.randomUUID().replace(/-/g, ""), deadlineAt, startedAt: Date.now(), operationId: safeId(value.operationId),
      evidence:{attemptId:safeId(value.attemptId),logId:campaignTraceId(value.logId), playbackId:campaignTraceId(value.playbackId),
        purpose:value.bypassCache===true?"diagnostic":value.purpose==="prefetch"?"prefetch":"foreground"},
      bypassCache: value.bypassCache === true };
  }
  function boundedAudio(response) {
    const audio = response?.audioBase64;
    if (typeof audio !== "string" || !audio.length) throw fail("native-audio", "本机服务未返回音频数据");
    const bytes = Math.floor(audio.length * 3 / 4) - (audio.endsWith("==") ? 2 : audio.endsWith("=") ? 1 : 0);
    if (audio.length > MAX_AUDIO_BASE64 || bytes > 512 * 1024) throw fail("native-audio", "本机音频超过512KB限制");
  }
  function call(host, value, deadlineAt, observedRequest) {
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, result) => { if (done) return; done = true; clearTimeout(timer); fn(result); };
      const timer = setTimeout(() => finish(reject, fail("native-timeout", "本机请求超过总截止时间")), Math.max(1, deadlineAt - Date.now()));
      try {
        chrome.runtime.sendNativeMessage(host, value, response => {
          const error = chrome.runtime.lastError;
          if (done || Date.now() >= deadlineAt) {
            // Evidence only: late bytes are never decoded, saved or played.
            if(observedRequest)trace(observedRequest,"native-late-response",{
              lateByMs:Math.max(0,Date.now()-deadlineAt), status:error?"transport-error":response?.ok===true?"reply-ok":response?.ok===false?"reply-error":"no-reply",
              reason:!error && /^[a-z0-9-]{1,48}$/.test(String(response?.stage||""))?response.stage:undefined});
            if(done)return;
            finish(reject, fail("native-timeout", "本机音频到达时已超过总截止时间")); return; }
          if (error) {
            const missingHost = /specified native messaging host not found/i.test(error.message || "");
            const hint = host === HOST && missingHost
              ? 'A/B本机服务未注册；请运行当前完整包根目录 Install_AB_Voice.cmd，看到PASS后重载扩展。旧A区服务不能合成B区。'
              : error.message;
            const failure = fail("native-connect", hint);
            failure.missingHost = missingHost;
            finish(reject, failure); return;
          }
          if (!response?.ok) { finish(reject, fail(response?.stage || "native-response", response?.error || "本机服务响应无效")); return; }
          finish(resolve, response);
        });
      } catch (error) { finish(reject, fail("native-connect", error.message)); }
    });
  }
  async function perform(request) {
    let response;
    const { startedAt, operationId, evidence, ...payload } = request; // local correlation keys are never sent upstream
    trace(request, "native-send",{remainingBudgetMs:Math.max(0,request.deadlineAt-Date.now())});
    try { response = await call(HOST, payload, request.deadlineAt, request); }
    catch (error) {
      // Missing new registration alone permits A's original A-only route.
      if (request.zone !== "A" || !error.missingHost) throw error;
      trace(request, "native-legacy-a");
      response = await call(LEGACY, { action: "tts", plate: request.plate,
        text: `请车牌号为${request.plate}的乘客，前往A区乘车。`, bypassCache: request.bypassCache }, request.deadlineAt);
      boundedAudio(response);
      return { ...response, requestId: request.requestId, zone: "A", profile: profile("A"), transport: "legacy-a", upstreamGenerated: false };
    }
    if (response.protocol !== 2 || response.zone !== request.zone || response.profile !== request.profile
      || response.requestId !== request.requestId || response.complete !== true) {
      throw fail("bridge-capability", "本机服务未确认正确分区、句式或完整音频；请安装配套A/B本机服务");
    }
    boundedAudio(response);
    return { ...response, transport: "native-r8-ab" };
  }
  function breakerFor(zone) {
    const state=breakers[zone];
    // Never let a system clock correction turn a short cooldown into a
    // multi-hour outage. The next actual request rechecks the service.
    if(state.lastFailureAt>Date.now())return breakers[zone]=breaker();
    return state;
  }
  function noteFailure(error, request) {
    if (request.bypassCache) return;
    const message = String(error.message || "");
    // Busy, cancellation, and bad input describe this task, not service health.
    if (/\[(?:native-busy|bridge-busy|validate|validate-request|cancelled|canceled|abort|operation-cancelled)\]/i.test(message)) return;
    const state = breakerFor(request.zone), now = Date.now();
    if (!state.failures || now - state.lastFailureAt > 60000) state.failures = 0;
    state.failures += 1; state.lastFailureAt = now; state.reason = redact(message);
    const permanent = error.missingHost || /\[(?:bridge-capability|native-capability)\]/i.test(message);
    // 429 is an explicit refusal, even if a local bridge wraps it in
    // HTTP 503. Do not issue another upstream probe during this short pause.
    // Other zones, offline playback and the operator's test stay independent.
    const limited=/\bHTTP(?:\/\d+(?:\.\d+)?)?\s*[:=]?\s*429\b/i.test(message);
    const pause = limited ? Math.min(30000,10000*state.failures)
      : permanent ? 15000 : state.failures < 2 ? 0 : Math.min(15000, (state.failures - 1) * 5000);
    state.blockedUntil = Math.max(state.blockedUntil,pause ? now + pause : 0);
    if (pause) trace(request, "native-circuit-open", { error: message, status: `暂停${pause / 1000}秒；连续失败${state.failures}次` });
  }
  function pruneOperations() {
    const now = Date.now();
    for (const [id, entry] of operations) {
      if (entry.createdAt + 30000 <= now) { operations.delete(id); results.delete(id); }
      else if (entry.deadlineAt <= now) { results.delete(id); }
    }
  }
  function bindOperation(request, key, promise, actualRequest) {
    if (!request.operationId || request.bypassCache) return;
    const id = request.operationId;
    const entry = { key, createdAt: Date.now(), deadlineAt: Math.min(request.deadlineAt, actualRequest.deadlineAt),
      request: actualRequest, promise, status: "pending", error: null };
    operations.set(id, entry);
    while (operations.size > OPERATION_LIMIT) {
      const oldest = operations.keys().next().value; operations.delete(oldest); results.delete(oldest);
    }
    promise.then(response => {
      if (operations.get(id) !== entry) return;
      entry.promise = null; entry.status = "complete";
      if (entry.deadlineAt <= Date.now() || entry.createdAt + 30000 <= Date.now()) return;
      if (typeof response.audioBase64 !== "string" || response.audioBase64.length > MAX_AUDIO_BASE64) return;
      results.set(id, response);
      while (results.size > RESULT_LIMIT) results.delete(results.keys().next().value);
    }, error => {
      if (operations.get(id) !== entry) return;
      entry.promise = null; entry.status = "failed"; entry.error = error;
    });
  }
  function synthesize(value) {
    const request = normalize(value);
    const key = `${request.zone}|${request.plate}|${request.profile}${request.bypassCache ? `|probe:${request.requestId}` : ""}`;
    pruneOperations();
    if (request.operationId && !request.bypassCache) {
      const entry = operations.get(request.operationId);
      if (entry) {
        if (entry.key !== key) throw fail("validate", "同一合成任务不能更换车牌或分区", request);
        if (entry.deadlineAt <= Date.now()) return Promise.reject(fail("native-timeout", "原合成任务已超过总截止时间；不重新提交", entry.request));
        if (entry.promise) return entry.promise;
        if (entry.error) return Promise.reject(entry.error);
        const response = results.get(request.operationId);
        if (!response) return Promise.reject(fail("native-recovery-unavailable", "原任务音频已释放；不重复联网生成", entry.request));
        counts[request.zone].recovered += 1;
        trace(entry.request, "native-result-reused", { status: "同一任务恢复；原请求ID和截止时间保持不变" });
        return Promise.resolve({ ...response, recoveryReuse: true, deadlineAt: entry.deadlineAt });
      }
    }
    // Join the original promise only while that operation's deadline is valid.
    const existing = pending.get(key);
    if (existing && existing.deadlineAt > Date.now()) {
      counts[request.zone].joined += 1;
      trace(existing.request, "native-inflight-joined", { ...request.evidence, operationId: request.operationId,linkedOperationId:existing.request.operationId });
      bindOperation(request, key, existing.promise, existing.request);
      return existing.promise;
    }
    const state = breakerFor(request.zone), count = counts[request.bypassCache ? "diagnostic" : request.zone];
    if (!request.bypassCache && state.blockedUntil > Date.now()) {
      count.circuitSkipped += 1;
      const error = fail("native-circuit", `${request.zone}区自然语音暂缓新请求；${Math.ceil((state.blockedUntil - Date.now()) / 1000)}秒后恢复尝试。最近原因：${state.reason}`, request);
      error.retryAt = state.blockedUntil;
      trace(request, "native-circuit-skipped", { error: error.message });
      return Promise.reject(error);
    }
    count.attempts += 1;
    const promise = perform(request).then(response => {
      count.completed += 1;
      if (response.upstreamGenerated === true) count.generated += 1;
      if (!request.bypassCache && breakers[request.zone].blockedUntil<=Date.now()) breakers[request.zone] = breaker();
      const result = { ...response, deadlineAt: request.deadlineAt, elapsedMs: Math.max(0, Date.now() - request.startedAt) };
      trace(request, "native-complete", { audioBytes: Number(response.bytes) || Math.floor((response.audioBase64?.length || 0) * 3 / 4), status: request.bypassCache ? "diagnostic" : "production" });
      return result;
    }, original => {
      const error = enrich(original, request); count.failed += 1;
      trace(request, "native-failed", { error: error.message }); noteFailure(error, request);
      throw error;
    }).finally(() => { if (pending.get(key)?.promise === promise) pending.delete(key); });
    pending.set(key, { deadlineAt: request.deadlineAt, promise, request });
    bindOperation(request, key, promise, request);
    return promise;
  }
  async function health() {
    const response = await call(HOST, { action: "health", protocol: 2 }, Date.now() + 5000);
    if (response.protocol !== 2 || !["A", "B"].every(zone => response.zones?.includes(zone))) {
      throw fail("bridge-capability", "服务不支持A/B分区协议2");
    }
    return response;
  }
  globalThis.B30NativeVoiceTransport = { synthesize, health, profile, normalize, redact, diagnostics, recordTrace };
  hydrateTrace();
})();
