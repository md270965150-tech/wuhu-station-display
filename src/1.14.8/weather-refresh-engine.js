// MV3 worker only. Each provider has independent freshness, in-flight work and retry budget.
// The visible board supplies a low-frequency wakeup; a suspended worker does not forget its deadlines.
(() => {
  "use strict";
  const KEY = "b30WeatherRecoveryV141";
  const generation = globalThis.crypto?.randomUUID?.() || ("w-"+Math.random().toString(36).slice(2)+"-"+Math.random().toString(36).slice(2));
  const INTERVAL = 15*60000, RETRY = [30000,60000,120000];
  const SOURCES = ["core","air","aqi"];
  const names = {core:["temperature","humidity","wind","visibility"],air:["pm25","uv"],aqi:["aqi"]};
  const aliases = {humidity:"humidity", wind:"windSpeed", visibility:"visibilityMeters", pm25:"pm25", uv:"uvIndex"};
  const ranges = {visibilityMeters:[0,1e6],windSpeed:[0,150],humidity:[0,100],apparentTemperature:[-120,100],
    rain:[0,1000],snowfall:[0,1000],precipitation:[0,1000],high:[-90,60],low:[-90,60],pm25:[0,5000],uvIndex:[0,50]};
  const own = (o,k) => Object.prototype.hasOwnProperty.call(o || {},k);
  const minuteLimit = k => (k==="pm25"||k==="uvIndex") ? Number(B30_WEATHER_CONFIG.airMaxAgeMinutes || 60) : Number(B30_WEATHER_CONFIG.weatherMaxAgeMinutes || 45);
  const okNum = (k,v) => Number.isFinite(v) && v >= ranges[k][0] && v <= ranges[k][1];
  const freshField = (k,now) => { const v=obs[k]; return v && okNum(k,v.value) && weatherFreshAt(v.at,now,minuteLimit(k)) ? v : null; };
  const lanes = Object.fromEntries(SOURCES.map(s=>[s,{fails:0,dueAt:0,dueTick:0,waitingClock:false,pending:null,listeners:new Map(),live:new Set(),online:false}]));
  const epoch = ref => advanceWeatherReference(ref).now;
  let seeded, base=null, obs={}, seq=0, requestSeq=0, coreLive=false, writeQueue=Promise.resolve();

  async function seed() {
    if (!seeded) seeded=(async()=>{
      try {
        const keys = [KEY,WEATHER_CACHE_KEY,CN_AQI_KEY,WEATHER_HEALTH_KEY];
        const all = await chrome.storage.local.get(keys);
        const s=all[KEY], old=all[WEATHER_CACHE_KEY];
        base=validWeatherCore(old) ? old : null;
        cnAqiMemo = all[CN_AQI_KEY] || null;
        if (all[WEATHER_HEALTH_KEY] && typeof all[WEATHER_HEALTH_KEY]==="object")
          weatherHealth={...weatherHealth,...all[WEATHER_HEALTH_KEY]};
        for (const k of Object.keys(ranges)) {
          const air=k==="uvIndex"||k==="pm25";
          const t=k==="visibilityMeters"?"visibilityObservedAt":k+"ObservedAt";
          const oldAt=base?.[t] ?? (air?base?.airObservedAt:base?.observedAt);
          for(const record of [{value:base?.[k],at:oldAt},s?.obs?.[k]]) {
            if (record && okNum(k,record.value) && Number.isSafeInteger(record.at) && record.at>0 &&
                (!obs[k]||record.at>=obs[k].at)) obs[k]={value:record.value,at:record.at};
          }
        }
        for (const k of SOURCES) {
          const l=s?.lanes?.[k];
          if (Number.isSafeInteger(l?.dueAt)&&l.dueAt>0 && Number.isInteger(l.fails)&&l.fails>=0) {
            lanes[k].dueAt=l.dueAt; lanes[k].fails=Math.min(4,l.fails);
          }
        }
      } catch { /* A fresh network sample remains usable if extension storage fails. */ }
    })();
    return seeded;
  }
  function snapshot(now) {
    const fields = {}, air = lanes.air;
    for (const [key,tag,stamp,source] of [["pm25","pm25","pm25ObservedAt",air],["uvIndex","uvIndex","uvIndexObservedAt",air],
      ["visibilityMeters","visibility","visibilityObservedAt",lanes.core]]) {
      const item=freshField(key,now);
      fields[key]=item?.value??null; fields[stamp]=item?.at??null;
      fields[tag+"Cached"]=Boolean(item && !source.live.has(key));
    }
    fields.cityAir=B30ChinaAir.latest(now,cnAqiMemo,base);
    fields.cityAirCached=Boolean(fields.cityAir&&!lanes.aqi.live.has("aqi"));
    let weather=null, status="hidden";
    if (usableWeatherCache(base,now)) {
      weather={...base};
      // Do not lend the current observation time to a field retained from an earlier sample.
      for (const k of Object.keys(ranges)) {
        const item=freshField(k,now);
        const day=t=>Math.floor((t+8*3600000)/86400000);
        const usable=item && (!(k==="high"||k==="low")||day(item.at)===day(now));
        weather[k]=usable ? item.value : null;
        weather[k+"ObservedAt"]=usable ? item.at : null;
      }
      const stamps=[fields.pm25ObservedAt,fields.uvIndexObservedAt].filter(Number.isFinite);
      Object.assign(weather,fields,fields.cityAir||B30ChinaAir.empty,{
        // Conservative legacy timestamp for clients that only know one air field clock.
        airObservedAt:stamps.length?Math.min(...stamps):null, airFresh:stamps.length>0
      });
      status=coreLive&&weatherFreshAt(base.observedAt,now,minuteLimit("temperature"))?"live":"cached";
    }
    return {ok:Boolean(weather),status,weather,weatherHealthy:status==="live",weatherHealth:{...weatherHealth},
      wpFields:fields,wpGeneration:generation,wpRevision:seq,wpSnapshotAt:now,internetOnline:SOURCES.some(k=>lanes[k].online)};
  }
  // Snapshot synchronously; serialize small writes so a slower source cannot overwrite a newer cross-source merge.
  function persist(now) {
    if (!Number.isFinite(now)) return;
    const state={[KEY]:{obs:{...obs},lanes:Object.fromEntries(SOURCES.map(k=>[k,{fails:lanes[k].fails,dueAt:lanes[k].dueAt}]))}};
    const w=snapshot(now).weather;
    if (w) state[WEATHER_CACHE_KEY]=w;
    if (cnAqiMemo) state[CN_AQI_KEY]={...cnAqiMemo};
    writeQueue=writeQueue.then(()=>chrome.storage.local.set(state)).catch(()=>{});
  }
  function record(x) { try { void globalThis.B30WeatherDiagnostics?.record(x)?.catch?.(()=>{}); } catch {} }
  function errorWith(reason,extra={}) {return Object.assign(new Error(reason),{reason,...extra});}
  function checkAt(at,now,min) {
    if(!Number.isFinite(now))throw errorWith("clock");
    if(!Number.isFinite(at)||at<=0)throw errorWith("invalid");
    if(at>now+60000)throw errorWith("future",{at});
    if(now-at>min*60000)throw errorWith("stale",{at});
  }
  async function readSource(source) {
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),source==="aqi"?8000:6000);
    const url=source==="aqi"?B30ChinaAir.apiUrl:source==="air"?buildAirQualityUrl():buildWeatherUrl();
    try {
      const response=await fetch(url,{signal:controller.signal,cache:"no-store",credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"});
      lanes[source].online=true;
      if (!response.ok) {
        const seconds=Number(response.headers?.get?.("retry-after"));
        throw errorWith("http",{httpStatus:response.status,retryMs:Number.isFinite(seconds)&&seconds>0?Math.min(21600000,seconds*1000):0});
      }
      const raw=await response.text();
      if (source==="aqi") return raw;
      try { return JSON.parse(raw); } catch { throw errorWith("invalid"); }
    } catch(e) {
      if(e?.reason)throw e;
      throw errorWith(controller.signal.aborted||e?.name==="AbortError"?"timeout":"network");
    } finally {clearTimeout(timer);}
  }
  function acceptField(k,value,at,source,now) {
    if(!okNum(k,value))return false;
    if (freshField(k,now)&&obs[k].at>at)return false;
    obs[k]={value,at}; lanes[source].live.add(k); return true;
  }
  function apply(source,data,now) {
    const lane=lanes[source]; lane.live.clear();
    if(!Number.isFinite(now))throw errorWith("clock");
    if (source==="aqi") {
      const parsed=B30ChinaAir.inspect(data,now);
      if(!parsed.value) throw errorWith(parsed.reason,{at:parsed.at});
      const prior=B30ChinaAir.latest(now,cnAqiMemo,base);
      if(prior&&prior.chinaAqiObservedAt>parsed.at) throw errorWith("older",{at:parsed.at});
      cnAqiMemo={...parsed.value,checkedAt:now}; lane.live.add("aqi"); return {at:parsed.at,missing:[]};
    }
    const at=weatherTimestamp(data?.current?.time);
    checkAt(at,now,minuteLimit(source==="air"?"pm25":"temperature"));
    if(source==="air"){
      const missing=[], older=[];
      for(const [k,raw,max,tag] of [["pm25","pm2_5",5000,"pm25"],["uvIndex","uv_index",50,"uv"]]) {
        const val=weatherNumber(data?.current?.[raw],0,max);
        if(!acceptField(k,val,at,source,now)){missing.push(tag);if(Number.isFinite(val))older.push(tag);}
      }
      return {at,missing,reason:older.length?"older":"missing"};
    }
    const value=normalizeWeatherData(data,null,now);
    if (validWeatherCore(base)&&weatherFreshAt(base.observedAt,now,minuteLimit("temperature"))&&base.observedAt>at)
      throw errorWith("older",{at});
    for(const k of Object.keys(ranges)) if(k!=="uvIndex"&&k!=="pm25") acceptField(k,value[k],at,source,now);
    coreLive=!!validWeatherCore(value);
    if(coreLive){base=value;lane.live.add("temperature");}
    const missing=names.core.filter(k=>!lane.live.has(aliases[k]||k));
    return {at,missing,reason:coreLive?"missing":"invalid"};
  }
  function cachedFields(source,now) {
    return names[source].filter(tag=>{
      const key=aliases[tag]||tag;
      if(lanes[source].live.has(key))return false;
      if(tag==="aqi")return !!B30ChinaAir.latest(now,cnAqiMemo,base);
      if(tag==="temperature")return usableWeatherCache(base,now)&&weatherFreshAt(base.observedAt,now,minuteLimit("temperature"));
      return !!freshField(key,now);
    });
  }
  function waiting(source){
    const lane=lanes[source]; if(lane.waitingClock)return;
    lane.waitingClock=true;
    record({source,provider:source==="aqi"?"anhui":"open-meteo",status:"skip",reason:"awaitingClock",missingFields:names[source]});
  }
  async function attempt(source,ref) {
    const lane=lanes[source],start=performance.now(),id="w-"+String(Math.round(Number(ref.now)||0))+"-"+(++requestSeq);
    const meta={source,provider:source==="aqi"?"anhui":"open-meteo",requestId:id};
    let now=epoch(ref),at=null,missing=names[source],reason="fresh",retryMs=0,httpStatus,wasError=false;
    if(!Number.isFinite(now)){
      waiting(source);
      // A trusted reference may expire between sync() and this microtask. No HTTP
      // work started; the caller already receives the empty initial snapshot.
      lane.listeners.clear();return;
    }
    lane.waitingClock=false;
    record({...meta,status:"start",fields:names[source]});
    lane.online=false;
    try {
      const data=await readSource(source);
      now=epoch(ref);
      const outcome=apply(source,data,now);
      at=outcome.at;missing=outcome.missing;
      if(missing.length)reason=outcome.reason;
    } catch(e) {
      wasError=true; now=epoch(ref); lane.live.clear(); if(source==="core")coreLive=false;
      reason=e?.reason||"invalid";at=e?.at??null;httpStatus=e?.httpStatus;retryMs=e?.retryMs||0;
    }
    if(wasError && reason==="clock"){
      // The request was sent, but its observation cannot be qualified by an expired reference.
      // Recover on the next trusted sync rather than increasing upstream failure backoff.
      lane.waitingClock=true;
      record({...meta,status:"skip",reason:"clockAfterFetch",durationMs:Math.round(performance.now()-start),missingFields:missing});
    }else{
      const complete=missing.length===0;
      lane.fails=complete?0:Math.min(4,lane.fails+1);
      let delay=complete?INTERVAL:(RETRY[lane.fails-1]||INTERVAL);
      if(complete && Number.isFinite(at)) {
        const expiry=at+(source==="aqi"?B30ChinaAir.maxAgeMs:minuteLimit(source==="air"?"pm25":"visibilityMeters")*60000);
        delay=Math.min(delay,Math.max(RETRY[0],expiry-now+1));
      }
      delay=Math.max(delay,retryMs);
      lane.dueAt=Number.isFinite(now)?Math.round(now+delay):0;
      lane.dueTick=performance.now()+delay;
      if(source==="core")void saveWeatherHealth({healthy:coreLive,consecutiveFailures:coreLive?0:(weatherHealth.consecutiveFailures||0)+1,
        lastAttemptAt:ref.now,lastSuccessAt:coreLive?now:(weatherHealth.lastSuccessAt||base?.savedAt||0),observedAt:base?.observedAt||null,
        error:coreLive?"":reason,clockStatus:ref.clockStatus});
      const cacheFields=cachedFields(source,now);
      record({...meta,status:complete?"success":wasError||missing.length===names[source].length?"error":"partial",
        reason,durationMs:Math.round(performance.now()-start),observedAt:at,httpStatus,
        fields:names[source].filter(n=>!missing.includes(n)),missingFields:missing,cacheFields,cached:cacheFields.length>0,nextRetryMs:!complete?delay:undefined});
    }
    seq++; persist(now);
    const result=snapshot(now);
    for(const callback of lane.listeners.values()) { try{callback(source,result);}catch{} }
    lane.listeners.clear();
  }
  function due(lane,now) {
    // Current worker: monotonic deadlines even if wall time changes or verification temporarily fails.
    if (lane.dueTick>0) return performance.now()>=lane.dueTick;
    // Worker restarted: use only a verified current epoch. An implausible stored deadline never suppresses a refresh.
    return !Number.isFinite(now)||!Number.isFinite(lane.dueAt)||lane.dueAt<=now||lane.dueAt-now>21600000;
  }
  async function sync(requested=SOURCES,publish=null,id=null) {
    const [,ref]=await Promise.all([seed(),weatherReferenceTime()]);
    const initial=snapshot(epoch(ref)),active=new Map();
    for(const key of new Set(requested)) {
      if(!own(lanes,key))continue;
      const lane=lanes[key];
      if(!lane.pending && !Number.isFinite(epoch(ref))){
        // Never change a real network deadline or cached timestamp just because we have no clock.
        if(!(lane.dueTick>performance.now()))waiting(key);
        continue;
      }
      if(!lane.pending && !due(lane,epoch(ref))){lane.waitingClock=false;continue;}
      if(publish) lane.listeners.set(id||publish,publish);
      if(!lane.pending)lane.pending=Promise.resolve().then(()=>attempt(key,ref)).finally(()=>{lane.pending=null;});
      active.set(key,lane.pending);
    }
    const current=()=>snapshot(epoch(ref));
    const after=promises=>Promise.allSettled(promises).then(current);
    return {initial,current,complete:after(active.values()),when:key=>after(active.has(key)?[active.get(key)]:[])};
  }
  globalThis.B30WeatherRefresh=Object.freeze({sync});
})();
