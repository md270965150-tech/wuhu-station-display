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
  const daily=[
    ['plate','乘车提示','请核对车牌和分区，待车辆停稳后有序上车','info'],
    ['luggage','行李提醒','行李请放在身边，留出通道，出发前再检查一遍','bag'],
    ['walk','安全通行','请沿人行通道通行，不在车道内等候或停留','walk'],
    ['wait','有序候车','车辆未到时，请在候车区等候，留意订单与屏幕更新','info'],
    ['yield','上下车让行','如有乘客下车，请先留出通行空间，再依次上车','arrows'],
    ['children','同行儿童','请牵好同行儿童，候车时不追逐，通行时留意来车','heart'],
    ['elder','陪伴长者','陪同长者出行，请放慢脚步，上下车多照应','heart'],
    ['destination','到达后查漏','到达目的地后，请带齐手机、证件和行李','bag'],
    ['comfort','温馨提醒','候车时如感到凉意，请按需添衣','heart'],
    ['night','夜间乘车','夜间乘车，请核对车牌和分区，照看好随身行李','moon'],
  ];
  const weatherCopy={
    stale:'天气信息暂未更新，请留意天气变化和现场指引',thunder:'室外有雷雨，请有序候车，后续户外行程注意防雷避雨',ice:'室外有冰冻天气，入口如有湿滑，请放慢脚步',snow:'室外有雨雪，请收好雨具，上下车放慢脚步',
    'heavy-rain':'室外雨势较大，后续行程如遇积水，请绕行并留意指引',wind:'室外风力较大，请收好随身物品，离站后注意防风',rain:'室外有雨，请收好雨具，入口如有湿滑请慢行',fog:'室外有雾，后续行程请留意路况，站内沿人行通道通行',
    'high-heat':'室外天气炎热，请适时补水，后续户外行程注意防暑',cold:'室外天气寒冷，离站前请添衣，照顾好同行老人和儿童',air:'室外颗粒物较多，后续户外行程请按需做好防护','upcoming-rain':'未来几小时室外可能有雨，请为后续行程备好雨具',uv:'室外紫外线较强，后续户外行程请注意遮阳防晒',cool:'候车时如感到凉意，请按需添衣'};
  const termCopy=['愿您一路平安；候车时如感到凉意，请按需添衣','愿您旅途安稳；离站前请按实际天气添减衣物','愿您新程顺遂；上车前请核对车牌和分区','如带有雨具，请收好后上车，留意脚下','愿您出行顺遂；请照看好同行儿童','愿您一路从容；上下车请依次通行','平安相伴；请照看好同行家人和随身行李','入口如有湿滑，请放慢脚步','愿您旅途舒心；出发前请检查随身物品','愿您一路顺意；行李放在身边，通道留给大家','愿您忙而有序；请沿人行通道前往上车点','后续户外行程如遇炎热，请注意补水防暑','请按实际天气，为后续行程做好防暑准备','候车时请适时补水，后续户外行程留意天气','愿您一路安稳；请按实际天气添减衣物','如仍感炎热，请按需补水，照顾好自己','候车时如感到凉意，请按需添衣','愿您旅途平安；上下车请留意脚下','如感到凉意，请按需添衣，照顾好同行家人','愿您一路安稳；候车时请照看好随身行李','愿您一路安好；离站前请按实际天气添减衣物','后续行程如遇雨雪，请慢行防滑','后续行程如遇积雪结冰，请避开危险路段','愿您平安抵达；上车前请核对车牌和分区'];
  const festivalCopy={newyear:'新年好，愿您平安顺遂；请有序候车，核对车牌后上车',eve:'除夕团圆，平安相伴；请照看好同行家人和随身行李',spring:'新春快乐，愿您一路平安；请核对车牌和分区，有序上车',lantern:'元宵佳节，愿您团圆安好；上下车请留意脚下',labor:'劳动节快乐，致敬每一份付出；愿您出行平安',dragon:'端午安康，愿您一路平安；请等车辆停稳后有序上车',qixi:'今日七夕，愿美好相伴，平安抵达',moon:'中秋佳节，愿您团圆安好；出发前请检查随身行李',national:'国庆节快乐，愿您一路平安；请核对车牌和分区',double:'重阳安康；陪同长者出行，请放慢脚步，上下车多照应',laba:'今日腊八，愿您平安顺遂；候车时如感到凉意，请按需添衣',small:'小年纳福，愿您归途平安；请保管好随身行李'};
  function item(id,label,text,icon='info'){return {id,label,text,icon,semanticLines:[text],alertType:'normal'};}
  function culture(c){
    if(c.solemn)return null;
    // Qingming shares a single solar-term candidate, never duplicated.
    if(c.event&&c.event!=='qingming')return item('culture-'+c.event,B30Calendar.labels[c.event],festivalCopy[c.event],'festival');
    if(c.term)return item('term-'+c.term,'节气提醒','今日节气：'+c.term+'；'+termCopy[B30Calendar.names.indexOf(c.term)],'calendar');
    if(c.holiday)return item('holiday-national','国庆假期',c.hour>=6&&c.hour<18?'国庆假期，祝您出行愉快；请有序候车，照看好同行家人':'国庆假期，祝您一路平安；请照看好行李，如感到凉意请按需添衣','festival');
    return null;
  }
  function weather(data,now){
    if(!freshness(data,now).fresh)return item('stale','天气提醒',weatherCopy.stale);
    const a=B30WeatherAdvice.select(data,now);
    let id=a.id;
    if(['normal','night'].includes(id)){
      const val=data.apparentTemperature===null||data.apparentTemperature===undefined||data.apparentTemperature===''?data.temperature:data.apparentTemperature;
      if(val!==null&&val!==undefined&&val!==''&&Number.isFinite(Number(val))&&Number(val)<=20)id='cool';else return null;
    }
    return {...item(id,a.label,weatherCopy[id]||a.text),alertType:a.type,severe:a.severe,priority:a.priority};
  }
  function createScheduler(saved={}){
    saved=saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{};
    const cooldowns=Object.fromEntries(Object.entries(saved.cooldowns||{}).filter(([k,v])=>k.length<100&&timestamp(v)!==null));
    let state={day:'',slot:-1,lastId:'',lastAt:0,lastCultureAt:0,...saved,cooldowns};
    function groups(text){return [/车牌|分区/.test(text)?'plate':'',/人行通道/.test(text)?'walk':'',/行李|随身物品|手机、证件/.test(text)?'bags':'',/添衣|凉意|保暖/.test(text)?'clothing':''].filter(Boolean);}
    function remember(next,slot,signature,now){
      state.slot=slot;state.signature=signature;state.lastId=next.id;state.lastAt=now;state.cooldowns[next.id]=now;state.current=next;
      return next;
    }
    return {next(data,c,now=Date.now()){
      const slot=Math.floor(now/15000), w=weather(data,now);
      if(state.day!==c.key)state={day:c.key,slot:-1,lastId:'',lastAt:0,lastCultureAt:0,cooldowns:{}};
      const cultural=culture(c),signature=JSON.stringify([c.key,c.event,c.term,c.holiday,c.hour>=6&&c.hour<18,w?.id,w?.severe]);
      const changed=state.signature!==signature;
      // Higher-risk weather is held; never replaced by a blessing.
      if(w?.severe)return remember(w,slot,signature,now);
      if(!changed&&state.slot===slot&&state.current)return state.current;
      const pos=((slot%24)+24)%24;
      let next;
      // A weather transition takes effect in this tick, not at the next slot.
      if(w&&(changed||pos%3===0))next=w;
      else if(cultural&&pos%12===1&&now-state.lastCultureAt>=180000&&state.lastId!==cultural.id){next=cultural;state.lastCultureAt=now;}
      else {
        let i=pos===7?5:pos===19?6:pos===23?7:pos===11&&(!w||w.id==='stale')?8:pos%5;
        if(i===0&&c.hour<6||i===0&&c.hour>=18)i=9;
        // Cooldown across redraw, day/night switch and browser refresh.
        const previousGroups=groups(state.current?.text||'');
        const options=[i,...[0,1,2,3,4].filter(n=>n!==i)].filter(n=>!groups(daily[n][2]).some(g=>previousGroups.includes(g)));
        const eligible=options.length?options:[0,1,2,3,4];
        i=eligible.find(n=>now-(state.cooldowns[daily[n][0]]||0)>=180000)??eligible.reduce((old,n)=>(state.cooldowns[daily[n][0]]||0)<(state.cooldowns[daily[old][0]]||0)?n:old,eligible[0]);
        next=item(...daily[i]);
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
    if(['empty','expired'].includes(payload.officialWarningStatus)||!validOfficial(previous,now))return null;
    return {...previous,...(['unavailable','stale'].includes(payload.officialWarningStatus)?{stale:true}: {})};
  }
  function officialAdvisory(w){
    // Only the separate passenger action copy changes; official identity/body remain intact.
    if(/大风|台风/.test(w.label||w.text||''))return '室外如有大风，离站后注意防风，保管好随身物品';
    if(/冰雹/.test(w.label||w.text||''))return '后续户外行程留意冰雹风险，请按现场指引有序候车';
    return w.advisory||'';
  }
  globalThis.B30Care=Object.freeze({freshness,weather,culture,createScheduler,validOfficial,updateOfficial,officialAdvisory,daily,termCopy,festivalCopy});
})();
