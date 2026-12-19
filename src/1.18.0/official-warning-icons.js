(() => {
  "use strict";

  // Position is the number in the NMC original filename. These are image
  // identifiers, not a rule for assigning or raising warning levels.
  const names = [
    "", "台风", "暴雨", "高温", "寒潮", "大雾", "暴雪", "大风", "沙尘暴", "冰雹",
    "干旱", "道路结冰", "雷电", "霜冻", "霾", "雷雨大风", "雪灾", "严寒", "低温", "低温冻害",
    "内涝", "地质灾害", "大雪", "寒冷", "山洪灾害", "干热风", "强对流", "强降温", "强降雨", "持续低温",
    "森林火险", "沙尘", "泥石流", "海上大雾", "海上大风", "滑坡", "空气污染", "草原火险",
    "道路结雪", "重污染", "降温", "雷暴", "雷暴大风"
  ];
  // Station aids only. Never edit a provider PNG, assign a new provider
  // identifier or use another hazard's symbol. The first 14 PNG families
  // already include English. These short names are not official translations.
  const stationNames=["低温冰冻","冻雨","森林草原火险"];
  const legend={
    台风:["TYPHOON","cyclone"], 暴雨:["RAINSTORM","rain"], 高温:["HEAT","sun"],
    寒潮:["COLD WAVE","cold"], 大雾:["FOG","fog"], 暴雪:["BLIZZARD","snow"],
    大风:["GALE","wind"], 沙尘暴:["DUST STORM","dust"], 冰雹:["HAIL","hail"],
    干旱:["DROUGHT","dry"], 道路结冰:["ICY ROADS","ice"], 雷电:["LIGHTNING","bolt"],
    霜冻:["FROST","snow"], 霾:["HAZE","fog"], 雷雨大风:["THUNDER GUSTS","storm"],
    雪灾:["SNOW HAZARD","snow"], 严寒:["EXTREME COLD","cold"], 低温:["LOW TEMP","cold"],
    低温冻害:["FREEZE DAMAGE","snow"], 内涝:["WATERLOGGING","flood"], 地质灾害:["GEOHAZARD","slope"],
    大雪:["HEAVY SNOW","snow"], 寒冷:["COLD","cold"], 山洪灾害:["FLASH FLOOD","flood"],
    干热风:["HOT DRY WIND","wind"], 强对流:["SEVERE STORM","storm"], 强降温:["SHARP COOLING","cold"],
    强降雨:["HEAVY RAIN","rain"], 持续低温:["PERSISTENT COLD","cold"], 森林火险:["FOREST FIRE RISK","fire"],
    沙尘:["DUST","dust"], 泥石流:["DEBRIS FLOW","slope"], 海上大雾:["SEA FOG","fog"],
    海上大风:["MARINE GALE","wind"], 滑坡:["LANDSLIDE","slope"], 空气污染:["AIR POLLUTION","fog"],
    草原火险:["GRASS FIRE RISK","fire"], 道路结雪:["SNOW ON ROADS","ice"], 重污染:["HEAVY POLLUTION","fog"],
    降温:["TEMP DROP","cold"], 雷暴:["THUNDERSTORM","bolt"], 雷暴大风:["STORM GUSTS","storm"],
    低温冰冻:["COLD","freeze"], 冻雨:["FREEZING RAIN","sleet"], 森林草原火险:["FIRE RISK","fire"]
  };
  // The standby paths are used during a load failure or where there is no
  // corresponding exact local file. They cannot change the signal itself.
  const cloud="M31 45a12 12 0 0 1-1-24 17 17 0 0 1 32-2 14 14 0 0 1 18 26";
  const paths={
    cyclone:"M27 64c38 5 62-19 47-37C59 8 25 29 36 49c9 16 38 1 26-15M81 15C59 5 31 17 30 36",
    rain:cloud+"M39 53l-6 13m23-13-6 13m23-13-6 13",
    sun:"M69 40a15 15 0 1 1-30 0 15 15 0 0 1 30 0M54 10v7m0 46v7M24 40h7m46 0h7M32 18l6 6m32 32 6 6M32 62l6-6m32-32 6-6",
    fog:"M22 18h40m12 0h10M30 33h55M19 48h15m11 0h41M29 63h48",
    snow:"M54 10v60M28 25l52 30M28 55l52-30M45 17l9 8 9-8M45 63l9-8 9 8M29 35l11-3-3-11m34 38-3-11 11-3M29 45l11 3-3 11m34-38-3 11 11 3",
    wind:"M20 27h28a9 9 0 1 0-8-13M17 40h63a10 10 0 1 0-10-14M24 53h35a8 8 0 1 1-7 12",
    dust:"M17 29h52a9 9 0 1 0-9-14M23 42h57M25 57h1m14 7h1m9-13h1m12 10h1m14-6h1",
    hail:cloud+"M32 53l5 6-5 6-5-6ZM55 53l5 6-5 6-5-6ZM78 53l5 6-5 6-5-6Z",
    dry:"M41 30a14 14 0 1 1 27 0M17 39h74M50 39l-7 12 22 5-9 14M43 51l-19 8m41-3 17-7",
    ice:"M31 16 14 66m63-50 17 50M54 17v10m0 26v11M35 45q4-11 13-4t18-4m-23-3 4-6m18 23 4-6",
    bolt:"M49 10 30 43h22l-5 27 31-39H56l9-21Z",
    flood:"M39 10 20 27h38ZM27 28v14m24-14v14m-16 0V31h8v11M14 51q10-9 20 0t20 0t20 0t20 0M14 65q10-9 20 0t20 0t20 0t20 0",
    slope:"M15 64h76M18 56l19-43h15l-4 21 14 11 7 12M62 19l12 2-2 9-10-1ZM79 40l7 3-2 7-7-2Z",
    fire:"M50 70C22 65 19 41 38 24q0 10 7 12 12-14 4-28 26 9 22 33l9-7c8 24-4 34-20 36Q76 56 54 43 42 54 50 70Z",
    storm:"M17 29h24a8 8 0 1 0-7-12M14 42h27M19 55h17M70 11 48 43h17l-6 26 32-39H74l9-19Z",
    sleet:"M38 12Q8 51 38 52q26-1 0-40ZM24 65h57M76 22v32M62 30l28 16M62 46l28-16"
  };
  const colors = ["", "红色", "橙色", "黄色", "蓝色"];
  const levels = ["", "red", "orange", "yellow", "blue"];
  const compact = value => String(value || "").replace(/\s+/g, "");

  // NMC materials may carry an issuer, an action verb or a location in
  // front of the signal. Only remove unambiguous, bounded prefixes; never
  // let e.g. “持续低温” lose “持续” or “雷雨大风” become “大风”.
  const longest = [...stationNames, ...names.slice(1)].sort((a,b) => b.length - a.length);
  const qualifier = /^(?:(?:安徽省)?(?:芜湖市?)?(?:镜湖区|弋江区|鸠江区|湾沚区|繁昌区|南陵县|无为市)?(?:气象局|气象台)?)(?:现将|继续|重新|再次|变更|更新|延续|维持|发布|升级|调整|降级|将|了|为|的|全市|我市|辖区|境内){0,5}$/u;
  function parseName(value) {
    const parts = compact(value).slice(0,512)
      .replace(/[（(【\[][^）)】\]]*[）)】\]](?:[。！!]?)$/u, "")
      .split(/发布|气象台|升级为|降级为|变更为|更新为|调整为|改发|改为|：|:/);
    let text = parts.pop();
    // A colour after a grade change belongs to the *last* clause.
    if (/^(红色|橙色|黄色|蓝色)(?:预警|警报)/.test(text)) {
      const previous = parts.pop() || "";
      const kind = longest.find(name => previous.includes(name));
      if (kind) text = kind + text;
    }
    const hit = text.match(/^([\u4e00-\u9fff]+?)(红色|橙色|黄色|蓝色)?(?:预警|警报)(?:信号)?[。！!]?$/u);
    if (!hit) return null;
    const kind = longest.find(name => hit[1].endsWith(name));
    const prefix = kind ? hit[1].slice(0, -kind.length) : "";
    const matched = kind && qualifier.test(prefix);
    const site = matched && stationNames.includes(kind) ? kind : "";
    const code = matched && !site ? names.indexOf(kind) : 0;
    return {code, site, grade:colors.indexOf(hit[2] || ""), qualified:!!prefix};
  }

  function original(value) {
    // Accept only NMC alarm assets, not arbitrary URLs supplied by a page.
    const m = String(value || "").match(/^(?:https?:)?\/\/image\.nmc\.cn\/assets\/img\/alarm\/(p(\d{4})00([1-4])\.png)(?:[?#].*)?$/i);
    if (!m) return null;
    const code = Number(m[2]);
    // 43/44 are byte-identical copies of 39/30, respectively.
    return { code: code === 43 ? 39 : code === 44 ? 30 : code, grade: Number(m[3]),
      url: "https://image.nmc.cn/assets/img/alarm/" + m[1] };
  }

  function sources(label, alertLevel, title, url) {
    if (/解除|取消|终止|撤销/.test(compact(title) + compact(label))) return {issue:"iconInactive"};
    const full = parseName(title), short = parseName(label), img = original(url);
    const grade = alertLevel ? levels.indexOf(compact(alertLevel).toLowerCase()) : full?.grade || short?.grade;
    if (!(grade > 0) || (full?.grade && full.grade !== grade) || (short?.grade && short.grade !== grade))
      return {issue:"iconGrade"};
    if (full?.site || short?.site) {
      const kind = full?.site || short.site;
      if ((full && full.site!==kind) || (short && short.site!==kind) || (title && !full))
        return {issue:"iconConflict"};
      const freeze=kind==="低温冰冻";
      return {grade,kind,freeze,issue:freeze?"iconFreezeHint":"iconStationHint"};
    }
    // A malformed long description must not turn indexOf(...) == -1 into
    // an authoritative type. Prefer the verified exact label if unambiguous.
    const originalCode = img?.grade === grade && names[img.code] ? img.code : 0;
    let code = full?.code || short?.code || 0;
    if (full?.code && short?.code && full.code !== short.code && !names[full.code].endsWith(names[short.code]))
      return {issue:"iconConflict"};
    if (full && !full.code && short?.code)
      return {issue:"iconConflict"};
    // A known image URL is not permission to relabel an unknown alert.
    if (!code && (full || short)) return {grade,issue:"iconUnknown"};
    if (!code || (!full?.code && originalCode && names[originalCode].endsWith(names[code]))) code = originalCode;
    if (!names[code]) return {grade, issue:"iconUnknown"};
    const id = "p" + String(code).padStart(4, "0") + "00" + grade;
    return { kind:names[code], code, grade, id, local:"weather-icons/official/" + id + ".png",
      remote:originalCode === code ? img.url : "",
      qualified:!!(full?.qualified || short?.qualified) };
  }

  function resolve(label, alertLevel = "", title = "", url = "") {
    return sources(label, alertLevel, title, url).local || "";
  }

  // No font, emoji, image host or canvas is needed for the standby graphic.
  // It is a UI hint, not a substitute official signal or an inferred grade.
  const palette = ["#516475", "#c22738", "#f4841d", "#ffda38", "#315abd"];
  function standby(node, signal) {
    if (typeof document.createElementNS !== "function") return null;
    const make = tag => document.createElementNS("http://www.w3.org/2000/svg",tag);
    const svg=make("svg"),grade=signal.grade||0;
    svg.setAttribute("viewBox","0 0 108 80");
    svg.setAttribute("focusable","false");
    svg.setAttribute("aria-hidden","true");
    const size = node.classList?.contains("weather-warning-icon") ? "100%" :
      node.classList?.contains("weather-alert-icon") ? "calc(25px * var(--scale,1))" : "1.85em";
    svg.style.cssText = "width:"+size+";height:"+size+";display:block;max-width:100%";
    const tile = make("rect");
    for (const [k,v] of Object.entries({x:2,y:1,width:104,height:78,rx:13,fill:palette[grade]})) tile.setAttribute(k,String(v));
    svg.appendChild(tile);
    const mark=make("path");
    mark.setAttribute("fill","none");
    mark.setAttribute("stroke",grade===2||grade===3?"#19293c":"#ffffff");
    mark.setAttribute("stroke-linecap","round");
    mark.setAttribute("stroke-linejoin","round");
    const low=signal.code===18;
    mark.setAttribute("stroke-width",low?"5":"6");
    mark.setAttribute("d",low
      ?"M26 45V20a9 9 0 0 1 18 0v25a15 15 0 1 1-18 0ZM35 31v24m0-3a4 4 0 1 0 .1 0M58 17h30M58 29h13M73 40v26m-13-13 13 13 13-13"
      :"M48 15q6-10 12 0l28 45q4 8-6 8H26q-10 0-6-8ZM54 30v15m0 11v1");
    const route=legend[signal.kind]?.[1];
    if(paths[route]){
      svg.dataset.kind=route;
      mark.setAttribute("d",paths[route]);
      mark.setAttribute("stroke-width","4.8");
    } else if(route==="cold"&&!low){
      svg.dataset.kind="cold";
      mark.setAttribute("d","M29 44V19a8 8 0 1 1 16 0v25a14 14 0 1 1-16 0ZM37 29v25M57 25h25M71 36v28m-11-11 11 11 11-11");
    }
    if(signal.freeze){
      svg.dataset.kind="freeze";
      mark.setAttribute("stroke-width","4");
      mark.setAttribute("d","M23 44V20a8 8 0 1 1 16 0v24a13 13 0 1 1-16 0ZM31 29v25m-4 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0M40 23h6m-6 10h4");
      for(const angle of [0,60,120]){
        const arm=make("path");
        arm.setAttribute("d","M0-22V22M-6-18l6 6 6-6M-6 18l6-6 6 6");
        arm.setAttribute("transform","translate(74 40) rotate("+angle+")");
        arm.setAttribute("stroke",grade===2||grade===3?"#19293c":"#ffffff");
        arm.setAttribute("fill","none");
        arm.setAttribute("stroke-width","3.5");
        arm.setAttribute("stroke-linecap","round");
        arm.setAttribute("stroke-linejoin","round");
        svg.appendChild(arm);
      }
    }
    svg.appendChild(mark);
    return svg;
  }

  function render(node, warning, report) {
    const label=warning.shortLabel||warning.label||"";
    const signal=warning.explicitAction===true
      ?sources(label,warning.alertLevel,label,"")
      :sources(label,warning.alertLevel,warning.title||warning.text,warning.iconUrl||warning.icon);
    const {local,remote,id,issue}=signal;
    const notify=reason=>{
      // Never pass raw titles, locations or URLs to the weather ledger.
      try { report?.(reason,id,{
        kind:signal.kind||"", grade:signal.grade||0,
        english:legend[signal.kind]?.[0]||"", embedded:signal.code>0&&signal.code<=14
      }); } catch { /* diagnostics do not gate the icon */ }
    };
    if (issue === "iconInactive") {
      node.dataset.fallback="true"; node.textContent=""; notify(issue); return;
    }
    const ready=node.firstElementChild;
    if (id && ready?.tagName==="IMG" && ready.complete && ready.naturalWidth>0 && ready.style.display!=="none"
        && ready.dataset.signal===id && ready.dataset.source==="local") {
      ready.alt=label||"气象预警";
      node.dataset.fallback="false";
      notify(signal.qualified?"iconQualified":"iconLocal");return;
    }
    const graphic=standby(node,signal);
    const backup=reason=>{
      node.dataset.fallback="true";
      if(graphic)node.replaceChildren(graphic);
      else node.textContent="⚠";
      notify(reason);
    };
    if (!local) {backup(issue||"iconUnknown");return;}
    function load(src,online) {
      const img=document.createElement("img");
      img.alt=label||"气象预警"; img.referrerPolicy="no-referrer";
      if(online) img.crossOrigin="anonymous";
      if(img.dataset){img.dataset.signal=id;img.dataset.source=online?"remote":"local";}
      const current=()=>img.parentNode===node;
      let timer=0;
      const cancel=()=>{if(timer)clearTimeout(timer);};
      const fail=()=>{
        cancel();
        if(!current())return;
        if(!online&&remote)load(remote,true);
        else backup(online?"iconBothFailed":"iconLocalFailed");
      };
      img.addEventListener("error",fail,{once:true});
      img.addEventListener("load",()=>{
        cancel();if(!current())return;
        if(!(img.naturalWidth>0&&img.naturalHeight>0)){fail();return;}
        img.style.removeProperty("display");
        if(graphic?.parentNode===node)graphic.remove();
        node.dataset.fallback="false";notify(online?"iconRemote":signal.qualified?"iconQualified":"iconLocal");
      },{once:true});
      node.dataset.fallback="true";
      if (graphic) {
        img.style.display="none";
        node.replaceChildren(img,graphic);
        // No empty frame during a stalled load. Bound the time spent waiting
        // for a remote origin; a late callback cannot replace a newer alert.
        timer=setTimeout(()=>{
          if(!current())return;
          if(!online&&remote)load(remote,true);
          else backup(online?"iconRemoteWait":"iconLocalWait");
        },online?4000:2500);
      } else node.replaceChildren(img);
      img.src=src;
    }
    let uri;
    try {uri=chrome.runtime.getURL(local);} catch {}
    if (uri) load(uri,false);
    else backup("iconLocalFailed");
  }
  globalThis.B30OfficialWarningIcons = Object.freeze({resolve,render});
})();
