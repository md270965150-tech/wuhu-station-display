/* On-demand, read-only reconciliation of the selected local diagnostic events.
 * No network, live UI, scheduler, storage hooks, raw payload export or play commands. */
(() => {
  'use strict';
  const MAX_EVENTS=200000, MAX_KEYS=20000, MAX_ROWS=5000, MAX_WINDOWS=40, MIN_GAP=30000, MAX_WAIT=15*60000;
  const names={
    started:'有软件开播',skip:'规则跳过',replaced:'首播前旧任务被替换',left:'已记录离场，未见首播',ended:'任务已终止，未见首播',
    pending:'已入队，截点未见首播',pre:'有入场证据，未见入队',unknown:'证据不足或冲突，不能定性'};
  const reasons={
    'ignored-plate-prefix':'非本站车牌前缀','ignored-zone':'该区播报次数为零','disabled':'播报已关闭','paused':'暂停播报',
    'disabled-seen':'当时播报关闭或暂停','baseline-only':'重连快照仅作初始清单','below-page-threshold':'A区低于播报页数门槛','above-page-limit':'B区超过播报页数上限','no-zone-vehicles':'该区无可播车辆','cancelled-departure':'受理前已离场','invalid':'候选数据无效','queue-full':'语音队列已满','awaiting-page-count':'等候页数确认','tts-error':'语音服务报错','ignored-non-sse-source':'不是实时车流来源',
    'duplicate':'命中去重','seen':'此前已见同一入场事件','not-fresh':'非新到车辆','page-threshold':'A区低于页数门槛','page-limit':'B区超过页数上限',
    'ignored-page-threshold':'页数门槛','ignored-min-pages':'A区页数低于门槛','ignored-max-pages':'B区页数超过门槛',
    'ignored-screen-disabled':'屏显关闭','ignored-paused':'播报暂停','ignored-disabled':'播报关闭',
    'superseded':'同牌新任务替换旧任务','departure':'离场','departed':'已离场','departure-before-acceptance':'受理前离场',
    'expired':'任务到期','delivery-lifetime-expired':'投递到期','recovery-not-present':'恢复时已不在场',
    'cancelled':'任务取消','failed':'任务失败','ack-cancelled':'投递取消','completed':'收到软件完成记录',
    'parse-failed':'报文无法解析','invalid-row':'报文字段无效','empty-data':'空报文','single-car-with-list':'单车报文含快照字段',
    'outside-temporal-window':'超出有效时段','observed-visit-expired':'已超过在场有效时段'};
  const reason=k=>Object.hasOwn(reasons,k)?reasons[k]:'其他（详见原始事件）';
  const key=s=>typeof s==='string'&&s.length>0&&s.length<=256?s:'';
  const plate=s=>typeof s==='string'&&/^[\u3400-\u9fffA-Z0-9·•.\- ]{2,12}$/u.test(s)?s:'车牌未记录';
  const stamp=n=>Number.isFinite(n)?new Date(n+28800000).toISOString().replace('T',' ').slice(0,19):'—';
  const sec=n=>(n/1000).toFixed(1)+' 秒';
  const first=(a,b)=>a==null?b:Math.min(a,b); const last=(a,b)=>a==null?b:Math.max(a,b);
  const zone=s=>s==='A'||s==='B'?s:'?';
  const validAt=x=>Number.isSafeInteger(x)&&x>=946684800000&&x<=4102444800000;
  const recognizedStart=e=>e.stage==='playback-first-start'||(e.stage==='playback'||e.stage==='playback-event-received')&&e.status==='started';
  const POLICY=new Set(['duplicate','disabled','disabled-seen','paused','page-threshold','baseline-only','below-page-threshold','above-page-limit','no-zone-vehicles']);
  const rawSkip=s=>POLICY.has(s)||/^ignored-/.test(s);
  const PAGE=new Set(['above-page-limit','below-page-threshold','page-threshold','page-limit','ignored-page-threshold','ignored-max-pages','ignored-min-pages']);
  function addEvidence(x,e){
    const st=e.stage,k=e.status,a=key(e.attemptId)||key(e.playbackId);
    if(st==='queued'){
      x.enqueued=first(x.enqueued,e.at);
      if(e.reason==='late-admission-recovered')x.lateAdmission=true;
    }
    if(st==='preparation-start')x.prepare=first(x.prepare,e.at);
    // firstReceivedAt may be an earlier snapshot, not this dispatch's receipt.
    if(st==='playback-first-start'&&validAt(e.firstStartedAt)){
      const receipt=validAt(e.receivedAt)?e.receivedAt:e.firstReceivedAt;
      if(validAt(receipt)&&e.firstStartedAt>=receipt&&e.firstStartedAt<=e.at){
        if(!x.timing||x.timing.start>e.firstStartedAt)x.timing={receipt,start:e.firstStartedAt};
      }else if(validAt(receipt))x.inconsistentTiming=true;
    }
    if(st==='fallback-selection'&&k==='token-fallback')x.naturalFailed=true;
    if(st==='playback'&&k==='started'&&e.audioMode==='local-segments')x.local=true;
    if(st==='system-engine-event'&&k==='start')x.system=true;
    if(st==='audio-permit'&&k==='granted'&&a)(x.grants??=new Set()).add(a);
    if(st==='permit-retracted'&&a)(x.revoked??=new Set()).add(a);
    if(st==='offscreen-lifecycle'&&k==='playback-uncertain'||String(e.reason||'').includes('[offscreen-playback-uncertain]'))x.unconfirmed=true;
    if(st==='voice-storage'&&['timeout-queued','timeout-running'].includes(k)||
      /^(preparation-|delivery-|system-engine-|native-|fallback-)/.test(st)&&/timeout|timed out|超时/i.test([k,e.reason,e.error].join(' ')))x.timeout=true;
    if(st==='campaign-terminal'){
      if(k==='completed')x.completed=true;
      if(e.firstStartedAt>0||e.roundsCompleted>0)x.indirect=true;
    }
  }
  function detail(x,latest) {
    const result=[];
    const unresolved=x.status==='pending'||x.status==='pre';
    if(x.status==='started'&&x.completed)result.push('complete');
    if(x.status==='skip'&&PAGE.has(x.skip||x.filter))result.push('gate');
    if(x.status==='ended'&&PAGE.has(x.terminal))result.push('gateLater');
    if(x.status==='left')result.push('departure');
    if(x.naturalFailed)result.push('naturalFailed');
    if(x.local)result.push('local');
    if(x.system)result.push('system');
    if(x.lateAdmission)result.push('lateAdmission');
    if(x.timeout||x.deliveryEnd==='delivery-lifetime-expired')result.push('timeout');
    const grant=x.grants&&[...x.grants].some(k=>!x.revoked?.has(k));
    if(x.unconfirmed||grant&&x.started==null)result.push('uncertain');
    if(x.status==='unknown'||unresolved)result.push('incomplete');
    // Keep a suspected gap separate from a proven cancellation/skip. A
    // still-waiting queue and a truncated log can produce the same pattern.
    if(!x.conflict&&(unresolved&&latest-x.last>=90000||x.deliveryEnd==='delivery-lifetime-expired'&&x.accepted==null&&x.started==null))result.push('gap');
    return result;
  }
  const labels={complete:'软件已开播且任务完成',gate:'受理时页数限制',gateLater:'入队后页数停派',departure:'离场时未见完整首播凭据',
    naturalFailed:'整句自然语音失败转兜底',local:'本地拼接开播',system:'系统语音启动',lateAdmission:'入队晚写恢复',
    timeout:'任务有超时或投递到期',uncertain:'许可或播放器结果曾未确认',incomplete:'缺少结局或证据冲突',gap:'疑似投递或任务断档，需核对'};
  const closedStatus=s=>['departure-before-acceptance','cancelled-departure','delivery-lifetime-expired','recovery-not-present','cancelled','expired','invalid','superseded'].includes(s);
  function run(data={}){
    const es=Array.isArray(data.events)?data.events:[], hh=data.health||{},rawRange=data.range||{};
    const day=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)?Date.parse(v+'T00:00:00+08:00'):NaN;
    const lo=day(rawRange.from),end=day(rawRange.to),exportAt=Date.parse(data.generatedAt),hi=Math.min(Number.isFinite(end)?end+86400000-1:Infinity,Number.isFinite(exportAt)?exportAt:Infinity);
    const ok=e=>e&&validAt(e.at)&&(!Number.isFinite(lo)||e.at>=lo)&&e.at<=hi;
    const m=new Map(),frames=new Map(),owners=new Map(),visits=new Map(),starts=new Map();
    let earliest=null,latest=null,unkeyed=0,orphanStarts=0,outside=0,bounded=es.length>MAX_EVENTS,seenEvents=0;
    const begin=Math.max(0,es.length-MAX_EVENTS);
    function put(map,k,v){if(!k)return; if(!map.has(k)&&map.size>=MAX_KEYS){bounded=true;return;}map.set(k,v);}
    function assign(map,k,v){if(k)put(map,k,map.has(k)&&map.get(k)!==v?null:v);}
    const visit=(e)=>key(e.visitKey)&&zone(e.zone)!=='?'?e.visitKey+'|'+e.zone:'';
    const newItem=(e)=>({key:e.eventKey,when:e.at,last:e.at,plate:plate(e.plate),zone:zone(e.zone),fresh:false});
    for(let i=begin;i<es.length;i++){
      const e=es[i];if(!ok(e)){outside++;continue;}earliest=first(earliest,e.at);latest=last(latest,e.at);seenEvents++;
      const f=key(e.frameId);if(e.stage==='sse-received'&&e.eventType==='carin'&&f)put(frames,f,frames.get(f)||{at:e.at});
      if(!['seen-fresh','sse-filter'].includes(e.stage)||!['carin','arrival','car-in'].includes(e.eventType)||!key(e.eventKey)||e.eventKey.startsWith('departure|')){
        if(e.stage==='seen-fresh'&&!key(e.eventKey))unkeyed++;
        continue;
      }
      let x=m.get(e.eventKey);if(!x){x=newItem(e);put(m,e.eventKey,x);if(!m.has(e.eventKey))continue;}
      if((x.zone!=='?'&&zone(e.zone)!=='?'&&zone(e.zone)!==x.zone)||
        (x.plate!=='车牌未记录'&&plate(e.plate)!=='车牌未记录'&&x.plate!==plate(e.plate)))x.conflict=true;
      x.when=first(x.when,e.at);x.last=last(x.last,e.at);
      if(e.stage==='seen-fresh'&&e.fresh!==false)x.fresh=true;
      if(e.stage==='sse-filter'&&typeof e.reason==='string'){
        if(!x.filter)x.filter=e.reason;
        if(/^conflicting[-_]identity$/.test(e.reason))x.conflict=true;
      }
      assign(visits,visit(e),x.key);
    }
    // Map each task to an exact arrival before processing rows that omit eventKey.
    // Null denotes contradictory identifiers: do not guess by plate, timestamp or ordering.
    for(let i=begin;i<es.length;i++){const e=es[i];if(!ok(e))continue;
      if(m.has(e.eventKey)&&key(e.logId))assign(owners,e.logId,e.eventKey);
      const f=frames.get(e.frameId);if(f&&m.has(e.eventKey))f.linked=true;
      if(f&&e.stage==='sse-filter'&&!f.filtered)f.filtered=e.reason||'invalid-row';
    }
    const orphanAdmissions=new Set();
    for(let i=begin;i<es.length;i++){
      const e=es[i];if(!ok(e))continue;
      const depart=e.stage==='sse-departure';
      const direct=m.get(e.eventKey);const l=key(e.logId),mapped=l&&owners.get(l);
      let x=direct||m.get(mapped);
      if(!x&&depart)x=m.get(visits.get(visit(e)));
      if(e.stage==='manager-admission'&&!x&&key(e.eventKey)&&orphanAdmissions.size<MAX_KEYS)orphanAdmissions.add(e.eventKey);
      if(x&&(l&&owners.has(l)&&(mapped===null||(direct&&mapped!==direct.key)))){x.conflict=true;continue;}
      const st=recognizedStart(e);if(!x){if(st&&e.stage==='playback-first-start'){orphanStarts++;put(starts,key(e.playbackId)||('at:'+e.at),e.at);}continue;}
      // A log id is a fallback only when the visit id is missing. Never let
      // it override an explicit contradictory id, zone, plate or chronology.
      if(!depart && ((mapped && key(e.eventKey) && mapped!==e.eventKey)
        || (x.zone!=='?' && zone(e.zone)!=='?' && x.zone!==e.zone)
        || (x.plate!=='车牌未记录' && plate(e.plate)!=='车牌未记录' && x.plate!==e.plate)
        || (st && (e.at<x.when-1000 || validAt(e.firstStartedAt)&&e.firstStartedAt<x.when-1000
          || validAt(e.sourceAt)&&e.sourceAt<x.when-1000)))) {
        x.conflict=true;
        if(st)orphanStarts++;
        continue;
      }
      x.last=last(x.last,e.at);
      if(depart){if(e.at>=x.when)x.left=first(x.left,e.at);continue;}
      addEvidence(x,e);
      if(e.stage==='manager-received')x.manager=first(x.manager,e.at);
      if(e.stage==='manager-admission'&&(e.allowed===true||e.status==='accepted'||e.reason==='accepted')||e.stage==='queued')x.accepted=first(x.accepted,e.at);
      if(e.stage==='manager-admission'&&e.allowed!==true&&e.status!=='accepted'){
        const r=e.reason||e.status||'';if(rawSkip(r)){x.skip=r;x.skipAt=first(x.skipAt,e.at);}else if(closedStatus(r)){x.deliveryEnd=r;x.deliveryEndAt=first(x.deliveryEndAt,e.at);}else if(r){x.reject=r;x.rejectAt=first(x.rejectAt,e.at);}
      }
      if(e.stage==='delivery-terminal'){
        const r=String(e.reason||'').replace(/^ack-/,'');
        if(r==='accepted')x.accepted=first(x.accepted,e.at);
        else if(rawSkip(r)){x.skip=r;x.skipAt=first(x.skipAt,e.at);}
        else if(closedStatus(r)){x.deliveryEnd=r;x.deliveryEndAt=first(x.deliveryEndAt,e.at);}
      }
      if(st){
        const source=e.stage==='playback-first-start'?e.firstStartedAt:e.stage==='playback-event-received'?e.sourceAt:null;
        const at=validAt(source)&&source<=e.at&&source>=x.when?source:e.at;
        x.started=first(x.started,at);
        const sk=key(e.playbackId)||x.key+'|'+(Number.isSafeInteger(e.round)?e.round:1);put(starts,sk,first(starts.get(sk),at));
      }
      if(e.stage==='campaign-terminal'||e.stage==='cancel'){x.terminal=e.reason||e.status||'unknown';x.endAt=first(x.endAt,e.at);}
      if(e.stage==='delivery-retry')x.deliveryRetries=(x.deliveryRetries||0)+1;
      if(e.stage==='voice-storage'&&['timeout-queued','timeout-running'].includes(e.status))x.io=true;
      if(e.stage==='permit'&&e.reason==='authorization-storage-failed')x.auth=true;
      if(['preparation-end','preparation-retry','offscreen-lifecycle'].includes(e.stage)&&/\[offscreen-|offscreen-control/.test(String(e.reason||'')))x.player=true;
    }
    const counts=Object.fromEntries(Object.keys(names).map(k=>[k,0])),rows=[],waits=[];
    let accepted=0,slowIn=0;
    const breakdown=Object.fromEntries(Object.keys(labels).map(k=>[k,0]));
    for(const x of m.values()){
      if(x.accepted!=null)accepted++;
      if(x.accepted!=null&&x.accepted-x.when>=10000)slowIn++;
      let status='unknown';
      if(x.conflict)status='unknown';
      else if(x.started!=null)status='started';
      else if(x.terminal==='superseded'||x.deliveryEnd==='superseded')status='replaced';
      else if(x.terminal==='completed'||x.indirect)status='unknown';
      else if(x.terminal==='departure'||['departure-before-acceptance','cancelled-departure'].includes(x.deliveryEnd))status='left';
      else if(x.accepted==null&&(x.skip||(!x.fresh&&x.filter)))status='skip';
      else if(x.terminal&&(x.left==null||x.endAt<=x.left))status='ended';
      else if(x.left!=null)status='left';
      else if(x.terminal||x.deliveryEnd)status='ended';
      else if(x.accepted!=null)status='pending';
      else if(x.reject&&!rawSkip(x.reject)&&!['awaiting-page-count','queue-full','tts-error'].includes(x.reject))status='unknown';
      else if(x.fresh)status='pre';
      counts[status]++;x.status=status;
      x.details=detail(x,latest);for(const k of x.details)breakdown[k]++;
      if(!['skip','unknown'].includes(status)&&x.fresh){
        // Bound an unresolved visit; do not propagate one missing ending through a whole service day.
        const t=Math.min(x.when+MAX_WAIT,latest,...[x.started,x.endAt,x.deliveryEndAt,x.left].filter(Number.isFinite));
        if(t>x.when)waits.push([x.when,t]);
      }
      rows.push(x);
    }
    waits.sort((a,b)=>a[0]-b[0]);const unions=[];
    for(const x of waits){const q=unions.at(-1);if(q&&q[1]>=x[0])q[1]=Math.max(q[1],x[1]);else unions.push([...x]);}
    const ticks=[...new Set(starts.values())].sort((a,b)=>a-b);const gaps=[];let t=0;
    for(const [l,r] of unions){while(t<ticks.length&&ticks[t]<=l)t++;let a=l;while(t<ticks.length&&ticks[t]<r){if(ticks[t]-a>=MIN_GAP)gaps.push([a,ticks[t]]);a=ticks[t++];}if(r-a>=MIN_GAP)gaps.push([a,r]);}
    gaps.sort((a,b)=>(b[1]-b[0])-(a[1]-a[0]));
    const priority=x=>x.status==='started'&&x.accepted-x.when<10000&&x.started-x.when<10000&&!x.timeout&&!x.unconfirmed?2:x.status==='skip'?1:0;
    rows.sort((a,b)=>priority(a)-priority(b)||b.when-a.when);
    const missing=[...frames.values()].filter(f=>!f.linked), gapMessage=data.coverage?.complete===false||hh.completeCoverage!==true||bounded;
    const summary='本时段留有可按编号关联的入场 '+rows.length+' 条；'+accepted+' 条有入队凭据，'+counts.started+' 条有软件开播凭据，'+counts.skip+' 条按规则跳过。'+
      '未见首播的未决项：已入队 '+counts.pending+'、未见入队 '+counts.pre+'。以上是软件证据，不是现场漏播率。';
    const text=['B30 入场播报对账（本机留存事件；北京时间）',summary,'本报告先核对诊断事件。新版完整诊断包的文件末尾另列车辆台账对照；台账不等于独立现场传感器。',
      '日期：'+(Number.isFinite(lo)?stamp(lo).slice(0,10):'未指定')+' 至 '+(Number.isFinite(end)?stamp(end).slice(0,10):'未指定')+'；实际事件边界：'+stamp(earliest)+' — '+stamp(latest)+'。',
      (gapMessage?'覆盖有缺口或未获完整性保证':'仅覆盖本机成功写入的日志')+'；听不到不等于没有软件开播，有软件开播也不等于现场音箱出声。导出边界前后的结局不可推断；没有被插件收到/记录的上游车辆无法从此表识别。',
      '来源：收到可识别的实时入场报文 '+frames.size+' 帧，其中 '+missing.length+' 帧缺少可关联车辆（含 '+missing.filter(f=>f.filtered).length+' 帧有过滤原因）；一帧未必是一辆车。不把初始化/重连快照的存量车当新入场。',
      '另有 '+unkeyed+' 条源头记录缺少稳定编号、'+orphanAdmissions.size+' 个受理判定无同窗源记录、'+orphanStarts+' 条首播记录无同窗源记录；不按车牌或相近时刻猜配。'+(bounded?'为控制导出资源已触及计算上限，本表不是完整统计。':''),
      '分类：'+Object.entries(counts).map(([k,n])=>names[k]+' '+n).join('；')+'。入场到入队达到10秒的有 '+slowIn+' 条。','',
      '按趟线索（同一趟可有多个标签，不能相加）：',
      ...Object.entries(breakdown).map(([k,n])=>labels[k]+'：'+n+' 趟'),
      '“疑似断档”指投递到期仍无受理、或未决且后续日志至少 90 秒没有该趟新进展。仍在排队、日志淘汰、时钟跳变等也会出现相同现象，不能直接算漏播。',
      '整句失败以明确切换兜底为准，预取失败但正式播报成功不计入；许可不代表开播。分段仅列收到、入队、首次准备、开播四个时刻齐全且有序的车辆，准备阶段不等同联网合成。','',
      '有待播车辆但没有新软件开播记录的区间（≥30秒，按时长，最多 '+MAX_WINDOWS+' 段）',
      '仅从已识别的实时入场算到首次开播/离场/取消/日志末尾，单辆未决项最多回看15分钟。区间内可能仍在播上一句、日志也可能缺失，不作现场静音判定。'];
    if(!gaps.length)text.push('无达到阈值的已知区间；不代表全天无停顿。');
    for(const g of gaps.slice(0,MAX_WINDOWS))text.push(stamp(g[0])+' — '+stamp(g[1])+' ｜ '+sec(g[1]-g[0]));
    if(missing.length){text.push('','只有源头报文、没有关联入场记录（最多20帧）：');for(const f of missing.slice(-20))text.push(stamp(f.at)+' ｜ '+(f.filtered?reason(f.filtered):'没有车辆级结果；不能推断车牌或车数'));}
    text.push('','按趟明细（异常/慢入队优先；'+Math.min(MAX_ROWS,rows.length)+'/'+rows.length+'；非现场出声证明）',
      '首次识别 ｜ 车牌/区 ｜ 入队 ｜ 首次有软件开播凭据 ｜ 结论与线索');
    for(const x of rows.slice(0,MAX_ROWS)){
      const hint=[];if(x.skip&&!x.accepted)hint.push(reason(x.skip));else if(x.filter&&!x.fresh)hint.push(reason(x.filter));
      if(x.deliveryEnd)hint.push(reason(x.deliveryEnd));
      if(x.terminal&&x.terminal!=='completed')hint.push((x.started!=null?'首播后：':'')+reason(x.terminal));
      if(x.reject&&x.accepted==null)hint.push('管理判定未接受：'+reason(x.reject));
      if(x.left)hint.push('同趟离场记录 '+stamp(x.left));
      if(x.accepted!=null&&x.accepted>=x.when)hint.push('入队用时 '+sec(x.accepted-x.when));
      if(x.deliveryRetries)hint.push('投递重试 '+x.deliveryRetries+' 次');if(x.io)hint.push('本机任务存储超时');if(x.auth)hint.push('开播授权写入失败');if(x.player)hint.push('播放器状态确认异常');
      if(x.status==='pre'||x.status==='pending')hint.push('截至记录末尾，无最终漏播定论');if(x.conflict)hint.push('关联编号、车辆或时序冲突');
      if(x.inconsistentTiming)hint.push('记录时间倒序，无法可靠计算耗时');
      if(x.timing&&!x.conflict){
        const {receipt,start}=x.timing;
        hint.push('收车到软件首播 '+sec(start-receipt));
        if(receipt<=x.enqueued&&x.enqueued<=x.prepare&&x.prepare<=start){
          hint.push('受理 '+sec(x.enqueued-receipt)+' / 排队 '+sec(x.prepare-x.enqueued)+' / 准备到开播 '+sec(start-x.prepare));
        }
      }
      for(const k of x.details)hint.push(labels[k]);
      text.push(stamp(x.when)+' ｜ '+x.plate+' / '+x.zone+' ｜ '+stamp(x.accepted)+' ｜ '+stamp(x.started)+' ｜ '+names[x.status]+(hint.length?'；'+hint.join('；'):''));
    }
    return {counts,breakdown,total:rows.length,accepted,frames:frames.size,unlinkedFrames:missing.length,slowIn,windowCount:gaps.length,maxGapMs:gaps.length?gaps[0][1]-gaps[0][0]:0,bounded,summary,text:'\ufeff'+text.join('\r\n')};
  }
  globalThis.B30ArrivalAudit=Object.freeze({run});
})();
