(() => {
  'use strict';
  const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function timestamp(v){
    if(typeof v!=='number'&&typeof v!=='string'||typeof v==='string'&&!v.trim())return null;
    let n=NaN;
    if(typeof v==='number'||/^\d{13}$/.test(v))n=Number(v);
    else {
      const m=v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/);
      if(m){
        const d=new Date(Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3]),Number(m[4]),Number(m[5]),Number(m[6]||0)));
        if(d.getUTCFullYear()===Number(m[1])&&d.getUTCMonth()===Number(m[2])-1&&d.getUTCDate()===Number(m[3])&&d.getUTCHours()===Number(m[4])&&d.getUTCMinutes()===Number(m[5])&&d.getUTCSeconds()===Number(m[6]||0))n=Date.parse(v);
      }
    }
    return Number.isSafeInteger(n)&&n>0&&n<=8640000000000000?n:null;
  }
  function timeText(at,now){
    if(at===null)return '';
    const date=B30Calendar.parts(at),today=B30Calendar.parts(now);
    const prefix=date.key===today.key?'':(date.year===today.year?'':date.year+'年')+date.md.replace('-','月')+'日 ';
    return prefix+clock.format(at);
  }
  function freshness(data={},now=Date.now(),cached=false){
    data=data&&typeof data==='object'?data:{};
    const observed=timestamp(data.observedAt), fetched=timestamp(data.savedAt), fresh=observed!==null&&now-observed>=-60000&&now-observed<=2700000;
    const status=observed===null?'unknown':now-observed < -60000?'future':fresh?'fresh':'stale';
    const time=timeText(observed,now);
    const label=status==='unknown'?'天气数据时间未知'+(fetched?' · 最近获取 '+timeText(fetched,now):''):fresh?'天气更新 '+time+(cached?' · 最近数据':''):(status==='future'?'天气数据时间异常':'天气数据已过期')+' · 数据时间 '+time;
    return {fresh,status,observed,fetched,label,expiresAt:observed!==null?observed+2700000:0};
  }
  const {festival,terms,weather:weatherCopy}=B30PassengerCopy;
  const festivalCopy=Object.freeze(Object.fromEntries(Object.entries(festival).map(([id,v])=>[id,v.join('')])));
  const termCopy=Object.freeze(B30Calendar.names.map(t=>terms[t].join('')));
  function item(id,label,lines,icon='info') {
    return {id,label,text:lines.join(''),icon,semanticLines:lines,alertType:'normal'};
  }
  const daily=[
    ['plate','核对车牌',['请对照订单看清完整车牌，','再按屏幕指引前往上车区。']],
    ['luggage','行李放身边',['请把行李箱放在身边，','别让箱子滑进车道。'],'bag'],
    ['walk','留意来车',['请按现场指引走人行通道，','穿过车道前先停下看两侧。'],'walk'],
    ['wait','等车到场',['若还没看到您的车牌，','请在候车区等候，留意订单。']],
    ['yield','有序乘车',['如有乘客下车，请先让出空间，','再带好行李依次上车。'],'arrows'],
    ['children','带孩子候车',['请牵好孩子的手，','别让孩子在车辆之间跑动。'],'heart'],
    ['elder','陪长辈出行',['请陪长辈走人行通道，','车辆停稳后再扶他们上车。'],'heart'],
    ['destination','离开候车区前',['离开前，请再看一眼脚边，','带齐手机、证件和行李。'],'bag'],
    ['comfort','候车提醒',['车库内若感到闷热，','请适时补水，照应同行家人。'],'heart'],
    ['night','夜间上车',['请看清车牌，留意来车，','不要从两辆车之间穿过。'],'moon'],
    ['cross-a','前往 A 区',['穿过车道前，请停步看两侧，','确认安全再通过。'],'walk'],
    ['traffic','车辆较多',['请在候车区等候，','不要走进车道找车。'],'walk'],
    ['traffic-line','有序上车',['请留出上下车的空间，','别在车道内排队或等人。'],'arrows'],
    ['wheels','留意脚下',['拖着行李经过水迹时，','请放慢脚步，握稳拉杆。'],'rain']
  ].map(row=>item(...row));
  const periods=[
    [5,'凌晨候车','一路辛苦了，请把行李放在身边，','上车前再核对一次车牌。'],
    [9,'早上好','欢迎来到芜湖站！','请先核对车牌，再看上车分区。'],
    [11,'上午好','出站后不必急着找车，','请在候车区等候车辆到场。'],
    [14,'中午好','请把行李放在身边，','留出通道，方便其他旅客通行。'],
    [17,'下午好','请在候车区核对订单和车牌，','穿过车道时请收起手机。'],
    [19,'傍晚候车','请先和同行人确认上车区，','过车道前停下看清来车。'],
    [22,'晚上好','车辆到场后，请看清完整车牌，','等车停稳再上前。'],
    [24,'深夜候车','夜深了，请留意订单和屏幕，','不要站在车道里等车。']
  ].map(([end,label,a,b])=>[end,item('period-'+end,label,[a,b],end<=5||end>=22?'moon':'clock')]);
  function culture(c){
    if(c.solemn)return null;
    if(Object.hasOwn(festival,c.event))return item('culture-'+c.event,B30Calendar.labels[c.event],festival[c.event],'festival');
    if(Object.hasOwn(terms,c.term))return item('term-'+c.term,'今日节气 · '+c.term,terms[c.term],'calendar');
    if(c.holiday)return item('holiday-national','国庆假期',['同行旅客请在候车区会合，','看清分区后再一起上车。'],'festival');
    return null;
  }
  function weather(data,now){
    if(!freshness(data,now).fresh)return item('stale','天气提醒',weatherCopy.stale);
    const a=B30WeatherAdvice.select(data,now);
    let id=a.id;
    if(id==='normal'||id==='night'){
      const feels=data.apparentTemperature??data.temperature;
      if(Number.isFinite(feels)&&feels<=15)id='cool';else return null;
    }
    return {...item(id,id==='cool'?'候车保暖':a.label,weatherCopy[id]||[a.text]),alertType:a.type,severe:a.severe,priority:a.priority};
  }
  function createScheduler(saved={}){
    const compatible=saved?.revision===3&&saved.cooldowns&&typeof saved.cooldowns==='object'&&!Array.isArray(saved.cooldowns);
    let state=compatible?{...saved,cooldowns:{...saved.cooldowns}}:{};
    function remember(next,slot,signature,now){
      state.slot=slot;state.signature=signature;state.lastId=next.id;state.lastAt=now;state.cooldowns[next.id]=now;state.current=next;
      return next;
    }
    return {next(data,c,now=Date.now(),traffic={}){
      const slot=Math.floor(now/15000),w=weather(data,now);
      if(state.day!==c.key)state={revision:3,day:c.key,slot:-1,lastId:'',lastAt:0,lastCultureAt:0,cooldowns:{}};
      const signature=[c.key,c.event,c.term,c.holiday,c.hour,w?.id,w?.priority].join('|');
      // Never say it is busy after the rush, or repeat an A reminder from
      // yesterday's vehicle list when a saved state is restored on an empty screen.
      const retired=state.current?.id==='cross-a'&&!(traffic.a>0) ||
        ['traffic','traffic-line'].includes(state.current?.id)&&!traffic.busy;
      const changed=state.signature!==signature||retired;
      if(!changed&&state.slot===slot&&state.current)return state.current;
      // Official alerts bypass this scheduler entirely. Severe conditions
      // stay pinned; ordinary rain and heat must not mask lane guidance all day.
      if(w?.priority==='critical')return remember(w,slot,signature,now);
      const pos=((slot%24)+24)%24, period=periods.find(([end])=>c.hour<end)?.[1];
      const eligible=(v,ms)=>v&&v.id!==state.lastId&&now-(state.cooldowns[v.id]||0)>=ms;
      const cultureCard=pos%12===1?culture(c):null;
      const periodDue=period&&c.valid!==false&&c.hour>=0&&eligible(period,180000);
      let next;
      if(w&&(changed||pos%(w.priority==='high'?2:3)===0))next=w;
      else if(cultureCard&&eligible(cultureCard,180000)){next=cultureCard;state.lastCultureAt=now;}
      // Reserve a time-of-day turn even when it rains throughout a rush.
      else if(pos%12===7&&periodDue)next=period;
      else if(traffic.a>0&&eligible(daily[10],60000))next=daily[10];
      else if(traffic.busy&&eligible(daily[11],90000))next=daily[11];
      else if(traffic.busy&&eligible(daily[12],120000))next=daily[12];
      else if(periodDue)next=period;
      else{
        const options=[...daily.slice(0,8)];
        if(c.valid!==false&&(c.hour>=19||c.hour<6))options.push(daily[9]);
        if(['rain','snow'].includes(w?.id))options.push(daily[13]);
        if((c.valid!==false&&c.md>='05-01'&&c.md<='09-30')||(w?.id!=='stale'&&data?.temperature>=26))options.push(daily[8]);
        next=options.filter(v=>v.id!==state.lastId).reduce((a,b)=>
          (state.cooldowns[a.id]||0)<=(state.cooldowns[b.id]||0)?a:b);
      }
      return remember(next,slot,signature,now);
    },snapshot:()=>({...state,cooldowns:{...state.cooldowns}})};
  }
  function validOfficial(w,now=Date.now()){
    const identity=w&&(/预警/.test(String(w.label||w.text||''))||w.iconUrl||w.source||w.issuedText);
    return !!(identity&&timestamp(w.expiresAt)>now&&(!timestamp(w.updatedAt)||timestamp(w.updatedAt)<=now));
  }
  function updateOfficial(previous,payload={},now=Date.now()){
    if(validOfficial(payload.warning,now))return {...payload.warning};
    // For a partial list, the worker has already merged any *unseen*
    // unexpired records. Do not restore a warning it expressly withdrew.
    if(['empty','expired','partial'].includes(payload.officialWarningStatus)||!validOfficial(previous,now))return null;
    return {...previous,...(['unavailable','stale'].includes(payload.officialWarningStatus)?{stale:true}: {})};
  }
  // The worker supplies an active snapshot, not a list of today's headlines.
  // Beijing time is used only to validate it. The existing presentation tick
  // owns dwell time, including after sleep; no polling or per-alert timers.
  function createWarningRotation(){
    const bands=new Map([['red',16000],['orange',14000],['yellow',12000],['blue',8000]]);
    const dwell=w=>bands.get(w.alertLevel)||8000;
    const rank=w=>bands.get(w.alertLevel)||0;
    const key=w=>w.warningIdentity||[w.warningRegion,(w.label||w.text||'').replace(/[红橙黄蓝]色(?=预警|警报)/g,'')].join(':');
    const issued=w=>timestamp(w.issuedAt)||0;
    let pool=[],frame=null,dirty=false,expires=Infinity,verified=0;
    function update(payload,now){
      const status=payload.officialWarningStatus;
      const all=Array.isArray(payload.officialWarnings)?payload.officialWarnings:null;
      if(status==='empty'||status==='expired')pool=[];
      else if(all && (all.length||status!=='unavailable'))pool=all;
      else if(validOfficial(payload.warning,now))pool=[payload.warning]; // legacy single-card sender
      else if(status==='partial')pool=[]; // worker already merged any missing pages
      else if(status==='unavailable'||status==='stale'){
        pool=pool.map(w=>({...w,stale:true,status:'stale'}));
      }else return; // startup and independent weather/air fields are not withdrawals
      dirty=true;
    }
    function select(index,start){
      const row=pool[index],size=pool.length;
      frame={row,index,size,topRank:rank(pool[0]),startedAt:start,dwell:dwell(row),expiresAt:expires,
        nextAt:size>1?start+dwell(row):Infinity,
        peers:pool.slice(0,3).filter(w=>w!==row).slice(0,2)};
    }
    function read(now,mono,visible=true){
      if(!Number.isFinite(now)){
        frame=null;dirty=pool.length>0;return null;
      }
      if(dirty||now>=expires||now<verified){
        const latest=new Map(),old=frame;
        expires=Infinity;verified=0;
        for(const w of pool){
          if(!validOfficial(w,now)||w.withdrawn||(!w.explicitAction&&/解除|撤销|终止|取消/.test(w.text||'')))continue;
          const id=key(w),prior=latest.get(id);
          if(!prior||issued(w)>issued(prior)||issued(w)===issued(prior)&&prior.stale&&!w.stale)latest.set(id,w);
        }
        pool=[...latest.values()].sort((a,b)=>rank(b)-rank(a)||issued(b)-issued(a));
        for(const w of pool){
          expires=Math.min(expires,timestamp(w.expiresAt));
          verified=Math.max(verified,timestamp(w.updatedAt)||0);
        }
        dirty=false;
        if(!pool.length){frame=null;return null;}
        const match=old?pool.findIndex(w=>key(w)===key(old.row)&&w.alertLevel===old.row.alertLevel):-1;
        // Repeated forecasts and a refresh of the same list must not restart
        // slot one. Break in only for a newly higher top grade, not on every poll.
        const keep=match>=0 && old.size>1 && pool.length>1 && rank(pool[0])<=old.topRank;
        select(keep?match:0,keep?old.startedAt:mono);
      }
      if(frame&&visible&&mono>=frame.nextAt){
        // A suspended renderer never races through missed slots on wake.
        const start=mono-frame.nextAt<150?frame.nextAt:mono;
        select((frame.index+1)%pool.length,start);
      }
      return frame;
    }
    return Object.freeze({update,read});
  }
  function officialAdvisory(w){
    // Do not alter issued titles, times, sources, cancellation or warning levels.
    const name=String(w.label||w.shortLabel||w.text||'').replace(/\s+/g,'');
    if(w.withdrawn || /解除|取消|终止|撤销/.test(name))return '请留意最新通知，按现场指引通行';
    const kind=name.replace(/(?:蓝色|黄色|橙色|红色)?(?:预警|警报)(?:信号)?$/,'');
    // The screen is inside B1. Distinguish forecast risk on a passenger's
    // route from conditions here. Never report the floor or a road as flooded.
    switch(kind){
      case '暴雨':case '强降雨':case '内涝':
        return '车轮可能带入雨水，请留意脚下，慢行防滑';
      case '暴雪':case '大雪':case '雪灾':case '道路结雪':
        return '车轮可能带入雪水，请慢行，等车停稳再上车';
      case '道路结冰':case '冻雨':
        return '上车区如有水迹，请放慢脚步，扶稳再上车';
      case '雷暴大风':case '雷雨大风':case '雷暴':case '强对流':case '雷电':
        return '请在室内候车，留意现场通知，减少户外停留';
      case '大风':case '台风':return '请在候车区等车，离开车库后注意防风';
      case '低温冰冻':return '候车时注意保暖，照应好同行的老人和孩子';
      case '降温':case '强降温':case '寒潮':case '低温':case '严寒':
      case '低温冻害':case '持续低温':case '霜冻':case '寒冷':
        return '候车若觉冷，请添衣保暖，照应老人和孩子';
      case '高温':case '干热风':return '候车若感到闷热，请适时补水，留意身体状况';
      case '大雾':return '请在候车区等车，穿过车道前请停步看两侧';
      case '冰雹':return '请在室内候车，外出请留意现场指引';
      case '空气污染':case '重污染':case '霾':case '沙尘':case '沙尘暴':
        return '请留意目的地空气状况，减少户外停留';
      case '地质灾害':case '滑坡':case '泥石流':case '山洪灾害':
        return '如要前往山区，请先确认沿途通行情况';
      case '森林火险':case '草原火险':case '森林草原火险':
        return '如要前往林区或草地，请留意当地防火要求';
      case '海上大雾':case '海上大风':
        return '如需换乘船只，请先确认船班是否正常';
      case '干旱':return '候车时记得补水，随身物品请放在手边';
      default:return w.advisory||'请留意现场通知，听从工作人员指引';
    }
  }
  globalThis.B30Care=Object.freeze({freshness,weather,culture,createScheduler,validOfficial,updateOfficial,createWarningRotation,officialAdvisory,daily,termCopy,festivalCopy});
})();
