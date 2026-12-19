/* HJ 633—2026 表1/附录A；WHO Global Solar UV Index 符号五档配色。
 * 色点保留原色，中文等级为同色系高对比文字。不得由 PM2.5 或美/欧 AQI 反推中国 AQI。 */
(() => {
  "use strict";
  const tables = {
  "aqi": [
    {"min":1,"max":50,"label":"优","color":"#00E400","inkDay":"#116641","inkNight":"#91E6AD"},
    {"min":51,"max":100,"label":"良","color":"#FFFF00","inkDay":"#725900","inkNight":"#FFE78B"},
    {"min":101,"max":150,"label":"轻度污染","color":"#FF7E00","inkDay":"#944600","inkNight":"#FFB373"},
    {"min":151,"max":200,"label":"中度污染","color":"#FF0000","inkDay":"#AE2429","inkNight":"#FF9DA0"},
    {"min":201,"max":300,"label":"重度污染","color":"#99004C","inkDay":"#8E2157","inkNight":"#FAA7D1"},
    {"min":301,"max":null,"label":"严重污染","color":"#7E0023","inkDay":"#7E1634","inkNight":"#F8A6B9"}
  ],
  "uvi": [
    {"min":0,"max":2,"label":"弱","color":"#289500","inkDay":"#39651B","inkNight":"#A4D992"},
    {"min":3,"max":5,"label":"中等","color":"#F7E400","inkDay":"#705800","inkNight":"#FFE78B"},
    {"min":6,"max":7,"label":"强","color":"#F85900","inkDay":"#994000","inkNight":"#FFB373"},
    {"min":8,"max":10,"label":"很强","color":"#D8001D","inkDay":"#AD162D","inkNight":"#FFA3AC"},
    {"min":11,"max":null,"label":"极强","color":"#6B49C8","inkDay":"#6444A8","inkNight":"#CCB8FF"}
  ]
};
  Object.values(tables).forEach(list => {list.forEach(Object.freeze);Object.freeze(list);});
  Object.freeze(tables);
  function grade(kind, value) {
    const list=tables[kind];
    if (!Array.isArray(list) || !Number.isFinite(value) || value < 0) return null;
    if (kind==="aqi" && (!Number.isInteger(value) || value<1 || value>500)) return null;
    const n=Math.round(value);
    return list.find(row=>n>=row.min && (row.max===null || n<=row.max)) || null;
  }
  function visibility(metres) {
    if(!Number.isFinite(metres) || metres<0) return "";
    return metres<1000 ? Math.min(999,Math.round(metres))+" m" : (Math.round(metres/100)/10)+" km";
  }
  globalThis.B30WeatherGrades=Object.freeze({grade, visibility});
})();
