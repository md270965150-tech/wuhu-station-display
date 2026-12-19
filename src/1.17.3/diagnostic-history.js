/* Local rolling archive. No schema upgrade, remote I/O, audio work or raw frame capture.
 * The existing transaction moves hot evictions into a bounded durable inbox. Only
 * minute maintenance compresses them, outside IDB locks. Older versions ignore
 * our narrow meta namespace and can continue using the same hot store. */
(()=>{
 'use strict';
 const C=globalThis.B30DiagnosticCore;
 const KiB=1024, DAY=86400000, PREFIX='b30hist1:', MAX_STAGE=4*KiB*KiB,
   MAX_PACKED=64*KiB*KiB, MAX_ROWS=1000000, MAX_GROUPS=7200, MAX_INBOX=4096,
   TARGET=192*KiB, MAX_SINGLE=512*KiB, MAX_EXPAND=1800*KiB;
 const key=n=>PREFIX+String(n).padStart(16,'0');
 const bounds=(a,b)=>IDBKeyRange.bound(key(a),key(b));
 const initial=()=>({v:1,last:0,sealed:0,front:0,packBytes:0,packRows:0,inBytes:0,inRows:0,
   groups:0,moved:0,skipped:0,evicted:0,expired:0,failures:0});
 const valid=x=>x&&x.v===1&&['last','sealed','front','packBytes','packRows','inRows','inBytes','groups'].every(k=>Number.isSafeInteger(x[k])&&x[k]>=0)
   &&x.last>=x.sealed&&x.sealed>=x.front;
 const okAt=t=>Number.isSafeInteger(t)&&t>0;
 // If the board was powered off for more than the retention interval,
 // expire the old prefix in a single range delete before a new tail arrives.
 // Do not recycle sequence numbers while an operator may be reading them.
 function expireAll(meta,a,now){
   if(a.last===a.front||!okAt(a.newest)||a.newest>=now-3*DAY)return false;
   meta.delete(bounds(a.front+1,a.last));
   a.expired+=a.packRows+a.inRows;
   a.front=a.sealed=a.last;a.groups=a.inRows=a.inBytes=a.packRows=a.packBytes=0;
   delete a.oldest;delete a.newest;delete a.error;
   return true;
 }
 const canZip=()=>typeof CompressionStream==='function'&&typeof DecompressionStream==='function'&&typeof Response==='function';
 function stage(meta,h,removed,now,skip=false){
   if(!removed.length)return true;
   const a=h.history||(h.history=initial());
   if(!valid(a))return false;
   expireAll(meta,a,now);
   const size=removed.reduce((s,b)=>s+b.bytes,0),n=removed.reduce((s,b)=>s+b.rows.length,0);
   const reject=reason=>{a.skipped+=n;a.lastLossAt=now;a.lastLossReason=reason;return false;};
   if(skip)return reject('archive-quota');
   if(!canZip())return reject('archive-codec');
   if(!size||size>MAX_SINGLE||n>2048||a.inBytes+size>MAX_STAGE||a.last-a.sealed>=MAX_INBOX)
     return reject('archive-inbox-full');
   const seq=a.last+1;
   const groups=removed.map(({id,at,rows})=>({id,at,rows}));
   const first=Math.min(...groups.map(x=>x.at)),last=Math.max(...groups.map(x=>x.at));
   if(!okAt(first)||!okAt(last)||last>now+DAY)return reject('archive-clock');
   // Only clone bounded, already committed data. Failure aborts the entire
   // atomic move. On quota, the owner can retry without the extra archive.
   meta.put({key:key(seq),lo:seq,hi:seq,first,last,n,size,groups});
   if(a.last===a.front){a.oldest=first;a.newest=last;}
   else if(okAt(a.newest))a.newest=Math.max(a.newest,last);
   a.last=seq;a.moved+=n;a.inRows+=n;a.inBytes+=size;
   return true;
 }
 const tick=()=>globalThis.performance?.now?.()??Date.now();
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 // A stalled browser codec must not permanently occupy the maintenance slot.
 async function boundedCodec(operation,abort){
   let timer;
   const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{
     reject(Error('archive-codec-timeout'));try{abort();}catch{}
   },4000);});
   try{return await Promise.race([operation,deadline]);}
   finally{clearTimeout(timer);}
 }
 function init(tx,req){
   const state=async m=>(await req(m.get('health')))?.value;
   const read=(lo,hi,n)=>tx('readonly',async(_,m)=>req(m.getAll(bounds(lo,hi),n)));
   // The compressed record is keyed by its LAST sequence. A paged reader
   // which crossed a concurrent seal can resume in the middle of that record.
   async function pack(a,now){
     if(a.last===a.sealed)return false;
     const begin=a.sealed+1,rows=[];
     let bytes=0,n=0,first=Infinity,last=0;
     while(rows.length<128&&begin+rows.length<=a.last&&bytes<TARGET){
       const list=await read(begin+rows.length,a.last,16);
       if(!list.length)return false;
       for(const v of list){
         if(v.lo!==begin+rows.length||v.lo!==v.hi||!Array.isArray(v.groups))return false;
         rows.push(v.groups);bytes+=v.size;n+=v.n;
         first=Math.min(first,v.first);last=Math.max(last,v.last);
         if(bytes>=TARGET||rows.length>=128)break;
       }
     }
     const end=begin+rows.length-1;
     const plain=new TextEncoder().encode(JSON.stringify(rows));
     if(plain.length>MAX_EXPAND)throw Error('archive-block-limit');
     const stop=new AbortController();
     const stream=new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'),{signal:stop.signal});
     const packed=await boundedCodec(new Response(stream).arrayBuffer(),()=>stop.abort());
     if(!packed.byteLength||packed.byteLength>MAX_EXPAND)throw Error('archive-encode');
     return tx('readwrite',async(_,m)=>{
       const h=await state(m),q=h?.history;
       if(!valid(q)||q.sealed!==begin-1||q.last<end)return false;
       // No two workers can count the same replacement or remove newly
       // staged records. Replace exactly a previously read contiguous prefix.
       if(await req(m.count(bounds(begin,end)))!==rows.length)throw Error('archive-changed');
       m.delete(bounds(begin,end));m.put({key:key(end),lo:begin,hi:end,first,last,n,raw:plain.length,packed});
       q.inRows-=n;q.inBytes-=bytes;q.sealed=end;q.groups++;
       q.packRows+=n;q.packBytes+=packed.byteLength;q.lastPackedAt=now;delete q.error;
       if(!valid(q))throw Error('archive-accounting');
       await trim(m,q,now);
       await req(m.put({key:'health',value:h}));return true;
     });
   }
   async function trim(m,q,now,pressure=false){
     if(expireAll(m,q,now))return;
     // Compressed payloads only; the inbox is bounded separately. Never
     // delete a hot row/voice clip to make room for compressed history.
     const over=()=>q.packBytes>MAX_PACKED||q.groups>MAX_GROUPS||q.packRows>MAX_ROWS;
     let i=0;
     while(q.front<q.sealed&&(i<16||over())){
       const [v]=await req(m.getAll(bounds(q.front+1,q.sealed),1));
       if(!v||!v.packed||v.lo!==q.front+1||v.hi>q.sealed)throw Error('archive-sequence-gap');
       q.oldest=v.first;
       const expired=v.last<now-3*DAY;
       if(!expired&&!over()&&!pressure)return;
       m.delete(v.key);q.front=v.hi;q.groups--;q.packRows-=v.n;q.packBytes-=v.packed.byteLength;
       if(expired)q.expired+=v.n;
       else {q.evicted+=v.n;q.lastLossAt=now;q.lastLossReason=pressure?'archive-disk-pressure':'archive-capacity';}
       i++;delete q.oldest;
       if(pressure)break;
     }
     if(q.front<q.last&&!q.oldest){
       const [v]=await req(m.getAll(bounds(q.front+1,q.last),1));if(v)q.oldest=v.first;
     }
   }
   let active;
   function maintain(now=Date.now(),busy=()=>false,limit=10){
     if(active)return active;
     const run=(async()=>{
       let count=0;
       const start=tick();
       try {
         while(count<limit&&tick()-start<4000){
           const a=await tx('readonly',async(_,m)=>(await state(m))?.history);
           if(!valid(a)||a.front===a.last)break;
           if((a.front<a.sealed&&(!a.oldest||a.oldest<now-3*DAY))||a.newest<now-3*DAY){
             await tx('readwrite',async(_,m)=>{
               const h=await state(m);if(!valid(h?.history))return;
               await trim(m,h.history,now);await req(m.put({key:'health',value:h}));
             });
           }
           if(a.newest<now-3*DAY||a.last<=a.sealed||(busy()&&a.inBytes<MAX_STAGE/2&&a.last-a.sealed<MAX_INBOX/2))break;
           if(!await pack(a,now)){
             // Another writer advancing the frontier is harmless. An
             // unchanged, unreadable prefix needs an explicit warning.
             const check=await tx('readonly',async(_,m)=>(await state(m))?.history);
             if(check?.sealed===a.sealed&&check.last>a.sealed)throw Error('archive-stage-gap');
             break;
           }
           count++;await pause(14);
         }
       }catch(err){
         try {await tx('readwrite',async(_,m)=>{
           const h=await state(m),q=h?.history;if(!valid(q))return;
           q.failures++;q.lastFailureAt=now;q.error=C.scrub(err?.name+': '+err?.message,120);
           if(err?.name==='QuotaExceededError')await trim(m,q,now,true);
           await req(m.put({key:'health',value:h}));
         });}catch{}
         throw err;
       }
       return count;
     })().finally(()=>{active=null;});
     active=run;return run;
   }
   async function unpack(v){
     if(v.lo===v.hi&&v.groups)return [v.groups];
     if(!Number.isSafeInteger(v.raw)||v.raw<1||v.raw>MAX_EXPAND||!(v.packed instanceof ArrayBuffer)||v.packed.byteLength>MAX_EXPAND)
       throw Error('invalid-archive-header');
     const reader=new Blob([v.packed]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
     const data=new Uint8Array(v.raw);let pos=0;
     try {
       await boundedCodec((async()=>{
         for(;;){
           const step=await reader.read();if(step.done)break;
           if(pos+step.value.length>data.length)throw Error('archive-block-overflow');
           data.set(step.value,pos);pos+=step.value.length;
         }
       })(),()=>{void reader.cancel().catch(()=>{});});
     }finally{void reader.cancel().catch(()=>{});}
     if(pos!==v.raw)throw Error('archive-block-truncated');
     const rows=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
     if(!Array.isArray(rows)||rows.length!==v.hi-v.lo+1)throw Error('archive-block-invalid');
     return rows;
   }
   async function scan(a,{from,to,hotIds,cutoff=Date.now()-3*DAY},accept,progress){
     const info={missing:0,corrupt:0,expired:0,duplicates:0,blocks:0};
     if(!a)return info;
     if(!valid(a))throw Error('archive-index-unavailable');
     const start=tick();let after=a.front;
     while(after<a.last){
       if(tick()-start>150000)throw Error('archive-read-deadline');
       const list=await read(after+1,Number.MAX_SAFE_INTEGER,6);
       if(!list.length){info.missing+=a.last-after;break;}
       for(const v of list){
         if(after>=a.last)break;
         if(!okAt(v.hi)||v.hi<=after||v.key!==key(v.hi)||!okAt(v.lo)||v.lo>v.hi)throw Error('archive-index-invalid');
         if(v.lo>after+1)info.missing+=Math.min(a.last,v.lo-1)-after;
         const skip=Math.max(0,after+1-v.lo);
         after=Math.min(v.hi,a.last);info.blocks++;
         if(v.last<cutoff)continue;
         let pages;
         try{pages=await unpack(v);}catch{info.corrupt++;continue;}
         for(let k=skip;k<pages.length&&k+v.lo<=a.last;k++){
           const group=pages[k];if(!Array.isArray(group)){info.corrupt++;continue;}
           for(const b of group){
             if(!Array.isArray(b?.rows)||!okAt(b.at)||typeof b.id!=='string'){info.corrupt++;continue;}
             if(hotIds.has(b.id)){info.duplicates+=b.rows.length;continue;}
             if(b.at<cutoff){info.expired+=b.rows.length;continue;}
             const selected=[];
             for(const row of b.rows){
               if(!Number.isFinite(row?.at)||Math.abs(row.at)>8.63e15){info.corrupt++;continue;}
               if(row.at<cutoff){info.expired++;continue;}
               const day=C.day(row.at);
               if(day>=from&&day<=to)selected.push(C.forArchive(row));
             }
             if(selected.length)await accept(selected);
           }
         }
       }
       progress?.(after-a.front,a.last-a.front);
       // Never hold an IDB lock during compression, parsing or UI updates.
       if(info.blocks%36===0)await pause(0);
     }
     return info;
   }
   return Object.freeze({maintain,scan});
 }
 globalThis.B30DiagnosticHistory=Object.freeze({stage,init});
})();
