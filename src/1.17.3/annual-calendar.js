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
  globalThis.B30Calendar=Object.freeze({...base,labels,normalize,calendar,
    ...base.presentationPolicy(normalize,calendar),annualThemeIds:Object.freeze(manifest.themes.map(e=>e.id))});
})();
