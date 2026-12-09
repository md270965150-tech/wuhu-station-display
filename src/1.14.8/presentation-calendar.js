(() => {
  'use strict';
  // Date-only tables checked against Hong Kong Observatory, 2026-10-04.
  // No lunar algorithm, holiday-length guess, or next-year reuse.
  const SOURCE = 'https://www.hko.gov.hk/tc/gts/time/calendar/text/files/T';
  const names = ['小寒','大寒','立春','雨水','惊蛰','春分','清明','谷雨','立夏','小满','芒种','夏至','小暑','大暑','立秋','处暑','白露','秋分','寒露','霜降','立冬','小雪','大雪','冬至'];
  const days = {
    2026:['01-05','01-20','02-04','02-18','03-05','03-20','04-05','04-20','05-05','05-21','06-05','06-21','07-07','07-23','08-07','08-23','09-07','09-23','10-08','10-23','11-07','11-22','12-07','12-22'],
    2027:['01-05','01-20','02-04','02-19','03-06','03-21','04-05','04-20','05-06','05-21','06-06','06-21','07-07','07-23','08-08','08-23','09-08','09-23','10-08','10-23','11-07','11-22','12-07','12-22'],
  };
  const traditional = {
    2026:{laba:'01-26',smallNorth:'02-10',smallSouth:'02-11',eve:'02-16',spring:'02-17',lantern:'03-03',qingming:'04-05',dragon:'06-19',qixi:'08-19',moon:'09-25',double:'10-18'},
    2027:{laba:'01-15',smallNorth:'01-30',smallSouth:'01-31',eve:'02-05',spring:'02-06',lantern:'02-20',qingming:'04-05',dragon:'06-09',qixi:'08-08',moon:'09-15',double:'10-08'},
  };
  const labels={newyear:'元旦',spring:'春节',eve:'除夕',lantern:'元宵',qingming:'清明',labor:'劳动节',dragon:'端午',qixi:'七夕',moon:'中秋',national:'国庆',double:'重阳',laba:'腊八',small:'小年'};
  const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
  const dateFmt=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'long',day:'numeric',weekday:'long'});
  function parts(now=Date.now()) {
    if (typeof now!=='number' || !Number.isFinite(now) || Math.abs(now) > 8640000000000000) return {year:0,md:'',key:'',hour:-1,dateText:'日期待确认',valid:false};
    const p=Object.fromEntries(fmt.formatToParts(now).map(x=>[x.type,x.value]));
    return {year:Number(p.year),md:p.month+'-'+p.day,key:p.year+'-'+p.month+'-'+p.day,hour:Number(p.hour),dateText:dateFmt.format(now),valid:true};
  }
  function calendar(now=Date.now(),smallYear='off') {
    const p=parts(now), table=traditional[p.year]||{};
    const index=(days[p.year]||[]).indexOf(p.md), term=index<0?'':names[index];
    let event=Object.keys(table).find(k=>!k.startsWith('small')&&table[k]===p.md)||'';
    if (smallYear==='north'&&table.smallNorth===p.md || smallYear==='south'&&table.smallSouth===p.md) event='small';
    const verified=!!days[p.year] || p.key==='2028-01-01';
    if (verified && p.md==='01-01') event='newyear';
    if (verified && p.md==='05-01') event='labor';
    if (verified && p.md==='10-01') event='national';
    // Only this checked State Council window exists in this release.
    const holiday=p.year===2026&&p.md>='10-01'&&p.md<='10-07'?'national':'';
    const solemn=['09-18','12-13'].includes(p.md);
    const theme=solemn?'daily':event==='eve'?'spring':event||holiday||'daily';
    const tags=[event?labels[event]:'',term?'今日节气：'+term:'',!event&&holiday?'国庆假期':''].filter(Boolean);
    return {...p,event,term,holiday,theme,solemn,label:tags.join(' · '),verified,
      source:days[p.year]?SOURCE+p.year+'c.txt':p.key==='2028-01-01'?'Gregorian calendar':'',
      endsAt:p.valid?Date.parse((holiday?'2026-10-08':parts(Number(now)+86400000).key)+'T00:00:00+08:00'):0};
  }
  function normalize(value={}) {
    value=value && typeof value==='object' && !Array.isArray(value)?value:{};
    const modes=['auto','day','night','original','theme'];
    return {mode:modes.includes(value.mode)?value.mode:'auto',theme:Object.keys(labels).filter(x=>x!=='eve').includes(value.theme)?value.theme:'national',
      tone:['auto','day','night'].includes(value.tone)?value.tone:'auto',smallYear:['north','south'].includes(value.smallYear)?value.smallYear:'off',
      pinned:value.pinned===true,expiresAt:Number.isSafeInteger(Number(value.expiresAt))&&Number(value.expiresAt)>0?Number(value.expiresAt):0};
  }
  function resolve(value,now=Date.now()) {
    const settings=normalize(value), c=calendar(now,settings.smallYear);
    let mode=settings.mode;
    if(mode==='theme'&&!settings.pinned&&(!settings.expiresAt||now>=settings.expiresAt)) mode='auto';
    if(mode==='theme'&&(c.solemn||!c.verified))mode='auto';
    const automaticTone=c.hour<0||c.hour>=6&&c.hour<18?'day':'night';
    const tone=mode==='day'||mode==='night'?mode:mode==='auto'||settings.tone==='auto'?automaticTone:settings.tone;
    return {...c,mode,tone,actualTheme:c.theme,themePreview:mode==='theme'&&settings.theme!==c.theme,theme:mode==='original'?'original':mode==='theme'?settings.theme:mode==='day'||mode==='night'?'daily':c.theme};
  }
  function manualSettings(value,now=Date.now()) {
    const settings=normalize(value),c=calendar(now,settings.smallYear);
    return {...settings,expiresAt:c.theme===settings.theme?c.endsAt:c.valid?Date.parse(parts(Number(now)+86400000).key+'T00:00:00+08:00'):0};
  }
  globalThis.B30Calendar=Object.freeze({parts,calendar,normalize,resolve,manualSettings,names,labels,days,traditional});
})();
