(() => {
  'use strict';
  const $=id=>document.getElementById(id),today=B30DiagnosticCore.day(Date.now());$('from').value=$('to').value=today;
  function save(name,text,type) {const url=URL.createObjectURL(text instanceof Blob?text:new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}
  // The diagnostics page runs on the same 4 GB machine as the live board.
  // Never hold a formatted version of the full event array AND its UTF-8 copy.
  function* jsonChunks(data) {
    let buf='{',comma='';
    for(const [key,value] of Object.entries(data)){
      if(value===undefined)continue;
      buf+=comma+JSON.stringify(key)+':';comma=',';
      if(Array.isArray(value)){
        buf+='[';
        for(let i=0;i<value.length;i++){
          buf+=(i?',':'')+(JSON.stringify(value[i])??'null');
          if(buf.length>=65536){yield buf;buf='';}
        }
        buf+=']';
      }else buf+=JSON.stringify(value);
    }
    yield buf+'}';
  }
  const crcTable=Uint32Array.from({length:256},(_,v)=>{
    for(let i=0;i<8;i++)v=(v>>>1)^((v&1)?0xedb88320:0);
    return v;
  });
  function createEncoder(){
    const encode=new TextEncoder(),tick=()=>globalThis.performance?.now?.()??Date.now();
    const supported=typeof CompressionStream==='function'&&typeof Response==='function'&&typeof AbortController==='function';
    let failed=false;
    // Only the manual export page may pack. Keep the JSON/CRC pass interruptible;
    // its cost (including time spent yielding) must not consume the codec timeout.
    return async function encodePayload(chunks,main=false){
      const begin=tick();
      let n=0xffffffff,size=0,lastYield=begin;
      const raw=[];
      for(const text of chunks){
        const bytes=encode.encode(text);
        for(let j=0;j<bytes.length;j++)n=(n>>>8)^crcTable[(n^bytes[j])&255];
        size+=bytes.length;raw.push(new Blob([bytes]));
        if(tick()-lastYield>=35){
          await new Promise(resolve=>setTimeout(resolve,0));lastYield=tick();
        }
      }
      const checksum=(n^0xffffffff)>>>0;
      let data=new Blob(raw),method=0;
      raw.length=0;
      const ready=tick(),prepMs=Math.max(0,Math.round(ready-begin));
      let reason=size<98304?'小文件直存':!supported?'浏览器无原生压缩':failed&&!main?'前项压缩失败':'';
      // Older history pages may already have failed. The primary JSON still gets
      // one independent attempt; it usually accounts for >90% of a busy day's bytes.
      if(!reason){
        const controller=new AbortController();
        const limit=Math.min(45000,6000+Math.ceil(size/1048576)*550);
        try{
          let codec,wrapped=false;
          try{codec=new CompressionStream('deflate-raw');}
          catch{codec=new CompressionStream('deflate');wrapped=true;}
          const stream=data.stream().pipeThrough(codec,{signal:controller.signal});
          const packed=await timeLimit((async()=>{
            const blob=await new Response(stream).blob();
            if(!wrapped)return blob;
            // RFC 1950, native zlib stream without dictionary: ZIP stores
            // its raw DEFLATE body, excluding the header and Adler-32 trailer.
            const h=new Uint8Array(await blob.slice(0,2).arrayBuffer());
            if(blob.size<8||(h[0]&15)!==8||h[0]>>4>7||(h[1]&32)||((h[0]<<8)+h[1])%31)throw Error('codec');
            return blob.slice(2,-4);
          })(),limit);
          if(!packed.size)throw Error('codec');
          if(packed.size<size){method=8;data=packed;}else reason='压缩后未变小';
          if(main)failed=false;
        }catch(e){
          controller.abort();failed=true;reason=e?.message==='取证响应超时'?'压缩超时':'原生压缩不可用';
        }
      }
      return {data,checksum,size,method,reason,prepMs,packMs:Math.max(0,Math.round(tick()-ready))};
    };
  }
  function byteSize(n){return n<100000?Math.ceil(n/1000)+' KB':(n/1e6).toFixed(2)+' MB';}
  async function zip(files,encodePayload) {
    const now=new Date(Date.now()+28800000);
    const dosDate=((Math.max(1980,Math.min(2107,now.getUTCFullYear()))-1980)<<9)|((now.getUTCMonth()+1)<<5)|now.getUTCDate();
    const dosTime=(now.getUTCHours()<<11)|(now.getUTCMinutes()<<5)|(now.getUTCSeconds()>>1);
    const encode=new TextEncoder(),parts=[],central=[];let offset=0;
    for(const [name,payload] of files){
      const filename=encode.encode(name),chunks=typeof payload==='string'?[payload]:payload;
      const header=new Uint8Array(30+filename.length),h=new DataView(header.buffer);
      const {data,checksum,size,method}=payload?.data instanceof Blob?payload:await encodePayload(chunks);
      if(size+offset+header.length>0xffffffff)throw Error('记录过大，请分日期导出');
      parts.push(header,data);
      h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x0800,true);
      h.setUint16(8,method,true);h.setUint16(10,dosTime,true);h.setUint16(12,dosDate,true);
      h.setUint32(14,checksum,true);h.setUint32(18,data.size,true);h.setUint32(22,size,true);
      h.setUint16(26,filename.length,true);header.set(filename,30);
      const index=new Uint8Array(46+filename.length),v=new DataView(index.buffer);
      v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,0x0800,true);
      v.setUint16(10,method,true);v.setUint16(12,dosTime,true);v.setUint16(14,dosDate,true);
      v.setUint32(16,checksum,true);v.setUint32(20,data.size,true);v.setUint32(24,size,true);
      v.setUint16(28,filename.length,true);v.setUint32(42,offset,true);index.set(filename,46);
      central.push(index);offset+=header.length+data.size;
    }
    const length=central.reduce((n,v)=>n+v.length,0),end=new Uint8Array(22),v=new DataView(end.buffer);
    v.setUint32(0,0x06054b50,true);v.setUint16(8,files.length,true);v.setUint16(10,files.length,true);
    v.setUint32(12,length,true);v.setUint32(16,offset,true);
    return new Blob([...parts,...central,end],{type:'application/zip'});
  }
  const timeLimit=(promise,ms)=>{let id;return Promise.race([promise,new Promise((_,reject)=>{id=setTimeout(()=>reject(Error('取证响应超时')),ms);})]).finally(()=>clearTimeout(id));};
  const scrub=e=>B30DiagnosticCore.clean({error:String(e?.message||e)}).error;
  let fallbackRead=null;
  // If the worker itself fails to reply, an independent diagnostic page can
  // still export its click marker and a bounded read of the existing IDB. No
  // file upload, audio API, write probe, cache reset or automatic health run.
  async function pageFallback(markedAt,err){
    const C=B30DiagnosticCore,version=chrome.runtime.getManifest().version,from=markedAt-600000,reason=scrub(err);
    const out={schema:'B30-voice-incident-page-fallback-v1',version,operatorMarkedAt:markedAt,generatedAt:C.stamp(markedAt),timeSource:'device-clock-uncalibrated',timeZone:'Asia/Shanghai',window:{from:C.stamp(from),to:C.stamp(markedAt),fromMs:from,toMs:markedAt},workerResponseError:reason,speakerVerified:false,
      managerAtCapture:{ok:false,status:'unavailable'},audioOutputAtCapture:{ok:false,status:'unavailable',speakerVerified:false},coverage:{complete:false},events:[]};
    try{
      if(fallbackRead)throw Error('先前的只读日志请求仍未结束');
      const actual=(async()=>{
        if(typeof indexedDB?.databases!=='function'||!(await timeLimit(indexedDB.databases(),5000)).some(db=>db.name==='B30DiagnosticsV195'))throw Error('无法确认已有诊断库；未创建新数据库');
        return await B30DiagnosticStore.recentVoiceEvents(from,markedAt,192);
      })();
      fallbackRead=actual;actual.then(()=>{if(fallbackRead===actual)fallbackRead=null;},()=>{if(fallbackRead===actual)fallbackRead=null;});
      const r=await timeLimit(actual,2600);if(!Array.isArray(r?.events))throw Error('诊断库未返回可用记录');
      const inWindow=r.events.filter(e=>Number.isFinite(e?.at)&&e.at>=from&&e.at<=markedAt);
      out.events=inWindow.filter(e=>e.extensionVersion===version).slice(-192).map(e=>C.clean(e));
      out.coverage.otherOrUnversioned=inWindow.filter(e=>e.extensionVersion!==version).length;
      out.coverage.stored={ok:true,truncated:r.truncated===true||inWindow.length>192};
    }catch(e){out.coverage.stored={ok:false,error:scrub(e)};}
    return {ok:true,data:out,summary:'后台未返回完整快照：'+reason+'。本文件仅含点击时刻 '+out.generatedAt+'、可读到的本版本近期日志 '+out.events.length+' 条及缺口信息；不能据此断言播报已停或判断现场出声。'};
  }
  const E=B30VoiceEvidenceExport;
  // Traffic and native evidence retain their original device timestamps.
  // Weather is keyed to verified Beijing time. Do not silently shift either.
  async function evidenceClock(){
    const device=Date.now();
    try{
      const t=await timeLimit(chrome.runtime.sendMessage({type:'B30_DIAG_CLOCK'}),1500);
      if(t?.ok&&Number.isSafeInteger(t.epochMs)&&t.epochMs>1e12&&t.epochMs<5e12)return {beijing:t.epochMs,device};
    }catch{/* Never make offline export depend on a clock request. */}
    return {device,beijing:null};
  }
  async function readWeather(range) {
    try { return await timeLimit(B30WeatherDiagnostics.read(range.fromMs,range.toMs),6500); }
    catch { return {schema:'B30-weather-log-v1',...range,readStatus:'unavailable',events:[],coverage:{}}; }
  }
  async function showWeather() {
    const button=$('weather-refresh');if(button.disabled)return;button.disabled=true;
    try {
      const {beijing,device}=await evidenceClock();
      const toMs=beijing??device,w=await readWeather({fromMs:toMs-3*86400000,toMs});
      const clock=$('clock-evidence-note');
      if(clock)clock.textContent=beijing===null?'暂未取得联网校时。日期按本机时间换算至北京时间，请核对。'
        :Math.abs(beijing-device)>60000?'本机时间与联网北京时间相差约 '+Math.round(Math.abs(beijing-device)/60000)+' 分钟。车流和语音按设备记录，天气按联网时间；跨日请同时选取两个日期。'
        :'日期按北京时间显示。车流、播报和本机语音记录保留采集时刻。';
      const W=B30WeatherDiagnostics;
      $('weather-summary').textContent=w.readStatus==='unavailable'?'本机天气记录暂不可读。可以重试；这不表示天气服务失败。':W.overview(w.events);
      const excerpt=w.events.slice(-32).reverse();
      $('weather-caption').textContent='查看天气明细（最近 '+excerpt.length+' 条 / 共 '+w.events.length+' 条）';
      $('weather-history').replaceChildren(...excerpt.map(e=>{const li=document.createElement('li');li.textContent=W.stamp(e.at).slice(5)+' · '+(e.stage==='screen'?'画面':'后台')+' · '+W.describe(e);return li;}));
    } catch { $('weather-summary').textContent='本机天气记录暂不可读，原有语音诊断仍可使用。'; }
    finally {button.disabled=false;}
  }
  $('weather-refresh').addEventListener('click',showWeather);void showWeather();
  async function downloadBundle(stem,r,native,weather,ledger){
    const encodePayload=createEncoder(),a=E.appendix(r.data,native,r.summary);
    r.data.voiceEvidence={nativeStatus:native.status,timeline:'播报时序.json',windows:'Windows语音记录.json',summary:a.note};
    let extra;
    if(weather){
      try {extra=B30WeatherDiagnostics.evidence(weather);}catch{extra={summary:'天气记录未能整理；其他诊断保留。',file:{读取状态:'不可用',记录:[]}};}
      const name='天气更新记录.txt';r.data.weatherEvidence={readable:name,file:'天气更新记录.json',readStatus:weather.readStatus,events:weather.events.length};a.summary+='\n\n天气更新记录：'+extra.summary+'\n详见 '+name+'。';
    }
    let audit;
    if(weather){
      try {audit=B30ArrivalAudit.run(r.data);}catch{audit={summary:'入场播报对账未完成，不影响原始事件及其他诊断。',text:'入场播报对账不可用，请核对本包原始事件。'};}
      let ledgerText='车辆台账对照不可用；未记录不是未到场。';
      try {if(ledger&&globalThis.B30AuditLedger)ledgerText=B30AuditLedger.compare(ledger,r.data.events||[])||ledgerText;}catch{}
      audit.text+='\r\n\r\n'+ledgerText;
      r.data.arrivalAudit={file:'入场播报对账.txt',sourceCount:audit.total,softwareStartCount:audit.counts?.started,overlappingSignals:audit.breakdown,speakerVerified:false};
      a.summary+='\n\n入场播报对账：'+audit.summary+'详见《入场播报对账.txt》。';
    }
    const members=[[stem+'.json',jsonChunks(r.data)],[stem+'_汇总.txt',a.summary],['Windows语音记录.json',JSON.stringify(native,null,1)],['播报时序.json',jsonChunks(a.timeline)]];
    if(audit)members.push(['入场播报对账.txt','本表仅按主明细核对，历史分卷另见《分层对账》。不宜据此推算全天漏播。\r\n'+audit.text]);
    if(extra){
      const f=extra.file,rows=f.记录||[],text=['B30 天气更新记录（北京时间）','所选时段：'+(f.范围?.从||'未取得')+' 至 '+(f.范围?.至||'未取得'),'读取状态：'+(f.读取状态||'未取得')+'；共 '+rows.length+' 条。',f.说明||'', '', extra.summary,'','明细（从早到晚）：'];
      for(const row of rows)text.push(Object.entries(row).filter(([,v])=>v!==undefined&&(!Array.isArray(v)||v.length)).map(([k,v])=>k==='计划重试间隔毫秒'?'计划 '+B30WeatherDiagnostics.waitLabel(v)+'后重试':k==='耗时毫秒'?'耗时：'+B30WeatherDiagnostics.waitLabel(v):k+'：'+(Array.isArray(v)?v.join('、'):typeof v==='boolean'?(v?'是':'否'):v)).join(' ｜ '));
      members.push(['天气更新记录.txt','\ufeff'+text.join('\r\n')],['天气更新记录.json',jsonChunks(f)]);
    }
    if(weather){
      try{
        const review=await B30DiagnosticReview.collect(r,encodePayload,(n,total)=>{
          $('result').textContent='正在整理较早的明细 '+n+' / '+total+'，请不要关闭本页。';
        });
        r.data.historyReview={...review.summary,file:'分层对账.txt'};
        members.push(...review.pages);
        a.summary=review.preview+'\n\n以下时序及原对账仅统计近期主明细，跨层请看《分层对账》。\n'+a.summary;
      }catch(e){
        r.data.historyReview={error:scrub(e),complete:false};
        a.summary='分层对账未完成，仅保留近期主明细。'+scrub(e)+'\n'+a.summary;
      }
      members[1][1]=a.summary;
    }
    const area=weather?$('result'):$('incident-result');
    area.textContent='正在本机整理并压缩主明细，较大记录需要一些时间，请勿关闭本页。';
    const main=await encodePayload(members[0][1],true);
    members[0][1]=main;
    const info='主明细 '+byteSize(main.size)+' → '+byteSize(main.data.size)+'（'+
      (main.method===8?'DEFLATE 压缩':'原样保存：'+main.reason)+'），整理 '+main.prepMs+' 毫秒，压缩阶段 '+main.packMs+' 毫秒。';
    members[1][1]=a.summary+'\n\n本机打包记录：'+info+'压缩不改变留存时段或明细内容。';
    const bundle=await zip(members,encodePayload);
    save(stem+'.zip',bundle,'application/zip');
    a.summary='ZIP '+byteSize(bundle.size)+' · '+info+'\n'+a.summary;
    return a;
  }
  async function fullFallback(from,to,err) {
    let hotIds,cutoff;
    const out={schema:'B30-day-page-fallback-v1',version:chrome.runtime.getManifest().version,range:{from,to},generatedAt:B30DiagnosticCore.stamp(Date.now()),events:[],coverage:{complete:false,workerError:scrub(err),stored:'unavailable'},speakerVerified:false};
    // Large retained days can exceed the message-size limit between the worker
    // and this page. Read the existing store locally; never create a DB or run TTS.
    try{
      if(typeof indexedDB.databases!=='function'||!(await timeLimit(indexedDB.databases(),5000)).some(x=>x.name==='B30DiagnosticsV195'))throw Error('未确认已有诊断库');
      const r=await timeLimit(B30DiagnosticStore.snapshot(from,to),26000);out.events=r.events.map(B30DiagnosticCore.forArchive);out.health=r.health;hotIds=r.hotIds;cutoff=r.cutoff;out.coverage.stored='available';out.coverage.changedDuringRead=!!r.changedDuringRead;
    }catch(e){out.coverage.readError=scrub(e);}
    const lines=['后台常规导出未完成，已保存可取得的数据。已有本地事件 '+out.events.length+' 条；没有该日完整性保证。'];
    if(out.events.length)lines.push('实际留存明细首末：'+B30DiagnosticCore.stamp(out.events[0].at)+' 至 '+B30DiagnosticCore.stamp(out.events.at(-1).at)+'（中间可能有缺口）');
    if(out.health)lines.push(...dailyLines(out.health));
    return {ok:true,data:out,summary:lines.join('\n'),hotIds,cutoff};
  }
  async function incident(){
    const button=$('incident'),area=$('incident-result');if(button.disabled)return;
    const markedAt=Date.now();button.disabled=true;area.textContent='正在留证；先不要刷新或试听…';
    try{
      const native=E.collect({fromMs:markedAt-600000,toMs:markedAt});
      let r;
      try{r=await timeLimit(Promise.resolve(chrome.runtime.sendMessage({type:'B30_DIAG_VOICE_INCIDENT',markedAt})),7000);if(!r?.ok||!r?.data)throw Error(r?.error||'后台未响应');}
      catch(e){r=await pageFallback(markedAt,e);}
      const stamp=B30DiagnosticCore.stamp(markedAt).slice(0,19).replace(/[T:]/g,'-'),stem='B30播报异常_'+stamp+'_'+r.data.version;
      const attached=await downloadBundle(stem,r,await native);
      area.textContent='已生成异常 ZIP（'+stem+'）。'+(r.data.schema==='B30-voice-incident-page-fallback-v1'?'后台快照未返回，已保留可取得的证据。':'')+'请将 ZIP、车牌、现场是否有声一同反馈。'+attached.note;$('result').textContent=attached.summary;
    }catch(e){area.textContent='未能生成 ZIP：'+scrub(e)+'。请先记下时间和车牌；已有记录未清除。';}
    finally{button.disabled=false;}
  }
  $('incident').addEventListener('click',incident);
  function readableStatus(data){
    const list=data.checks||[],summary=list.find(c=>c.name==='全天诊断健康')?.value||data;
    const lines=[data.conclusion||'本机诊断状态'];
    const h=summary.history;
    if(h){
      lines.push('较早明细已压缩 '+(h.packRows||0)+' 条，待整理 '+(h.inRows||0)+' 条。目标近 72 小时，受容量限制。');
      if(h.lastLossAt)lines.push('最近一次历史容量缺口：'+B30DiagnosticCore.stamp(h.lastLossAt)+'。累计跳过 '+(h.skipped||0)+' 条，超限移出 '+(h.evicted||0)+' 条。');
      if(h.error)lines.push('历史整理提示：'+scrub(h.error));
    }
    if(list.length){
      const failures=list.filter(c=>!c.ok).map(c=>c.name);
      if(failures.length)lines.push('需检查：'+failures.join('、'));
      const manager=list.find(c=>c.name.startsWith('播报队列及存储'))?.value;
      if(manager?.queue)lines.push('排队 '+manager.queue.length+'（A '+(manager.queue.byZone?.A??'—')+' / B '+(manager.queue.byZone?.B??'—')+'），最长等待 '+((manager.queue.oldestWaitMs||0)/1000).toFixed(1)+' 秒，含复播。');
      for(const note of data.cautions||[])lines.push('提示：'+note);
      const stream=list.find(c=>c.name.startsWith('车辆数据连接'))?.value;
      if(stream){
        const label={connected:'已连接',reconnecting:'正在重连',disconnected:'连接中断',degraded:'收到异常报文',connecting:'连接建立中',stale:'状态未及时更新'};
        lines.push('车流：'+(label[stream.status]||'未确认')+(stream.at?'（最近上报 '+B30DiagnosticCore.stamp(stream.at).slice(5,19).replace('T',' ')+'）':'')+'。');
      }
    }
    if(typeof summary.underPressure==='boolean')lines.push('日志写入：'+(summary.underPressure?'有积压或错误，请导出诊断':'当前未见明显积压')+'；待提交 '+(summary.pendingBatches||0)+' 批。');
    lines.push(...dailyLines(summary));
    lines.push('要查排队或缓存原因，请导出后打开“汇总.txt”。累计淘汰日志不等于漏播。');
    lines.push('自检只核对软件，音箱是否实际出声仍需现场确认。');
    return lines.join('\n');
  }
  function dailyLines(summary){
    const lines=[];
    const days=Object.entries(summary.dailyVoice||{}).sort(([a],[b])=>b.localeCompare(a));
    if(days.length){
      lines.push('最近三个自然日 · 已提交的软件记录（不是音箱实响）');
      for(const [day,v] of days)lines.push(B30DiagnosticCore.dailyLine(day,v));
    }else lines.push('新版分日统计尚无记录，历史数据不倒推。');
    return lines;
  }
  // No native host, player, archive expansion, raw error or arbitrary text in
  // this local brief. The task key is only used in memory to join the stages.
  async function exportBrief(from,to){
    const {device,beijing}=await evidenceClock();
    const range=E.range(from,to,Math.max(device,beijing||0));
    const stages=new Set(['manager-admission','queued','preparation-start','playback-dispatch','playback-first-start',
      'campaign-terminal','audio-permit','playback','playback-event-received','system-engine-event','offscreen-lifecycle',
      'cache-lookup','permit','permit-retracted','audio-health']);
    const keys=['at','stage','status','logId','purpose','reason','phase','allowed','firstStartedAt','firstReceivedAt',
      'receivedAt','elapsedMs','roundsCompleted','operationMs','queueWaitMs'];
    const lines=['B30 本机简报 · '+from+' 至 '+to+'（北京时间）','仅统计近期主明细，不包含较早分卷或 Windows 记录。软件开播不代表音箱实响。'];
    let earliest=Infinity,latest=0,seen=0;
    const project=row=>{
      seen++;earliest=Math.min(earliest,row.at);latest=Math.max(latest,row.at);
      if(!stages.has(row.stage))return;
      const one={};for(const key of keys)if(row[key]!=null)one[key]=row[key];
      return one;
    };
    $('result').textContent='正在汇总近期主明细和天气状态，不导出车辆信息…';
    const weather=readWeather(range);
    try{
      if(typeof indexedDB.databases!=='function'||!(await timeLimit(indexedDB.databases(),5000)).some(x=>x.name==='B30DiagnosticsV195'))throw Error();
      const snap=await B30DiagnosticStore.snapshot(from,to,project);
      const delays=E.delayReport(snap.events);
      if(seen){
        lines.push('留存记录 '+seen+' 条：'+B30DiagnosticCore.stamp(earliest)+' 至 '+B30DiagnosticCore.stamp(latest)+'。首末之间可能有缺口。',
          snap.changedDuringRead?'读取期间有新提交，非冻结快照。':'留存范围不等于全天完整覆盖。','',delays.text);
      }else lines.push('此日期没有可读的近期主明细，跨层核对请用完整诊断包。');
    }catch{lines.push('近期主明细未读完，不能统计首播；请重试或使用完整诊断包。');}
    const w=await weather;
    lines.push('','天气 · 请求结果，不是缺失分钟数');
    if(!w.events?.length)lines.push(w.readStatus==='unavailable'?'天气读取未完成。':'本时段没有可读的天气记录。');
    else {
      for(const [k,label] of [['core','基础天气'],['aqi','官方 AQI'],['air','颗粒物与紫外线'],['warning','气象预警']]){
        const a=w.events.filter(x=>x.source===k&&x.stage==='fetch'&&['success','error','partial'].includes(x.status));
        const ok=a.filter(x=>x.status==='success').length,stale=a.filter(x=>x.status!=='success'&&x.reason==='stale').length;
        const network=a.filter(x=>x.status!=='success'&&['timeout','network','http'].includes(x.reason)).length;
        lines.push(label+'：成功 '+ok+'，时次过旧 '+stale+'，网络或 HTTP 异常 '+network+'，其他或不完整 '+(a.length-ok-stale-network)+'。');
      }
      const icons=w.events.filter(x=>x.stage==='screen'&&x.source==='warningIcon'&&x.status==='shown');
      const png=icons.filter(x=>['iconLocal','iconQualified','iconRemote'].includes(x.reason)).length;
      lines.push('预警图标显示记录 '+icons.length+' 条，其中原图 '+png+' 条；其余为站内提示或后备图，不是预警条数。');
      if(w.coverage?.writeDropped||w.coverage?.capDropped)lines.push('天气记录存在容量或写入缺口。');
    }
    const contents=lines.join('\r\n');
    save('B30简报_'+from+'_'+to+'.txt','\ufeff'+contents,'text/plain;charset=utf-8');
    $('result').textContent='已生成本机简报（不含车牌和单车明细）。\n'+contents;
  }
  async function exportDay(from,to){
    const {beijing,device}=await evidenceClock();
    const range=E.range(from,to,Math.max(device,beijing||0)),native=E.collect(range),weather=readWeather(range),
      ledger=timeLimit(Promise.resolve().then(()=>globalThis.B30AuditLedger?.read(from,to)),25000).catch(()=>null);
    let r;
    try{
      r=await timeLimit(chrome.runtime.sendMessage({type:'B30_DIAG_EXPORT',from,to,pageRead:true}),22000);
      if(!r?.ok||!r.data)throw Error(r?.error||'后台未返回');
      if(r.pageRead){
        $('result').textContent='正在本机分批读取诊断，请不要关闭本页。';
        const snapshot=await B30DiagnosticStore.snapshot(from,to);
        r=B30DiagnosticStore.formatSnapshot(r.data,snapshot);
      }
    }catch(e){r=await fullFallback(from,to,e);}
    $('result').textContent='正在整理对账和时序，生成本机 ZIP…';
    const stem='B30诊断_'+from+'_'+to,attached=await downloadBundle(stem,r,await native,await weather,await ledger);
    $('result').textContent='已生成诊断 ZIP，仅供授权人员排查。\n'+attached.summary;
  }
  async function run(type) {
    for(const id of ['selfcheck','health','export','brief'])if($(id))$(id).disabled=true;$('result').textContent='正在处理…';
    const raw=$('raw-details');
    if(raw){raw.hidden=true;raw.open=false;$('raw-result').textContent='';}
    try{
      const from=$('from').value,to=$('to').value;
      if(type==='B30_DIAG_EXPORT'||type==='brief'){
        const execute=type==='brief'?exportBrief:exportDay;
        if(globalThis.navigator?.locks?.request){
          await navigator.locks.request('b30-local-full-export',{ifAvailable:true},lock=>{
            if(!lock)throw Error('另一个诊断页正在导出，请稍后再试');
            return execute(from,to);
          });
        }else await execute(from,to);
      }else{
        const r=await timeLimit(chrome.runtime.sendMessage({type}),type==='B30_DIAG_HEALTH'?9000:35000);
        if(!r?.ok)throw Error(r?.error||'诊断服务未响应');
        $('result').textContent=readableStatus(r.data);
        if(raw){$('raw-result').textContent=JSON.stringify(r.data,null,2);raw.hidden=false;}
      }
    }catch(e){$('result').textContent='检查 / 导出未完成：'+scrub(e)+'。已有记录保留。';}
    finally{for(const id of ['selfcheck','health','export','brief'])if($(id))$(id).disabled=false;}
  }
  $('brief')?.addEventListener('click',()=>run('brief'));
  $('selfcheck').addEventListener('click',()=>run('B30_DIAG_SELFCHECK'));$('health').addEventListener('click',()=>run('B30_DIAG_HEALTH'));$('export').addEventListener('click',()=>run('B30_DIAG_EXPORT'));
})();
