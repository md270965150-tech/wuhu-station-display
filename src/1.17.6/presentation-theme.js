(() => {
  'use strict';
  const themes={
    daily:['日常','#0878df','#f3faff',''],newyear:['元旦 · 新年平安','#268bc5','#edfaff','firework'],spring:['春节 · 新春平安','#dc342a','#fff4ed','lantern'],lantern:['元宵 · 团圆安好','#ed4262','#fff4f5','lantern'],qingming:['清明 · 安好出行','#378d71','#f0f9f2','willow'],labor:['劳动节 · 致敬劳动','#d65435','#fff4ed','city'],dragon:['端午 · 安康出行','#278c65','#eff9ed','bamboo'],qixi:['七夕 · 美好相伴','#9653ac','#fcf1ff','stars'],moon:['中秋 · 团圆安好','#387db6','#f1f7ff','moon'],national:['欢度国庆 · 平安出行','#e44528','#fff8ea','ginkgo'],double:['重阳 · 安康出行','#bb7d24','#fff9ec','flower'],laba:['腊八 · 安好出行','#a87050','#fff7ed','bowl'],small:['小年 · 纳福平安','#d95227','#fff5eb','papercut']};
  // Hand-authored decorative vectors only. No generated concept-image pixels.
  const shapes={
    firework:'<g stroke="currentColor" fill="none" stroke-width="2"><path d="M75 42v-25m0 90V82M55 62H30m90 0H95M61 48L44 31m45 17 17-17M61 76 44 93m45-17 17 17"/><circle cx="75" cy="62" r="7"/><path d="M167 20v15m0 30v15m-28-30h15m26 0h15m-42-14-10-10m38 38 10 10m-10-38 10-10m-38 38-10 10"/></g>',
    lantern:'<path d="M0 9Q105 35 220 5" fill="none" stroke="currentColor" stroke-width="2"/><g fill="currentColor"><path d="M35 17v14m130-14v14" stroke="currentColor" stroke-width="2"/><ellipse cx="35" cy="60" rx="29" ry="33"/><ellipse cx="165" cy="60" rx="26" ry="30"/><path d="M30 94h10v21H30m130-22h10v21h-10"/></g><g stroke="#efb94c" stroke-width="2" fill="none"><ellipse cx="35" cy="60" rx="12" ry="33"/><ellipse cx="165" cy="60" rx="10" ry="30"/></g>',
    willow:'<g fill="none" stroke="currentColor" stroke-width="2"><path d="M0 0Q90 50 225 10M35 22q-25 38 4 87m39-77q-30 32-8 78m56-74q-24 30-15 60m54-64q-17 16-19 42"/></g><g fill="currentColor"><path d="M26 35q25 3 8 24-12-9-8-24m7 32q18 4 6 22-12-5-6-22m36-26q22 3 3 24-8-13-3-24m-9 33q24 4 9 26-13-7-9-26m59-33q19 4 2 24-7-11-2-24m36-3q18 2 5 20-10-3-5-20"/></g>',
    city:'<g fill="currentColor" opacity=".7"><path d="M0 110V90h20V62h25v48h12V46h32v64h12V22h18v88h13V52h29v58h12V76h24v34z"/></g><path d="M22 78h18m24-19h20m-20 16h20m22-37h9m24 29h17" stroke="white" stroke-width="3"/>',
    bamboo:'<g stroke="currentColor" stroke-width="5" fill="none"><path d="M35 0v120m52-120-5 120m70-120 6 120"/></g><g stroke="#fff" stroke-width="2"><path d="M32 30h7m-7 36h7m44-16h9m-11 40h9m63-53h9m-7 40h9"/></g><g fill="currentColor"><path d="M33 24Q0 17 2 54 25 54 33 24m52 6Q110 10 117 39 99 48 85 30m66 26q-29-30-36 7 18 9 36-7m8 15q30-22 37 5-19 15-37-5"/></g>',
    stars:'<g fill="currentColor"><path d="m47 17 5 15 16 5-16 5-5 15-5-15-16-5 16-5zM149 58l4 12 13 4-13 4-4 12-4-12-12-4 12-4z"/><circle cx="115" cy="20" r="2"/><circle cx="87" cy="76" r="2"/><circle cx="200" cy="30" r="2"/></g><path d="M0 100Q120 20 220 95" fill="none" stroke="currentColor" stroke-width="2"/>',
    moon:'<circle cx="99" cy="56" r="40" fill="#e9bc66"/><path d="M0 95q50-20 86 6t134-10" fill="none" stroke="currentColor" stroke-width="3"/><g fill="currentColor"><path d="M18 5q33 0 37 32-26 14-37-32m36 26q25 0 28 27-24 9-28-27m134-9q-30-2-37 28 29 15 37-28"/></g>',
    ginkgo:'<path d="M0 0Q100 18 214 102M48 19l-5 39m44-25 4 40m43-20 10 36m-3-34 24-16" fill="none" stroke="#c68f36" stroke-width="2"/><g fill="#e9b23f"><path d="M42 57Q5 39 12 16q24-10 35 6 20-12 35 8-4 28-40 27m48 16q-35-14-25-39 18-8 30 7 20-10 31 7-6 26-36 25m53 16q-24-16-14-34 13-4 21 7 18-4 24 10-11 18-31 17m22-49q-17-16-3-32 13-1 17 9 16 0 18 13-14 15-32 10"/></g>',
    flower:'<g fill="currentColor"><path d="M65 58q-55-20-18-42 17 2 18 42m0 0q-10-58 26-43 15 12-26 43m0 0q49-35 54 3-5 19-54-3m0 0q55 12 27 40-19 6-27-40m0 0q8 61-26 39-13-16 26-39m0 0q-57 26-49-13 10-14 49 13"/><circle cx="65" cy="58" r="12" fill="#f8cc55"/></g><path d="M65 70v50m4-20q35-24 44-4-23 17-44 4" stroke="currentColor" fill="none" stroke-width="3"/>',
    bowl:'<path d="M45 69h114q-8 44-56 44T45 69" fill="currentColor"/><ellipse cx="102" cy="69" rx="57" ry="12" fill="#eac598"/><g fill="#b76637"><circle cx="74" cy="69" r="4"/><circle cx="96" cy="65" r="5"/><circle cx="128" cy="71" r="4"/></g><path d="M83 48q-15-10 0-23m30 23q-15-10 0-23" stroke="currentColor" fill="none" stroke-width="3"/>',
    papercut:'<path d="m95 7 53 53-53 53-53-53z" fill="none" stroke="currentColor" stroke-width="5"/><g stroke="currentColor" stroke-width="4" fill="none"><circle cx="95" cy="60" r="25"/><path d="M95 15v90M50 60h90M64 29l62 62m0-62-62 62"/></g>'};
  // Cultural illustrations remain confined to the header; never use warning icons as decorations.
  Object.assign(shapes,{
    stars:'<g fill="#fff3b5"><circle cx="107" cy="15" r="2"/><circle cx="170" cy="20" r="3"/><circle cx="203" cy="42" r="2"/><path d="m132 5 4 13 13 4-13 4-4 13-4-13-13-4 13-4z"/></g><path d="M53 112Q125 2 213 112" fill="none" stroke="#ffcf8c" stroke-width="8"/><path d="M53 112Q125 2 213 112" fill="none" stroke="#a87ddd" stroke-width="2"/><g fill="#17244a" stroke="#fbe9c5" stroke-width="1"><path d="M76 76q-13-24-26-12 15 0 23 19l17-7-10-5 13-12q-15-5-17 17zM120 44q-14-21-26-9 15 0 23 16l17-7-10-4 14-12q-14-3-18 16zM166 55q-12-25-25-12 16 1 22 19l16-7-10-5 14-11q-13-4-17 16zM198 93q-12-22-24-10 14 0 21 17l17-6-10-5 12-11q-12-2-16 15z"/></g><path d="M64 16Q144 42 207 5M73 31Q143 51 214 25" stroke="#eee5ff" opacity=".6" fill="none"/>',
    moon:'<circle cx="126" cy="54" r="48" fill="#ffdb87"/><circle cx="126" cy="54" r="40" fill="none" stroke="#fff1b3" stroke-width="2"/><g fill="#d5a859" opacity=".35"><circle cx="106" cy="38" r="8"/><circle cx="140" cy="66" r="12"/><circle cx="144" cy="32" r="6"/></g><path d="M65 115Q136 91 220 107M185 104q-12-42 22-53" stroke="#638156" fill="none" stroke-width="3"/><g fill="#809763"><path d="M189 89q-26-29-28-5 6 16 28 5m7-20q-6-29 16-19 4 14-16 19m-18 32q-20-24-23-5 7 15 23 5"/></g><g fill="#f4bb45"><circle cx="201" cy="63" r="4"/><circle cx="210" cy="65" r="4"/><circle cx="205" cy="57" r="4"/><circle cx="181" cy="90" r="4"/><circle cx="174" cy="84" r="4"/><circle cx="185" cy="82" r="4"/></g><g fill="#fff7e5" stroke="#ccad8c" stroke-width="1"><ellipse cx="137" cy="103" rx="20" ry="13"/><circle cx="154" cy="91" r="11"/><ellipse cx="151" cy="73" rx="4" ry="16" transform="rotate(-12 151 73)"/><ellipse cx="162" cy="75" rx="4" ry="15" transform="rotate(12 162 75)"/><circle cx="115" cy="101" r="6"/></g><circle cx="158" cy="88" r="2" fill="#28334b"/>',
    ginkgo:'<path d="M53 28q47-29 102-7t61 1v19q-31 10-63-3T53 49z" fill="#ffe2a0"/><path d="M51 71q45-27 101-6t64 0v20q-32 12-65-3T51 91z" fill="#e6b553"/><path d="M66 107q78-17 146-2" stroke="#ffe7b3" stroke-width="4" fill="none"/><g fill="#ffd47a"><circle cx="80" cy="6" r="3"/><circle cx="194" cy="108" r="4"/><path d="m164 48 5-4 4 5-5 4zm-87 58 5-4 4 5-5 4z"/></g>',
    bamboo:shapes.bamboo+'<path d="M60 88q68 31 152-2l-18 26H81z" fill="#c85231" stroke="#fbe7b0" stroke-width="2"/><path d="M188 87q5-25 24-29l-7 14 14 5-22 19" fill="#479654" stroke="#f3ce79" stroke-width="2"/><g stroke="#efd197" stroke-width="3"><path d="m89 87-8 27m33-24-5 27m31-26 2 26m24-29 8 27"/></g><path d="m118 27 24 27-39 10z" fill="#a8c075" stroke="#f2e6b8" stroke-width="2"/>',
    papercut:shapes.papercut+'<text x="95" y="72" text-anchor="middle" font-size="35" font-weight="900" fill="#ffe4a0">福</text><path d="M56 8h80m-86 101h90" stroke="#edba5a" stroke-width="4"/>',
    firework:shapes.firework+'<g fill="#e8c470"><path d="m125 84 3 8 9 1-7 5 2 9-7-5-7 5 2-9-7-5 9-1z"/><circle cx="200" cy="93" r="3"/><circle cx="29" cy="19" r="3"/></g><path d="M85 111q70-18 125-3" stroke="#f8d592" stroke-width="4" fill="none"/>',
    lantern:shapes.lantern+'<path d="M86 14q22-15 43 0m-38 90q20 14 35 0" fill="none" stroke="#ffd67e" stroke-width="4"/><g fill="#f9cc72"><circle cx="90" cy="40" r="3"/><circle cx="115" cy="53" r="3"/><circle cx="104" cy="75" r="3"/></g>',
    willow:shapes.willow+'<circle cx="154" cy="70" r="30" fill="#d3e9c3" opacity=".65"/><path d="M69 110q50-45 97 0t54-4" stroke="#7daa8e" stroke-width="4" fill="none"/>',
    city:shapes.city+'<g stroke="#f8c587" fill="none" stroke-width="4"><circle cx="176" cy="41" r="22"/><path d="M176 10v10m0 42v10m-31-31h10m42 0h10m-54-22 7 7m31 30 7 7m-45 0 7-7m31-30 7-7"/></g>',
    flower:shapes.flower+'<circle cx="153" cy="34" r="21" fill="#f3cc6d"/><path d="M105 111q39-34 92-9" stroke="#cf9c46" stroke-width="4" fill="none"/><g fill="#e8b955"><path d="M159 78q-30-10-18-26 22-1 18 26m2 0q4-33 22-16 3 20-22 16m0 0q28 17 4 25-15-5-4-25"/></g>',
    bowl:shapes.bowl+'<g fill="#f2ce7d"><ellipse cx="45" cy="34" rx="8" ry="4" transform="rotate(-24 45 34)"/><ellipse cx="154" cy="23" rx="8" ry="4" transform="rotate(27 154 23)"/><circle cx="179" cy="49" r="5"/><circle cx="29" cy="69" r="4"/></g>'
  });
  const festivalPalette={newyear:['#cef0fa','#143e67','#082850','#eefaff'],spring:['#b91f27','#fff5dc','#681322','#fff0d3'],lantern:['#b33353','#fff5dc','#571b47','#fff0db'],qingming:['#d8ecce','#154c38','#143c36','#eef9d5'],labor:['#df6843','#fff9e9','#593136','#ffe4bd'],dragon:['#d7ecd3','#135041','#123e37','#e8f3c4'],qixi:['#6654a3','#fff1dd','#261c57','#fff0d6'],moon:['#f6d68b','#42365c','#16294e','#fff0c6'],national:['#bd262b','#fff2d1','#751b28','#fff0b6'],double:['#edce86','#5a4428','#423240','#ffebba'],laba:['#e5c293','#563d29','#423040','#fff0c9'],small:['#ca4230','#fff2cf','#71292c','#fff0c8']};
  function decoration(theme){const name=themes[theme]?.[3];return name?'<svg viewBox="0 0 220 120" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">'+shapes[name]+'</svg>':'';}
  const careIcons={
    info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.1"/>',
    car:'<path d="m4 10 2-5h12l2 5M3 10h18v8H3zm3 8v2m12-2v2M6 13h2m8 0h2"/>',
    bag:'<rect x="5" y="6" width="14" height="15" rx="2"/><path d="M9 6V3h6v3M8 10v7m8-7v7"/>',
    walk:'<circle cx="13" cy="4" r="2"/><path d="m10 8 4 1 3 4m-6-5-4 5m6-4-2 6 4 6m-4-6-4 6"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
    arrows:'<path d="M3 8h17l-4-4m4 12H3l4 4"/>',
    family:'<circle cx="8" cy="6" r="3"/><circle cx="17" cy="9" r="2"/><path d="M3 21v-6a5 5 0 0 1 10 0v6m0-5a4 4 0 0 1 8 0v5"/>',
    heart:'<path d="M12 21 3 12a5 5 0 0 1 9-6 5 5 0 0 1 9 6z"/>',
    moon:'<path d="M19 16A9 9 0 0 1 8 3a9 9 0 1 0 11 13z"/><path d="M19 3v4m-2-2h4"/>',
    calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2m-8 3h2m4 0h2"/>',
    temperature:'<path d="M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0zM12 7v10"/>',
    rain:'<path d="M5 14a4 4 0 0 1-1-8 6 6 0 0 1 11-1 4 4 0 1 1 3 9M7 17l-1 4m6-4-1 4m6-4-1 4"/>',
    snow:'<path d="M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3"/>',
    thunder:'<path d="M5 14a4 4 0 0 1-1-8 6 6 0 0 1 11-1 4 4 0 1 1 3 9m-6-3-4 6h4l-2 5 6-7h-4l2-4"/>',
    wind:'<path d="M3 8h12a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h7a3 3 0 1 1-3 3"/>',
    fog:'<path d="M5 11a4 4 0 0 1-1-8 6 6 0 0 1 11-1 4 4 0 1 1 3 9M3 15h18M5 19h14"/>',
    sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
    cloudy:'<path d="M6 19a5 5 0 0 1-1-10 6 6 0 0 1 11-2 6 6 0 1 1 2 12z"/><path d="M5 4V2m-3 4H0m3-3L1 1"/>',
    humidity:'<path d="M12 2C9 7 5 10 5 15a7 7 0 0 0 14 0c0-5-4-8-7-13zM8 15a4 4 0 0 0 4 4"/>',
    air:'<path d="M3 7h10m4 0h4M5 12h4m4 0h8M3 17h10m4 0h4"/>',
    'festival-newyear':'<path d="M12 3v5m0 8v5M3 12h5m8 0h5M5 5l4 4m6 6 4 4M5 19l4-4m6-6 4-4"/><circle cx="12" cy="12" r="2"/>',
    'festival-spring':'<ellipse cx="12" cy="12" rx="8" ry="7"/><ellipse cx="12" cy="12" rx="4" ry="7"/><path d="M8 3h8m-8 18h8M12 1v2m0 18v2"/>',
    'festival-dragon':'<path d="M3 14q9 5 18 0l-3 6H6zM4 14V8l5-4-2 7m5 0-2 9m7-9-2 9"/>',
    'festival-qixi':'<path d="M2 20q10-20 20 0M4 20h16M8 3l1 3 3 1-3 1-1 3-1-3-3-1 3-1m10-4 1 3 3 1-3 1-1 3-1-3-3-1 3-1"/>',
    'festival-moon':'<circle cx="9" cy="9" r="7"/><path d="M13 20q0-6 5-6m0 0-1-5m1 5 3-4M9 22h12"/>',
    'festival-national':'<path d="M3 6q8-5 18 0v4q-10-5-18 0zM3 15q8-5 18 0v4q-10-5-18 0z"/>',
    'festival-double':'<circle cx="12" cy="12" r="3"/><path d="M12 2q6 2 0 7-6-5 0-7zm10 10q-2 6-7 0 5-6 7 0zM12 22q-6-2 0-7 6 5 0 7zM2 12q2-6 7 0-5 6-7 0z"/>',
    'festival-laba':'<path d="M3 12h18a9 9 0 0 1-18 0zM6 20h12M8 8q-3-2 0-5m8 5q-3-2 0-5"/>',
    'festival-small':'<path d="m12 2 10 10-10 10L2 12zM8 7h8m-8 5h8m-8 5h8M12 7v10"/>'
  };
  careIcons['festival-lantern']=careIcons['festival-spring'];careIcons['festival-qingming']=careIcons.calendar;careIcons['festival-labor']=careIcons.car;
  careIcons['festival-dragon']='<path d="m12 3 10 16-11 3-9-5zM3 17l9-6 10 8M12 3v8m-6 8 9-14"/>';
  careIcons['festival-moon']='<circle cx="8" cy="8" r="6"/><circle cx="17" cy="15" r="3"/><path d="m15 12-1-5m4 5 2-5M10 22q0-5 5-5t7 5"/><circle cx="18" cy="14" r=".5" fill="currentColor"/>';
  careIcons['festival-qingming']='<path d="M3 3q8 6 18 2M8 5q-5 6-2 16m8-14q-5 5-3 14m8-15q-4 5-2 12M5 11l3 2m-2 4 3 2m3-8 3 2m-3 4 3 2"/>';
  careIcons['festival-labor']='<circle cx="12" cy="12" r="4"/><path d="M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z"/>';
  function festivalIcon(event){return careIcon('festival-'+(event==='eve'?'spring':event));}
  function careIcon(key){return '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+(careIcons[key]||careIcons.info)+'</svg>';}
  // Current weather uses the normalized WMO code, independent of care/alert text.
  const weatherIcons={
    sun:careIcons.sun,moon:careIcons.moon,rain:careIcons.rain,drizzle:careIcons.rain,
    snow:careIcons.snow,thunder:careIcons.thunder,fog:careIcons.fog,
    temperature:careIcons.temperature,
    cloud:'<path d="M6 19a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.2-1.5A5.3 5.3 0 1 1 18 19z"/>',
    overcast:'<path d="M4.5 11a3.5 3.5 0 0 1 1-6.8 4.5 4.5 0 0 1 8.3-.9A4 4 0 0 1 19 8"/><path d="M7 20a4.5 4.5 0 0 1-.5-9 5.5 5.5 0 0 1 10.3-1.4A5.3 5.3 0 1 1 18 20z"/>',
    'partly-day':'<circle cx="7" cy="7" r="3"/><path d="M7 1v1M1 7h1M3 3l1 1m6-1 1-1M2 11l1-1M7 13v-1"/><path d="M8 21a4 4 0 0 1-.4-8 5.5 5.5 0 0 1 10.1-1.3A4.7 4.7 0 1 1 19 21z"/>',
    'partly-night':'<g transform="scale(.72)">'+careIcons.moon+'</g><path d="M8 21a4 4 0 0 1-.4-8 5.5 5.5 0 0 1 10.1-1.3A4.7 4.7 0 1 1 19 21z"/>',
    'freezing-rain':'<path d="M5 13a4 4 0 0 1-1-8 6 6 0 0 1 11-1 4 4 0 1 1 3 9M6 16l-1 4m5-4-1 4M17 15v7m-3-5 6 3m-6 0 6-3"/>'
  };
  function weatherIconKey(data={}){
    const raw=data.weatherCode;
    const numeric=typeof raw==='number'||(typeof raw==='string'&&raw.trim()!=='');
    const code=numeric?Number(raw):NaN;
    const valid=Number.isFinite(code)&&Number.isInteger(code);
    const night=data.isDay===false||data.isDay===0||data.isDay==='0';
    if(valid){
      if(code===0)return night?'moon':'sun';
      if(code===1)return night?'partly-night':'partly-day';
      if(code===2)return 'cloud';
      if(code===3)return 'overcast';
      if([45,48].includes(code))return 'fog';
      if([56,57,66,67].includes(code))return 'freezing-rain';
      if([51,53,55].includes(code))return 'drizzle';
      if([61,63,65,80,81,82].includes(code))return 'rain';
      if([71,73,75,77,85,86].includes(code))return 'snow';
      if([95,96,99].includes(code))return 'thunder';
    }
    // Older cached records may have condition text but no weatherCode/isDay.
    const condition=String(data.condition||'').trim().toLowerCase();
    if(/雷|thunder/.test(condition))return 'thunder';
    if(/冻雨|freezing.*(?:rain|drizzle)/.test(condition))return 'freezing-rain';
    if(/雪|snow|sleet/.test(condition))return 'snow';
    if(/雨|rain|drizzle|shower/.test(condition))return 'rain';
    if(/雾|fog|mist/.test(condition))return 'fog';
    if(/阴|overcast/.test(condition))return 'overcast';
    if(/晴间多云|mostly clear|partly cloudy/.test(condition))return night?'partly-night':'partly-day';
    if(/多云|cloud/.test(condition))return 'cloud';
    if(/晴|sunny|clear/.test(condition))return night?'moon':'sun';
    return 'temperature';
  }
  function weatherIcon(data={}){
    const key=weatherIconKey(data);
    return '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-b30-weather-icon="'+key+'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+weatherIcons[key]+'</svg>';
  }
  function careIconKey(w={}){
    const id=String(w.id||'');if(id.startsWith('term-'))return 'calendar';if(id.startsWith('culture-')||id.startsWith('holiday-'))return 'festival-'+id.replace(/^(culture|holiday)-/,'').replace('eve','spring');
    if(id.startsWith('period-'))return id==='period-5'||id==='period-24'?'moon':'clock';
    const daily={'cross-a':'walk',traffic:'walk','traffic-line':'arrows',wheels:'rain',plate:'car',luggage:'bag',walk:'walk',wait:'clock',yield:'arrows',children:'family',elder:'family',destination:'bag',comfort:'heart',night:'moon',stale:'clock',cool:'temperature',cold:'temperature','high-heat':'temperature','heavy-rain':'rain','upcoming-rain':'rain',uv:'sun',ice:'snow'};
    if(daily[id])return daily[id];if(careIcons[id])return id;
    const text=String(w.alertType||'')+' '+String(w.label||'');for(const [re,key] of [[/雷|thunder/,'thunder'],[/雨|rain/,'rain'],[/雪|冰|snow|ice/,'snow'],[/风|wind/,'wind'],[/雾|fog/,'fog'],[/高温|冷|温度|heat|cold/,'temperature'],[/紫外线|晴|sun/,'sun'],[/霾|颗粒物|air/,'air'],[/湿|humidity/,'humidity'],[/云|cloudy/,'cloudy']])if(re.test(text))return key;return 'info';
  }
  const css=`
    .stage.modern { --topbar-height:144px; --vehicle-row-height:73.75px; --vehicle-row-gap:2px; grid-template-rows:var(--topbar-height) 700px 48px 188px; background:var(--surface); color:var(--ink); }
    .modern .topbar,.modern .zones,.modern .departure-strip,.modern .bulletin { background:var(--surface); color:var(--ink); }
    .modern .topbar { isolation:isolate; background:linear-gradient(170deg,var(--tint),var(--surface) 65%); }
    .modern .screen-heading { top:16px; gap:4px; left:295px; right:295px; z-index:1; }
    .modern .screen-title { color:var(--ink); }
    .modern .screen-reminder { font-size:27px; color:var(--secondary); }
    .modern .arrival-notice { background:var(--surface); color:var(--secondary); }
    .modern .arrival-notice[data-zone=A] { color:#b54506; }
    .modern[data-tone=night] .arrival-notice[data-zone=A] { color:#ffb880; }
    .modern .zone-empty-title { color:var(--ink); }
    .modern .zone-empty-note { color:var(--secondary); }
    .modern .screen-clock { z-index:1; top:14px; padding:2px 8px; background:none; box-shadow:none; }
    .modern .screen-clock-label { color:var(--secondary); font-size:21px; }
    .modern .screen-clock-value { color:var(--ink); font-size:45px; line-height:46px; }
    .screen-date { font-size:21px; white-space:nowrap; line-height:26px; color:var(--secondary,#37414b); }
    .screen-date-label { font-size:20px; font-weight:750; line-height:25px; color:var(--accent,#ad251c); }
    .screen-date-label { display:flex; align-items:center; gap:3px; font-size:18px; }
    .screen-date-label:empty { display:none; }
    .festival-date-tag { display:inline-flex; align-items:center; gap:4px; white-space:nowrap; }
    .festival-date-icon { display:inline-flex; flex:none; width:22px; height:22px; }
    .festival-date-icon svg { width:100%; height:100%; }
    .solar-date-tag { font-size:17px; white-space:nowrap; }
    .theme-badge { justify-self:center; padding:2px 30px; border-radius:24px; border:1px solid #edbe66; background:var(--accent); color:white; font-size:22px; font-weight:750; line-height:26px; }
    .modern .connection { background:none; box-shadow:none; color:var(--secondary); right:32px; top:35px; font-size:21px; z-index:1; }
    .theme-ornament { position:absolute; top:0; left:0; width:230px; height:128px; color:var(--accent); opacity:.6; pointer-events:none; z-index:0; }
    .theme-ornament.right { left:auto; right:0; transform:scaleX(-1); }
    .theme-ornament svg { width:100%; height:100%; }
    .weather-icon svg { display:block; width:68px; height:68px; color:var(--secondary,#153d72); }
    .weather-warning-icon svg { display:block; width:52px; height:52px; color:var(--secondary,#153d72); }
    .weather-warning-icon[data-fallback=true] { font:750 24px var(--guide-font); }
    .modern[data-tone=night] .screen-date-label { color:#ffe1a0; }
    .modern[data-tone=night] .bulletin-tag { color:#9bd7ff; }
    .modern:not([data-theme=daily]) .topbar { background:var(--festival-header); box-shadow:inset 0 3px #f4c66f; }
    .modern:not([data-theme=daily]) .screen-title,.modern:not([data-theme=daily]) .screen-reminder { color:var(--festival-ink); }
    .modern:not([data-theme=daily]) .theme-badge { background:var(--festival-badge); color:#4b2b37; border-color:#f5ca70; box-shadow:0 1px 5px #0002; }
    .modern:not([data-theme=daily]) .theme-ornament { left:180px; width:300px; height:144px; opacity:.96; }
    .modern:not([data-theme=daily]) .theme-ornament.right { left:auto; right:130px; }
    .modern:not([data-theme=daily]) .connection { color:var(--festival-ink); background:none; padding:4px 8px; }
    .modern .zone { grid-template-rows:84px 604px; }
    .modern .vehicle-list { height:604px; }
    .modern .zone-empty { height:604px; }
    .modern .zone-b { --zone-ink:#0875e7; --zone-heading-ink:white; --age-ink:#087be8; }
    .modern .zone-a { --zone-ink:#e9580d; --zone-heading-ink:white; --age-ink:#c74b00; }
    .modern .zone-a .zone-progress { background:#fff; }
    .modern .zone-a .zone-progress-track { background:rgba(255,255,255,.42); }
    .modern[data-tone=night] .zone-b { --age-ink:#58baff; }
    .modern[data-tone=night] .zone-a { --age-ink:#ffab65; }
    .modern .vehicle-row { grid-template-columns:minmax(0,1fr) 206px; background:var(--surface); border-color:var(--line); }
    .modern .vehicle-row:nth-child(even):not(.empty) { background:var(--row); }
    .modern .vehicle-plate,.modern .arrival-age,.modern .departure-item strong { color:var(--ink); }
    /* The guide font's ink sits below the center of its line box. Move
       only the baseline, never the row edges, hit areas or page height. */
    .modern .vehicle-plate { position:relative; top:-.052em; }
    .modern .vehicle-time { position:relative; top:-2px; }
    .modern[data-font-mode=large] .vehicle-plate { top:-.077em; }
    .modern[data-font-mode=large] .vehicle-time { top:-3px; }
    .modern .entry-time,.modern .departure-item,.modern .departure-heading,.modern .departure-empty { color:var(--secondary); }
    .modern .vehicle-row.is-current { background:var(--row); }
    .modern .vehicle-row.is-fresh .vehicle-time { background:var(--row); }
    .modern .vehicle-row.is-fresh .arrival-age,.modern .vehicle-row.is-fresh .entry-time { color:var(--secondary); }
    .modern[data-font-mode=large] { --vehicle-row-height:75.5px; --vehicle-row-gap:0; }
    .modern[data-font-mode=compact] { --vehicle-row-height:72px; --vehicle-row-gap:3px; }
    .modern .info-footer { grid-template-rows:100px 88px; background:var(--surface); }
    .modern .weather-primary { border-color:var(--line); background:var(--surface); grid-template-columns:90px 310px 270px minmax(0,1fr); }
    .modern .weather-column { border-color:var(--line); padding-left:15px; color:var(--secondary); font-size:23px; }
    .modern .weather-summary-main { color:var(--ink); }
    .modern .weather-summary-sub { color:var(--secondary); }
    .weather-cache { white-space:normal; font-size:18px; line-height:21px; }
    .modern .weather-cache { color:var(--secondary); }
    .modern .weather-warning[data-official=false] { grid-template-columns:64px minmax(0,1fr); grid-template-rows:27px 60px; column-gap:14px; padding:5px 22px; background:var(--tint); border-color:var(--line); }
    .modern .weather-warning[data-official=false] .weather-warning-icon { grid-column:1; grid-row:1/3; color:var(--accent); font-size:50px; }
    .modern .weather-warning[data-official=false] .weather-warning-label { grid-column:2; grid-row:1; font-size:25px; line-height:27px; color:var(--secondary); }
    .modern .weather-warning[data-official=false] .weather-warning-text { grid-column:2; grid-row:2; }
    .modern .weather-warning[data-official=false] .weather-warning-advisory { color:var(--secondary); font-size:27px; line-height:30px; }
    .modern .weather-warning[data-official=true] { grid-template-rows:30px 58px; padding-block:5px; }
    .weather-warning[data-official=true] .weather-warning-source { font-size:19px; line-height:22px; }
    .weather-warning-source { white-space:normal; overflow-wrap:anywhere; }
    .modern .weather-warning[data-official=true] { grid-template-rows:22px 70px; padding-block:4px; }
    .modern .weather-warning[data-official=true] .weather-warning-label { font-size:25px; line-height:22px; }
    .modern .weather-warning[data-official=true] .weather-warning-source { font-size:18px; line-height:18px; }
    .stage[data-theme=original] .screen-clock { top:3px; gap:0; }
    .stage[data-theme=original] .screen-clock-label { font-size:16px; line-height:18px; }
    .stage[data-theme=original] .screen-clock-value { font-size:30px; line-height:32px; }
    .stage[data-theme=original] .screen-date,.stage[data-theme=original] .screen-date-label { font-size:16px; line-height:19px; }
    /* Original layout always has a white header, even with the night palette. */
    .stage[data-theme=original] .screen-date {color:#37414b;}
    .stage[data-theme=original] .screen-date-label {color:#57370b;}
    .stage[data-theme=original] .festival-date-icon { width:17px; height:17px; }
    .stage[data-theme=original] .solar-date-tag { font-size:14px; }
    .modern .weather-warning[data-official=true] .weather-warning-advisory { font-size:25px; line-height:26px; }
    .stage[data-theme=original] .weather-warning[data-official=true] { grid-template-rows:22px minmax(0,1fr); padding-block:4px; }
    .stage[data-theme=original] .weather-warning[data-official=true] .weather-warning-label { font-size:25px; line-height:22px; }
    .stage[data-theme=original] .weather-warning[data-official=true] .weather-warning-source { font-size:19px; line-height:19px; }
    .stage[data-theme=original] .weather-warning[data-official=true] .weather-warning-advisory { font-size:25px; line-height:26px; }
    .modern .bulletin { border-color:var(--line); }
    .modern .bulletin-title { color:var(--ink); }
    .modern .bulletin-publisher,.modern .bulletin-published-time,.modern .bulletin-tag-meta,.modern .bulletin-meta { color:var(--secondary); }
    .stage[data-theme=original] .theme-ornament,.stage[data-theme=original] .theme-badge { display:none; }
  `;
  function apply(stage,c){
    // The legacy layout keeps its white panels at night. Its weather labels
    // share the same CSS variables, not the navy panels of the modern skin.
    const t=themes[c.theme]||themes.daily, night=c.theme!=='original'&&c.tone==='night';
    stage.dataset.theme=c.theme;stage.dataset.tone=c.tone;stage.classList.toggle('modern',c.theme!=='original');
    const vars={surface:night?'#041c37':'#fff',ink:night?'#f5f8ff':'#101827',secondary:night?'#b1ddff':'#153d72',line:night?'#246193':'#d6e3ef',row:night?'#0b2b4e':'#f6f9fd',tint:night?'#0b2947':t[2],accent:t[1],'clock-surface':night?'#041c37d9':'#ffffffb8'};
    const fp=festivalPalette[c.theme];if(fp){vars['festival-header']=night?'linear-gradient(105deg,'+fp[2]+',#142947 65%,'+fp[2]+')':'linear-gradient(105deg,'+fp[0]+','+fp[0]+'ee 65%,'+fp[0]+')';vars['festival-ink']=night?'#fff3dd':fp[1];vars['festival-badge']=fp[3];vars['festival-connection']=night?'#142947d9':fp[0]+'dd'}
    Object.entries(vars).forEach(([k,v])=>stage.style.setProperty('--'+k,v));
    return t[0];
  }
  globalThis.B30Themes=Object.freeze({themes,decoration,css,apply,careIcon,careIconKey,careIcons,festivalIcon,weatherIcon,weatherIconKey});
})();
