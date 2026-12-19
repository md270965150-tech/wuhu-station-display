/* Diagnostics page only. Stream the cold range in bounded JSONL volumes;
 * retain only the fields needed for linking queue and playback evidence.
 * No extension messaging, audio, device access or new storage at export. */
(()=>{
  'use strict';
  const C=globalThis.B30DiagnosticCore, MAX_TASKS=36000, MAX_ROUNDS=90000;
  const sec=n=>Number.isFinite(n)?(n/1000).toFixed(2):'—';
  const stamp=n=>Number.isFinite(n)&&n>0?C.stamp(n).slice(5,23).replace('T',' '):'—';
  const quant=(a,q)=>a.length?a[Math.ceil(q*a.length)-1]:null;
  function tracker(){
    const tasks=new Map(),rounds=new Map(),late=new Set(),front=new Set(),native=new Set(),errors=new Set();
    const writeTimeouts=new Set(),writeLate=new Set(),deferred=new Set();
    let auditSeen=0,auditMeasured=0;
    let recent=0,archived=0,first=Infinity,last=-Infinity,limit=false,writes=0,coldTimeouts=0,identified=0;
    function firstValue(o,k,v){if(Number.isFinite(v)&&v>0&&(!o[k]||v<o[k]))o[k]=v;}
    function mark(set,id){if(!id)return;if(set.size<MAX_ROUNDS)set.add(id);else limit=true;}
    function inspect(e,old){
      if(old)archived++;else recent++;
      if(!Number.isFinite(e.at))return;
      first=Math.min(first,e.at);last=Math.max(last,e.at);
      const st=e.stage;
      if(st==='voice-storage'){
        if(['timeout-running','timeout-queued'].includes(e.status)){
          writes++;mark(writeTimeouts,e.operationId);
        }else if(e.status==='late-success')mark(writeLate,e.operationId);
      }
      if(st==='native-circuit-skipped')mark(deferred,e.requestId);
      if(st==='cache-lookup'&&e.purpose==='foreground'){
        if(e.status==='timeout'&&e.operationId&&!front.has(e.operationId)){
          mark(front,e.operationId);
          if(e.cacheOrdinal===1)coldTimeouts++;
          if(typeof e.auditAtStart==='boolean'&&typeof e.auditActive==='boolean'){
            auditMeasured++;
            if(e.auditAtStart||e.auditActive)auditSeen++;
          }
          if(Number.isInteger(e.cacheOrdinal))identified++;
        }
        if(e.status==='late-hit')mark(late,e.operationId);
      }
      if(st==='native-failed'&&e.requestId){
        mark(native,e.requestId);
        if(/\bHTTP(?:\/\d+(?:\.\d+)?)?\s*[:=]?\s*429\b/i.test(e.error||''))mark(errors,e.requestId);
      }
      if(e.playbackId&&(st==='round-open'||st==='playback')){
        let a=rounds.get(e.playbackId);
        if(!a){if(rounds.size>=MAX_ROUNDS){limit=true;return;}rounds.set(e.playbackId,a={});}
        if(st==='round-open'){a.n=e.round;firstValue(a,'ready',e.at);}
        else if(e.status==='started')firstValue(a,'start',e.at);
        else if(e.status==='ended')firstValue(a,'end',e.at);
      }
      if(!e.logId||!['queued','playback-first-start','campaign-terminal','preparation-start'].includes(st))return;
      let t=tasks.get(e.logId);
      if(!t){if(tasks.size>=MAX_TASKS){limit=true;return;}tasks.set(e.logId,t={});}
      if(st==='queued')firstValue(t,'q',e.at);
      if(st==='preparation-start'&&e.round===1)firstValue(t,'prepare',e.at);
      if(st==='playback-first-start'){
        if(!t.begin||e.at<t.begin){
          t.begin=e.at;t.start=e.firstStartedAt;t.id=e.playbackId;t.received=e.firstReceivedAt;
          t.elapsed=Number.isFinite(e.elapsedMs)&&e.elapsedMs>=0?e.elapsedMs:null;
          t.zone=['A','B'].includes(e.zone)?e.zone:'—';
        }
      }
      if(st==='campaign-terminal')t.stop=e.reason==='departure'?'已离场':e.status==='completed'?'有完成记录':'任务已终止';
    }
    function finish(){
      const intervals=[];
      for(const a of rounds.values())if(a.start&&a.start<a.end&&a.end-a.start<=120000&&a.n>=1)
        intervals.push(a);
      intervals.sort((a,b)=>a.start-b.start);
      const times=[],delayed=[],missing=[];
      let queue=0,paired=0,starts=0,waitingFirst=0,waitingRepeat=0,waitingPrep=0;
      for(const t of tasks.values()){
        if(t.q){queue++;if(t.begin)paired++;else missing.push(t);}
        if(!t.begin)continue;
        starts++;
        if(t.elapsed===null)continue;
        times.push(t.elapsed);
        if(t.elapsed>=10000)delayed.push(t);
      }
      times.sort((a,b)=>a-b);delayed.sort((a,b)=>b.elapsed-a.elapsed);
      let unclassified=0;
      for(const t of delayed){
        const prep=t.prepare||rounds.get(t.id)?.ready;
        const spans=t.received&&t.received<=t.q&&t.q<=prep&&prep<=t.start&&Math.abs(t.start-t.received-t.elapsed)<100;
        if(!spans){t.why='分段缺失或时刻冲突';unclassified++;continue;}
        t.admit=t.q-t.received;t.wait=prep-t.q;t.prep=t.start-prep;
        // Only count evidence overlapping the actual queue window. A missing
        // end/start or partial boundary is not proof of silence.
        let l=0,r=intervals.length,f=0,rep=0,prev=t.q,conflict=false;
        while(l<r){const m=(l+r)>>1;if(intervals[m].start<t.q-120000)l=m+1;else r=m;}
        for(let i=l;i<intervals.length&&intervals[i].start<prep;i++){
          const a=intervals[i],left=Math.max(t.q,a.start),right=Math.min(prep,a.end);
          if(right<=left)continue;
          if(prev>left){conflict=true;break;}
          prev=right;
          if(a.n===1)f+=right-left;else rep+=right-left;
        }
        t.otherFirst=f;t.otherRepeat=rep;
        if(conflict){t.why='播放区间冲突，需复核';unclassified++;continue;}
        if(f>t.elapsed/2){t.why='等待其他首播';waitingFirst++;}
        else if(rep>t.elapsed/2){t.why='等待复播结束';waitingRepeat++;}
        else if(t.prep>t.elapsed/2){t.why='准备至开播';waitingPrep++;}
        else {t.why=t.wait>t.elapsed/2?'排队为主，未细分':t.admit>t.elapsed/2?'受理为主':'多阶段等待';unclassified++;}
      }
      let lateHits=0;for(const id of front)if(late.has(id))lateHits++;
      let storedLate=0;for(const id of writeTimeouts)if(writeLate.has(id))storedLate++;
      const summary={recent,archived,firstAt:Number.isFinite(first)?first:null,lastAt:Number.isFinite(last)?last:null,
        queue,starts,paired,queuedWithoutStart:missing.length,startWithoutQueue:starts-paired,timed:times.length,
        medianMs:quant(times,.5),p95Ms:quant(times,.95),longestMs:quant(times,1),slow:delayed.length,
        waitingFirst,waitingRepeat,waitingPrep,other:unclassified,cacheTimeouts:front.size,lateHits,coldTimeouts,identified,
        nativeFailures:native.size,rateLimited:errors.size,circuitSkipped:deferred.size,storageTimeouts:writes,storedLate,auditMeasured,auditSeen,analysisLimited:limit,speakerVerified:false,complete:false};
      const lines=['时间范围：'+stamp(first)+' 至 '+stamp(last)+'（按已保留的事件，可能有缺口）。',
        '近期 '+recent+' 条，历史分卷 '+archived+' 条。下列统计合并两层，按任务编号关联。不是实体音箱录音。',
        '入队 '+queue+' 个，找到对应软件首播 '+paired+' 个；入队未匹配首播 '+missing.length+' 个；有首播但无同范围入队 '+(starts-paired)+' 个。',
        '首播 '+starts+' 个，可计时 '+times.length+' 个；中位 '+sec(summary.medianMs)+' 秒，95% 以内 '+sec(summary.p95Ms)+' 秒，最长 '+sec(summary.longestMs)+' 秒。',
        '至少 10 秒 '+delayed.length+' 个：等其他首播 '+waitingFirst+'、等复播结束 '+waitingRepeat+'、准备至开播 '+waitingPrep+'、其他或证据不足 '+unclassified+'。',
        '前台查缓存超时 '+front.size+' 次，其中迟到命中 '+lateHits+' 次；有查询次序的 '+identified+' 次，其中播放器首查 '+coldTimeouts+' 次。',
        ...(front.size?[auditMeasured?'有盘点状态的缓存超时 '+auditMeasured+' 次，其中开始或超时瞬间正盘点 '+auditSeen+' 次。时间重叠不证明因果。':'没有同步的盘点状态，无法判断当时是否在盘点缓存。']:[]),
        '有编号的自然语音失败请求 '+native.size+' 次，其中上游 429 限流 '+errors.size+' 次。另有 '+deferred.size+' 次新请求因服务暂缓而未发出。',
        '存储超时事件 '+writes+' 条，能以操作编号匹配到稍后成功的 '+storedLate+' 个。以上均非漏播数量。'];
      if(limit)lines.unshift('注意：对账索引到达内存保护上限，统计不全，请缩短日期范围。');
      lines.push('','未匹配不等于未播。先核对跨日、离场、断档和导出截点。仅在与其他完整播放区间的重叠超过总等待一半时判为等首播或等复播。',
        '慢播列表（最长在前，最多 300 条，单位秒）：','首次接收 ｜ 区 ｜ 总等待 ｜ 受理 ｜ 排队 ｜ 准备到开播 ｜ 主要阶段');
      for(const t of delayed.slice(0,300))lines.push([stamp(t.received),t.zone,sec(t.elapsed),sec(t.admit),sec(t.wait),sec(t.prep),t.why].join(' ｜ '));
      if(missing.length)lines.push('','入队未匹配首播的时间线索（最多 100 条）：',...missing.slice(0,100).map(t=>stamp(t.q)+' ｜ '+(t.stop||'暂无终止证据')));
      return {summary,lines};
    }
    return {inspect,finish};
  }
  async function collect(r,encode,progress){
    const data=r.data,state=data.health?.history,track=tracker(),pages=[],names=[];
    const cold=globalThis.B30DiagnosticStore?.history;
    let used=0,pending=[],error='',coverage={missing:0,corrupt:0};
    async function flush(){
      if(!pending.length)return;
      const file='历史明细/事件_'+String(pages.length+1).padStart(4,'0')+'.jsonl';
      function* chunks(){
        let text='';
        for(const row of pending){text+=JSON.stringify(row)+'\n';if(text.length>=65536){yield text;text='';}}
        if(text)yield text;
      }
      const payload=await encode(chunks());
      used+=payload.data.size;
      if(used>96*1024*1024||pages.length>=512)throw Error('历史分卷触及导出保护上限，请减少所选日期');
      for(const row of pending)track.inspect(row,true);
      pages.push([file,payload]);names.push({file,rows:pending.length});pending=[];
    }
    if(state){
      try{
        if(!cold||!(r.hotIds instanceof Set))throw Error('本次未取得分层索引，请使用新版自检页重试');
        coverage=await cold.scan(state,{...data.range,hotIds:r.hotIds,cutoff:r.cutoff},async rows=>{
          pending.push(...rows);if(pending.length>=4096)await flush();
        },progress);
        await flush();
      }catch(e){error=C.scrub(e?.message||e);pending=[];}
    }else if(!data.health||data.coverage?.stored==='unavailable')error='本次未读到历史索引';
    for(const e of data.events||[])track.inspect(e,false);
    const {summary,lines}=track.finish();
    Object.assign(summary,{coverage,volumes:names,error});
    if(coverage.missing||coverage.corrupt||error)lines.unshift('注意：历史分卷未完整读取。缺少 '+coverage.missing+' 个批组，损坏 '+coverage.corrupt+' 处。'+error);
    if(state?.lastLossAt)lines.unshift('最近归档容量缺口：'+stamp(state.lastLossAt)+'。累计跳过 '+state.skipped+' 条，超限移出 '+state.evicted+' 条，不等于本时段漏播。');
    if(state?.error)lines.unshift('历史整理曾报错：'+C.scrub(state.error)+'。仍可读取已提交的部分。');
    if(data.detailCoverage?.changedDuringRead||data.coverage?.changedDuringRead)lines.unshift('导出中仍有提交，不是静止快照。');
    lines.push('','近期明细在主 JSON 的 events 中；较早明细见“历史明细”目录（每行一条 JSON，分卷顺序不是严格时间顺序，请按 at 排序）。',
      '原《入场播报对账》《播报时序》和原汇总中的详细分段只按近期主明细计算。跨层以此表为准。升级前已淘汰、上游未送达、停机或暂存失败的记录无法补回。',
      '统计只在同一任务编号或操作编号内关联，不按车牌推测；慢播按首次接收至首次软件开播计算。');
    pages.push(['分层对账.txt','\ufeff'+lines.join('\r\n')]);
    return {summary,pages,preview:lines.slice(0,lines.findIndex(x=>x==='')).join('\n')};
  }
  globalThis.B30DiagnosticReview=Object.freeze({tracker,collect});
})();
