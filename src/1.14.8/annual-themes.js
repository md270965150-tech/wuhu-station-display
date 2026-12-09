(() => {
  'use strict';
  const base=B30Themes, manifest=B30AnnualManifest, entries=new Map(manifest.themes.map(e=>[e.id,e]));
  const themes=Object.freeze({...base.themes,...Object.fromEntries(manifest.themes.filter(e=>e.kind==='term').map(e=>[e.id,[e.label+' · 安好出行','#b7751a','#fff9ed','']]))});
  const cache=new Map(), failed=new Map();
  let activeStage=null,current=null,currentURL='',nextURL='',generation=0;
  const stats={requests:0,decodes:0,evictions:0,failures:0,maxCacheRecords:0,maxRetainedDecodedBytes:0,errors:[]};
  const css=[
    '.stage.modern[data-annual-state=ready]::before{content:"";position:absolute;inset:0;z-index:-1;background-image:var(--annual-background);background-position:center;background-size:100% 100%;background-repeat:no-repeat;pointer-events:none}',
    '.stage.modern[data-annual-state=ready] .topbar{background:transparent;box-shadow:none}',
    '.stage.modern[data-annual-state] .theme-ornament{display:none}',
    // Shared day/night illustrations have bright clock corners. Stroke the glyphs only,
    // not their container, so neither time nor status ever paints a rectangular plate.
    '.stage.modern[data-annual-state=ready] .screen-clock,.stage.modern[data-annual-state=ready] .connection{background:none;box-shadow:none}',
    '.stage.modern[data-annual-state=ready] .screen-clock{--clock-edge:#fff9eede;color:#152033;paint-order:stroke fill;-webkit-text-stroke:1.25px var(--clock-edge);text-shadow:0 0 1px var(--clock-edge)}',
    '.stage.modern[data-annual-state=ready] .screen-clock-value{color:#101827}',
    '.stage.modern[data-annual-state=ready] .screen-clock-label,.stage.modern[data-annual-state=ready] .screen-date{color:#20324a}',
    '.stage.modern[data-annual-state=ready] .screen-date-label{color:#51340b}',
    '.stage.modern[data-annual-state=ready] .screen-title,.stage.modern[data-annual-state=ready] .screen-reminder{width:max-content;max-width:100%;margin-inline:auto;padding-inline:8px;border-radius:8px;color:#101827;background:#fffdf8e6;text-shadow:0 1px 2px #fffaf0}',
    '.stage.modern[data-annual-state=ready] .connection{--status-ink:#101827;--status-edge:#fff9ee;color:var(--status-ink)}',
    // These four original drawings carry dark red ornament behind the upper-right text.
    '.stage.modern[data-annual-state=ready]:is([data-theme=spring],[data-theme=small],[data-theme=lantern],[data-theme=national]) .connection{--status-ink:#fffaf0;--status-edge:#302023}',
    '.stage.modern[data-annual-state=ready] #connection-text{color:var(--status-ink);paint-order:stroke fill;-webkit-text-stroke:2px var(--status-edge);text-shadow:0 0 1px var(--status-edge)}',
    '.stage.modern[data-annual-state=ready] .connection-dot{outline:1px solid #fff9ee;box-shadow:0 0 0 2px #182435c9}',
    '.stage.modern[data-annual-state=ready] .zones{background:transparent}',
    '.stage.modern[data-annual-state=ready] .zones::after{background:#c9b88966}',
    '.stage.modern[data-annual-state=ready] .zone-header{border-radius:14px 14px 0 0;box-shadow:0 0 0 2px var(--surface),0 0 0 3px var(--line)}',
    '.stage.modern[data-annual-state=ready] .vehicle-list,.stage.modern[data-annual-state=ready] .zone-empty{background:var(--surface);border-radius:0 0 14px 14px;box-shadow:0 0 0 2px var(--surface),0 0 0 3px var(--line),0 4px 14px #735a2022}',
    '.stage.modern[data-annual-state=ready] .vehicle-row{background:var(--surface);border-color:var(--line)}',
    '.stage.modern[data-annual-state=ready] .vehicle-row:nth-child(even):not(.empty){background:var(--row)}',
    '.stage.modern[data-annual-state=ready] .vehicle-row.is-current{background:var(--row)}',
    '.stage.modern[data-annual-state=ready] .departure-strip{background:var(--annual-panel);border-color:var(--line)}',
    '.stage.modern[data-annual-state=ready] .info-footer{background:transparent}',
    '.stage.modern[data-annual-state=ready] .weather-primary{background:var(--annual-panel)}',
    '.stage.modern[data-annual-state=ready] .weather-warning[data-official=false]{background:var(--annual-care)}',
    '.stage.modern[data-annual-state=ready] .bulletin{background:var(--annual-news)}',
    '.stage.modern[data-annual-state=ready] .theme-badge{color:#fffaf0;background:linear-gradient(180deg,#d79527,#b76b0b);border-color:#e6b45c;box-shadow:inset 0 1px #f7dd9f,0 1px 4px #d7af6855}',
    '.stage.modern[data-annual-state=ready][data-tone=night] .theme-badge{color:#ffe9b3;background:#72521fe8;box-shadow:none}'
  ].join('\n');
  function palette(stage,tone){
    const night=tone==='night',vars=night?{surface:'#071f36',ink:'#f5f8ff',secondary:'#c5ddf5',line:'#3b5d78',row:'#0b2c49',tint:'#09243c',accent:'#f2c977','clock-surface':'#071f36f2','annual-panel':'#071f36f2','annual-care':'#09243cf2','annual-news':'#071f36ed'}:{surface:'#fffdf9',ink:'#101827',secondary:'#183c6c',line:'#e7d4ad',row:'#fcf5e7',tint:'#fff9ed',accent:'#b7751a','clock-surface':'#fffdf8f5','annual-panel':'#fffdf7f2','annual-care':'#fff9eef2','annual-news':'#fff9eceb'};
    for(const [key,value] of Object.entries(vars))stage.style.setProperty('--'+key,value);
  }
  function choose(entry,tone){
    if(!entry?.verified)return null;
    const path=entry.art?.[tone]||entry.art?.shared;
    if(typeof path!=='string'||!/^annual-assets\/[a-z0-9][a-z0-9._-]*\.webp$/.test(path))return null;
    return {url:chrome.runtime.getURL(path)+(entry.sha256?'?sha='+entry.sha256:''),entry};
  }
  function memory(){
    const retained=[...cache.values()].filter(r=>r.state==='ready').reduce((n,r)=>n+r.width*r.height*4,0);
    stats.maxCacheRecords=Math.max(stats.maxCacheRecords,cache.size);stats.maxRetainedDecodedBytes=Math.max(stats.maxRetainedDecodedBytes,retained);
    return retained;
  }
  function evictExcept(wanted){
    for(const [key,record] of cache)if(!wanted.has(key)){cache.delete(key);record.cancelled=true;record.image.onload=null;record.image.onerror=null;if(record.state==='loading')record.image.src='';record.settle?.();record.image=null;stats.evictions++;}
    memory();
  }
  function error(url,reason){
    failed.set(url,reason);stats.failures++;if(stats.errors.length<64)stats.errors.push({reason});
  }
  function load(asset){
    if(cache.has(asset.url))return cache.get(asset.url);
    if(failed.has(asset.url))return {state:'failed',promise:Promise.resolve({state:'failed'})};
    stats.requests++;
    const record={url:asset.url,state:'loading',image:new Image(),cancelled:false,width:0,height:0,loadMs:null,decodeMs:null,start:performance.now()};
    record.promise=new Promise(resolve=>{
      let settled=false;record.settle=()=>{if(!settled){settled=true;resolve(record);}};
      record.image.onload=async()=>{
        record.loadMs=performance.now()-record.start;const image=record.image,start=performance.now();
        try{await image.decode();if(record.cancelled)return;record.decodeMs=performance.now()-start;record.width=image.naturalWidth;record.height=image.naturalHeight;if(record.width!==manifest.canvas.width||record.height!==manifest.canvas.height)throw Error('canvas-size-mismatch');record.state='ready';stats.decodes++;}
        catch(e){if(!record.cancelled){record.state='failed';error(asset.url,String(e?.message||e));}}
        finally{memory();record.settle();}
      };
      record.image.onerror=()=>{if(!record.cancelled){record.state='failed';error(asset.url,'image-load-failed');}record.settle();};
      record.image.src=asset.url;
    });
    cache.set(asset.url,record);memory();return record;
  }
  function snapshot(){
    const retainedDecodedBytes=memory();
    return {...stats,errors:stats.errors.map(e=>({...e})),state:activeStage?.dataset.annualState||'inactive',requestedTheme:current?.theme||'',renderedTheme:activeStage?.dataset.theme||'',tone:current?.tone||'',cacheRecords:cache.size,retainedDecodedBytes,theoreticalTwoImagesBytes:manifest.canvas.width*manifest.canvas.height*4*2,nextResource:nextURL?{ready:cache.get(nextURL)?.state==='ready'}:null,records:[...cache.values()].map(r=>({state:r.state,width:r.width,height:r.height,loadMs:r.loadMs,decodeMs:r.decodeMs}))};
  }
  function futureAsset(c){
    const next=B30Calendar.nextTransition(c.annualSettings||{},Date.now());
    return next?choose(entries.get(next.presentation.theme),next.presentation.tone):null;
  }
  function setState(stage,state){stage.dataset.annualState=state;stage.style.setProperty('--annual-background','none');}
  function prefetch(c){
    const next=futureAsset(c);nextURL=next&&next.url!==currentURL?next.url:'';
    evictExcept(new Set([currentURL,nextURL].filter(Boolean)));
    if(nextURL)load(next);
  }
  function apply(stage,c){
    activeStage=stage;current=c;const ticket=++generation,entry=entries.get(c.theme);
    const label=entry?entry.kind==='term'?entry.label+' · 安好出行':base.themes[c.theme]?.[0]||entry.label:base.themes[c.theme]?.[0]||'日常';
    base.apply(stage,{...c,theme:c.theme==='original'?'original':'daily'});
    stage.dataset.requestedTheme=c.theme;setState(stage,entry?'fallback':'inactive');
    const asset=choose(entry,c.tone);currentURL=asset?.url||'';
    const next=futureAsset(c);nextURL=next&&next.url!==currentURL?next.url:'';
    evictExcept(new Set([currentURL,nextURL].filter(Boolean)));
    if(!asset){prefetch(c);return label;}
    setState(stage,'loading');
    const record=load(asset),finish=r=>{
      if(ticket!==generation||activeStage!==stage||current?.theme!==c.theme||current?.tone!==c.tone)return;
      if(r.cancelled||r.state!=='ready'){setState(stage,'fallback');return;}
      stage.dataset.theme=c.theme;stage.dataset.tone=c.tone;palette(stage,c.tone);stage.style.setProperty('--annual-background','url("'+asset.url+'")');stage.dataset.annualState='ready';
    };
    if(record.state==='loading')record.promise.then(finish);else finish(record);
    prefetch(c);return label;
  }
  chrome.storage?.onChanged?.addListener((changes,area)=>{
    if(area==='local'&&changes.b30PresentationSettingsV191&&activeStage)queueMicrotask(()=>{if(current)prefetch(B30Calendar.resolve(changes.b30PresentationSettingsV191.newValue));});
  });
  globalThis.B30AnnualResources=Object.freeze({snapshot,manifestVersion:manifest.schema_version});
  globalThis.B30Themes=Object.freeze({...base,themes,css:base.css+css,apply,decoration:theme=>entries.get(theme)?.kind==='term'?'':base.decoration(theme)});
})();
