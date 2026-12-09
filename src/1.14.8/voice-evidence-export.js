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
    busy:'前一次读取仍未结束；此次没有重复读取。',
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
  let pending=false;
  function collect(r){
    if(pending)return Promise.resolve(result(r,'busy'));
    pending=true;
    return new Promise(resolve=>{
      let done=false;
      const finish=v=>{if(!done){done=true;clearTimeout(timer);resolve(v);}};
      const timer=setTimeout(()=>finish(result(r,'timeout')),4300);
      try{chrome.runtime.sendNativeMessage(HOST,{action:'collectVoiceDiagnostics',protocol:1,...r},reply=>{
        pending=false;
        const failed=chrome.runtime.lastError;
        if(done)return;
        if(failed){finish(result(r,'unavailable'));return;}
        try{finish(validate(reply,r));}catch{finish(result(r,'invalid'));}
      });}catch{pending=false;finish(result(r,'unavailable'));}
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
        const important=/^(?:preparation-start|preparation-retry|playback-dispatch|cache-lookup|cache-selection|cache|voice-prefetch|native-send|native-complete|native-failed|native-late-response|audio-permit|fallback-selection|playback-first-start|campaign-terminal)$/.test(e.stage)
          || (e.stage==='offscreen-lifecycle' && (e.status==='confirmed-handoff'||e.status==='handoff-recheck'));
        if(important&&!(e.stage==='cache-lookup'&&e.status==='started')){
          if(/timeout|failed|retry|fallback|late-|unusable|error/i.test([e.stage,e.status,e.reason,e.error].join(' ')))g.flag=true;
          const row={};for(const k of ['at','stage','status','purpose','action','reason','error','round','requestId','operationId','linkedOperationId','playbackId','attemptId','elapsedMs','ioStage','openMs','rowMs','commitMs','queueWaitMs','operationMs','remainingBudgetMs','lateByMs','firstStartedAt','receivedAt'])if(e[k]!==undefined)row[k]=e[k];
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
  function appendix(data,local,summary){
    const timeline=index(data.events||[],local),c=timeline.coverage, filesRead=local.files.filter(f=>f.status==='ok'||f.status==='partial').length,limited=local.files.some(f=>f.truncated||f.status==='partial');
    const note='Windows 语音取证：'+local.note+' 已读取 '+filesRead+' 份日志，匹配到 '+c.matchedRequestIds+' 个相同请求号；'+c.windowsRowsWithoutRequestId+' 条无请求号。'+(limited?'部分日志受读取上限或故障影响。':'');
    return {timeline,note,summary:summary+'\n\n'+note+'\n单车分段见“播报时序.json”，Windows 来源、读取状态与阶段见“Windows语音记录.json”。'};
  }
  globalThis.B30VoiceEvidenceExport={collect,validate,range,index,appendix};
})();
