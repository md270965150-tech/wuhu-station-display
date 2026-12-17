/* Fire-and-forget bounded batching. Never await this from SSE or audio. */
(() => {
  'use strict';
  const C=globalThis.B30DiagnosticCore, PREFIX='b30DiagBatchV195:', FAULT='b30DiagFaultV195';
  const hasStorage=!!globalThis.chrome?.storage?.local;
  const session=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2), MAX=2048, MAX_BATCHES=64;
  let queue=[],timer=null,busy=false,sequence=0,dropped=0,errors=0,lastError='',gapAt=0,faultTimer=null,settingSnapshot={};
  let retryBatch=null,retryDelay=0,settingVersion=C.version(settingSnapshot);
  const startedAt=Date.now();let extensionVersion=C?.playerBuildVersion?.()||'';
  // Offscreen Chrome may expose messaging but no runtime.getManifest. Use
  // the stamp in this loaded player first; other contexts use their manifest.
  if(!extensionVersion)try { extensionVersion=String(chrome.runtime.getManifest().version || '').slice(0,32); } catch { /* unknown is not attributed */ }
  const identity=Object.freeze({extensionVersion,eventSession:session});
  const recentCapacity=384,recent=new Array(recentCapacity);let recentTotal=0, eventN=0;
  function recentVoiceEvents(){
    const n=Math.min(recentCapacity,recentTotal), events=[];
    for(let i=recentTotal-n;i<recentTotal;i++){const r=recent[i%recentCapacity];events.push({...r,...(r.settings?{settings:{...r.settings}}:{})});}
    return {...identity,startedAt,capacity:recentCapacity,buffered:n,dropped:Math.max(0,recentTotal-n),truncated:recentTotal>n,events};
  }
  let pendingIO=0,keyTask=null,legacyKeys=null,legacyKeysAt=0;
  // Timeouts bound callers, not Chrome's real operation. Retain a slot until
  // the actual operation settles so a stalled storage service cannot grow I/O.
  function io(run) {
    if(pendingIO>=4)return Promise.reject(new Error('diagnostic-io-capacity'));
    pendingIO++;
    const actual=Promise.resolve().then(run).finally(()=>{pendingIO--;});
    return bounded(actual);
  }
  // Only these two prefixes participate in the diagnostic staging caps.
  // Track changes from other contexts too. On older Chrome a full get(null)
  // can copy 20,000 unrelated clock records; never do that on each batch.
  const relevant = k => k.startsWith(PREFIX) || k.startsWith(FAULT+':');
  const watchKeys = hasStorage && !!chrome.storage.onChanged?.addListener;
  let keyDelta = null;
  if (watchKeys) chrome.storage.onChanged.addListener((changes,area) => {
    if (area !== 'local' || (!legacyKeys && !keyDelta)) return;
    for (const key of Object.keys(changes)) if (relevant(key)) {
      const exists = changes[key].newValue !== undefined;
      if (keyDelta) keyDelta.set(key,exists);
      if (legacyKeys) exists ? legacyKeys.add(key) : legacyKeys.delete(key);
    }
  });
  function storageKeys() {
    if(keyTask)return keyTask;
    const age = Date.now()-legacyKeysAt;
    if(watchKeys && legacyKeys && age>=0 && age<60000)return Promise.resolve([...legacyKeys]);
    const delta=keyDelta=new Map();
    keyTask=io(async()=>typeof chrome.storage.local.getKeys==='function'
        ? chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null)||{})).then(keys=>{
      const staged=new Set(keys.filter(relevant));
      for(const [key,exists] of delta) exists ? staged.add(key) : staged.delete(key);
      legacyKeys=staged;legacyKeysAt=Date.now();return [...staged];
    }).finally(()=>{keyDelta=null;keyTask=null;});
    return keyTask;
  }
  function fault(reason,count=0) {
    dropped+=count;errors++;lastError=reason;gapAt=Date.now();
    // One bounded health value remains visible even when no event can commit.
    if(faultTimer===null)faultTimer=setTimeout(()=>{faultTimer=null;void (async()=>{try{const value={at:gapAt,session,dropped,errors,lastError,coverageGap:true};if(!hasStorage){await io(()=>chrome.runtime.sendMessage({type:'B30_DIAG_RUNTIME_FAULT',value}));return;}const key=FAULT+':'+session,keys=(await storageKeys()).filter(k=>k.startsWith(FAULT+':'));if(!keys.includes(key)&&keys.length>=32){await io(()=>chrome.storage.local.set({[FAULT+':overflow']:{...value,session:'overflow',lastError:'fault-session-capacity; dropped-count-is-lower-bound',countIncomplete:true}}));return;}await io(()=>chrome.storage.local.set({[key]:value}));}catch{}})();},500);
  }
  const bounded=task=>{let t;return Promise.race([task,new Promise((_,reject)=>{t=setTimeout(()=>reject(new Error('diagnostic-io-timeout')),5000);})]).finally(()=>clearTimeout(t));};
  function emit(value) {
    try{const proxy=value?.source==='offscreen-runtime-proxy';
      // Origin owns its version; a legacy audio page may survive a worker reload.
      const tag=proxy?{}:identity;
      const row=C.clean({...value,...tag,eventUid:value?.traceId||session+':'+(++eventN)});
      if(hasStorage&&!row.settings){
        row.settingsVersion=settingVersion;
        if(C.critical(row))row.settings=settingSnapshot;
      }
      C.compact(row);
      if(C.voiceEvidenceRow(row)){recent[recentTotal%recentCapacity]=row;recentTotal++;}
      if(queue.length+(retryBatch?.rows.length||0)>=MAX){
        // Only under sustained backpressure: prefer retaining the actual
        // queue/start/terminal/error record over a normal progress event.
        const index=C.critical(row)?queue.findIndex(r=>!C.critical(r)):-1;
        fault('diagnostic-memory-capacity',1);
        if(index<0)return;
        queue.splice(index,1);
      }
      queue.push(row);schedule();}catch{fault('diagnostic-serialization-failed',1);}
  }
  // Proxy events normally reach the worker first. Allow its small batch to
  // commit before the redundant offscreen fallback, without touching audio.
  function schedule() {
    if(timer===null&&!busy)timer=setTimeout(()=>{timer=null;void flush();},retryDelay||(hasStorage?500:1200));
  }
  function defer(reason){retryDelay=Math.min(8000,(retryDelay||250)*2);fault(reason);}
  async function flush() {
    if(busy)return;
    busy=true;
    try{
      if(!queue.length&&!retryBatch)return;
      if(hasStorage){
        const keys=await storageKeys();
        if(!keys.includes(retryBatch?.id)&&keys.filter(k=>k.startsWith(PREFIX)).length>=MAX_BATCHES){
          defer('diagnostic-staging-capacity');return;
        }
      }
      // A timeout does not cancel storage/message delivery. Keep the original
      // id on retry, so a late first delivery cannot duplicate an audit record.
      const batch=retryBatch||(retryBatch={id:PREFIX+session+':'+(++sequence),at:Date.now(),rows:queue.splice(0,64)});
      if(!hasStorage){
        try{const r=await io(()=>chrome.runtime.sendMessage({type:'B30_DIAG_RUNTIME_BATCH',batch}));if(!r?.ok)throw new Error('diagnostic-runtime-pending');}
        catch{defer('diagnostic-runtime-delivery-failed');return;}
        retryBatch=null;retryDelay=0;return;
      }
      const key=batch.id;
      try{await io(()=>chrome.storage.local.set({[key]:batch}));}
      catch{defer('diagnostic-staging-write-failed');return;}
      retryBatch=null;retryDelay=0;
      // Batch is durable now. Service alarms recover it if message/worker dies.
      try{
        const result=await io(()=>globalThis.B30Diagnostics?B30Diagnostics.accept(batch):chrome.runtime.sendMessage({type:'B30_DIAG_COMMIT',key}));
        if(!result?.ok)fault('diagnostic-commit-pending');
      }catch{fault('diagnostic-commit-pending');}
    }catch{defer('diagnostic-storage-read-failed');}
    finally{busy=false;if(queue.length||retryBatch)schedule();}
  }
  globalThis.B30Diagnostic={emit,flush,identity,recentVoiceEvents,stagingKeys:watchKeys?storageKeys:null,status:()=>({queued:queue.length+(retryBatch?.rows.length||0),retryDelay,dropped,errors,lastError,gapAt,pendingIO})};
  if(hasStorage){try{Promise.resolve(chrome.storage.local.get('b30VoiceAnnouncementSettings')).then(v=>{settingSnapshot=C.settings(v?.b30VoiceAnnouncementSettings||{});settingVersion=C.version(settingSnapshot);emit({stage:'settings-snapshot',source:'diagnostic-agent',settings:settingSnapshot});}).catch(()=>fault('diagnostic-settings-read-failed'));}catch{fault('diagnostic-settings-read-failed');}
  chrome.storage?.onChanged?.addListener((changes,area)=>{if(area==='local'&&changes.b30VoiceAnnouncementSettings){settingSnapshot=C.settings(changes.b30VoiceAnnouncementSettings.newValue||{});settingVersion=C.version(settingSnapshot);emit({stage:'settings-changed',source:'diagnostic-agent',settings:settingSnapshot});}});}
  globalThis.addEventListener?.('pagehide',()=>{void flush();});
})();
