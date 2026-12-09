/* Owned by the local records service, independent of foreground consoles. */
(() => {
  'use strict';
  const C=B30DiagnosticCore,S=B30DiagnosticStore,PREFIX='b30DiagBatchV195:',FAULT='b30DiagFaultV195',ALARM='b30-diagnostic-minute-v195';
  let serial=Promise.resolve(),volatileError='',draining=null,healthTask=null,maintaining=null,exporting=false,pendingMessages=0,pendingIO=0,keyTask=null;
  const accepting=new Map();
  const bounded=(task,ms=7000)=>{let t;return Promise.race([task,new Promise((_,reject)=>{t=setTimeout(()=>reject(new Error('diagnostic-timeout')),ms);})]).finally(()=>clearTimeout(t));};
  const safeError=e=>C.clean({error:String(e?.message||e)}).error;
  function io(run) {
    if(pendingIO>=8)return Promise.reject(new Error('diagnostic-io-capacity'));
    pendingIO++;
    return Promise.resolve().then(run).finally(()=>{pendingIO--;});
  }
  function storageKeys() {
    if(keyTask)return keyTask;
    // Key-only API avoids copying raw vehicle outboxes, settings and journals.
    // On old Chrome the compatibility enumeration is still single-flight.
    keyTask=io(async()=>typeof chrome.storage.local.getKeys==='function'
      ?chrome.storage.local.getKeys():Object.keys(await chrome.storage.local.get(null)||{}))
      .finally(()=>{keyTask=null;});
    return keyTask;
  }
  async function readSelected(keys,visit) {
    for(let i=0;i<keys.length;i+=8){
      const values=await io(()=>chrome.storage.local.get(keys.slice(i,i+8)));
      for(const key of keys.slice(i,i+8))if(values[key])await visit(key,values[key]);
    }
  }
  async function accept(batch) {
    if(!batch||typeof batch.id!=='string'||!batch.id.startsWith(PREFIX)||!Array.isArray(batch.rows)||batch.rows.length>64||!Number.isFinite(batch.at))throw new Error('invalid-diagnostic-batch');
    if(accepting.has(batch.id))return accepting.get(batch.id);
    if(accepting.size>=64)throw new Error('diagnostic-commit-capacity');
    const task=serial.catch(()=>{}).then(async()=>{
      // Keep the serial slot until the real transaction/write ends. Returning
      // a caller timeout must not let another operation overtake unfinished I/O.
      await S.append(batch);await io(()=>chrome.storage.local.remove(batch.id));volatileError='';return {ok:true};
    }).finally(()=>accepting.delete(batch.id));accepting.set(batch.id,task);serial=task.catch(e=>{volatileError=safeError(e);});return task;
  }
  async function drain() {
    if(draining)return draining;
    draining=(async()=>{const keys=await storageKeys(),batches=keys.filter(k=>k.startsWith(PREFIX));
      let failed=0;
      await readSelected(batches,async(_key,batch)=>{try{await accept(batch);}catch(e){failed++;volatileError=safeError(e);}});
      await readSelected(keys.filter(k=>k.startsWith(FAULT+':')),async(key,value)=>{try{await S.fault(value);const latest=(await io(()=>chrome.storage.local.get(key)))[key];if(latest?.errors===value.errors&&latest?.dropped===value.dropped)await io(()=>chrome.storage.local.remove(key));}catch(e){failed++;volatileError=safeError(e);}});
      return {pending:batches.length,failed};
    })().finally(()=>{draining=null;});return draining;
  }
  async function health() {
    if(healthTask)return healthTask;
    healthTask=(async()=>{const keys=await storageKeys(),state=await S.health(),pendingFaults=[];
      await readSelected(keys.filter(k=>k.startsWith(FAULT+':')),async(_key,v)=>{pendingFaults.push({at:v.at,dropped:v.dropped,errors:v.errors,lastError:v.lastError});});
      return {...state,limits:S.limits,pendingBatches:keys.filter(k=>k.startsWith(PREFIX)).length,
        transportFault:await S.faults(),pendingFaults,volatileError,pendingIO,pendingCommits:accepting.size,completeCoverage:false,coverageNote:'仅覆盖插件实际运行且成功提交的事件；时钟未校准。掉队、停机和保留期外不能视为完整。'};
    })().finally(()=>{healthTask=null;});return healthTask;
  }
  // Observation only: do not create an audio document, resume audio, switch
  // devices or run a test utterance when an operator exports evidence.
  const WINDOW_MS=10*60000,INCIDENT_LIMIT=384;
  let incidentActive=null,recentRead=null;
  const clipFields=(value,keys)=>{
    const out={};for(const key of keys){const v=value?.[key];
      if(typeof v==='string')out[key]=safeError(v).slice(0,220);
      else if(typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)))out[key]=v;
    }return out;
  };
  // Both the manager and the agent return bounded, synchronous memory snapshots;
  // clone now, before any asynchronous status/IDB operations can change them.
  function readManager() {
    try {const v=globalThis.B30VoiceManager?.diagnosticVoiceSnapshot?.();if(!v||typeof v!=='object'||typeof v.then==='function')throw Error('当前后台没有可用的语音内存快照');
      return JSON.parse(JSON.stringify(v));
    }catch(e){return {ok:false,status:'unavailable',error:safeError(e)};}
  }
  const audioRowKeys='playbackId attemptId operationId plate zone audioMode phase createdAt updatedAt decodeSignal pcmPeak decodedMs effectiveMs volume permitState permitRequestedAt permitReplyAt contextAtPermitReply contextAtSchedule plannedDurationMs scheduledSources scheduledAt startedAt endedAt failedAt actualDurationMs failureKind'.split(' ');
  function readMemory(){
    try{const v=globalThis.B30Diagnostic?.recentVoiceEvents?.();const rows=Array.isArray(v)?v:v?.events;
      if(!Array.isArray(rows))throw Error('本次后台无事件缓冲');
      return {ok:true,...clipFields(v,['session','eventSession','extensionVersion','capacity','startedAt','truncated','dropped','overwritten','buffered','total','capturedAt']),events:rows.slice(-INCIDENT_LIMIT).map(e=>C.clean(e))};
    }catch(e){return {ok:false,events:[],error:safeError(e)};}
  }
  function readRecentDisk(from,to){
    if(exporting||recentRead)return Promise.resolve({ok:false,status:'read-busy',events:[]});
    const real=Promise.resolve().then(()=>S.recentVoiceEvents(from,to,INCIDENT_LIMIT)).then(r=>{
      if(!Array.isArray(r?.events))throw Error('近期日志读取结果无效');
      return {ok:true,...clipFields(r,['scanned','scannedBatches','truncated','endedAt','reason','scannedFrom','indexWindowOnly','coverageNote']),events:r.events};
    });recentRead=real;real.then(()=>{if(recentRead===real)recentRead=null;},()=>{if(recentRead===real)recentRead=null;});
    return bounded(real,3500).catch(e=>({ok:false,status:'history-unavailable',error:safeError(e),events:[]}));
  }
  function mergeEvidence(memory,history,from,to,version) {
    // Events without version markers are not promoted to the new version just
    // because the same-day ZIP was exported after the update. Do not join by plate alone.
    const unique=new Map(),oldVersions=new Map(),seenOther=new Set();
    for(const v of [...history,...memory]){
      if(!Number.isFinite(v?.at)||v.at<from||v.at>to)continue;
      const e=C.clean(v),key=e.traceId||e.eventUid||JSON.stringify(Object.keys(e).sort().map(k=>[k,e[k]]));
      if(e.extensionVersion!==version){if(!seenOther.has(key)){seenOther.add(key);const k=e.extensionVersion||'未记录版本';oldVersions.set(k,(oldVersions.get(k)||0)+1);}continue;}
      unique.set(key,e);
    }
    const all=[...unique.values()].sort((a,b)=>a.at-b.at),events=all.slice(-INCIDENT_LIMIT),groups=new Map();
    const edges=new Map();
    for(const e of events){const ids=['playbackId','attemptId','operationId','logId'].filter(k=>e[k]).map(k=>k+':'+e[k]);
      for(const id of ids){if(!edges.has(id))edges.set(id,new Set());for(const other of ids)edges.get(id).add(other);}}
    const owners=new Map();
    for(const id of edges.keys()){if(owners.has(id))continue;const todo=[id],linked=new Set([id]);for(let n=0;n<todo.length;n++){for(const other of edges.get(todo[n]))if(!linked.has(other)){linked.add(other);todo.push(other);}}
      const key=todo.find(v=>v.startsWith('logId:'))||todo.find(v=>v.startsWith('playbackId:'))||id;for(const k of linked)owners.set(k,key);}
    for(const row of events){const k=['logId','playbackId','attemptId','operationId'].find(k=>row[k]);if(!k)continue;const key=owners.get(k+':'+row[k]);if(!key)continue;
      let g=groups.get(key);if(!g){g={key,plate:'',zone:'',firstAt:row.at,lastAt:row.at,eventCount:0,logIds:new Set(),playbackIds:new Set(),attemptIds:new Set(),eventSessions:new Set()};groups.set(key,g);}
      g.lastAt=row.at;g.eventCount++;if(row.plate)g.plate=row.plate;if(row.zone)g.zone=row.zone;
      for(const [k,dest] of [['eventSession','eventSessions'],['logId','logIds'],['playbackId','playbackIds'],['attemptId','attemptIds']])if(row[k])g[dest].add(row[k]);}
    const correlated=[...groups.values()].sort((a,b)=>b.lastAt-a.lastAt).slice(0,40).map(g=>({...g,
      logIds:[...g.logIds].slice(-12),playbackIds:[...g.playbackIds].slice(-16),attemptIds:[...g.attemptIds].slice(-32),eventSessions:[...g.eventSessions].slice(-12)}));
    return {events,correlated,unattributedOrOtherVersions:Object.fromEntries(oldVersions),mergedTruncated:all.length>events.length};
  }
  function incidentEvidence(manager,audio,events,since,until){
    const items=[],add=(code,detail,e={})=>items.push({code,detail,...clipFields(e,['at','plate','zone','logId','playbackId','attemptId','eventSession','operation','operationId','queueWaitMs','operationMs','readMs','writeMs','ioStage','phase','status','updatedAt','scheduledAt','decodeSignal','pcmPeak','volume'])});
    const last=predicate=>events.slice().reverse().find(predicate);
    for(const [code,detail,re] of [
      ['storage-timeout','日志明确记录了持久化等待超时；需结合排队/执行段和时序，不能直接断言磁盘故障。',/durable-storage.{0,20}timeout|authorization-storage-failed|repeat-checkpoint-storage-failed/i],
      ['playback-uncertain','有轮次因播放状态不确定而采取防重复策略，不代表全部车辆停止。',/offscreen-playback-uncertain|uncertain-inflight-no-replay/],
      ['clock-stall','播放器记录音频时钟未前进或播放中不再运行。',/clock-stalled|context-not-running/]
    ]) {const e=last(e=>re.test([e.stage,e.status,e.reason,e.error].join(' ')));if(e)add(code,detail,e);}
    // Only classify the actual foreground decision, never a speculative
    // synthesis as a playback success/failure or as proof of speaker output.
    const prefetchLate=last(e=>e.stage==='voice-prefetch' && e.status==='fallback-timeout');
    if(prefetchLate)add('prefetch-short-wait','轮到这辆车时，提前准备的语音仍未就绪，已结束短等并转入原有兜底流程；请对照同一轮的开播、结束或取消记录。',prefetchLate);
    const prefetchFailed=last(e=>e.stage==='voice-prefetch' && e.status==='fallback-failed');
    if(prefetchFailed)add('prefetch-unavailable','该轮取用提前准备的语音时发现准备失败，已转入原有兜底流程；这不是现场已经播出或最终漏播的证明。',prefetchFailed);
    const storage=manager?.storage||{},f=storage.lastFailure;
    // lastFailure may be replaced by the actual operation's late rejection.
    // Link by its own operationId, not merely by the same vehicle or nearby time.
    const issues=[...events.filter(e=>e.stage==='voice-storage'),...(storage.recentIssues||[]),...(f?[f]:[])]
      .filter(e=>e&&Number.isFinite(e.at)&&e.at>=since&&e.at<=until)
      .sort((a,b)=>b.at-a.at);
    const timed=e=>e?.status==='timeout-queued'||e?.status==='timeout-running';
    const t=issues.find(e=>f?.operationId&&e.operationId===f.operationId&&timed(e))||issues.find(timed);
    if(t){
      if(t.status==='timeout-queued')add('durable-queue-deadline','有记录的存储超时发生在排队阶段，当时操作尚未开始；不代表当前还堵着。',t);
      else add('durable-in-progress-deadline','有记录的存储超时发生在操作已开始之后；当时执行段为 '+String(t.ioStage||'未知')+'。这不等于已证实磁盘损坏。',t);
      const late=issues.find(e=>e.operationId&&e.operationId===t.operationId&&['late-success','late-error'].includes(e.status)&&e.at>=t.at);
      if(late)add('durable-late-settlement','同一存储操作随后有迟到的结算记录：'+late.status+'。应与当时等待超时分别判断。',late);
    }else if(f&&f.at>=since&&f.at<=until&&['late-success','late-error'].includes(f.status)){
      add('durable-late-settlement','读到存储操作的迟到结算，但窗口内没有相同编号的超时样本，不能还原当时的排队/读写阶段。',f);
    }
    const recovery=manager?.recovery;
    if(recovery?.needed===true&&recovery.completed===false&&recovery.lastAt>=since&&recovery.lastAt<=until
      &&['stop-rejected','stop-negative'].includes(recovery.stopStatus)&&recovery.checks>1&&recovery.transmissions===1){
      add('startup-repeated-failed-stop','本次后台的旧播放器恢复检查已发生 '+recovery.checks+' 次，但只发出过 1 次停止请求，结果为 '+recovery.stopStatus+'；与重复使用失败结果的恢复路径相符。不能单凭此项判断现场有无声音。',{at:recovery.lastAt,status:recovery.stopStatus});
    }
    if(Number(manager?.queue?.length)>0)add('queued-at-capture','点击时还有 '+manager.queue.length+' 个待调度任务；一次快照不能单独证明队列已永久卡死。',manager.queue.head||{});
    const ar=audio.audioEvidence?.rows||[];
    const silent=ar.find(e=>e.updatedAt>=since&&e.updatedAt<=until&&e.decodeSignal==='sampled-zero');
    if(silent)add('sampled-zero','播放器采样到的波形峰值为零，仅指本次软件采样，不代表现场所有语音均静音。',silent);
    if(audio.exists===false)add('audio-page-absent','抓取时没有浏览器音频页；空闲或使用系统语音时也可能如此，不能单凭此项断定故障。');
    if(audio.ok===false)add('audio-observation-unavailable','抓取时未取得播放器状态，不等于播放器一定已停止。');
    if(manager.ok===false)add('manager-unavailable','未取得当前后台内存状态，无法判断队列是否仍推进。');
    if(!items.length)add('inconclusive','本次取到的证据没有明确命中上述故障，不能据此认定正常或判断音箱状态。');
    return items;
  }
  function captureVoiceIncident(reportedAt){
    if(incidentActive)return incidentActive;
    const capturedAt=Date.now(),operatorMarkedAt=Number.isFinite(reportedAt)&&Math.abs(reportedAt-capturedAt)<60000?reportedAt:null;
    const from=capturedAt-WINDOW_MS,version=chrome.runtime.getManifest().version;
    const managerAtCapture=readManager(),memory=readMemory(); // Freeze these first, synchronously.
    const audioPromise=readAudioOutput(true),diskPromise=readRecentDisk(from,capturedAt);
    incidentActive=(async()=>{
      const [player,persisted]=await Promise.all([audioPromise,diskPromise]);
      const merged=mergeEvidence(memory.events,persisted.events,from,capturedAt,version);
      const {events:_mem,...memoryCoverage}=memory,{events:_db,...historicalCoverage}=persisted;
      const evidence=incidentEvidence(managerAtCapture,player,merged.events,from,Date.now());
      let timeCalibration;try{timeCalibration=globalThis.B30BeijingTimeService?.status?.()||{status:'unavailable'};}catch{timeCalibration={status:'unavailable'};}
      const data={schema:'B30-voice-incident-v1',version,capturedAt,operatorMarkedAt,generatedAt:C.stamp(capturedAt),timeSource:'device-clock-uncalibrated',timeZone:'Asia/Shanghai',timeCalibration,window:{fromMs:from,toMs:capturedAt,from:C.stamp(from),to:C.stamp(capturedAt)},managerAtCapture,audioOutputAtCapture:player,evidence,...merged,speakerVerified:false,coverage:{complete:false,memory:memoryCoverage,stored:historicalCoverage,
        note:'录入前、掉队、进程重启、跨版本、队列上限及存储故障均可能造成缺口；当前后台和播放器的内存只代表各自实例。设备时间不是大屏已校准的联网时钟。音频页状态是在请求返回时观察，不是已回溯的历史。'}};
      const text=['B30 '+version+' 播报异常留证（未改变播报状态）','故障标记/后台取样（设备时钟 +08:00）：'+C.stamp(operatorMarkedAt||capturedAt)+' / '+C.stamp(capturedAt),'事件窗口：'+data.window.from+' 至 '+data.window.to,'本版本事件 '+merged.events.length+' 条；按相同任务/轮次/尝试编号关联 '+merged.correlated.length+' 组。其他或未知版本（不用于判读）：'+JSON.stringify(merged.unattributedOrOtherVersions),
        '即时后台：'+(managerAtCapture.ok===false?'不可用':'已取样')+'；已有音频页：'+(player.exists===false?'无':player.ok===true?'已取样':'未响应或不可用')+'；已有持久日志：'+(persisted.ok?'读到有限窗口':'未取到，仅保留即时可用证据')+'。',
        '窗口内或取样时的观察（不能直接当作现场根因）：',...evidence.map(e=>'• '+e.detail+' '+[e.plate,e.at?C.stamp(e.at):'',e.logId||e.playbackId||''].filter(Boolean).join(' ')), '覆盖不完整；版本号不明的历史事件不按本版认定。started/ended、能解码或存在波形不证明实体音箱发声。'].join('\n');
      return {ok:true,data,summary:text};
    })().finally(()=>{incidentActive=null;});return incidentActive;
  }

  async function readAudioOutput(forensic=false) {
    try {
      if (!await bounded(chrome.offscreen.hasDocument(), 1500)) return {exists:false,status:'idle/no-document',speakerVerified:false};
      const r=await bounded(chrome.runtime.sendMessage({type:'B30_OFFSCREEN_STATUS',...(forensic?{forensic:true,includeVoiceEvidence:true}:{})}),1500);
      if (r?.ok!==true) throw new Error('播放器状态未确认');
      const clean=C.clean(r),sample={exists:true,ok:true,speakerVerified:false};
      for(const key of ['pendingCount','activeCount','instanceId','extensionVersion','eventSession','audioState','audioClockSeconds','audioSampleRate','audioBaseLatencyMs','audioOutputLatencyMs','audioContextGeneration','outputDeviceChangePending','lastOutputDeviceChangeAt','lastAudioFailure'])
        if(clean[key]!==undefined) sample[key]=clean[key];
      if(Number.isFinite(r.lastAudioAt)) sample.lastAudioAt=r.lastAudioAt;
      if(Number.isFinite(r.lastAudioEndAt)) sample.lastAudioEndAt=r.lastAudioEndAt;
      if(forensic&&r.audioEvidence&&Array.isArray(r.audioEvidence.rows))sample.audioEvidence={...clipFields(r.audioEvidence,['schema','scope','capturedAt']),speakerVerified:false,rows:r.audioEvidence.rows.slice(0,24).map(row=>clipFields(row,audioRowKeys))};
      return sample;
    } catch(e) {return {ok:false,status:'unavailable',error:safeError(e),speakerVerified:false};}
  }
  async function selfCheck() {
    const managerAtCheck=readManager(),audioAtCheck=readAudioOutput(true);
    const checks=[];const check=async(name,run)=>{try{const value=await bounded(Promise.resolve().then(run)),ok=value?.ok!==false&&!(name==='依赖'&&Object.values(value).some(v=>v!==true))&&!(name==='版本及扩展身份'&&!value.identityMatches);checks.push({name,ok,value,...(!ok?{error:'软件依赖、扩展身份或子检查返回失败'}:{})});}catch(e){checks.push({name,ok:false,error:safeError(e)});}};
    await check('版本及扩展身份',()=>{const m=chrome.runtime.getManifest();return {version:m.version,versionName:m.version_name,extensionId:chrome.runtime.id,expectedId:'ppmnbomjpgoibpklpndgpbjjcedpdcfe',identityMatches:chrome.runtime.id==='ppmnbomjpgoibpklpndgpbjjcedpdcfe'};});
    await check('依赖',()=>({recordsService:!!globalThis.B30RecordsService,voiceManager:!!globalThis.B30VoiceManager,nativeTransport:!!globalThis.B30NativeVoiceTransport,offscreenApi:!!chrome.offscreen?.hasDocument,nativeMessaging:typeof chrome.runtime.sendNativeMessage==='function'}));
    await check('当前设置（不保存）',async()=>{const stored=await chrome.storage.local.get('b30VoiceAnnouncementSettings'),raw=stored.b30VoiceAnnouncementSettings;return {storedPresent:!!raw,settings:C.settings(raw||{}),settingsVersion:C.version(raw||{}),effectiveSettings:C.settings(await B30VoiceManager.getSettings())};});
    await check('队列及播放器管理状态',()=>B30VoiceManager.diagnosticState());
    await check('诊断存储状态（只读，不做写入探针）',async()=>{const h=await S.health();return {rows:h.rows,lastCommitAt:h.lastCommitAt||0,dropped:h.dropped||0,volatileError,pendingIO,pendingCommits:accepting.size,note:'只读最近真实提交情况，不验证下一次写入是否成功'};});
    await check('本地语音资源',async()=>{const paths=['audio/xiaoxiao/plates-a-v2/manifest.json','audio/xiaoxiao/letters/a.mp3','audio/xiaoxiao/digits/0.mp3'];const result=[];for(const path of paths){const r=await fetch(chrome.runtime.getURL(path));if(!r.ok)throw new Error('resource-missing:'+path);result.push({path,bytes:(await r.arrayBuffer()).byteLength});}return result;});
    await check('已有播放器（不创建、不恢复音频）',()=>audioAtCheck);
    await check('播报队列及存储等待细节（内存只读）',()=>managerAtCheck);
    await check('Native 只读健康状态（不合成）',async()=>{const r=await B30NativeVoiceTransport.health();return {protocol:r.protocol,version:r.version,zones:Array.isArray(r.zones)?r.zones.filter(z=>['A','B'].includes(z)):[],ok:r.ok};});
    await check('联网北京时间状态（只读）',()=>globalThis.B30BeijingTimeService?.status?.() || {ok:false,status:'unavailable'});
    await check('天气独立更新状态',async()=>{const stored=await chrome.storage.local.get('b30WeatherHealthV1101');return stored.b30WeatherHealthV1101 || {healthy:false,status:'not-yet-observed'};});
    await check('全天诊断健康',health);
    const result={schema:'B30-silent-selfcheck-v1',version:chrome.runtime.getManifest().version,at:Date.now(),beijingAt:C.stamp(Date.now()),checks,
      conclusion:checks.some(c=>!c.ok)?'部分软件检查失败，请导出诊断':'软件检查已完成',speakerVerified:false,
      notice:'无声自检未发送 TTS、未注入车辆、未清缓存或历史；软件正常不代表实体扬声器有声。'};
    return result;
  }
  async function exportRange(from,to) {
    const valid=d=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00+08:00'))&&C.day(Date.parse(d+'T00:00:00+08:00'))===d;
    if(!valid(from)||!valid(to)||from>to||to>C.day(Date.now())||Date.parse(to)-Date.parse(from)>31*86400000)throw new Error('请选择有效日期范围（北京时间，最多32天）');
    if(exporting||incidentActive)throw new Error('诊断导出正在进行，请等待完成后重试');
    exporting=true;
    try {
    const managerAtExport=readManager(),atExport=Date.now(),audioPromise=readAudioOutput(true);
    await B30Diagnostic.flush();const recovery=await drain();const snapshot=await S.snapshot(from,to),h=await health();
    const timeCalibration=globalThis.B30BeijingTimeService?.status?.() || {status:'unavailable'};
    const weatherHealth=(await chrome.storage.local.get('b30WeatherHealthV1101').catch(()=>({}))).b30WeatherHealthV1101 || null;
    const counts={};for(const e of snapshot.events){let key=e.stage+(e.reason?':'+e.reason:'');if(!Object.hasOwn(counts,key)&&Object.keys(counts).length>=256)key='其他阶段或原因（汇总分组上限，完整事件见JSON）';counts[key]=(counts[key]||0)+1;}
    const audioOutputAtExport=await audioPromise;
    const result={audioOutputAtExport,managerAtExport,sampledAtExport:atExport,eventVersionNote:'逐条事件的 extensionVersion 表示采集时版本，缺失为未知，勿用导出版本回填。',schema:'B30-event-diagnostics-v1',version:chrome.runtime.getManifest().version,extensionId:chrome.runtime.id,timeZone:'Asia/Shanghai',timeSource:'device-clock-uncalibrated',generatedAt:C.stamp(Date.now()),range:{from,to},health:h,recovery,timeCalibration,weatherHealth,counts,events:snapshot.events};
    const text=['B30 '+result.version+' 诊断汇总','北京时间 '+from+' 至 '+to,'事件数：'+snapshot.events.length,'诊断容量掉队：'+(h.dropped||0)+'；暂存待提交：'+h.pendingBatches,'暂存故障：'+JSON.stringify(h.transportFault||{}),'存储错误：'+(h.volatileError||'无当前错误'),
      '保留：3天；上限：200000事件 / 60MiB。达到容量会淘汰最早批次并记录缺口。','采样自插件实际运行起，浏览器/页面停机、保留期外和故障期间不能声明完整覆盖。','诊断事件时间保留本机时基；乘客入场显示使用独立联网校准时间。供应商entryAt只用于身份核对，不能直接当作网络延迟。','联网校准：'+JSON.stringify(timeCalibration),'天气状态：'+JSON.stringify(weatherHealth),'导出瞬间播放器状态（不是历史状态）：'+JSON.stringify(audioOutputAtExport),'started/ended是软件播放器事件，不证明实体扬声器声音。',...Object.entries(counts).map(([k,v])=>k+'：'+v)].join('\n');
    return {ok:true,data:result,summary:text};
    } finally {exporting=false;}
  }
  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if(!['B30_DIAG_COMMIT','B30_DIAG_RUNTIME_BATCH','B30_DIAG_RUNTIME_FAULT','B30_DIAG_SELFCHECK','B30_DIAG_EXPORT','B30_DIAG_HEALTH','B30_DIAG_VOICE_INCIDENT'].includes(message?.type))return false;
    if(sender.id&&sender.id!==chrome.runtime.id)return false;
    if(message.type==='B30_DIAG_VOICE_INCIDENT'){
      if(sender.url!==chrome.runtime.getURL('diagnostics.html')){reply({ok:false,error:'请从自检/导出诊断页面操作'});return false;}
      captureVoiceIncident(message.markedAt).then(reply,e=>reply({ok:false,error:safeError(e)}));return true;
    }
    if(pendingMessages>=64){reply({ok:false,error:'diagnostic-message-capacity'});return false;}
    pendingMessages++;
    const action=async()=>{if(message.type==='B30_DIAG_COMMIT'){if(typeof message.key!=='string'||!message.key.startsWith(PREFIX))throw new Error('invalid-diagnostic-key');const all=await io(()=>chrome.storage.local.get(message.key));return accept(all[message.key]);}
      if(message.type==='B30_DIAG_RUNTIME_BATCH'){
        if(sender.tab||sender.url!==chrome.runtime.getURL('offscreen.html'))throw new Error('invalid-runtime-diagnostic-sender');
        const incoming=message.batch;if(typeof incoming?.id!=='string'||!incoming.id.startsWith(PREFIX)||incoming.id.length>160||!Number.isFinite(incoming.at)||!Array.isArray(incoming.rows)||incoming.rows.length>64)throw new Error('invalid-runtime-diagnostic-batch');
        const keys=await storageKeys();if(!keys.includes(incoming.id)&&keys.filter(k=>k.startsWith(PREFIX)).length>=64)throw new Error('diagnostic-staging-capacity');
        const batch={id:incoming.id,at:incoming.at,rows:incoming.rows.map(C.clean)};await io(()=>chrome.storage.local.set({[batch.id]:batch}));return accept(batch);
      }
      if(message.type==='B30_DIAG_RUNTIME_FAULT'){
        if(sender.tab||sender.url!==chrome.runtime.getURL('offscreen.html'))throw new Error('invalid-runtime-diagnostic-sender');
        const v=message.value;if(!/^[a-z0-9-]{1,80}$/.test(v?.session||'')||!Number.isFinite(v.at)||!Number.isFinite(v.errors)||!Number.isFinite(v.dropped)||v.errors<0||v.dropped<0)throw new Error('invalid-runtime-diagnostic-fault');
        const keys=await storageKeys(),key=FAULT+':'+v.session,overflow=!keys.includes(key)&&keys.filter(k=>k.startsWith(FAULT+':')).length>=32;
        const value={session:overflow?'overflow':v.session,at:v.at,errors:v.errors,dropped:v.dropped,lastError:overflow?'runtime-fault-capacity; dropped-count-is-lower-bound':C.clean({error:v.lastError}).error,coverageGap:true,...overflow?{countIncomplete:true}:{}};
        await io(()=>chrome.storage.local.set({[overflow?FAULT+':overflow':key]:value}));return {ok:true};
      }
      if(sender.url!==chrome.runtime.getURL('diagnostics.html'))throw new Error('请从自检/导出诊断页面操作');
      if(message.type==='B30_DIAG_SELFCHECK')return {ok:true,data:await selfCheck()};if(message.type==='B30_DIAG_EXPORT')return exportRange(message.from,message.to);return {ok:true,data:await health()};};
    action().then(reply).catch(e=>{volatileError=safeError(e);reply({ok:false,error:volatileError});}).finally(()=>{pendingMessages--;});return true;
  });
  const maintain=()=>{if(maintaining)return maintaining;maintaining=(async()=>{await drain();await S.append({id:'retention:'+Math.floor(Date.now()/60000),at:Date.now(),rows:[]});})().finally(()=>{maintaining=null;});return maintaining;};
  chrome.alarms.onAlarm.addListener(a=>{if(a.name===ALARM)void maintain().catch(e=>{volatileError=safeError(e);});});
  void chrome.alarms.create(ALARM,{periodInMinutes:1});
  void maintain().catch(e=>{volatileError=safeError(e);});
  globalThis.B30Diagnostics={accept,drain,health,selfCheck,exportRange,captureVoiceIncident};
})();
