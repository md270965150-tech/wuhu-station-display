/* Independent local service. No vendor writes, speech changes, network uploads or downloads. */
(() => {
  'use strict';
  const C=B30RecordsCore,S=B30RecordsStore, PREFIX='b30RecordOutbox_', ALARM='b30-records-minute-v1';
  const ERROR='b30RecordCaptureError', MARKER='B30_车辆记录_目录标识.json', VOICE_PREFIX='b30VoiceUsageOutbox_';
  const VOICE_TRACE='b30NativeTransportTraceV184', VOICE_DIAGNOSTIC_LIMIT=160;
  let drainTask=null, exportTask=null, initTask=null, minuteTask=null, statusTask=null, keysTask=null, volatileError='';
  const ingestTasks=new Map(), heartbeatQueue=[];
  let heartbeatTask=null,heartbeatLossAt=null,heartbeatLossThrough=null;
  let voiceErrorVersion=1,voiceCheckedVersion=0;
  const MAX_INGEST_TASKS=4,MAX_HEARTBEAT_GROUPS=128;
  // getKeys avoids materializing unrelated logs and all staged raw frames.
  // Older Chrome has no key-only API: its compatibility read is single-flight.
  function storageKeys(){
    if(!keysTask)keysTask=Promise.resolve().then(()=>typeof chrome.storage.local.getKeys==='function'
      ?chrome.storage.local.getKeys():chrome.storage.local.get(null).then(Object.keys)).finally(()=>{keysTask=null;});
    return keysTask;
  }
  let fileTask=Promise.resolve();
  const serialFiles=run=>{const task=fileTask.catch(()=>{}).then(run);fileTask=task;return task;};
  const now=()=>Date.now();
  async function init(){if(!initTask)initTask=S.initialize(now()).then(()=>S.rebuild()).then(()=>S.repairEvidence()).catch(e=>{initTask=null;throw e;});await initTask;}
  const digest=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(n=>n.toString(16).padStart(2,'0')).join('');
  async function errorAt(stage,error){
    if(stage==='voiceUsage')voiceErrorVersion++;
    volatileError=String(error?.message||error);
    const message=volatileError;
    try{await S.transaction(['meta'],'readwrite',async s=>{
      const previous=(await S.req(s('meta').get('health')))?.value||{};
      await S.req(s('meta').put({key:'health',value:{...previous,[stage+'Error']:message,[stage+'ErrorAt']:now()}}));
    });}catch{}
  }
  async function clearStage(stage){
    const checkVersion=voiceErrorVersion;
    if(stage==='voiceUsage'){
      // On a healthy worker a successful playback needs no full storage key
      // enumeration or empty write transaction. Verify again after any failure
      // and on restart; pending staged records always block error recovery.
      if(voiceCheckedVersion===checkVersion)return;
      if(!(await S.getMeta('health'))?.voiceUsageError){voiceCheckedVersion=checkVersion;return;}
      if((await storageKeys()).some(k=>k.startsWith(VOICE_PREFIX)))return;
    }
    await S.transaction(['meta'],'readwrite',async s=>{
      const health=(await S.req(s('meta').get('health')))?.value||{};
      if(stage==='voiceUsage'&&voiceErrorVersion!==checkVersion)return;
      if(health[stage+'Error'])await S.req(s('meta').put({key:'health',value:{...health,[stage+'Error']:'',[stage+'RecoveredAt']:now()}}));
    });
    if(stage==='voiceUsage'){
      if(voiceErrorVersion!==checkVersion)return;
      voiceCheckedVersion=checkVersion;
    }
    volatileError='';
  }
  function consume(key){
    if(typeof key!=='string'||!key.startsWith(PREFIX))return Promise.reject(new Error('无效采集凭据'));
    if(ingestTasks.has(key))return ingestTasks.get(key);
    // The sender has already persisted this frame. Backpressure leaves it in
    // that outbox for the existing drain alarm, rather than retaining its body
    // and a waiting IDB transaction in this worker.
    if(ingestTasks.size>=MAX_INGEST_TASKS)return Promise.resolve({ok:false,queued:true,retryable:true,status:'durable-outbox-busy'});
    const task=consumeFrame(key).finally(()=>ingestTasks.delete(key));ingestTasks.set(key,task);return task;
  }
  async function consumeFrame(key){
    await init();
    if(typeof key!=='string'||!key.startsWith(PREFIX))throw new Error('无效采集凭据');
    const data=(await chrome.storage.local.get(key))[key];
    if(!data)return {ok:true,alreadyCommitted:true};
    const config=C.settings(await S.getMeta('config'));
    const policy=await S.getMeta('capturePolicy');
    if((policy?.pauses||[]).some(p=>data.receivedAt>=p.start&&(p.end==null||data.receivedAt<p.end))||(!config.enabled&&!policy)){
      await chrome.storage.local.remove(key);return {ok:true,paused:true};
    }
    if(typeof data.data!=='string'||data.data.length>2*1024*1024||!Number.isFinite(data.receivedAt))throw new Error('采集帧格式异常');
    let parsed;try{parsed=JSON.parse(data.data);}catch{parsed=data.data;}
    const frame={...data,receivedDay:C.day(data.receivedAt),key:await digest(C.canonical({eventType:data.eventType,data:parsed}))};
    const events=await Promise.all(C.parseFrame(frame).map(async e=>({...e,key:await digest(C.eventIdentity(e)),frameKey:frame.key})));
    await S.ingest(frame,events);
    // Raw/event/visit transaction is committed before acknowledging/removing the outbox.
    await chrome.storage.local.remove(key);
    volatileError='';
    return {ok:true};
  }
  async function recordVoiceUsage(value){
    try{
      // Durable staging before IDB: a failed commit is retried after restart.
      if(!value?.key||!(Number(value.at)>0)||!C.day(Number(value.at))||!['A','B'].includes(value.zone)||
        (value.kind==='synthesis'&&(value.onlineProof!=='fresh-upstream'||!value.requestId)))throw new Error('语音统计事件格式无效');
      const key=VOICE_PREFIX+await digest(String(value.key));
      const old=(await chrome.storage.local.get(key))[key];
      if(!old)await chrome.storage.local.set({[key]:value});
      await init();const result=await S.recordVoiceUsage(old||value);
      await chrome.storage.local.remove(key);await clearStage('voiceUsage');return {ok:true,...result};
    }catch(e){await errorAt('voiceUsage',e);return {ok:false,error:String(e?.message||e)};}
  }
  async function drain(){
    if(drainTask)return drainTask;
    drainTask=(async()=>{
      await init();const allKeys=await storageKeys(),capture=(await chrome.storage.local.get(ERROR))[ERROR];
      // The sender saves its last capture failure before best-effort messaging.
      // Recover that concrete gap after a failed IDB commit or worker restart.
      if(capture&&Number.isFinite(Number(capture.at)))await S.captureLoss(Number(capture.at));
      const boundary=[];
      // Sort lightweight receipt metadata, not copies of every raw frame.
      for(const key of allKeys.filter(k=>k.startsWith(PREFIX))){const item=(await chrome.storage.local.get(key))[key];if(item)boundary.push({key,at:Number(item.receivedAt)||0});}
      boundary.sort((a,b)=>a.at-b.at);const keys=boundary.map(item=>item.key);
      // Drain the captured boundary before exporting, including >100-frame
      // bursts. Keep failed frames without blocking all subsequent frames.
      for(let i=0;i<keys.length;i++){
        try{
          if(ingestTasks.size>=MAX_INGEST_TASKS&&!ingestTasks.has(keys[i]))await Promise.race([...ingestTasks.values()].map(task=>task.catch(()=>{})));
          await consume(keys[i]);
        }catch(e){await errorAt('storage',e);}
        if(i%100===99)await new Promise(r=>setTimeout(r,0));
      }
      for(const key of allKeys.filter(k=>k.startsWith(VOICE_PREFIX))){
        try{const value=(await chrome.storage.local.get(key))[key];if(value)await S.recordVoiceUsage(value);await chrome.storage.local.remove(key);await clearStage('voiceUsage');}
        catch(e){await errorAt('voiceUsage',e);}
      }
      const remaining=await storageKeys();
      if(!remaining.some(k=>k.startsWith(PREFIX)))await clearStage('storage');
      return keys.length;
    })().finally(()=>{drainTask=null;});return drainTask;
  }
  async function write(handle,name,contents){
    const file=await handle.getFileHandle(name,{create:true});let stream;
    try{stream=await file.createWritable();await stream.write(contents);await stream.close();}catch(e){try{await stream?.abort();}catch{}throw e;}
  }
  async function permission(){
    const folder=await S.getMeta('folder');
    if(!folder)throw new Error('尚未选择本机保存目录；原始事件继续保存在插件本地数据库');
    if(await folder.queryPermission({mode:'readwrite'})!=='granted')throw new Error('目录需要重新授权；请打开车辆记录管理页点击“重新授权”');
    return folder;
  }
  async function ownedFolder(folder){
    let instance=await S.getMeta('instance');
    if(!instance){instance=crypto.randomUUID();await S.setMeta('instance',instance);}
    const noHistory=async()=>{
      for await(const [name] of folder.entries())if(/^芜湖站车辆进出记录_\d{4}-\d{2}-\d{2}\.xlsx$|^芜湖站语音播报统计_\d{4}-\d{2}-\d{2}\.xlsx$|^B30原始记录_\d{4}-\d{2}-\d{2}\.json$|^B30语音诊断_\d{4}-\d{2}-\d{2}\.json$/.test(name))throw new Error('此目录已有历史记录但缺少目录标识，请选择新目录以保护旧文件');
    };
    const createMarker=async()=>{
      await noHistory();
      await S.setMeta('pendingFolderMarker',{folder,instance});
      await write(folder,MARKER,JSON.stringify({schema:'B30-local-ledger-v1',instance,createdAt:C.stamp(now())},null,2));
      await S.setMeta('pendingFolderMarker',null);
    };
    try{
      const file=await (await folder.getFileHandle(MARKER)).getFile(),text=await file.text();let marker;
      try{marker=JSON.parse(text);}catch{
        const pending=await S.getMeta('pendingFolderMarker');
        // Recover only our own interrupted FIRST marker write in this exact
        // handle. Never overwrite arbitrary corrupt/foreign directory markers.
        if(!text.trim()&&pending?.instance===instance&&typeof pending.folder?.isSameEntry==='function'&&await pending.folder.isSameEntry(folder)){
          await createMarker();return;
        }
        throw new Error('目录标识文件不完整，无法确认归属；已保护原文件，请选择新的专用目录');
      }
      if(marker.instance!==instance)throw new Error('此目录属于另一份车辆采集库，为避免覆盖旧数据，请选择新的专用目录');
    }catch(e){
      if(e.name!=='NotFoundError')throw e;
      await createMarker();
    }
  }
  // Diagnostic traces are bounded operational evidence, independent of the
  // durable per-day synthesis/playback ledger. Never export audio or credentials.
  function diagnosticValue(value){
    if(value==null)return null;
    if(typeof value==='string'){
      // Recheck older transport evidence when writing this local diagnostics
      // file. Keep the original event ledger and its raw backup unchanged.
      const masked=value.replace(/(?:https?|wss?):\/\/[^\s"'<>]+/gi,'[URL removed]')
        .replace(/\b(?:authorization|cookie)\s*[:=]\s*[^\r\n]*/gi,'[credentials removed]')
        .replace(/(token|sec-ms-gec|cookie|authorization)\s*[:=]\s*[^\s,;]+/gi,'$1=[redacted]');
      const scrub=globalThis.B30DiagnosticCore?.scrub;
      if(typeof scrub!=='function')return masked.slice(0,500);
      try{return scrub(masked,500);}catch{return '[redacted]';}
    }
    if(typeof value==='number')return Number.isFinite(value)?value:null;
    if(typeof value==='boolean')return value;
    return undefined;
  }
  function diagnosticFields(value,keys){
    const out={};
    for(const key of keys){
      if(!Object.prototype.hasOwnProperty.call(value||{},key))continue;
      const safe=diagnosticValue(value[key]);if(safe!==undefined)out[key]=safe;
    }
    return out;
  }
  async function voiceDiagnostics(date,folder){
    if(date!==C.day(now()))return {skipped:'historical-day'};
    try{
      let raw,source='native-transport-live';
      try{raw=globalThis.B30NativeVoiceTransport?.diagnostics?.();}catch{}
      if(!raw||typeof raw!=='object'||!Array.isArray(raw.events)){
        raw=(await chrome.storage.local.get(VOICE_TRACE))[VOICE_TRACE];source='persisted-native-trace';
      }
      if(!raw||typeof raw!=='object'||!Array.isArray(raw.events))return {skipped:'trace-unavailable'};
      const fields=['at','stage','zone','plate','requestId','operationId','attemptId','instanceId','previousInstanceId','playbackId','elapsedMs','deadlineAt','audioBytes','idleMs','authorized','stopped','error','status'];
      const events=raw.events.slice(-VOICE_DIAGNOSTIC_LIMIT).filter(e=>e&&typeof e==='object'&&!Array.isArray(e)).map(e=>diagnosticFields(e,fields));
      const name=`B30语音诊断_${date}.json`;
      // A freshly restarted worker must not replace useful persisted evidence
      // with an empty ring. A later nonempty snapshot will refresh this file.
      if(!events.length){
        try{const old=JSON.parse(await (await (await folder.getFileHandle(name)).getFile()).text());
          if(old.schema==='B30-local-voice-diagnostics-v1'&&old.businessDate===date&&old.diagnostics?.events?.length)return {skipped:'preserved-nonempty-trace'};
        }catch(e){if(e.name!=='NotFoundError'&&!(e instanceof SyntaxError))throw e;}
      }
      const at=now(), times=events.map(e=>e.at).filter(t=>Number.isFinite(t)&&t>0);
      const diagnostics={version:diagnosticValue(raw.version),sessionStartedAt:Number.isFinite(raw.sessionStartedAt)?raw.sessionStartedAt:null,countsScope:'service-worker-session',events,
        breakers:Object.fromEntries(['A','B'].map(zone=>[zone,diagnosticFields(raw.breakers?.[zone],['failures','lastFailureAt','blockedUntil','reason'])])),
        counts:Object.fromEntries(['A','B','diagnostic'].map(zone=>[zone,diagnosticFields(raw.counts?.[zone],['attempts','completed','generated','failed','circuitSkipped','joined','recovered'])])),
        pendingCount:Number.isFinite(raw.pendingCount)?Math.max(0,raw.pendingCount):0,recoverableCount:Number.isFinite(raw.recoverableCount)?Math.max(0,raw.recoverableCount):0};
      const snapshot={schema:'B30-local-voice-diagnostics-v1',version:'1.9.0',businessDate:date,generatedAt:C.stamp(at),generatedAtEpochMs:at,timeZone:'Asia/Shanghai',source,
        scope:{boundedRecentEvents:true,wholeDayStatistics:false,maxEvents:VOICE_DIAGNOSTIC_LIMIT,note:'最近有限条语音诊断事件，可能跨日；并非全天事件总量。诊断计数仅属于当前后台会话，重启后台后重新计数，是本机传输返回口径，并不代表浏览器已解码或播放。每日合成和播放次数以同目录语音播报统计表为准。'},
        eventWindow:{startAt:times.length?Math.min(...times):null,endAt:times.length?Math.max(...times):null,eventCount:events.length},diagnostics};
      await write(folder,name,JSON.stringify(snapshot,null,2));
      try{await clearStage('voiceDiagnostics');}catch{}
      return {file:name,events:events.length,source};
    }catch(e){
      const warning='语音诊断文件写入待重试，车辆记录和语音统计已独立保存：'+String(e?.message||e);
      await errorAt('voiceDiagnostics',warning);return {warning};
    }
  }
  async function exportDay(date,folder){
    const snap=await S.snapshot(date,now());
    // User-readable raw source backup is closed on disk BEFORE the Excel write.
    await write(folder,`B30原始记录_${date}.json`,JSON.stringify(snap.raw));
    const bytes=await B30RecordsXlsx.build(snap.report);
    await write(folder,`芜湖站车辆进出记录_${date}.xlsx`,bytes);
    const voiceBytes=await B30RecordsXlsx.buildVoice({date,generatedAt:snap.report.generatedAt,events:snap.voiceUsage||[]});
    await write(folder,`芜湖站语音播报统计_${date}.xlsx`,voiceBytes);
    await S.markExport(date,snap.info.revision,{exportedAt:now(),error:'',rawBackedUpAt:now(),
      reportGeneratedAt:snap.report.generatedAt,reportStatus:C.reportStatus(snap.report)});
    const diagnostic=await voiceDiagnostics(date,folder);
    return {date,rows:snap.report.rows.length,voiceDiagnostics:diagnostic};
  }
  async function exportPending(forceDate){
    if(exportTask){if(!forceDate)return exportTask;await exportTask;return exportPending(forceDate);}
    exportTask=serialFiles(async()=>{
      await init();await drain();
      const folder=await permission();await ownedFolder(folder);
      const config=C.settings(await S.getMeta('config')), all=await S.exportDays(now()), today=C.day(now());
      const pending=all.filter(d=>d.revision!==d.exportedRevision||d.day===today||d.error||d.refreshDue).sort((a,b)=>a.day.localeCompare(b.day));
      if(forceDate&&!pending.some(d=>d.day===forceDate))pending.push({day:forceDate});
      const results=[],failures=[];
      for(const d of pending){
        // Historical days refresh for new evidence, a final midnight cutoff,
        // or a changed unresolved status; stable old workbooks stay untouched.
        if(!forceDate&&d.day===today&&!d.error&&now()-(d.exportedAt||0)<config.exportMinutes*60000)continue;
        try{results.push(await exportDay(d.day,folder));}catch(e){failures.push({date:d.day,error:String(e?.message||e)});await S.markExport(d.day,d.revision,{error:String(e?.message||e),attemptedAt:now()});await errorAt('export',e);}
        await new Promise(r=>setTimeout(r,0));
      }
      if(results.length){const h=await S.getMeta('health')||{};await S.setMeta('health',{...h,lastExportAt:now()});}
      if(!failures.length&&results.length)await clearStage('export');
      const queued=await storageKeys();
      const pendingFrames=queued.filter(k=>k.startsWith(PREFIX)).length;
      const pendingVoice=queued.filter(k=>k.startsWith(VOICE_PREFIX)).length;
      const warnings=results.map(r=>r.voiceDiagnostics?.warning).filter(Boolean);
      return {ok:!failures.length && !pendingFrames&&!pendingVoice,results,failures,pendingFrames,pendingVoice,warnings,
        ...((failures.length || pendingFrames||pendingVoice) ? {error:[...failures.map(f=>f.date+'：'+f.error),
          pendingFrames ? pendingFrames+'帧仍待入库；已导出内容不代表全部采集数据，请检查记录管理页' : '',
          pendingVoice?pendingVoice+'条语音统计仍待入库，后续自动补更新':''].filter(Boolean).join('；')} : {})};
    }).catch(async e=>{await errorAt('export',e);return {ok:false,error:String(e?.message||e)};}).finally(()=>{exportTask=null;});return exportTask;
  }
  async function retention(){
    return serialFiles(async()=>{
    await init();const config=C.settings(await S.getMeta('config'));if(!config.retentionDays)return;
    const last=await S.getMeta('lastRetentionAt')||0;if(now()-last<3600000)return;
    const cutoff=C.day(now()-(config.retentionDays-1)*C.DAY), folder=await permission();await ownedFolder(folder);
    const list=await S.days();let held=0,failures=0;
    for(const d of list.filter(d=>d.day<cutoff)){
      if(d.error||d.revision!==d.exportedRevision){held++;continue;}
      const snap=await S.snapshot(d.day,now());
      // Never purge an unresolved trip or unexported data automatically.
      if(snap.report.rows.some(v=>v.status!=='已离场')){held++;continue;}
      let diagnosticBackup=null,diagnosticRemoved=false;
      const diagnosticName=`B30语音诊断_${d.day}.json`;
      try{
        try{diagnosticBackup=await (await (await folder.getFileHandle(diagnosticName)).getFile()).text();}catch(e){if(e.name!=='NotFoundError')throw e;}
        for(const name of [`芜湖站车辆进出记录_${d.day}.xlsx`,`芜湖站语音播报统计_${d.day}.xlsx`,`B30原始记录_${d.day}.json`])try{await folder.removeEntry(name);}catch(e){if(e.name!=='NotFoundError')throw e;}
        if(diagnosticBackup!==null){await folder.removeEntry(diagnosticName);diagnosticRemoved=true;}
        // Late events may dirty a day between snapshot and file removal. If
        // the atomic purge refuses, immediately recreate backups from live DB.
        if(!await S.expireDay(d.day,d.revision)){held++;if(diagnosticRemoved)await write(folder,diagnosticName,diagnosticBackup);await exportDay(d.day,folder);}
      }catch(e){
        held++;failures++;await errorAt('retention',e);
        if(diagnosticRemoved)try{await write(folder,diagnosticName,diagnosticBackup);}catch(restoreError){await errorAt('voiceDiagnostics',restoreError);}
        // Partial deletion must mark the day dirty so the next export rebuilds
        // all files from the untouched DB, even if no new vehicle arrives.
        await S.markExport(d.day,d.revision,{error:'历史清理未完成，保留库内数据并重建备份：'+String(e?.message||e)});
      }
    }
    await S.setMeta('retentionStatus',{at:now(),cutoff,held,note:'仅清理当前目录中本插件已导出且全部闭合的过期日；未闭合/异常/未导出日暂保留。已复制到其他目录的文件不自动清理。'});
    await S.setMeta('lastRetentionAt',now());
    if(!failures)await clearStage('retention');
    });
  }
  function minute(){
    if(!minuteTask)minuteTask=runMinute().finally(()=>{minuteTask=null;});
    return minuteTask;
  }
  async function runMinute(){
    await init();await drain();
    // Materialize empty days too, including days missed while Chrome was closed.
    const all=await S.days(), config=C.settings(await S.getMeta('config'));
    const cov=await S.getMeta('coverage');
    for(const [id,session] of Object.entries(cov.sessions||{}))if(session.connected&&now()-session.at>60000)await S.heartbeat(id,{transportConnected:false,state:'stale',error:'超过60秒未收到页面采集心跳'},now());
    const start=Math.max(C.midnight(C.day(cov.startedAt)),config.retentionDays?C.midnight(C.day(now()))-(config.retentionDays-1)*C.DAY:C.midnight(C.day(cov.startedAt)));
    const dates=new Set(all.map(d=>d.day));
    for(let t=start;t<=now();t+=C.DAY)if(!dates.has(C.day(t)))await S.markExport(C.day(t),0,{revision:1,error:''});
    await exportPending();await retention().catch(e=>errorAt('retention',e));
  }
  function getStatus(){
    if(!statusTask)statusTask=readStatus().finally(()=>{statusTask=null;});
    return statusTask;
  }
  async function readStatus(){
    await init();const state=await S.status(now()),folder=await S.getMeta('folder');
    const keys=await storageKeys();
    state.outbox=keys.filter(k=>k.startsWith(PREFIX)).length;
    state.voiceOutbox=keys.filter(k=>k.startsWith(VOICE_PREFIX)).length;
    state.captureError=(await chrome.storage.local.get(ERROR))[ERROR]||null;state.volatileError=volatileError||state.health?.voiceDiagnosticsError||'';
    state.warnings=[state.health?.voiceDiagnosticsError].filter(Boolean);
    state.folderName=folder?.name||'';
    try{state.permission=folder?await folder.queryPermission({mode:'readwrite'}):'unselected';}catch{state.permission='denied';}
    state.exporting=!!exportTask;state.retention=await S.getMeta('retentionStatus');
    state.todayCoverage=C.coverageFor(C.day(now()),state.coverage||{},now());
    const sessions=Object.values(state.coverage?.sessions||{}),at=now();
    state.connected=state.config?.enabled!==false&&sessions.some(s=>s.connected&&s.at<=at&&at-s.at<=60000);
    return {ok:true,...state};
  }
  function queueHeartbeat(id,value){
    let overflow=false;
    // HTTP 200 or keepalives do not prove continuity for weak exit matching.
    // Legacy messages without businessState keep the old transport contract.
    const verified=value.businessState==null||value.businessState==='valid';
    const at=now(),details={transportConnected:value.transportConnected===true&&verified,state:String(value.state||'').slice(0,80),error:String(value.error||'').slice(0,200)},last=heartbeatQueue.at(-1);
    // Only merge consecutive equal states with observed gaps <=60 seconds.
    // Preserve first/last receipt times, including disconnect/reconnect edges.
    if(heartbeatLossAt===null&&last&&last.id===id&&at-last.at<=60000&&C.canonical(last.details)===C.canonical(details))last.at=at;
    else if(heartbeatQueue.length<MAX_HEARTBEAT_GROUPS)heartbeatQueue.push({id,details,from:at,at});
    else{
      heartbeatLossAt??=at;heartbeatLossThrough=Math.max(heartbeatLossThrough||0,at+1000);volatileError='车辆记录心跳积压已达上限，覆盖缺口待记录';
      overflow=true;
    }
    // A failed initialization may leave all 128 slots full while no worker
    // remains. Retry the drain even when this particular sample cannot fit.
    if(!heartbeatTask)heartbeatTask=(async()=>{
      await init();
      do{
        while(heartbeatQueue.length){
          const item=heartbeatQueue.shift();
          try{await S.heartbeat(item.id,item.details,item.at,item.from);}catch(e){heartbeatLossAt=heartbeatLossAt===null?item.from:Math.min(heartbeatLossAt,item.from);heartbeatLossThrough=Math.max(heartbeatLossThrough||0,item.at+1000);await errorAt('storage',e);}
        }
        if(heartbeatLossAt!==null){
          const at=heartbeatLossAt,through=heartbeatLossThrough;
          await S.captureLoss(at,through,'记录心跳积压或提交失败，未确认连续接收');
          if(heartbeatLossAt===at&&heartbeatLossThrough===through){heartbeatLossAt=null;heartbeatLossThrough=null;}
        }
      }while(heartbeatQueue.length||heartbeatLossAt!==null);
    })().catch(e=>{volatileError=String(e?.message||e);}).finally(()=>{heartbeatTask=null;});
    return overflow?{ok:false,retryable:true,status:'heartbeat-backpressure'}:{ok:true,status:'heartbeat-queued',durable:false};
  }
  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if(!String(message?.type||'').startsWith('B30_RECORDS_'))return;
    if(sender.id!==chrome.runtime.id){reply({ok:false,error:'不允许的请求来源'});return;}
    const admin=sender.url?.startsWith(chrome.runtime.getURL('records.html'));
    // Bound high-frequency paths BEFORE awaiting initialization; an IDB stall
    // must not create one retained initialization waiter for every new frame.
    if(message.type==='B30_RECORDS_STATUS'){reply(queueHeartbeat(`${sender.tab?.id??'unknown'}:${String(message.session||'').slice(0,100)}`,message.details||{}));return false;}
    if(message.type==='B30_RECORDS_FRAME'){consume(message.key).then(reply).catch(e=>{volatileError=String(e?.message||e);reply({ok:false,retryable:true,error:volatileError});});return true;}
    if(message.type==='B30_RECORDS_GET_STATUS'){
      // Popup/admin need per-day revision numbers, not every past trip ID
      // inside each Excel comparison signature. Full proof stays in the DB.
      getStatus().then(state=>reply({...state,days:state.days.map(({reportStatus,...day})=>day),
        coverage:{startedAt:state.coverage?.startedAt}})).catch(e=>reply({ok:false,error:String(e?.message||e)}));
      return true;
    }
    const action=async()=>{
      await init();
      switch(message.type){
        case 'B30_RECORDS_CAPTURE_ERROR':{
          await S.captureLoss(Number.isFinite(Number(message.at))?Number(message.at):now());
          await errorAt('capture',message.error);
          return {ok:true};
        }
        case 'B30_RECORDS_SAVE_CONFIG':{
          if(!admin)throw new Error('请从车辆记录管理页设置');
          const config=C.settings(message.config);
          await S.saveConfig(config,now());
          return {ok:true,config};
        }
        case 'B30_RECORDS_FOLDER_CHANGED':{
          if(!admin)throw new Error('请从车辆记录管理页选择目录');
          const token=String(message.candidateId||'');
          if(!/^[a-zA-Z0-9-]{16,80}$/.test(token))throw new Error('目录选择请求已失效，请重新选择');
          const key='folderCandidate:'+token;
          await serialFiles(async()=>{
            const folder=await S.getMeta(key);
            if(!folder||await folder.queryPermission({mode:'readwrite'})!=='granted')throw new Error('目录需要授权，请重新选择并允许写入');
            await ownedFolder(folder);
            await S.transaction(['meta','days'],'readwrite',async s=>{
              await S.req(s('meta').put({key:'folder',value:folder}));
              await S.req(s('meta').put({key:'folderGeneration',value:token}));
              await S.req(s('meta').delete(key));
              for(const d of await S.req(s('days').getAll()))await S.req(s('days').put({...d,revision:d.revision+1,error:''}));
            });
          });
          return {...await exportPending(C.day(now())),folderChanged:true};
        }
        case 'B30_RECORDS_EXPORT':{
          if(!admin)throw new Error('请从车辆记录管理页导出');
          const date=String(message.date||C.day(now()));if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(C.midnight(date))||date>C.day(now()))throw new Error('请选择有效的过去或当天日期');
          return exportPending(date);
        }
        case 'B30_RECORDS_CLEAR_ERROR':if(!admin)throw new Error('请从管理页操作');await chrome.storage.local.remove(ERROR);return {ok:true};
        default:return {ok:false,error:'未知车辆记录操作'};
      }
    };
    action().then(reply).catch(async e=>{await errorAt(['B30_RECORDS_FOLDER_CHANGED','B30_RECORDS_EXPORT'].includes(message.type)?'export':'storage',e);reply({ok:false,error:String(e?.message||e)});});return true;
  });
  async function arm(){if(!await chrome.alarms.get(ALARM))await chrome.alarms.create(ALARM,{delayInMinutes:1,periodInMinutes:1});}
  chrome.alarms.onAlarm.addListener(a=>{if(a.name===ALARM)void minute().catch(e=>errorAt('storage',e));});
  const armSafely=()=>{void arm().catch(e=>errorAt('storage',e));};
  chrome.runtime.onStartup.addListener(()=>{armSafely();void (async()=>{await init();const cov=await S.getMeta('coverage');for(const id of Object.keys(cov.sessions||{}))await S.heartbeat(id,{transportConnected:false,state:'browser-restarted',error:'Chrome重新启动，重新确认采集连接'},now());await minute();})().catch(e=>errorAt('storage',e));});
  chrome.runtime.onInstalled.addListener(()=>{armSafely();void minute().catch(e=>errorAt('storage',e));});
  // Startup recovery works even after a service-worker suspension, not only browser restart.
  armSafely();void init().then(drain).catch(e=>errorAt('storage',e));
  globalThis.B30RecordsService={consume,recordVoiceUsage,drain,exportPending,getStatus,minute,retention,write};
  try { importScripts('diagnostic-service.js'); } catch { /* Additive diagnostics unavailable; old ledger remains available. */ }
})();
