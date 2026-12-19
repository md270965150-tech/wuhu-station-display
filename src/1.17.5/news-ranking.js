(() => {
  "use strict";

  const HOUR_MS = 3_600_000;
  const FUTURE_SKEW_MS = 15 * 60 * 1000;
  const LOCAL_DIMENSIONS = new Set(["local", "culture", "transport", "transport-alert"]);
  const DEFAULT_DIMENSION_TARGETS = Object.freeze({ local: 4, china: 4, world: 4 });
  const DEFAULT_TOPIC_CAPS = Object.freeze({
    weather: 1,
    disaster: 1,
    accident: 1,
    crime: 0,
    politics: 2,
    economy: 2,
    culture: 2,
    sports: 2,
    science: 2,
    health: 2,
    education: 1,
    policy: 2,
    "traveler-safety": 2,
    transport: 3,
    general: 6,
  });
  const MIX_CYCLE = ["local", "china", "world"];

  const ADMIN_NOISE_TITLE = /(市委|市政府党组|常委会|书记|领导干部|理论学习|学习贯彻|党建|党员教育|党组织|党课|主题党日|工作会议|工作会谈|座谈会|推进会|研讨会|调研|考察|督导检查|检查指导|部署|党组|人大常委会|政协会议|召开会议|工作总结|慰问|表彰大会|开工仪式|签约仪式|圆满收官|圆满结束|成功举办|采购|招标|中标|成交公告|询价|比选|单一来源|履约验收|人事任免|任前公示)/;
  const CLICKBAIT_TITLE = /(天气说变就变|再发预警|刚刚[！!：:]|重磅[！!：:]|速看[！!：:]|紧急提醒[！!：:]|赶紧收藏|事关|刷屏了|冲上热搜|一大波.{0,8}来了|你知道吗|告诉你|真相是|没想到|竟然|新场景新体验|玩出.{0,8}新精彩|官宣[！!：:]|定了[！!：:]|火了[！!：:]|爆了[！!：:]|必看[！!：:]|一文读懂|看这里|快来打卡|千万别错过|很多人不知道|涉及千家万户|^(?:他|她|他们|她们).{0,24}(?:画下|带来|发现|建议|现身|讲述)|他在.{0,12}[！!]|她在.{0,12}[！!]|他给.{0,12}提了个建议)/;
  const SENSITIVE_TITLE = /(性侵|强奸|猥亵|杀害|凶杀|尸体|砍人|跳楼|自杀|枪击|血案|碎尸|虐童|虐杀|裸聊|偷拍视频|致\s*\d+\s*人(?:死亡|遇难|失联)|\d+\s*人(?:死亡|遇难)|死亡人数|遇难人数)/;
  const QUESTION_CLICKBAIT = /[?？]{1,}|[！!]{2,}|…{2,}|\.{3,}/;
  const NON_HEADLINE_FORMAT = /^(?:视频|微视频|直播|海报|图解|图片|评论|漫评|观察|述评|社评|国际观察)[丨｜|：:]/;
  const MEDIA_WEATHER_TITLE = /(天气|气象|出梅|雨水|降雨|暴雨|高温|强对流|降温|低温|大风|大雾|寒潮|冰雪|结冰|预警)/;
  const PUBLIC_SERVICE_TITLE = /(交通|出行|公交|轨道|机场|车站|客运|道路|公路|高速|大桥|隧道|航道|航行|线路|停运|恢复|管制|绕行|拥堵|施工|开放|预约|活动预告|展览|演出|景区|图书馆|博物馆|教育|就业|招聘|医疗|医保|养老|便民|民生|公共服务|防汛|应急)/;
  const CRITICAL_OPERATION_TITLE = /(全线停运|临时停运|暂停运营|停止运营|线路中断|道路封闭|禁止通行|交通管制|临时管制|严重积水|航道封航|客运停航|红色预警|紧急转移|Ⅰ级应急响应|I级应急响应|一级应急响应)/;
  const CRITICAL_TRAVELER_TITLE = /(暂勿前往|避免前往|尽快撤离|立即撤离|紧急撤离|中止行程)/;
  const HIGH_TRAVELER_TITLE = /(提醒中国公民|中国公民注意|谨慎前往|安全形势|安全提醒|领事提醒|防范.{0,16}(风险|诈骗|袭击|灾害)|撤离)/;
  const STRONG_INTERNATIONAL_SIGNAL = /(联合国|欧盟|北约|世卫组织|国际原子能机构|美国|俄罗斯|英国|法国|德国|意大利|西班牙|加拿大|澳大利亚|新西兰|日本|韩国|朝鲜|印度|巴基斯坦|伊朗|伊拉克|以色列|巴勒斯坦|乌克兰|叙利亚|土耳其|沙特|阿联酋|埃及|南非|巴西|阿根廷|墨西哥|东盟|欧洲|非洲|美洲|中东)/;
  const WEAK_INTERNATIONAL_SIGNAL = /(亚太|全球|国际|海外)/;
  const DOMESTIC_SIGNAL = /(中国|我国|全国|国内多地|国务院|中央部委|国家发展改革委|教育部|公安部|安徽|芜湖|北京|上海|广东|浙江|江苏|山东|河南|湖北|湖南|四川|福建|河北|陕西|山西|江西|广西|贵州|云南|海南|辽宁|吉林|黑龙江|内蒙古|新疆|西藏|宁夏|青海|甘肃)/;
  const NON_PASSENGER_NOTICE = /(采购|招标|中标|成交公告|询价|磋商|竞价|拟聘|录用|任免|人事|招录|遴选|执法艇|船底检测|考核结果|考试成绩|培训|演练|预案解读|工作简报)/;
  const PUBLIC_EMPLOYMENT_SERVICE = /(招聘会|招聘服务|就业服务|招聘专场|就业岗位|求职登记|岗位对接)/;
  const CULTURE_AVAILABILITY = /(预告|即将|将于|开放|预约|报名|展期|持续至|截至|截止|正在展出|正在进行)/;
  const CULTURE_REPORT = /(活动开展|开展了|举行了|已举办|已开展|活动举行|活动举办|回顾|圆满|闭幕|结束|成功举办)/;
  const PASSENGER_ACTION_TITLE = /(换乘|接驳|始发|末班|首班|延时|延长运营|停运|恢复运营|恢复通行|绕行|道路封闭|交通管制|车站封闭|开放预约|预约开放|免费开放|惠民|便民|停水|停电|公共服务)/;
  const TRANSPORT_SUBJECT = /(公交|客运|轨道|地铁|铁路|航班|机场|车站|道路|公路|路段|高速|桥|隧道|班线|渡口|航道|交通)/;
  const OPERATION_ACTION = /(停运|暂停运营|停止运营|线路中断|道路封闭|施工封闭|禁止通行|交通管制|临时管制|恢复(?:正常)?运营|恢复通行|解除管制|运营调整|临时调整|改道运行|绕行|限速运行|调整行车间隔|延长运营|缩短运营|客运停航|航道封航)/;
  const DISASTER_SUBJECT = /(预警|应急响应|防汛响应|水旱灾害防御响应|洪水|山洪|内涝|台风|暴雨|高温|寒潮|地震)/;
  const DISASTER_ACTION = /(发布|启动|提升|提高|调整|解除|终止|降低|紧急转移|转移避险|停课|停业|停产)/;

  function ageInHours(publishedAt, now) {
    if (!timestampValue(publishedAt)) return null;
    return Math.max(0, (now - Number(publishedAt)) / HOUR_MS);
  }

  function itemAgeInHours(item, now) {
    const publishedAt = timestampValue(item?.publishedAt);
    if (!publishedAt) return null;
    // 只有日期没有时分的页面统一按“该日结束”计算有效期。否则一篇23:00
    // 发布但只标注日期的稿件，会在次日凌晨被误判成已超过24小时。
    const effectivePublishedAt = item?.publishedPrecision === "day"
      ? publishedAt + HOUR_MS * 24
      : publishedAt;
    return ageInHours(effectivePublishedAt, now);
  }

  function timestampValue(value) {
    if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
    const result = Number(value);
    return Number.isFinite(result) && result > 0 ? result : null;
  }

  function explicitValidity(item, now) {
    const from = timestampValue(item?.validFrom);
    const until = timestampValue(item?.validUntil);
    if (from && until && until < from) return "invalid-event-window";
    if (until && now >= until) return "event-ended";
    return null;
  }

  function normalizedTitle(title) {
    return String(title || "")
      .normalize("NFKC")
      .replace(/[\s　·•｜|，。、“”‘’：:；;（）()《》【】\[\]—–_-]/g, "")
      .toLowerCase();
  }

  function cleanDisplayTitle(value) {
    return String(value || "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/[\s　]+/g, " ")
      .trim();
  }

  function dimensionBucket(item) {
    if (LOCAL_DIMENSIONS.has(item?.dimension)) return "local";
    if (item?.dimension === "world") return "world";
    return "china";
  }

  function classifyWorldSubject(title) {
    const text = String(title || "");
    const hasStrongInternational = STRONG_INTERNATIONAL_SIGNAL.test(text);
    const hasWeakInternational = WEAK_INTERNATIONAL_SIGNAL.test(text);
    const hasDomestic = DOMESTIC_SIGNAL.test(text);
    if (hasDomestic && !hasStrongInternational) return "domestic";
    if (hasStrongInternational || hasWeakInternational) return "international";
    return "unknown";
  }

  function classifyTitleCategory(title, source = {}) {
    const text = String(title || "");
    if (source.category && source.category !== "general") return source.category;
    if (/(地震|山体滑坡|泥石流|洪水|森林火灾|风暴潮|灾害)/.test(text)) return "disaster";
    if (/(事故|坠毁|相撞|爆炸|火灾|坍塌)/.test(text)) return "accident";
    if (/(案件|警方通报|抓获|犯罪|诈骗|盗窃|嫌疑人)/.test(text)) return "crime";
    if (MEDIA_WEATHER_TITLE.test(text)) return "weather";
    if (/(公交|轨道|地铁|铁路|机场|航班|客运|道路|公路|高速|交通|车站|出行)/.test(text)) return "transport";
    if (/(医院|医疗|健康|疾病|疫苗|医保|养老|卫生)/.test(text)) return "health";
    if (/(教育中心|学校|校园|课程|教学|STEAM|研学)/i.test(text)) return "education";
    if (/(科技|科学|航天|卫星|人工智能|机器人|芯片|科研)/.test(text)) return "science";
    if (/(展览|演出|博物馆|图书馆|文化|文旅|景区|非遗|艺术)/.test(text)) return "culture";
    if (/(体育|赛事|比赛|夺冠|运动员|全运会|奥运)/.test(text)) return "sports";
    if (/(经济|金融|消费|市场|企业|产业|外贸|投资)/.test(text)) return "economy";
    if (/(政策|办法|条例|规定|补贴|标准|公共服务)/.test(text)) return "policy";
    return dimensionBucket(source) === "world" ? "world" : "general";
  }

  function alertTypeForTitle(title) {
    if (/(雷暴|雷雨|强对流)/.test(title)) return "thunder";
    if (/(雨雪|冰雪|结冰|冻雨|降雪|寒潮)/.test(title)) return "snow";
    if (/(暴雨|强降雨|积水|降雨)/.test(title)) return "rain";
    if (/(高温|酷暑)/.test(title)) return "heat";
    if (/(大风|台风)/.test(title)) return "wind";
    if (/(大雾|浓雾)/.test(title)) return "fog";
    if (/(低温|冰冻)/.test(title)) return "cold";
    return undefined;
  }

  function isOfficialUrgent(item, source = {}) {
    const channel = item?.channel || source.channel;
    // A scraped title cannot promote itself to an official interruption. The
    // configured source must explicitly be an announcement authority.
    const hasAuthority = source.alertAuthority === true;
    if (!hasAuthority) return false;
    // Overseas travel advisories remain sourced world news. They must not occupy
    // the local service-alert slots or evade the world-news allocation.
    if (!LOCAL_DIMENSIONS.has(source.dimension)) return false;
    const title = String(item?.title || "");
    if (NON_PASSENGER_NOTICE.test(title) || /招聘/.test(title) || /(辟谣|网传|传言|谣言|否认|未发布|不实信息)/.test(title)) return false;
    if (source.category === "traveler-safety") {
      return HIGH_TRAVELER_TITLE.test(title) || CRITICAL_TRAVELER_TITLE.test(title);
    }
    if (channel !== "serviceAlert") return false;
    if (source.category === "disaster") {
      return DISASTER_SUBJECT.test(title) && DISASTER_ACTION.test(title);
    }
    return TRANSPORT_SUBJECT.test(title) && OPERATION_ACTION.test(title)
      && !/(并未停运|未停运|不停运|不会停运|不实施管制|不实行管制)/.test(title);
  }

  function canInterruptNow(item, source, now) {
    if (!isOfficialUrgent(item, source) || !LOCAL_DIMENSIONS.has(source.dimension)
      || source.channel !== "serviceAlert" || source.category !== "transport") return false;
    if (explicitValidity(item, now) || (timestampValue(item.validFrom) || 0) > now) return false;
    const title = String(item.title || "");
    // A future announcement can be useful news, but is not an immediate local disruption.
    const knownActiveStart = timestampValue(item.validFrom) && item.validFrom <= now;
    if (/(拟|预计|计划|可能|曾经|此前|昨日|昨天)/.test(title)) return false;
    if (!knownActiveStart && /(将于|将实施|将停运|明日|明天|后天|下周|届时|\d{1,2}月\d{1,2}日|20\d{2}[-/]\d)/.test(title)) return false;
    if (STRONG_INTERNATIONAL_SIGNAL.test(title) && !/芜湖/.test(title)) return false;
    const explicitLocal = /芜湖|芜宣机场/.test(title);
    const operatorOwnLine = source.id === "wuhu-rail-operations"
      && /(?:轨道交通|轨道|地铁)(?:全线|[一二三四五六七八九十\d]+号线)/.test(title)
      && !/(合肥|南京|马鞍山|宣城|铜陵|北京|上海|广州|深圳|杭州|苏州|无锡|常州|武汉|成都|重庆|宁波|西安|郑州)/.test(title);
    if (!explicitLocal && !operatorOwnLine) return false;
    return CRITICAL_OPERATION_TITLE.test(title) || /(恢复(?:正常)?运营|恢复通行|解除管制|施工封闭)/.test(title);
  }

  function newsThemeKey(item) {
    if (item.officialAlert || LOCAL_DIMENSIONS.has(item.dimension) && item.category === "transport") return "";
    const text = String(item.title || "");
    // Only analysis/commentary about a named conference shares a slot. Actual
    // agreements, dates, transport changes and other factual developments remain distinct.
    const commentary = /(解读|解析|报告|评论|展望|前景|新坐标|合作新|定义|“深圳时间”|\"深圳时间\")/.test(text);
    if (!commentary || /(签署|签订|达成协议|通过决议|取消|延期|停运|管制)/.test(text)) return "";
    if (/(APEC|亚太经合组织|亚太共同体|亚太合作)/i.test(text)) return "analysis:apec";
    const conference = text.match(/G20|二十国集团|G7|七国集团|COP\d{1,2}/i)?.[0];
    return conference ? `analysis:${conference.toUpperCase().replace("二十国集团", "G20").replace("七国集团", "G7")}` : "";
  }

  function eventFingerprint(item) {
    const core = normalizedTitle(item?.title || "");
    const publishedAt = Number(item?.publishedAt);
    const day = Number.isFinite(publishedAt) ? Math.floor((publishedAt + 8 * HOUR_MS) / (24 * HOUR_MS)) : "undated";
    return `${dimensionBucket(item)}:${item?.category || "general"}:${day}:${core}`;
  }

  function sameEvent(left, right, now = Date.now()) {
    const leftFuture = (timestampValue(left.validFrom) || 0) > now;
    const rightFuture = (timestampValue(right.validFrom) || 0) > now;
    // A scheduled next state at the same URL is not the current operating state.
    if (leftFuture !== rightFuture) return false;
    if (left.url && right.url && left.url === right.url) return true;
    // Keep dates, road names, line numbers, and operational state. Similar
    // wording is not sufficient evidence that two transport notices are one event.
    const leftCore = normalizedTitle(left.title);
    const rightCore = normalizedTitle(right.title);
    if (!leftCore || !rightCore) return false;
    const leftAt = Number(left.publishedAt), rightAt = Number(right.publishedAt);
    if (!Number.isFinite(leftAt) || !Number.isFinite(rightAt)) return false;
    const sameBeijingDate = Math.floor((leftAt + 8 * HOUR_MS) / (24 * HOUR_MS))
      === Math.floor((rightAt + 8 * HOUR_MS) / (24 * HOUR_MS));
    return leftCore === rightCore && sameBeijingDate;
  }

  function exclusionReason(item, source = {}, now = Date.now()) {
    const title = cleanDisplayTitle(item?.title);
    if (!title) return "empty-title";
    if (globalThis.B30NewsTextDecoder?.isCorruptText(title) || /\uFFFD|锟斤拷/.test(title)) return "corrupt-title";
    const length = Array.from(title).length;
    if (length < Number(source.minTitleLength || 8)) return "title-too-short";
    if (length > Number(source.maxTitleLength || 160)) return "title-too-long";
    if (!/[\u4e00-\u9fff]/.test(title)) return "no-chinese-title";
    // Local administrative activity is not useful boarding-screen content.
    // Do not discard factual national/international news merely for words such
    // as "meeting" or "visit"; procurement/personnel notices remain excluded.
    if (LOCAL_DIMENSIONS.has(source.dimension) && ADMIN_NOISE_TITLE.test(title)) return "administrative-noise";
    if (NON_PASSENGER_NOTICE.test(title)) return "non-passenger-notice";
    if (/招聘/.test(title) && !PUBLIC_EMPLOYMENT_SERVICE.test(title)) return "unit-recruitment";
    if (CLICKBAIT_TITLE.test(title) || QUESTION_CLICKBAIT.test(title)) return "clickbait";
    if (NON_HEADLINE_FORMAT.test(title)) return "non-headline-format";
    if (SENSITIVE_TITLE.test(title) && source.allowSensitive !== true) return "sensitive";
    if (source.filterWeatherNews && MEDIA_WEATHER_TITLE.test(title)) return "media-weather";
    if (source.requiredTitlePattern && !source.requiredTitlePattern.test(title)) return "source-topic-mismatch";
    if (source.excludedTitlePattern && source.excludedTitlePattern.test(title)) return "source-excluded-topic";
    if (source.dimension === "culture" && CULTURE_REPORT.test(title) && !CULTURE_AVAILABILITY.test(title)) return "activity-report";
    if (source.dimension === "world"
      && source.category !== "traveler-safety"
      && classifyWorldSubject(title) === "domestic") return "world-domestic-subject";

    const validityError = explicitValidity(item, now);
    if (validityError) return validityError;
    const publishedAt = timestampValue(item?.publishedAt);
    if (!publishedAt) return source.allowUndated === true ? null : "missing-published-at";
    if (publishedAt > now + Number(source.futureSkewMs || FUTURE_SKEW_MS)) return "future-published-at";
    const ageHours = itemAgeInHours(item, now);
    const maxAgeHours = Number(source.maxAgeHours || (source.maxAgeDays ? source.maxAgeDays * 24 : 24));
    const liveOperationWindow = source.alertAuthority === true && source.channel === "serviceAlert"
      && source.category === "transport" && timestampValue(item.validUntil) > now
      && timestampValue(item.validFrom) && item.validFrom <= now && isOfficialUrgent(item, source);
    if (Number.isFinite(ageHours) && ageHours > maxAgeHours && !liveOperationWindow) return "expired";
    return null;
  }

  function freshnessScore(ageHours) {
    if (ageHours <= 2) return 30;
    if (ageHours <= 6) return 24;
    if (ageHours <= 12) return 18;
    if (ageHours <= 24) return 10;
    if (ageHours <= 36) return 4;
    return 0;
  }

  function publicValueScore(category) {
    return {
      "service-alert": 20,
      transport: 24,
      health: 14,
      education: 4,
      science: 13,
      policy: 12,
      culture: 11,
      world: 9,
      sports: 8,
      economy: 8,
      general: 7,
      weather: 4,
      disaster: 2,
      accident: 1,
      crime: 0,
    }[category] ?? 6;
  }

  function rankSourceItems(items, source, now = Date.now()) {
    const seen = new Set();
    const ranked = [];

    for (const rawItem of Array.isArray(items) ? items : []) {
      const title = cleanDisplayTitle(rawItem.title);
      const item = {
        ...rawItem,
        source: rawItem.publisher || source.publisher || rawItem.source || source.label,
        publisher: rawItem.publisher || source.publisher || rawItem.source || source.label,
        sourceLabel: rawItem.sourceLabel || source.label || source.publisher,
        sourceId: rawItem.sourceId || source.id || source.dimension,
        channel: rawItem.channel || source.channel || "general",
        dimension: rawItem.dimension || source.dimension,
        title,
      };
      const scopeTime = source.alertAuthority === true
        ? `:${item.publishedAt || ""}:${item.validFrom || ""}:${item.validUntil || ""}` : "";
      const key = normalizedTitle(title) + scopeTime;
      if (!key || seen.has(key)) continue;
      const rejectedBecause = exclusionReason(item, source, now);
      if (rejectedBecause) continue;

      const ageHours = itemAgeInHours(item, now) || 0;
      const eligibleServiceAlert = isOfficialUrgent(item, source);
      const urgent = eligibleServiceAlert && (timestampValue(item.validFrom) || 0) <= now;
      const category = urgent ? "service-alert" : classifyTitleCategory(title, {
        ...source, ...item, category: source.category || (item.category === "service-alert" ? "general" : item.category),
      });
      let score = Number(source.trustScore ?? source.baseScore ?? 20);
      score += freshnessScore(ageHours);
      score += publicValueScore(category);
      if (LOCAL_DIMENSIONS.has(item.dimension) && category === "transport") score += 12;
      if (LOCAL_DIMENSIONS.has(item.dimension) && PASSENGER_ACTION_TITLE.test(title)) score += 20;
      else if (LOCAL_DIMENSIONS.has(item.dimension) && PUBLIC_SERVICE_TITLE.test(title) && category !== "education") score += 8;
      if (item.channel === "localService" && (PASSENGER_ACTION_TITLE.test(title) || CULTURE_AVAILABILITY.test(title) || PUBLIC_EMPLOYMENT_SERVICE.test(title))) score += 8;
      if (source.dimension === "culture" && !CULTURE_AVAILABILITY.test(title)) score -= 12;
      if (category === "transport" && /(计划新建|规划建设|拟建|远期规划)/.test(title)) score -= 18;
      if (urgent) score += CRITICAL_OPERATION_TITLE.test(title) ? 38 : 24;

      let priority = "normal";
      let repeatWeight = 1;
      if (urgent && CRITICAL_OPERATION_TITLE.test(title)) {
        priority = "critical";
        repeatWeight = 4;
      } else if (urgent && (item.category === "traveler-safety" || source.category === "traveler-safety") && CRITICAL_TRAVELER_TITLE.test(title)) {
        priority = "critical";
        repeatWeight = 4;
      } else if (urgent) {
        priority = "high";
        repeatWeight = 2;
      }
      const eligibleAlertPriority = eligibleServiceAlert && CRITICAL_OPERATION_TITLE.test(title) ? "critical" : "high";

      const enriched = {
        ...item,
        category,
        eventKey: eventFingerprint({ ...item, category }),
        score,
        priority,
        repeatWeight,
        officialAlert: urgent,
        eligibleServiceAlert,
        eligibleAlertPriority: eligibleServiceAlert ? eligibleAlertPriority : undefined,
        interruptEligible: eligibleServiceAlert && canInterruptNow(item, source, Math.max(now, timestampValue(item.validFrom) || now)),
        authoritativeSource: source.alertAuthority === true,
        interruptNow: urgent && canInterruptNow(item, source, now),
        localAuthority: source.alertAuthority === true && LOCAL_DIMENSIONS.has(source.dimension),
        explicitOperationWindow: source.alertAuthority === true && source.channel === "serviceAlert"
          && source.category === "transport" && !!timestampValue(item.validFrom) && !!timestampValue(item.validUntil),
        freshness: ageHours <= 24 ? "today" : "recent",
        alertType: urgent ? alertTypeForTitle(title) : undefined,
        sourceQuota: Number(source.quota || 0) || undefined,
        sourceMaxAgeHours: Number(source.maxAgeHours || (source.maxAgeDays ? source.maxAgeDays * 24 : 0)) || undefined,
      };
      if (!urgent && score < Number(source.minScore || 40)) continue;
      seen.add(key);
      ranked.push(enriched);
    }

    return keepLatestPreciseOperations(ranked, now)
      .sort((left, right) => right.score - left.score || Number(right.publishedAt) - Number(left.publishedAt))
      .slice(0, Number(source.quota || ranked.length));
  }

  function dedupeEvents(items, now = Date.now()) {
    const selected = [];
    // For an article updated at the same URL, its latest state wins even when
    // an older shutdown headline had a higher urgency score.
    const ordered = [...items].sort((left, right) => Number(right.publishedAt) - Number(left.publishedAt) || right.score - left.score);
    for (const item of ordered) {
      if (selected.some((candidate) => sameEvent(candidate, item, now))) continue;
      selected.push(item);
    }
    return selected;
  }

  function preciseRailState(item, now = Date.now()) {
    if (item.officialAlert !== true || item.channel !== "serviceAlert") return null;
    if ((timestampValue(item.validFrom) || 0) > now || explicitValidity(item, now)) return null;
    const title = normalizedTitle(item.title);
    // Only explicit present-state statements for one exact rail scope may
    // supersede each other; no inference from forecasts or vague road notices.
    if (/(将|拟|预计|计划|可能|视情|尚未|未恢复|暂不恢复|部分恢复|逐步恢复)/.test(title)) return null;
    const restored = /恢复(?:正常)?运营/.test(title);
    const stopped = /(临时停运|暂停运营|停止运营|全线停运)/.test(title);
    if (restored === stopped) return null;
    const scopes = [...title.matchAll(/(?:芜湖)?(?:轨道交通|轨道|地铁)(全线|[一二三四五六七八九十\d]+号线)/g)];
    if (scopes.length !== 1) return null;
    const identity = item.publisher || item.sourceId;
    if (!identity) return null;
    return { key: `${identity}:${scopes[0][0]}`, state: restored ? "restored" : "stopped" };
  }

  function keepLatestPreciseOperations(items, now = Date.now()) {
    return items.filter((item) => {
      const state = preciseRailState(item, now);
      if (!state) return true;
      return !items.some((candidate) => {
        if (candidate === item || Number(candidate.publishedAt) <= Number(item.publishedAt)) return false;
        // Date-only notices on the same day do not establish a reliable order.
        const sameDay = Math.floor((Number(candidate.publishedAt) + 8 * HOUR_MS) / (24 * HOUR_MS))
          === Math.floor((Number(item.publishedAt) + 8 * HOUR_MS) / (24 * HOUR_MS));
        if (sameDay && (candidate.publishedPrecision === "day" || item.publishedPrecision === "day")) return false;
        const newer = preciseRailState(candidate, now);
        return newer && newer.key === state.key;
      });
    });
  }

  function mergeRankedSources(lists) {
    const pools = (Array.isArray(lists) ? lists : []).map((list) => [...(Array.isArray(list) ? list : [])]);
    const merged = [];
    let added = true;
    while (added) {
      added = false;
      for (const pool of pools) {
        const item = pool.shift();
        if (!item) continue;
        merged.push(item);
        added = true;
      }
    }
    return merged;
  }

  function canAddNormal(item, state, options, allowSamePublisher = false, fallback = false, enforceTargets = false) {
    const bucket = dimensionBucket(item);
    // A 4/4/4 preference is not permission to fill the entire screen with one
    // category when another feed fails. At most six of any one category.
    if (state.dimensionCounts[bucket] >= options.dimensionMax) return false;
    if (enforceTargets && state.dimensionCounts[bucket] >= Number(options.dimensionTargets[bucket] || 0)) return false;
    const cap = bucket === "local"
      ? (fallback ? Math.min(4, options.localSourceCap + 1) : options.localSourceCap)
      : fallback ? options.fallbackSourceCap : options.sourceCap;
    const publisher = item.publisher || item.source || item.sourceId || "unknown";
    // A publisher's China slot must not consume its World slot. Keep a separate
    // total cap as well, so the same outlet cannot dominate all three columns.
    if ((state.bucketSourceCounts[bucket][publisher] || 0) >= cap) return false;
    if ((state.sourceCounts[publisher] || 0) >= options.publisherTotalCap) return false;
    const topicCap = options.topicCaps[item.category];
    if (Number.isFinite(Number(topicCap)) && (state.topicCounts[item.category] || 0) >= Number(topicCap)) return false;
    if (!allowSamePublisher && state.lastPublisher && state.lastPublisher === publisher) return false;
    return true;
  }

  function addNormal(item, state) {
    const bucket = dimensionBucket(item);
    const publisher = item.publisher || item.source || item.sourceId || "unknown";
    state.items.push({ ...item, priority: "normal", repeatWeight: 1, interruptNow: false, alertType: undefined, alertLevel: undefined });
    state.dimensionCounts[bucket] += 1;
    state.sourceCounts[publisher] = Number(state.sourceCounts[publisher] || 0) + 1;
    state.bucketSourceCounts[bucket][publisher] = Number(state.bucketSourceCounts[bucket][publisher] || 0) + 1;
    state.topicCounts[item.category] = Number(state.topicCounts[item.category] || 0) + 1;
    state.lastPublisher = publisher;
  }

  function interleaveNormalItems(items) {
    const pools = Object.fromEntries(MIX_CYCLE.map((bucket) => [bucket, items.filter((item) => dimensionBucket(item) === bucket)]));
    const mixed = [];
    while (MIX_CYCLE.some((bucket) => pools[bucket].length)) {
      for (const bucket of MIX_CYCLE) {
        const pool = pools[bucket];
        if (!pool.length) continue;
        const previousPublisher = mixed[mixed.length - 1]?.publisher;
        const alternative = pool.findIndex((item) => item.publisher !== previousPublisher);
        mixed.push(pool.splice(alternative < 0 ? 0 : alternative, 1)[0]);
      }
    }
    return mixed;
  }

  function buildNewsQueue(input, rawOptions = {}) {
    const queueNow = Number(rawOptions.now || Date.now());
    const flattened = (Array.isArray(input) ? input : []).flat(Infinity).filter((item) => {
      if (!item) return false;
      if (globalThis.B30NewsTextDecoder?.isCorruptText(item.title) || /\uFFFD|锟斤拷/.test(String(item.title || ""))) return false;
      const publishedAt = timestampValue(item.publishedAt);
      if (!publishedAt || publishedAt > queueNow + FUTURE_SKEW_MS || explicitValidity(item, queueNow)) return false;
      if (timestampValue(item.sourceCacheUntil) && item.sourceCacheUntil <= queueNow) return false;
      const maxAgeHours = Number(item.sourceMaxAgeHours)
        || (dimensionBucket(item) === "local" ? 72 : dimensionBucket(item) === "world" ? 36 : 24);
      if (item.explicitOperationWindow === true && item.officialAlert === true
        && timestampValue(item.validFrom) <= queueNow && timestampValue(item.validUntil) > queueNow) return true;
      return itemAgeInHours(item, queueNow) <= maxAgeHours;
    }).map((item) => {
      const eligible = LOCAL_DIMENSIONS.has(item.dimension) && (item.eligibleServiceAlert === true || item.officialAlert === true);
      const active = eligible && (timestampValue(item.validFrom) || 0) <= queueNow;
      const priority = active ? item.eligibleAlertPriority || item.priority || "high" : "normal";
      return { ...item, officialAlert: active, priority,
        interruptNow: active && (item.interruptEligible === true || item.interruptNow === true),
        repeatWeight: active ? priority === "critical" ? 4 : 2 : 1 };
    });
    const maxCount = Math.min(12, Math.max(1, Number(rawOptions.maxCount || 12)));
    const options = {
      totalLimit: Math.min(maxCount, Math.max(1, Number(rawOptions.targetCount || rawOptions.totalLimit || 12))),
      hardLimit: Math.min(16, Math.max(1, Number(rawOptions.hardLimit || 16))),
      dimensionTargets: { ...DEFAULT_DIMENSION_TARGETS, ...(rawOptions.dimensionTargets || {}) },
      topicCaps: { ...DEFAULT_TOPIC_CAPS, ...(rawOptions.topicCaps || {}) },
      sourceCap: Math.min(2, Math.max(1, Number(rawOptions.sourceCap || 2))),
      localSourceCap: Math.min(4, Math.max(1, Number(rawOptions.localSourceCap || 3))),
      fallbackSourceCap: Math.min(3, Math.max(1, Number(rawOptions.fallbackSourceCap || 3))),
      publisherTotalCap: Math.min(4, Math.max(1, Number(rawOptions.publisherTotalCap || 4))),
      dimensionMax: 6,
    };
    const deduped = keepLatestPreciseOperations(dedupeEvents(flattened, queueNow), queueNow);
    const serviceAlerts = deduped
      .filter((item) => item.officialAlert === true && ["critical", "high"].includes(item.priority))
      .sort((left, right) => right.score - left.score || Number(right.publishedAt) - Number(left.publishedAt))
      .slice(0, Math.min(4, options.hardLimit));
    const alertKeys = new Set(serviceAlerts.map((item) => item.eventKey));
    const seenThemes = new Set();
    const pool = deduped
      .filter((item) => !alertKeys.has(item.eventKey))
      .sort((left, right) => right.score - left.score || Number(right.publishedAt) - Number(left.publishedAt))
      .filter((item) => {
        const theme = newsThemeKey(item);
        if (theme && seenThemes.has(theme)) return false;
        if (theme) seenThemes.add(theme);
        return true;
      });

    const normalLimit = Math.min(options.totalLimit, options.hardLimit - serviceAlerts.length);
    const state = {
      items: [],
      dimensionCounts: { local: 0, china: 0, world: 0 },
      sourceCounts: Object.create(null),
      bucketSourceCounts: { local: Object.create(null), china: Object.create(null), world: Object.create(null) },
      topicCounts: Object.create(null),
      lastPublisher: "",
    };
    let cycleIndex = 0;
    let stalledCycles = 0;
    while (pool.length && state.items.length < normalLimit && stalledCycles < MIX_CYCLE.length) {
      const desiredBucket = MIX_CYCLE[cycleIndex % MIX_CYCLE.length];
      cycleIndex += 1;
      let index = pool.findIndex((item) => dimensionBucket(item) === desiredBucket && canAddNormal(item, state, options, false, false, true));
      if (index < 0) index = pool.findIndex((item) => dimensionBucket(item) === desiredBucket && canAddNormal(item, state, options, true, false, true));
      if (index < 0) {
        stalledCycles += 1;
        continue;
      }
      stalledCycles = 0;
      addNormal(pool.splice(index, 1)[0], state);
    }

    // First complete missing 4/4/4 slots with a modest publisher relaxation.
    // Only then allow qualified other categories to fill remaining slots.
    // Never loosen freshness, title quality or event deduplication to reach 12.
    for (const bucket of MIX_CYCLE) {
      while (pool.length && state.items.length < normalLimit) {
        const index = pool.findIndex((item) => dimensionBucket(item) === bucket && canAddNormal(item, state, options, true, true, true));
        if (index < 0) break;
        addNormal(pool.splice(index, 1)[0], state);
      }
    }
    // A third item from a national/international publisher (fourth locally)
    // is used only when the normal diversity pass cannot supply enough items.
    for (const fallback of [false, true]) {
      let advanced = true;
      while (advanced && pool.length && state.items.length < normalLimit) {
        advanced = false;
        for (const bucket of ["local", "china", "world"]) {
          if (state.items.length >= normalLimit) break;
          let index = pool.findIndex((item) => dimensionBucket(item) === bucket && canAddNormal(item, state, options, false, fallback));
          if (index < 0) index = pool.findIndex((item) => dimensionBucket(item) === bucket && canAddNormal(item, state, options, true, fallback));
          if (index < 0) continue;
          addNormal(pool.splice(index, 1)[0], state);
          advanced = true;
        }
      }
    }

    // Re-interleave after fallback; otherwise newly filled categories bunch at
    // the tail and the user sees a different cycle on each refresh.
    state.items = interleaveNormalItems(state.items);
    const items = [...serviceAlerts, ...state.items].slice(0, options.hardLimit);
    return {
      items,
      normalItems: state.items,
      serviceAlerts,
      diagnostics: {
        inputCount: flattened.length,
        dedupedCount: deduped.length,
        outputCount: items.length,
        normalCount: state.items.length,
        serviceAlertCount: serviceAlerts.length,
        dimensionCounts: state.dimensionCounts,
        sourceCounts: state.sourceCounts,
        bucketSourceCounts: state.bucketSourceCounts,
        publisherTotalCap: options.publisherTotalCap,
        rotation: [...MIX_CYCLE],
        topicCounts: state.topicCounts,
        targetCount: options.totalLimit,
        dimensionTargets: options.dimensionTargets,
        themeSuppressedCount: deduped.filter((item) => !alertKeys.has(item.eventKey)).length - pool.length - state.items.length,
      },
    };
  }

  globalThis.B30NewsRanking = Object.freeze({
    rankSourceItems,
    mergeRankedSources,
    buildNewsQueue,
    classifyWorldSubject,
    isOfficialUrgent,
    eventFingerprint,
    exclusionReason,
    explicitValidity,
    newsThemeKey,
    normalizedTitle,
  });
})();
