// Operator export only. Read the existing parallel vehicle ledger without creating/upgrading its DB,
// reading frame payloads, or touching the board, player, or vehicle collector.
(() => {
  'use strict';
  const dbName='B30VehicleRecordsV1', cap=40000, chunk=256, budget=6000;
  const t=()=>performance.now(), day=ms=>new Date(ms+28800000).toISOString().slice(0,10);
  const key=(p,z,v,at)=>JSON.stringify([p,z,v,at]);
  const stamp=n=>new Date(n+28800000).toISOString().slice(5,19).replace('T',' ');
  const validPlate=p=>typeof p==='string'&&/^[\u4e00-\u9fff][A-Z][A-Z0-9挂学警港澳使领]{5,6}$/.test(p);
  const timeOk=x=>Number.isSafeInteger(x)&&x>0&&x<=253402271999999;
  const boxTimeIssue='厂家时间晚于接收时间超过1分钟';
  function clean(e,from,to,out){
    if(e?.kind!=='entry')return;
    if(!validPlate(e.plate)||!['A','B'].includes(e.zone)||!timeOk(e.entryAt)||
      !timeOk(e.receivedAt)||(e.confirmationReceivedAt!=null&&!timeOk(e.confirmationReceivedAt))||typeof e.recordId!=='string'||e.recordId.length>256||
      String(e.areaNo||'').length>120||!Array.isArray(e.issues||[])||(e.issues||[]).some(x=>x!==boxTimeIssue)){out.uncertain++;return;}
    const visit=e.recordId?'id:'+e.recordId:'visit:'+e.plate+'|'+e.entryAt+'|'+(e.areaNo||e.zone);
    const id=key(e.plate,e.zone,visit,e.entryAt),confirmed=Number.isSafeInteger(e.confirmationReceivedAt)&&e.confirmationReceivedAt>0;
    const at=confirmed?e.confirmationReceivedAt:e.receivedAt;
    const real=e.source==='event'&&e.vendorEventType==='carin'&&day(at)>=from&&day(at)<=to;
    // A later typed carin can confirm a previously observed snapshot. Do not backdate this confirmation.
    const kind=real?'live':e.source==='snapshot'||confirmed?'baseline':'other';
    const prior=out.records.get(id);
    if(!prior||real&&prior.kind!=='live'||prior.kind===kind&&at<prior.at)
      out.records.set(id,{plate:e.plate,zone:e.zone,at:real?at:e.receivedAt,kind,skew:(e.issues||[]).includes(boxTimeIssue)});
  }
  async function read(from,to){
    const out={status:'unavailable',records:new Map(),uncertain:0,scanned:0};
    if(!/^\d{4}-\d\d-\d\d$/.test(from)||!/^\d{4}-\d\d-\d\d$/.test(to)||from>to)return out;
    let db,tx,ended=false,deadlineTimer;const start=t();
    async function work(){
      if(typeof indexedDB.databases!=='function'||!(await indexedDB.databases()).some(x=>x.name===dbName))return out;
      if(ended)return out;
      db=await new Promise((resolve,reject)=>{const r=indexedDB.open(dbName);
        r.onupgradeneeded=()=>{r.transaction.abort();};r.onerror=()=>reject(Error('no-ledger'));r.onblocked=()=>reject(Error('blocked'));
        r.onsuccess=()=>{if(ended){r.result.close();reject(Error('deadline'));}else resolve(r.result);};});
      db.onversionchange=()=>{db.close();};
      let last=null,done=false;
      while(!done&&!ended&&t()-start<budget&&out.scanned<cap){
        await new Promise((resolve,reject)=>{
          let batch=0;tx=db.transaction(['events'],'readonly');
          const idx=tx.objectStore('events').index('receivedDay');
          const r=idx.openCursor(IDBKeyRange.bound(last?last.d:from,to));
          tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(Error('read-interrupted'));
          r.onsuccess=()=>{const c=r.result;if(!c){done=true;return;}
            if(last&&c.key===last.d){
              const cmp=indexedDB.cmp(c.primaryKey,last.p);if(cmp<0){c.continuePrimaryKey(last.d,last.p);return;}if(cmp===0){c.continue();return;}
            }
            clean(c.value,from,to,out);last={d:c.key,p:c.primaryKey};out.scanned++;batch++;
            if(batch<chunk&&out.scanned<cap&&t()-start<budget)c.continue();
          };
        });tx=null;
      }
      out.status=done?'ok':'partial';return out;
    }
    try {return await Promise.race([work(),new Promise(resolve=>{deadlineTimer=setTimeout(()=>{ended=true;out.status=out.scanned?'partial':'unavailable';try{tx?.abort();}catch{}resolve(out);},budget);})]);}
    catch{out.status=out.scanned?'partial':'unavailable';return out;}
    finally{ended=true;clearTimeout(deadlineTimer);db?.close();}
  }
  function compare(ledger,events){
    const intro='独立车辆台账交叉核对（同机另一套记录，不是现场录音）';
    if(!ledger||ledger.status==='unavailable'||!(ledger.records instanceof Map))return intro+'\n本次未能读取已有台账，未补造入场数；仅以上方语音诊断为准。';
    const lookup=new Map();
    for(const e of events||[]){
      if(!e?.visitKey||!validPlate(e.plate)||!['A','B'].includes(e.zone)||!Number.isSafeInteger(e.entryAt))continue;
      const k=key(e.plate,e.zone,e.visitKey,e.entryAt);if(!ledger.records.has(k))continue;
      const bit=e.stage==='playback-first-start'?4:e.stage==='manager-admission'&&e.status==='accepted'?2:e.stage==='seen-fresh'||e.stage==='manager-admission'||e.stage==='sse-filter'?1:0;
      if(bit)lookup.set(k,(lookup.get(k)||0)|bit);
    }
    const c={live:0,baseline:0,other:0,seen:0,queue:0,started:0,unknown:0,nonlocal:0,skew:0},unknown=[];
    for(const [k,v] of ledger.records){
      if(v.kind!=='live'){c[v.kind]++;continue;}
      if(!v.plate.startsWith('皖B')){c.nonlocal++;continue;}
      c.live++;if(v.skew)c.skew++;const f=lookup.get(k)||0;
      if(f&4)c.started++;else if(f&2)c.queue++;else if(f&1)c.seen++;else{c.unknown++;unknown.push(v);}
    }
    const lines=[intro,
      '口径：按台账首次收录日期筛选；仅同车牌、分区、精确行程标识和同一入场时间才关联，不凭相邻时间猜。只读到的台账和日志可以核对，SSE 从未送来、软件已开播但现场没声音的情况两边都无法验证。',
      '识别到符合本站车牌范围的实时入场 '+c.live+' 趟：匹配软件首播 '+c.started+'；已受理未匹配首播 '+c.queue+'；仅有前段记录（含规则拦截） '+c.seen+'；仅台账有、未匹配语音链路 '+c.unknown+'。',
      '以上有 '+c.skew+' 趟仅有盒子时钟超前提示，仍按收到事件计入，不因盒子快而剔除。',
      '另列：实时非皖B '+c.nonlocal+'，仅快照或选期外确认 '+c.baseline+'，没有明确实时入场类型 '+c.other+'，无效或标识不足的记录 '+ledger.uncertain+'。这些不算作已证实的漏播。',
      ledger.status==='ok'?'已读完所选日期仍保留的台账；不代表汇集到现场全部来车。':'读取达到行数或时间上限/中断；以上仅为已读记录，不能推算全量。'];
    if(unknown.length){lines.push('仅台账有记录的趟次（按接收时间，最多300条；可能是语音日志已淘汰、身份不一致或流程缺失，不能直接认定漏播）：');
      for(const v of unknown.sort((a,b)=>a.at-b.at).slice(0,300))lines.push(stamp(v.at)+'  '+v.plate+'  '+v.zone+'区');}
    return lines.join('\r\n');
  }
  globalThis.B30AuditLedger=Object.freeze({read,compare});
})();
