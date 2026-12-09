(() => {
  'use strict';
  const base=B30Calendar, manifest=B30AnnualManifest, entries=new Map(manifest.themes.map(e=>[e.id,e]));
  const termByName=new Map(manifest.terms.map(e=>[e.label,e.id]));
  const labels=Object.freeze({...base.labels,...Object.fromEntries(manifest.terms.map(e=>[e.id,e.label]))});
  function normalize(value={}) {
    const settings=base.normalize(value), raw=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
    return {...settings,theme:entries.has(raw.theme)?raw.theme:settings.theme};
  }
  function calendar(now=Date.now(),smallYear='off') {
    const date=base.calendar(now,smallYear);
    const theme=date.solemn?'daily':date.theme!=='daily'?date.theme:termByName.get(date.term)||'daily';
    return {...date,theme,skinKind:entries.get(theme)?.kind||'daily',skinLabel:entries.get(theme)?.label||'日常'};
  }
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
  globalThis.B30Calendar=Object.freeze({...base,labels,normalize,calendar,resolve,manualSettings,nextTransition,annualThemeIds:Object.freeze(manifest.themes.map(e=>e.id))});
})();
