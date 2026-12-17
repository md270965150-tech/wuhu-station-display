(() => {
  'use strict';
  // 2026–2030 date-only tables checked against the Hong Kong Observatory, 2026-12-15.
  // No lunar algorithm, holiday-length guess, or next-year reuse.
  const SOURCE = 'https://www.hko.gov.hk/tc/gts/time/calendar/text/files/T';
  const names = ['小寒','大寒','立春','雨水','惊蛰','春分','清明','谷雨','立夏','小满','芒种','夏至','小暑','大暑','立秋','处暑','白露','秋分','寒露','霜降','立冬','小雪','大雪','冬至'];
  const days = {
    2026:['01-05','01-20','02-04','02-18','03-05','03-20','04-05','04-20','05-05','05-21','06-05','06-21','07-07','07-23','08-07','08-23','09-07','09-23','10-08','10-23','11-07','11-22','12-07','12-22'],
    2027:['01-05','01-20','02-04','02-19','03-06','03-21','04-05','04-20','05-06','05-21','06-06','06-21','07-07','07-23','08-08','08-23','09-08','09-23','10-08','10-23','11-07','11-22','12-07','12-22'],
    2028:['01-06','01-20','02-04','02-19','03-05','03-20','04-04','04-19','05-05','05-20','06-05','06-21','07-06','07-22','08-07','08-22','09-07','09-22','10-08','10-23','11-07','11-22','12-06','12-21'],
    2029:['01-05','01-20','02-03','02-18','03-05','03-20','04-04','04-20','05-05','05-21','06-05','06-21','07-07','07-22','08-07','08-23','09-07','09-23','10-08','10-23','11-07','11-22','12-07','12-21'],
    2030:['01-05','01-20','02-04','02-18','03-05','03-20','04-05','04-20','05-05','05-21','06-05','06-21','07-07','07-23','08-07','08-23','09-07','09-23','10-08','10-23','11-07','11-22','12-07','12-22'],
  };
  const traditional = {
    2026:{laba:'01-26',smallNorth:'02-10',smallSouth:'02-11',eve:'02-16',spring:'02-17',lantern:'03-03','dragon-head':'03-20',qingming:'04-05',dragon:'06-19',qixi:'08-19',moon:'09-25',double:'10-18'},
    2027:{laba:'01-15',smallNorth:'01-30',smallSouth:'01-31',eve:'02-05',spring:'02-06',lantern:'02-20','dragon-head':'03-09',qingming:'04-05',dragon:'06-09',qixi:'08-08',moon:'09-15',double:'10-08'},
    2028:{'laba':'01-04','smallNorth':'01-19','smallSouth':'01-20','eve':'01-25','spring':'01-26','lantern':'02-09','dragon-head':'02-26','qingming':'04-04','dragon':'05-28','qixi':'08-26','moon':'10-03','double':'10-26'},
    2029:{'laba':'01-22','smallNorth':'02-06','smallSouth':'02-07','eve':'02-12','spring':'02-13','lantern':'02-27','dragon-head':'03-16','qingming':'04-04','dragon':'06-16','qixi':'08-16','moon':'09-22','double':'10-16'},
    2030:{'laba':'01-11','smallNorth':'01-26','smallSouth':'01-27','eve':'02-02','spring':'02-03','lantern':'02-17','dragon-head':'03-05','qingming':'04-05','dragon':'06-05','qixi':'08-05','moon':'09-12','double':'10-05'},
  };
  const labels={newyear:'元旦',spring:'春节',eve:'除夕','dragon-head':'二月二·龙抬头',lantern:'元宵',qingming:'清明',labor:'劳动节',dragon:'端午',qixi:'七夕',moon:'中秋',national:'国庆',double:'重阳',laba:'腊八',small:'小年'};
  const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
  const dateFmt=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'long',day:'numeric',weekday:'long'});
  // The display, weather, next transition and hints repeatedly ask for the
  // same two Beijing hours (today and tomorrow). No machine timezone, no
  // growth over a year, and no sharing of mutable results with callers.
  const hourCache=new Map();
  function parts(now=Date.now()) {
    if (typeof now!=='number' || !Number.isFinite(now) || Math.abs(now) > 8640000000000000) return {year:0,md:'',key:'',hour:-1,dateText:'日期待确认',valid:false};
    const slot=Math.floor(now/3600000);
    if(hourCache.has(slot))return {...hourCache.get(slot)};
    const p=Object.fromEntries(fmt.formatToParts(now).map(x=>[x.type,x.value]));
    const date={year:Number(p.year),md:p.month+'-'+p.day,key:p.year+'-'+p.month+'-'+p.day,hour:Number(p.hour),dateText:dateFmt.format(now),valid:true};
    if(now>=946684800000&&now<4102444800000){
      if(hourCache.size>=4)hourCache.delete(hourCache.keys().next().value);
      hourCache.set(slot,date);
    }
    return {...date};
  }
  function calendar(now=Date.now(),smallYear='off') {
    const p=parts(now), table=traditional[p.year]||{};
    const index=(days[p.year]||[]).indexOf(p.md), term=index<0?'':names[index];
    let event=Object.keys(table).find(k=>!k.startsWith('small')&&table[k]===p.md)||'';
    if (smallYear==='north'&&table.smallNorth===p.md || smallYear==='south'&&table.smallSouth===p.md) event='small';
    // A Gregorian New Year follows every Dec 31; no future lunar or leave data is inferred.
    const newYear=p.valid&&p.md==='01-01',verified=!!days[p.year]||newYear;
    if (newYear) event='newyear';
    if (verified && p.md==='05-01') event='labor';
    if (verified && p.md==='10-01') event='national';
    // Only this checked State Council window exists in this release.
    const holiday=p.year===2026&&p.md>='10-01'&&p.md<='10-07'?'national':'';
    const solemn=['09-18','12-13'].includes(p.md);
    const theme=solemn?'daily':event||holiday||'daily';
    const tags=[event?labels[event]:'',term?'今日节气：'+term:'',!event&&holiday?'国庆假期':''].filter(Boolean);
    return {...p,event,term,holiday,theme,solemn,label:tags.join(' · '),verified,
      source:days[p.year]?SOURCE+p.year+'c.txt':newYear?'Gregorian calendar':'',
      endsAt:p.valid?Date.parse((holiday?'2026-10-08':parts(Number(now)+86400000).key)+'T00:00:00+08:00'):0};
  }
  function normalize(value={}) {
    value=value && typeof value==='object' && !Array.isArray(value)?value:{};
    const modes=['auto','day','night','original','theme'];
    return {mode:modes.includes(value.mode)?value.mode:'auto',theme:Object.hasOwn(labels,value.theme)?value.theme:'national',
      tone:['auto','day','night'].includes(value.tone)?value.tone:'auto',smallYear:['north','south'].includes(value.smallYear)?value.smallYear:'off',
      pinned:value.pinned===true,expiresAt:Number.isSafeInteger(Number(value.expiresAt))&&Number(value.expiresAt)>0?Number(value.expiresAt):0};
  }
  // Every calendar layer decorates dates, not the tone, expiry or pin policy.
  // One source of truth for the operator panel, preload and public display.
  function presentationPolicy(normalize,calendar){
    function resolve(value,now=Date.now()) {
      const settings=normalize(value),date=calendar(now,settings.smallYear);
      let mode=settings.mode;
      if(mode==='theme'&&!settings.pinned&&(!settings.expiresAt||now>=settings.expiresAt))mode='auto';
      if(mode==='theme'&&(date.solemn||!date.verified))mode='auto';
      const automaticTone=date.hour<0||date.hour>=6&&date.hour<18?'day':'night';
      const tone=mode==='day'||mode==='night'?mode:mode==='auto'||settings.tone==='auto'?automaticTone:settings.tone;
      const theme=mode==='original'?'original':mode==='theme'?settings.theme:mode==='day'||mode==='night'?'daily':date.theme;
      return {...date,mode,tone,actualTheme:date.theme,themePreview:mode==='theme'&&settings.theme!==date.theme,theme,annualSettings:settings};
    }
    function manualSettings(value,now=Date.now()) {
      const settings=normalize(value),date=calendar(now,settings.smallYear);
      return {...settings,expiresAt:date.theme===settings.theme?date.endsAt:date.valid?Date.parse(parts(Number(now)+86400000).key+'T00:00:00+08:00'):0};
    }
    function nextTransition(value,now=Date.now()) {
      const current=resolve(value,now),date=parts(now);
      if(!date.valid)return null;
      const candidates=[Date.parse(date.key+'T06:00:00+08:00'),Date.parse(date.key+'T18:00:00+08:00'),Date.parse(parts(now+86400000).key+'T00:00:00+08:00')];
      if(current.mode==='theme'&&!current.annualSettings.pinned&&current.annualSettings.expiresAt>now)candidates.push(current.annualSettings.expiresAt);
      const at=Math.min(...candidates.filter(t=>t>now));
      return Number.isFinite(at)?{at,presentation:resolve(value,at)}:null;
    }
    return {resolve,manualSettings,nextTransition};
  }
  globalThis.B30Calendar=Object.freeze({parts,calendar,normalize,presentationPolicy,
    ...presentationPolicy(normalize,calendar),names,labels,days,traditional});
})();
