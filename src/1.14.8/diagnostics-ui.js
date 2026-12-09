(() => {
  'use strict';
  const $=id=>document.getElementById(id),today=B30DiagnosticCore.day(Date.now());$('from').value=$('to').value=today;
  function save(name,text,type) {const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}
  function zip(files) {
    // Two local UTF-8 files in a standard uncompressed ZIP: one download avoids
    // Chrome's automatic-multiple-download prompt. No external library/network.
    const encode=new TextEncoder(),parts=[],central=[];let offset=0;
    const crc=bytes=>{let n=0xffffffff;for(const b of bytes){n^=b;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}return(n^0xffffffff)>>>0;};
    for(const [name,text] of files){const filename=encode.encode(name),bytes=encode.encode(text),checksum=crc(bytes),header=new Uint8Array(30+filename.length),h=new DataView(header.buffer);h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x0800,true);h.setUint32(14,checksum,true);h.setUint32(18,bytes.length,true);h.setUint32(22,bytes.length,true);h.setUint16(26,filename.length,true);header.set(filename,30);parts.push(header,bytes);
      const index=new Uint8Array(46+filename.length),v=new DataView(index.buffer);v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,0x0800,true);v.setUint32(16,checksum,true);v.setUint32(20,bytes.length,true);v.setUint32(24,bytes.length,true);v.setUint16(28,filename.length,true);v.setUint32(42,offset,true);index.set(filename,46);central.push(index);offset+=header.length+bytes.length;}
    const length=central.reduce((n,v)=>n+v.length,0),end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,files.length,true);v.setUint16(10,files.length,true);v.setUint32(12,length,true);v.setUint32(16,offset,true);return new Blob([...parts,...central,end],{type:'application/zip'});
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
        if(typeof indexedDB?.databases!=='function'||!(await indexedDB.databases()).some(db=>db.name==='B30DiagnosticsV195'))throw Error('无法确认已有诊断库；未创建新数据库');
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
  async function readWeather(range) {
    try { return await timeLimit(B30WeatherDiagnostics.read(range.fromMs,range.toMs),6500); }
    catch { return {schema:'B30-weather-log-v1',...range,readStatus:'unavailable',events:[],coverage:{}}; }
  }
  async function showWeather() {
    const button=$('weather-refresh');if(button.disabled)return;button.disabled=true;
    try {
      const toMs=Date.now(),w=await readWeather({fromMs:toMs-3*86400000,toMs});
      const W=B30WeatherDiagnostics;
      $('weather-summary').textContent=w.readStatus==='unavailable'?'本机天气记录暂不可读。可以重试；这不表示天气服务失败。':W.overview(w.events);
      const excerpt=w.events.slice(-32).reverse();
      $('weather-caption').textContent='查看天气明细（最近 '+excerpt.length+' 条 / 共 '+w.events.length+' 条）';
      $('weather-history').replaceChildren(...excerpt.map(e=>{const li=document.createElement('li');li.textContent=W.stamp(e.at).slice(5)+' · '+(e.stage==='screen'?'画面':'后台')+' · '+W.describe(e);return li;}));
    } catch { $('weather-summary').textContent='本机天气记录暂不可读，原有语音诊断仍可使用。'; }
    finally {button.disabled=false;}
  }
  $('weather-refresh').addEventListener('click',showWeather);void showWeather();
  function downloadBundle(stem,r,native,weather,ledger){
    const a=E.appendix(r.data,native,r.summary);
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
      r.data.arrivalAudit={file:'入场播报对账.txt',sourceCount:audit.total,softwareStartCount:audit.counts?.started,speakerVerified:false};
      a.summary+='\n\n入场播报对账：'+audit.summary+'详见《入场播报对账.txt》。';
    }
    const members=[[stem+'.json',JSON.stringify(r.data,null,2)],[stem+'_汇总.txt',a.summary],['Windows语音记录.json',JSON.stringify(native,null,1)],['播报时序.json',JSON.stringify(a.timeline,null,1)]];
    if(audit)members.push(['入场播报对账.txt',audit.text]);
    if(extra){
      const f=extra.file,rows=f.记录||[],text=['B30 天气更新记录（北京时间）','所选时段：'+(f.范围?.从||'未取得')+' 至 '+(f.范围?.至||'未取得'),'读取状态：'+(f.读取状态||'未取得')+'；共 '+rows.length+' 条。',f.说明||'', '', extra.summary,'','明细（从早到晚）：'];
      for(const row of rows)text.push(Object.entries(row).filter(([,v])=>v!==undefined&&(!Array.isArray(v)||v.length)).map(([k,v])=>k==='计划重试间隔毫秒'?'计划 '+B30WeatherDiagnostics.waitLabel(v)+'后重试':k==='耗时毫秒'?'耗时：'+B30WeatherDiagnostics.waitLabel(v):k+'：'+(Array.isArray(v)?v.join('、'):typeof v==='boolean'?(v?'是':'否'):v)).join(' ｜ '));
      members.push(['天气更新记录.txt','\ufeff'+text.join('\r\n')],['天气更新记录.json',JSON.stringify(f,null,1)]);
    }
    save(stem+'.zip',zip(members),'application/zip');return a;
  }
  async function fullFallback(from,to,err) {
    const out={schema:'B30-day-page-fallback-v1',version:chrome.runtime.getManifest().version,range:{from,to},generatedAt:B30DiagnosticCore.stamp(Date.now()),events:[],coverage:{complete:false,workerError:scrub(err),stored:'unavailable'},speakerVerified:false};
    // Large retained days can exceed the message-size limit between the worker
    // and this page. Read the existing store locally; never create a DB or run TTS.
    try{
      if(typeof indexedDB.databases!=='function'||!(await indexedDB.databases()).some(x=>x.name==='B30DiagnosticsV195'))throw Error('未确认已有诊断库');
      const r=await B30DiagnosticStore.snapshot(from,to);out.events=r.events;out.health=r.health;out.coverage.stored='available';
    }catch(e){out.coverage.readError=scrub(e);}
    return {ok:true,data:out,summary:'后台常规导出未完成，已保存可取得的数据。已有本地事件 '+out.events.length+' 条；没有该日完整性保证。'};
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
      const attached=downloadBundle(stem,r,await native);
      area.textContent='已生成异常 ZIP（'+stem+'）。'+(r.data.schema==='B30-voice-incident-page-fallback-v1'?'后台快照未返回，已保留可取得的证据。':'')+'请将 ZIP、车牌、现场是否有声一同反馈。'+attached.note;$('result').textContent=attached.summary;
    }catch(e){area.textContent='未能生成 ZIP：'+scrub(e)+'。请先记下时间和车牌；已有记录未清除。';}
    finally{button.disabled=false;}
  }
  $('incident').addEventListener('click',incident);
  async function run(type) {
    for(const id of ['selfcheck','health','export'])$(id).disabled=true;$('result').textContent='正在处理…';
    try{
      const from=$('from').value,to=$('to').value;
      if(type==='B30_DIAG_EXPORT'){
        const range=E.range(from,to,Date.now()),native=E.collect(range),weather=readWeather(range),
          ledger=Promise.resolve().then(()=>globalThis.B30AuditLedger?.read(from,to)).catch(()=>null);
        let r;try{r=await timeLimit(chrome.runtime.sendMessage({type,from,to}),30000);if(!r?.ok||!r.data)throw Error(r?.error||'后台未返回');}
        catch(e){r=await fullFallback(from,to,e);}
        const stem='B30诊断_'+from+'_'+to,attached=downloadBundle(stem,r,await native,await weather,await ledger);
        $('result').textContent='已生成诊断 ZIP。\n'+attached.summary;
      }else{const r=await chrome.runtime.sendMessage({type});if(!r?.ok)throw Error(r?.error||'诊断服务未响应');$('result').textContent=JSON.stringify(r.data,null,2);}
    }catch(e){$('result').textContent='检查 / 导出未完成：'+scrub(e)+'。已有记录保留。';}
    finally{for(const id of ['selfcheck','health','export'])$(id).disabled=false;}
  }
  $('selfcheck').addEventListener('click',()=>run('B30_DIAG_SELFCHECK'));$('health').addEventListener('click',()=>run('B30_DIAG_HEALTH'));$('export').addEventListener('click',()=>run('B30_DIAG_EXPORT'));
})();
