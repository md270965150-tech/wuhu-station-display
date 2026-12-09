(() => {
  'use strict';
  // Pure layout policy; the caller measures actual DOM text when a browser is available.
  function fit({wideMetadata=false,layout=()=>{},fits}) {
    let wide=wideMetadata;
    layout(1,wide);
    if(fits(42,50,1,wide?1856:1392))return {lines:1,wide,fontSize:42,lineHeight:50};
    layout(2,wide);
    if(!wide)for(let size=34;size>=22;size-=.5)if(fits(size,36,2,1392))return {lines:2,wide,fontSize:size,lineHeight:36};
    wide=true;layout(2,true);
    for(let size=24;size>=22;size-=.5)if(fits(size,26,2,1856))return {lines:2,wide,fontSize:size,lineHeight:26};
    return {lines:2,wide,fontSize:22,lineHeight:26,overflow:true};
  }
  globalThis.B30NewsPresentation=Object.freeze({fit});
})();
