/* Local diagnostic schema v1; explicit allowlist, no raw frames or credentials. */
(() => {
  'use strict';
  const fields = 'at stage source traceId eventKey visitKey recordId logId playbackId requestId operationId attemptId instanceId previousInstanceId idleMs playerAgeMs silentSink frameId parentFrameId plate zone eventType receivedAt entryAt departureAt fresh seen action reason status error queueLength activeCount pendingCount pagesA pagesB minPagesA maxPagesB repeatCountA repeatCountB enabled rate volume pitch settingsVersion round roundsCompleted repeatCount completionReason cancellationReason firstPreparationStartedAt firstPreparedAt firstStartedAt elapsedMs deadlineAt audioBytes allowed authorized restored attempt expiresAt rows businessValid complete timeSource sourceAt stopped screenEnabled announcementsPaused timingVersion operationalEntryAt operationalDepartureAt firstReceivedAt timeBasis sourceTimeDeltaMs sourceChronologyUncertain previouslyObserved deliverySettled validationReason retryable safeNotStarted audioState audioClockSeconds audioSampleRate audioBaseLatencyMs audioOutputLatencyMs audioContextGeneration outputDeviceChangePending lastOutputDeviceChangeAt lastAudioFailure speakerVerified queueWaitMs writeMs extensionVersion eventSession eventUid operation phase ioStage operationMs readMs budgetMs workerStartedAt blockerId blockerOperation blockerPhase blockerIoStage blockerRunMs audioMode decodeSignal pcmPeak decodedMs effectiveMs scheduledSources permitState contextAtPermitReply linkedOperationId remainingBudgetMs openMs rowMs commitMs lateByMs cacheSource purpose lateTracked candidateSource storageLane cacheOrdinal auditAtStart auditActive auditRunMs'.split(' ');
  const settingsFields = 'enabled repeatCountA repeatCountB minPagesA maxPagesB rate volume pitch voiceName'.split(' ');
  const scrub = (value,max=240) => String(value)
    .replace(/(?:https?|wss?|file):\/\/[^\s]+/gi, '[URL removed]')
    .replace(/\b(?:authorization|proxy-authorization|cookie|set-cookie|(?:(?:access|refresh|id)[_-]?)?token|(?:client[_-]?)?secret|pass(?:word|wd)|api[_-]?key|sec-ms-gec)["']?\s*[:=]\s*[^\r\n]*/gi,'[credential removed]')
    .replace(/\bBearer\s+\S+/gi,'[credential removed]')
    .replace(/(?:\b[A-Z]:[\\/]+Users[\\/]+|\/(?:Users|home)\/)[^\r\n\\/]*/gi,'[user]')
    .slice(0,Number.isSafeInteger(max)&&max>=0?Math.min(max,500):240);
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
    // Never let a malformed timestamp make the other 63 rows uncommittable.
    // Do not label the replacement timestamp as upstream or calibrated.
    if(!Number.isFinite(out.at)||Math.abs(out.at)>8.63e15){
      if(value?.at!=null)out.timeSource='invalid-time-device-fallback';
      out.at=Date.now();
    }
    out.beijingAt=stamp(out.at);out.day=out.beijingAt.slice(0,10);out.timeSource=out.timeSource||'device-clock-uncalibrated';
    if(value?.settings) {out.settings=settings(value.settings);out.settingsVersion=version(out.settings);}
    return out;
  }
  // Older stores already use the event allowlist, but not the current rules
  // for paths and credentials. Recheck their *copies* before indexing/ZIP,
  // without inventing an acquisition time or a version for historical rows.
  const archiveFields = new Set([...fields,'beijingAt','day','settings']);
  function forArchive(row){
    if(!row||typeof row!=='object')return {};
    let safe=row;
    for(const k in row){
      if(!Object.hasOwn(row,k))continue;
      const v=row[k];
      if(!archiveFields.has(k)||(!['string','number','boolean'].includes(typeof v)&&k!=='settings')){
        if(safe===row)safe={...row};
        delete safe[k]; continue;
      }
      if(k==='settings'){
        if(safe===row)safe={...row};
        safe.settings=settings(v); continue;
      }
      if(typeof v==='string'&&(v.length>240||/[\\/:=]|bearer\s/i.test(v))){
        const masked=scrub(v);
        if(masked!==v){if(safe===row)safe={...row};safe[k]=masked;}
      }
    }
    return safe;
  }
  // Read-only incident windows deliberately exclude unrelated weather, news and raw frames.
  const voiceEvidenceRow=e=>!!e && (!!e.playbackId || !!e.logId || !!e.attemptId || !!e.operationId || /^(?:voice|audio|offscreen|settings|manager|admission|queued|queue-|preparation|permit|round-|playback|recovery|retry|cache|decode|fallback|native|system-engine|sse-connection|sse-connect|sse-disconnect|terminal|departure|dispatch|delivery)/.test(String(e.stage||'')));
  // Preserve a full settings sample at admission, on changes, and on errors.
  // Ordinary progress rows point at the same settingsVersion, not a new copy
  // of every setting. Never discard stages, timestamps or correlation IDs.
  function critical(row) {
    return !!(row.error||row.allowed===false||row.authorized===false||
      /^(?:settings-|seen-fresh|manager-admission|queued$|playback-first-start|campaign-terminal|delivery-terminal|departure|sse-departure|voice-storage|permit-retracted|cancel)/.test(row.stage||'')||
      /fail|reject|uncertain|abort|cancel|timeout|error|retry|skip|fallback|late-|denied|unavailable|stalled/.test([row.stage,row.status,row.reason].join(' ')));
  }
  function compact(row) {
    if(!critical(row))delete row.settings;
    for(const k of ['error','reason','recordId','frameId','lastAudioFailure'])if(row[k]==='')delete row[k];
    return row;
  }
  function dailyLine(day,d) {
    const t=d.terminalNoStart;
    const time=d.timedStarts?(d.maxMs/1000).toFixed(1)+' 秒':'暂无';
    const span=d.firstAt&&d.lastAt?'（'+stamp(d.firstAt).slice(11,19)+'—'+stamp(d.lastAt).slice(11,19)+'，首末事件之间可能有缺口）':'';
    return day+span+'：受理 '+d.accepted+'，软件首播 '+d.starts+'，可计时 '+d.timedStarts+'，其中 ≥10秒 '+d.over10s+'、≥30秒 '+d.over30s+'，最长 '+time+
      '；受理时因页数跳过 '+d.pageSkips+'，存储超时 '+d.storageTimeouts+'。'+
      (d.player?' 空闲换页 '+d.player.renewed+'、离场后播放器已空闲 '+d.player.departed+'、播放状态未确认 '+d.player.uncertain+'。':'')+
      (t?' 终止时无软件首播凭据：页数限制 '+t.page+'、离场 '+t.left+'、失败 '+t.failed+'、其他 '+t.other+'。':'');
  }
  globalThis.B30DiagnosticCore={clean,day,stamp,settings,version,voiceEvidenceRow,playerBuildVersion,critical,compact,dailyLine,forArchive,scrub};
})();
