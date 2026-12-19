(function (root) {
  "use strict";

  // Public travel advice, never an official warning or a local observation.
  // WMO codes / is_day: https://open-meteo.com/en/docs
  // UV >= 3: https://www.who.int/news-room/fact-sheets/detail/ultraviolet-radiation
  // Thunder: https://weather.sz.gov.cn/zhuanti/fangleibaodian/index.html
  // Heat: https://www.nmc.cn/publish/country/warning/megatemperature.html
  // Other thresholds below are conservative product routing rules. They do not
  // assign an official warning level, AQI category, or a medical diagnosis.
  const MAX_ADVICE_AGE_MS = 45 * 60 * 1000;
  const FUTURE_CLOCK_SKEW_MS = 60 * 1000;
  const hourFormatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", hour: "2-digit", hourCycle: "h23",
  });

  function numeric(value, min = -Infinity, max = Infinity) {
    if (!["number", "string"].includes(typeof value) ||
        (typeof value === "string" && value.trim() === "")) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  }

  function timestamp(value) {
    const number = numeric(value, 1, 8640000000000000);
    return number !== null && Number.isSafeInteger(number) ? number : null;
  }

  function isFresh(at, now) {
    return at !== null && now - at >= -FUTURE_CLOCK_SKEW_MS && now - at <= MAX_ADVICE_AGE_MS;
  }

  function daytime(data, now) {
    const at = timestamp(data.observedAt) ?? timestamp(data.savedAt);
    const providerFlag = data.isDay === true || data.isDay === 1 ? true :
      data.isDay === false || data.isDay === 0 ? false : null;
    if (providerFlag !== null && isFresh(at, now)) return providerFlag;
    // Legacy cache fallback only. These are conservative message-routing hours,
    // not an invented sunrise/sunset forecast; the provider flag wins when fresh.
    const hour = Number(hourFormatter.format(now));
    return hour >= 6 && hour < 18;
  }

  function advice(id, type, label, text, advisory, priority = "normal", detail = "", semanticLines = [text]) {
    return {
      id, type, label, text, advisory, semanticLines: [...semanticLines],
      detail: [advisory, detail].filter(Boolean).join("；"),
      severe: priority !== "normal", priority,
      repeatWeight: priority === "critical" ? 4 : priority === "high" ? 3 : 1,
    };
  }

  const PASSENGER_TEXT = "请核对车牌，前往对应分区上车";
  const PASSENGER_DETAIL = "上车前核对完整车牌，待车辆停稳后上车，请勿在车道内停留";
  // These are outdoor model conditions, not measurements inside the B1 pickup
  // area. Mild wind, humidity, daily range and modest heat stay as metrics only.
  const COPY = Object.freeze({
    thunder: ["thunder", "户外雷雨", "雷雨天气，请注意防雷避雨，减少户外停留",
      "避免在树下或露天空旷处避雨，留意现场通行指引", "critical",
      ["雷雨天气，请注意防雷避雨", "减少户外停留"]],
    ice: ["ice", "冰冻提醒", "冰冻天气，外出请留意路面，慢行防滑",
      "拖行李经过湿滑路面时，请放慢脚步", "critical",
      ["冰冻天气，外出请留意路面", "慢行防滑"]],
    snow: ["snow", "雨雪提醒", "雨雪天气，请注意保暖防滑，上下车放慢脚步",
      "拖行李时请留意脚下，待车辆停稳后再上车", "high",
      ["雨雪天气，请注意保暖防滑", "上下车放慢脚步"]],
    "heavy-rain": ["rain", "强降雨提醒", "雨势较大，请避开积水路段，留意现场指引",
      "请留意现场通行安排，如遇积水不要冒险通过", "critical",
      ["雨势较大，请避开积水路段", "留意现场指引"]],
    wind: ["wind", "户外大风", "风力较大，外出请留意高空坠物，远离临时搭建物",
      "步行离站时，避免在广告牌或临时搭建物下方停留", "high",
      ["风力较大，外出请留意高空坠物", "远离临时搭建物"]],
    rain: ["rain", "雨天乘车", "雨天出行，请留意脚下，上车前收好雨具",
      "请勿将雨具放在通道内，待车辆停稳后上车", "high",
      ["雨天出行，请留意脚下", "上车前收好雨具"]],
    fog: ["fog", "户外有雾", "雾天出行，请留意来往车辆，沿人行通道通行",
      "请留意来车，勿在车道内停留", "high",
      ["雾天出行，请留意来往车辆", "沿人行通道通行"]],
    "high-heat": ["heat", "户外高温", "天气炎热，请注意防暑降温，及时补充水分",
      "户外出行请注意遮阳，避免长时间暴晒", "high",
      ["天气炎热，请注意防暑降温", "及时补充水分"]],
    "upcoming-rain": ["rain", "后续降雨提醒", "未来几小时可能有雨，出行请提前备好雨具",
      "后续预报时段有降雨可能，并非已经下雨或已确定降雨时间", "normal",
      ["未来几小时可能有雨", "出行请提前备好雨具"]],
    cold: ["cold", "户外低温", "天气寒冷，请注意添衣保暖，照顾好同行老人和儿童",
      "室外温度和室内体感可能不同，请按自身需要增添衣物", "normal",
      ["天气寒冷，请注意添衣保暖", "照顾好同行老人和儿童"]],
    air: ["air", "室外空气提醒", "室外颗粒物较多，外出请做好防护",
      "如需在户外停留，请按自身需要做好防护", "normal",
      ["室外颗粒物较多", "外出请做好防护"]],
    uv: ["sun", "户外防晒", "紫外线较强，户外活动请注意遮阳防晒",
      "户外活动可使用遮阳伞或帽子，避免长时间暴晒", "normal",
      ["紫外线较强", "户外活动请注意遮阳防晒"]],
  });

  function copy(id, extraDetail = "", priorityOverride = "") {
    const [type, label, text, advisory, priority, semanticLines] = COPY[id];
    return advice(id, type, label, text, advisory, priorityOverride || priority, extraDetail, semanticLines);
  }

  function select(data = {}, nowMs = Date.now()) {
    if (!data || typeof data !== "object" || Array.isArray(data)) data = {};
    const now = timestamp(nowMs) ?? Date.now();
    const observedAt = timestamp(data.observedAt) ?? timestamp(data.savedAt);
    if (observedAt !== null && !isFresh(observedAt, now)) {
      return advice("stale", "normal", "天气提醒", "天气信息暂未更新，请留意天气变化",
        "天气数据待更新，不依据已失效的数据判断当前天气");
    }

    const code = numeric(data.weatherCode, 0, 99);
    const condition = typeof data.condition === "string" ? data.condition : "";
    // A partial reply can refresh temperature without refreshing a retained
    // wind/rain value. Apply the same field clocks as the passenger display.
    const field = (name, lo, hi, air = false) => {
      const raw = data[name + "ObservedAt"] ?? (air ? data.airObservedAt : null);
      const at = raw == null ? observedAt : timestamp(raw);
      if (raw != null && at === null) return null;
      const max = air ? 60 * 60000 : MAX_ADVICE_AGE_MS;
      if (at !== null && (now - at > max || now - at < -FUTURE_CLOCK_SKEW_MS)) return null;
      return numeric(data[name], lo, hi);
    };
    const temp = field("temperature", -80, 65);
    const feels = field("apparentTemperature", -100, 80);
    const wind = field("windSpeed", 0, 150);
    const uv = field("uvIndex", 0, 30, true);
    const pm25 = field("pm25", 0, 5000, true);
    const precipitation = field("precipitation", 0, 1000);
    const rain = field("rain", 0, 1000);
    const snowfall = field("snowfall", 0, 1000);
    const isDay = daytime(data, now);
    const isRain = [51, 53, 55, 61, 63, 65, 80, 81, 82].includes(code) ||
      condition.includes("雨") || (rain !== null && rain > 0) ||
      (precipitation !== null && precipitation > 0);

    if ([95, 96, 99].includes(code) || /雷/.test(condition)) return copy("thunder");
    if ([56, 57, 66, 67].includes(code) || /冻雨|结冰/.test(condition)) return copy("ice");
    if ([71, 73, 75, 77, 85, 86].includes(code) || /雪/.test(condition) ||
        (snowfall !== null && snowfall > 0)) return copy("snow");
    if ([65, 82].includes(code) || /暴雨|大雨/.test(condition)) return copy("heavy-rain");
    // Strong wind precedes light rain; both wind thresholds share useful copy.
    if (wind !== null && wind >= 17.2) return copy("wind", "", "critical");
    if (isRain) return copy("rain");
    if (wind !== null && wind >= 10.8) return copy("wind");
    if ([45, 48].includes(code) || /雾/.test(condition)) return copy("fog");
    if ((temp !== null && temp >= 35) || (feels !== null && feels >= 40)) return copy("high-heat");
    if ((temp !== null && temp <= 5) || (feels !== null && feels <= 0)) return copy("cold");
    if (pm25 !== null && pm25 > 75) return copy("air");

    const upcomingRain = root.B30WeatherForecast?.getRainReminder(data.rainForecast, now);
    if (upcomingRain) return copy("upcoming-rain", upcomingRain.detail);
    if (isDay && uv !== null && uv >= 3) return copy("uv");
    if (!isDay) {
      return advice("night", "moon", "夜间乘车", "上车前请核对车牌，照看随身行李", PASSENGER_DETAIL);
    }
    return advice("normal", [0, 1].includes(code) ? "sun" : "cloudy", "乘车提示", PASSENGER_TEXT, PASSENGER_DETAIL);
  }

  const HAZARDS = "森林草原火险|道路结冰|雷雨大风|低温冰冻|低温冻害|地质灾害|山洪灾害|持续低温|森林火险|海上大雾|海上大风|空气污染|草原火险|道路结雪|雷暴大风|沙尘暴|干热风|强对流|强降温|强降雨|泥石流|重污染|冻雨|台风|暴雨|高温|寒潮|大雾|暴雪|大风|冰雹|干旱|雷电|霜冻|雪灾|严寒|低温|内涝|大雪|寒冷|沙尘|滑坡|降温|雷暴|霾";
  const NAMED_WARNING = new RegExp(`(${HAZARDS})(?:蓝色|黄色|橙色|红色)?预警(?:信号)?`);
  const BARE_HAZARD = new RegExp(`^(${HAZARDS})(?:蓝色|黄色|橙色|红色)?$`);

  function warningName(value) {
    return typeof value === "string" ? value.replace(/\s+/g, "").split(/防御指南|防御措施|防范建议/)[0] : "";
  }

  function splitActionHazard(warning, title, shortLabel) {
    if (warning.explicitAction !== true) return null;
    // The original source title still wins for single alerts. A flag alone cannot replace it.
    const clauses = title.split(/(?:[，,；;。]|并且|并|同时)(?=(?:重新|继续)?(?:发布|改发|解除|取消|终止|撤销))/);
    if (clauses.length < 2) return title ? null : "";
    const issuer = clauses[0].match(/^(?:安徽省)?(?:芜湖市)?(镜湖区|弋江区|鸠江区|湾沚区|繁昌区|南陵县|无为市|芜湖市?)气象(?:台|局)/);
    const alert = shortLabel.match(/^([\u4e00-\u9fff]{1,12})([红橙黄蓝])色预警$/);
    if (title.length > 240 || !issuer || !alert || warning.source !== "官方气象预警" ||
        issuer[1] !== warning.warningRegion || issuer[1] + ":" + alert[1] !== warning.warningIdentity ||
        ({红:"red",橙:"orange",黄:"yellow",蓝:"blue"})[alert[2]] !== warning.alertLevel ||
        BARE_HAZARD.exec(alert[1])?.[1] !== alert[1]) return "";
    clauses[0] = clauses[0].slice(issuer[0].length);
    let active = "";
    for (const clause of clauses) {
      // Restrict this copy decision to the latest explicit action for the exact family.
      // An unknown form is not evidence of the first hazard: use neutral instructions.
      const action = clause.match(/^[于年月日时分秒\d:：./-]*(?:重新|继续)?(发布|改发|解除|取消|终止|撤销|将)([\u4e00-\u9fff]{1,12}?)(?:([红橙黄蓝])色)?(?:预警(?:信号)?|警报)(.*)$/);
      if (!action) return "";
      if (action[2] !== alert[1]) continue;
      active = "";
      if (/解除|取消|终止|撤销/.test(clause)) continue;
      const tail = action[4].replace(/[，,；;。]+$/, "");
      const change = tail.match(/^(?:调整为|变更为|降级为|升级为|改发|更新为|改为)([\u4e00-\u9fff]{0,12})([红橙黄蓝])色(?:预警(?:信号)?|警报)?$/);
      if ((tail || action[1] === "将") && (!change || (change[1] && change[1] !== alert[1]))) continue;
      if ((change ? change[2] : action[3]) === alert[2]) active = alert[1];
    }
    return active;
  }

  function officialHazard(warning) {
    const title = warningName(warning.title);
    const shortLabel = warningName(warning.shortLabel);
    const scoped = splitActionHazard(warning, title, shortLabel);
    if (scoped !== null) return scoped;
    // Existing official-warning ingestion owns validity. A cancellation title is
    // never turned into active hazard copy if it reaches this pure helper.
    if (/解除|取消|终止|撤销/.test(title + shortLabel)) return "";
    const titleMatch = title.match(NAMED_WARNING) || title.match(BARE_HAZARD);
    if (titleMatch) return titleMatch[1];
    // A real but unrecognized official title wins over a lossy derived label.
    if (title.includes("预警") && !/^(?:官方)?气象预警$/.test(title)) return "";
    return (shortLabel.match(NAMED_WARNING) || shortLabel.match(BARE_HAZARD))?.[1] || "";
  }

  function forOfficial(warning = {}) {
    if (!warning || typeof warning !== "object" || Array.isArray(warning)) warning = {};
    const hazard = officialHazard(warning);
    const generic = () => advice("official-general", "warning", "官方气象提醒",
      "请留意现场通知，听从工作人员指引",
      "请以官方发布的预警名称、时间和现场安排为准", "normal", "",
      ["请留意现场通知", "听从工作人员指引"]);
    // Warnings can cover a future period. Their official name and validity are
    // displayed separately; the action copy must not claim the hazard is already
    // happening, or that the underground pickup area is flooded/frozen.
    const precaution = (id, text, semanticLines) => ({ ...copy(id), text, semanticLines });
    let result;
    if (["暴雨","强降雨","内涝"].includes(hazard)) result = precaution("heavy-rain",
      "请注意防雨避险，避开积水路段，留意现场指引",
      ["请注意防雨避险，避开积水路段", "留意现场指引"]);
    else if (["雷电","雷暴"].includes(hazard)) result = precaution("thunder",
      "请注意防雷避雨，减少户外停留", ["请注意防雷避雨", "减少户外停留"]);
    else if (["道路结冰", "道路结雪", "冻雨"].includes(hazard)) result = precaution("ice",
      "外出请留意路面，慢行防滑", ["外出请留意路面", "慢行防滑"]);
    else if (["暴雪","大雪","雪灾"].includes(hazard)) result = precaution("snow",
      "请注意保暖防滑，上下车放慢脚步", ["请注意保暖防滑", "上下车放慢脚步"]);
    else if (["大风", "台风","海上大风"].includes(hazard)) result = precaution("wind",
      "外出请留意高空坠物，远离临时搭建物", ["外出请留意高空坠物", "远离临时搭建物"]);
    else if (hazard === "高温") result = precaution("high-heat",
      "请注意防暑降温，及时补充水分", ["请注意防暑降温", "及时补充水分"]);
    else if (["寒潮", "低温", "低温冰冻","低温冻害","持续低温","严寒","寒冷","降温","强降温"].includes(hazard)) result = advice("cold", "cold", "户外低温",
      "请注意添衣保暖，照顾好同行老人和儿童",
      "预警可能针对后续降温，请以官方时段和实际体感安排出行", "normal", "",
      ["请注意添衣保暖", "照顾好同行老人和儿童"]);
    else if (["大雾","海上大雾"].includes(hazard)) result = advice("fog", "fog", "户外雾天",
      "请留意来往车辆，沿人行通道通行", "步行时请走人行通道，留意来车", "normal", "",
      ["请留意来往车辆", "沿人行通道通行"]);
    else if (["霾","空气污染","重污染"].includes(hazard)) result = advice("air", "air", "户外空气提醒",
      "外出请做好防护，减少户外停留", "如需在户外停留，请按自身需要做好防护", "normal", "",
      ["外出请做好防护", "减少户外停留"]);
    else if (["沙尘暴","沙尘"].includes(hazard)) result = advice("sand", "air", "户外沙尘提醒",
      "外出请做好防风沙措施，减少户外停留",
      "步行时留意来车，避免在广告牌等临时设施下方停留", "normal", "",
      ["外出请做好防风沙措施", "减少户外停留"]);
    else if (["强对流", "雷暴大风", "雷雨大风"].includes(hazard)) result = advice("convection", "thunder", "户外强对流",
      "请注意防雷避雨，留意大风影响和现场指引",
      "强对流可能伴有不同灾害，请以原预警内容和现场通行指引为准", "normal", "",
      ["请注意防雷避雨", "留意大风影响和现场指引"]);
    else if (hazard === "冰雹") result = advice("hail", "thunder", "户外冰雹提醒",
      "请减少户外活动，勿在临时棚架下躲避",
      "请留意现场通行安排，不在临时棚架或广告牌下躲避", "normal", "",
      ["请减少户外活动", "勿在临时棚架下躲避"]);
    // Frost/drought/forest fire and unknown hazards do not imply an icy pickup
    // floor or any other unmeasured local condition. Keep official identity intact.
    else return generic();
    return { ...result, id: `official-${result.id}` };
  }

  function confirmedAction(w) {
    if(w?.explicitAction!==true)return "";
    return splitActionHazard(w,warningName(w.text),warningName(w.label))||"";
  }
  root.B30WeatherAdvice = Object.freeze({ select, daytime, forOfficial, confirmedAction });
})(globalThis);
