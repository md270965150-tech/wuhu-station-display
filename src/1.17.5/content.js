(() => {
  "use strict";

  const HOST_ID = "b30-weather-extension-host";
  const EXTENSION_VERSION = globalThis.chrome?.runtime?.getManifest?.()?.version || "未知";
  const LAYOUT_KEY = "b30OverlayWidgetLayoutsV9";
  const NOTICE_TEXT_KEY = "b30CustomAnnouncementText";
  const HINT_KEY = "b30OverlayLayoutHintSeenV4";
  const WEATHER_REFRESH_MS = Math.max(5, Math.min(30, Number(globalThis.B30_WEATHER_CONFIG?.refreshMinutes) || 15)) * 60 * 1000;
  const WEATHER_RETRY_INITIAL_MS = Math.max(1, Math.min(5, Number(globalThis.B30_WEATHER_CONFIG?.retryInitialMinutes) || 1)) * 60 * 1000;
  const WEATHER_RETRY_MAX_MS = Math.max(WEATHER_RETRY_INITIAL_MS, Math.min(5, Number(globalThis.B30_WEATHER_CONFIG?.retryMaxMinutes) || 5) * 60 * 1000);
  const WEATHER_MAX_AGE_MS = 45 * 60 * 1000;
  const AIR_MAX_AGE_MS = (Number(globalThis.B30_WEATHER_CONFIG?.airMaxAgeMinutes) || 60) * 60 * 1000;
  const NEWS_REFRESH_MS = Math.max(1, Math.min(60, Number(globalThis.B30_WEATHER_CONFIG?.newsRefreshMinutes) || 5)) * 60 * 1000;
  const NEWS_ITEM_MS = Math.max(8, Math.min(60, Number(globalThis.B30_WEATHER_CONFIG?.newsItemSeconds) || 12)) * 1000;
  const NOTICE_ITEM_MS = Math.max(8, Math.min(60, Number(globalThis.B30_WEATHER_CONFIG?.noticeItemSeconds) || 8)) * 1000;
  const OFFLINE_RETRY_MS = 5 * 60 * 1000;
  const MAINTENANCE_TICK_MS = 30 * 1000;
  const HIDDEN_MAINTENANCE_TICK_MS = 5 * 60 * 1000;
  const REQUEST_WATCHDOG_MS = 45 * 1000;
  const FULLSCREEN_INITIAL_DELAY_MS = 20 * 1000;
  const FULLSCREEN_CHECK_MS = 2 * 60 * 1000;
  const WARNING_CACHE_MAX_MS = 60 * 60 * 1000;
  const NEWS_QUEUE_MIN_TARGET = Math.max(1, Math.min(12, Number(globalThis.B30_WEATHER_CONFIG?.newsTargetCount) || 12));
  const NEWS_QUEUE_HARD_LIMIT = Math.max(1, Math.min(12, Number(globalThis.B30_WEATHER_CONFIG?.newsMaxCount) || 12));
  const NEWS_CACHE_MAX_MS = Math.max(1, Number(globalThis.B30_WEATHER_CONFIG?.newsCacheMaxHours) || 2) * 60 * 60 * 1000;
  const MAX_FUTURE_CLOCK_SKEW_MS = 15 * 60 * 1000;
  const MAX_URGENT_AGE_MS = 24 * 60 * 60 * 1000;
  const EDGE = 8;
  const DEFAULT_NOTICE = "请核对车牌，前往对应分区上车｜文明乘车，有序出行";
  const bulletinClock = globalThis.B30BulletinLayout.createClock();
  const displayNow = globalThis.B30BulletinLayout.displayNow || (()=>Date.now());
  const BLOCKED_NEWS_TITLE = /(天气说变就变|再发预警|刚刚[！!：:]|重磅[！!：:]|速看[！!：:]|紧急提醒[！!：:]|赶紧收藏|事关所有人|刷屏了|冲上热搜|一大波.{0,8}来了|你知道吗|真相是|没想到|竟然)/;
  const MEDIA_WEATHER_TITLE = /(天气|气象|出梅|雨水|降雨|暴雨|高温|强对流|降温|低温|大风|大雾|寒潮|冰雪|结冰|预警)/;

  let pageAqi = null;
  function publishWeather(payload) {
    try { globalThis.B30StationScreen?.updateWeather(payload); } catch { /* Public screen is optional. */ }
  }

  function publishBulletin(payload, at = displayNow()) {
    const current = bulletinClock.publish(payload, at);
    try { globalThis.B30StationScreen?.updateBulletin({ ...payload, startedAt: current.startedAt, perPageMs: current.plan.perPageMs }); } catch { /* Public screen is optional. */ }
  }

  if (document.getElementById(HOST_ID)) return;

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.dataset.b30Version = EXTENSION_VERSION;
  host.setAttribute("aria-label", "芜湖天气、权威要闻和自定义公告");
  const shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .widget {
      --scale: 1;
      position: fixed;
      z-index: 2147483646;
      display: none;
      align-items: center;
      color: #fff;
      font-family: "Microsoft YaHei", "PingFang SC", Arial, sans-serif;
      user-select: none;
      pointer-events: auto;
      overflow: hidden;
      container-type: size;
      contain: layout paint style;
      isolation: isolate;
    }
    .widget.visible { display: flex; }
    .widget:hover { outline: 1px dashed rgba(128, 234, 255, .76); outline-offset: 2px; }
    .drag-grip, .reset, .edit, .resize-grip {
      position: absolute;
      z-index: 4;
      display: grid;
      place-items: center;
      border: 0;
      color: #c9f7ff;
      background: rgba(0, 21, 36, .84);
      opacity: 0;
      transition: opacity .15s ease;
      font-family: "Microsoft YaHei", sans-serif;
    }
    .widget:hover .drag-grip, .widget:hover .reset, .widget:hover .edit, .widget:hover .resize-grip { opacity: .94; }
    .drag-grip { left: 2px; top: 50%; width: 20px; height: 32px; transform: translateY(-50%); border-radius: 8px; cursor: move; font-size: 16px; }
    .reset { right: 3px; top: 3px; width: 20px; height: 20px; border-radius: 50%; cursor: pointer; font-size: 12px; }
    .edit { right: 27px; top: 3px; min-width: 42px; height: 20px; padding: 0 6px; border-radius: 10px; cursor: pointer; font-size: 11px; font-weight: 800; }
    .resize-grip { right: 1px; bottom: 1px; width: 21px; height: 21px; border-radius: 9px 0 10px 0; cursor: nwse-resize; font-size: 12px; }

    .weather {
      flex: 0 0 calc(425px * var(--scale));
      align-self: stretch;
      display: none;
      grid-template-columns: calc(34px * var(--scale)) minmax(calc(145px * var(--scale)), calc(180px * var(--scale))) auto auto;
      grid-template-rows: auto auto;
      align-content: center;
      column-gap: calc(7px * var(--scale));
      row-gap: calc(2px * var(--scale));
      width: min(29%, calc(425px * var(--scale)));
      min-width: calc(390px * var(--scale));
      min-height: 0;
      padding: 0 calc(8px * var(--scale)) 0 0;
      border: 0;
      border-radius: 0;
      color: #fff;
      background: transparent;
      box-shadow: none;
      white-space: nowrap;
      overflow: hidden;
    }
    .weather.visible { display: grid; }
    .weather-icon { grid-column: 1; grid-row: 1; align-self: center; width: calc(36px * var(--scale)); text-align: center; font-family: "Segoe UI Emoji", "Apple Color Emoji", sans-serif; font-size: calc(32px * var(--scale)); line-height: 1; }
    .weather-copy { grid-column: 2; grid-row: 1; display: flex; flex-direction: column; justify-content: center; gap: calc(1px * var(--scale)); min-width: 0; overflow: hidden; }
    .weather-main { display: flex; align-items: center; gap: calc(5px * var(--scale)); min-width: 0; overflow: hidden; line-height: 1.1; }
    .weather-location { display: flex; flex: none; align-items: center; gap: calc(4px * var(--scale)); color: #91e7ff; font-size: calc(13px * var(--scale)); font-weight: 900; }
    .weather-location::after { content: "·"; color: rgba(145, 231, 255, .62); }
    .weather-condition { flex: none; overflow: hidden; color: #edf9ff; text-overflow: ellipsis; font-size: calc(13px * var(--scale)); font-weight: 800; }
    .weather-temperature { flex: none; color: #f4fbff; font-size: calc(13px * var(--scale)); font-weight: 900; text-shadow: 0 0 6px rgba(135, 220, 255, .24); }
    .weather-sub { display: flex; flex-direction: column; align-items: flex-start; gap: 0; min-width: 0; overflow: hidden; font-size: calc(13px * var(--scale)); font-weight: 900; line-height: 1.08; }
    .weather-feels { flex: none; color: #ffd94f; text-shadow: 0 0 6px rgba(255, 205, 48, .3); }
    .weather-range { overflow: hidden; color: #8edfff; text-overflow: ellipsis; }
    .weather-wind-panel { grid-column: 3; grid-row: 1; align-self: center; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: calc(3px * var(--scale)); min-width: calc(58px * var(--scale)); padding-left: calc(6px * var(--scale)); border-left: 1px solid rgba(88, 207, 234, .32); line-height: 1.05; }
    .weather-wind-panel span, .weather-wind-panel small { font-size: calc(13px * var(--scale)); font-weight: 900; }
    .weather-wind-panel span { color: #9aefd2; }
    .weather-wind-panel small { color: #8edfff; }
    .weather-environment { grid-column: 4; grid-row: 1; align-self: center; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: calc(1px * var(--scale)); min-width: calc(112px * var(--scale)); padding-left: calc(7px * var(--scale)); border-left: 1px solid rgba(88, 207, 234, .32); color: #bcefff; font-size: calc(13px * var(--scale)); font-weight: 900; line-height: 1.04; }
    .weather-environment span { white-space: nowrap; }
    .weather-environment strong { color: #f7fbff; font-weight: 900; }
    .weather-alert { grid-column: 1 / -1; grid-row: 2; display: flex; align-items: center; min-width: 0; min-height: calc(18px * var(--scale)); margin-top: 0; padding: calc(2px * var(--scale)) calc(2px * var(--scale)) 0; gap: calc(3px * var(--scale)); overflow: hidden; border: 0; border-top: 1px solid rgba(255, 222, 91, .3); border-radius: 0; color: #fff0a8; background: transparent; font-size: calc(12.25px * var(--scale)); font-weight: 900; line-height: 1.05; white-space: nowrap; text-shadow: 0 0 6px rgba(255, 205, 45, .18); }
    .weather-alert-icon { flex: none; font-family: "Segoe UI Emoji", "Apple Color Emoji", sans-serif; font-size: 1.15em; }
    .weather-alert-icon img { display: block; width: calc(25px * var(--scale)); height: calc(25px * var(--scale)); object-fit: contain; }
    .weather-alert-label { flex: none; padding: .03em .25em; border-radius: 999px; color: #2c2100; background: #ffe04d; font-size: 1em; }
    .weather-alert-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .weather.severe .weather-alert, .weather.critical .weather-alert { color: #ffd86a; }
    .weather.official-warning .weather-alert-label { color: inherit; }
    .weather[data-alert-level="blue"] .weather-alert-label { color: #fff; background: #1486c8; }
    .weather[data-alert-level="yellow"] .weather-alert-label { color: #241b00; background: #f8e13a; }
    .weather[data-alert-level="orange"] .weather-alert-label { color: #fff; background: #ff951c; }
    .weather[data-alert-level="red"] .weather-alert-label { color: #fff; background: #d23213; }
    .cached { color: #ffd66a; }

    .announcement {
      --text-fit: 1;
      min-width: 360px;
      min-height: 44px;
      max-width: 2400px;
      max-height: 240px;
      padding: 2px 74px 2px 29px;
      gap: calc(10px * var(--scale));
      justify-content: flex-start;
      border: 2px solid rgba(169, 68, 255, .92);
      border-radius: 12px;
      background: rgba(2, 25, 43, .985);
      box-shadow: inset 0 0 8px rgba(80, 35, 175, .13), 0 0 6px rgba(163, 54, 255, .28);
    }
    .announcement-news { display: flex; flex: 1; align-items: center; justify-content: flex-start; gap: calc(12px * var(--scale)); min-width: 0; height: 100%; overflow: hidden; }
    .announcement-provenance {
      flex: none;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: calc(2px * var(--scale));
      max-width: calc(230px * var(--scale));
      min-width: 0;
      overflow: hidden;
    }
    .announcement-source {
      display: block;
      min-width: calc(118px * var(--scale));
      max-width: 100%;
      overflow: hidden;
      padding: calc(5px * var(--scale)) calc(12px * var(--scale));
      border-radius: 999px;
      color: #041722;
      background: #ffdf43;
      font-size: calc(17px * var(--scale));
      font-weight: 900;
      text-align: center;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .announcement-published {
      display: block;
      max-width: 100%;
      padding: 0 calc(6px * var(--scale));
      overflow: hidden;
      color: #a9dded;
      font-size: calc(11px * var(--scale));
      font-weight: 800;
      letter-spacing: .01em;
      line-height: 1.05;
      text-align: center;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .announcement-published[hidden] { display: none; }
    .announcement.custom-mode .announcement-source { color: #fff; background: #8e42d2; }
    .announcement.cached-news .announcement-source { background: #b7c1ca; }
    /* 普通新闻显示黄色维度标签；真实发布者只保留在悬停说明中，不占用大屏空间。 */
    .announcement.urgent-mode { border-color: rgba(255, 112, 48, .98); box-shadow: inset 0 0 9px rgba(255, 79, 25, .15), 0 0 7px rgba(255, 79, 25, .34); }
    .announcement.urgent-mode .announcement-source { color: #fff; background: #e94b35; }
    .announcement.urgent-mode[data-alert-type="rain"] .announcement-source { background: #168bd2; }
    .announcement.urgent-mode[data-alert-type="thunder"] .announcement-source { background: #a43ad1; }
    .announcement.urgent-mode[data-alert-type="snow"] .announcement-source { color: #052239; background: #83ddff; }
    .announcement.urgent-mode[data-alert-type="ice"] .announcement-source { color: #fff; background: #4c78c2; }
    .announcement.urgent-mode[data-alert-type="heat"] .announcement-source { background: #ef6a25; }
    .announcement.urgent-mode[data-alert-type="wind"] .announcement-source { color: #261b00; background: #ffc342; }
    .announcement.urgent-mode[data-alert-type="fog"] .announcement-source { background: #708ca0; }
    .announcement.urgent-mode[data-alert-type="cold"] .announcement-source { background: #397bd8; }
    .announcement.urgent-mode[data-alert-level="blue"] .announcement-source { color: #fff; background: #1486c8; }
    .announcement.urgent-mode[data-alert-level="yellow"] .announcement-source { color: #241b00; background: #f8e13a; }
    .announcement.urgent-mode[data-alert-level="orange"] .announcement-source { color: #fff; background: #ff951c; }
    .announcement.urgent-mode[data-alert-level="red"] .announcement-source { color: #fff; background: #d23213; }
    .announcement-text {
      display: flex;
      flex: 1;
      align-items: center;
      justify-content: flex-start;
      min-width: 0;
      max-width: 100%;
      max-height: 100%;
      gap: calc(12px * var(--scale));
      overflow: hidden;
      text-align: left;
      white-space: nowrap;
      line-height: 1.25;
      font-size: clamp(19px, calc(36px * var(--scale) * var(--text-fit)), 52px);
      font-weight: 900;
      cursor: text;
    }
    .announcement-primary { color: #ffe129; }
    .announcement-separator { color: rgba(151, 221, 255, .62); }
    .announcement-secondary { color: #eef7ff; }
    .announcement-text > .announcement-secondary { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .announcement-text > .announcement-secondary.two-line-news { display: -webkit-box; overflow: hidden; white-space: normal; text-align: left; text-overflow: ellipsis; -webkit-box-orient: vertical; -webkit-line-clamp: 2; font-size: clamp(15px, calc(27px * var(--scale) * var(--text-fit)), 39px); line-height: 1.14; }
    .announcement-alert-icon { flex: none; font-family: "Segoe UI Emoji", "Apple Color Emoji", sans-serif; font-size: 1.12em; }
    .announcement-alert-icon img { display: block; width: 1.85em; height: 1.85em; object-fit: contain; }

    .hint {
      position: fixed;
      z-index: 2147483647;
      left: 50%;
      bottom: 8vh;
      transform: translateX(-50%);
      padding: 10px 16px;
      border: 1px solid rgba(74, 220, 255, .72);
      border-radius: 8px;
      color: #fff;
      background: rgba(1, 18, 31, .96);
      box-shadow: 0 8px 28px rgba(0,0,0,.45);
      font: 14px/1.5 "Microsoft YaHei", sans-serif;
      opacity: 0;
      pointer-events: none;
      transition: opacity .3s ease;
    }
    .hint.show { opacity: 1; }

    .editor-backdrop {
      position: fixed;
      z-index: 2147483647;
      inset: 0;
      display: none;
      align-items: center;
      justify-content: center;
      background: rgba(0, 9, 18, .66);
      font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
      pointer-events: auto;
    }
    .editor-backdrop.show { display: flex; }
    .editor-panel { width: min(620px, calc(100vw - 40px)); padding: 20px; border: 1px solid #17cbea; border-radius: 12px; color: #fff; background: #071f32; box-shadow: 0 18px 60px rgba(0,0,0,.55); }
    .editor-title { margin-bottom: 8px; font-size: 20px; font-weight: 900; }
    .editor-help { margin-bottom: 10px; color: #9edcf2; font-size: 13px; line-height: 1.5; }
    .editor-text { display: block; width: 100%; min-height: 116px; resize: vertical; padding: 12px; border: 1px solid #2e7a9b; border-radius: 8px; outline: none; color: #fff; background: #03131f; font: 17px/1.55 "Microsoft YaHei", sans-serif; }
    .editor-text:focus { border-color: #1edbff; box-shadow: 0 0 0 2px rgba(30, 219, 255, .18); }
    .editor-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 14px; }
    .editor-actions button { padding: 8px 17px; border: 0; border-radius: 7px; cursor: pointer; font: 700 14px "Microsoft YaHei", sans-serif; }
    .editor-default { margin-right: auto; color: #d8f7ff; background: #16445a; }
    .editor-cancel { color: #d8f7ff; background: #315262; }
    .editor-save { color: #001722; background: #25d8f5; }

    @container (max-height: 60px) {
      .weather-alert { display: none; }
      .weather { grid-template-rows: 1fr; row-gap: 0; }
    }
    @container (min-height: 82px) {
      .weather-alert { min-height: calc(22px * var(--scale)); font-size: calc(14px * var(--scale)); }
    }
    @container (max-height: 54px) {
      .announcement { padding-top: 3px; padding-bottom: 3px; }
      .announcement-text { font-size: clamp(15px, calc(22px * var(--scale) * var(--text-fit)), 30px); }
      .announcement-source { font-size: 11px; }
      .announcement-published { display: none; }
    }
  `;

  function createButton(className, text, title) {
    const button = document.createElement("button");
    button.className = className;
    button.type = "button";
    button.textContent = text;
    button.title = title;
    return button;
  }

  const weather = document.createElement("section");
  weather.className = "weather";
  weather.setAttribute("aria-label", "芜湖天气");
  const weatherIcon = document.createElement("div");
  weatherIcon.className = "weather-icon";
  const weatherCopy = document.createElement("div");
  weatherCopy.className = "weather-copy";
  const weatherMain = document.createElement("div");
  weatherMain.className = "weather-main";
  const weatherLocation = document.createElement("span");
  weatherLocation.className = "weather-location";
  const weatherCondition = document.createElement("span");
  weatherCondition.className = "weather-condition";
  const weatherTemperature = document.createElement("span");
  weatherTemperature.className = "weather-temperature";
  weatherMain.append(weatherLocation, weatherCondition, weatherTemperature);
  const weatherSub = document.createElement("div");
  weatherSub.className = "weather-sub";
  const weatherFeels = document.createElement("span");
  weatherFeels.className = "weather-feels";
  const weatherRange = document.createElement("span");
  weatherRange.className = "weather-range";
  weatherSub.append(weatherFeels, weatherRange);
  const weatherWindPanel = document.createElement("div");
  weatherWindPanel.className = "weather-wind-panel";
  const weatherWindSpeed = document.createElement("span");
  const weatherWindLevel = document.createElement("small");
  weatherWindPanel.append(weatherWindSpeed, weatherWindLevel);
  const weatherEnvironment = document.createElement("div");
  weatherEnvironment.className = "weather-environment";
  const weatherPm25 = document.createElement("span");
  const weatherUv = document.createElement("span");
  const weatherHumidity = document.createElement("span");
  weatherEnvironment.append(weatherPm25, weatherUv, weatherHumidity);
  const weatherAlert = document.createElement("div");
  weatherAlert.className = "weather-alert";
  const weatherAlertIconNode = document.createElement("span");
  weatherAlertIconNode.className = "weather-alert-icon";
  const weatherAlertLabel = document.createElement("span");
  weatherAlertLabel.className = "weather-alert-label";
  const weatherAlertText = document.createElement("span");
  weatherAlertText.className = "weather-alert-text";
  weatherAlert.append(weatherAlertIconNode, weatherAlertLabel, weatherAlertText);
  weatherCopy.append(weatherMain, weatherSub);
  weather.append(weatherIcon, weatherCopy, weatherWindPanel, weatherEnvironment, weatherAlert);

  const announcement = document.createElement("section");
  announcement.className = "widget announcement visible";
  announcement.setAttribute("aria-label", "新闻和自定义乘车公告");
  const noticeDrag = createButton("drag-grip", "⠿", "拖动位置；双击恢复默认位置和大小");
  const noticeEdit = createButton("edit", "编辑", "修改公告文字");
  const noticeReset = createButton("reset", "↺", "恢复默认位置和大小");
  const noticeResize = createButton("resize-grip", "◢", "拖动调整大小");
  const noticeProvenance = document.createElement("div");
  noticeProvenance.className = "announcement-provenance";
  const noticeSource = document.createElement("div");
  noticeSource.className = "announcement-source";
  const noticePublished = document.createElement("div");
  noticePublished.className = "announcement-published";
  noticePublished.hidden = true;
  noticeProvenance.append(noticeSource, noticePublished);
  const noticeText = document.createElement("div");
  noticeText.className = "announcement-text";
  noticeText.title = "双击修改公告文字";
  let currentNewsHeadline = null;
  const announcementNews = document.createElement("div");
  announcementNews.className = "announcement-news";
  announcementNews.append(noticeProvenance, noticeText);
  announcement.append(noticeDrag, weather, announcementNews, noticeEdit, noticeReset, noticeResize);

  const hint = document.createElement("div");
  hint.className = "hint";
  hint.textContent = "底部新闻按芜湖要闻、中国要闻、国际要闻三个维度轮播；官方紧急预警会自动增加轮次";

  const editorBackdrop = document.createElement("div");
  editorBackdrop.className = "editor-backdrop";
  const editorPanel = document.createElement("div");
  editorPanel.className = "editor-panel";
  const editorTitle = document.createElement("div");
  editorTitle.className = "editor-title";
  editorTitle.textContent = "修改现场公告";
  const editorHelp = document.createElement("div");
  editorHelp.className = "editor-help";
  editorHelp.textContent = "输入自己的现场公告，它会与芜湖要闻、中国要闻和国际要闻轮流显示。用“｜”可分隔黄色主提示和白色副提示。";
  const editorText = document.createElement("textarea");
  editorText.className = "editor-text";
  editorText.maxLength = 300;
  const editorActions = document.createElement("div");
  editorActions.className = "editor-actions";
  const editorDefault = createButton("editor-default", "恢复默认文字", "恢复默认文字");
  const editorCancel = createButton("editor-cancel", "取消", "取消修改");
  const editorSave = createButton("editor-save", "保存", "保存文字");
  editorActions.append(editorDefault, editorCancel, editorSave);
  editorPanel.append(editorTitle, editorHelp, editorText, editorActions);
  editorBackdrop.appendChild(editorPanel);

  shadow.append(style, announcement, hint, editorBackdrop);
  document.documentElement.appendChild(host);
  globalThis.B30StationScreen?.registerLegacyHost(host);

  const defaultLayout = (key) => {
    const width = Math.max(360, window.innerWidth - Math.round(window.innerWidth * .04));
    const height = 74;
    return {
      x: Math.round((window.innerWidth - width) / 2),
      y: window.innerHeight - height - Math.max(10, Math.round(window.innerHeight * .016)),
      width,
      height,
    };
  };

  const limits = {
    announcement: { minWidth: 720, minHeight: 58, maxWidth: 2400, maxHeight: 220 },
  };

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
  }

  function clampLayout(layout, key) {
    const rule = limits[key];
    const width = clamp(layout.width, rule.minWidth, Math.min(rule.maxWidth, window.innerWidth - EDGE * 2));
    const height = clamp(layout.height, rule.minHeight, Math.min(rule.maxHeight, window.innerHeight - EDGE * 2));
    return {
      width,
      height,
      x: clamp(layout.x, EDGE, window.innerWidth - width - EDGE),
      y: clamp(layout.y, EDGE, window.innerHeight - height - EDGE),
    };
  }

  function updateScale(widget, key, layout) {
    const baseWidth = 1800;
    const baseHeight = 74;
    const minScale = .62;
    widget.style.setProperty("--scale", String(clamp(Math.min(layout.width / baseWidth, layout.height / baseHeight), minScale, 1.75)));
  }

  function applyLayout(widget, key, layout) {
    const next = clampLayout(layout, key);
    widget.style.left = `${next.x}px`;
    widget.style.top = `${next.y}px`;
    widget.style.width = `${next.width}px`;
    widget.style.height = `${next.height}px`;
    updateScale(widget, key, next);
    return next;
  }

  async function saveLayout(key, layout) {
    const stored = await chrome.storage.local.get(LAYOUT_KEY);
    await chrome.storage.local.set({ [LAYOUT_KEY]: { ...(stored[LAYOUT_KEY] || {}), [key]: layout } });
  }

  async function restoreLayout(widget, key) {
    const stored = await chrome.storage.local.get(LAYOUT_KEY);
    return applyLayout(widget, key, stored[LAYOUT_KEY]?.[key] || defaultLayout(key));
  }

  function enableLayout(widget, key, dragGrip, resizeGrip, resetButton) {
    let current = null;
    restoreLayout(widget, key).then((layout) => { current = layout; });

    const startOperation = (event, mode) => {
      event.preventDefault();
      event.stopPropagation();
      const rect = widget.getBoundingClientRect();
      const start = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height };

      const move = (pointerEvent) => {
        const dx = pointerEvent.clientX - start.x;
        const dy = pointerEvent.clientY - start.y;
        current = mode === "move"
          ? applyLayout(widget, key, { x: start.left + dx, y: start.top + dy, width: start.width, height: start.height })
          : applyLayout(widget, key, { x: start.left, y: start.top, width: start.width + dx, height: start.height + dy });
      };

      const end = () => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", end, true);
        if (current) void saveLayout(key, current);
      };

      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", end, true);
    };

    dragGrip.addEventListener("pointerdown", (event) => startOperation(event, "move"));
    resizeGrip.addEventListener("pointerdown", (event) => startOperation(event, "resize"));
    const reset = async () => {
      current = applyLayout(widget, key, defaultLayout(key));
      await saveLayout(key, current);
    };
    dragGrip.addEventListener("dblclick", reset);
    resetButton.addEventListener("click", reset);

    const observer = new ResizeObserver(() => {
      const rect = widget.getBoundingClientRect();
      updateScale(widget, key, { width: rect.width, height: rect.height });
      if (key === "announcement" && currentNewsHeadline) window.setTimeout(() => fitNewsHeadline(currentNewsHeadline), 0);
    });
    observer.observe(widget);
  }

  enableLayout(announcement, "announcement", noticeDrag, noticeResize, noticeReset);

  window.addEventListener("resize", () => {
    void restoreLayout(announcement, "announcement");
  });

  chrome.storage.local.get(HINT_KEY).then((stored) => {
    if (stored[HINT_KEY]) return;
    hint.classList.add("show");
    window.setTimeout(() => hint.classList.remove("show"), 9000);
    void chrome.storage.local.set({ [HINT_KEY]: true });
  });

  function weatherSymbol(code, condition) {
    condition = String(condition || "");
    if (code === null || code === undefined || code === "") return "🌡️";
    const numericCode = Number(code);
    if (numericCode === 0) return "☀️";
    if (numericCode === 1) return "🌤️";
    if (numericCode === 2) return "⛅";
    if (numericCode === 3) return "☁️";
    if ([45, 48].includes(numericCode)) return "🌫️";
    if ([51, 53, 55, 80, 81, 82].includes(numericCode)) return "🌦️";
    if ([56, 57, 66, 67].includes(numericCode)) return "🧊";
    if ([61, 63, 65].includes(numericCode)) return "🌧️";
    if ([71, 73, 75, 77, 85, 86].includes(numericCode)) return "🌨️";
    if ([95, 96, 99].includes(numericCode)) return "⛈️";
    if (condition.includes("雷")) return "⛈️";
    if (condition.includes("雨")) return "🌧️";
    if (condition.includes("雪")) return "🌨️";
    if (condition === "晴") return "☀️";
    if (condition.includes("雾")) return "🌫️";
    return "🌡️";
  }

  function windForceLevel(speed) {
    const value = Math.max(0, Number(speed) || 0);
    const limits = [0.3, 1.6, 3.4, 5.5, 8, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];
    const level = limits.findIndex((limit) => value < limit);
    return level === -1 ? 12 : level;
  }

  function weatherAlertIcon(type) {
    if (type === "moon") return "🌙";
    if (type === "thunder") return "⛈️";
    if (type === "rain") return "🌧️";
    if (type === "snow") return "🌨️";
    if (type === "ice") return "🧊";
    if (type === "heat") return "🌡️";
    if (type === "wind") return "💨";
    if (type === "fog") return "🌫️";
    if (type === "cold") return "🥶";
    if (type === "sun") return "☀️";
    if (type === "air") return "😷";
    if (type === "humidity") return "💧";
    if (type === "cloudy") return "⛅";
    return "ℹ️";
  }

  function uvLevel(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "暂无";
    const uv = Math.round(value);
    return uv < 3 ? "弱" : uv < 6 ? "中等" : uv < 8 ? "强" : uv < 11 ? "很强" : "极强";
  }

  function weatherDisplayNow() {
    const networkNow = globalThis.B30BeijingClock?.now?.();
    return typeof networkNow === "number" && Number.isFinite(networkNow) ? networkNow : null;
  }

  function weatherObservationFresh(at, now = weatherDisplayNow(), maxAge = WEATHER_MAX_AGE_MS) {
    return Number.isFinite(now) && typeof at === "number" && Number.isFinite(at) && at > 0 && at <= now + 60000 && now - at <= maxAge;
  }

  function weatherResponseFresh(result) {
    return result?.ok === true && weatherObservationFresh(result.weather?.observedAt);
  }

  function weatherWithFreshAir(data, now = weatherDisplayNow()) {
    if (!data) return data;
    // Legacy snapshots lacked per-field timestamps. An explicit null in a
    // newer snapshot means absent, not measured at a nearby field's time.
    const observed=(field,legacy="observedAt") => Object.prototype.hasOwnProperty.call(data,field+"ObservedAt")
      ? data[field+"ObservedAt"] : data[legacy];
    const pmFresh = weatherObservationFresh(observed("pm25","airObservedAt"), now, AIR_MAX_AGE_MS);
    const uvFresh = weatherObservationFresh(observed("uvIndex","airObservedAt"), now, AIR_MAX_AGE_MS);
    const cn=globalThis.B30ChinaAir;
    const independent=cn?.latest(now,pageAqi,data) || {chinaAqi:null,chinaAqiObservedAt:null,chinaAqiSource:null};
    const uvIndex=uvFresh && Number.isFinite(data.uvIndex) && data.uvIndex>=0 && data.uvIndex<=50 ? Math.round(data.uvIndex) : null;
    const pm25=pmFresh && Number.isFinite(data.pm25) && data.pm25>=0 && data.pm25<=5000 ? data.pm25 : null;
    const visibilityMeters=weatherObservationFresh(observed("visibility"), now) && Number.isInteger(data.visibilityMeters) && data.visibilityMeters>=0 && data.visibilityMeters<=1000000 ? data.visibilityMeters : null;
    const clean = { ...data, airFresh: pmFresh || uvFresh, pm25, uvIndex, visibilityMeters, ...independent };
    const day = ms => Math.floor((ms + 8 * 3600000) / 86400000);
    for (const field of ["windSpeed","humidity","apparentTemperature","precipitation","rain","snowfall","low","high"]) {
      if (clean[field] == null) continue;
      const at = observed(field);
      if (!weatherObservationFresh(at, now) || (["low","high"].includes(field) && day(at) !== day(now))) clean[field] = null;
    }
    if (clean.low != null && clean.high != null && clean.low > clean.high) clean.low = clean.high = null;
    return clean;
  }

  // Network retries are scheduled independently by the worker, including when
  // the last full (weather+warnings) request is still running. This channel
  // never changes the authoritative warning result, the news or the speech queue.
  let latestLaneCore = null, laneCoreKey = "", lastLaneSyncAt = -Infinity;
  let latestSnapshot = null, pendingClockSnapshot = null, workerFirstSeen = -Infinity;
  const retiredWorkers = new Set();
  // Revisions are meaningful ONLY within one worker. Never mix an old result
  // with a corrected value from the same observation minute, even for caches.
  function acceptSnapshot(r, lane, requestStarted) {
    const prev=latestSnapshot, gen=r.wpGeneration, prevGen=prev?.wpGeneration;
    if (prevGen && !gen) return false;
    if (gen && prevGen) {
      if (gen===prevGen) {
        if (r.wpRevision<prev.wpRevision) return false;
        if (r.wpRevision===prev.wpRevision && r.wpSnapshotAt<prev.wpSnapshotAt) return false;
      } else {
        const confirmed=lane==="snapshot" && Number.isFinite(requestStarted) && requestStarted>workerFirstSeen;
        if (retiredWorkers.has(gen) || (!confirmed && !(Number.isFinite(r.wpSnapshotAt) && r.wpSnapshotAt>prev.wpSnapshotAt))) return false;
        retiredWorkers.add(prevGen);
        if (retiredWorkers.size>16) retiredWorkers.delete(retiredWorkers.values().next().value);
      }
    }
    if (gen!==prevGen) workerFirstSeen=performance.now();
    latestSnapshot=r; return true;
  }
  function applyLane(result, lane, requestStarted) {
    if (!result?.wpFields || !acceptSnapshot(result,lane,requestStarted)) return false;
    const now = weatherDisplayNow();
    if (now === null) { pendingClockSnapshot=result; return true; }
    const f = result.wpFields;
    pageAqi = globalThis.B30ChinaAir?.latest(now, f.cityAir, pageAqi);
    // Each valid field has its own observation time, including wind-independent
    // visibility. It may be ready before temperature or after a warning failure.
    globalThis.B30StationScreen?.updateWeatherFields?.(f);
    const w = result.weather;
    if (!weatherResponseFresh(result) || !w || (weatherResponseFresh(latestLaneCore) && w.observedAt < latestLaneCore.weather.observedAt)) return;
    const key = JSON.stringify([w.observedAt, w.temperature, w.weatherCode, w.windSpeed, w.humidity, w.apparentTemperature,
      w.low,w.high,w.isDay,w.apparentTemperatureObservedAt,w.windSpeedObservedAt,w.humidityObservedAt,w.highObservedAt,w.lowObservedAt,
      w.precipitation,w.precipitationObservedAt,w.rain,w.rainObservedAt,w.snowfall,w.snowfallObservedAt,w.rainForecast,
      w.pm25,w.pm25ObservedAt,w.uvIndex,w.uvIndexObservedAt,result.status]);
    if (key === laneCoreKey) { latestLaneCore=result; return true; }
    if (publishStartupWeather(result)) { latestLaneCore = result; laneCoreKey = key; }
  }
  const early = globalThis.B30BoardStartup;
  // Keep the single maintenance timer; on an hour boundary do not wait for
  // another 30 s poll after the previous PM/UV observation expires.
  const laneHour = now => Number.isFinite(now) ? Math.floor((now-1500)/3600000) : null;
  let lastLaneHour = null;
  function syncWeatherLanes(networkRestored = false) {
    lastLaneHour = laneHour(weatherDisplayNow());
    lastLaneSyncAt = performance.now();
    if (early?.sync) return early.sync(networkRestored);
    const started=lastLaneSyncAt;
    try { chrome.runtime.sendMessage({type:"B30_WEATHER_SYNC",networkRestored}, r => { if (!chrome.runtime.lastError) applyLane(r, "snapshot",started); }); }
    catch { /* A restarted worker will be contacted on the next visible tick. */ }
  }
  function mountWeatherLanes() {
    if (early?.subscribe) { early.subscribe(applyLane); lastLaneSyncAt = performance.now(); lastLaneHour=laneHour(weatherDisplayNow()); }
    else {
      chrome.runtime.onMessage.addListener(message => {
        if (message?.type === "B30_WEATHER_PARTIAL") applyLane(message.result, message.lane);
        return false;
      });
      syncWeatherLanes();
    }
    let clockReadyForWeather = weatherDisplayNow() !== null;
    globalThis.B30BeijingClock?.subscribe?.(() => {
      const ready = weatherDisplayNow() !== null;
      const justRecovered = ready && !clockReadyForWeather;
      clockReadyForWeather = ready;
      if (!ready) return;
      if (pendingClockSnapshot) { const r=pendingClockSnapshot; pendingClockSnapshot=null; applyLane(r,"calibrated"); }
      // Wake the ordinary scheduler once; it retains ownership of rate limits, in-flight
      // deduplication and timestamp validation. The visible-screen tick remains a backstop.
      if (justRecovered) {
        // The worker can finish before this page trusts its own clock. Never
        // display an unverified alert, or silently discard the only good reply.
        if (unclockedWeather) {
          const response = unclockedWeather;
          unclockedWeather = null;
          renderWeather(response);
        }
        syncWeatherLanes();
        if (!document.hidden) {
          if (!weatherRequestPending && !lastWeatherResponse?.ok) refreshWeather();
          if (newsRefreshDue()) refreshNews();
          scheduleMaintenanceTimer();
        }
      }
    });
  }

  function weatherSafety(data) {
    const info = globalThis.B30WeatherAdvice.select(weatherWithFreshAir(data), weatherDisplayNow());
    // Both the small weather strip and the full passenger screen use the same
    // local wording. Don't modify the actual alert, forecast or priority.
    const lines = globalThis.B30PassengerCopy?.weather?.[info.id];
    return lines ? {...info, text:lines.join(""), semanticLines:lines} : info;
  }

  function normalizeOfficialWeatherWarning(warning) {
    if (!warning) return null;
    const now = weatherDisplayNow(), updatedAt = timestampValue(warning.updatedAt);
    if (!Number.isFinite(now) || !Number.isFinite(updatedAt)) return null;
    const expiresAt = Math.min(timestampValue(warning.expiresAt) || updatedAt + WARNING_CACHE_MAX_MS, updatedAt + WARNING_CACHE_MAX_MS);
    const publishedAt = timestampValue(warning.issuedAt ?? warning.publishedAt);
    if (expiresAt <= now || updatedAt > now || !publishedAt || publishedAt > updatedAt + 60000 || now - publishedAt >= 365 * 86400000 ||
        (/解除|撤销|终止|取消/.test(warning.title || "") && warning.explicitAction!==true)) return null;
    const region = warning.warningRegion || String(warning.title || "").split(/气象台|气象局|发布|解除|预警/)[0]
      .match(/镜湖区|弋江区|鸠江区|湾沚区|繁昌区|南陵县|无为市|芜湖市?/g)?.pop();
    return {
      ...warning,
      warningRegion:region, weatherKey:warning.warningIdentity || warning.title,
      publishedPrecision:"minute",
      updatedAt, expiresAt,
      official: true,
      structured: true,
      structuredUrgent: true,
      publishedAt,
    };
  }

  function officialWeatherWarningPayload(warning) {
    if (!warning) return null;
    const advice = globalThis.B30WeatherAdvice.forOfficial(warning);
    return {
      label: warning.shortLabel || "官方气象预警",
      warningRegion:warning.warningRegion,
      warningIdentity:warning.warningIdentity,
      issuedAt:warning.publishedAt,
      explicitAction:warning.explicitAction===true,
      text: warning.title,
      source: warning.source,
      issuedText: warning.issuedText,
      iconUrl: warning.iconUrl,
      alertLevel: warning.alertLevel,
      alertType: warning.alertType,
      status: warning.stale ? "stale" : "live",
      stale: Boolean(warning.stale),
      updatedAt: warning.updatedAt,
      expiresAt: warning.expiresAt,
      advisory: advice.text,
      semanticLines: advice.semanticLines,
      detail: advice.detail,
      advisoryIcon: weatherAlertIcon(advice.type),
    };
  }

  let lastWeatherResponse = null, unclockedWeather = null;
  let lastWeatherAdviceId = "", warningRecheckTimer = null;

  function expireDisplayedRainForecast() {
    if (!lastWeatherResponse) return;
    const warnings = lastWeatherResponse.officialWarnings || [];
    const activeWarnings = warnings.filter(item => normalizeOfficialWeatherWarning(item));
    const warningExpired = activeWarnings.length !== warnings.length;
    const summary = lastWeatherResponse?.weather?.rainForecast;
    const rainExpired = summary && !globalThis.B30WeatherForecast?.describeUpcomingRain(summary, weatherDisplayNow());
    const previousWeather = lastWeatherResponse.weather;
    const nextWeather = weatherWithFreshAir(previousWeather);
    const airExpired = previousWeather && ["pm25","uvIndex","chinaAqi","visibilityMeters","windSpeed","humidity","low","high","apparentTemperature"]
      .some(key => previousWeather[key] !== nextWeather[key]);
    const nextAdvice = lastWeatherResponse.weather ? weatherSafety(lastWeatherResponse.weather) : null;
    if (!warningExpired && !rainExpired && !airExpired && (!nextAdvice || nextAdvice.id === lastWeatherAdviceId)) return;
    // Reuse the maintenance tick: retire expired forecast advice even when a
    // failed refresh leaves other weather fields visible from the cache.
    renderWeather({
      ...lastWeatherResponse,
      officialWarnings: activeWarnings,
      ...(warningExpired && !activeWarnings.length ? { officialWarningStatus: "expired" } : {}),
      ...(lastWeatherResponse.weather ? { weather: { ...lastWeatherResponse.weather, ...(rainExpired ? { rainForecast: null } : {}) } } : {}),
    });
  }

  function renderWeather(result) {
    const networkAt = weatherDisplayNow();
    if (Number.isFinite(networkAt)) unclockedWeather = null;
    else if (Array.isArray(result?.officialWarnings) && result.officialWarnings.length) unclockedWeather = result;
    // A scheduled warning expiry/recheck can fire after a same-minute weather
    // correction. Its warning is independent; never replay its old weather.
    if (result?.wpGeneration && latestSnapshot?.wpGeneration && result!==latestSnapshot &&
        (result.wpGeneration!==latestSnapshot.wpGeneration || result.wpRevision<latestSnapshot.wpRevision) &&
        weatherResponseFresh(latestSnapshot) && (!weatherResponseFresh(result) || result.weather.observedAt<=latestSnapshot.weather.observedAt)) {
      const {ok,status,weather,wpFields,wpGeneration,wpRevision,wpSnapshotAt}=latestSnapshot;
      result={...result,ok,status,weather,wpFields,wpGeneration,wpRevision,wpSnapshotAt};
    }
    result = result && typeof result === "object" ? { ...result, ...(result.weather ? { weather: weatherWithFreshAir(result.weather) } : {}) } : { ok: false, status: "hidden" };
    const rawWarnings = Array.isArray(result.officialWarnings) ? result.officialWarnings : [];
    if (warningRecheckTimer !== null) { window.clearTimeout(warningRecheckTimer); warningRecheckTimer = null; }
    // The page receives the worker epoch over IPC, so its trusted clock can lag
    // the worker very slightly. Do NOT accept a future alert; retry only when
    // the page's own clock reaches its exact timestamp. New responses cancel this.
    const ahead = Number.isFinite(networkAt) ? Math.min(...rawWarnings.map(w => timestampValue(w.updatedAt) - networkAt)
      .filter(delta => delta > 0 && delta <= 3000)) : Infinity;
    if (Number.isFinite(ahead)) warningRecheckTimer = window.setTimeout(() => renderWeather(result), Math.ceil(ahead) + 2);
    const officialWarnings = rawWarnings.map(normalizeOfficialWeatherWarning).filter(Boolean);
    if (!Number.isFinite(ahead) && officialWarnings.length) {
      const due = Math.min(...officialWarnings.map(item => item.expiresAt));
      // Expire the top card even in the middle of a different bulletin.
      warningRecheckTimer = window.setTimeout(expireDisplayedRainForecast, Math.max(1, Math.ceil(due - networkAt) + 2));
    }
    const officialWarning = officialWarnings[0] || null;
    // Keep the compact widget and old single-card consumers compatible.
    // The passenger card rotates the verified active list, NOT the separate
    // news queue (whose publication-age cutoff and interrupt rules differ).
    const warningCards = officialWarnings.map(officialWeatherWarningPayload);
    const signals = {
      officialWarnings: warningCards,
      officialWarningStatus: result.officialWarningStatus,
      officialWarningExpiresAt: result.officialWarningExpiresAt,
    };
    weatherTickerItems = officialWarnings;
    lastWeatherResponse = { ...result, officialWarnings };
    if (result?.internetOnline === false) internetAvailable = false;
    if (result?.internetOnline === true) setInternetAvailability(true);
    if (!result?.ok || !result.weather || !weatherResponseFresh(result)) {
      weather.classList.remove("visible");
      rebuildUrgentItems();
      scheduleRotationTimer();
      publishWeather({ ok: false, status: result?.status || "hidden", observationForStatus: result?.weather?.observedAt, ...signals, warning: warningCards[0] || null });
      return;
    }
    const data = result.weather;
    const forecastSafety = weatherSafety(data);
    lastWeatherAdviceId = forecastSafety.id;
    const safety = officialWarning ? {
      type: officialWarning.alertType || "warning",
      label: officialWarning.shortLabel || "官方气象预警",
      text: `${officialWarning.source} · ${officialWarning.issuedText || "刚刚发布"}`,
      severe: true,
      priority: officialWarning.priority || "critical",
      repeatWeight: officialWarning.repeatWeight || 4,
    } : forecastSafety;
    const metric = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? value : null;
    const apparent = metric(data.apparentTemperature);
    const rainDetail = globalThis.B30WeatherForecast?.describeUpcomingRain(data.rainForecast, weatherDisplayNow()) || "短时降水预报暂无有效数据";
    const windSpeed = metric(data.windSpeed);
    const humidity = metric(data.humidity);
    const uvIndex = metric(data.uvIndex);
    const pm25 = metric(data.pm25);
    const symbol = data.isDay === false && [0, 1].includes(data.weatherCode) ? "🌙" : weatherSymbol(data.weatherCode, data.condition);
    weatherIcon.textContent = symbol;
    weatherIcon.title = data.condition;
    weatherLocation.textContent = data.location;
    weatherCondition.textContent = data.condition;
    weatherTemperature.textContent = `${metric(data.temperature) ?? "--"}℃`;
    weatherFeels.textContent = `体感温度${apparent ?? "--"}℃`;
    weatherRange.textContent = `· 今日${metric(data.low) ?? "--"}～${metric(data.high) ?? "--"}℃`;
    weatherWindSpeed.textContent = `风速 ${windSpeed ?? "--"}m/s`;
    weatherWindLevel.textContent = `等级 ${windSpeed === null ? "--" : windForceLevel(windSpeed)}级`;
    weatherPm25.textContent = `PM2.5 ${pm25 === null ? "--" : `${pm25} μg/m³`}`;
    weatherUv.textContent = `紫外线 ${uvIndex ?? "--"} ${uvLevel(uvIndex)}`;
    weatherHumidity.textContent = `湿度 ${humidity ?? "--"}%`;
    weatherAlertLabel.textContent = officialWarning ? safety.label : "天气提醒";
    weatherAlertText.textContent = officialWarning ? `${officialWarning.stale ? "最近预警 · 待更新" : "官方发布"} · ${officialWarning.issuedText || "刚刚"}` : safety.text;
    weatherAlertText.title = safety.detail || safety.text;
    weatherAlertIconNode.replaceChildren();
    if (officialWarning) {
      B30OfficialWarningIcons.render(weatherAlertIconNode, officialWarning);
    } else {
      weatherAlertIconNode.textContent = weatherAlertIcon(safety.type);
    }
    weatherSub.classList.toggle("cached", result.status === "cached");
    weather.classList.toggle("severe", safety.severe);
    weather.classList.toggle("critical", safety.priority === "critical");
    weather.classList.toggle("official-warning", Boolean(officialWarning));
    weather.dataset.alertType = safety.type;
    if (officialWarning?.alertLevel) weather.dataset.alertLevel = officialWarning.alertLevel;
    else delete weather.dataset.alertLevel;
    rebuildUrgentItems();
    scheduleRotationTimer();
    weather.title = `B30 插件 ${EXTENSION_VERSION}\n${result.status === "cached" ? "正在显示最近一次成功天气" : "天气由展示电脑联网获取，不经过B30盒子"}\n气温${data.temperature}℃ · 体感温度${apparent ?? "--"}℃ · 今日最低${data.low ?? "--"}℃～最高${data.high ?? "--"}℃ · 风速${windSpeed ?? "--"}m/s\n${rainDetail}\nPM2.5 ${pm25 === null ? "暂无" : pm25 + " μg/m³"} · 紫外线${uvIndex ?? "--"}（${uvLevel(uvIndex)}）· 湿度${humidity ?? "--"}%\n${safety.text}`;
    weather.classList.add("visible");
    publishWeather({
      ok: true,
      status: result.status,
      weather: data,
      symbol,
      windLevel: windSpeed === null ? "--" : windForceLevel(windSpeed),
      uvLevel: uvLevel(uvIndex),
      rainDetail,
      ...signals,
      warning: warningCards[0] || {
        label: safety.label,
        text: safety.text,
        semanticLines: safety.semanticLines,
        detail: [safety.detail, safety.advisory].filter(Boolean).join(" · "),
        icon: weatherAlertIcon(safety.type),
        alertType: safety.type,
      },
    });
  }

  let weatherRequestPending = false;
  let newsRequestPending = false;
  let lastWeatherAttemptAt = 0;
  let lastNewsAttemptAt = -Infinity;
  let weatherFailureCount = 0;
  let nextWeatherAttemptAt = 0;
  let weatherRequestSequence = 0;

  function recordWeatherResult(response) {
    // Network availability is shared with news/warnings; weather health is not.
    // A still-fresh fallback is useful to display but is not a successful refresh.
    const healthy = (response?.weatherHealthy !== false && response?.status === "live" ||
      response?.status === "cached" && response?.weatherHealth?.healthy === true) && weatherResponseFresh(response);
    weatherFailureCount = healthy ? 0 : weatherFailureCount + 1;
    const delay = healthy ? WEATHER_REFRESH_MS
      : Math.min(WEATHER_RETRY_MAX_MS, WEATHER_RETRY_INITIAL_MS * (2 ** Math.min(6, weatherFailureCount - 1)));
    nextWeatherAttemptAt = lastWeatherAttemptAt + delay;
    weather.dataset.refreshHealth = healthy ? "healthy" : "retrying";
    const now = weatherDisplayNow();
    weather.dataset.nextAttemptAt = now === null ? "" : String(Math.round(now + nextWeatherAttemptAt - performance.now()));
  }

  function weatherRequestFailure(reason) {
    const previous = lastWeatherResponse;
    const now = weatherDisplayNow();
    const savedAt = Number(previous?.weather?.savedAt || 0);
    const cacheMaxMs = (Number(globalThis.B30_WEATHER_CONFIG?.cacheMaxHours) || 12) * 3600000;
    const usable = Number.isFinite(now) && savedAt > 0 && savedAt <= now + 60000 && now - savedAt < cacheMaxMs;
    return {
      ...previous,
      ok: usable,
      status: usable ? "cached" : "hidden",
      weather: usable ? previous.weather : null,
      weatherHealthy: false,
      weatherHealth: { ...(previous?.weatherHealth || {}), healthy: false, lastAttemptAt: now, error: reason },
      officialWarnings: (previous?.officialWarnings || []).map(item => ({ ...item, stale: true, status: "stale" })),
      officialWarningStatus: "stale",
      officialWarningsAuthoritative: false,
      internetOnline: false,
    };
  }

  function weatherRefreshDue(now = performance.now()) {
    if (weatherRequestPending) return false;
    if (now >= nextWeatherAttemptAt) return true;
    // A source observation can expire between normal refreshes. Retry that
    // endpoint independently instead of waiting for an overall offline state.
    return weatherFailureCount === 0 && !weatherResponseFresh(lastWeatherResponse)
      && now - lastWeatherAttemptAt >= WEATHER_RETRY_INITIAL_MS;
  }

  function publishStartupWeather(response) {
    const data = response?.weather, now = weatherDisplayNow();
    if (!weatherResponseFresh(response) || !Number.isFinite(data.temperature) || data.temperature < -90 || data.temperature > 60
      || ![0,1,2,3,45,48,51,53,55,56,57,61,63,65,66,67,71,73,75,77,80,81,82,85,86,95,96,99].includes(data.weatherCode)
      || !Number.isFinite(data.savedAt) || data.savedAt <= 0 || data.savedAt > now + 60000
      || now - data.savedAt >= (Number(globalThis.B30_WEATHER_CONFIG?.cacheMaxHours) || 12) * 3600000) return false;
    const weather = weatherWithFreshAir(data, now);
    // A preview is display-only: it says nothing about warnings, news/internet
    // reachability or the retry schedule. A durable cache is never labelled live.
    publishWeather({ ok: true, status: response.status, weather,
      windLevel: weather.windSpeed == null ? "--" : windForceLevel(weather.windSpeed),
      uvLevel: uvLevel(weather.uvIndex) });
    return true;
  }

  function refreshWeather({ force = false, startup = null } = {}) {
    if (!chrome.runtime?.id || weatherRequestPending || (document.hidden && !force)) return;
    weatherRequestPending = true;
    lastWeatherAttemptAt = performance.now();
    const sequence = ++weatherRequestSequence;
    let settled = false, previewAt = -1, previewRank = 0, lastPreview = null;
    const consider = (response, rank) => {
      if (sequence !== weatherRequestSequence || !response?.ok || (settled && lastWeatherResponse?.ok)) return;
      if (response.wpFields) {
        applyLane(response,"preview");
        if (latestSnapshot!==response) return;
      }
      const observed = response.weather?.observedAt;
      if (!response.wpFields && weatherResponseFresh(latestSnapshot) && observed <= latestSnapshot.weather.observedAt) return;
      if (observed < previewAt || (observed === previewAt && rank <= previewRank)) return;
      if (publishStartupWeather(response)) { previewAt = observed; previewRank = rank; lastPreview = response; }
    };
    const finish = response => {
      if (settled || sequence !== weatherRequestSequence) return;
      if (response?.wpFields) {
        applyLane(response, "full");
        if (latestSnapshot && response!==latestSnapshot) {
          // The warning may be new even when its accompanying weather snapshot
          // is obsolete. Keep the warning outcome but use accepted weather.
          const {ok,status,weather,weatherHealthy,weatherHealth,wpFields,wpGeneration,wpRevision,wpSnapshotAt}=latestSnapshot;
          response={...response,ok,status,weather,weatherHealthy,weatherHealth,wpFields,wpGeneration,wpRevision,wpSnapshotAt};
        }
      }
      if (weatherResponseFresh(latestLaneCore) && (!lastPreview || latestLaneCore.weather.observedAt >= previewAt)) {
        lastPreview = latestLaneCore; previewAt = lastPreview.weather.observedAt;
      }
      // Merge fields rather than dropping the authoritative warning outcome. A
      // failed or older final observation cannot erase a still-fresh preview.
      if (lastPreview && weatherResponseFresh(lastPreview) &&
          (!weatherResponseFresh(response) || response.weather.observedAt < previewAt ||
            !response.wpFields && latestSnapshot?.wpGeneration && latestLaneCore===lastPreview && response.weather.observedAt===previewAt)) {
        response = { ...response, ok: true, status: "cached", weather: lastPreview.weather, weatherHealthy: false };
      }
      if (weatherResponseFresh(response)) {
        previewAt = response.weather.observedAt; previewRank = response.status === "live" ? 3 : 1;
      }
      settled = true;
      window.clearTimeout(watchdog);
      weatherRequestPending = false;
      recordWeatherResult(response);
      const wasOffline = !internetAvailable;
      unclockedWeather = null;
      renderWeather(response);
      if (wasOffline && response?.internetOnline === true) refreshNews({ force: true });
    };
    const watchdog = window.setTimeout(() => finish(weatherRequestFailure("WEATHER_MESSAGE_TIMEOUT")), REQUEST_WATCHDOG_MS);
    if (startup) {
      const clock = globalThis.B30BeijingClock?.ready;
      // Rendering reruns the freshness checks at the time of use, including
      // when HTTP, storage and document construction finish in the opposite order.
      void Promise.all([startup.cache, clock]).then(([data]) => consider({ ok: true, status: "cached", weather: data }, 1), () => {});
      void Promise.all([startup.core, clock]).then(([result]) => { if (!settled) consider(result, 2); }, () => {});
      void Promise.all([startup.complete, clock]).then(
        ([result]) => finish(result || weatherRequestFailure("WEATHER_MESSAGE_FAILED")),
        () => finish(weatherRequestFailure("WEATHER_MESSAGE_FAILED")));
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: "B30_GET_WEATHER" }, (response) => {
        const runtimeError = chrome.runtime.lastError;
        finish(runtimeError ? weatherRequestFailure(String(runtimeError.message || "WEATHER_MESSAGE_FAILED"))
          : response && typeof response === "object" ? response : weatherRequestFailure("WEATHER_EMPTY_RESPONSE"));
      });
    } catch (error) { finish(weatherRequestFailure(String(error?.message || "WEATHER_MESSAGE_FAILED"))); }
  }

  let customNotice = DEFAULT_NOTICE;
  let newsItems = [];
  let newsCursor = 0;
  let structuredUrgentItems = [];
  let urgentItems = [];
  let urgentCursor = 0;
  let weatherTickerItems = [];
  let newsPlayCount = 0;
  let newsSinceNotice = 0;
  let lastUrgentNewsCount = -1;
  let lastBulletinKind = "";
  let newsStatus = "live";
  let internetAvailable = true;
  let rotationTimerId = null;
  let maintenanceTimerId = null;
  let fullscreenInitialTimerId = null;
  let lastFullscreenCheckAt = 0;
  let nextFullscreenCheckAt = 0;
  let currentContentKey = "";
  let activeBulletinEntry = null;
  let suspendedBulletin = null;
  let pendingUrgentKeys = new Set();
  let lastNewsSavedAt = null;

  function setInternetAvailability(online) {
    const wasOnline = internetAvailable;
    internetAvailable = Boolean(online);
    if (internetAvailable) return;
    // Keep the last validated weather/news on screen during a network outage.
    // Their own savedAt/publishedAt limits are enforced before this point.
    if (!lastWeatherResponse?.weather) weather.classList.remove("visible");
    if (!newsItems.length && !urgentItems.length && (!currentContentKey || bulletinClock.remaining(displayNow()) <= 0)) renderCustomNotice({ force: wasOnline });
  }

  function timestampValue(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number" || /^\d{10,13}$/.test(String(value).trim())) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric) || numeric <= 0) return null;
      return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function itemPublishedAt(item) {
    return timestampValue(item?.issuedAt ?? item?.publishedAt ?? item?.publishTime ?? item?.publishedTime ?? item?.date);
  }

  function effectivePublishedAt(item) {
    const publishedAt = itemPublishedAt(item);
    if (!publishedAt) return null;
    return item?.publishedPrecision === "day"
      ? publishedAt + 24 * 60 * 60 * 1000
      : publishedAt;
  }

  function itemExpiresAt(item) {
    return timestampValue(item?.expiresAt ?? item?.expireAt ?? item?.validUntil ?? item?.endTime);
  }

  function isOfficialStructuredUrgent(item) {
    return Boolean(
      item?.structuredUrgent === true
      || item?.isOfficialStructuredUrgent === true
      || (item?.officialAlert === true && item?.channel === "serviceAlert" && ["critical", "high"].includes(item?.priority))
      || (item?.official === true && item?.structured === true && ["critical", "high"].includes(item?.priority)),
    );
  }

  function isActiveOfficialStructuredUrgent(item) {
    const now = weatherDisplayNow();
    if (now === null) return false;
    if (!isOfficialStructuredUrgent(item)) return false;
    const sourceCacheUntil = timestampValue(item?.sourceCacheUntil);
    if (sourceCacheUntil !== null && sourceCacheUntil <= now) return false;
    const issuedAt = itemPublishedAt(item);
    if (!issuedAt || issuedAt > now + MAX_FUTURE_CLOCK_SKEW_MS) return false;
    const expiresAt = itemExpiresAt(item);
    if (expiresAt && expiresAt <= now) return false;
    const validFrom = timestampValue(item?.validFrom);
    if (item?.explicitOperationWindow === true && validFrom !== null && validFrom <= now
      && expiresAt !== null && expiresAt > now) return true;
    return now - effectivePublishedAt(item) <= MAX_URGENT_AGE_MS;
  }

  function urgentSeverity(item) {
    const level = String(item?.alertLevel || "").toLowerCase();
    if (level === "red") return 4;
    if (level === "orange") return 3;
    if (level === "yellow") return 2;
    if (level === "blue") return 1;
    return item?.priority === "critical" ? 3 : 1;
  }

  function bulletinItemVersion(item) {
    return `${itemIdentity(item)}|${item?.title || ""}|${itemPublishedAt(item)}`;
  }

  function onWeatherRail(item) {
    return Boolean(item?.weatherKey && weatherTickerItems.some(warning =>
      warning.weatherKey === item.weatherKey && bulletinItemVersion(item) === bulletinItemVersion(warning)));
  }

  function canInterruptBulletin(item) {
    const now = weatherDisplayNow();
    if (now === null) return false;
    if (!isActiveOfficialStructuredUrgent(item)) return false;
    const validFrom = timestampValue(item?.validFrom);
    if (validFrom !== null && validFrom > now) return false;
    if (item.interruptNow === true) return true;
    // Weather warnings come from the separately validated official feed. Only
    // explicit high-level warnings for the station's city area interrupt text;
    // outlying county warnings remain available in the normal priority queue.
    return Boolean(onWeatherRail(item) && !item.stale
      && ["red", "orange"].includes(String(item.alertLevel).toLowerCase())
      && /^(芜湖市|镜湖区|弋江区|鸠江区)$/.test(item.warningRegion || ""));
  }

  function findCurrentBulletinItem(item) {
    if (!item) return null;
    const candidates = isOfficialStructuredUrgent(item) ? urgentItems : newsItems;
    return candidates.find(candidate => bulletinItemVersion(candidate) === bulletinItemVersion(item)
      && (isOfficialStructuredUrgent(candidate) ? isActiveOfficialStructuredUrgent(candidate) : isAllowedNewsItem(candidate))) || null;
  }

  function suspendCurrentBulletin() {
    if (suspendedBulletin || !activeBulletinEntry || bulletinClock.remaining(displayNow()) <= 0) return;
    // Keep one interrupted passenger notice/news item, never a stack of alerts.
    if (activeBulletinEntry.item && isOfficialStructuredUrgent(activeBulletinEntry.item)) return;
    suspendedBulletin = {
      ...activeBulletinEntry,
      elapsedMs: Math.max(0, displayNow() - bulletinClock.current().startedAt),
    };
  }

  function resumeSuspendedBulletin() {
    const suspended = suspendedBulletin;
    suspendedBulletin = null;
    if (!suspended) return false;
    if (suspended.item) {
      const item = findCurrentBulletinItem(suspended.item);
      if (!item) return false;
      renderNews(item, 1, newsItems.length, { resumeElapsedMs: suspended.elapsedMs });
      return true;
    }
    const currentNotice = String(customNotice || DEFAULT_NOTICE).trim() || DEFAULT_NOTICE;
    if (suspended.notice !== currentNotice) return false;
    renderCustomNotice({ force: true, resumeElapsedMs: suspended.elapsedMs });
    return true;
  }

  function retireExpiredNewsCache() {
    const now = weatherDisplayNow();
    if (lastNewsSavedAt === null || (now !== null && lastNewsSavedAt <= now + MAX_FUTURE_CLOCK_SKEW_MS &&
        now - lastNewsSavedAt < NEWS_CACHE_MAX_MS)) return false;
    const hadItems = newsItems.length || structuredUrgentItems.length;
    newsItems = [];
    structuredUrgentItems = [];
    urgentItems = urgentItems.filter(onWeatherRail);
    const retainedKeys = new Set(urgentItems.map(bulletinItemVersion));
    pendingUrgentKeys = new Set([...pendingUrgentKeys].filter(key => retainedKeys.has(key)));
    newsCursor = 0;
    if (suspendedBulletin?.item) suspendedBulletin = null;
    return Boolean(hadItems);
  }

  function rebuildUrgentItems() {
    const previousItems = urgentItems;
    const previous = new Set(urgentItems.map(bulletinItemVersion));
    const unique = new Map();
    const candidates = [...weatherTickerItems, ...structuredUrgentItems];
    for (const item of candidates) {
      if (!isActiveOfficialStructuredUrgent(item)) continue;
      const key = itemIdentity(item);
      const existing = unique.get(key);
      if (!existing || urgentSeverity(item) > urgentSeverity(existing)) unique.set(key, item);
    }
    urgentItems = [...unique.values()].sort((left, right) => urgentSeverity(right) - urgentSeverity(left));
    urgentCursor = preserveNewsCursor(previousItems, urgentCursor, urgentItems);
    const activeKeys = new Set(urgentItems.map(bulletinItemVersion));
    pendingUrgentKeys = new Set([...pendingUrgentKeys].filter(key => activeKeys.has(key)));
    const newlyUrgentItems = urgentItems.filter(item => !previous.has(bulletinItemVersion(item)));
    for (const item of newlyUrgentItems) pendingUrgentKeys.add(bulletinItemVersion(item));
    // The source queue is bounded; cap pending identities as well so frequent
    // revisions never create an unbounded backlog or restore withdrawn alerts.
    pendingUrgentKeys = new Set([...activeKeys].filter(key => pendingUrgentKeys.has(key)).slice(0,8));
    const newlyUrgent = newlyUrgentItems.find(canInterruptBulletin);
    const currentUrgent = activeBulletinEntry?.item && isOfficialStructuredUrgent(activeBulletinEntry.item)
      ? activeBulletinEntry.item : null;
    const currentSignal = currentUrgent && findCurrentBulletinItem(currentUrgent);
    if (currentUrgent && !currentSignal && !document.hidden) {
      renderNextContent();
    } else if (newlyUrgent && !document.hidden
      && (!currentUrgent || urgentSeverity(newlyUrgent) > urgentSeverity(currentUrgent))) {
      suspendCurrentBulletin();
      renderNews(newlyUrgent, 1, urgentItems.length);
      urgentCursor = (urgentItems.indexOf(newlyUrgent) + 1) % urgentItems.length;
    } else if (currentSignal && currentSignal !== currentUrgent) {
      // Same issue, but a cache hit/failure can alter its attribution and
      // expiry mid-read. Update without another interrupt or a new dwell.
      activeBulletinEntry.item = currentSignal;
      const at = displayNow();
      if (currentSignal.weatherKey && Boolean(currentSignal.stale) !== Boolean(currentUrgent.stale)
          && bulletinClock.remaining(at) > 0) {
        const publishedText = formatPublishedTime(currentSignal);
        const publisher = bulletinPublisher(currentSignal);
        noticePublished.title = "实际发布者：" + publisher;
        publishBulletin({
          kind: "alert", label: currentSignal.shortLabel || currentSignal.source || "重要提醒",
          title: currentSignal.title, meta: [publisher, publishedText].filter(Boolean).join(" · "),
          publisher, publishedText, durationMs: NEWS_ITEM_MS,
          resumeElapsedMs: at - bulletinClock.current().startedAt,
        }, at);
      }
    }
  }

  function dimensionLabel(item) {
    if (["local", "culture", "transport", "transport-alert", "service"].includes(item?.dimension)) return "芜湖要闻";
    if (item?.dimension === "china") return "中国要闻";
    if (item?.dimension === "world") return "国际要闻";
    if (isOfficialStructuredUrgent(item)) return "权威预警";
    return "要闻";
  }

  function publisherFromUrl(value) {
    try {
      const hostname = new URL(String(value || "")).hostname.replace(/^www\./, "");
      if (hostname.endsWith("wuhunews.cn")) return "芜湖新闻网";
      if (hostname === "ct.wuhu.gov.cn") return "芜湖市文化和旅游局";
      if (hostname === "jtj.wuhu.gov.cn") return "芜湖市交通运输局";
      if (hostname === "yjglj.wuhu.gov.cn") return "芜湖市应急管理局";
      if (hostname === "gaj.wuhu.gov.cn") return "芜湖市公安局";
      if (hostname === "shuiwuju.wuhu.gov.cn") return "芜湖市水务局";
      if (hostname === "www.wuhu.gov.cn" || hostname === "wuhu.gov.cn") return "芜湖市人民政府";
      if (hostname.endsWith("wuhurailtransit.com")) return "芜湖轨道交通";
      if (hostname.endsWith("people.com.cn")) return "人民网";
      if (hostname.endsWith("news.cn") || hostname.endsWith("xinhuanet.com")) return "新华网";
      if (hostname.endsWith("cctv.com")) return "央视网";
      if (hostname.endsWith("chinanews.com.cn")) return "中国新闻网";
      if (hostname.endsWith("nmc.cn")) return "中央气象台";
      if (hostname.endsWith("mfa.gov.cn")) return "外交部";
      if (hostname.endsWith("mot.gov.cn")) return "交通运输部";
      if (hostname === "www.gov.cn" || hostname === "gov.cn") return "中国政府网";
      if (hostname.endsWith("gov.cn")) return "政府官方发布";
      return hostname || "";
    } catch {
      return "";
    }
  }

  function realPublisher(item) {
    const provided = String(item?.publisher || item?.sourceName || item?.organization || item?.source || "").trim();
    const generic = /^(?:芜湖要闻|中国要闻|国际要闻|要闻)$/.test(provided);
    return (!provided || generic ? publisherFromUrl(item?.url) : provided) || provided || "来源未知";
  }

  function sourceDisplayLabel(item) {
    return realPublisher(item);
  }

  const newsDateFormatter = new Intl.DateTimeFormat("zh-CN", { timeZone:"Asia/Shanghai", month:"numeric", day:"numeric" });
  const newsHourFormatter = new Intl.DateTimeFormat("zh-CN", { timeZone:"Asia/Shanghai", hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
  function formatPublishedTime(item) {
    const timestamp = itemPublishedAt(item);
    if (!timestamp) return "";
    const dateText = newsDateFormatter.format(timestamp).replace(/\//g, "-");
    // Only show a clock when the source explicitly supplied time precision.
    // Missing precision/date-only values must never turn into invented 00:00.
    const precision = String(item?.publishedPrecision || "").toLowerCase();
    const raw = item?.issuedAt ?? item?.publishedAt ?? item?.publishTime ?? item?.publishedTime ?? item?.date;
    const precise = ["minute", "second", "millisecond", "time", "exact"].includes(precision)
      || (precision !== "day" && typeof raw === "string" && /[T\s]\d{1,2}:\d{2}/.test(raw));
    if (!precise) return `${dateText}发布`;
    const day = t => Math.floor((t + 8 * 3600000) / 86400000);
    const now = weatherDisplayNow();
    return (now !== null && day(timestamp) === day(now) ? "今天" : dateText) + " " + newsHourFormatter.format(timestamp);
  }

  function futureOperationLabel(item) {
    const startsAt = timestampValue(item?.validFrom);
    const now = weatherDisplayNow();
    if (now === null || startsAt === null || startsAt <= now
      || !(item.explicitOperationWindow === true || item.channel === "serviceAlert" || item.eligibleServiceAlert === true)) return "";
    const date = newsDateFormatter.format(startsAt);
    const precision = String(item.validFromPrecision || "").toLowerCase();
    const precise = ["minute", "second", "millisecond", "time", "exact"].includes(precision)
      || (precision !== "day" && typeof item.validFrom === "string" && /[T\s]\d{1,2}:\d{2}/.test(item.validFrom));
    if (!precise) return `${date}起`;
    const clock = newsHourFormatter.format(startsAt);
    return `${date} ${clock}起`;
  }

  function maxNewsAgeMs(item) {
    const sourceHours = Number(item?.sourceMaxAgeHours);
    if (Number.isFinite(sourceHours) && sourceHours > 0) return Math.min(sourceHours, 72) * 60 * 60 * 1000;
    if (["transport", "transport-alert", "service"].includes(item?.dimension)) return 24 * 60 * 60 * 1000;
    if (item?.dimension === "china" || item?.dimension === "world") return 36 * 60 * 60 * 1000;
    return 48 * 60 * 60 * 1000;
  }

  function isCorruptNewsTitle(item) {
    const title = String(item?.title || "").trim();
    return Boolean(title && (globalThis.B30NewsTextDecoder?.isCorruptText(title) || /\uFFFD|锟斤拷/.test(title)));
  }

  function isAllowedNewsItem(item) {
    const now = weatherDisplayNow();
    if (now === null) return false;
    if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.title !== "string") return false;
    const title = String(item?.title || "").trim();
    if (!title || BLOCKED_NEWS_TITLE.test(title) || isCorruptNewsTitle(item)) return false;
    const publishedAt = itemPublishedAt(item);
    if (!publishedAt || publishedAt > now + MAX_FUTURE_CLOCK_SKEW_MS) return false;
    const sourceCacheUntil = timestampValue(item?.sourceCacheUntil);
    if (sourceCacheUntil !== null && sourceCacheUntil <= now) return false;
    const expiresAt = itemExpiresAt(item);
    if (expiresAt && expiresAt <= now) return false;
    const validFrom = timestampValue(item?.validFrom);
    const activeOperationWindow = item?.explicitOperationWindow === true && validFrom !== null
      && validFrom <= now && expiresAt !== null && expiresAt > now;
    if (!activeOperationWindow && now - effectivePublishedAt(item) > maxNewsAgeMs(item)) return false;
    const isMediaLocal = ["local", "culture"].includes(item?.dimension) || ["大江资讯", "芜湖民生", "芜湖文旅"].includes(item?.source);
    return !(isMediaLocal && MEDIA_WEATHER_TITLE.test(title));
  }

  function normalizeIncomingNewsItem(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const officialUrgent = isOfficialStructuredUrgent(item);
    const rawPublished = item?.issuedAt ?? item?.publishedAt ?? item?.publishTime ?? item?.publishedTime ?? item?.date;
    return {
      ...item,
      weatherKey: undefined,
      publisher: realPublisher(item),
      displaySource: sourceDisplayLabel(item),
      publishedAt: itemPublishedAt(item),
      publishedPrecision: item.publishedPrecision || (typeof rawPublished === "string" && /[T\s]\d{1,2}:\d{2}/.test(rawPublished) ? "minute" : "day"),
      priority: officialUrgent ? item.priority : "normal",
      repeatWeight: officialUrgent ? clamp(Number(item.repeatWeight || 1), 1, 4) : 1,
      alertType: officialUrgent ? item.alertType : undefined,
      alertLevel: officialUrgent ? item.alertLevel : undefined,
    };
  }

  function renderCustomNotice({ force = false, resumeElapsedMs = 0 } = {}) {
    const normalized = String(customNotice || DEFAULT_NOTICE).trim() || DEFAULT_NOTICE;
    const contentKey = `notice:${normalized}`;
    if (!force && currentContentKey === contentKey && bulletinClock.remaining(displayNow()) > 0) return;
    const parts = globalThis.B30BulletinLayout.splitNotice(normalized);
    noticeSource.textContent = "现场公告";
    noticeSource.title = "场站现场公告";
    noticePublished.textContent = "";
    noticePublished.hidden = true;
    noticeText.replaceChildren();
    currentNewsHeadline = null;

    const primary = document.createElement("span");
    primary.className = "announcement-primary";
    primary.textContent = parts[0] || normalized;
    noticeText.appendChild(primary);

    if (parts[1]) {
      const separator = document.createElement("span");
      separator.className = "announcement-separator";
      separator.textContent = "｜";
      const secondary = document.createElement("span");
      secondary.className = "announcement-secondary";
      secondary.textContent = parts[1];
      noticeText.append(separator, secondary);
    }

    const length = Array.from(normalized).length;
    noticeText.style.setProperty("--text-fit", String(clamp(42 / Math.max(42, length), .58, 1)));
    announcement.classList.add("custom-mode");
    announcement.classList.remove("cached-news");
    announcement.classList.remove("urgent-mode");
    delete announcement.dataset.alertType;
    delete announcement.dataset.alertLevel;
    currentContentKey = contentKey;
    lastBulletinKind = "reminder";
    newsSinceNotice = 0;
    activeBulletinEntry = { notice: normalized };
    publishBulletin({
      kind: "reminder",
      label: "乘车提示",
      title: parts[0] || normalized,
      meta: parts[1] || "文明乘车，有序出行",
      durationMs: NOTICE_ITEM_MS,
      resumeElapsedMs,
    });
    scheduleRotationTimer();
  }

  function fitNewsHeadline(headline) {
    if (!headline?.isConnected) return;
    headline.classList.remove("two-line-news");
    window.requestAnimationFrame(() => {
      if (!headline.isConnected) return;
      const needsTwoLines = headline.scrollWidth > headline.clientWidth + 2;
      if (!needsTwoLines) return;
      const length = Array.from(headline.textContent || "").length;
      noticeText.style.setProperty("--text-fit", String(clamp(58 / Math.max(58, length), .66, .82)));
      headline.classList.add("two-line-news");
    });
  }

  function bulletinPublisher(item) {
    return (item.weatherKey && item.stale ? "最近预警 · 待更新 · " : "") + (item.publisher || realPublisher(item));
  }

  function renderNews(item, position, total, { resumeElapsedMs = 0 } = {}) {
    if (!item || !isAllowedNewsItem(item)) {
      renderCustomNotice({ force: true });
      return false;
    }
    const futureLabel = futureOperationLabel(item);
    const urgent = !futureLabel && isActiveOfficialStructuredUrgent(item);
    const contentKey = `news:${item.url || item.id || ""}:${item.title || ""}:${item.publishedAt || ""}`;
    if (currentContentKey === contentKey && bulletinClock.remaining(displayNow()) > 0) return false;
    const dimension = futureLabel ? "出行预告" : dimensionLabel(item);
    const publisher = bulletinPublisher(item);
    noticeSource.textContent = urgent ? (item.shortLabel || item.source || "权威预警") : dimension;
    noticeSource.title = `实际发布者：${publisher}\n栏目：${dimension}`;
    const publishedText = formatPublishedTime(item);
    noticePublished.textContent = publishedText;
    noticePublished.title = `实际发布者：${publisher}`;
    noticePublished.hidden = !noticePublished.textContent;
    noticeText.replaceChildren();
    if (item.alertType || item.iconUrl) {
      const alertIcon = document.createElement("span");
      alertIcon.className = "announcement-alert-icon";
      if (item.iconUrl || item.alertLevel) {
        B30OfficialWarningIcons.render(alertIcon, item);
      } else {
        alertIcon.textContent = weatherAlertIcon(item.alertType);
      }
      alertIcon.title = item.source;
      noticeText.appendChild(alertIcon);
    }
    const headline = document.createElement("span");
    headline.className = "announcement-secondary";
    headline.textContent = item.title;
    headline.title = `${item.title}\n${item.publisher || realPublisher(item)} · ${publishedText}\n${position}/${total}`;
    noticeText.appendChild(headline);
    currentNewsHeadline = headline;
    const length = Array.from(item.title).length;
    noticeText.style.setProperty("--text-fit", String(clamp(48 / Math.max(48, length), .62, 1)));
    announcement.classList.remove("custom-mode");
    announcement.classList.toggle("cached-news", newsStatus === "cached");
    announcement.classList.toggle("urgent-mode", urgent);
    if (item.alertType) announcement.dataset.alertType = item.alertType;
    else delete announcement.dataset.alertType;
    if (item.alertLevel) announcement.dataset.alertLevel = item.alertLevel;
    else delete announcement.dataset.alertLevel;
    currentContentKey = contentKey;
    lastBulletinKind = isOfficialStructuredUrgent(item) ? "alert" : "news";
    if (isOfficialStructuredUrgent(item)) lastUrgentNewsCount = newsPlayCount;
    activeBulletinEntry = { item };
    pendingUrgentKeys.delete(bulletinItemVersion(item));
    fitNewsHeadline(headline);
    publishBulletin({
      kind: urgent ? "alert" : "news",
      label: urgent ? (item.shortLabel || item.source || "重要提醒") : dimension,
      labelMeta: futureLabel,
      title: item.title,
      meta: [publisher, publishedText].filter(Boolean).join(" · "),
      publisher,
      publishedText,
      durationMs: NEWS_ITEM_MS,
      resumeElapsedMs,
    });
    scheduleRotationTimer();
    return true;
  }

  function urgentPlaybackCadence() {
    const highest = urgentItems.reduce((level, item) => Math.max(level, urgentSeverity(item)), 0);
    if (highest >= 3) return 2;
    if (highest === 2) return 3;
    return 5;
  }

  function renderNextContent() {
    if (document.hidden) return;
    retireExpiredNewsCache();
    // Check freshness at the actual display boundary, not only on fetch.
    const previousItems = newsItems;
    newsItems = newsItems.filter(isAllowedNewsItem);
    newsCursor = preserveNewsCursor(previousItems, newsCursor, newsItems);
    const previousUrgent = urgentItems;
    urgentItems = urgentItems.filter(isActiveOfficialStructuredUrgent);
    urgentCursor = preserveNewsCursor(previousUrgent, urgentCursor, urgentItems);
    // A visibility/network refresh must not skip an unfinished item. A removed
    // alert, expired cache, invalid title or expired source may advance at once.
    const activeItem = activeBulletinEntry?.item;
    const activeValid = activeItem
      ? isOfficialStructuredUrgent(activeItem) ? Boolean(findCurrentBulletinItem(activeItem))
        : isAllowedNewsItem(activeItem) && (lastNewsSavedAt === null || weatherDisplayNow() - lastNewsSavedAt < NEWS_CACHE_MAX_MS)
      : activeBulletinEntry?.notice === (String(customNotice || DEFAULT_NOTICE).trim() || DEFAULT_NOTICE);
    if (currentContentKey && activeValid && bulletinClock.remaining(displayNow()) > 0) {
      scheduleRotationTimer();
      return;
    }
    if (resumeSuspendedBulletin()) return;
    if (!newsItems.length && !urgentItems.length) {
      renderCustomNotice();
      return;
    }
    const pendingUrgent = urgentItems.find(item => pendingUrgentKeys.has(bulletinItemVersion(item)));
    const cadenceDue = newsPlayCount > 0 && newsPlayCount !== lastUrgentNewsCount
      && newsPlayCount % urgentPlaybackCadence() === 0;
    // Ordinary news follows the server's mixed queue without regrouping. Alert
    // insertions have their own cursor and never consume a normal-news slot.
    if (pendingUrgent || (urgentItems.length && newsItems.length && cadenceDue)) {
      const urgentItem = pendingUrgent || urgentItems[urgentCursor % urgentItems.length];
      if (renderNews(urgentItem, 1, urgentItems.length)) urgentCursor = (urgentItems.indexOf(urgentItem) + 1) % urgentItems.length;
      return;
    }
    if ((newsItems.length > 0 && newsSinceNotice >= Math.min(3, newsItems.length))
      || (!newsItems.length && lastBulletinKind === "alert")) {
      renderCustomNotice();
      return;
    }
    if (!newsItems.length) {
      const urgentItem = urgentItems[urgentCursor % urgentItems.length];
      if (renderNews(urgentItem, 1, urgentItems.length)) urgentCursor = (urgentCursor + 1) % urgentItems.length;
      return;
    }
    const itemIndex = newsCursor % newsItems.length;
    if (renderNews(newsItems[itemIndex], itemIndex + 1, newsItems.length)) {
      newsCursor = (itemIndex + 1) % newsItems.length;
      newsPlayCount += 1;
      newsSinceNotice += 1;
    }
  }

  function closeEditor() {
    editorBackdrop.classList.remove("show");
  }

  function openEditor() {
    editorText.value = customNotice || DEFAULT_NOTICE;
    editorBackdrop.classList.add("show");
    window.setTimeout(() => {
      editorText.focus();
      editorText.select();
    }, 0);
  }

  async function saveNotice() {
    const value = editorText.value.trim() || DEFAULT_NOTICE;
    customNotice = value;
    renderCustomNotice();
    await chrome.storage.local.set({ [NOTICE_TEXT_KEY]: value });
    closeEditor();
  }

  function itemIdentity(item) {
    if (item?.weatherKey) return "weather:" + item.weatherKey;
    return String(item?.url || item?.id || `${item?.publisher || item?.source || ""}|${item?.title || ""}`);
  }

  function preserveNewsCursor(previousItems, previousCursor, nextItems) {
    if (!nextItems.length) return 0;
    for (let offset = 0; offset < previousItems.length; offset += 1) {
      const previous = previousItems[(previousCursor + offset) % previousItems.length];
      const identity = itemIdentity(previous);
      const index = nextItems.findIndex(item => itemIdentity(item) === identity);
      if (index >= 0) return index;
    }
    return 0;
  }

  function uniqueItems(items) {
    const seen = new Set();
    return items.filter((item) => {
      const key = itemIdentity(item);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function stopRotationTimer() {
    if (rotationTimerId === null) return;
    window.clearTimeout(rotationTimerId);
    rotationTimerId = null;
  }

  function replaceCorruptActiveNews() {
    if (!activeBulletinEntry?.item || !isCorruptNewsTitle(activeBulletinEntry.item)) return false;
    stopRotationTimer();
    currentContentKey = "";
    activeBulletinEntry = null;
    renderNextContent();
    scheduleRotationTimer();
    return true;
  }

  function scheduleRotationTimer() {
    stopRotationTimer();
    if (document.hidden) return;
    // Re-arm against the same absolute deadline; weather/network refreshes
    // cannot restart the current bulletin or shorten a multi-page notice.
    const remaining = bulletinClock.remaining(displayNow());
    const expiresAt = itemExpiresAt(activeBulletinEntry?.item);
    const now = weatherDisplayNow();
    let displayRemaining = now === null && activeBulletinEntry?.item ? 0 :
      expiresAt === null ? remaining : Math.min(remaining, Math.max(0, expiresAt - now));
    const activeItem = activeBulletinEntry?.item;
    const sourceCacheUntil = timestampValue(activeItem?.sourceCacheUntil);
    if (sourceCacheUntil !== null) displayRemaining = Math.min(displayRemaining, Math.max(0, sourceCacheUntil - now));
    if (isOfficialStructuredUrgent(activeItem)) {
      const from = timestampValue(activeItem.validFrom);
      if (!(activeItem.explicitOperationWindow === true && from !== null && from <= now && expiresAt > now)) {
        const ageLimit = effectivePublishedAt(activeItem) + MAX_URGENT_AGE_MS;
        displayRemaining = Math.min(displayRemaining, Math.max(0, ageLimit + 1 - now));
      }
    }
    const isWeather = onWeatherRail(activeItem);
    if (activeItem && !isWeather && lastNewsSavedAt !== null) {
      displayRemaining = Math.min(displayRemaining, Math.max(0, lastNewsSavedAt + NEWS_CACHE_MAX_MS - now));
    }
    rotationTimerId = window.setTimeout(() => {
      rotationTimerId = null;
      renderNextContent();
      scheduleRotationTimer();
    }, bulletinClock.current() ? Math.max(1, displayRemaining) : NEWS_ITEM_MS);
  }

  function newsRefreshDue() {
    // A weather provider failing is not the same as the browser going offline.
    return !newsRequestPending && globalThis.navigator?.onLine !== false && weatherDisplayNow() !== null
      && performance.now() - lastNewsAttemptAt >= NEWS_REFRESH_MS;
  }

  function refreshNews({ force = false } = {}) {
    if (!chrome.runtime?.id || newsRequestPending || (document.hidden && !force)) return;
    newsRequestPending = true;
    lastNewsAttemptAt = performance.now();
    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      window.clearTimeout(watchdog);
      newsRequestPending = false;
      return true;
    };
    const watchdog = window.setTimeout(settle, REQUEST_WATCHDOG_MS);
    const receive = response => {
      const runtimeError = chrome.runtime?.lastError;
      // Do not let a timed-out response clear a later request or restore old headlines.
      if (!settle()) return;
      const now = weatherDisplayNow();
      if (now === null) {
        lastNewsAttemptAt = -Infinity;
        retireExpiredNewsCache();
        if (activeBulletinEntry?.item) renderNextContent();
        return;
      }
      if (response?.internetOnline === false && (!response?.ok || !Array.isArray(response?.items))) {
        setInternetAvailability(false);
        replaceCorruptActiveNews();
        return;
      }
      if (response?.internetOnline === false) internetAvailable = false;
      if (response?.internetOnline === true) setInternetAvailability(true);
      if (runtimeError) {
        replaceCorruptActiveNews();
        return;
      }
      if (!response?.ok) {
        // A failed request is not a withdrawal. Keep the validated remaining
        // queue and interrupted pages until their own validity expires.
        const previousItems = newsItems;
        retireExpiredNewsCache();
        newsItems = newsItems.filter(isAllowedNewsItem);
        newsCursor = preserveNewsCursor(previousItems, newsCursor, newsItems);
        structuredUrgentItems = structuredUrgentItems.filter(isActiveOfficialStructuredUrgent).filter(isAllowedNewsItem);
        rebuildUrgentItems();
        if (replaceCorruptActiveNews()) return;
        if (newsItems.length || urgentItems.length) {
          if (bulletinClock.remaining(displayNow()) <= 0) renderNextContent();
          scheduleRotationTimer();
        } else {
          if (!currentContentKey || bulletinClock.remaining(displayNow()) <= 0) renderCustomNotice({ force: true });
          scheduleRotationTimer();
        }
        return;
      }

      const responseSavedAt = timestampValue(response.savedAt);
      // Cached responses retain the original successful capture time. Missing
      // cache provenance cannot renew a queue indefinitely after a 403/outage.
      const savedAt = responseSavedAt ?? (response.status === "cached" ? lastNewsSavedAt : now);
      if (savedAt === null || savedAt > now + MAX_FUTURE_CLOCK_SKEW_MS || now - savedAt >= NEWS_CACHE_MAX_MS) {
        if (savedAt !== null && savedAt <= now) lastNewsSavedAt = savedAt;
        else if (lastNewsSavedAt === null) lastNewsSavedAt = now - NEWS_CACHE_MAX_MS;
        retireExpiredNewsCache();
        rebuildUrgentItems();
        if (replaceCorruptActiveNews()) return;
        if (!currentContentKey || bulletinClock.remaining(displayNow()) <= 0) renderCustomNotice({ force: true });
        scheduleRotationTimer();
        return;
      }
      lastNewsSavedAt = savedAt;

      const combinedItems = Array.isArray(response.items) ? response.items : [];
      const activeBeforeRefresh = activeBulletinEntry?.item || null;
      const activeTitleWasCorrupt = isCorruptNewsTitle(activeBeforeRefresh);
      const previousItems = newsItems;
      const responseItems = Array.isArray(response.normalItems) ? response.normalItems : combinedItems;
      const responseUrgentItems = [
        ...(Array.isArray(response.serviceAlerts) ? response.serviceAlerts : []),
        ...(Array.isArray(response.urgentItems) ? response.urgentItems : []),
        ...(Array.isArray(response.alerts) ? response.alerts : []),
        ...combinedItems.filter(isOfficialStructuredUrgent),
      ];
      structuredUrgentItems = uniqueItems(responseUrgentItems
        .filter(isActiveOfficialStructuredUrgent)
        .map(normalizeIncomingNewsItem)
        .filter(isAllowedNewsItem));
      newsItems = uniqueItems(responseItems
        .filter((item) => !isOfficialStructuredUrgent(item))
        .map(normalizeIncomingNewsItem)
        .filter(isAllowedNewsItem))
        .slice(0, NEWS_QUEUE_HARD_LIMIT);

      announcement.dataset.newsQueueSize = String(newsItems.length);
      announcement.dataset.newsQueueState = newsItems.length >= NEWS_QUEUE_MIN_TARGET ? "ready" : "short";
      announcement.dataset.newsSourceFailures = String(
        Array.isArray(response.diagnostics?.sources)
          ? response.diagnostics.sources.filter((source) => source?.ok === false).length
          : 0,
      );
      newsStatus = response.status;
      newsCursor = preserveNewsCursor(previousItems, newsCursor, newsItems);
      rebuildUrgentItems();
      const refreshedCurrent = findCurrentBulletinItem(activeBulletinEntry?.item);
      if (refreshedCurrent) activeBulletinEntry = { item: refreshedCurrent };
      if (activeTitleWasCorrupt) {
        const repairedCurrent = [...structuredUrgentItems, ...newsItems]
          .find((item) => itemIdentity(item) === itemIdentity(activeBeforeRefresh));
        currentContentKey = "";
        activeBulletinEntry = null;
        if (repairedCurrent) {
          const position = Math.max(0, newsItems.indexOf(repairedCurrent)) + 1;
          renderNews(repairedCurrent, position, newsItems.length || 1);
        } else if (newsItems.length || urgentItems.length) {
          lastBulletinKind = "notice";
          renderNextContent();
        } else {
          renderCustomNotice({ force: true });
        }
        scheduleRotationTimer();
        return;
      }
      if (!newsItems.length && !urgentItems.length) {
        if (!currentContentKey || bulletinClock.remaining(displayNow()) <= 0) renderCustomNotice({ force: true });
        scheduleRotationTimer();
        return;
      }
      if (!currentContentKey || bulletinClock.remaining(displayNow()) <= 0) renderNextContent();
      scheduleRotationTimer();
    };
    try { chrome.runtime.sendMessage({ type: "B30_GET_NEWS" }, receive); }
    catch { settle(); }
  }

  function requestFullscreenCheck() {
    if (!chrome.runtime?.id || document.hidden) return;
    lastFullscreenCheckAt = Date.now();
    nextFullscreenCheckAt = lastFullscreenCheckAt + FULLSCREEN_CHECK_MS;
    chrome.runtime.sendMessage({ type: "B30_ENSURE_FULLSCREEN" }, (response) => {
      // The background service worker may be restarting while Chrome is under load.
      // A later low-frequency check will retry, so there is nothing to surface here.
      const failed = chrome.runtime.lastError || response?.ok === false;
      if (failed) {
        const delay = Math.max(30000, Math.min(FULLSCREEN_CHECK_MS, Number(response?.retryAfterMs) || 60000));
        nextFullscreenCheckAt = Date.now() + delay;
      }
    });
  }

  function pruneExpiredContent() {
    const retiredCache = retireExpiredNewsCache();
    const activeTitleWasCorrupt = isCorruptNewsTitle(activeBulletinEntry?.item);
    const previousItems = newsItems;
    const previousNewsLength = newsItems.length;
    const previousUrgentLength = structuredUrgentItems.length;
    newsItems = newsItems.filter(isAllowedNewsItem).slice(0, NEWS_QUEUE_HARD_LIMIT);
    structuredUrgentItems = structuredUrgentItems.filter(isAllowedNewsItem).filter(isActiveOfficialStructuredUrgent);
    if (!retiredCache && !activeTitleWasCorrupt
      && newsItems.length === previousNewsLength && structuredUrgentItems.length === previousUrgentLength) return;
    newsCursor = preserveNewsCursor(previousItems, newsCursor, newsItems);
    rebuildUrgentItems();
    announcement.dataset.newsQueueSize = String(newsItems.length);
    announcement.dataset.newsQueueState = newsItems.length >= NEWS_QUEUE_MIN_TARGET ? "ready" : "short";
    if (replaceCorruptActiveNews()) return;
    if (!newsItems.length && !urgentItems.length) {
      stopRotationTimer();
      renderCustomNotice({ force: true });
    }
  }

  function stopMaintenanceTimer() {
    if (maintenanceTimerId === null) return;
    window.clearTimeout(maintenanceTimerId);
    maintenanceTimerId = null;
  }

  function scheduleMaintenanceTimer(delay = document.hidden ? HIDDEN_MAINTENANCE_TICK_MS : MAINTENANCE_TICK_MS) {
    stopMaintenanceTimer();
    if (!document.hidden) {
      const t=weatherDisplayNow(), h=laneHour(t);
      if (h!==null) delay=Math.min(delay,Math.max(1,Math.ceil((h+1)*3600000+1500-t)));
    }
    maintenanceTimerId = window.setTimeout(() => {
      maintenanceTimerId = null;
      const now = Date.now();
      if (!document.hidden) {
        const h=laneHour(weatherDisplayNow());
        if (performance.now()-lastLaneSyncAt>=29500 || (h!==null && h!==lastLaneHour)) syncWeatherLanes();
        expireDisplayedRainForecast();
        pruneExpiredContent();
        if (weatherRefreshDue()) refreshWeather();
        if (newsRefreshDue()) refreshNews();
        if (now >= nextFullscreenCheckAt && now - lastFullscreenCheckAt >= 30000) requestFullscreenCheck();
      }
      scheduleMaintenanceTimer();
    }, delay);
  }

  function reportFullscreenInteraction(kind) {
    if (!chrome.runtime?.id) return;
    chrome.runtime.sendMessage({ type: "B30_FULLSCREEN_INTERACTION", kind }, () => {
      void chrome.runtime.lastError;
    });
  }

  document.addEventListener("dblclick", (event) => {
    if (event.isTrusted) reportFullscreenInteraction("double-click");
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.isTrusted && event.key === "F11") reportFullscreenInteraction("f11");
  }, true);

  noticeEdit.addEventListener("click", openEditor);
  noticeText.addEventListener("dblclick", openEditor);
  editorCancel.addEventListener("click", closeEditor);
  editorSave.addEventListener("click", () => { void saveNotice(); });
  editorDefault.addEventListener("click", () => { editorText.value = DEFAULT_NOTICE; editorText.focus(); });
  editorBackdrop.addEventListener("click", (event) => { if (event.target === editorBackdrop) closeEditor(); });
  editorText.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") void saveNotice();
    if (event.key === "Escape") closeEditor();
  });

  let noticeChanged=false;
  chrome.storage.local.get(NOTICE_TEXT_KEY).catch(()=>({})).then((stored) => {
    if(noticeChanged)return;
    customNotice = globalThis.B30BulletinLayout.migrateNotice(stored?.[NOTICE_TEXT_KEY]) || DEFAULT_NOTICE;
    // Storage and the first news response can finish in either order. Loading
    // notice settings must not cover a news item whose cursor already advanced.
    if (!activeBulletinEntry || activeBulletinEntry.notice) renderCustomNotice();
  });
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[NOTICE_TEXT_KEY]) return;
    noticeChanged=true;
    customNotice = globalThis.B30BulletinLayout.migrateNotice(changes[NOTICE_TEXT_KEY].newValue) || DEFAULT_NOTICE;
    renderCustomNotice({ force: true });
  });
  if (navigator.onLine === false) setInternetAvailability(false);
  mountWeatherLanes();
  refreshWeather({ force: true, startup: globalThis.B30BoardStartup });
  refreshNews({ force: true });
  window.addEventListener("offline", () => setInternetAvailability(false));
  let lastReconnectTick = -Infinity;
  window.addEventListener("online", event => {
    setInternetAvailability(true);
    const at = performance.now();
    if (at - lastReconnectTick < 30000) return;
    lastReconnectTick = at;
    syncWeatherLanes(event?.isTrusted === true);
    refreshWeather({ force: true });
    refreshNews({ force: true });
    scheduleMaintenanceTimer();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopRotationTimer();
      scheduleMaintenanceTimer();
      return;
    }
    syncWeatherLanes();
    expireDisplayedRainForecast();
    renderNextContent();
    scheduleRotationTimer();
    scheduleMaintenanceTimer(1000);
  });
  window.addEventListener("pagehide", () => {
    stopRotationTimer();
    stopMaintenanceTimer();
    if (fullscreenInitialTimerId !== null) {
      window.clearTimeout(fullscreenInitialTimerId);
      fullscreenInitialTimerId = null;
    }
  });
  window.addEventListener("pageshow",event=>{
    if(!event.persisted||document.hidden)return;
    syncWeatherLanes();
    expireDisplayedRainForecast();
    pruneExpiredContent();
    scheduleRotationTimer();
    scheduleMaintenanceTimer(1000);
  });
  scheduleMaintenanceTimer();
  fullscreenInitialTimerId = window.setTimeout(() => {
    fullscreenInitialTimerId = null;
    requestFullscreenCheck();
  }, FULLSCREEN_INITIAL_DELAY_MS);
})();
