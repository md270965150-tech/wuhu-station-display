/* Independent additive database: old ledger schema remains byte-compatible. */
(() => {
  'use strict';
  const C=B30DiagnosticCore, LIMIT_ROWS=200000,LIMIT_BYTES=60*1024*1024,KEEP_MS=3*86400000;
  let opened,openingCount=0,pendingTransactions=0,snapshotBusy=false;
  const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  function open() {
    if(opened)return opened;
    // An open request cannot be cancelled. Bound the abandoned requests too;
    // a late callback from a previous generation must not drop our live DB.
    if(openingCount>=3)return Promise.reject(Error('diagnostic-open-capacity'));
    const release=()=>{if(opened===task)opened=null;};
    const task=new Promise((resolve,reject)=>{
      const r=indexedDB.open('B30DiagnosticsV195',1);openingCount++;
      let ended=false;
      const fail=reason=>{if(ended)return;ended=true;clearTimeout(timer);reject(Error(reason));};
      const timer=setTimeout(()=>fail('diagnostic-open-timeout'),3500);
      r.onupgradeneeded=()=>{
        if(ended){try{r.transaction.abort();}catch{}return;}
        const b=r.result.createObjectStore('batches',{keyPath:'id'});b.createIndex('at','at');
        r.result.createObjectStore('meta',{keyPath:'key'});
      };
      r.onsuccess=()=>{
        openingCount--;const db=r.result;
        if(ended){db.close();return;}
        ended=true;clearTimeout(timer);
        db.onclose=release;db.onversionchange=()=>{release();db.close();};
        resolve(db);
      };
      r.onerror=()=>{openingCount--;fail('diagnostic-database-unavailable');};
      r.onblocked=()=>fail('diagnostic-open-blocked');
    });
    opened=task;task.catch(release);return task;
  }
  async function tx(mode,run,timeoutMs=6000) {
    if(pendingTransactions>=8)throw new Error('diagnostic-transaction-capacity');
    pendingTransactions++;
    let t,timer,done;
    try {
      const connection=open(),db=await connection;
      try{t=db.transaction(['batches','meta'],mode);}
      catch(e){if(e?.name==='InvalidStateError'&&opened===connection)opened=null;throw e;}
      done=new Promise((resolve,reject)=>{t.oncomplete=resolve;t.onabort=t.onerror=event=>reject(t.error||event?.target?.error||new Error('diagnostic-transaction-failed'));});
      done.catch(()=>{});
      const deadline=new Promise((_,reject)=>{
        timer=setTimeout(()=>{try{t.abort();}catch{}reject(Error('diagnostic-transaction-timeout'));},timeoutMs);
      });
      // An abort must release the caller even if an idle cursor never emits
      // another request event. The actual transaction is explicitly aborted.
      const ended=done.then(()=>{throw new Error('diagnostic-transaction-ended-before-result');});
      const result=await Promise.race([run(t.objectStore('batches'),t.objectStore('meta')),ended,deadline]);
      await Promise.race([done,deadline]);return result;
    }catch(e){try{t?.abort();}catch{}throw e;}
    finally{clearTimeout(timer);pendingTransactions--;}
  }
  const history=globalThis.B30DiagnosticHistory?.init(tx,req);
  function summarize(h,rows,now) {
    // A bounded, identity-free rolling summary remains even after the 60 MiB
    // detail cap is hit. Count committed stage records, not physical sound.
    const first=C.day(now-2*86400000),last=C.day(now),days=h.dailyVoice||(h.dailyVoice={});
    for(const key of Object.keys(days))if(key<first||key>last)delete days[key];
    for(const r of rows) {
      if(r.day<first||r.day>last||!['manager-admission','playback-first-start','voice-storage','campaign-terminal','offscreen-lifecycle'].includes(r.stage))continue;
      if(r.stage==='offscreen-lifecycle' && !['renewed-before-idle-expiry','departure-idle-confirmed','playback-uncertain'].includes(r.status))continue;
      const d=days[r.day]||(days[r.day]={firstAt:r.at,lastAt:r.at,accepted:0,starts:0,timedStarts:0,over10s:0,over30s:0,maxMs:0,storageTimeouts:0,pageSkips:0});
      d.firstAt=Math.min(d.firstAt,r.at);d.lastAt=Math.max(d.lastAt,r.at);
      if(r.stage==='offscreen-lifecycle'){
        const p=d.player||(d.player={renewed:0,departed:0,uncertain:0});
        if(r.status==='renewed-before-idle-expiry')p.renewed++;
        else if(r.status==='departure-idle-confirmed')p.departed++;
        else if(r.status==='playback-uncertain')p.uncertain++;
      }
      if(r.stage==='manager-admission'){
        if(r.status==='accepted')d.accepted++;
        else if(['above-page-limit','below-page-threshold'].includes(r.status))d.pageSkips++;
      }
      // Legacy terminal rows have no firstStartedAt. Exclude them, along with
      // successful rounds whose asynchronous started message was lost.
      if(r.stage==='campaign-terminal'&&r.firstStartedAt===0&&r.roundsCompleted===0&&r.status!=='completed'){
        const t=d.terminalNoStart||(d.terminalNoStart={page:0,left:0,failed:0,other:0});
        if(r.reason==='page-limit'||r.reason==='page-threshold')t.page++;
        else if(r.reason==='departure')t.left++;
        else if(r.status==='failed')t.failed++;
        else t.other++;
      }
      if(r.stage==='voice-storage'&&['timeout-queued','timeout-running'].includes(r.status))d.storageTimeouts++;
      if(r.stage==='playback-first-start'){
        d.starts++;
        if(Number.isFinite(r.elapsedMs)&&r.elapsedMs>=0){
          d.timedStarts++;d.maxMs=Math.max(d.maxMs,r.elapsedMs);
          if(r.elapsedMs>=10000)d.over10s++;if(r.elapsedMs>=30000)d.over30s++;
        }
      }
    }
  }
  function recordEviction(h,batch) {
    const count=batch.rows.length;if(!count)return;
    h.dropped+=count;
    const times=batch.rows.map(r=>r.at);
    const from=Math.min(...times),to=Math.max(...times),prev=h.gaps.at(-1);
    if(prev&&prev.reason==='persistent-capacity'&&prev.count>0&&Math.floor(prev.from/300000)===Math.floor(from/300000)){
      prev.from=Math.min(prev.from,from);prev.to=Math.max(prev.to,to);prev.count+=count;
    }else h.gaps.push({from,to,count,reason:'persistent-capacity'});
    // Trace markers and minute maintenance records contain no events. Never
    // spend the limited gap history on zero-row records or count them as loss.
    if(h.gaps.length>96)h.gaps=h.gaps.slice(-96);
  }
  // Retention is housekeeping, not a prerequisite for recording a new trip.
  // Limit expiration work per transaction; the two capacity limits remain hard.
  // Batched getAll() avoids a round trip per cursor and IDB queues the deletes
  // before the following read. Data, markers and accounting commit atomically.
  async function prune(b,h,now,removed) {
    const at=b.index('at'),cutoff=now-KEEP_MS;
    const full=()=>h.rows>LIMIT_ROWS||h.bytes>LIMIT_BYTES;
    let scanned=0;
    while(scanned<512||full()){
      const page=await req(at.getAll(null,full()?16:64));
      if(!page.length){h.oldestBatchAt=null;h.pendingExpiry=false;return;}
      for(const v of page){
        const expired=v.at<cutoff;
        if(!expired&&!full()){h.oldestBatchAt=v.at;h.pendingExpiry=false;return;}
        b.delete(v.id);
        for(const row of v.rows)if(row.traceId)b.delete('trace:'+row.traceId);
        h.rows-=v.rows.length;h.bytes-=v.bytes;
        if(expired)h.expired+=v.rows.length;else if(v.rows.length)removed.push(v);
        scanned++;
      }
    }
    const [first]=await req(at.getAll(null,1));
    h.oldestBatchAt=first?.at??null;h.pendingExpiry=!!first&&first.at<cutoff;
  }
  let archivePausedUntil=0;
  async function append(batch,now=Date.now()) {
    let archiving=false;
    const attempt=skip=>tx('readwrite',async(b,m)=>{
      const [already,state]=await Promise.all([req(b.getKey(batch.id)),req(m.get('health'))]);
      if(already!==undefined)return {duplicate:true};
      const h=state?.value||{rows:0,bytes:0,dropped:0,expired:0,startedAt:now,gaps:[]};
      const clean=batch.rows.map(v=>C.compact(C.clean(v))),markers=new Map();
      // Queue lookups together, not one awaited request pair per audio trace.
      for(const r of clean)if(r.traceId&&!markers.has(r.traceId))markers.set(r.traceId,req(b.getKey('trace:'+r.traceId)));
      const seen=new Set((await Promise.all(markers.values())).filter(v=>v!==undefined));
      const rows=[];
      for(const row of clean){
        if(row.traceId){
          const key='trace:'+row.traceId;
          if(seen.has(key)){h.traceDeduplicated=(h.traceDeduplicated||0)+1;continue;}
          seen.add(key);b.put({id:key,at:batch.at,rows:[],bytes:0,traceMarker:true});
        }
        rows.push(row);
      }
      const bytes=rows.length?new TextEncoder().encode(JSON.stringify(rows)).length:0;
      if(rows.length){
        b.put({id:batch.id,at:batch.at,rows,bytes});h.rows+=rows.length;h.bytes+=bytes;
        h.lastDataCommitAt=now;
      }
      summarize(h,rows,now);
      // The oldest known time is a conservative lower bound. Probe the actual
      // index only when expiration/capacity needs checking (including upgrades).
      if(!Number.isFinite(h.oldestBatchAt)||h.oldestBatchAt<now-KEEP_MS||batch.at<now-KEEP_MS||h.rows>LIMIT_ROWS||h.bytes>LIMIT_BYTES) {
        const removed=[];
        await prune(b,h,now,removed);
        if(removed.length){
          archiving=!!history&&!skip;
          if(!history||!B30DiagnosticHistory.stage(m,h,removed,now,skip))
            for(const victim of removed)recordEviction(h,victim);
        }
      }else if(rows.length)h.oldestBatchAt=Math.min(h.oldestBatchAt,batch.at);
      h.lastCommitAt=now;h.retentionDays=3;h.limitRows=LIMIT_ROWS;h.limitBytes=LIMIT_BYTES;
      await req(m.put({key:'health',value:h}));return h;
    });
    try{return await attempt(Date.now()<archivePausedUntil);}
    catch(error){
      if(!archiving||!['QuotaExceededError','DataCloneError'].includes(error?.name))throw error;
      // The first transaction was aborted. Re-submit the same batch ID once,
      // preserving fresh diagnostics rather than blocking them for cold storage.
      archivePausedUntil=Date.now()+60000;
      return attempt(true);
    }
  }
  async function snapshot(from,to,project=null) {
    if(snapshotBusy)throw new Error('diagnostic-snapshot-busy');snapshotBusy=true;
    try{
      // Explicit export only. A cursor callback for every trace marker and
      // batch held the store's write lock for the entire scan. Read at most
      // 96 records per transaction and give queued writers a chance to run.
      // Filter by event day, not batch time (late writes can cross midnight).
      const tick=()=>globalThis.performance?.now?.()??Date.now();
      const hotIds=new Set(),rows=[],deadline=tick()+20000,atStart=await health(),cutoff=Date.now()-KEEP_MS;
      let scanned=0,matched=0;
      // Optional manual brief: immediately discard nonessential rows instead
      // of retaining a full day's objects until the scan finishes.
      const collect=row=>{
        if(!(row.at>=cutoff&&row.day>=from&&row.day<=to))return;
        matched++;
        const keep=typeof project==="function"?project(row):row;
        if(keep)rows.push(keep);
      };
      // Skip the entire trace: namespace (zero event dedupe markers). Keep
      // legacy keys on either side. Expired pages awaiting cleanup stay hidden.
      let freshTail=null;
      if(atStart.pendingExpiry){
        // On the first export after a multi-day shutdown there are normally
        // only a handful of new records. Avoid reading the expired backlog.
        const range=IDBKeyRange.lowerBound(cutoff);
        freshTail=await tx('readonly',async b=>{
          const ix=b.index('at');
          return await req(ix.count(range))<=96?req(ix.getAll(range)):null;
        });
      }
      if(freshTail){
        for(const batch of freshTail){
          if(batch.rows.length)hotIds.add(batch.id);
          for(const row of batch.rows)collect(row);
        }
      }else for(const upper of [true,false]){
        let range=upper?IDBKeyRange.upperBound('trace:',true):IDBKeyRange.lowerBound('trace;');
        for(;;){
          if(tick()>deadline)throw new Error('diagnostic-snapshot-timeout');
          const page=await tx('readonly',async b=>req(b.getAll(range,96)));
          for(const batch of page){
            if(batch.at<cutoff)continue;
            if(batch.rows.length)hotIds.add(batch.id);
            for(const row of batch.rows)collect(row);
          }
          scanned+=page.length;
          if(matched>LIMIT_ROWS||scanned>LIMIT_ROWS*3)throw new Error('diagnostic-snapshot-growing');
          if(page.length<96)break;
          const after=page.at(-1).id;
          range=upper?IDBKeyRange.bound(after,'trace:',true,true):IDBKeyRange.lowerBound(after,true);
        }
      }
      rows.sort((a,b)=>a.at-b.at);
      const state=await health();
      return {health:state,events:rows,hotIds,cutoff,changedDuringRead:state.lastCommitAt!==atStart.lastCommitAt};
    }finally{snapshotBusy=false;}
  }
  async function health(){return tx('readonly',async(_b,m)=>(await req(m.get('health')))?.value||{});}
  async function probe() {return tx('readwrite',async(_b,m)=>{await req(m.put({key:'write-probe',value:Date.now()}));const ok=!!await req(m.get('write-probe'));await req(m.delete('write-probe'));return ok;});}
  async function fault(value) {
    if(!value||!/^[a-z0-9-]{1,80}$/.test(value.session)||![value.at,value.dropped,value.errors].every(Number.isFinite)||
       value.errors<0||value.dropped<0)throw Error('invalid-diagnostic-fault');
    return tx('readwrite',async(_b,m)=>{
      const key='fault:'+value.session;
      const [old,tally]=await Promise.all([req(m.get(key)),req(m.get('fault-total'))]);
      const previous=old?.value||{dropped:0,errors:0,at:0};
      const total=tally?.value||{dropped:0,errors:0,gaps:[]};
      // Counters are cumulative per session. Late retries must never move
      // their high-water mark backwards or charge the same gap twice.
      const dropped=Math.max(0,value.dropped-previous.dropped),errors=Math.max(0,value.errors-previous.errors);
      total.dropped+=dropped;total.errors+=errors;
      if(value.countIncomplete)total.countIncomplete=true;
      if(errors||dropped||(!old&&value.countIncomplete)){
        total.gaps.push({at:value.at,dropped,reason:C.clean({error:value.lastError}).error});
        total.gaps=total.gaps.slice(-256);
      }
      m.put({key,value:{dropped:previous.dropped+dropped,errors:previous.errors+errors,at:Math.max(previous.at||0,value.at)}});
      await req(m.put({key:'fault-total',value:total}));
      // Scan stale session counters at most hourly, not on every failure.
      const now=Date.now();
      const last=(await req(m.get('last-fault-retention')))?.value||0;
      if(now<last||now-last>=3600000){
        const range=IDBKeyRange.bound('fault:','fault;',false,true);
        for(const f of await req(m.getAll(range)))if(f.key!==key&&f.value.at<now-KEEP_MS)m.delete(f.key);
        await req(m.put({key:'last-fault-retention',value:now}));
      }
      return total;
    });
  }
  async function faults() {
    const tally=await tx('readonly',async(_b,m)=>(await req(m.get('fault-total')))?.value||{dropped:0,errors:0,gaps:[]});
    for(const g of Array.isArray(tally.gaps)?tally.gaps:[])if(g?.reason)g.reason=C.clean({error:g.reason}).error;
    return tally;
  }
  // Fault-time capture: read an already existing store only. Never upgrade/create
  // a DB, flush writers or scan the whole day just to attach a short time window.
  function recentVoiceEvents(fromMs,toMs,limit=384) {
    if(!Number.isFinite(fromMs)||!Number.isFinite(toMs)||toMs<fromMs||toMs-fromMs>3600000)return Promise.reject(Error('invalid-voice-window'));
    limit=Math.min(768,Math.max(1,Math.floor(Number(limit)||384)));
    return new Promise((resolve,reject)=>{
      let db,t,ended=false,scanned=0,scannedBatches=0,truncated=false,scannedFrom=null,reason='',events=[];
      function done(err){if(ended)return;ended=true;clearTimeout(timer);
        if(t&&err){try{t.abort();}catch{}}if(db)db.close();
        if(err)reject(Error(err));else resolve({events:events.sort((a,b)=>a.at-b.at).slice(-limit),scanned,scannedBatches,scannedFrom,truncated,reason,indexWindowOnly:true,
          coverageNote:'按已有批次时间倒序有限读取；未提交、迟到、超出容量或时钟跳变的事件可能不在窗口。'});}
      const timer=setTimeout(()=>done('voice-window-read-timeout'),2800);
      let openReq;try{openReq=indexedDB.open('B30DiagnosticsV195');}catch{done('voice-window-open-failed');return;}
      openReq.onupgradeneeded=()=>{try{openReq.transaction.abort();}catch{}done('voice-window-no-existing-db');};
      openReq.onerror=openReq.onblocked=()=>done('voice-window-unavailable');
      openReq.onsuccess=()=>{
        db=openReq.result;if(ended){db.close();return;}if(!db.objectStoreNames.contains('batches')){done('voice-window-no-batches');return;}
        try{
          t=db.transaction('batches','readonly');
          const b=t.objectStore('batches'),ix=b.index('at');
          // Some already committed batches may have a later staging timestamp than their events.
          const range=IDBKeyRange.bound(fromMs-60000,Math.max(toMs,Math.min(Date.now(),toMs+60000)));
          const q=ix.openKeyCursor(range,'prev');
          q.onerror=()=>done('voice-window-cursor-failed');
          t.onerror=t.onabort=()=>done('voice-window-transaction-failed');
          t.oncomplete=()=>done(null);
          q.onsuccess=()=>{const c=q.result;if(ended||!c)return;
            if(scanned>=2048||scannedBatches>=256){truncated=true;reason='scan-cap';return;}
            scanned++;scannedFrom=Number(c.key);
            if(String(c.primaryKey).startsWith('trace:')){c.continue();return;}
            const g=b.get(c.primaryKey);g.onerror=()=>done('voice-window-read-failed');
            g.onsuccess=()=>{if(ended)return;scannedBatches++;
              for(const e of (Array.isArray(g.result?.rows)?g.result.rows:[]))if(Number.isFinite(e?.at)&&e.at>=fromMs&&e.at<=toMs&&C.voiceEvidenceRow(e))events.push(C.clean(e));
              if(events.length>limit){truncated=true;reason='event-cap';return;}
              c.continue();};
          };
        }catch{done('voice-window-read-unavailable');}
      };
    });
  }
  // The worker only collects lightweight live state on newer pages. Keep the
  // original full response for old pages/tests, but avoid marshalling up to 60 MiB
  // of history through the worker for normal on-demand exports.
  function formatSnapshot(result,snapshot) {
    const {range:{from,to},timeCalibration,weatherHealth,audioOutputAtExport}=result;
    const h=result.health={...result.health,...snapshot.health};
    const counts=Object.create(null);let groups=0;
    const rows=snapshot.events.map(C.forArchive);
    for(const e of rows){
      let key=e.stage+(e.reason?':'+e.reason:'');
      if(!Object.hasOwn(counts,key)&&groups++>=256)key='其他阶段或原因（汇总分组上限，完整事件见JSON）';
      counts[key]=(counts[key]||0)+1;
    }
    result.events=rows;result.counts=counts;result.generatedAt=C.stamp(Date.now());
    result.detailCoverage={firstAt:rows[0]?.at??null,lastAt:rows.at(-1)?.at??null,changedDuringRead:snapshot.changedDuringRead===true,complete:false};
    const days=Object.entries(h.dailyVoice||{}).filter(([day])=>day>=from&&day<=to).sort(([a],[b])=>a.localeCompare(b));
    const dailyText=days.map(([day,d])=>C.dailyLine(day,d));
    const text=['B30 '+result.version+' 诊断汇总','北京时间 '+from+' 至 '+to,'近期主明细事件数：'+rows.length,
      rows.length?'近期主明细首末：'+C.stamp(rows[0].at)+' 至 '+C.stamp(rows.at(-1).at)+'（中间可能有缺口）':'所选日期没有近期主明细，仍应核对分层记录，不能判定没有车辆或没有异常。',
      ...(h.pendingExpiry?['长时间停机后的过期明细还在分批清理，未计入本次导出。']:[]),
      ...(result.recovery?.failed||h.agent?.queued?['导出时仍有未成功提交或清理的暂存批次，请结合覆盖说明核对。']:[]),
      ...(snapshot.changedDuringRead?['导出期间诊断库仍有提交，分批读取并非同一瞬间的完整快照。']:[]),
      ...(days.length?['最近三个自然日软件事件汇总（自本版开始，明细淘汰后仍保留；不按受理减首播推算漏播）：',...dailyText]:[]),
      '历史累计容量淘汰：'+(h.dropped||0)+' 条（非所选时段漏播数）；暂存待提交：'+h.pendingBatches,
      '历史累计暂存异常：'+(h.transportFault?.errors||0)+' 次；累计未能保留：'+(h.transportFault?.dropped||0)+' 条'+(h.transportFault?.countIncomplete?'（计数不完整）':'')+'，详细记录见 JSON。','存储错误：'+(h.volatileError||'无当前错误'),
      '近期主明细：最多 72 小时、20 万条或 60 MiB。1.17 起，容量移出的明细另行分批归档；归档超限或失败时会有缺口。主明细统计不含历史分卷。','采样自插件实际运行起，浏览器/页面停机、保留期外和故障期间不能声明完整覆盖。','诊断事件时间保留本机时基；乘客入场显示使用独立联网校准时间。供应商entryAt只用于身份核对，不能直接当作网络延迟。','联网校准：'+JSON.stringify(timeCalibration),'天气状态：'+JSON.stringify(weatherHealth),'导出瞬间播放器状态（不是历史状态）：'+JSON.stringify(audioOutputAtExport),'started/ended是软件播放器事件，不证明实体扬声器声音。',...Object.entries(counts).map(([k,v])=>k+'：'+v)].join('\n');
    return {ok:true,data:result,summary:text,hotIds:snapshot.hotIds,cutoff:snapshot.cutoff};
  }
  globalThis.B30DiagnosticStore={append,snapshot,history,formatSnapshot,recentVoiceEvents,health,probe,fault,faults,limits:{rows:LIMIT_ROWS,bytes:LIMIT_BYTES,retentionDays:3}};
})();
