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
  const colors = ["", "红色", "橙色", "黄色", "蓝色"];
  const levels = ["", "red", "orange", "yellow", "blue"];
  const compact = value => String(value || "").replace(/\s+/g, "");

  function parseName(value) {
    const parts = compact(value).replace(/[（(【\[][^）)】\]]*[）)】\]]$/u, "").split(/发布|气象台|升级为|降级为|变更为|更新为|调整为|改发|改为|：|:/);
    let text = parts.pop();
    // In “将暴雨红色预警信号降级为橙色预警信号”, the final clause
    // carries only the current colour; preserve the named hazard, not the old grade.
    if (/^(红色|橙色|黄色|蓝色)预警/.test(text)) {
      const previous = parts.pop() || "";
      const kind = names.slice(1).filter(name => previous.includes(name)).sort((a,b) => b.length-a.length)[0];
      if (kind) text = kind + text;
    }
    const match = text.match(/^([\u4e00-\u9fff]+?)(红色|橙色|黄色|蓝色)?预警(?:信号)?[。！!]?$/);
    return match ? { code: names.indexOf(match[1]), grade: colors.indexOf(match[2] || "") } : null;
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
    // A shortened label can lose distinctions such as 雷雨大风 vs 大风.
    if (/解除|取消|终止|撤销/.test(compact(title) + compact(label))) return {};
    const full = parseName(title);
    const short = parseName(label);
    const img = original(url);
    const grade = alertLevel ? levels.indexOf(String(alertLevel).toLowerCase()) : full?.grade || short?.grade;
    if (!(grade > 0) || (full?.grade && full.grade !== grade) || (short?.grade && short.grade !== grade)) return {};
    // If only a shortened label survived, a same-level original can
    // disambiguate 大风 and 雷雨大风, 海上大雾 and 大雾, etc.
    const originalCode = img?.grade === grade ? img.code : 0;
    let code = full?.code || short?.code;
    if (!(code > 0) || (!full && originalCode && names[originalCode]?.endsWith(names[code]))) {
      code = originalCode;
    }
    if (!names[code]) return {};
    const file = "p" + String(code).padStart(4, "0") + "00" + grade + ".png";
    return {
      local: names[code] ? "weather-icons/official/" + file : "",
      remote: originalCode === code ? img.url : ""
    };
  }

  function resolve(label, alertLevel = "", title = "", url = "") {
    return sources(label, alertLevel, title, url).local || "";
  }

  function render(node, warning) {
    const label = warning.shortLabel || warning.label || "";
    // A validated mixed-action bulletin may also contain a cancellation of
    // another signal. The original image can belong to that older signal.
    const { local, remote } = warning.explicitAction===true
      ? sources(label,warning.alertLevel,label,"")
      : sources(label, warning.alertLevel, warning.title || warning.text, warning.iconUrl || warning.icon);
    const choices = [];
    if (local) choices.push(chrome.runtime.getURL(local));
    if (remote) choices.push(remote);
    function load(index) {
      if (!choices[index]) {
        node.dataset.fallback = "true";
        node.textContent = "预警";
        return;
      }
      node.dataset.fallback = "false";
      const image = document.createElement("img");
      image.alt = label || "气象预警";
      image.referrerPolicy = "no-referrer";
      if (choices[index] === remote) image.crossOrigin = "anonymous";
      image.addEventListener("error", () => {
        if (image.parentNode === node) load(index + 1);
      }, { once: true });
      node.replaceChildren(image);
      image.src = choices[index];
    }
    load(0);
  }
  globalThis.B30OfficialWarningIcons = Object.freeze({ resolve, render });
})();
