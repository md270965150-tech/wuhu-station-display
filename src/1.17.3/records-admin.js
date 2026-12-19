(() => {
  'use strict';const C=B30RecordsCore,S=B30RecordsStore,$=id=>document.getElementById(id);let folder=null,loaded=false,busy=false;
  let reading=false,epoch=0,initialConfig=null,manualDate=false,editing=false;
  const controls=()=>document.querySelectorAll('#settings input,#settings button');
  function lock(){
    for(const el of controls())el.disabled=busy||!loaded;
    $('authorize').disabled=busy||!folder;
    $('choose').disabled=$('export').disabled=$('export-date').disabled=busy;
  }
  lock();
  $('export-date').addEventListener('input',()=>{manualDate=true;});
  $('settings').addEventListener('input',()=>{editing=true;});
  $('version').textContent=`v${chrome.runtime.getManifest().version}`;$('export-date').value=C.day(Date.now());$('export-date').max=C.day(Date.now());
  function msg(text,error=false){const el=$(error?'error':'message');el.textContent=text;el.hidden=!text;}
  function limited(start,delay,text) {
    let timer;
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(text)),delay);});
    return Promise.race([Promise.resolve().then(start),timeout]).finally(()=>clearTimeout(timer));
  }
  function call(type,extra={}){
    const status=type==='B30_RECORDS_GET_STATUS';
    return limited(()=>new Promise((resolve,reject)=>{
      chrome.runtime.sendMessage({type,...extra},r=>{
        const e=chrome.runtime.lastError;
        if(e||!r?.ok){
          const error=new Error(e?.message||r?.error||'记录服务未启动');
          error.response=r;reject(error);
        }else resolve(r);
      });
    }),status?8000:120000,status?'读取记录状态超时，稍后自动重试':'后台暂未确认结果，请先核对文件和设置，再决定是否重试');
  }
  function health(text){
    const el=$('service-issue');
    if(el.textContent!==text)el.textContent=text;
    el.hidden=!text;
  }
  function success(prefix,r){
    const warnings=[...new Set((r.warnings||[]).filter(Boolean))].slice(0,3);
    msg([prefix,...warnings.map(w=>'请核对：'+w)].join('\n'));
  }
  function onlyFolder(value,s) {
    return s.permission!=='granted' && /^(尚未选择本机保存目录|目录需要重新授权)/.test(String(value));
  }
  function rows(id,data){const target=$(id);target.replaceChildren();for(const values of data){const tr=document.createElement('tr');for(const v of values){const td=document.createElement('td');td.textContent=v??'';tr.append(td);}target.append(tr);}}
  async function refresh(){
    if(busy||reading)return;
    const rev=++epoch;reading=true;
    try{
      const s=await call('B30_RECORDS_GET_STATUS');
      if(rev!==epoch)return;
      const current=s.folderName?await limited(()=>S.getMeta('folder'),4000,'本地目录读取较慢，稍后自动重试'):null;
      if(rev!==epoch)return;
      folder=current;
      const today=C.day(Date.now());
      $('export-date').max=today;
      if(!manualDate && document.activeElement!==$('export-date'))$('export-date').value=today;
      $('connection').textContent=!s.config.enabled?'已暂停':s.connected?'正在采集':'等待场站连接';
      $('last-event').textContent=`最近落盘：${C.stamp(s.health?.lastCommittedAt)||'尚无车辆事件'}`;
      $('entries').textContent=s.today.entries;$('zones').textContent=`A区 ${s.today.A} 次 · B区 ${s.today.B} 次 · ${s.today.vehicles} 辆车`;
      $('record-quality').hidden=!s.today.vendorClosed&&!s.today.entryConflicts;
      $('record-quality').textContent=`厂家关闭待核实 ${s.today.vendorClosed||0} 条；入场趟次待核实 ${s.today.entryConflicts||0} 条。采集次数包含待核实记录，不能直接当作已确认车流。`;
      $('events').textContent=s.events;$('outbox').textContent=`${s.outbox} 帧车辆事件、${s.voiceOutbox||0} 条语音统计待入库 · 均保存在本地待处理队列`;
      const pending=s.days.filter(d=>d.revision!==d.exportedRevision||d.error);
      $('export-state').textContent=s.exporting?'正在写入':s.permission!=='granted'?'等待目录授权':pending.some(d=>d.error)?'写入待重试':'自动更新中';
      $('last-export').textContent=`最近成功：${C.stamp(s.health?.lastExportAt)||'尚未导出'}`;
      $('folder').textContent=s.folderName||'尚未选择本机文件夹';$('permission').textContent=s.permission==='granted'?'已获读写权限':'需要选择或授权';
      if(!loaded||!editing){
        initialConfig={...s.config};
        $('enabled').checked=s.config.enabled;$('interval').value=s.config.exportMinutes;$('retention').value=s.config.retentionDays;$('long-stay').value=s.config.longStayMinutes;loaded=true;}
      $('coverage-start').textContent=`采集开始：${C.stamp(s.coverage?.startedAt)}（北京时间）。当前仅能确认已经接收到的事件。`;
      rows('gaps',s.todayCoverage.gaps.length?s.todayCoverage.gaps.map(g=>[C.stamp(g.start),C.stamp(g.end),g.reason]):[['无已知采集缺口','','']]);
      rows('days',s.days.length?[...s.days].sort((a,b)=>b.day.localeCompare(a.day)).slice(0,30).map(d=>[d.day,d.error?'失败，等待重试':d.revision!==d.exportedRevision?'有更新待写入':'已更新',C.stamp(d.exportedAt)||'—',d.error||'迟到离场会继续回填该日期']):[['—','暂无记录','—','收到记录后显示每日文件状态']]);
      $('retention-state').textContent=s.retention?`最近清理检查：${C.stamp(s.retention.at)}；${s.retention.held} 个过期日期因未闭合、异常或待导出暂保留。`:'';
      // A missing folder waits for setup; capture/storage faults remain visible.
      const dirIssue=s.permission!=='granted';
      const real=v=>v&&!onlyFolder(v,s);
      const errors=[s.captureError&&`曾发生采集暂存失败：${s.captureError.message}。该时刻可能有数据缺口，请核实。`,s.health?.storageError&&`数据库错误：${s.health.storageError}`,s.health?.voiceUsageError&&`语音统计保存错误：${s.health.voiceUsageError}`,real(s.health?.exportError)&&`文件写入错误：${s.health.exportError}`,real(s.health?.retentionError)&&`历史清理待重试：${s.health.retentionError}`,pending.find(d=>real(d.error))?.error,real(s.volatileError)&&s.volatileError].filter(Boolean);
      const setup=$('directory-setup');
      setup.hidden=!dirIssue;
      setup.textContent=!dirIssue?'':s.permission==='unselected'?'尚未设置 Excel 保存目录。请在本页选择专用文件夹。':'Excel 暂不能写入，请在本页重新授权文件夹。';
      health([...new Set(errors)].join('\n'));
    }catch(e){if(rev===epoch)health(e.message);}
    finally{if(rev===epoch){reading=false;lock();}}
  }
  async function run(fn){
    if(busy)return;
    // A delayed read must not restore a previous folder, permission or status.
    ++epoch;reading=false;busy=true;lock();msg('');msg('',true);
    try{await fn();}
    catch(e){if(e.name!=='AbortError')msg(e.message,true);}
    finally{busy=false;lock();await refresh();}
  }
  $('choose').addEventListener('click',()=>run(async()=>{
    if(typeof showDirectoryPicker!=='function')throw new Error('当前浏览器不支持文件夹自动写入，请使用支持 File System Access 的新版 Chrome');
    // Picker first: preserve the browser-required user gesture.
    const selected=await showDirectoryPicker({id:'b30-vehicle-records',mode:'readwrite',startIn:folder||'documents'});
    // A candidate handle must not change the active export directory before
    // the service has validated ownership and serialized with ongoing exports.
    const candidateId=crypto.randomUUID(),candidateKey='folderCandidate:'+candidateId;
    await S.setMeta(candidateKey,selected);
    try{const r=await call('B30_RECORDS_FOLDER_CHANGED',{candidateId});folder=selected;success(`已选择 ${selected.name}。本次成功更新 ${r.results?.length||0} 个日期，之后自动写入。`,r);}
    catch(e){if(e.response?.folderChanged){folder=selected;msg(`已选择 ${selected.name}。首次文件写入未全部完成，目录授权已保留，将自动重试。`);}else if(e.response)await S.setMeta(candidateKey,null);throw e;}
  }));
  $('authorize').addEventListener('click',()=>run(async()=>{if(!folder)throw new Error('请先选择文件夹');if(await folder.requestPermission({mode:'readwrite'})!=='granted')throw new Error('未授予写入权限，已采集记录继续在本地保留');const r=await call('B30_RECORDS_EXPORT');success(`授权已恢复，成功更新 ${r.results?.length||0} 个日期。`,r);}));
  $('export').addEventListener('click',()=>run(async()=>{
    const date=$('export-date').value;
    if(!Number.isFinite(C.midnight(date))||date>C.day(Date.now()))
      throw new Error('请选择有效的业务日期（按北京时间，不能晚于今天）。');
    const r=await call('B30_RECORDS_EXPORT',{date});
    success('已更新 '+(r.results?.length||0)+' 个日期（含待补写日期）。请核对 '+date+' 的文件。',r);
  }));
  $('settings').addEventListener('submit',e=>{
    e.preventDefault();if(!loaded||busy)return;
    const config={enabled:$('enabled').checked,exportMinutes:Number($('interval').value),
      retentionDays:Number($('retention').value),longStayMinutes:Number($('long-stay').value)};
    const warnings=[];
    if(initialConfig.enabled&&!config.enabled)warnings.push('暂停后将不再采集新的车辆记录，可能产生台账缺口。');
    if(config.retentionDays>0 && (!initialConfig.retentionDays||config.retentionDays<initialConfig.retentionDays))
      warnings.push('保留期将缩短为 '+config.retentionDays+' 天。符合清理条件的已导出历史记录和对应文件可能被自动删除，请先另存备份。');
    if(warnings.length&&!window.confirm(warnings.join('\n')+'\n仍要保存吗？')){
      msg('未保存。可继续修改设置。');msg('',true);return;
    }
    void run(async()=>{
      // A second admin window can change retention while this form is dirty.
      // Refuse a known stale form instead of overwriting the newer settings.
      const actual=(await call('B30_RECORDS_GET_STATUS')).config;
      if(!actual||Object.keys(config).some(k=>actual[k]!==initialConfig[k]))
        throw new Error('记录设置已在其他页面变更，本次没有覆盖。请刷新管理页核对后再保存。');
      const r=await call('B30_RECORDS_SAVE_CONFIG',{config});initialConfig={...(r.config||config)};
      editing=false;
      msg('设置已保存。更改仅作用于车辆记录，不改变大屏和语音。');
    });
  });
  void refresh();
  setInterval(()=>{if(!document.hidden)void refresh();},10000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
})();
