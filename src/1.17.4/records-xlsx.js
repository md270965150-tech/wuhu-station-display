/* Offline OpenXML runtime using the authored workbook template; no remote library/CDN. */
(function(root){
  'use strict';const C=root.B30RecordsCore;
  const enc=new TextEncoder();let template;
  function getTemplate(){
    if(!template)template=fetch(chrome.runtime.getURL('records-template.json')).then(r=>{if(!r.ok)throw new Error('Excel模板读取失败');return r.json();}).catch(error=>{template=null;throw error;});
    return template;
  }
  // Clamp only the Excel view. Raw frames and diagnostics keep the full text.
  const xml=s=>String(s??'').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g,'')
    .slice(0,32767).replace(/[\uD800-\uDBFF]$/,'')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
  const serial=t=>Number.isFinite(t)?(t+C.TZ)/C.DAY+25569:null;
  function cell(ref,value,style=1,formula){
    if(formula)return `<x:c r="${ref}" s="${style}" t="${value===null?'str':'n'}"><x:f>${xml(formula)}</x:f><x:v>${value===null?'':value}</x:v></x:c>`;
    if(value===null||value===undefined)return `<x:c r="${ref}" s="${style}"/>`;
    if(typeof value==='number')return `<x:c r="${ref}" s="${style}" t="n"><x:v>${Number.isFinite(value)?value:0}</x:v></x:c>`;
    // Inline string, never an executable formula even if a supplier field starts with '='.
    return `<x:c r="${ref}" s="${style}" t="inlineStr"><x:is><x:t xml:space="preserve">${xml(value)}</x:t></x:is></x:c>`;
  }
  const row=(n,cells,height=26)=>`<x:row r="${n}" ht="${height}" customHeight="1">${cells.join('')}</x:row>`;
  const texts=(n,values,styles=[])=>row(n,values.map((v,i)=>cell(`${String.fromCharCode(65+i)}${n}`,v,styles[i]??1)));
  const title=(n,text,style=12,height=30)=>row(n,[cell(`A${n}`,text,style)],height);
  const headers=['业务日期','完整车牌号','入场区域','入场日期时间','离场日期时间','停留分钟数','该车当日第几次入场','该车该区第几次入场','A区当日入场序号','B区当日入场序号','记录状态','入场事件接收时间','离场事件接收时间','备注及异常说明','入场凭据来源','入场时间原文','离场时间原文','厂家关闭时间','入场趟次待核实','厂家事件类型'];
  function setColumns(source,widths){
    const cols=`<x:cols>${widths.map((width,index)=>`<x:col min="${index+1}" max="${index+1}" width="${width}" hidden="0" customWidth="1" />`).join('')}</x:cols>`;
    return source.replace(/<x:cols>[\s\S]*?<\/x:cols>/,cols);
  }
  function setMerges(source,refs){
    const merges=`<x:mergeCells>${refs.map(ref=>`<x:mergeCell ref="${ref}" />`).join('')}</x:mergeCells>`;
    return source.replace(/<x:mergeCells>[\s\S]*?<\/x:mergeCells>/,merges);
  }
  function replaceSheet(source,rows,options={}){
    let s=source.replace(/<x:sheetData>[\s\S]*?<\/x:sheetData>/,`<x:sheetData>${rows.join('')}</x:sheetData>`);
    s=s.replace(/<x:sheetViews>[\s\S]*?<\/x:sheetViews>/,`<x:sheetViews><x:sheetView showGridLines="0" workbookViewId="0"><x:pane ySplit="${options.freeze||3}" topLeftCell="A${(options.freeze||3)+1}" activePane="bottomLeft" state="frozen"/></x:sheetView></x:sheetViews>`);
    if(options.filter)s=s.replace('</x:sheetData>',`</x:sheetData><x:autoFilter ref="${options.filter}"/>`);
    return s;
  }
  async function build(report,parts){
    if(!parts)parts=await getTemplate();
    const p={...parts},s=report.summary,cov=report.coverage;
    const detail=[title(1,(report.synthetic?'【模拟数据】':'')+'芜湖站车辆进出记录',9,42),title(2,`业务日期 ${report.date} · 更新时间 ${C.stamp(report.generatedAt)}（北京时间） · 全部 A/B 区车牌`,10,28),title(3,`次数只表示被采集到的入场；${cov.gaps?.length?`有 ${cov.gaps.length} 段采集缺口，详见当日汇总`:'无已知采集缺口（不代表厂家历史完整）'}。15分钟撤牌不视为离场。`,10,28),row(5,headers.map((h,i)=>cell(`${String.fromCharCode(65+i)}5`,h,3)),34)];
    for(let i=0;i<report.rows.length;i++){
      const v=report.rows[i],r=i+6;
      const closureNote=v.closureAt?[`厂家关闭接收：${C.stamp(v.closureReceivedAt)||'未独立记录'}`,v.closureRaw?`厂家关闭时间原文：${v.closureRaw}`:''].filter(Boolean).join('；'):'';
      const vals=[serial(C.midnight(v.day)),v.plate,v.zone?`${v.zone}区`:'',serial(v.entryAt),serial(v.exitAt),v.minutes,v.ordinal,v.zoneOrdinal,v.aDayOrdinal,v.bDayOrdinal,v.status,serial(v.entryReceivedAt),serial(v.exitReceivedAt),[v.note,...(v.issues||[]),closureNote].filter(Boolean).join('；'),v.source==='snapshot'?'厂家列表快照':v.source==='event'?'实时单车事件':'异常事件',v.entryRaw,v.exitRaw,serial(v.closureAt),v.entryConflict?'是':'',(v.vendorEventTypes||[]).join(' / ')];
      const styles=[4,8,8,5,5,6,7,7,7,7,8,5,5,8,8,8,8,5,8,8];
      detail.push(row(r,vals.map((v,j)=>cell(`${String.fromCharCode(65+j)}${r}`,v,styles[j],j===5?`IF(AND(K${r}="已离场",ISNUMBER(D${r}),ISNUMBER(E${r}),E${r}>=D${r}),(E${r}-D${r})*1440,"")`:undefined))));
      if(i%200===199)await new Promise(resolve=>setTimeout(resolve,0));
    }
    p['xl/worksheets/sheet1.xml']=replaceSheet(p['xl/worksheets/sheet1.xml'],detail,{freeze:5,filter:`A5:T${Math.max(6,report.rows.length+5)}`});
    p['xl/worksheets/sheet1.xml']=setColumns(p['xl/worksheets/sheet1.xml'],[15,20,12,24,24,15,22,22,21,21,24,24,24,65,20,26,26,24,20,24]);
    p['xl/worksheets/sheet1.xml']=setMerges(p['xl/worksheets/sheet1.xml'],['A1:T1','A2:T2','A3:T3']);
    const last=Math.max(6,report.rows.length+5),range=col=>`'进出明细'!$${col}$6:$${col}$${last}`;
    const metrics=(r,left,value,formula,right,rvalue,rformula,decimal=false)=>row(r,[cell(`A${r}`,left),cell(`B${r}`,value,decimal?15:14,formula),cell(`C${r}`,right),cell(`D${r}`,rvalue,decimal?15:14,rformula)],30);
    const sum=[title(1,(report.synthetic?'【模拟数据】':'')+'芜湖站车辆进出 · 当日汇总',9,42),title(2,`业务日期 ${report.date} · 全部 A/B 区车牌 · 北京时间`,10,28),
      metrics(4,'入场采集记录数',s.entries,`COUNT(${range('G')})`,'去重车辆数',s.vehicles,`COUNTIF(${range('G')},1)`),
      metrics(5,'A区入场次数',s.A,`COUNTIFS(${range('C')},"A区",${range('G')},">0")`,'B区入场次数',s.B,`COUNTIFS(${range('C')},"B区",${range('G')},">0")`),
      metrics(6,'可靠已完成行程',s.completed,`COUNT(${range('F')})`,'待接收离场记录',s.inPark,`COUNTIF(${range('K')},"在场")+COUNTIF(${range('K')},"长时间未收到离场")`),
      metrics(7,'平均停留（分钟）',s.mean,`IFERROR(AVERAGE(${range('F')}),"")`,'中位停留（分钟）',s.median,`IFERROR(MEDIAN(${range('F')}),"")`,true),
      metrics(8,'重复入场车辆数',s.repeatVehicles,`COUNTIF(${range('G')},2)`,'异常记录数',s.anomalies,`COUNTIF(${range('K')},"事件异常")+COUNTIF(${range('K')},"缺少入场记录")+COUNTIF(${range('K')},"长时间未收到离场")`),
      texts(9,['更新截止',C.stamp(report.generatedAt),'统计范围','被采集到的入场']),texts(10,['采集完整性',cov.gaps?.length?`有 ${cov.gaps.length} 段缺口`:'无已知缺口','序号规则','同牌次数与A/B区当日流水分列']),
      texts(11,['长时间未收到离场',`${report.config.longStayMinutes} 分钟起标记`,'不会推定离场','等待真实离场事件']),
      metrics(12,'厂家关闭待核实',s.vendorClosed??0,`COUNTIF(${range('K')},"厂家关闭待核实")`,'入场趟次待核实记录',s.entryConflicts??0,`COUNTIF(${range('S')},"是")`),
      title(13,'厂家关闭时间单独保留，不视为实际离场，不参与停留统计。',1,28),
      title(14,'同牌前趟未结束又入场时保留原始记录并标记待核实；采集次数不等于已确认趟次。',1,28),
      title(15,'采集范围与完整性'),title(16,`采集开始：${C.stamp(cov.startedAt)}；本表覆盖截止：${C.stamp(cov.coveredThrough)}。`,1,28),
      title(17,'缺口可能来自页面关闭、断线或暂停；未收到的数据无法保证由厂家补发。',1,28),title(18,'入场序号仅表示当天被采集到的第几次入场；迟到事件可能使序号重新排序。',1,28),title(20,'分小时入场量'),texts(21,['小时（北京时间）','入场总次数','A区','B区'],[12,12,12,12])];
    for(const h of report.hours){
      const r=h.hour+22,lo=serial(C.midnight(report.date))+h.hour/24,hi=serial(C.midnight(report.date))+(h.hour+1)/24;
      const base=`${range('D')},">="&${lo},${range('D')},"<"&${hi},${range('G')},">0"`;
      sum.push(row(r,[cell(`A${r}`,`${String(h.hour).padStart(2,'0')}:00—${String(h.hour).padStart(2,'0')}:59`),cell(`B${r}`,h.total,7,`COUNTIFS(${base})`),cell(`C${r}`,h.A,7,`COUNTIFS(${base},${range('C')},"A区")`),cell(`D${r}`,h.B,7,`COUNTIFS(${base},${range('C')},"B区")`)]));
    }
    sum.push(title(47,'采集缺口（未确认连续接收的时段）'),texts(48,['开始时间','恢复/统计截止时间','说明','分钟'],[12,12,12,12]));
    for(let i=0;i<(cov.gaps||[]).length;i++){const g=cov.gaps[i],r=i+49;sum.push(row(r,[cell(`A${r}`,serial(g.start),5),cell(`B${r}`,serial(g.end),5),cell(`C${r}`,g.reason),cell(`D${r}`,(g.end-g.start)/60000,6,`(B${r}-A${r})*1440`)]));}
    if(!cov.gaps?.length)sum.push(texts(49,['无已知采集缺口','','','']));
    p['xl/worksheets/sheet2.xml']=replaceSheet(p['xl/worksheets/sheet2.xml'],sum);
    p['xl/worksheets/sheet2.xml']=setMerges(p['xl/worksheets/sheet2.xml'],['A1:D1','A2:D2','A13:D13','A14:D14','A15:D15','A16:D16','A17:D17','A18:D18','A20:D20','A47:D47']);
    p['xl/workbook.xml']=p['xl/workbook.xml'].replace(/<x:calcPr[^>]*\/>/,'').replace('</x:workbook>','<x:calcPr calcId="191029" fullCalcOnLoad="1"/></x:workbook>');
    return zip(p);
  }
  function voiceCategory(event){
    if(event?.kind==='synthesis')return event.onlineProof==='fresh-upstream'
      ?{category:'联网合成成功',detail:'微软上游返回完整音频且解码成功'}
      :{category:'服务生成待核实',detail:'缺少上游新生成证据'};
    const mode=String(event?.mode||'');
    if(mode==='known-natural')return {category:'库内已生成语音使用',detail:'旧版/完整版内置整句语音库'};
    if(mode==='dynamic-natural-cached'||event?.onlineProof==='cache-hit')return {category:'库内已生成语音使用',detail:'动态自然语音缓存'};
    if(mode==='dynamic-natural-generated')return {category:'新生成音频播放',detail:event?.onlineProof==='fresh-upstream'?'微软上游新生成音频':'本机语音服务返回音频'};
    if(mode==='token-fallback')return {category:'兜底播放',detail:'机械分段语音兜底'};
    if(mode==='system-tts-last-resort'||mode==='system-tts')return {category:'兜底播放',detail:'系统语音兜底'};
    return {category:'其他/待确认',detail:mode||'未识别模式'};
  }
  async function buildVoice(report,parts){
    if(!parts)parts=await getTemplate();
    const p={...parts}, events=[...(report.events||[])].sort((a,b)=>a.at-b.at||String(a.key).localeCompare(String(b.key)));
    const detailHeaders=['业务日期','区域','完整车牌号','事件完成时间','第几轮','统计类别','具体来源','上游证据','对应入场时间','兜底原因','事件口径','音频字节数','缓存写入提示'];
    const detail=[title(1,'芜湖站语音合成与播放明细',9,42),title(2,`业务日期 ${report.date} · 更新时间 ${C.stamp(report.generatedAt)}（北京时间）`,10,28),title(3,'合成：新音频解码成功计1条；播放：完整播放成功计1轮。二者分别统计，不相加。',10,28),row(5,detailHeaders.map((h,i)=>cell(`${String.fromCharCode(65+i)}5`,h,3)),34)];
    for(let i=0;i<events.length;i++){
      const event=events[i],r=i+6,kind=voiceCategory(event),synthesis=event.kind==='synthesis';
      // Older versions converted a missing entryAt to zero (1970). Leave it blank.
      const values=[serial(C.midnight(event.date||report.date)),`${event.zone}区`,event.plate,serial(event.at),synthesis?null:event.round,kind.category,kind.detail,event.onlineProof||'',event.entryAt>0?serial(event.entryAt):null,event.fallbackReason||'',synthesis?'合成成功':'播放完成',Number.isFinite(event.audioBytes)?event.audioBytes:null,event.cacheWarning||''];
      const styles=[4,8,8,5,7,8,8,8,5,8,8,7,8];
      detail.push(row(r,values.map((value,j)=>cell(`${String.fromCharCode(65+j)}${r}`,value,styles[j]))));
      if(i%200===199)await new Promise(resolve=>setTimeout(resolve,0));
    }
    p['xl/worksheets/sheet1.xml']=replaceSheet(p['xl/worksheets/sheet1.xml'],detail,{freeze:5,filter:`A5:M${Math.max(6,events.length+5)}`});
    p['xl/worksheets/sheet1.xml']=setColumns(p['xl/worksheets/sheet1.xml'],[15,10,20,24,11,25,32,22,24,65,16,18,45]);
    p['xl/worksheets/sheet1.xml']=setMerges(p['xl/worksheets/sheet1.xml'],['A1:M1','A2:M2','A3:M3']);
    const count=(zone,category)=>events.filter(event=>(!zone||event.zone===zone)&&voiceCategory(event).category===category).length;
    const last=Math.max(6,events.length+5), range=col=>`'播报明细'!$${col}$6:$${col}$${last}`;
    const summaryHeaders=['区域','联网合成成功（条）','新生成音频播放（轮）','库内语音使用（轮）','兜底播放（轮）','其他播放（轮）','成功播放合计（轮）','服务生成待核实（条）'];
    const summary=[title(1,'芜湖站语音合成与播放 · 当日汇总',9,42),title(2,`业务日期 ${report.date} · A/B区分别统计 · 合成条数与播放轮次独立`,10,28),title(3,'旧版只记录播放，不能反推真实合成次数；升级前合成量可能缺失。',10,28),row(5,summaryHeaders.map((h,i)=>cell(`${String.fromCharCode(65+i)}5`,h,3)),34)];
    for(const [index,zone] of ['A','B',''].entries()){
      const r=index+6,label=zone?`${zone}区`:'合计';
      const categories=['联网合成成功','新生成音频播放','库内已生成语音使用','兜底播放','其他/待确认','服务生成待核实'];
      const values=categories.map(category=>count(zone,category));
      const formula=category=>zone?`COUNTIFS(${range('B')},"${zone}区",${range('F')},"${category}")`:`COUNTIF(${range('F')},"${category}")`;
      summary.push(row(r,[cell(`A${r}`,label,8),...categories.slice(0,5).map((category,j)=>cell(`${String.fromCharCode(66+j)}${r}`,values[j],7,formula(category))),cell(`G${r}`,values.slice(1,5).reduce((sum,n)=>sum+n,0),7,`SUM(C${r}:F${r})`),cell(`H${r}`,values[5],7,formula(categories[5]))]));
    }
    summary.push(title(11,'统计口径',12,30),title(12,'联网合成成功：收到带新生成证据的完整音频且解码成功，每个请求只计1条；缓存命中不计生成。',1,28),
      title(13,'库内语音使用：已落盘的A/B动态自然语音缓存，或旧版历史内置整句记录；按实际成功播放轮次计。',1,28),
      title(14,'兜底播放：完整自然语音不可用后成功播放的机械分段或系统语音；不称为联网生成。',1,28),
      title(15,'同一条新生成音频播放5轮：合成只记1条、播放记5轮；取消、离场或门槛拦截不增加播放量。',1,28),
      title(16,'已经成功合成但后来取消播放的音频，仍保留合成统计。管理员试听不计现场合成与播放。',1,28),
      title(17,'旧版缺少独立合成事件时，新生成音频的播放记录不能换算为联网合成次数。',1,28));
    p['xl/worksheets/sheet2.xml']=replaceSheet(p['xl/worksheets/sheet2.xml'],summary,{freeze:5});
    p['xl/worksheets/sheet2.xml']=setColumns(p['xl/worksheets/sheet2.xml'],[14,24,26,24,22,22,26,28]);
    p['xl/worksheets/sheet2.xml']=setMerges(p['xl/worksheets/sheet2.xml'],['A1:H1','A2:H2','A3:H3',...Array.from({length:7},(_,i)=>`A${i+11}:H${i+11}`)]);
    p['xl/workbook.xml']=p['xl/workbook.xml'].replace('name="进出明细"','name="播报明细"').replace('name="当日汇总"','name="每日汇总"')
      .replace(/<x:calcPr[^>]*\/>/,'').replace('</x:workbook>','<x:calcPr calcId="191029" fullCalcOnLoad="1"/></x:workbook>');
    return zip(p);
  }
  const crcTable=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
  function crc(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
  function zip(files){
    const local=[],central=[];let offset=0;
    for(const [name,text]of Object.entries(files)){
      const n=enc.encode(name),data=enc.encode(text),checksum=crc(data),head=new Uint8Array(30+n.length),h=new DataView(head.buffer);
      h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x800,true);h.setUint32(14,checksum,true);h.setUint32(18,data.length,true);h.setUint32(22,data.length,true);h.setUint16(26,n.length,true);head.set(n,30);local.push(head,data);
      const ch=new Uint8Array(46+n.length),v=new DataView(ch.buffer);v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,0x800,true);v.setUint32(16,checksum,true);v.setUint32(20,data.length,true);v.setUint32(24,data.length,true);v.setUint16(28,n.length,true);v.setUint32(42,offset,true);ch.set(n,46);central.push(ch);offset+=head.length+data.length;
    }
    const size=central.reduce((s,b)=>s+b.length,0),end=new Uint8Array(22),e=new DataView(end.buffer);e.setUint32(0,0x06054b50,true);e.setUint16(8,central.length,true);e.setUint16(10,central.length,true);e.setUint32(12,size,true);e.setUint32(16,offset,true);
    const bytes=new Uint8Array(offset+size+22);let pos=0;for(const chunk of [...local,...central,end]){bytes.set(chunk,pos);pos+=chunk.length;}return bytes;
  }
  const api={build,buildVoice,voiceCategory,zip,xml,serial};root.B30RecordsXlsx=api;if(typeof module==='object'&&module.exports)module.exports=api;
})(globalThis);
