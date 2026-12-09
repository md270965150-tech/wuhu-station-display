(() => {
  'use strict';const C=B30RecordsCore,S=B30RecordsStore,$=id=>document.getElementById(id);let folder=null,loaded=false,busy=false;
  $('version').textContent=`v${chrome.runtime.getManifest().version}`;$('export-date').value=C.day(Date.now());$('export-date').max=C.day(Date.now());
  function msg(text,error=false){const el=$(error?'error':'message');el.textContent=text;el.hidden=!text;}
  function call(type,extra={}){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('车辆记录服务暂未响应，请确认扩展已更新后重试')),120000);chrome.runtime.sendMessage({type,...extra},r=>{clearTimeout(timer);const e=chrome.runtime.lastError;if(e||!r?.ok){const error=new Error(e?.message||r?.error||'记录服务未启动');error.response=r;reject(error);}else resolve(r);});});}
  function rows(id,data){const target=$(id);target.replaceChildren();for(const values of data){const tr=document.createElement('tr');for(const v of values){const td=document.createElement('td');td.textContent=v??'';tr.append(td);}target.append(tr);}}
  async function refresh(){
    try{
      const s=await call('B30_RECORDS_GET_STATUS');folder=await S.getMeta('folder');
      $('export-date').max=C.day(Date.now());
      $('connection').textContent=!s.config.enabled?'已暂停':s.connected?'正在采集':'等待场站连接';
      $('last-event').textContent=`最近落盘：${C.stamp(s.health?.lastCommittedAt)||'尚无车辆事件'}`;
      $('entries').textContent=s.today.entries;$('zones').textContent=`A区 ${s.today.A} 次 · B区 ${s.today.B} 次 · ${s.today.vehicles} 辆车`;
      $('record-quality').textContent=`厂家关闭待核实 ${s.today.vendorClosed||0} 条；入场趟次待核实 ${s.today.entryConflicts||0} 条。采集次数包含待核实记录，不能直接当作已确认车流。`;
      $('events').textContent=s.events;$('outbox').textContent=`${s.outbox} 帧车辆事件、${s.voiceOutbox||0} 条语音统计待入库 · 均保存在本地待处理队列`;
      const pending=s.days.filter(d=>d.revision!==d.exportedRevision||d.error);
      $('export-state').textContent=s.exporting?'正在写入':s.permission!=='granted'?'等待目录授权':pending.some(d=>d.error)?'写入待重试':'自动更新中';
      $('last-export').textContent=`最近成功：${C.stamp(s.health?.lastExportAt)||'尚未导出'}`;
      $('folder').textContent=s.folderName||'尚未选择本机文件夹';$('permission').textContent=s.permission==='granted'?'已获读写权限':'需要选择或授权';
      $('authorize').disabled=!folder||busy;
      if(!loaded){$('enabled').checked=s.config.enabled;$('interval').value=s.config.exportMinutes;$('retention').value=s.config.retentionDays;$('long-stay').value=s.config.longStayMinutes;loaded=true;}
      $('coverage-start').textContent=`采集开始：${C.stamp(s.coverage?.startedAt)}（北京时间）。当前仅能确认已经接收到的事件。`;
      rows('gaps',s.todayCoverage.gaps.length?s.todayCoverage.gaps.map(g=>[C.stamp(g.start),C.stamp(g.end),g.reason]):[['无已知采集缺口','','']]);
      rows('days',[...s.days].sort((a,b)=>b.day.localeCompare(a.day)).slice(0,30).map(d=>[d.day,d.error?'失败，等待重试':d.revision!==d.exportedRevision?'有更新待写入':'已更新',C.stamp(d.exportedAt)||'—',d.error||'迟到离场会继续回填该日期']));
      $('retention-state').textContent=s.retention?`最近清理检查：${C.stamp(s.retention.at)}；${s.retention.held} 个过期日期因未闭合、异常或待导出暂保留。`:'';
      const errors=[s.captureError&&`曾发生采集暂存失败：${s.captureError.message}。该时刻可能有数据缺口，请核实。`,s.health?.storageError&&`数据库错误：${s.health.storageError}`,s.health?.voiceUsageError&&`语音统计保存错误：${s.health.voiceUsageError}`,s.health?.exportError&&`文件写入错误：${s.health.exportError}`,s.health?.retentionError&&`历史清理待重试：${s.health.retentionError}`,pending.find(d=>d.error)?.error,s.volatileError].filter(Boolean);
      if(errors.length)msg([...new Set(errors)].join('\n'),true);else if(!busy)msg('',true);
    }catch(e){msg(e.message,true);}
  }
  async function run(fn){if(busy)return;busy=true;for(const b of document.querySelectorAll('button'))b.disabled=true;msg('',true);try{await fn();}catch(e){if(e.name!=='AbortError')msg(e.message,true);}finally{busy=false;for(const b of document.querySelectorAll('button'))b.disabled=false;await refresh();}}
  $('choose').addEventListener('click',()=>run(async()=>{
    if(typeof showDirectoryPicker!=='function')throw new Error('当前浏览器不支持文件夹自动写入，请使用支持 File System Access 的新版 Chrome');
    // Picker first: preserve the browser-required user gesture.
    const selected=await showDirectoryPicker({id:'b30-vehicle-records',mode:'readwrite',startIn:folder||'documents'});
    // A candidate handle must not change the active export directory before
    // the service has validated ownership and serialized with ongoing exports.
    const candidateId=crypto.randomUUID(),candidateKey='folderCandidate:'+candidateId;
    await S.setMeta(candidateKey,selected);
    try{const r=await call('B30_RECORDS_FOLDER_CHANGED',{candidateId});folder=selected;msg(`已选择 ${selected.name}。本次成功更新 ${r.results?.length||0} 个日期，之后自动写入。`);}
    catch(e){if(e.response?.folderChanged){folder=selected;msg(`已选择 ${selected.name}。首次文件写入未全部完成，目录授权已保留，将自动重试。`);}else if(e.response)await S.setMeta(candidateKey,null);throw e;}
  }));
  $('authorize').addEventListener('click',()=>run(async()=>{if(!folder)throw new Error('请先选择文件夹');if(await folder.requestPermission({mode:'readwrite'})!=='granted')throw new Error('未授予写入权限，已采集记录继续在本地保留');const r=await call('B30_RECORDS_EXPORT');msg(`授权已恢复，成功更新 ${r.results?.length||0} 个日期。`);}));
  $('export').addEventListener('click',()=>run(async()=>{const r=await call('B30_RECORDS_EXPORT',{date:$('export-date').value});msg(`成功更新 ${r.results?.length||0} 个日期。Excel 正被占用的日期会保留数据并继续重试，请查看每日文件状态。`);}));
  $('settings').addEventListener('submit',e=>{e.preventDefault();void run(async()=>{await call('B30_RECORDS_SAVE_CONFIG',{config:{enabled:$('enabled').checked,exportMinutes:Number($('interval').value),retentionDays:Number($('retention').value),longStayMinutes:Number($('long-stay').value)}});msg('设置已保存。更改仅作用于车辆记录，不改变大屏和语音。');});});
  void refresh();setInterval(()=>{if(!busy)void refresh();},10000);
})();
