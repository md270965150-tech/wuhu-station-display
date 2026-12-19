/* B30 1.10.1: supplier timestamps are identities; passenger arrival time is calibrated first receipt. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.B30EventClock = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (env) {
  'use strict';
  const VERSION = 198, RETENTION = 7 * 86400000, LIMIT = 20000;
  const prefix = 'b30EventClock198:' + encodeURIComponent(env.location?.origin || 'unknown') + ':';
  const entries = new Map(), pending = new Map();
  // Per-page immutable writers prevent a late tab from overwriting an earlier receipt.
  const writer = nowSeed();
  function nowSeed() { return String(env.Date?.now?.() ?? Date.now()) + '-' + Math.random().toString(36).slice(2); }
  let loaded = false, healthy = true, flushing = null;
  const now = () => env.Date?.now?.() ?? Date.now();
  const diag = (reason, detail = {}) => {
    try { env.B30Diagnostic?.emit({ stage: 'clock-storage', source: 'event-clock', reason, ...detail }); } catch {}
  };
  function storage(method, value) {
    return new Promise(resolve => {
      const area = env.chrome?.storage?.local;
      if (!area?.[method]) return resolve({ ok: false });
      let done = false;
      const end = (ok, data) => { if (done) return; done = true; env.clearTimeout?.(timer); resolve({ ok, data }); };
      const timer = env.setTimeout(() => end(false), 5000);
      try {
        const cb = data => end(!env.chrome.runtime?.lastError, data);
        const result = method === 'getKeys' ? area[method](cb) : area[method](value, cb);
        if (result?.then) result.then(data => end(true, data), () => end(false));
      } catch { end(false); }
    });
  }
  const keyFor = (kind, identity) => prefix + kind + ':' + encodeURIComponent(identity);
  const signature = c => [c.plate, c.entryAt, c.areaNo || c.zone, c.zone].join('|');
  function valid(e, timestamp) {
    return e && e.v === VERSION && ['a', 'd'].includes(e.kind) && typeof e.identity === 'string' && e.identity.length < 1200
      && Number.isFinite(e.firstObservedAt) && e.firstObservedAt > 0
      && Number.isFinite(e.lastSeenAt) && e.lastSeenAt >= e.firstObservedAt
      && timestamp - e.lastSeenAt < RETENTION
      && ['receipt', 'snapshot-observed'].includes(e.basis);
  }
  // One current heap node per logical visit, not per observation. Preserve
  // the previous stable tie order and evict only the actual excess over 20k.
  const heap=[], pos=new Map(), ranks=new Map(), signatures=new Map();
  const physical=new Map(), retired=new Map(), deleting=new Map(), obsolete=new Set(), published=new Map();
  let order=0, revision=0, cleanupTimer=null, cleanupDelay=0, cleaning=false, evicted=0;
  function before(a,b){return entries.get(a).lastSeenAt<entries.get(b).lastSeenAt ||
    (entries.get(a).lastSeenAt===entries.get(b).lastSeenAt && ranks.get(a)<ranks.get(b));}
  function swap(i,j){const x=heap[i];heap[i]=heap[j];heap[j]=x;pos.set(heap[i],i);pos.set(heap[j],j);}
  function repair(i){
    while(i>0){const p=(i-1)>>1;if(!before(heap[i],heap[p]))break;swap(i,p);i=p;}
    for(;;){let c=i*2+1;if(c>=heap.length)break;if(c+1<heap.length && before(heap[c+1],heap[c]))c++;
      if(!before(heap[c],heap[i]))break;swap(i,c);i=c;}
  }
  function forgetSig(k,e){if(e?.kind!=='a')return;const group=signatures.get(e.signature);
    if(group){group.delete(k);if(!group.size)signatures.delete(e.signature);}}
  function remember(k,e){
    const old=entries.get(k);entries.set(k,e);retired.delete(k);deleting.delete(k);
    if(!old){ranks.set(k,++order);pos.set(k,heap.length);heap.push(k);}
    if(!old||old.signature!==e.signature){
      forgetSig(k,old);if(e.kind==='a'){let g=signatures.get(e.signature);if(!g)signatures.set(e.signature,g=new Set());g.add(k);}
    }
    if(!old||old.lastSeenAt!==e.lastSeenAt)repair(pos.get(k));
  }
  function lookupSignature(c){
    const group=signatures.get(signature(c));if(!group)return undefined;
    let found,rank=Infinity;
    for(const k of group){const e=entries.get(k);if(e && !(e.recordId && c.recordId && e.recordId!==c.recordId) && ranks.get(k)<rank){found=e;rank=ranks.get(k);}}
    return found;
  }
  function keyOwns(k,base){return k===base || k.startsWith(base+':writer:');}
  function track(base,k){let set=physical.get(base);if(!set)physical.set(base,set=new Set());set.add(k);}
  function untrack(base,k){const set=physical.get(base);if(!set)return;set.delete(k);if(!set.size)physical.delete(base);}
  const baseOf=k=>k.split(':writer:')[0]; // encodeURIComponent encodes ':' in each original identity/origin.
  // Low-rate station traffic is still batched (not one delete/diagnostic per
  // trip). High churn triggers a short coalescing window instead of building
  // a large backlog. Logical size is enforced immediately, before this timer.
  function laterCleanup(){if(cleaning)return;
    const delay=retired.size+obsolete.size>=64?150:30000;
    if(cleanupTimer!==null){if(cleanupDelay<=delay)return;env.clearTimeout?.(cleanupTimer);}
    cleanupDelay=delay;cleanupTimer=env.setTimeout(()=>{cleanupTimer=null;void cleanup();},delay);
    cleanupTimer?.unref?.();
  }
  async function cleanup(){
    if(cleaning)return;
    // A partial cold read is not authority to delete physical receipts. Drop
    // only evicted RAM entries; the next complete scan can re-evaluate them.
    if(!healthy){retired.clear();evicted=0;return;}
    cleaning=true;const remove=new Set(obsolete);obsolete.clear();
    const count=evicted;evicted=0;
    const retirement=[...retired];
    for(const [base,entry] of retirement){
      deleting.set(base,entry);
      if(!entries.has(base)){for(const k of physical.get(base)||[])remove.add(k);published.delete(base);}
    }
    retired.clear();
    if(count)diag('capacity-eviction',{rows:count});
    try {
      const keys=[...remove];
      for(let i=0;i<keys.length;i+=512){
        const batch=keys.slice(i,i+512),r=await storage('remove',batch);
        if(r.ok){for(const k of batch)untrack(baseOf(k),k);}
        else {diag('cleanup-deferred',{rows:batch.length}); /* rechecked at next cold load */ }
      }
    } finally {for(const [base,entry] of retirement){if(deleting.get(base)===entry)deleting.delete(base);}
      cleaning=false;if(retired.size||obsolete.size||evicted)laterCleanup();}
  }
  function merge(entry) {
    const key = keyFor(entry.kind, entry.identity), old = entries.get(key)||retired.get(key)||deleting.get(key);
    const first = old && old.firstObservedAt <= entry.firstObservedAt ? old : entry;
    const publicFirst = [old, entry].filter(e => Number.isFinite(e?.publicObservedAt) && e.publicObservedAt > 0).sort((a,b) => a.publicObservedAt - b.publicObservedAt)[0];
    const merged = { ...first, ...(publicFirst ? { publicObservedAt: publicFirst.publicObservedAt, publicTimeBasis: publicFirst.publicTimeBasis, publicUncertaintyMs: publicFirst.publicUncertaintyMs } : {}), lastSeenAt: Math.max(old?.lastSeenAt || 0, entry.lastSeenAt), deliverySettled: old?.deliverySettled === true || entry.deliverySettled === true };
    remember(key,merged);
    return merged;
  }
  env.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, change] of Object.entries(changes)) {
      if(!key.startsWith(prefix))continue;
      const base=baseOf(key),entry=change.newValue;
      if(!entry){untrack(base,key);continue;}
      if(valid(entry,now()) && keyOwns(key,keyFor(entry.kind,entry.identity))){
        track(base,key);
        // Local flush updates memory before publication. A late own echo must
        // never resurrect an already retired trip.
        if(!key.startsWith(base+':writer:'+writer+':v'))merge(entry);
      }
    }
    if(loaded)trim();
  });
  function trim() {
    while(entries.size>LIMIT){
      const k=heap[0],e=entries.get(k),last=heap.pop();
      if(heap.length){heap[0]=last;pos.set(last,0);repair(0);}
      pos.delete(k);ranks.delete(k);forgetSig(k,e);entries.delete(k);
      retired.set(k,e);receiptProof.delete(k);pending.delete(k);evicted++;
    }
    if(retired.size)laterCleanup();
  }
  // A transient read error must not permanently disable every subsequent
  // vehicle. Re-read the immutable journal before allowing any new writes.
  // Observations received while reads are unavailable are merged, not replayed.
  async function loadJournal() {
    let keys;
    if (env.chrome?.storage?.local?.getKeys) {
      const r = await storage('getKeys');
      if (!r.ok) throw new Error('enumeration-failed');
      keys = r.data.filter(key => key.startsWith(prefix));
    } else {
      const r = await storage('get', null);
      if (!r.ok) throw new Error('load-failed');
      keys = Object.keys(r.data || {}).filter(key => key.startsWith(prefix));
    }
    const expired = [], journals = new Map();
    for (let start = 0; start < keys.length; start += 128) {
      const r = await storage('get', keys.slice(start, start + 128));
      if (!r.ok) throw new Error('batch-load-failed');
      for (const [key, entry] of Object.entries(r.data || {})) {
        if (valid(entry, now())) {
          const canonical = keyFor(entry.kind, entry.identity), saved = journals.get(canonical);
          if(!keyOwns(key,canonical))continue;
          track(canonical,key);merge(entry);
          if (!saved) journals.set(canonical, { key, entry });
          else {
            // Only collapse a journal if one physical revision alone covers
            // the earliest receipt, latest observation, public time and ACK.
            const covers=(a,b)=>a.firstObservedAt<=b.firstObservedAt && a.lastSeenAt>=b.lastSeenAt
              && (!b.deliverySettled||a.deliverySettled) && (!Number.isFinite(b.publicObservedAt)||
                (Number.isFinite(a.publicObservedAt)&&a.publicObservedAt<=b.publicObservedAt))
              && (!b.receiptCapture||a.receiptCapture||Number.isFinite(a.publicObservedAt));
            if(covers(saved.entry,entry))expired.push(key);
            else if(covers(entry,saved.entry)){expired.push(saved.key);journals.set(canonical,{key,entry});}
          }
        } else expired.push(key);
      }
    }
    for(const k of expired)obsolete.add(k);if(obsolete.size)laterCleanup();
    loaded = true; trim();
  }
  let retryReadMs = 1500;
  function recoverPendingAliases(){
    // A trip first seen without a supplier ID can gain one while a cold read
    // is failing. Reconcile that exact plate/time/area/zone only after all
    // journal batches are available. Never borrow age across two known IDs.
    for(const key of pending.keys()){
      const entry=entries.get(key);
      if(entry?.kind!=='a')continue;
      const group=signatures.get(entry.signature);
      if(!group||group.size<2)continue;
      let earliest=entry,settled=entry.deliverySettled,known=entry.recordId,ambiguous=false;
      for(const peerKey of group){
        const peer=entries.get(peerKey);
        if(!peer||peer===entry)continue;
        if(known&&peer.recordId&&known!==peer.recordId){ambiguous=true;break;}
        known||=peer.recordId;
        settled||=peer.deliverySettled===true;
        if(peer.firstObservedAt<earliest.firstObservedAt
          ||(peer.firstObservedAt===earliest.firstObservedAt&&peer.basis==='snapshot-observed'))earliest=peer;
      }
      if(ambiguous||(earliest===entry&&settled===entry.deliverySettled))continue;
      const corrected={...earliest,identity:entry.identity,recordId:known||'',
        lastSeenAt:entry.lastSeenAt,deliverySettled:settled};
      remember(key,corrected);pending.set(key,corrected);
    }
  }
  async function loadSafely() {
    try {
      await loadJournal();
    } catch (error) {
      healthy = false;
      loaded = true;
      const delay = retryReadMs;
      retryReadMs = Math.min(60000, delay * 2);
      diag(error.message, { delayMs: delay });
      // A single retry chain per page, independent of the number of cars.
      if (env.chrome?.storage?.local) env.setTimeout(loadSafely, delay)?.unref?.();
      return;
    }
    if (!healthy) {
      recoverPendingAliases();
      healthy = true;
      if(obsolete.size||retired.size)laterCleanup();
      diag('journal-read-recovered', { rows: entries.size });
      updatePublicTimes();
      void flush();
    }
  }
  const ready = loadSafely();
  // A later snapshot or ACK of the SAME arrival can change the queued
  // revision, without changing its first receipt. Keep draining revisions
  // in the background but never require the entire snapshot stream to stop.
  const receiptProof = new Map();
  function receiptCommitted(key) {
    if (!pending.has(key)) return true;
    const proof = receiptProof.get(key), current = entries.get(key);
    return proof && current && proof.at === current.firstObservedAt && proof.basis === current.basis
      && published.get(key) === proof.disk && physical.get(key)?.has(proof.disk);
  }
  async function flush(target = "") {
    await ready;
    // A failed read cannot safely be repaired by overwriting unknown earlier receipts.
    if (!healthy) return false;
    // A receipt is a barrier for its own trip, not for the whole car park.
    // Unrelated arrivals/departures may keep the global pending set nonempty.
    if (target && receiptCommitted(target)) return true;
    if (flushing) {
      const ok = await flushing;
      if (target && receiptCommitted(target)) return true;
      // A batch failure is shared by all current waiters. Let the per-trip
      // retry budget pace the next attempt instead of one immediate retry
      // per listener when the disk is slow or full.
      if (!ok) return false;
      if (pending.size) return flush(target);
      return ok && healthy;
    }
    if (!pending.size) return true;
    // Immutable physical revisions: delayed collection of an old key can
    // never erase a fresh receipt/ACK for the same logical identity, including
    // one published by another tab during remove(). No prefix scan on trim.
    const batch=[...pending].map(([base,queued])=>({base,queued,entry:entries.get(base)||queued,
      disk:base+':writer:'+writer+':v'+(++revision).toString(36)}));
    flushing=storage('set',Object.fromEntries(batch.map(x=>[x.disk,x.entry]))).then(result=>{
      if(!result.ok){diag('persist-failed');return false;}
      for(const x of batch){
        track(x.base,x.disk);
        if(pending.get(x.base)===x.queued)pending.delete(x.base);
        const prior=published.get(x.base);
        if(prior && prior!==x.disk)obsolete.add(prior);
        if(!entries.has(x.base)){obsolete.add(x.disk);published.delete(x.base);}
        else {
          published.set(x.base,x.disk);
          if (x.entry.kind === 'a') receiptProof.set(x.base,{disk:x.disk,at:x.entry.firstObservedAt,basis:x.entry.basis});
        }
      }
      if(obsolete.size)laterCleanup();return true;
    });
    const ok = await flushing; flushing = null;
    return ok && (!pending.size || (target && receiptCommitted(target)) || await flush(target));
  }
  // Separate public civil time from the legacy v198 operational clock. Original
  // vendor entryAt is never a display fallback and remains an identity only.
  const trustedClock = () => env.B30BeijingClock;
  const finiteTime = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
  function queuePublic(entry) {
    pending.set(keyFor(entry.kind, entry.identity), { ...entry });
    void flush();
  }
  function resolvePublic(entry, allowLegacy = true) {
    if (!entry || entry.kind !== 'a') return null;
    if (finiteTime(entry.publicObservedAt)) return entry.publicObservedAt;
    const clock = trustedClock();
    if (!clock) return null;
    let capture = entry.receiptCapture;
    let basis = 'network-receipt';
    // Older releases saved first RECEIPT in local wall time, never a network
    // sample. Preserve that elapsed age when upgrading; explicitly mark the
    // conversion as estimated rather than pretending to know past true UTC.
    if ((!capture || capture.sessionId !== clock.capture?.()?.sessionId) && allowLegacy && !finiteTime(capture?.at)) {
      const networkNow = clock.now?.();
      const age = now() - entry.firstObservedAt;
      if (!finiteTime(networkNow) || !Number.isFinite(age) || age < 0 || age > 15 * 60000) return null;
      entry.publicObservedAt = networkNow - age;
      entry.publicTimeBasis = 'legacy-receipt-estimated';
      entry.publicUncertaintyMs = null;
      queuePublic(entry);
      diag('legacy-receipt-time-estimated', { publicObservedAt: entry.publicObservedAt });
      return entry.publicObservedAt;
    }
    const resolved = clock.resolveCapture?.(capture);
    if (!finiteTime(resolved)) return null;
    const status = clock.status?.() || {};
    if (capture?.timeBasis === 'holdover' || status.status === 'holdover') basis = 'receipt-holdover';
    entry.publicObservedAt = resolved;
    entry.publicTimeBasis = basis;
    entry.publicUncertaintyMs = Number.isFinite(capture?.uncertaintyMs) ? capture.uncertaintyMs
      : Number.isFinite(status.uncertaintyMs) ? status.uncertaintyMs : null;
    queuePublic(entry);
    return resolved;
  }
  function arrivalEntry(candidate) {
    const identity = `${candidate?.visitKey || candidate?.key || candidate?.eventKey || ''}|${candidate?.zone || ''}`;
    const direct = entries.get(keyFor('a', identity));
    if (direct) return direct;
    return lookupSignature(candidate || {});
  }
  function publicArrival(candidate) {
    const entry = arrivalEntry(candidate);
    const clock = trustedClock();
    const at = resolvePublic(entry);
    const networkNow = clock?.now?.();
    let elapsedMs = finiteTime(at) && finiteTime(networkNow) ? Math.max(0, networkNow - at) : null;
    if (elapsedMs === null && entry) {
      const currentCapture = clock?.capture?.();
      if (currentCapture && entry.receiptCapture?.sessionId === currentCapture.sessionId) {
        elapsedMs = Math.max(0, currentCapture.monotonicMs - entry.receiptCapture.monotonicMs);
      } else elapsedMs = Math.max(0, now() - entry.firstObservedAt);
    }
    return { at, elapsedMs, basis: entry?.publicTimeBasis || 'uncalibrated',
      uncertaintyMs: entry?.publicUncertaintyMs ?? null,
      calibrated: finiteTime(at) && entry?.publicTimeBasis !== 'legacy-receipt-estimated' };
  }
  const updatePublicTimes = () => {
    for (const entry of entries.values()) {
      if (entry.kind === 'a' && now() - entry.firstObservedAt < 15 * 60000) resolvePublic(entry);
    }
  };
  trustedClock()?.subscribe?.(() => { void ready.then(updatePublicTimes); });
  void ready.then(updatePublicTimes);

  function observe(kind, candidate, timestamp, baseline, receiptCapture) {

    const identity = kind === 'a' ? `${candidate.visitKey || candidate.eventKey}|${candidate.zone || ''}` : candidate.eventKey;
    if (!identity || !Number.isFinite(timestamp)) return null;
    const key = keyFor(kind, identity);
    let previous = entries.get(key) || retired.get(key) || deleting.get(key);
    if (!previous && kind === 'a') {
      // Upgrade tuple identity without borrowing the age of another known recordId.
      previous=lookupSignature(candidate);
    }
    const e = {
      v: VERSION, kind, identity, signature: signature(candidate), recordId: candidate.recordId || previous?.recordId || '',
      firstObservedAt: previous?.firstObservedAt ?? timestamp,
      lastSeenAt: Math.max(previous?.lastSeenAt || 0, timestamp),
      basis: previous?.basis || (baseline ? 'snapshot-observed' : 'receipt'),
      ...(kind === 'a' ? {
        receiptCapture: previous?.receiptCapture || (!previous ? receiptCapture || trustedClock()?.capture?.() || null : null),
        publicObservedAt: previous?.publicObservedAt ?? null,
        publicTimeBasis: previous?.publicTimeBasis || 'uncalibrated',
        publicUncertaintyMs: previous?.publicUncertaintyMs ?? null,
      } : {}),
      deliverySettled: previous?.deliverySettled === true,
    };
    remember(key,e);resolvePublic(e);pending.set(key,e);trim();
    void flush();
    return { entry: e, previouslyObserved: Boolean(previous), key };
  }
  function annotateArrival(candidate, timestamp = now(), options = {}) {
    const observed = observe('a', candidate, timestamp, options.baseline === true, options.receiptCapture);
    if (!observed) return candidate;
    return { ...candidate, timingVersion: VERSION, operationalEntryAt: observed.entry.firstObservedAt,
      firstReceivedAt: observed.entry.firstObservedAt, timeBasis: observed.entry.basis,
      previouslyObserved: observed.previouslyObserved, deliverySettled: observed.entry.deliverySettled === true,
      sourceTimeDeltaMs: candidate.entryAt - timestamp };
  }
  function annotateDeparture(candidate, timestamp = now(), options = {}) {
    const observed = observe('d', candidate, timestamp, options.baseline === true);
    if (!observed) return candidate;
    return { ...candidate, timingVersion: VERSION, operationalDepartureAt: observed.entry.firstObservedAt,
      firstReceivedAt: observed.entry.firstObservedAt, timeBasis: observed.entry.basis,
      sourceTimeDeltaMs: candidate.departureAt - timestamp };
  }
  function settleArrival(candidate) {
    if (candidate?.timingVersion !== VERSION) return;
    const key = keyFor('a', `${candidate.visitKey || candidate.eventKey}|${candidate.zone || ''}`);
    const old = entries.get(key);
    if (!old) return;
    const entry = { ...old, deliverySettled: true, lastSeenAt: Math.max(old.lastSeenAt, now()) };
    remember(key,entry);pending.set(key,entry);
    void flush();
  }
  function arrivalTime(candidate) {
    return candidate?.timingVersion === VERSION && Number.isFinite(candidate.operationalEntryAt)
      ? candidate.operationalEntryAt : Number(candidate?.entryAt);
  }
  function departureTime(candidate) {
    return candidate?.timingVersion === VERSION && Number.isFinite(candidate.operationalDepartureAt)
      ? candidate.operationalDepartureAt : Number(candidate?.departureAt);
  }
  return Object.freeze({ ready, annotateArrival, annotateDeparture, arrivalTime, departureTime, publicArrival,
    ensureDurable: async candidate => {
      if (candidate?.timingVersion !== VERSION) return true;
      const target = keyFor('a', `${candidate.visitKey || candidate.eventKey}|${candidate.zone || ''}`);
      const ok = await flush(target);
      const entry = entries.get(target);
      // A retry after a failed cold read, or a second open tab, can reveal
      // that the original visit was already acknowledged or just a baseline.
      // Pass that stronger evidence to the reader before first delivery.
      if (entry?.deliverySettled) candidate.deliverySettled = true;
      if (entry && entry.firstObservedAt <= candidate.operationalEntryAt) {
        candidate.operationalEntryAt = entry.firstObservedAt;
        candidate.firstReceivedAt = entry.firstObservedAt;
        candidate.timeBasis = entry.basis;
      }
      return ok;
    },
    hasArrivalAck: candidate => candidate?.timingVersion===VERSION
      && entries.get(keyFor('a', `${candidate.visitKey || candidate.eventKey}|${candidate.zone || ''}`))?.deliverySettled===true,
    settleArrival,
    getState: () => ({ loaded, healthy, pending: pending.size, entries: entries.size }), flush });
});
