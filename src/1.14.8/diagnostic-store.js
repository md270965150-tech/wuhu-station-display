/* Independent additive database: old ledger schema remains byte-compatible. */
(() => {
  'use strict';
  const C=B30DiagnosticCore, LIMIT_ROWS=200000,LIMIT_BYTES=60*1024*1024,KEEP_MS=3*86400000;
  let opened,pendingTransactions=0,snapshotBusy=false;
  const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  function open() {
    if(!opened)opened=new Promise((resolve,reject)=>{const r=indexedDB.open('B30DiagnosticsV195',1);
      r.onupgradeneeded=()=>{const b=r.result.createObjectStore('batches',{keyPath:'id'});b.createIndex('at','at');r.result.createObjectStore('meta',{keyPath:'key'});};
      r.onsuccess=()=>{r.result.onversionchange=()=>{r.result.close();opened=null;};resolve(r.result);};
      r.onerror=r.onblocked=()=>{opened=null;reject(new Error('diagnostic-database-unavailable'));};});return opened;
  }
  async function tx(mode,run,timeoutMs=6000) {
    if(pendingTransactions>=8)throw new Error('diagnostic-transaction-capacity');
    pendingTransactions++;
    let t,timer,done;
    try {
      const db=await open();t=db.transaction(['batches','meta'],mode);
      done=new Promise((resolve,reject)=>{t.oncomplete=resolve;t.onabort=t.onerror=()=>reject(t.error||new Error('diagnostic-transaction-failed'));});
      done.catch(()=>{});
      timer=setTimeout(()=>{try{t.abort();}catch{}},timeoutMs);
      // An abort must release the caller even if an idle cursor never emits
      // another request event. The actual transaction is explicitly aborted.
      const ended=done.then(()=>{throw new Error('diagnostic-transaction-ended-before-result');});
      const result=await Promise.race([run(t.objectStore('batches'),t.objectStore('meta')),ended]);
      await done;return result;
    }catch(e){try{t?.abort();}catch{}if(done)await done.catch(()=>{});throw e;}
    finally{clearTimeout(timer);pendingTransactions--;}
  }
  async function append(batch,now=Date.now()) {
    return tx('readwrite',async(b,m)=>{
      if(await req(b.get(batch.id)))return {duplicate:true};
      let h=(await req(m.get('health')))?.value||{rows:0,bytes:0,dropped:0,expired:0,startedAt:now,gaps:[]};
      const rows=[];
      for(const value of batch.rows){const row=C.clean(value);if(row.traceId){const key='trace:'+row.traceId;if(await req(b.get(key))){h.traceDeduplicated=(h.traceDeduplicated||0)+1;continue;}await req(b.put({id:key,at:batch.at,rows:[],bytes:0,traceMarker:true}));}rows.push(row);}
      const bytes=new TextEncoder().encode(JSON.stringify(rows)).length;
      await req(b.put({id:batch.id,at:batch.at,rows,bytes}));h.rows+=rows.length;h.bytes+=bytes;
      // Cursor traversal removes oldest batches without loading the whole store.
      await new Promise((resolve,reject)=>{const r=b.index('at').openCursor();r.onerror=()=>reject(r.error);r.onsuccess=()=>{const c=r.result;if(!c)return resolve();const v=c.value,expired=v.at<now-KEEP_MS,capacity=h.rows>LIMIT_ROWS||h.bytes>LIMIT_BYTES;if(!expired&&!capacity)return resolve();c.delete();for(const row of v.rows)if(row.traceId)b.delete('trace:'+row.traceId);h.rows-=v.rows.length;h.bytes-=v.bytes;
        if(expired)h.expired+=v.rows.length;else{h.dropped+=v.rows.length;h.gaps.push({from:v.rows[0]?.at||v.at,to:v.rows.at(-1)?.at||v.at,count:v.rows.length,reason:'persistent-capacity'});h.gaps=h.gaps.slice(-256);}c.continue();};});
      h.lastCommitAt=now;h.retentionDays=3;h.limitRows=LIMIT_ROWS;h.limitBytes=LIMIT_BYTES;await req(m.put({key:'health',value:h}));return h;
    });
  }
  async function snapshot(from,to) {
    if(snapshotBusy)throw new Error('diagnostic-snapshot-busy');snapshotBusy=true;
    try{return await tx('readonly',async(b,m)=>{const rows=[];
      // The legacy index is batch time, not event time. Delayed rows may cross
      // midnight, so filtering that index would silently omit real evidence.
      // Only explicit exports scan batches; health reads metadata directly.
      await new Promise((resolve,reject)=>{const r=b.index('at').openCursor();r.onerror=()=>reject(r.error);r.onsuccess=()=>{const c=r.result;if(!c)return resolve();for(const row of c.value.rows)if(row.day>=from&&row.day<=to)rows.push(row);c.continue();};});rows.sort((a,b)=>a.at-b.at);return {health:(await req(m.get('health')))?.value||{},events:rows};},20000);}
    finally{snapshotBusy=false;}
  }
  async function health(){return tx('readonly',async(_b,m)=>(await req(m.get('health')))?.value||{});}
  async function probe() {return tx('readwrite',async(_b,m)=>{await req(m.put({key:'write-probe',value:Date.now()}));const ok=!!await req(m.get('write-probe'));await req(m.delete('write-probe'));return ok;});}
  async function fault(value) {return tx('readwrite',async(_b,m)=>{const previous=(await req(m.get('fault:'+value.session)))?.value||{dropped:0,errors:0},total=(await req(m.get('fault-total')))?.value||{dropped:0,errors:0,gaps:[]};total.dropped+=Math.max(0,value.dropped-previous.dropped);total.errors+=Math.max(0,value.errors-previous.errors);if(value.countIncomplete)total.countIncomplete=true;if(value.errors>previous.errors||value.countIncomplete){total.gaps.push({at:value.at,dropped:Math.max(0,value.dropped-previous.dropped),reason:value.lastError});total.gaps=total.gaps.slice(-256);}await req(m.put({key:'fault:'+value.session,value:{dropped:value.dropped,errors:value.errors,at:value.at}}));await req(m.put({key:'fault-total',value:total}));
    // Session counters have the same three-day age bound, preserving the aggregate.
    await new Promise((resolve,reject)=>{const r=m.openCursor();r.onerror=()=>reject(r.error);r.onsuccess=()=>{const c=r.result;if(!c)return resolve();if(String(c.key).startsWith('fault:')&&c.value.value.at<Date.now()-KEEP_MS)c.delete();c.continue();};});return total;});}
  async function faults() {return tx('readonly',async(_b,m)=>(await req(m.get('fault-total')))?.value||{dropped:0,errors:0,gaps:[]});}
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
  globalThis.B30DiagnosticStore={append,snapshot,recentVoiceEvents,health,probe,fault,faults,limits:{rows:LIMIT_ROWS,bytes:LIMIT_BYTES,retentionDays:3}};
})();
