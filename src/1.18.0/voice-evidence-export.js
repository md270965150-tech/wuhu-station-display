/* Runs exclusively on the local diagnostic page at explicit operator export time. */
(() => {
  'use strict';
  const HOST='com.b30.voice_diagnostics',FILES=/^1\.7\.(?:7|9)\/(?:native-host|bridge-[AB])\.log(?:\.old)?$/,ID=/^[a-f0-9]{32}$/;
  const STAGES=new Set('complete upstream-clock-retry upstream-handshake-ok worker-start upstream-connect-retry-error upstream-connect-error upstream-config-error upstream-send-error receive-audio-error bridge-return-error native-busy local-health-error local-capability-error local-request-error native-deadline upstream-error bridge-read-error validation-error request-error fatal'.split(' '));
  const CODES=new Set('dns tls certificate cancelled timeout connect closed incomplete-turn empty-audio incomplete-audio size-limit protocol busy receive send websocket socket io'.split(' '));
  const int=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
  function range(from,to,now){
    const parse=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)?Date.parse(s+'T00:00:00+08:00'):NaN;
    const a=parse(from), b=parse(to);
    if(!Number.isFinite(a)||!Number.isFinite(b)||B30DiagnosticCore.day(a)!==from||B30DiagnosticCore.day(b)!==to||b>now||b<a||b-a>31*864e5)throw Error('请选择有效的日期范围（北京时间，最多 32 天）。');
    return {fromMs:a,toMs:Math.min(b+864e5-1,now)};
  }
  const notices={
    unavailable:'未能连接只读诊断助手。若尚未安装，请在现场同一 Windows 账户运行 Install_Voice_Diagnostics.cmd；这不表示语音服务中断。',
    timeout:'读取 Windows 记录超过导出等候时间；插件侧证据仍保留。',
    invalid:'助手返回格式或范围不符；未将它当作本机语音证据。',
    busy:'前次读取仍在进行或刚超时，请稍后再试。若反复出现，请重新打开诊断页；不会影响现场播报。',
    empty:'助手已响应，未在标准目录读到该时段可识别的事件；不能据此判断未合成。',
    captured:'已取得所选时段可用的 Windows 语音服务记录。部分旧服务错误无请求编号，不能按时间强配到某辆车。'
  };
  const result=(range,status,files=[])=>({schema:'B30-local-voice-evidence-v1',range,status,note:notices[status],files});
  function validate(b,r){
    if(b?.ok!==true||b.protocol!==1||b.service!=='B30VoiceDiagnostics'||b.fromMs!==r.fromMs||b.toMs!==r.toMs||!Array.isArray(b.files)||b.files.length!==12)throw Error('invalid');
    const seen=new Set(), files=[];
    for(const f of b.files){
      if(!FILES.test(f?.source)||seen.has(f.source)||!['ok','missing','unavailable','partial'].includes(f.status)||!Array.isArray(f.events)||f.events.length>320)throw Error('invalid');
      seen.add(f.source);
      const rows=[];
      for(const e of f.events){
        if(!int(e?.atMs,4102444800000)||e.atMs+999<r.fromMs||e.atMs>r.toMs||!STAGES.has(e.stage))throw Error('invalid');
        const v={atMs:e.atMs,stage:e.stage};
        if(e.zone==='A'||e.zone==='B')v.zone=e.zone;
        if(e.stage==='complete'&&ID.test(e.requestId))v.requestId=e.requestId;
        if(CODES.has(e.errorCode))v.errorCode=e.errorCode;
        for(const [k,max] of [['elapsedMs',99999999],['bytes',9999999],['httpStatus',599]])if(int(e[k],max))v[k]=e[k];
        rows.push(v);
      }
      files.push({source:f.source,status:f.status,truncated:f.truncated===true,omittedByLimit:int(f.omittedByLimit,1e9)?f.omittedByLimit:0,unclassifiedLines:int(f.unclassifiedLines,1e9)?f.unclassifiedLines:0,events:rows});
    }
    return {...result(r,files.some(f=>f.events.length)?'captured':'empty',files),timeBasis:'Windows 系统本地时间，原日志精确到秒；仅采固定文件末段。',...(int(b.collectedAtMs,4102444800000)?{collectedAtMs:b.collectedAtMs}:{})};
  }
  // Chrome may lose a callback if the optional helper is unresponsive.
  // Allow one bounded retry without letting a late reply release a newer lock.
  const outstanding=new Set();
  const tick=()=>globalThis.performance?.now?.()??Date.now();
  let pending=null,retryAfter=0;
  function collect(r){
    if(pending||outstanding.size>=2||tick()<retryAfter)return Promise.resolve(result(r,'busy'));
    const ticket={}; pending=ticket; outstanding.add(ticket);
    return new Promise(resolve=>{
      let done=false;
      const finish=v=>{if(!done){
        done=true;clearTimeout(timer);
        if(pending===ticket)pending=null;
        resolve(v);
      }};
      const timer=setTimeout(()=>{retryAfter=tick()+10000;finish(result(r,'timeout'));},4300);
      try{chrome.runtime.sendNativeMessage(HOST,{action:'collectVoiceDiagnostics',protocol:1,...r},reply=>{
        outstanding.delete(ticket);
        const failed=chrome.runtime.lastError;
        if(done)return;
        if(failed){finish(result(r,'unavailable'));return;}
        try{finish(validate(reply,r));}catch{finish(result(r,'invalid'));}
      });}catch{outstanding.delete(ticket);finish(result(r,'unavailable'));}
    });
  }
  // The index is supplemental, not fabricated history: exact IDs only, no best
  // guesses from plate or nearby times, no summation of overlapping spans.
  function index(events,local){
    const ids=new Map(),tasks=new Map(), reqs=new Map(), matched=new Set();
    const idKeys=['operationId','attemptId','playbackId','requestId'];
    for(const e of events){
      if(!e.logId)continue;
      for(const k of idKeys)if(e[k]){const key=k+':'+e[k], prior=ids.get(key);if(prior===undefined)ids.set(key,e.logId);else if(prior!==e.logId)ids.set(key,null);}
    }
    for(const e of events){
      const owners=new Set(idKeys.map(k=>e[k]&&ids.get(k+':'+e[k])).filter(Boolean));
      const logId=e.logId||(owners.size===1?[...owners][0]:null);
      if(logId){
        let g=tasks.get(logId);if(!g){g={logId,plate:e.plate||'',zone:e.zone||'',firstAt:e.at,lastAt:e.at,versions:new Set(),samples:[],sampleOmissions:0,flag:false};tasks.set(logId,g);}
        g.lastAt=Math.max(g.lastAt,e.at);if(e.extensionVersion)g.versions.add(e.extensionVersion);if(!g.plate&&e.plate)g.plate=e.plate;if(!g.zone&&e.zone)g.zone=e.zone;
        const important=/^(?:queued|admission-late-commit|voice-storage|preparation-start|preparation-retry|playback-dispatch|cache-lookup|cache-selection|cache|voice-prefetch|native-send|native-complete|native-failed|native-late-response|audio-permit|permit-retracted|fallback-selection|playback-first-start|campaign-terminal)$/.test(e.stage)
          || (e.stage==='offscreen-lifecycle' && (e.status==='confirmed-handoff'||e.status==='handoff-recheck'));
        if(important&&!(e.stage==='cache-lookup'&&e.status==='started')){
          if(/timeout|failed|retry|fallback|late-|unusable|error/i.test([e.stage,e.status,e.reason,e.error].join(' ')))g.flag=true;
          const row={};for(const k of ['at','stage','status','purpose','action','reason','error','round','requestId','operationId','linkedOperationId','playbackId','attemptId','elapsedMs','storageLane','operation','ioStage','openMs','rowMs','commitMs','cacheOrdinal','auditAtStart','auditActive','auditRunMs','readMs','writeMs','queueWaitMs','operationMs','remainingBudgetMs','lateByMs','firstStartedAt','firstReceivedAt','receivedAt'])if(e[k]!==undefined)row[k]=e[k];
          if(g.samples.length<60)g.samples.push(row);else{g.sampleOmissions++;g.samples[59]=row;}
        }
      }
      if(ID.test(e.requestId)){
        let q=reqs.get(e.requestId);if(!q){q={requestId:e.requestId,taskIds:new Set(),windows:[]};reqs.set(e.requestId,q);}
        if(logId)q.taskIds.add(logId);
      }
    }
    let noId=0, noPair=0;
    for(const f of local.files)for(const e of f.events){
      if(!e.requestId){noId++;continue;}
      const q=reqs.get(e.requestId);if(!q){noPair++;continue;}
      if(q.windows.length<12)q.windows.push({source:f.source,...e});matched.add(q.requestId);
    }
    const top=[...tasks.values()].sort((a,b)=>Number(b.flag)-Number(a.flag)||b.lastAt-a.lastAt).slice(0,150);
    const selected=[...reqs.values()].sort((a,b)=>Number(!!b.windows.length)-Number(!!a.windows.length)).slice(0,1200);
    return {schema:'B30-voice-timeline-v1',note:'只按同任务或请求编号关联。同号 Windows 行表示同一次请求；旧服务无号错误仅保留在 Windows 文件，不能按车牌猜。不同阶段可能并行，不相加。软件开播并非现场声音。窗口外、未记录或被截断的阶段均未知。',
      coverage:{tasksSeen:tasks.size,tasksShown:top.length,requestIdsSeen:reqs.size,requestIdsShown:selected.length,matchedRequestIds:matched.size,windowsRowsWithoutRequestId:noId,windowsRowsWithNoPluginMatch:noPair,nativeStatus:local.status},
      tasks:top.map(({flag,versions,...g})=>({...g,versions:[...versions]})), nativeRequests:selected.map(q=>({...q,taskIds:[...q.taskIds]}))};
  }
  // Run only on explicit export. Join by task ID, never by plate or by proximity.
  // Times are disjoint; cache/native spans can overlap them and are not added.
  function delayReport(events=[]){
    const rows=new Map(),allTimed=[],elapsed=[],waits=[],intake=[],after=[],unstarted={page:0,left:0,failed:0,other:0};
    const player={renewed:0,departed:0,uncertain:0,failedAfterGrant:0};
    const transport=[],storageWait=[],storageCommit=[];
    let paired=0,grace=0,retracted=0;
    const valid=v=>Number.isFinite(v)&&v>=0;
    let slow=0,queueDominant=0,verySlow=0,hits=0,misses=0,timeouts=0,starts=0,pageSkips=0,timingConflict=0,priorObservation=0;
    for(const e of events){
      if(!e||!Number.isFinite(e.at))continue;
      if (e.stage==='permit'&&e.allowed===true&&valid(e.operationMs)&&valid(e.queueWaitMs)) {
        storageWait.push(e.queueWaitMs);storageCommit.push(e.operationMs);
        if(e.phase==='covered')paired++;
      }
      if(e.stage==='audio-permit'&&e.status==='granted'&&valid(e.elapsedMs))transport.push(e.elapsedMs);
      if(e.stage==='permit-retracted'&&e.reason==='audio-clock-before-start')retracted++;
      if(e.stage==='audio-health'&&e.status==='clock-ready-after-grace')grace++;
      if(e.stage==='manager-admission'&&['above-page-limit','below-page-threshold'].includes(e.status))pageSkips++;
      if(e.stage==='offscreen-lifecycle'){
        if(e.status==='renewed-before-idle-expiry')player.renewed++;
        if(e.status==='departure-idle-confirmed')player.departed++;
        if(e.status==='playback-uncertain')player.uncertain++;
      }
      if(e.stage==='cache-lookup'&&e.purpose==='foreground'){
        if(e.status==='hit')hits++;else if(e.status==='miss')misses++;else if(e.status==='timeout')timeouts++;
      }
      if(!e.logId||!['queued','preparation-start','playback-dispatch','playback-first-start','campaign-terminal','audio-permit','playback','playback-event-received','system-engine-event'].includes(e.stage))continue;
      let row=rows.get(e.logId);if(!row)rows.set(e.logId,row={});
      if(e.stage==='playback'||e.stage==='playback-event-received'||e.stage==='system-engine-event'){
        if(e.status==='started'||e.status==='start')row.otherStart=true;
        continue;
      }
      if(e.stage==='audio-permit'){if(e.status==='granted')row.granted=true;continue;}
      if(e.stage==='campaign-terminal'){if(!row.end||row.end.at<e.at)row.end=e;continue;}
      if(!row[e.stage]||row[e.stage].at>e.at)row[e.stage]=e;
    }
    for(const r of rows.values()){
      const s=r['playback-first-start'],q=r.queued?.at,p=r['preparation-start']?.at,d=r['playback-dispatch']?.at;
      if(!s){
        if(q&&!r.otherStart&&!(r.end?.firstStartedAt>0||r.end?.roundsCompleted>0)){
          const reason=r.end?.reason;
          if(reason==='page-limit'||reason==='page-threshold')unstarted.page++;
          else if(reason==='departure')unstarted.left++;
          else if(reason==='failed'){unstarted.failed++;if(r.granted)player.failedAfterGrant++;}
          else unstarted.other++;
        }
        continue;
      }
      starts++;
      const t=s.receivedAt>0?s.receivedAt:s.firstReceivedAt,u=s.firstStartedAt;
      if(t>s.firstReceivedAt)priorObservation++;
      const direct=Number.isFinite(t)&&t>0&&Number.isFinite(u)&&u>0;
      if(direct&&(u<t||u>s.at+1000)){timingConflict++;continue;}
      const reported=Number.isFinite(s.elapsedMs)&&s.elapsedMs>=0;
      if(direct && reported && Math.abs(u-t-s.elapsedMs)>1){
        timingConflict++;continue;
      }
      if(reported)allTimed.push(s.elapsedMs);
      else if(direct)allTimed.push(u-t);
      if(!direct)continue;
      if(![t,q,p,d,u].every(Number.isFinite)||t>q||q>p||p>d||d>u)continue;
      elapsed.push(u-t);waits.push(p-q);intake.push(q-t);after.push(u-p);
      if(u-t>=10000){slow++;if(p-q>(u-t)/2)queueDominant++;}
      if(u-t>=30000)verySlow++;
    }
    function describe(a){
      if(!a.length)return null;
      a.sort((a,b)=>a-b);
      const q=f=>a[Math.ceil(a.length*f)-1];
      return {medianMs:q(.5),p95Ms:q(.95),p99Ms:q(.99),maxMs:a[a.length-1],meanMs:Math.round(a.reduce((s,n)=>s+n,0)/a.length)};
    }
    const result={starts,timed:allTimed.length,timedSlow:allTimed.filter(v=>v>=10000).length,timedVerySlow:allTimed.filter(v=>v>=30000).length,complete:elapsed.length,slow,verySlow,queueDominant,pageSkips,unstarted,player,elapsed:describe(elapsed),accept:describe(intake),queue:describe(waits),prepareAndStart:describe(after),foregroundCache:{hits,misses,timeouts}};
    const sec=v=>(v/1000).toFixed(2)+' 秒';
    const lines=['首播延迟分解（按任务编号，限保留明细）','首播记录 '+starts+' 条，完整且时间有序 '+elapsed.length+' 条。'];
    Object.assign(result,{timingConflict,priorObservation});
    if(timingConflict)lines.push('时间倒序或总耗时矛盾 '+timingConflict+' 条：保留在首播条数和原始事件中，不作为 0 秒样本。');
    if(priorObservation)lines.push('其中 '+priorObservation+' 条曾在更早快照中首次观测；分段从本次收到事件起算，不重复计入快照之前的时间。');
    if(allTimed.length){
      const v=result.allTimed=describe(allTimed);
      result.over60s=allTimed.filter(t=>t>60000).length;
      lines.push('全部可计时样本：平均 '+sec(v.meanMs)+'，中位 '+sec(v.medianMs)+'，P95 '+sec(v.p95Ms)+'，P99 '+sec(v.p99Ms)+'，最长 '+sec(v.maxMs)+'，超过 60 秒 '+result.over60s+' 条。分位数按升序向上取整。');
    }
    if(allTimed.length)lines.push('全部可计时首播 '+result.timed+' 条（不要求分段齐全），其中 ≥10 秒 '+result.timedSlow+' 条、≥30 秒 '+result.timedVerySlow+' 条。');
    if(elapsed.length){
      lines.push('下列分段只统计完整且有序的 '+elapsed.length+' 条。','收到事件到软件开播：中位 '+sec(result.elapsed.medianMs)+'，95% 分位 '+sec(result.elapsed.p95Ms)+'，最长 '+sec(result.elapsed.maxMs)+'。',
        '各段中位：受理 '+sec(result.accept.medianMs)+'、排队 '+sec(result.queue.medianMs)+'、准备至开播 '+sec(result.prepareAndStart.medianMs)+'。各段中位数不能相加。',
        '至少等 10 秒 '+slow+' 条，其中排队超过总等待一半 '+queueDominant+' 条；至少等 30 秒 '+verySlow+' 条。');
    }
    lines.push('另有受理时因页数规则未入队 '+pageSkips+' 条。','入队后未见首播凭据：页数限制 '+unstarted.page+'、离场 '+unstarted.left+'、失败 '+unstarted.failed+'、其他或窗口不全 '+unstarted.other+'。不是现场漏播数。',
      '前台缓存查询：命中 '+hits+'、未命中 '+misses+'、超时 '+timeouts+'。不含预取及迟到回执；缓存时间已在准备过程中，不另行累加。');
    lines.push('播放器：空闲换页 '+player.renewed+' 次，离场后确认播放器空闲 '+player.departed+' 次，状态未确认 '+player.uncertain+' 次（旧版也会计入部分离场取消）。');
    if(player.failedAfterGrant)lines.push('需复核：未见首播且失败的任务中，'+player.failedAfterGrant+' 条已有播放许可记录；许可不等于软件开播，不据此重播。');
    const handoff=result.handoff={permitReplies:transport.length,permitRoundTrip:describe(transport),
      measuredCommits:storageWait.length,storageQueue:describe(storageWait),commitStep:describe(storageCommit),
      covered:paired,clockReadyAfterGrace:grace,unstartedClockRetractions:retracted};
    if(elapsed.length)lines.push('分段 P95：收到至入队 '+sec(result.accept.p95Ms)+'，排队 '+sec(result.queue.p95Ms)+'，准备至开播 '+sec(result.prepareAndStart.p95Ms)+'。不可相加。');
    if(transport.length)lines.push('全部轮次：成功许可往返 '+transport.length+' 次，P95 '+handoff.permitRoundTrip.p95Ms+' 毫秒，包含后台处理时间。');
    if(storageWait.length)lines.push('有计时的许可 '+storageWait.length+' 次：写入前等待 P95 '+handoff.storageQueue.p95Ms+' 毫秒，提交步骤 P95 '+handoff.commitStep.p95Ms+' 毫秒，其中 '+paired+' 次已随其他检查点落盘。');
    if(grace||retracted)lines.push('首次唤醒延长观察后时钟恢复 '+grace+' 次；未安排音源且时钟未启动，安全撤回许可 '+retracted+' 次。均非漏播计数。');
    return {result,text:lines.join('\n')};
  }
  function appendix(data,local,summary){
    const timeline=index(data.events||[],local),c=timeline.coverage, filesRead=local.files.filter(f=>f.status==='ok'||f.status==='partial').length,limited=local.files.some(f=>f.truncated||f.status==='partial');
    const note='Windows 语音取证：'+local.note+' 已读取 '+filesRead+' 份日志，匹配到 '+c.matchedRequestIds+' 个相同请求号；'+c.windowsRowsWithoutRequestId+' 条无请求号。'+(limited?'部分日志受读取上限或故障影响。':'');
    const delays=delayReport(data.events||[]);timeline.firstPlayBreakdown=delays.result;
    return {timeline,note,summary:delays.text+'\n\n'+summary+'\n\n'+note+'\n单车分段见“播报时序.json”，Windows 来源、读取状态与阶段见“Windows语音记录.json”。'};
  }
  globalThis.B30VoiceEvidenceExport={collect,validate,range,index,appendix,delayReport};
})();
