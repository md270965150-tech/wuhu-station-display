/* Compact status on the existing admin popup; never touches passenger display or voice. */
(() => {
  "use strict";
  const node=document.getElementById('records-health-badge');if(!node)return;
  function show(text,warn=false){
    if(node.textContent!==text)node.textContent=text;
    node.style.color=warn?'#ffb994':'#7ee0d5';
  }
  function describe(s){
    if(!s?.ok)return show('记录服务未就绪',true);
    const h=s.health||{},folderMissing=s.permission!=='granted';
    const failure=x=>x && !(folderMissing && /^(尚未选择本机保存目录|目录需要重新授权)/.test(String(x)));
    if(s.captureError||h.storageError||h.voiceUsageError)return show('记录保存需检查',true);
    if(failure(h.exportError)||s.days?.some(d=>failure(d.error)))return show('文件写入需检查',true);
    if(failure(h.retentionError))return show('历史清理需检查',true);
    if(failure(s.volatileError))return show('记录详情需核对',true);
    if(s.config?.enabled===false)return show('采集已暂停',true);
    if(folderMissing)return show(s.permission==='unselected'?'请选择保存目录':'请重新授权目录',true);
    if(s.voiceOutbox>0)return show('语音统计待补存 '+s.voiceOutbox+' 条',true);
    show(s.connected?'正在采集 · 自动导出':'等待场站连接');
  }
  let pending=false;
  function refresh(){
    if(document.hidden||pending)return;
    pending=true;
    let open=true;
    const finish=s=>{if(!open)return;open=false;pending=false;clearTimeout(timer);describe(s);};
    const timer=setTimeout(()=>finish(null),8000);
    try{chrome.runtime.sendMessage({type:'B30_RECORDS_GET_STATUS'},s=>finish(chrome.runtime.lastError?null:s));}
    catch{finish(null);}
  }
  refresh();
  setInterval(refresh,15000);
  document.addEventListener('visibilitychange',refresh);
})();
