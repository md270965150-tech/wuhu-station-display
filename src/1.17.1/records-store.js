/* Dedicated IndexedDB: commits raw events and materialized visits together. */
(function(root){
  'use strict';
  const C=root.B30RecordsCore, NAME='B30VehicleRecordsV1', VERSION=1;
  const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  // Disposable worker-only hints, never authoritative evidence. A restart,
  // older version or failed transaction must work against the same v1 DB.
  let opened, coverageCandidates=null;
  const statusChecks=new Map();
  function resetHints(){coverageCandidates=null;statusChecks.clear();}
  function open(){
    if(opened)return opened;
    opened=new Promise((resolve,reject)=>{
      const r=indexedDB.open(NAME,VERSION);let blocked=false;
      r.onupgradeneeded=()=>{
        const db=r.result;
        for(const [name,indexes] of Object.entries({frames:['receivedDay'],events:['plate','receivedDay'],visits:['plate','day'],days:[],meta:[],retired:[]})){
          const s=db.createObjectStore(name,{keyPath:name==='meta'?'key':name==='visits'?'id':name==='days'?'day':'key'});
          indexes.forEach(i=>s.createIndex(i,i,{unique:false}));
        }
      };
      r.onsuccess=()=>{
        const db=r.result;
        if(blocked){db.close();return;}
        const owner=opened;
        const invalidate=()=>{if(opened===owner){opened=null;resetHints();}};
        db.onversionchange=()=>{db.close();invalidate();};db.onclose=invalidate;resolve(db);
      };
      r.onerror=()=>{if(!blocked)opened=null;reject(r.error);};r.onblocked=()=>{blocked=true;opened=null;reject(new Error('车辆记录数据库被旧管理页占用，请关闭旧管理页后重试'));};
    });return opened;
  }
  async function transaction(names,mode,run,reopen=true){
    const owner=open(),db=await owner;let tx;
    try{tx=db.transaction(names,mode,mode==='readwrite'?{durability:'strict'}:undefined);}catch(e){
      if(e instanceof TypeError)tx=db.transaction(names,mode);
      else{
        if(e.name==='InvalidStateError'){
          // Creation failed before running user code: one fresh connection
          // is safe. Never retry a transaction that has started writing.
          if(opened===owner){opened=null;resetHints();}
          if(reopen)return transaction(names,mode,run,false);
        }
        throw e;
      }
    }
    const complete=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error('本地数据库写入失败'));tx.onabort=()=>reject(tx.error||new Error('本地数据库事务已取消'));});
    // Attach rejection before async callback to avoid unhandled abort promises.
    complete.catch(()=>{});
    try{const value=await run(name=>tx.objectStore(name));await complete;return value;}catch(e){
      if(names.includes('visits'))resetHints();
      try{tx.abort();}catch{}await complete.catch(()=>{});throw e;
    }
  }
  const getMeta=async key=>transaction(['meta'],'readonly',async s=>(await req(s('meta').get(key)))?.value);
  const setMeta=(key,value)=>transaction(['meta'],'readwrite',s=>req(s('meta').put({key,value})));
  const voiceMetaKey=date=>`voiceUsage:${date}`;
  async function dirty(s,date){if(!date)return;statusChecks.delete(date);const old=await req(s('days').get(date));await req(s('days').put({...old,day:date,revision:(old?.revision||0)+1}));}
  function mergeObservation(prior,e){
    // Keep valid business evidence independent of contradictory replays.
    // A later valid observation may also resolve an initially invalid one.
    let merged=prior;
    if(prior.issues.length&&!e.issues.length)merged={...e};
    else if(!e.issues.length&&e.source==='event'&&prior.source!=='event')merged={...prior,source:'event',vendorEventType:e.vendorEventType,
      confirmationReceivedAt:e.receivedAt,confirmationFrameKey:e.frameKey};
    const observationIssues=[...new Set([...(prior.observationIssues||[]),...prior.issues,...(e.observationIssues||[]),...e.issues])].filter(issue=>!merged.issues.includes(issue));
    const observationFrameKeys=[...new Set([...(prior.observationFrameKeys||[]),...(e.observationFrameKeys||[]),
      ...(observationIssues.length||merged!==prior?[prior.frameKey,e.frameKey]:[])].filter(Boolean))];
    return {...merged,...(observationIssues.length?{observationIssues}:{}),...(observationFrameKeys.length?{observationFrameKeys}: {})};
  }
  async function derivePlates(s,plates,coverage,dates){
    for(const plate of plates){
      const all=await req(s('events').index('plate').getAll(plate));
      const previous=new Map((await req(s('visits').index('plate').getAll(plate))).map(v=>[v.id,v]));
      const next=C.derive(all,{coverage});
      // IDB returns primary-key order; the model returns receipt order. Compare
      // only corresponding rows. A new trip must not rewrite months of Excel.
      coverageCandidates?.delete(plate);
      for(const v of next){
        if(coverageCandidates)remember(coverageCandidates,v);
        const old=previous.get(v.id);previous.delete(v.id);
        if(old&&C.canonical(old)===C.canonical(v))continue;
        if(old)dates.add(old.day);
        dates.add(v.day);await req(s('visits').put(v));
      }
      for(const v of previous.values()){dates.add(v.day);await req(s('visits').delete(v.id));}
    }
  }
  function remember(index,v){
    let through=index.get(v.plate)??-Infinity;
    if(v.matchMethod==='continuous-unique')through=Math.max(through,v.exitReceivedAt??Infinity);
    for(const d of v.pairingDiagnostics||[])if(d.code==='coverage-unconfirmed')through=Math.max(through,d.checkedThrough??Infinity);
    if(through>-Infinity)index.set(v.plate,through);
  }
  async function reconcileCoverage(s,coverage,dates,changedFrom=-Infinity){
    const repair=new Set(), store=s('visits');
    function consider(visit){
      if(repair.has(visit.plate))return;
      if((visit.matchMethod==='continuous-unique'&&!C.coveredBetween(coverage,visit.entryReceivedAt,visit.exitReceivedAt))
        ||(visit.pairingDiagnostics||[]).some(d=>d.code==='coverage-unconfirmed'&&C.coveredBetween(coverage,d.checkedFrom,d.checkedThrough)))repair.add(visit.plate);
    }
    if(!coverageCandidates){
      // Cold/recovery scan: bounded pages, no long-lived copies of full rows.
      // Only a plate and its latest evidence end survive in memory.
      const index=new Map();let lower;
      for(;;){
        const batch=await req(store.getAll(lower,256));
        for(const v of batch){remember(index,v);consider(v);}
        if(batch.length<256)break;
        lower=IDBKeyRange.lowerBound(batch.at(-1).id,true);
      }
      coverageCandidates=index;
    }else{
      // An extending heartbeat cannot change an interval that already ended
      // before the changed range. Delayed losses and pauses still re-check it.
      for(const [plate,through]of coverageCandidates){
        if(through<changedFrom)continue;
        const visits=await req(store.index('plate').getAll(plate));
        if(!visits.length)coverageCandidates.delete(plate);
        for(const visit of visits)consider(visit);
      }
    }
    if(repair.size)await derivePlates(s,repair,coverage,dates);
  }
  async function initialize(now){
    return transaction(['meta','days'],'readwrite',async s=>{
      if(!await req(s('meta').get('config')))await req(s('meta').put({key:'config',value:{...C.DEFAULTS}}));
      if(!await req(s('meta').get('coverage')))await req(s('meta').put({key:'coverage',value:{startedAt:now,sessions:{},runs:[]}}));
      if(!await req(s('days').get(C.day(now))))await dirty(s,C.day(now));
    });
  }
  async function ingest(frame,events){
    return transaction(['frames','events','visits','days','meta','retired'],'readwrite',async s=>{
      const old=await req(s('frames').get(frame.key));
      if(old){await req(s('frames').put({...old,lastReceivedAt:Math.max(old.lastReceivedAt||old.receivedAt,frame.receivedAt),replays:(old.replays||0)+1}));await dirty(s,old.receivedDay);return {duplicate:true,events:0};}
      const retained=[];for(const e of events)if(!await req(s('retired').get(e.key)))retained.push(e);
      if(events.length&&!retained.length)return {retired:true,events:0};
      events=retained;
      const affected=new Set(), dates=new Set([frame.receivedDay]);
      await req(s('frames').put({...frame,lastReceivedAt:frame.receivedAt,replays:0,eventKeys:events.map(e=>e.key)}));
      for(const e of events){
        const prior=await req(s('events').get(e.key));
        if(prior){
          const merged=mergeObservation(prior,e);
          if(C.canonical(merged)!==C.canonical(prior)){await req(s('events').put(merged));affected.add(e.plate);}
          continue;
        }
        await req(s('events').put(e));affected.add(e.plate);
      }
      const coverage=(await req(s('meta').get('coverage')))?.value||{};
      await derivePlates(s,affected,coverage,dates);
      for(const d of dates)await dirty(s,d);
      const health=(await req(s('meta').get('health')))?.value||{};
      await req(s('meta').put({key:'health',value:{...health,lastCommittedAt:frame.receivedAt,lastFrameId:frame.key,storageError:'',committedFrames:(health.committedFrames||0)+1}}));
      return {duplicate:false,events:events.length};
    });
  }
  async function heartbeat(id,details,now,continuousFrom=null){
    return transaction(['meta','days','events','visits'],'readwrite',async s=>{
      const config=(await req(s('meta').get('config')))?.value||C.DEFAULTS;
      const cov=(await req(s('meta').get('coverage')))?.value||{startedAt:now,sessions:{},runs:[]};
      const connected=config.enabled&&details.transportConnected===true;
      const prev=cov.sessions[id];
      if(prev&&now<prev.at)return; // A delayed queued observation cannot overwrite a newer one.
      let changedFrom=Math.min(now,prev?.at??now);
      // A content-script heartbeat every 15s is independent of vehicle traffic.
      // Unknown intervals over 60s are deliberately marked as coverage gaps.
      if(connected){
        const spanStart=Number.isFinite(continuousFrom)&&continuousFrom<=now?continuousFrom:now;
        changedFrom=Math.min(changedFrom,spanStart);
        if(prev?.connected&&(now-prev.at<=60000||(spanStart>=prev.at&&spanStart-prev.at<=60000))){
          const run=cov.runs.find(r=>r.id===prev.runId);
          if(run){changedFrom=Math.min(changedFrom,run.end);run.end=now;}
        }else{
          const runId=`${id}:${spanStart}`;cov.runs.push({id:runId,start:spanStart,end:now});
          cov.sessions[id]={runId};
        }
      }
      const last=cov.sessions[id]||{};
      cov.sessions[id]={...last,connected,at:now,state:details.state,error:String(details.error||'').slice(0,200)};
      cov.lastStatusAt=now;
      for(const key of Object.keys(cov.sessions))if(now-cov.sessions[key].at>86400000){
        changedFrom=Math.min(changedFrom,cov.sessions[key].at);delete cov.sessions[key];
      }
      await req(s('meta').put({key:'coverage',value:cov}));
      const dates=new Set([C.day(now)]);
      if(prev&&C.day(prev.at)!==C.day(now))dates.add(C.day(prev.at));
      await reconcileCoverage(s,cov,dates,changedFrom);
      for(const date of dates)await dirty(s,date);
    });
  }
  async function captureLoss(at,through=at+1000,reason='原始事件暂存失败，可能有采集缺失'){
    return transaction(['meta','days','events','visits'],'readwrite',async s=>{
      const cov=(await req(s('meta').get('coverage')))?.value||{startedAt:at,sessions:{},runs:[]};
      const loss={start:at,end:Number.isFinite(through)&&through>at?through:at+1000,reason:String(reason).slice(0,200)},dates=new Set();
      if((cov.losses||=[]).some(g=>g.start===loss.start&&g.end===loss.end&&g.reason===loss.reason))return {duplicate:true};
      cov.losses.push(loss);
      for(let day=C.midnight(C.day(at));day<loss.end;day+=C.DAY)dates.add(C.day(day));
      await req(s('meta').put({key:'coverage',value:cov}));
      await reconcileCoverage(s,cov,dates,loss.start);
      for(const date of dates)await dirty(s,date);
      return {duplicate:false};
    });
  }
  async function saveConfig(config,now){
    return transaction(['meta','days','events','visits'],'readwrite',async s=>{
      const previous=C.settings((await req(s('meta').get('config')))?.value),policy=(await req(s('meta').get('capturePolicy')))?.value||{pauses:[]},dates=new Set();
      if(previous.enabled&&!config.enabled)policy.pauses.push({start:now,end:null});
      if(!previous.enabled&&config.enabled)for(const pause of policy.pauses)if(pause.end==null)pause.end=now;
      await req(s('meta').put({key:'config',value:config}));
      await req(s('meta').put({key:'capturePolicy',value:policy}));
      if(previous.longStayMinutes!==config.longStayMinutes)for(const d of await req(s('days').getAll())){
        if(!d.exportedAt)continue;
        const visits=await req(s('visits').index('day').getAll(d.day));
        const before=d.reportStatus??C.reportStatus(C.report(visits,d.day,d.reportGeneratedAt??d.exportedAt,previous));
        if(before!==C.reportStatus(C.report(visits,d.day,now,config)))dates.add(d.day);
      }
      if(!config.enabled){
        const cov=(await req(s('meta').get('coverage')))?.value||{startedAt:now,sessions:{},runs:[]};dates.add(C.day(now));
        for(const session of Object.values(cov.sessions||{})){
          session.connected=false;session.state='paused';session.at=now;
        }
        await req(s('meta').put({key:'coverage',value:cov}));
        await reconcileCoverage(s,cov,dates);
      }
      for(const date of dates)await dirty(s,date);
    });
  }
  async function recordVoiceUsage(value){
    const at=Number(value?.at), date=C.day(at), key=String(value?.key||value?.playbackId||'').slice(0,180);
    const zone=String(value?.zone||'').toUpperCase();
    if(!key||!date||!['A','B'].includes(zone)||!(at>0))throw new Error('语音统计事件格式无效');
    return transaction(['meta','days'],'readwrite',async s=>{
      const metaKey=voiceMetaKey(date), old=await req(s('meta').get(metaKey));
      const events=Array.isArray(old?.value)?old.value:[];
      if(events.some(event=>event.key===key))return {duplicate:true,date};
      const kind=value?.kind==='synthesis'?'synthesis':'playback';
      if(kind==='synthesis'&&(value?.onlineProof!=='fresh-upstream'||!value?.requestId))throw new Error('联网生成统计缺少有效生成凭据');
      events.push({key,at,date,zone,kind,plate:String(value?.plate||'').slice(0,16),round:kind==='synthesis'?0:Math.max(1,Math.round(Number(value?.round)||1)),
        mode:String(value?.mode||'unknown').slice(0,60),onlineProof:String(value?.onlineProof||'').slice(0,60),
        fallbackReason:String(value?.fallbackReason||'').slice(0,480),entryAt:Number(value?.entryAt)>0&&C.day(Number(value.entryAt))?Number(value.entryAt):null,
        logId:String(value?.logId||'').slice(0,80),requestId:String(value?.requestId||'').slice(0,120),
        audioBytes:Math.max(0,Number(value?.audioBytes)||0),cacheWarning:String(value?.cacheWarning||'').slice(0,160)});
      await req(s('meta').put({key:metaKey,value:events}));await dirty(s,date);
      return {duplicate:false,date,count:events.length};
    });
  }
  const voiceUsage=date=>getMeta(voiceMetaKey(date)).then(value=>Array.isArray(value)?value:[]);
  async function snapshot(date,now){
    return transaction(['visits','days','meta','frames','events'],'readonly',async s=>{
      const info=await req(s('days').get(date));
      const visits=await req(s('visits').index('day').getAll(date));
      const config=(await req(s('meta').get('config')))?.value||C.DEFAULTS;
      const cov=(await req(s('meta').get('coverage')))?.value||{};
      const voice=(await req(s('meta').get(voiceMetaKey(date))))?.value||[];
      const frames=await req(s('frames').index('receivedDay').getAll(date));
      const eventKeys=[...new Set(visits.flatMap(v=>v.eventKeys))];
      const events=[];for(const key of eventKeys){const e=await req(s('events').get(key));if(e)events.push(e);}
      // Carry source frames for cross-day matches too, not just day-of-receipt frames.
      const frameKeys=new Set(frames.map(f=>f.key));
      for(const e of events)for(const fk of [e.frameKey,e.confirmationFrameKey,...(e.observationFrameKeys||[])].filter(Boolean))if(!frameKeys.has(fk)){const f=await req(s('frames').get(fk));if(f){frames.push(f);frameKeys.add(f.key);}}
      const diagnostics = { derivationVersion:(await req(s('meta').get('derivationVersion')))?.value ?? null,
        observationRepairVersion:(await req(s('meta').get('observationRepairVersion')))?.value ?? null,
        config, coverageState:cov, health:(await req(s('meta').get('health')))?.value || {}, exportState:info || null };
      // Local-only metadata from the same read transaction, for reconstructing
      // pairing decisions. No directory handle, Chrome profile or credentials.
      const report=C.report(visits,date,now,config,C.coverageFor(date,cov,now));report.voiceUsage=voice;
      return {info:info||{day:date,revision:0},report,voiceUsage:voice,raw:{schema:'B30-local-ledger-v1',businessDate:date,generatedAt:now,coverage:C.coverageFor(date,cov,now),diagnostics,frames,events,visits,voiceUsage:voice}};
    });
  }
  const days=()=>transaction(['days'],'readonly',s=>req(s('days').getAll()));
  async function exportDays(now){
    return transaction(['days','visits','meta'],'readonly',async s=>{
      const list=await req(s('days').getAll()),today=C.day(now),config=C.settings((await req(s('meta').get('config')))?.value);
      for(const d of list){
        if(d.day>=today||d.revision!==d.exportedRevision||d.error||!d.exportedAt)continue;
        const cutoff=d.reportGeneratedAt??d.exportedAt;
        // One final cross-day refresh records the completed coverage interval.
        if(cutoff<C.midnight(d.day)+C.DAY){d.refreshDue=true;continue;}
        const checked=statusChecks.get(d.day);
        if(checked&&checked.revision===d.revision&&checked.cutoff===cutoff&&checked.threshold===config.longStayMinutes&&
          now>=checked.at&&now<checked.next){d.refreshDue=false;continue;}
        const visits=await req(s('visits').index('day').getAll(d.day));
        const report=C.report(visits,d.day,now,config),current=C.reportStatus(report);
        // Existing 1.8.8 exports have no saved status signature. Compare their
        // truthful cutoff using the current threshold; closed days stay quiet.
        const previous=d.reportStatus??C.reportStatus(C.report(visits,d.day,cutoff,config));
        d.refreshDue=current!==previous;
        if(!d.refreshDue){
          // Only an unresolved stay can change status with time alone. New
          // evidence, an altered threshold or clock rollback bypass this hint.
          let next=Infinity;
          for(const v of report.rows)if(v.status==='在场')next=Math.min(next,v.entryAt+config.longStayMinutes*60000);
          statusChecks.set(d.day,{revision:d.revision,cutoff,threshold:config.longStayMinutes,at:now,next});
        }else statusChecks.delete(d.day);
      }
      return list;
    });
  }
  async function markExport(date,revision,result){
    statusChecks.delete(date);
    return transaction(['days'],'readwrite',async s=>{const old=await req(s('days').get(date))||{day:date,revision};await req(s('days').put({...old,...result,exportedRevision:result.error?old.exportedRevision:revision}));});
  }
  async function status(now){
    return transaction(['meta','days','visits','events'],'readonly',async s=>{
      const values={};for(const k of ['config','coverage','health','folderGeneration'])values[k]=(await req(s('meta').get(k)))?.value;
      values.days=await req(s('days').getAll());values.visits=await req(s('visits').count());values.events=await req(s('events').count());
      const today=await req(s('visits').index('day').getAll(C.day(now)));
      values.today=C.report(today,C.day(now),now,values.config||C.DEFAULTS,C.coverageFor(C.day(now),values.coverage||{},now)).summary;
      return values;
    });
  }
  async function expireDay(date,expectedRevision){
    statusChecks.delete(date);
    // Only called AFTER the owned Excel and backup have both been removed.
    // Remove events tied to this business day; never leave them to resurrect a visit.
    return transaction(['visits','events','frames','days','meta','retired'],'readwrite',async s=>{
      const visits=await req(s('visits').index('day').getAll(date)), keys=new Set(visits.flatMap(v=>v.eventKeys));
      const info=await req(s('days').get(date));
      if(info?.revision!==expectedRevision||visits.some(v=>!v.observed||v.exitAt===null||v.issues.length)){await dirty(s,date);return false;}
      for(const v of visits)await req(s('visits').delete(v.id));
      for(const key of keys){await req(s('retired').put({key}));await req(s('events').delete(key));}
      // Receipt-day frames may include multiple business days: retain any frame still referenced.
      const frames=await req(s('frames').index('receivedDay').getAll(date));
      for(const f of frames){let needed=false;for(const k of f.eventKeys||[])if(await req(s('events').get(k))){needed=true;break;}if(!needed)await req(s('frames').delete(f.key));}
      await req(s('meta').delete(voiceMetaKey(date)));
      await req(s('days').delete(date));return true;
    });
  }
  async function rebuild() {
    // Reparse the saved wire frames: old normalized exits discarded carclose.
    // Hash outside the IDB transaction (async crypto would let it auto-commit).
    const saved=await transaction(['events','frames','retired','meta'],'readonly',async s=>{
      const version=(await req(s('meta').get('derivationVersion')))?.value;
      if(version===1801)return {version};
      return {version,events:await req(s('events').getAll()),frames:await req(s('frames').getAll()),retired:await req(s('retired').getAll())};
    });
    if(saved.version===1801)return {changed:false};
    const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),n=>n.toString(16).padStart(2,'0')).join('');
    const retired=new Set(saved.retired.map(e=>e.key)), active=new Set(saved.events.map(e=>e.key));
    const covered=new Set(), normalized=new Map(), frameEvents=new Map();
    for(const frame of [...saved.frames].sort((a,b)=>a.receivedAt-b.receivedAt)){
      if(frame.eventKeys?.length&&!frame.eventKeys.some(key=>active.has(key)))continue;
      const keys=[];
      for(const parsed of C.parseFrame(frame)){
        const key=await hash(C.eventIdentity(parsed));
        const legacyKind=['carin','carout','carclose'].includes(parsed.vendorEventType)
          ? (parsed.exitRaw?'exit':parsed.entryRaw?'entry':'unknown') : parsed.kind;
        const legacyKey=legacyKind!==parsed.kind?await hash(C.eventIdentity({...parsed,kind:legacyKind})):key;
        if(retired.has(key)||retired.has(legacyKey))continue;
        covered.add(key);covered.add(legacyKey);keys.push(key);
        const e={...parsed,key,frameKey:frame.key};
        const prior=normalized.get(key);
        if(!prior)normalized.set(key,e);
        else if(e.source==='event'&&prior.source!=='event')normalized.set(key,{...prior,source:'event',vendorEventType:e.vendorEventType,
          confirmationReceivedAt:e.receivedAt,confirmationFrameKey:e.frameKey});
      }
      frameEvents.set(frame.key,keys);
    }
    for(const e of saved.events)if(!covered.has(e.key)&&!retired.has(e.key)){
      const restored={...e,issues:[...(e.issues||[])]};
      if(e.kind==='exit'&&!e.vendorEventType)restored.issues.push('原始事件类型未保存，离场性质待核实');
      normalized.set(e.key,restored);
    }
    const events=[...normalized.values()];
    // Atomic replacement, preserving raw frames, configuration, grants and
    // voice usage. If another writer changed evidence meanwhile, retry later.
    return transaction(['frames','events','visits','days','meta'],'readwrite',async s=>{
      const version=(await req(s('meta').get('derivationVersion')))?.value;
      if(version===1801)return {changed:false};
      if(version!==saved.version||(await req(s('events').count()))!==saved.events.length||
        (await req(s('frames').count()))!==saved.frames.length)throw new Error('迁移期间采集数据已变化，保留原数据并稍后重试');
      resetHints();
      const previous=await req(s('visits').getAll());
      const coverage=(await req(s('meta').get('coverage')))?.value||{}, dates=new Set(previous.map(v=>v.day));
      for(const d of await req(s('days').getAll()))dates.add(d.day);
      for(const f of saved.frames)dates.add(f.receivedDay);
      for(const e of saved.events)await req(s('events').delete(e.key));
      for(const e of events)await req(s('events').put(e));
      for(const [key,eventKeys] of frameEvents){const f=await req(s('frames').get(key));await req(s('frames').put({...f,eventKeys}));}
      for(const v of previous) await req(s('visits').delete(v.id));
      const visits=C.derive(events,{coverage});
      for(const v of visits){dates.add(v.day);await req(s('visits').put(v));}
      for(const date of dates) await dirty(s,date);
      await req(s('meta').put({key:'derivationVersion',value:1801}));
      return {changed:true,events:events.length,visits:visits.length};
    });
  }
  async function repairEvidence(){
    const saved=await transaction(['meta','frames','events'],'readonly',async s=>{
      const version=(await req(s('meta').get('observationRepairVersion')))?.value;
      return version===1900?{version}:{version,frames:await req(s('frames').getAll()),events:await req(s('events').getAll())};
    });
    if(saved.version===1900)return {changed:false};
    const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),n=>n.toString(16).padStart(2,'0')).join('');
    const normalized=new Map(saved.events.map(e=>[e.key,e]));
    for(const frame of [...saved.frames].sort((a,b)=>a.receivedAt-b.receivedAt))for(const parsed of C.parseFrame(frame)){
      const key=await hash(C.eventIdentity(parsed)),prior=normalized.get(key);
      // Restore omitted diagnostics only for retained events. Never resurrect
      // retired data or delete raw frames, grants, folders or voice ledgers.
      if(prior)normalized.set(key,mergeObservation(prior,{...parsed,key,frameKey:frame.key}));
    }
    return transaction(['meta','frames','events','visits','days'],'readwrite',async s=>{
      if((await req(s('meta').get('observationRepairVersion')))?.value===1900)return {changed:false};
      const current=await req(s('events').getAll());
      if(C.canonical(current)!==C.canonical(saved.events)||(await req(s('frames').count()))!==saved.frames.length)throw new Error('复核期间采集数据已变化，保留原数据并稍后重试');
      const plates=new Set(),dates=new Set(),coverage=(await req(s('meta').get('coverage')))?.value||{};
      for(const e of current){const next=normalized.get(e.key);if(C.canonical(next)!==C.canonical(e)){await req(s('events').put(next));plates.add(e.plate);}}
      await derivePlates(s,plates,coverage,dates);
      await reconcileCoverage(s,coverage,dates);
      for(const date of dates)await dirty(s,date);
      await req(s('meta').put({key:'observationRepairVersion',value:1900}));
      return {changed:!!dates.size};
    });
  }
  const api={open,req,transaction,getMeta,setMeta,initialize,rebuild,repairEvidence,ingest,heartbeat,captureLoss,saveConfig,recordVoiceUsage,voiceUsage,snapshot,days,exportDays,markExport,status,expireDay};
  root.B30RecordsStore=api;if(typeof module==='object'&&module.exports)module.exports=api;
})(globalThis);
