/* Local diagnostic schema v1; explicit allowlist, no raw frames or credentials. */
(() => {
  'use strict';
  const fields = 'at stage source traceId eventKey visitKey recordId logId playbackId requestId operationId attemptId instanceId frameId parentFrameId plate zone eventType receivedAt entryAt departureAt fresh seen action reason status error queueLength activeCount pendingCount pagesA pagesB minPagesA maxPagesB repeatCountA repeatCountB enabled rate volume pitch settingsVersion round roundsCompleted repeatCount completionReason cancellationReason firstPreparationStartedAt firstPreparedAt firstStartedAt elapsedMs deadlineAt audioBytes allowed authorized restored attempt expiresAt rows businessValid complete timeSource sourceAt stopped screenEnabled announcementsPaused timingVersion operationalEntryAt operationalDepartureAt firstReceivedAt timeBasis sourceTimeDeltaMs sourceChronologyUncertain previouslyObserved deliverySettled validationReason retryable safeNotStarted audioState audioClockSeconds audioSampleRate audioBaseLatencyMs audioOutputLatencyMs audioContextGeneration outputDeviceChangePending lastOutputDeviceChangeAt lastAudioFailure speakerVerified queueWaitMs writeMs extensionVersion eventSession eventUid operation phase ioStage operationMs readMs budgetMs workerStartedAt blockerId blockerOperation blockerPhase blockerIoStage blockerRunMs audioMode decodeSignal pcmPeak decodedMs effectiveMs scheduledSources permitState contextAtPermitReply linkedOperationId remainingBudgetMs openMs rowMs commitMs lateByMs cacheSource purpose lateTracked candidateSource'.split(' ');
  const settingsFields = 'enabled repeatCountA repeatCountB minPagesA maxPagesB rate volume pitch voiceName'.split(' ');
  const scrub = value => String(value).replace(/(?:https?|wss?):\/\/[^\s]+/gi, '[URL removed]').replace(/\b(?:authorization|proxy-authorization|cookie|set-cookie|token|secret|api[_-]?key|sec-ms-gec)["']?\s*[:=]\s*[^\r\n]*/gi, '[credential removed]').slice(0,240);
  // Source mark belongs to these loaded player bytes, including when a stale
  // document outlives a worker. Never infer the version of old/unknown rows.
  function playerBuildVersion() {
    try {
      if(globalThis.location?.protocol!=="chrome-extension:" || globalThis.location?.pathname!=="/offscreen.html")return "";
      const stamp=globalThis.document?.querySelector('meta[name="b30-player-build"]')?.content;
      return /^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(String(stamp))?stamp:"";
    } catch { return ""; }
  }
  const day = at => new Date(at + 8*3600000).toISOString().slice(0,10);
  const stamp = at => new Date(at + 8*3600000).toISOString().replace('Z','+08:00');
  function settings(value) {
    const result={}; for(const key of settingsFields) { const v=value?.[key]; if(['string','boolean','number'].includes(typeof v))result[key]=typeof v==='string'?scrub(v):v; }
    return result;
  }
  function version(value) { const text=JSON.stringify(settings(value)); let h=2166136261; for(let i=0;i<text.length;i++)h=Math.imul(h^text.charCodeAt(i),16777619); return 's-'+(h>>>0).toString(16); }
  function clean(value) {
    const out={}; for(const key of fields) { const v=value?.[key]; if(typeof v==='string')out[key]=scrub(v); else if(typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)))out[key]=v; }
    out.at=Number.isFinite(out.at)?out.at:Date.now(); out.day=day(out.at); out.beijingAt=stamp(out.at); out.timeSource=out.timeSource||'device-clock-uncalibrated';
    if(value?.settings) {out.settings=settings(value.settings);out.settingsVersion=version(out.settings);}
    return out;
  }
  // Read-only incident windows deliberately exclude unrelated weather, news and raw frames.
  const voiceEvidenceRow=e=>!!e && (!!e.playbackId || !!e.logId || !!e.attemptId || !!e.operationId || /^(?:voice|audio|offscreen|settings|manager|admission|queued|queue-|preparation|permit|round-|playback|recovery|retry|cache|decode|fallback|native|system-engine|sse-connection|sse-connect|sse-disconnect|terminal|departure|dispatch|delivery)/.test(String(e.stage||'')));
  globalThis.B30DiagnosticCore={clean,day,stamp,settings,version,voiceEvidenceRow,playerBuildVersion};
})();
