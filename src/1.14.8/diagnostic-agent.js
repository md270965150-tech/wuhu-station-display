/* Fire-and-forget bounded batching. Never await this from SSE or audio. */
(() => {
  'use strict';
  const C=globalThis.B30DiagnosticCore, PREFIX='b30DiagBatchV195:', FAULT='b30DiagFaultV195';
  const hasStorage=!!globalThis.chrome?.storage?.local;
  const session=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2), MAX=2048, MAX_BATCHES=64;
  let queue=[],timer=null,busy=false,sequence=0,dropped=0,errors=0,lastError='',gapAt=0,faultTimer=null,settingSnapshot={};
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
    keyDelta=new Map();
    keyTask=Promise.resolve().then(async()=>{
      const keys=typeof chrome.storage.local.getKeys==='function'
        ? await chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null)||{});
      const staged=new Set(keys.filter(relevant));
      for(const [key,exists] of keyDelta) exists ? staged.add(key) : staged.delete(key);
      legacyKeys=staged;legacyKeysAt=Date.now();return [...staged];
    }).finally(()=>{keyDelta=null;keyTask=null;});
    return keyTask;
  }
  function fault(reason,count=0) {
    dropped+=count;errors++;lastError=reason;gapAt=Date.now();
    // One bounded health value remains visible even when no event can commit.
    if(faultTimer===null)faultTimer=setTimeout(()=>{faultTimer=null;void (async()=>{try{const value={at:gapAt,session,dropped,errors,lastError,coverageGap:true};if(!hasStorage){await io(()=>chrome.runtime.sendMessage({type:'B30_DIAG_RUNTIME_FAULT',value}));return;}const key=FAULT+':'+session,keys=(await io(storageKeys)).filter(k=>k.startsWith(FAULT+':'));if(!keys.includes(key)&&keys.length>=32){await io(()=>chrome.storage.local.set({[FAULT+':overflow']:{...value,session:'overflow',lastError:'fault-session-capacity; dropped-count-is-lower-bound',countIncomplete:true}}));return;}await io(()=>chrome.storage.local.set({[key]:value}));}catch{}})();},500);
  }
  const bounded=task=>{let t;return Promise.race([task,new Promise((_,reject)=>{t=setTimeout(()=>reject(new Error('diagnostic-io-timeout')),5000);})]).finally(()=>clearTimeout(t));};
  function emit(value) {
    try{const proxy=value?.source==='offscreen-runtime-proxy';
      // Origin owns its version; a legacy audio page may survive a worker reload.
      const tag=proxy?{}:identity;
      const row=C.clean({...hasStorage?{settings:settingSnapshot}:{},...value,...tag,eventUid:value?.traceId||session+':'+(++eventN)});
      if(C.voiceEvidenceRow(row)){recent[recentTotal%recentCapacity]=row;recentTotal++;}
      if(queue.length>=MAX){fault('diagnostic-memory-capacity',1);return;}queue.push(row);schedule();}catch{fault('diagnostic-serialization-failed',1);}
  }
  function schedule() {if(timer===null&&!busy)timer=setTimeout(()=>{timer=null;void flush();},250);}
  async function flush() {
    if(busy)return;busy=true;
    try{
      if(!queue.length)return;
      if(!hasStorage){
        const rows=queue.splice(0,64),batch={id:PREFIX+session+':'+(++sequence),at:Date.now(),rows};
        try{const r=await io(()=>chrome.runtime.sendMessage({type:'B30_DIAG_RUNTIME_BATCH',batch}));if(!r?.ok)throw new Error('diagnostic-runtime-pending');}
        catch{const available=MAX-queue.length;queue.unshift(...rows.slice(0,available));fault('diagnostic-runtime-delivery-failed',Math.max(0,rows.length-available));}
        return;
      }
      const keys=await io(storageKeys);
      if(keys.filter(k=>k.startsWith(PREFIX)).length>=MAX_BATCHES){const n=queue.length;queue=[];fault('diagnostic-staging-capacity',n);return;}
      const rows=queue.splice(0,64),key=PREFIX+session+':'+(++sequence);
      const batch={id:key,at:Date.now(),rows};
      try{await io(()=>chrome.storage.local.set({[key]:batch}));}
      catch{fault('diagnostic-staging-write-failed',rows.length);return;}
      // Batch is durable now. Service alarms recover it if message/worker dies.
      try{
        const result=await io(()=>globalThis.B30Diagnostics?B30Diagnostics.accept(batch):chrome.runtime.sendMessage({type:'B30_DIAG_COMMIT',key}));
        if(!result?.ok)fault('diagnostic-commit-pending');
      }catch{fault('diagnostic-commit-pending');}
    }catch{fault('diagnostic-storage-read-failed');}
    finally{busy=false;if(queue.length)schedule();}
  }
  globalThis.B30Diagnostic={emit,flush,identity,recentVoiceEvents,status:()=>({queued:queue.length,dropped,errors,lastError,gapAt,pendingIO})};
  if(hasStorage){try{Promise.resolve(chrome.storage.local.get('b30VoiceAnnouncementSettings')).then(v=>{settingSnapshot=C.settings(v?.b30VoiceAnnouncementSettings||{});emit({stage:'settings-snapshot',source:'diagnostic-agent',settings:settingSnapshot});}).catch(()=>fault('diagnostic-settings-read-failed'));}catch{fault('diagnostic-settings-read-failed');}
  chrome.storage?.onChanged?.addListener((changes,area)=>{if(area==='local'&&changes.b30VoiceAnnouncementSettings){settingSnapshot=C.settings(changes.b30VoiceAnnouncementSettings.newValue||{});emit({stage:'settings-changed',source:'diagnostic-agent',settings:settingSnapshot});}});}
  globalThis.addEventListener?.('pagehide',()=>{void flush();});
})();
