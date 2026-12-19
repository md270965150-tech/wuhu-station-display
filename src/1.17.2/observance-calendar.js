(() => {
  'use strict';
  const base=B30Calendar;
  const definitions=Object.freeze([
    {id:'mother',label:'母亲节',month:5,sunday:2,source:'Gregorian annual rule: second Sunday of May; mainland convention'},
    {id:'father',label:'父亲节',month:6,sunday:3,source:'Gregorian annual rule: third Sunday of June; mainland convention'},
    {id:'women',label:'妇女节',md:'03-08',source:'Gregorian annual date: March 8'},
    {id:'youth',label:'青年节',md:'05-04',source:'Gregorian annual date: May 4'},
    {id:'taiwan-retrocession',label:'台湾光复纪念日',md:'10-25',startsYear:2025,source:'https://www.gwytb.gov.cn/m/headline/202510/t20251024_12730264.htm'},
    // Additional civic/cultural dates, not statutory leave or authority advisories.
    ...[
      ['children-day','儿童节','06-01'],['teachers-day','教师节','09-10'],
      ['arbor-day','植树节','03-12'],['cpc-day','建党纪念日','07-01'],
      ['army-day','建军节','08-01'],['valentine','情人节','02-14'],
      ['christmas-eve','平安夜','12-24',18],['christmas','圣诞节','12-25'],
      ['year-end','跨年夜','12-31',18],
    ].map(([id,label,md,fromHour=0])=>({id,label,md,fromHour,secondary:true,source:'Gregorian annual date: '+md})),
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
  // The board asks for this on every clock refresh. Keep only the active year;
  // public observanceDates() still returns independent records on every call.
  let cachedYear, cachedDates=[];
  function datesForYear(year) {
    if(year!==cachedYear){cachedDates=observanceDates(year);cachedYear=year;}
    return cachedDates;
  }
  function calendar(now=Date.now(),smallYear='off') {
    const date=base.calendar(now,smallYear);
    // Keep established priorities. New Gregorian observances never displace a
    // verified traditional festival, national holiday, or solemn-day protection.
    const event=date.valid&&!date.solemn?datesForYear(date.year).find(e=>e.md===date.md
      &&date.hour>=(e.fromHour||0)&&!(e.secondary&&(date.event||date.holiday))):null;
    if(!event)return date;
    // These Gregorian rules do not extend the unverified lunar/solar-term tables.
    const term=date.term?'今日节气：'+date.term:'';
    return {...date,legacyEvent:date.event,event:event.id,holiday:'',theme:event.id,
      label:[event.label,term].filter(Boolean).join(' · '),skinKind:'festival',skinLabel:event.label,
      verified:true,traditionalDateVerified:date.verified,observance:true,observanceSource:event.source,
      source:[date.source,event.source].filter(Boolean).join(' | '),
      endsAt:Date.parse(base.parts(Number(now)+86400000).key+'T00:00:00+08:00')};
  }
  globalThis.B30Calendar=Object.freeze({...base,labels,calendar,
    ...base.presentationPolicy(base.normalize,calendar),observanceDefinitions:definitions,observanceDates});
})();
