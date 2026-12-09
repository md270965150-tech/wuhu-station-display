/* Compact status on the existing admin popup; does not touch public screen/voice. */
(() => {
  const node=document.getElementById('records-health-badge');if(!node)return;
  const refresh=()=>chrome.runtime.sendMessage({type:'B30_RECORDS_GET_STATUS'},s=>{
    if(chrome.runtime.lastError||!s?.ok){node.textContent='记录服务未就绪';node.style.color='#ffb994';return;}
    const failed=s.captureError||s.health?.storageError||s.health?.voiceUsageError||s.health?.exportError||s.health?.retentionError||s.volatileError||s.days?.some(d=>d.error);
    node.textContent=failed?'记录保存需检查':s.voiceOutbox>0?`语音统计待补存 ${s.voiceOutbox} 条`:s.config?.enabled===false?'采集已暂停':s.permission!=='granted'?'目录待选择 / 授权':s.connected?'正在采集 · 自动导出':'等待场站连接';
    node.style.color=failed||s.permission!=='granted'?'#ffb994':'#7ee0d5';
  });refresh();setInterval(refresh,15000);
})();
