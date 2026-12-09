(() => {
  'use strict';
  const base=B30Calendar;
  const definitions=Object.freeze([
    {id:'mother',label:'母亲节',month:5,sunday:2,source:'Gregorian annual rule: second Sunday of May; mainland convention'},
    {id:'father',label:'父亲节',month:6,sunday:3,source:'Gregorian annual rule: third Sunday of June; mainland convention'},
    {id:'women',label:'妇女节',md:'03-08',source:'Gregorian annual date: March 8'},
    {id:'youth',label:'青年节',md:'05-04',source:'Gregorian annual date: May 4'},
    {id:'taiwan-retrocession',label:'台湾光复纪念日',md:'10-25',startsYear:2025,source:'https://www.gwytb.gov.cn/m/headline/202510/t20251024_12730264.htm'},
  ].map(e=>Object.freeze(e)));
  const labels=Object.freeze({...base.labels,...Object.fromEntries(definitions.map(e=>[e.id,e.label]))});
  function observanceDates(year) {
    if(!Number.isSafeInteger(year)||year<1||year>9999)return [];
    return definitions.filter(e=>!e.startsYear||year>=e.startsYear).map(e=>{
      let md=e.md;
      if(e.sunday){
        const first=new Date(0);first.setUTCHours(0,0,0,0);first.setUTCFullYear(year,e.month-1,1);
        const day=1+(7-first.getUTCDay())%7+7*(e.sunday-1);
        md=String(e.month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
      }
      return {...e,date:String(year).padStart(4,'0')+'-'+md,md};
    });
  }
  function calendar(now=Date.now(),smallYear='off') {
    const date=base.calendar(now,smallYear);
    const event=date.valid&&!date.solemn?observanceDates(date.year).find(e=>e.md===date.md):null;
    if(!event)return date;
    // These Gregorian rules do not extend the unverified lunar/solar-term tables.
    const term=date.term?'今日节气：'+date.term:'';
    return {...date,legacyEvent:date.event,event:event.id,holiday:'',theme:event.id,
      label:[event.label,term].filter(Boolean).join(' · '),skinKind:'festival',skinLabel:event.label,
      verified:true,traditionalDateVerified:date.verified,observance:true,observanceSource:event.source,
      source:[date.source,event.source].filter(Boolean).join(' | '),
      endsAt:Date.parse(base.parts(Number(now)+86400000).key+'T00:00:00+08:00')};
  }
  function resolve(value,now=Date.now()) {
    const settings=base.normalize(value),date=calendar(now,settings.smallYear);
    let mode=settings.mode;
    if(mode==='theme'&&!settings.pinned&&(!settings.expiresAt||now>=settings.expiresAt))mode='auto';
    if(mode==='theme'&&(date.solemn||!date.verified))mode='auto';
    const automaticTone=date.hour<0||date.hour>=6&&date.hour<18?'day':'night';
    const tone=mode==='day'||mode==='night'?mode:mode==='auto'||settings.tone==='auto'?automaticTone:settings.tone;
    const theme=mode==='original'?'original':mode==='theme'?settings.theme:mode==='day'||mode==='night'?'daily':date.theme;
    return {...date,mode,tone,actualTheme:date.theme,themePreview:mode==='theme'&&settings.theme!==date.theme,theme,annualSettings:settings};
  }
  function manualSettings(value,now=Date.now()) {
    const settings=base.normalize(value),date=calendar(now,settings.smallYear);
    return {...settings,expiresAt:date.theme===settings.theme?date.endsAt:date.valid?Date.parse(base.parts(Number(now)+86400000).key+'T00:00:00+08:00'):0};
  }
  function nextTransition(value,now=Date.now()) {
    const current=resolve(value,now),date=base.parts(now);
    if(!date.valid)return null;
    const candidates=[Date.parse(date.key+'T06:00:00+08:00'),Date.parse(date.key+'T18:00:00+08:00'),Date.parse(base.parts(now+86400000).key+'T00:00:00+08:00')];
    if(current.mode==='theme'&&!current.annualSettings.pinned&&current.annualSettings.expiresAt>now)candidates.push(current.annualSettings.expiresAt);
    const at=Math.min(...candidates.filter(t=>t>now));
    return Number.isFinite(at)?{at,presentation:resolve(value,at)}:null;
  }
  globalThis.B30Calendar=Object.freeze({...base,labels,calendar,resolve,manualSettings,nextTransition,observanceDefinitions:definitions,observanceDates});
})();
