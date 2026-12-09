(() => {
  'use strict';
  const base=B30Care;
  const copy=Object.freeze({
    mother:'今日母亲节，愿您与家人平安相伴；陪同家人出行，请放慢脚步',
    father:'今日父亲节，愿您与家人一路平安；上下车请彼此照应',
    women:'今日妇女节，愿每一份付出都被珍惜；祝您平安抵达',
    youth:'今日青年节，愿您新程顺遂；请沿人行通道有序通行',
    'taiwan-retrocession':'今日台湾光复纪念日；出行请有序候车，照看好随身行李',
  });
  const own=event=>Object.hasOwn(copy,event);
  function culture(c) {
    if(c.solemn)return null;
    if(!own(c.event))return base.culture(c);
    const text=copy[c.event];
    return {id:'culture-'+c.event,label:B30Calendar.labels[c.event],text,icon:'festival',semanticLines:[text],alertType:'normal'};
  }
  function enrich(item) {
    const event=String(item?.id||'').replace(/^culture-/,'');
    if(!own(event)||item.id!=='culture-'+event)return item;
    return item.text===copy[event]&&item.label===B30Calendar.labels[event]&&item.icon==='festival'?item:culture({event});
  }
  function createScheduler(saved={}) {
    let inner=base.createScheduler(saved);
    return {next(data,c,now=Date.now()){
      // The existing scheduler still owns weather priority, slots and cooldowns.
      // Its returned new-event placeholder is enriched before use/persistence.
      const original=inner.next(data,c,now),result=enrich(original);
      if(result!==original)inner=base.createScheduler({...inner.snapshot(),current:result});
      return result;
    },snapshot:()=>{const state=inner.snapshot();return {...state,current:enrich(state.current)};}};
  }
  globalThis.B30Care=Object.freeze({...base,culture,createScheduler,festivalCopy:Object.freeze({...base.festivalCopy,...copy}),observanceCopy:copy});
})();
