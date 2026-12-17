// 芜湖市生态环境局公开“实时空气质量状况”链接到省厅此芜湖（340200）城市报。
// 仅提取小时综合 AQI，不载入页面、照片或脚本，不使用单个站点或单项污染物代替。
(() => {
  "use strict";
  const apiUrl = "https://sthjt.ah.gov.cn/site/label/8888?labelName=airQualityRate&cityCode=340200&file=%2Fsthjt%2Fsskqzl_index1";
  const source = "安徽省生态环境厅（芜湖市）";
  const empty = Object.freeze({chinaAqi:null,chinaAqiObservedAt:null,chinaAqiSource:null});
  // History is a separate, timestamped readout, never a live grade. The
  // 135-minute limit for current AQI and all legacy consumers is unchanged.
  const maxAgeMs = 135 * 60000, historyMaxAgeMs = 6 * 3600000;
  const names = ["优","良","轻度污染","中度污染","重度污染","严重污染"];
  function qualified(x,now,limit){
    if (!x || x.chinaAqiSource !== source || !Number.isInteger(x.chinaAqi) || x.chinaAqi<1 || x.chinaAqi>500 ||
        !Number.isFinite(now) || !Number.isSafeInteger(x.chinaAqiObservedAt) || x.chinaAqiObservedAt<=0 ||
        x.chinaAqiObservedAt>now+60000 || now-x.chinaAqiObservedAt>limit) return null;
    return {chinaAqi:x.chinaAqi,chinaAqiObservedAt:x.chinaAqiObservedAt,chinaAqiSource:source};
  }
  function fresh(x,now){return qualified(x,now,maxAgeMs);}
  function inspect(markup,now){
    if (typeof markup!=="string" || markup.length>65536) return {reason:"invalid"};
    // Bind the publication hour and value to the official real-time AQI block.
    // In particular, do not read the separately dated photograph or an AQ forecast.
    // The grade text cell may have a CSS class (e.g. qwr_c for 轻度污染). Its class is not a data value.
    // Examples embedded in script/template/comment blocks are not observations.
    const visible=markup.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template)\b[\s\S]*?(?:<\/\1\s*>|$)/gi," ");
    const hit=visible.match(/<div\s+class=["']update_tit["']\s*>\s*实时空气质量指数\s*<i>\s*(\d{4}-\d{2}-\d{2})\s+([01]?\d|2[0-3])时\s*<\/i>\s*<\/div>\s*<div\s+class=["']detai_content["']\s*>\s*<div\s+class=["']detai_l fl["']\s*>\s*<ul>\s*<li\s+class=["']drod["']\s*>\s*(\d{1,3})\s*<\/li>\s*<li(?:\s+class\s*=\s*(?:"[^"<>]{0,160}"|'[^'<>]{0,160}'))?\s*>\s*(优|良|轻度污染|中度污染|重度污染|严重污染)\s*<\/li>/i);
    if(!hit)return {reason:"invalid"};
    const h=hit[2].padStart(2,"0"), at=Date.parse(hit[1]+"T"+h+":00:00+08:00"), n=Number(hit[3]);
    if(!Number.isFinite(at)||new Date(at+28800000).toISOString().slice(0,13)!==hit[1]+"T"+h)return {reason:"invalid"};
    if(n<1 || n>500 || hit[4]!==names[n<=50?0:n<=100?1:n<=150?2:n<=200?3:n<=300?4:5])return {reason:"invalid",at};
    if(!Number.isFinite(now))return {reason:"clock",at};
    if(at>now+60000)return {reason:"future",at};
    const value={chinaAqi:n,chinaAqiObservedAt:at,chinaAqiSource:source};
    if(now-at>maxAgeMs)return {reason:"stale",at,historical:qualified(value,now,historyMaxAgeMs)};
    return {value,at};
  }
  function parse(markup,now){return inspect(markup,now).value || null;}
  function select(now,limit,values){
    let best=null;
    for(const value of values){const v=qualified(value,now,limit);if(v&&(!best||v.chinaAqiObservedAt>best.chinaAqiObservedAt))best=v;}
    return best;
  }
  function latest(now,...values){return select(now,maxAgeMs,values);}
  function recent(now,...values){return select(now,historyMaxAgeMs,values);}
  globalThis.B30ChinaAir=Object.freeze({apiUrl,source,maxAgeMs,historyMaxAgeMs,empty,fresh,parse,inspect,latest,recent});
})();
