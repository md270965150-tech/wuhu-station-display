/* 芜湖站天气｜日间紫外线指引。原创矢量图稿；无网络、字体及位图依赖。
   强度用上游的 WHO 五级文字与色点表达；这里的五枚图形是站点的视觉设计。 */
(function (root, init) {
  const api = init();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.B30UvArt = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  const meta = Object.freeze([
    Object.freeze({ id:'low', name:'柔和日光', label:'弱', min:0, max:2 }),
    Object.freeze({ id:'moderate', name:'宽檐遮阳帽', label:'中等', min:3, max:5 }),
    Object.freeze({ id:'high', name:'遮阳帽与太阳镜', label:'强', min:6, max:7 }),
    Object.freeze({ id:'very-high', name:'到廊檐下遮阴', label:'很强', min:8, max:10 }),
    Object.freeze({ id:'extreme', name:'避开正午户外日晒', label:'极强', min:11, max:null })
  ]);
  function getLevel(index) {
    if (typeof index!=='number'||!Number.isFinite(index)||index<0) return null;
    const rounded=Math.round(index);
    return meta.find(x=>rounded>=x.min&&(x.max===null||rounded<=x.max)) || null;
  }
  // 无 ID、渐变或外部资源，可在同一 DOM 中安全重复插入。
  // 统一品字形配重：深轮廓 / 浅面 / 投影，缩小后仍保留可辨的剪影。
  function draw(which,n) {
    const ink=n?'#C0D7E8':'#274354', sunInk=n?'#F0C76E':'#997034',
          cream=n?'#FDE8A3':'#FFE8A0', sunGold=n?'#EBBA62':'#E8B35B',
          faint=n?'#567085':'#C3D2D9';
    const parts=[];
    const path=(d,fill='none',stroke='none',w=2.25)=>parts.push('<path d="'+d+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+w+'"/>');
    const ellipse=(cx,cy,rx,ry,fill,stroke='none',w=2.25)=>parts.push('<ellipse cx="'+cx+'" cy="'+cy+'" rx="'+rx+'" ry="'+ry+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+w+'"/>');
    // 外置小太阳给后两枚共用，言明是室外日照，不是雨伞、房屋服务点。
    function littleSun(cx,cy) {
      ellipse(cx,cy,3.8,3.8,cream,sunInk,1.6);
      path('M'+cx+' '+(cy-7.1)+'v-2.1m5.2 4.3 2-1.7m-.1 6.8h2.7','none',sunInk,1.7);
    }
    if(which==='low'){
      const leafInk=n?'#BAD6A2':'#59775B';
      // 舒展的八道日芒；留出大块负空间，无帽、伞等防护暗示。
      path('M28 4.7v5.1m16.5 1.7-3.7 3.7m10.5 12.5h-5m-2.9 16.1-3.6-3.6M28 46.1v5m-16.5-7.3 3.6-3.6M4.7 27.7h5m1.8-16.2 3.7 3.7','none',leafInk,3.0);
      ellipse(28,27.9,13.1,13.1,cream,sunInk,2.4);
      path('M16.4 32.7c2.1 4.9 6.4 7.8 11.6 7.8 7 0 12.5-5.2 12.8-12.4-2.3 4.1-6.1 6.8-11.6 7.7-4.6.8-8.4-.2-12.8-3.1Z',sunGold);
      path('M20.4 25.3a8.8 8.8 0 0 1 6.3-5.9','none',n?'#FFF4D6':'#FFF8DA',2.5);
    }else if(which==='moderate'){
      const outline=n?'#F1D7A2':'#5F5140', straw=n?'#EBC88E':'#F0D5A5', brim=n?'#FFF0C7':'#FAE7BE',
            band=n?'#78664D':'#8A7351', shadow=n?'#AB8559':'#B49164';
      // 低饱和草编帽：凹冠、帽带与翻檐的弧度由三片面而非密集排线表达。
      path('M3.2 32.4c4.4-.8 9.6-3.3 14.7-6.1 5.5-3 11.6-3.7 17.6-1.2 6.5 2.7 10.9 6.1 16.9 5.6 1.3 4.8-4.1 8.2-11.1 10.2-8.1 2.4-19.4 2.2-27.8.3-6.9-1.6-11.4-4.7-10.3-8.8Z',brim,outline,2.4);
      path('M4.3 34.5c6.2 3.5 17.4 4.3 25.5 3.7 9-.6 16.4-2.5 22.5-6.4-.5 4.8-9.8 9.4-20.1 10.2-12.3 1.1-25.1-.7-27.9-7.5Z',shadow);
      path('M13.4 30.3 18 16.8c1.3-3.9 3.6-5.7 6.4-4.3 2 1 4.2 1.1 6.6-.5 3.2-2.1 6.4-.4 7.5 3.4l4.9 15.5c-7.1 3.9-22.9 4.5-30-.6Z',straw,outline,2.4);
      path('m15.4 24.1-1.8 5.7c6.8 4.6 22.1 4.7 29.6.7l-1.7-5.5c-7.7 4-19.5 4.2-26.1-.9Z',band,outline,1.35);
      path('m32.1 28.6 3.4-.6.7 3.6-3.5.8Z',n?'#FFE58D':'#FCD54C',outline,1.0);
      path('m21.8 20.1 1.1-3.2','none',brim,2.15);
    }else if(which==='high'){
      const orange=n?'#E9AA70':'#ECC499', edge=n?'#EDD9C3':'#5E4A3B', brim=n?'#F6CF97':'#F5DBAB',
           band=n?'#BD693D':'#BA683F', lens=n?'#304D68':'#26485A', glint=n?'#BFDEE3':'#BCDCE0';
      // 帽檐和墨镜采用搭接而非并置；镜片是同一镜架的两块实体。
      path('M10.5 26.9 15 16c1.3-3.2 3.6-5.2 7-5.2 1.6.1 3 .8 4.6.8 1.8 0 3.3-1.2 5.8-.8 4.6.7 6.4 5.1 8.1 9l2.7 6.7Z',orange,edge,2.3);
      path('m12.7 21.1-2.5 6.1 33.6.6-2.4-6.5c-8.8 3.1-20.2 2.9-28.7-.2Z',band,edge,1.35);
      path('M3.6 27.9c5.7-.6 8.2-1.4 12.7-1.9 8.4.8 17.6 1.1 24-.5 4.6.1 8.4.9 12.4 2.4.4 3.1-5.7 6.2-17.7 6.8-15.9.9-26.9-1.5-31.6-4.8-.7-.7-.5-1.8.2-2Z',brim,edge,2.35);
      path('M9.6 34.5 12 33.2c3.9-.2 8.7.3 12.1.7 1.6.2 1.9 1.1 3.3 1.1 1.6 0 1.9-1 3.8-1.4 3.6-.6 8.2-1 12.2-.8l2.2 1.3-.8 2.4-1.4.8c-.8 5.6-2.6 8-7.2 8.4-4.7.4-7-1.4-8-6.9l-2.1.1c-.9 5.2-3.3 7.4-7.9 6.9-4.9-.5-6.5-3.2-7-8.5l-1.4-.8Z',lens,n?'#AEC6D3':'#193748',1.9);
      path('m15.5 39 .9-2.1 3.7.2m13.1 1.6 1-2 3.4-.3','none',glint,1.8);
    }else if(which==='very-high'){
      const red=n?'#EAAA93':'#E6A18F', eave=n?'#EDC8AA':'#F6D2B7',
            trim=n?'#D99883':'#B96A57', shade=n?'#4B6779':'#BCD0D2';
      littleSun(44.2,11.5);
      path('m7.4 44.3 16.1-6.2 23.2 1-8.1 7.1-29.4.3Z',shade);
      path('M12.3 26v18.4m28.1-18.6v15.5','none',ink,3.3);
      // 三片简洁的织物屋檐与两根细柱，内部完全敞开。
      path('M7 22.5 17.6 12l17.1 1.3 11.4 10.3-3.9 3.3-29.5.2Z',red,ink,2.3);
      path('m14.8 22.1 7.5-9.4 6.1.5-4.5 9.2Zm17.5.6-.5-9 2.8.2 6.7 9.1Z',eave);
      path('m6.9 22.3 39.6 1.1-.1 4.4c-2.1 2.2-4.8 2.3-7.3.2-2.4 2.1-5.3 2.1-7.7-.3-2.4 2-5.3 2.2-7.9-.1-2.4 2.1-5.2 2.2-7.8 0-2.4 2.1-5.4 2.2-8-.1Z',trim,ink,2);
      path('M5.9 45.9h34.9','none',ink,1.8);
    }else{
      const front=n?'#B4B7DA':'#D1D0E6', side=n?'#777F9D':'#A5ADC7',roof=n?'#9494C3':'#898DB5',
            door=n?'#293E56':'#41516B', light=n?'#DBD7EC':'#F4ECF2', cast=n?'#496277':'#C7D1D8';
      littleSun(44.9,11.1);
      path('m7.1 44.1 27.5-5.6 15.7 4.3-12.8 3.7-29.3.3Z',cast);
      path('m27.2 21.3 12.1-1.7 6.6 3.4-.2 18-8.4 3.2-10.1-4Z',side,ink,2.15);
      path('m8.6 23.7 14.2-11.6 14.8 11.1v21.1H8.6Z',front,ink,2.35);
      path('M4.9 23.4 21.4 9.7c.7-.5 1.6-.6 2.2-.3l11.5 3.7 13.7 10.6-4.6 2-7-1.9L22.6 13.5 7.2 26.3Z',roof,ink,2.2);
      path('m13 43.8.1-15.6 13.8-.1v15.6Z',door,ink,2.0);
      path('m14.4 29.2 4.1 2.1v10.8l-4.1 1.3Z',light);
      path('M12.2 45h16.1','none',ink,1.9);
      path('m31.2 29.2 2.9.1v5.5l-2.9.1Z',light,ink,1.2);
    }
    return parts.join('');
  }
  function svg(index, opts) {
    opts=opts||{};
    const level=getLevel(index),night=opts.night===true;
    const darkOutside = typeof opts.isDay === 'boolean' ? !opts.isDay : night;
    if (!level || (darkOutside && Math.round(index)===0)) return '';
    const sz=Number.isFinite(opts.size)?Math.min(512,Math.max(1,opts.size)):32;
    const i=level.id,title=level.name;
    return '<svg xmlns="http://www.w3.org/2000/svg" class="b30-uv-art" data-uvi-art="'+i+'" data-uvi-icon="'+i+'" role="img" aria-label="'+title+'" focusable="false" viewBox="0 0 56 56" width="'+sz+'" height="'+sz+'" fill="none" stroke-linejoin="round" stroke-linecap="round" style="flex:none"><title>'+title+'</title>'+draw(i,night)+'</svg>';
  }
  return Object.freeze({svg, getLevel, levels:meta});
});
