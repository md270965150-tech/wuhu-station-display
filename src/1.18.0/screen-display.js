(() => {
  "use strict";

  const HOST_ID = "b30-station-screen-host";
  const config = globalThis.B30_SCREEN_CONFIG || {
    width: 1920,
    height: 1080,
    zonePageSize: 8,
    departurePageSize: 4,
    activeTimeoutMinutes: 15,
    focusDurationMs: 3000,
    defaultSettings: {
      enabled: true,
      entryPageSeconds: 5,
      departurePageSeconds: 1.5,
      fontMode: "standard",
      mainTitle: "芜湖站东广场负一层网约车上车指引",
      aTitle: "A区上车",
      bTitle: "B区上车",
      mainAnnouncement: "请核对车牌，前往对应分区上车",
      auxiliaryAnnouncement: "文明乘车，有序出行",
    },
  };
  const SETTINGS_KEY = globalThis.B30_SCREEN_SETTINGS_KEY || "b30StationScreenSettingsV1";
  const VOICE_SETTINGS_KEY = "b30VoiceAnnouncementSettings";
  const NOTICE_KEY = "b30CustomAnnouncementText";
  const ZONE_PAGE_SIZE = Number(config.zonePageSize) || 8;
  const DEPARTURE_PAGE_SIZE = Number(config.departurePageSize) || 4;
  const ACTIVE_TIMEOUT_MS = (Number(config.activeTimeoutMinutes) || 15) * 60 * 1000;
  const FOCUS_DURATION_MS = Number(config.focusDurationMs) || 3000;
  const VOICE_FOCUS_EXIT_MS = 700;
  const VOICE_START_DELAY_MAX_MS = 30 * 1000;
  const FOCUS_DEDUPE_MS = 2 * 60 * 60 * 1000;
  const STATUS_ALERT_DELAY_MS = 15 * 1000;
  const WEATHER_MAX_STALE_MS = 45 * 60 * 1000;
  // “刚刚到达”表示本屏实际收到并接纳新趟次后的前35秒，不能用厂家
  // 入场时刻反推。厂家事件可能延迟几十秒才到浏览器，否则车辆首次
  // 出现在屏上时就会直接变成“已到1分钟”。
  const RECENT_ARRIVAL_LABEL_MS = 35 * 1000;
  const TICK_MS = 100;
  const displayNow=globalThis.B30BulletinLayout.displayNow||(()=>Date.now());
  const beijingNow = () => {
    const value = globalThis.B30BeijingClock?.now?.();
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  const civilNow = () => beijingNow() ?? Date.now();

  if (document.getElementById(HOST_ID)) return;

  const modelApi = globalThis.B30ScreenModel;
  if (!modelApi) return;
  const model = typeof modelApi.createScreenModel === "function"
    ? modelApi.createScreenModel({ activeTimeoutMs: ACTIVE_TIMEOUT_MS, historyTtlMs: 2 * 60 * 60 * 1000 })
    : new modelApi.ScreenModel({ activeTimeoutMs: ACTIVE_TIMEOUT_MS, historyTtlMs: 2 * 60 * 60 * 1000 });

  // Register with the document FontFaceSet as well as the shadow stylesheet:
  // Chromium versions differ in resolving @font-face inside a ShadowRoot.
  // The unique family affects only this overlay, never the vendor stylesheet.
  if (typeof FontFace === "function" && document.fonts?.add) {
    try {
      const guide = new FontFace("B30 Guide", `url("${chrome.runtime.getURL("fonts/guide.woff2")}")`, { style: "normal", weight: "100 900", display: "swap" });
      document.fonts.add(guide);
      void guide.load().then(() => { if (!destroyed) fitNewsBulletin(); }).catch(() => { /* Installed CJK fonts remain readable. */ });
    } catch { /* Older Chromium retains the declared system font fallback. */ }
  }

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.setAttribute("aria-label", "芜湖站东广场负一层网约车上车区实时指引");
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  // At the station (~4 GB / 4 logical cores) keep the same tenth-second
  // progress samples, not a second set of interpolated frames in between.
  const compactHardware = (globalThis.navigator?.hardwareConcurrency || Infinity) <= 4
    || (globalThis.navigator?.deviceMemory || Infinity) <= 4;
  style.textContent = `
    @font-face {
      font-family: "B30 Guide";
      src: url("${chrome.runtime.getURL("fonts/guide.woff2")}") format("woff2");
      font-style: normal;
      font-weight: 100 900;
      font-display: swap;
    }
    :host { all: initial; position: fixed; z-index: 2147483647; inset: 0; display: block; overflow: hidden; background: #f4f5f6; pointer-events: auto; }
    :host([hidden]), [hidden] { display: none !important; }
    * { box-sizing: border-box; }
    .viewport {
      --guide-font: "B30 Guide", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
      --didi-orange: #FF7F41; --zone-blue: #064DAD; --age-ink: #006B60;
      position: absolute; inset: 0; overflow: hidden; color: #111318; background: #f4f5f6;
      font-family: var(--guide-font); font-synthesis: none; font-variant-numeric: tabular-nums; user-select: none;
    }
    .stage {
      --topbar-height: 96px; --zone-heading-height: 96px;
      --vehicle-row-height: 80px; --vehicle-row-gap: 2px; --age-line-height: 42px; --entry-line-height: 26px; --zone-header-padding: 24px; --zone-header-gap: 12px;
      position: absolute; left: 50%; top: 50%; width: 1920px; height: 1080px;
      display: grid; grid-template-rows: var(--topbar-height) 752px 48px 184px; overflow: hidden;
      transform: translate(-50%, -50%) scale(var(--screen-scale, 1)); transform-origin: center;
      background: #fff; isolation: isolate;
    }
    .topbar { position: relative; display: flex; align-items: center; justify-content: center; padding: 0 32px; background: #fff; }
    .screen-heading { position: absolute; left: 270px; right: 270px; display: grid; align-content: center; gap: 5px; min-width: 0; text-align: center; }
    .screen-title { min-width: 0; color: #111318; font-size: 47px; font-weight: 850; letter-spacing: .4px; line-height: 1.15; white-space: nowrap; }
    .screen-reminder { min-width: 0; color: #505962; font-size: 25px; font-weight: 550; line-height: 1.2; white-space: nowrap; }
    .arrival-notice { position: absolute; z-index: 2; left: 270px; right: 270px; bottom: 2px; height: 34px; display: flex; justify-content: center; align-items: center; background: #fff; color: #0754a6; font-size: 27px; font-weight: 750; white-space: nowrap; pointer-events: none; }
    /* The compact notice replaces the subtitle; both must never paint together. */
    .stage[data-focus-mode="arrival"] .screen-reminder { visibility: hidden; }
    /* Keep the original row geometry; only one set of headings is visible. */
    .stage[data-focus-mode="voice"] .zone-header { visibility: hidden; }
    .arrival-notice[data-zone="A"] { color: #923a00; }
    .screen-clock { position: absolute; left: 32px; display: grid; gap: 1px; color: #27343e; font-weight: 700; }
    .screen-clock-label { color: #505962; font-size: 22px; font-weight: 550; line-height: 26px; }
    .screen-clock-value { color: #17212a; font-size: 40px; font-weight: 800; line-height: 44px; letter-spacing: .4px; }
    .connection { position: absolute; right: 32px; top: 50%; display: flex; align-items: center; gap: 9px; color: #39414b; font-size: 21px; font-weight: 550; white-space: nowrap; transform: translateY(-50%); }
    .connection-dot { width: 12px; height: 12px; border-radius: 50%; background: #16984e; }
    .connection[data-state="connecting"] { color: #756118; }
    .connection[data-state="connecting"] .connection-dot { background: #bd9716; }
    .connection[data-state="error"] { color: #b62516; font-weight: 750; }
    .connection[data-state="error"] .connection-dot { background: #d93422; }
    /* Transient focus overlays only the title and zone headings. Vehicle rows
       begin at topbar + zone heading height in every skin. The lower rail
       keeps BOTH zone directions visible without moving vehicle rows. */
    .arrival-focus { position: absolute; z-index: 3; top: 0; left: 0; right: 0; height: calc(var(--topbar-height) + var(--zone-heading-height)); display: grid; grid-template-rows: minmax(0,1fr) 48px; min-width: 0; color: #101114; background: var(--didi-orange); }
    .focus-body { display: grid; grid-template-columns: 310px minmax(0,1fr) 330px; column-gap: 24px; align-items: center; min-width: 0; min-height: 0; padding: 6px 40px; }
    .arrival-focus[data-zone="B"] { background: var(--zone-blue); color: #fff; }
    .arrival-focus::after { content: ""; position: absolute; left: 0; bottom: 48px; width: 100%; height: 3px; background: rgba(255,255,255,.75); }
    .focus-zone-rail { display: grid; grid-template-columns: 960px 960px; align-items: stretch; min-width: 0; }
    .focus-zone-guide { position: relative; display: flex; align-items: center; gap: 12px; padding: 0 52px 4px; min-width: 0; font-size: 36px; font-weight: 800; line-height: 1.1; white-space: nowrap; }
    .focus-zone-guide-b { color: #fff; background: var(--zone-blue); }
    .focus-zone-guide-a { color: #111318; background: var(--didi-orange); border-left: 1px solid #fff; }
    .focus-zone-guide-title { min-width: 0; }
    .focus-zone-meta { flex: none; margin-left: auto; font-size: 22px; font-weight: 650; white-space: nowrap; }
    .focus-zone-progress-track { position: absolute; right: 52px; bottom: 3px; width: 230px; height: 2px; background: rgba(255,255,255,.45); }
    .focus-zone-progress { height: 100%; width: 100%; transform-origin: left center; transform: scaleX(0); background: #fff; transition: transform .08s linear; }
    .focus-zone-guide-a .focus-zone-progress-track { background: rgba(25,30,34,.2); }
    .focus-zone-guide-a .focus-zone-progress { background: #111318; }
    .focus-copy { min-width: 0; padding-left: 20px; }
    .focus-label { display: block; font-size: 35px; font-weight: 850; line-height: 1.2; white-space: nowrap; }
    .focus-state { display: block; margin-top: 8px; font-size: 30px; font-weight: 750; white-space: nowrap; }
    .focus-plate { display: flex; align-items: center; justify-content: center; align-self: stretch; min-width: 0; min-height: 0; padding: 0 16px .09em; border-radius: 12px; color: #090B0D; background: #fff; font-size: 126px; font-weight: 900; letter-spacing: 1px; line-height: 1; text-align: center; white-space: nowrap; }
    .focus-direction { justify-self: end; display: grid; grid-template-columns: 1fr 78px; gap: 14px; align-items: center; font-size: 36px; font-weight: 850; line-height: 1.25; }
    .focus-arrow { font-size: 86px; line-height: 1; }
    .arrival-focus[data-zone="B"] .focus-copy { order: 3; text-align: right; padding-left: 0; padding-right: 16px; }
    .arrival-focus[data-zone="B"] .focus-plate { order: 2; }
    .arrival-focus[data-zone="B"] .focus-direction { justify-self: start; order: 1; grid-template-columns: 78px 1fr; }
    .arrival-focus[data-zone="B"] .focus-direction-text { order: 2; }
    .arrival-focus[data-zone="B"] .focus-arrow { order: 1; }
    .focus-copy, .focus-plate, .focus-direction { opacity: 1; transition: opacity ${VOICE_FOCUS_EXIT_MS}ms ease; }
    .arrival-focus[data-phase="leaving"] .focus-copy, .arrival-focus[data-phase="leaving"] .focus-plate, .arrival-focus[data-phase="leaving"] .focus-direction { opacity: 0; }
    .zones { position: relative; display: grid; grid-template-columns: 960px 960px; background: #fff; }
    .zones::after { content: ""; position: absolute; left: 959px; top: 12px; bottom: 0; width: 1px; background: #d0d5db; }
    .zone { position: relative; display: grid; grid-template-rows: 84px 656px; min-width: 0; padding: 12px 24px 0; }
    .zone-b { --zone-ink: var(--zone-blue); --zone-tint: #edf4ff; --zone-heading-ink: #fff; }
    .zone-a { --zone-ink: var(--didi-orange); --zone-tint: #fff2e9; --zone-heading-ink: #111318; }
    .zone-header { position: relative; display: flex; align-items: center; gap: var(--zone-header-gap); min-width: 0; padding: 0 var(--zone-header-padding) 7px; border-radius: 4px 4px 0 0; color: var(--zone-heading-ink); background: var(--zone-ink); }
    .zone-sign { flex: none; display: flex; align-items: center; gap: 15px; font-weight: 850; line-height: 1; }
    .zone-letter { font-size: 67px; letter-spacing: 0; }
    .zone-sign-arrow, .zone-direction-arrow { flex: none; font-size: 65px; font-weight: 800; line-height: 1; }
    .zone-title { min-width: 0; font-size: 40px; font-weight: 800; line-height: 1.1; white-space: nowrap; }
    .zone-meta { flex: none; margin-left: auto; padding-left: 10px; font-size: 25px; font-weight: 650; white-space: nowrap; }
    .zone-progress-track { position: absolute; right: 24px; bottom: 9px; width: 242px; height: 5px; overflow: hidden; border-radius: 3px; background: rgba(255,255,255,.48); }
    .zone-progress { height: 100%; width: 100%; transform-origin: left center; transform: scaleX(0); border-radius: inherit; background: #fff; transition: transform .08s linear; }
    .zone-a .zone-progress-track { background: rgba(25,30,34,.2); }
    .zone-a .zone-progress { background: #111318; }
    .vehicle-list { display: grid; grid-template-rows: repeat(8,var(--vehicle-row-height)); gap: var(--vehicle-row-gap); align-content: center; height: 656px; min-width: 0; margin: 0; padding: 0; list-style: none; }
    .vehicle-row { display: grid; grid-template-columns: minmax(0,1fr) 206px; gap: 14px; align-items: center; min-width: 0; min-height: 0; padding: 3px 28px; border-bottom: 1px solid #e0e3e7; }
    .vehicle-row:nth-child(even):not(.empty) { background: #f8f9fa; }
    .vehicle-row.is-current, .vehicle-row.is-current:nth-child(even) { border-radius: 5px; background: #fffaf6; outline: 2px solid var(--zone-ink); outline-offset: -2px; }
    .vehicle-row.empty { border-color: transparent; }
    /* Keep the complete glyph line inside its own row. Explicit time tracks
       avoid oversized inline digits silently stretching the two-line block. */
    .vehicle-plate { min-width: 0; overflow: visible; color: #090B0D; font-size: 58px; font-weight: 850; letter-spacing: 1px; line-height: 1.15; white-space: nowrap; }
    .vehicle-time { display: grid; grid-template-rows: var(--age-line-height) var(--entry-line-height); row-gap: 2px; align-items: center; justify-self: stretch; min-width: 0; min-height: 0; padding: 0 7px; text-align: right; }
    .arrival-age { display: flex; align-items: center; justify-content: flex-end; min-height: 0; color: #161b20; font-size: 26px; font-weight: 600; line-height: 1.1; white-space: nowrap; }
    .arrival-age strong { display: block; flex: none; min-width: 25px; margin: 0 5px; color: var(--age-ink); font-size: 37px; font-weight: 850; line-height: 1.1; }
    .entry-time { margin: 0; color: #454d56; font-size: 20px; font-weight: 550; line-height: 1.2; white-space: nowrap; }
    .vehicle-row.is-fresh .vehicle-time { justify-self: end; padding: 0 12px; border-radius: 7px; background: #def3ed; }
    .vehicle-row.is-fresh .arrival-age { color: #005a50; font-size: 25px; font-weight: 800; }
    .vehicle-row.is-fresh .entry-time { color: #234b46; }
    .zone-empty { position: absolute; top: 96px; left: 24px; right: 24px; height: 656px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 15px; pointer-events: none; }
    .zone-empty-title { color: #46505b; font-size: 33px; font-weight: 700; white-space: nowrap; }
    .zone-empty-note { color: #6b7580; font-size: 23px; font-weight: 500; white-space: nowrap; }
    .departure-strip { display: grid; grid-template-columns: 260px minmax(0,1fr); gap: 12px; align-items: center; min-width: 0; padding: 0 32px; border-top: 1px solid #a7b0ba; background: #fff; }
    .departure-heading { position: relative; display: flex; align-items: center; align-self: stretch; color: #252e38; font-size: 22px; font-weight: 650; white-space: nowrap; }
    .departure-progress-track { position: absolute; left: 0; right: 18px; bottom: 3px; height: 3px; background: #dde2e8; }
    .departure-progress { height: 100%; width: 100%; transform-origin: left center; transform: scaleX(0); background: var(--zone-blue); transition: transform .08s linear; }
    .departure-items { display: grid; grid-template-columns: repeat(${DEPARTURE_PAGE_SIZE},minmax(0,1fr)); align-items: center; min-width: 0; }
    .departure-item { min-width: 0; padding: 0 12px; border-right: 1px solid #afb7c1; color: #262d34; font-size: 23px; font-weight: 550; text-align: center; white-space: nowrap; }
    .departure-item:last-child { border-right: 0; }
    .departure-item strong { margin-right: 10px; color: #141a20; font-size: 26px; font-weight: 750; letter-spacing: 0; }
    .departure-empty { grid-column: 1/-1; color: #68727f; font-size: 21px; text-align: center; }
    .info-footer { display: grid; grid-template-columns: 1120px 800px; grid-template-rows: 96px 88px; min-width: 0; color: #15191d; background: #f5f6f7; }
    .weather-panel { display: contents; }
    .weather-primary { display: grid; grid-column: 1; grid-row: 1; grid-template-columns: 104px 344px 240px minmax(0,1fr); align-items: center; min-width: 0; padding: 4px 24px 4px 32px; border-right: 1px solid #d8dde3; border-top: 1px solid #e0e4e8; }
    .weather-icon { display: grid; place-items: center; width: 80px; height: 80px; font-family: var(--guide-font); font-size: 68px; line-height: 1; }
    .weather-icon img { display: block; width: 80px; height: 80px; object-fit: contain; }
    .weather-summary { min-width: 0; font-weight: 600; line-height: 1.15; }
    .weather-summary-main { color: #111318; font-size: 25px; white-space: nowrap; }
    .weather-summary-main strong { margin-left: 6px; font-size: 28px; font-weight: 800; }
    .weather-summary-sub { margin-top: 2px; color: #37414b; font-size: 22px; white-space: nowrap; }
    .weather-column { align-self: stretch; display: flex; flex-direction: column; justify-content: center; gap: 2px; min-width: 0; padding-left: 24px; border-left: 1px solid #d8dde3; color: #252a30; font-size: 24px; font-weight: 550; line-height: 1.12; }
    .weather-warning { grid-column: 2; grid-row: 1; display: grid; grid-template-columns: 80px minmax(0,1fr); grid-template-rows: 32px 42px; column-gap: 16px; row-gap: 4px; align-content: center; min-width: 0; margin: 0; padding: 8px 26px; color: #342c13; background: #fff9e9; border-top: 1px solid #ece0b7; }
    .weather-warning[data-official="true"] { grid-template-rows: 32px 54px; row-gap: 0; padding-block: 4px; }
    .weather-warning[data-official="false"] { grid-template-columns: 68px 104px minmax(0,1fr); grid-template-rows: 1fr; column-gap: 12px; row-gap: 0; background: #eef3f5; border-color: #d8e2e7; color: #344853; }
    .weather-warning[data-official="false"] .weather-warning-icon { grid-column: 1; grid-row: 1; width: 68px; height: 68px; }
    .weather-warning[data-official="false"] .weather-warning-icon img { width: 68px; height: 68px; }
    .weather-warning[data-official="false"] .weather-warning-label { grid-column: 2; grid-row: 1; align-self: center; font-size: 26px; line-height: 32px; white-space: normal; overflow-wrap: anywhere; }
    .weather-warning[data-official="false"] .weather-warning-text { grid-column: 3; grid-row: 1; align-self: center; }
    .weather-warning[data-official="false"] .weather-warning-advisory { line-height: 38px; }
    .weather-warning-advisory-line { display: block; }
    .weather-warning[data-official="true"][data-level="red"] { background: #fff0ef; border-color: #f1cfcb; }
    .weather-warning[data-official="true"][data-level="orange"] { background: #fff4e9; border-color: #f0dac4; }
    .weather-warning[data-official="true"][data-level="blue"] { background: #eef5ff; border-color: #cfdef0; }
    .weather-warning[data-official="true"][data-level="unknown"] { background: #f2f4f5; border-color: #d8e2e7; }
    .weather-warning-icon { grid-column: 1; grid-row: 1/3; align-self: center; display: grid; place-items: center; width: 80px; height: 68px; font-family: var(--guide-font); font-size: 46px; line-height: 1; }
    .weather-warning-icon img { display: block; width: 80px; height: 68px; object-fit: contain; }
    .weather-warning-label { grid-column: 2; grid-row: 1; justify-self: start; min-width: 0; max-width: 100%; padding: 0; color: #2b2515; background: none; font-size: 28px; font-weight: 800; line-height: 32px; white-space: nowrap; }
    .weather-warning-label[data-level="red"] { color: #a71818; }
    .weather-warning-label[data-level="orange"] { color: #974006; }
    .weather-warning-label[data-level="yellow"] { color: #584400; }
    .weather-warning-label[data-level="blue"] { color: #1458ad; }
    .weather-warning-text { grid-column: 2; grid-row: 2; min-width: 0; }
    .weather-warning-source { color: #62605a; font-size: 22px; font-weight: 550; line-height: 24px; white-space: nowrap; }
    .weather-warning-advisory { margin: 0; color: #263842; font-size: 34px; font-weight: 700; line-height: 40px; white-space: nowrap; }
    .weather-warning[data-official="true"] .weather-warning-advisory { color: #333a40; font-size: 26px; font-weight: 650; line-height: 30px; }
    .weather-cache { color: #6a7380; font-size: 16px; font-weight: 450; white-space: nowrap; }
    .bulletin { position: relative; grid-column: 1/-1; grid-row: 2; display: grid; grid-template-columns: 136px minmax(0,1fr); grid-template-rows: 1fr; column-gap: 24px; align-items: center; min-width: 0; padding: 1px 32px 13px; background: #fff; border-top: 1px solid #d9dfe5; }
    .bulletin-tag-wrap { display: flex; align-items: center; min-width: 0; }
    .bulletin-tag { padding: 5px 0 5px 13px; border-left: 4px solid var(--didi-orange); color: #9f420e; font-size: 25px; font-weight: 750; line-height: 1.2; white-space: nowrap; }
    .bulletin[data-kind="news"] .bulletin-tag { color: var(--zone-blue); border-color: var(--zone-blue); }
    .bulletin[data-kind="alert"] .bulletin-tag { color: #ad251c; border-color: #ad251c; }
    .bulletin-copy { min-width: 0; }
    .bulletin-title { color: #15191d; font-size: 40px; font-weight: 800; line-height: 44px; white-space: nowrap; }
    .bulletin-meta { margin-top: 2px; color: #58616a; font-size: 24px; font-weight: 550; line-height: 26px; white-space: nowrap; }
    .bulletin[data-layout="short"] { grid-template-columns: 256px minmax(0,1fr) 256px; padding: 0 32px 10px; }
    .bulletin[data-layout="short"] .bulletin-copy { display: contents; }
    .bulletin[data-layout="short"] .bulletin-tag-wrap { grid-column: 1; grid-row: 1; }
    .bulletin[data-layout="short"] .bulletin-tag { font-size: 26px; line-height: 34px; padding-top: 0; padding-bottom: 0; }
    .bulletin[data-layout="short"] .bulletin-title { grid-column: 2; grid-row: 1; text-align: center; font-size: 40px; line-height: 48px; }
    .bulletin[data-layout="short"] .bulletin-meta { grid-column: 3; grid-row: 1; justify-self: end; margin: 0; font-size: 24px; line-height: 32px; font-weight: 550; color: var(--secondary,#56616b); text-align: right; }
    .bulletin[data-layout="news"] { grid-template-columns: 136px minmax(0,1fr) 280px; padding: 0 32px 12px; }
    .bulletin[data-layout="news"] .bulletin-copy { display: contents; }
    .bulletin[data-layout="news"] .bulletin-tag-wrap { grid-column: 1; grid-row: 1; }
    .bulletin[data-layout="news"] .bulletin-tag { font-size: 26px; line-height: 30px; white-space: normal; overflow-wrap: anywhere; }
    .bulletin[data-has-label-meta="true"] .bulletin-tag { padding-top: 0; padding-bottom: 0; line-height: 28px; }
    .bulletin-tag-meta { display: block; color: #58616a; font-size: 22px; font-weight: 550; line-height: 22px; white-space: normal; overflow-wrap: normal; }
    .bulletin[data-layout="news"] .bulletin-title { grid-column: 2; grid-row: 1; text-align: center; font-size: 42px; line-height: 50px; }
    .bulletin[data-layout="news"][data-headline-lines="2"] .bulletin-title { white-space: normal; overflow-wrap: anywhere; word-break: normal; text-wrap: balance; }
    .bulletin[data-layout="news"][data-headline-wide="true"] { grid-template-columns: 136px minmax(0,1fr); grid-template-rows: 22px 52px; column-gap: 16px; padding-top: 0; padding-bottom: 12px; }
    .bulletin[data-layout="news"][data-headline-wide="true"] .bulletin-tag { font-size: 19px; line-height: 22px; padding-block: 0; white-space: nowrap; }
    .bulletin[data-layout="news"][data-headline-wide="true"] .bulletin-tag-meta { display: inline; margin-left: 8px; font-size: 18px; line-height: 22px; }
    .bulletin[data-layout="news"][data-headline-wide="true"][data-has-label-meta="true"] { grid-template-columns: 360px minmax(0,1fr); }
    .bulletin[data-layout="news"][data-headline-wide="true"] .bulletin-title { grid-column: 1/-1; grid-row: 2; }
    .bulletin[data-layout="news"][data-headline-wide="true"] .bulletin-meta { grid-column: 2; grid-row: 1; display: flex; align-items: center; gap: 16px; max-width: 100%; }
    .bulletin[data-layout="news"][data-headline-wide="true"] .bulletin-publisher, .bulletin[data-layout="news"][data-headline-wide="true"] .bulletin-published-time { font-size: var(--bulletin-meta-font, 18px); line-height: 22px; }
    .bulletin[data-layout="news"] .bulletin-meta { grid-column: 3; grid-row: 1; display: grid; gap: 2px; justify-self: end; min-width: 0; max-width: 280px; margin: 0; text-align: right; }
    .bulletin-publisher { display: block; font-size: 24px; line-height: 28px; }
    .bulletin-published-time { display: block; font-size: 22px; line-height: 26px; }
    .bulletin-source-line { display: flex; justify-content: flex-end; align-items: baseline; gap: 8px; min-width: 0; }
    .bulletin-progress-track { position: absolute; left: 32px; right: 32px; bottom: 4px; height: 6px; overflow: hidden; border-radius: 3px; background: #bbc5cf; }
    .bulletin-progress { width: 100%; transform-origin: left center; transform: scaleX(0); height: 100%; border-radius: inherit; background: var(--didi-orange); transition: transform .08s linear; }
    .stage[data-font-mode="large"] { --vehicle-row-height: 82px; --vehicle-row-gap: 0px; --age-line-height: 44px; --entry-line-height: 26px; --zone-header-padding: 20px; --zone-header-gap: 10px; }
    .stage[data-font-mode="large"] .vehicle-row { grid-template-columns: minmax(0,1fr) 211px; padding-inline: 20px; gap: 10px; }
    .stage[data-font-mode="large"] .vehicle-plate { font-size: 65px; letter-spacing: .3px; }
    .stage[data-font-mode="large"] .arrival-age { font-size: 28px; }
    .stage[data-font-mode="large"] .arrival-age strong { font-size: 40px; }
    .stage[data-font-mode="large"] .entry-time { font-size: 21px; }
    .stage[data-font-mode="large"] .zone-letter { font-size: 72px; }
    .stage[data-font-mode="large"] .zone-meta { font-size: 26px; }
    .stage[data-font-mode="large"] .focus-plate { font-size: 132px; }
    .stage[data-font-mode="large"] .screen-reminder { font-size: 27px; }
    .stage[data-font-mode="compact"] { --vehicle-row-height: 76px; --vehicle-row-gap: 6px; --age-line-height: 40px; --entry-line-height: 24px; --zone-header-padding: 28px; --zone-header-gap: 14px; }
    .stage[data-font-mode="compact"] .vehicle-row { grid-template-columns: minmax(0,1fr) 200px; padding-inline: 34px; gap: 16px; }
    .stage[data-font-mode="compact"] .vehicle-plate { font-size: 53px; letter-spacing: 1px; }
    .stage[data-font-mode="compact"] .arrival-age { font-size: 24px; }
    .stage[data-font-mode="compact"] .arrival-age strong { font-size: 35px; }
    .stage[data-font-mode="compact"] .entry-time { font-size: 19px; }
    .stage[data-font-mode="compact"] .zone-letter { font-size: 62px; }
    .stage[data-font-mode="compact"] .zone-meta { font-size: 23px; }
    .stage[data-font-mode="compact"] .focus-plate { font-size: 116px; }
    .stage[data-font-mode="compact"] .screen-reminder { font-size: 24px; }
    @media (prefers-reduced-motion: reduce) { .arrival-focus::after,.focus-copy,.focus-plate,.focus-direction,.zone-progress,.focus-zone-progress,.departure-progress,.bulletin-progress { transition: none; } }
  `;

  style.textContent += globalThis.B30Themes.css;
  if (compactHardware) style.textContent +=
    ".zone-progress,.focus-zone-progress,.departure-progress,.bulletin-progress { transition: none; }";
  style.textContent += `
    /* Blank positions preserve pagination, without any stripes or separators. */
    .stage .vehicle-list .vehicle-row.empty {visibility:hidden;}
    .stage .screen-clock,.stage .connection,.stage .arrival-notice {background:none;box-shadow:none;}
    .stage .info-footer,.stage .info-footer:has(.weather-warning[data-official=true]) {grid-template-columns:repeat(2,minmax(0,1fr));}
    .stage .weather-primary {--wx-fg:var(--ink,#142238);--wx-sub:var(--secondary,#4d6179);
      grid-template-columns:max-content minmax(0,1fr);padding:0 16px;column-gap:42px; color:var(--wx-fg); font-variant-numeric:tabular-nums;}
    .weather-primary .wx-overview{display:flex;align-items:center;gap:10px;min-width:0;}
    .weather-primary .weather-icon,.weather-primary .weather-icon svg{width:44px;height:44px;color:var(--wx-sub);flex:none;}
    .wx-temperature{display:flex;align-items:baseline;gap:3px;line-height:1;white-space:nowrap;font-size:58px;font-weight:650;letter-spacing:-2px;}
    .wx-temperature small{font-size:28px;letter-spacing:0;font-weight:550;}
    .wx-copy{min-width:0;display:grid;gap:3px;color:var(--wx-fg);}
    .wx-place{font-size:27px;font-weight:680;line-height:1.22;white-space:nowrap;}
    .wx-subline{display:flex;align-items:baseline;gap:7px;color:var(--wx-sub);font-size:20px;line-height:1.22;white-space:nowrap;}
    .wx-subline span+span:not([hidden])::before{content:"·";padding-right:7px;}
    .wx-subline span[hidden]+span::before{display:none;}
    .wx-stamp{font-size:17px;line-height:1.22;color:var(--wx-sub);font-weight:470;}
    .wx-metrics{display:grid;container:wxmetrics / inline-size;grid-template-columns:minmax(0,.92fr) minmax(0,1.08fr);grid-template-rows:repeat(3,25px);align-content:center;gap:3px 14px;min-width:0;}
    .wx-metric{display:flex;align-items:center;gap:6px;min-width:0;white-space:nowrap;line-height:1.15;font-size:20px;font-weight:630;}
    .wx-metric svg{width:21px;height:21px;flex:none;color:var(--wx-sub);}
    .wx-metric .wx-extra{color:var(--wx-sub);font-size:16px;font-weight:480;}
    .wx-metric .wx-extra:not(:empty)::before{content:"·";padding-right:5px;}
    .wx-metric,.wx-overview{font-family:system-ui,"Microsoft YaHei UI","PingFang SC",var(--guide-font);}
.stage.modern .arrival-notice {
  left:50%;right:auto;transform:translateX(-50%);width:max-content;max-width:70%;
  background:none;border:0;box-shadow:none;
}
.stage.modern[data-annual-state=ready] .arrival-notice {color:#163e60;text-shadow:0 1px 2px #fff;}
.stage.modern[data-annual-state=ready] .arrival-notice[data-zone=A] {color:#792f0e;}
.stage.modern .vehicle-list .vehicle-row.is-fresh .vehicle-time {background:none;box-shadow:none;}
.stage.modern :is(.zones,.departure-strip,.info-footer) {margin-inline:24px;min-width:0;}
.stage.modern .zones {grid-template-columns:repeat(2,minmax(0,1fr));column-gap:0;}
.stage.modern .zones::after {left:50%;pointer-events:none;}
.stage.modern .zone {padding-inline:0;}
.stage.modern .zone-empty {left:0;right:0;}
.stage.modern[data-annual-state=ready] :is(.zone-header,.vehicle-list,.zone-empty) {box-shadow:none;}
.stage.modern[data-annual-state=ready] .zone-b .zone-header {border-top-right-radius:0;}
.stage.modern[data-annual-state=ready] .zone-a .zone-header {border-top-left-radius:0;}
.stage.modern[data-annual-state=ready] .zone-b :is(.vehicle-list,.zone-empty) {border-bottom-right-radius:0;}
.stage.modern[data-annual-state=ready] .zone-a :is(.vehicle-list,.zone-empty) {border-bottom-left-radius:0;}
.stage .wx-metric .wx-grade {
  display:inline-flex; align-items:center; vertical-align:baseline; gap:5px;
  color:var(--grade-on-day); font-weight:700; font-variant-numeric:tabular-nums;
}
.stage.modern[data-tone=night] .wx-metric .wx-grade{color:var(--grade-on-night);}
.stage .wx-metric .wx-grade::before{
  content:"";width:9px;height:9px;border-radius:50%;background:var(--grade);
  box-shadow:0 0 0 1px currentColor; flex:none;
}

    .wx-metric[data-reading=pending],.wx-metric[data-reading=historical]{color:var(--wx-sub);font-size:17px;font-weight:550;}
    .wx-metric[data-reading=historical] .wx-extra{font-size:15px;}
    .wx-metric[data-field=wind] {grid-area:1/1;} .wx-metric[data-field=humidity] {grid-area:2/1;} .wx-metric[data-field=visibility] {grid-area:3/1;}
    .wx-metric[data-field=aqi] {grid-area:1/2;} .wx-metric[data-field=pm] {grid-area:2/2;} .wx-metric[data-field=uv] {grid-area:3/2;}
    /* Very wide temperature ranges can consume another 40–60px. Keep full labels/numbers at narrow metric widths. */
    @container wxmetrics (max-width:450px){
      .wx-metric{font-size:18px;gap:4px;}
      .wx-metric>svg:first-child{width:18px;height:18px;}
      .wx-metric .wx-extra{font-size:15px;}
      .wx-metric .wx-extra:not(:empty)::before{padding-right:3px;}
      .stage .wx-metric .wx-grade{gap:3px;}
    }
    @container wxmetrics (max-width:420px){
      .wx-metric{font-size:17px;}
      .wx-metric .wx-extra{font-size:14px;}
    }
    .stage .wx-metric.has-uv-art {height:32px;align-self:center;}
    .stage .wx-metric svg[data-uv-art]{display:block;margin:0 0 0 1px;width:32px;height:32px;min-width:32px;flex:0 0 32px;}

    /* Only the official-warning cell changes; ordinary care notices keep their layout. */
    .stage .weather-warning[data-official=true][data-level] {
      --signal:#69819b; --signal-night:#cedded; --signal-day:#34526b;
      --signal-ink:var(--signal-day); --signal-note:#46627b;
      position:relative; grid-template-columns:108px minmax(0,1fr); grid-template-rows:30px 54px;
      padding:0 24px; gap:1px 20px; align-content:center;
      background:var(--surface,#f5f6f7); color:var(--ink,#142238); border-color:var(--line,#e0e4e8);
    }
    .stage.modern[data-annual-state=ready] .weather-warning[data-official=true] {background:var(--annual-panel);}
    .stage[data-theme=original] .weather-warning[data-official=true][data-level] {background:transparent;color:#142238;border-color:#e0e4e8;}
    .stage .weather-warning[data-official=true][data-level=blue] {--signal:#3776f2;--signal-day:#105cb6;--signal-night:#87caff;}
    .stage .weather-warning[data-official=true][data-level=yellow] {--signal:#ffc400;--signal-day:#805900;--signal-night:#ffdf66;}
    .stage .weather-warning[data-official=true][data-level=orange] {--signal:#ff831e;--signal-day:#a74400;--signal-night:#ffb36d;}
    .stage .weather-warning[data-official=true][data-level=red] {--signal:#ed424c;--signal-day:#b51c31;--signal-night:#ff939a;}
    .stage.modern[data-tone=night] .weather-warning[data-official=true] {--signal-ink:var(--signal-night);--signal-note:#bcd5e9;}
    .stage .weather-warning[data-official=true]::before {content:"";position:absolute;left:0;top:50%;transform:translateY(-50%);width:4px;height:80px;background:var(--signal);border-radius:2px;}
    .stage .weather-warning[data-official=true] .weather-warning-icon,
    .stage .weather-warning[data-official=true] .weather-warning-icon img {width:108px;height:80px;object-fit:contain;color:var(--signal-ink);}
    .stage .weather-warning[data-official=true][data-level] .weather-warning-label {
      display:flex;align-items:center;gap:20px;font-size:26px;line-height:30px;color:var(--signal-ink);
    }
    .stage .weather-warning[data-official=true] .warning-update {padding-left:20px;border-left:1px solid var(--line,#a4b6c4);font-size:19px;line-height:20px;font-weight:550;color:var(--signal-note);}
    .stage .weather-warning[data-official=true] .weather-warning-text {display:grid;grid-template-rows:32px 22px;align-items:center;}
    .stage .weather-warning[data-official=true][data-level] .weather-warning-advisory {grid-row:1;line-height:32px;font-size:27px;font-weight:700;color:inherit;}
    .stage .weather-warning[data-official=true][data-level] .weather-warning-source {grid-row:2;line-height:22px;font-size:17px;font-weight:500;color:var(--signal-note);white-space:nowrap;}
    .stage .weather-warning[data-official=true] .weather-warning-source:only-child {grid-row:1/3;}
    /* Add a second reading column only when at least two signals are current.
       The footer height, the weather half and the bulletin stay unchanged. */
    .stage .weather-warning[data-official=true][data-multiple=true] {
      grid-template-columns:98px minmax(0,1fr) 248px;column-gap:16px;padding-inline:21px 16px;
    }
    .stage .weather-warning[data-official=true][data-multiple=true] .weather-warning-icon,
    .stage .weather-warning[data-official=true][data-multiple=true] .weather-warning-icon img {width:98px;height:76px;}
    .stage .weather-warning[data-official=true][data-level][data-multiple=true] .weather-warning-label {
      width:100%;justify-content:space-between;gap:10px;font-size:24px;
    }
    .warning-index {color:var(--signal-note);font-size:18px;line-height:24px;font-weight:650;font-variant-numeric:tabular-nums;}
    .stage .weather-warning[data-official=true][data-level][data-multiple=true] .weather-warning-advisory {font-size:22px;}
    .stage .weather-warning[data-official=true][data-level][data-multiple=true] .weather-warning-source {font-size:16px;}
    /* Use only the icon cell. The glossary is a sibling: original pixels,
       bilingual PNGs, issuer, advice, footer height and peers stay independent. */
    .stage .weather-warning[data-official=true][data-level] .weather-warning-icon[data-gloss] {
      width:104px;height:92px;grid-template-rows:74px 18px;grid-template-columns:104px;gap:0;
      justify-self:center;
    }
    .stage .weather-warning[data-official=true][data-level] .weather-warning-icon[data-gloss] > :is(img,svg) {
      width:100px!important;height:74px!important;object-fit:contain;grid-area:1/1;
    }
    .station-gloss {
      grid-area:2/1;display:grid;place-content:center;width:104px;height:18px;
      font:bold 14px/18px Arial,sans-serif;color:var(--signal-ink);letter-spacing:0;
      white-space:nowrap;text-shadow:none;font-variant:normal;
    }
    .station-gloss > span {display:block;transform:scaleX(var(--fit,1));transform-origin:center;}
    .weather-warning-icon[data-site-hint=standby] .station-gloss {color:var(--signal-note);}
    .weather-warning-icon[data-gloss] {align-self:center;}
    .stage .weather-warning[data-official=true] .weather-warning-icon[data-site-hint] + .weather-warning-label {gap:10px;}

    .weather-warning-icon[data-site-hint] + .weather-warning-label::after {
      content:"图为示意";font-size:16px;line-height:20px;font-weight:500;color:var(--signal-note);
    }
    .weather-warning-icon[data-site-hint] + .weather-warning-label .warning-index {order:1;}
    .station-cold-note {
      --cold-ink:#1e32cd;
      /* The smallest existing centered icon slot is 98 x 76; use its padding. */
      margin:-7px -5px;width:108px;height:90px;display:grid;grid-template-columns:60px 48px;
      grid-template-rows:61px 29px;overflow:hidden;border-radius:5px;
      background:var(--cold-ink);color:#fff;font:700 18px/1 var(--guide-font);
      white-space:nowrap;letter-spacing:0;text-align:center;text-shadow:none;
    }
    .station-cold-note>span {display:grid;place-items:center;}
    .station-cold-sign {background:#e3edff;overflow:hidden;}
    .station-cold-sign svg rect {fill:transparent;}
    .station-cold-sign svg path {stroke:var(--cold-ink);stroke-width:4.5;}
    .station-cold-name {font-weight:800;font-size:20px;line-height:24px;white-space:pre;}
    .station-cold-note>.station-cold-line {
      grid-column:1/3;grid-template-columns:30px 1fr;line-height:28px;border-top:1px solid #ffffffba;
    }
    .station-cold-line [lang=en] {
      width:100%;border-left:1px solid #ffffffba;font:bold 18px/28px Arial,sans-serif;letter-spacing:1px;
    }
    .weather-warning[data-level=red] .station-cold-note {--cold-ink:#bf1831;}
    .weather-warning[data-level=orange] .station-cold-note {--cold-ink:#ff8518;color:#15213b;}
    .weather-warning[data-level=yellow] .station-cold-note {--cold-ink:#ffda25;color:#142035;}
    .weather-warning:is([data-level=orange],[data-level=yellow]) .station-cold-sign {background:#fff6de;}
    .weather-warning:is([data-level=orange],[data-level=yellow]) .station-cold-sign svg path {stroke:#773911;}
    .weather-warning[data-level=red] .station-cold-sign {background:#fff0ee;}
    .station-cold-note[data-kind=fire] .station-cold-name {font-size:18px;line-height:19px;}
    .station-cold-note[data-kind=sleet] .station-cold-line {grid-template-columns:23px 1fr;font-size:16px;}
    .station-cold-note[data-kind=sleet] [lang=en] {font:bold 13px/13px Arial,sans-serif;white-space:pre;letter-spacing:0;}
    .station-cold-note[data-kind=fire] [lang=en] {font-size:14px;letter-spacing:-.3px;}
    .warning-peers[hidden] {display:none!important;}
    .warning-peers {
      display:flex;flex-direction:column;justify-content:center;grid-column:3;grid-row:1/3;
      min-width:0;padding-left:15px;border-left:1px solid var(--line,#c4d2dd);
      gap:3px;line-height:23px;font-size:17px;font-weight:700;color:inherit;white-space:nowrap;
    }
    .warning-peers small {font-size:15px;line-height:20px;font-weight:550;color:var(--signal-note);}
    .warning-peers .peer-zone {font-size:17px;line-height:21px;font-weight:600;}
    .warning-peers .peer-only {font-size:21px;line-height:26px;}
    .warning-peers [data-grade=blue] {--peer-day:#105cb6;--peer-night:#87caff;}
    .warning-peers [data-grade=yellow] {--peer-day:#805900;--peer-night:#ffdf66;}
    .warning-peers [data-grade=orange] {--peer-day:#a74400;--peer-night:#ffb36d;}
    .warning-peers [data-grade=red] {--peer-day:#b51c31;--peer-night:#ff939a;}
    .stage .warning-peers [data-grade] {color:var(--peer-day,var(--signal-note));}
    .stage.modern[data-tone=night] .warning-peers [data-grade] {color:var(--peer-night,var(--signal-note));}
`;
  const shell = document.createElement("div");
  shell.className = "viewport";
  shell.innerHTML = `
    <main class="stage" data-font-mode="standard">
      <header class="topbar"><div id="theme-left" class="theme-ornament" aria-hidden="true"></div><div id="theme-right" class="theme-ornament right" aria-hidden="true"></div>
        <time id="screen-clock" class="screen-clock"><span class="screen-clock-label">北京时间</span><span id="screen-clock-value" class="screen-clock-value">--:--</span><span id="screen-date" class="screen-date"></span><span id="screen-date-label" class="screen-date-label"></span></time>
        <div class="screen-heading"><div id="screen-title" class="screen-title"></div><span id="theme-badge" class="theme-badge" hidden></span><div id="screen-reminder" class="screen-reminder">屏显车辆已到场，请前往对应分区上车</div></div>
        <div id="arrival-notice" class="arrival-notice" aria-live="polite" hidden></div>
        <div id="connection" class="connection" data-state="connecting"><span class="connection-dot"></span><span id="connection-text">数据连接中</span></div>
      </header>
      <section id="arrival-focus" class="arrival-focus" data-zone="none" aria-live="polite" hidden>
        <div class="focus-body">
          <div class="focus-copy"><span id="focus-label" class="focus-label">车辆已到场</span><span id="focus-state" class="focus-state" hidden></span></div>
          <div id="focus-plate" class="focus-plate"></div>
          <div class="focus-direction"><span id="focus-direction-text" class="focus-direction-text"></span><span id="focus-arrow" class="focus-arrow"></span></div>
        </div>
        <div class="focus-zone-rail">
          <div id="focus-b-guide" class="focus-zone-guide focus-zone-guide-b"><span id="focus-b-title" class="focus-zone-guide-title">← B区 上车</span><span id="focus-b-meta" class="focus-zone-meta">1/1</span><div id="focus-b-progress-track" class="focus-zone-progress-track"><div id="focus-b-progress" class="focus-zone-progress"></div></div></div>
          <div id="focus-a-guide" class="focus-zone-guide focus-zone-guide-a"><span id="focus-a-title" class="focus-zone-guide-title">A区 上车 →</span><span id="focus-a-meta" class="focus-zone-meta">1/1</span><div id="focus-a-progress-track" class="focus-zone-progress-track"><div id="focus-a-progress" class="focus-zone-progress"></div></div></div>
        </div>
      </section>
      <section class="zones">
        <section class="zone zone-b" aria-label="B区上车车辆">
          <header class="zone-header"><div class="zone-sign" aria-hidden="true"><span class="zone-sign-arrow">←</span><span class="zone-letter">B区</span></div><div id="b-title" class="zone-title"></div><div id="b-meta" class="zone-meta">1/1</div><div id="b-progress-track" class="zone-progress-track"><div id="b-progress" class="zone-progress"></div></div></header>
          <ol id="b-list" class="vehicle-list"></ol>
          <div id="b-empty" class="zone-empty" hidden><span class="zone-empty-title">B区暂无可展示车辆</span><span class="zone-empty-note">请留意车牌信息更新</span></div>
        </section>
        <section class="zone zone-a" aria-label="A区上车车辆">
          <header class="zone-header"><div class="zone-sign" aria-hidden="true"><span class="zone-letter">A区</span></div><div id="a-title" class="zone-title"></div><span class="zone-direction-arrow" aria-hidden="true">→</span><div id="a-meta" class="zone-meta">1/1</div><div id="a-progress-track" class="zone-progress-track"><div id="a-progress" class="zone-progress"></div></div></header>
          <ol id="a-list" class="vehicle-list"></ol>
          <div id="a-empty" class="zone-empty" hidden><span class="zone-empty-title">A区暂无可展示车辆</span><span class="zone-empty-note">请留意车牌信息更新</span></div>
        </section>
      </section>
      <section class="departure-strip" aria-label="最近离场车辆"><div class="departure-heading"><span id="departure-meta">离场 1/1</span><div class="departure-progress-track"><div id="departure-progress" class="departure-progress"></div></div></div><div id="departure-strip" class="departure-items"></div></section>
      <footer class="info-footer">
        <section class="weather-panel" aria-label="芜湖天气与预警">
          <div class="weather-primary">
            <div class="wx-overview" id="weather-main"><div id="weather-icon" class="weather-icon"></div><div class="wx-temperature" id="weather-temp" hidden><span id="weather-value"></span><small>℃</small></div>
              <div class="wx-copy"><div id="weather-place" class="wx-place">芜湖 · 天气更新中</div><div class="wx-subline"><span id="weather-feels" hidden></span><span id="weather-range" hidden></span></div><div id="weather-cache" class="wx-stamp"></div></div>
            </div><div class="wx-metrics"><div class="wx-metric" data-field="wind" hidden><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9h13a3 3 0 10-3-3m-10 7h17a2 2 0 10-1-3M5 17h8a2 2 0 11-2 2"/></svg><span id="weather-wind-level" class=""></span><span id="weather-wind" class="wx-extra"></span></div><div class="wx-metric" data-field="pm" hidden><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 3.5c0 9-2 14.5-9.2 14.5-4.2 0-6.4-2.6-6.4-5.9C4.9 6.8 12.3 7 20.5 3.5Z"/><path d="M3 21c3-4.5 6.5-7.8 12.1-10.2"/></svg><span id="weather-pm"></span><span id="weather-pm-value" class="wx-extra"></span></div><div class="wx-metric" data-field="humidity" hidden><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5s-6.5 7.2-6.5 12a6.5 6.5 0 0013 0C18.5 9.7 12 2.5 12 2.5z"/></svg><span id="weather-humidity" class=""></span></div><div class="wx-metric" data-field="uv" hidden><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/></svg><span id="weather-uv" class=""></span><span id="weather-uv-value" class="wx-extra"></span></div><div class="wx-metric" data-field="aqi" hidden><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l2-5 3 9 3-7 2 3h4"/></svg><span id="weather-aqi"></span><span id="weather-aqi-value" class="wx-extra"></span></div><div class="wx-metric" data-field="visibility" hidden><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.4-6 10-6 10 6 10 6-3.4 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/></svg><span id="weather-visibility"></span></div></div>
          </div>
          <div class="weather-warning"><span id="weather-warning-icon" class="weather-warning-icon">ℹ️</span><span id="weather-warning-label" class="weather-warning-label">天气提醒</span><span id="weather-warning-text" class="weather-warning-text">天气信息正在更新</span><div id="warning-peers" class="warning-peers" hidden></div></div>
        </section>
        <section id="bulletin" class="bulletin" data-kind="reminder" aria-live="polite">
          <div class="bulletin-tag-wrap"><span id="bulletin-tag" class="bulletin-tag">乘车提示</span></div>
          <div class="bulletin-copy"><div id="bulletin-title" class="bulletin-title"></div><div id="bulletin-meta" class="bulletin-meta"></div></div>
          <div class="bulletin-progress-track"><div id="bulletin-progress" class="bulletin-progress" role="progressbar" aria-label="本条内容切换进度" aria-valuemin="0" aria-valuemax="100"></div></div>
        </section>
      </footer>
    </main>
  `;
  shadow.append(style, shell);
  document.documentElement.appendChild(host);

  const $ = (id) => shadow.getElementById(id);
  const refs = {
    stage: shadow.querySelector(".stage"),
    screenTitle: $("screen-title"),
    screenReminder: $("screen-reminder"),
    screenClock: $("screen-clock"),
    screenClockValue: $("screen-clock-value"),
    connection: $("connection"),
    connectionText: $("connection-text"),
    focus: $("arrival-focus"),
    focusLabel: $("focus-label"),
    arrivalNotice: $("arrival-notice"),
    focusState: $("focus-state"),
    focusPlate: $("focus-plate"),
    focusDirectionText: $("focus-direction-text"),
    focusArrow: $("focus-arrow"),
    focusBGuide: $("focus-b-guide"),
    focusAGuide: $("focus-a-guide"),
    focusBTitle: $("focus-b-title"),
    focusATitle: $("focus-a-title"),
    focusBMeta: $("focus-b-meta"),
    focusAMeta: $("focus-a-meta"),
    focusBProgressTrack: $("focus-b-progress-track"),
    focusAProgressTrack: $("focus-a-progress-track"),
    focusBProgress: $("focus-b-progress"),
    focusAProgress: $("focus-a-progress"),
    aTitle: $("a-title"),
    bTitle: $("b-title"),
    aMeta: $("a-meta"),
    bMeta: $("b-meta"),
    aProgress: $("a-progress"),
    bProgress: $("b-progress"),
    aProgressTrack: $("a-progress-track"),
    bProgressTrack: $("b-progress-track"),
    aEmpty: $("a-empty"),
    bEmpty: $("b-empty"),
    aList: $("a-list"),
    bList: $("b-list"),
    departures: $("departure-strip"),
    departureMeta: $("departure-meta"),
    departureProgress: $("departure-progress"),
    weatherIcon: $("weather-icon"),
    weatherTemperature: $("weather-temp"), weatherValue: $("weather-value"), weatherPlace: $("weather-place"),
    pmValue: $("weather-pm-value"), uvValue: $("weather-uv-value"),
    weatherAqi: $("weather-aqi"), aqiValue: $("weather-aqi-value"), weatherVisibility: $("weather-visibility"),
    weatherFeels: $("weather-feels"),
    weatherRange: $("weather-range"),
    weatherWind: $("weather-wind"),
    weatherWindLevel: $("weather-wind-level"),
    weatherPm: $("weather-pm"),
    weatherUv: $("weather-uv"),
    weatherHumidity: $("weather-humidity"),
    weatherWarningIcon: $("weather-warning-icon"),
    weatherWarningLabel: $("weather-warning-label"),
    weatherWarningText: $("weather-warning-text"),
    warningPeers: $("warning-peers"),
    weatherCache: $("weather-cache"),
    bulletin: $("bulletin"),
    bulletinTag: $("bulletin-tag"),
    bulletinTitle: $("bulletin-title"),
    bulletinMeta: $("bulletin-meta"),
    bulletinProgress: $("bulletin-progress"),
  };

  const zonePaging = {
    A: { pageIndex: 0, deadlineAt: 0, cycleVisits: [], readRecords: [], visibleRecords: [], pendingRecords: [], hadLive: false },
    B: { pageIndex: 0, deadlineAt: 0, cycleVisits: [], readRecords: [], visibleRecords: [], pendingRecords: [], hadLive: false },
  };
  const departurePaging = { pageIndex: 0, deadlineAt: 0 };
  const connectionState = { state: "connecting", changedAt: Date.now(), error: "" };
  let populationBaselineComplete = false;
  let populationSnapshotAt = 0;
  let populationSession = "";
  const warningRotation = B30Care.createWarningRotation();
  let displayedSignal = null;
  const focusQueue = [];
  const focusSeen = new Map();
  const recentArrivalLabels = new Map();
  const deferredArrivalFocus = new Map();
  const pendingVoiceStarts = new Map();
  const startedVoiceTokens = new Map();
  const finishedVoiceTokens = new Map();
  const cancelledVoicePlaybacks = new Map();
  const legacyHosts = new Set();
  let activeSnapshotReady = false;
  let settings = normalizeSettings(config.defaultSettings);
  let voiceEnabled = false;
  let voiceRounds = { A: 5, B: 0 };
  let voiceSettingsReady = false;
  let currentFocus = null;
  let focusTimerId = 0;
  let focusExitTimerId = 0;
  let tickTimerId = 0;
  let lastSweepSecond = 0;
  let bulletinPlan = null;
  let bulletinStartedAt = 0;
  let bulletinPageIndex = -1;
  let weatherWarningPlan = null;
  let weatherWarningStartedAt = 0;
  let weatherWarningPageIndex = -1;
  const PRESENTATION_KEY = "b30PresentationSettingsV191";
  const CARE_KEY = "b30PresentationCareStateV191";
  let presentationSettings = B30Calendar.normalize();
  let careScheduler = B30Care.createScheduler(),lastRenderedReminder=null;
  let careSavedSlot = -1, presentationRestored = false;
  let presentationKey = "";
  let latestWeather = {}, withheldObservation = null;
  let latestWeatherCached = false;
  let latestWeatherPayload = {};
  let weatherFactsKey = '', cityAirRenderKey = '', cityAirDelay = null;
  let independentCityAir = null, cityAirCached = false;
  const observedFields = {}, lastAppliedLog = new Map();
  let fieldsRevision = 0, fieldsOwnedByWorker = false;
  const fieldDescriptions = [
    ["pm25","pm25ObservedAt","pm25Cached",5000,"airObservedAt"],
    ["uvIndex","uvIndexObservedAt","uvIndexCached",50,"airObservedAt"],
    ["visibilityMeters","visibilityObservedAt","visibilityCached",1000000,"observedAt"]
  ];
  let destroyed = false;
  let suspended = false;
  const settingKeys = [SETTINGS_KEY, VOICE_SETTINGS_KEY, NOTICE_KEY, PRESENTATION_KEY, CARE_KEY];
  const settingVersions = new Map();
  let restoreSerial = 0, restoreTimer = 0, restoreDelay = 2400, restoresInFlight = 0;
  let visualSettingsReady = false, initialBulletin = null;
  const screenFaults = new Map();
  function reportScreen(stage, reason) {
    const now = displayNow();
    if (now - (screenFaults.get(reason) ?? -Infinity) < 60000) return;
    screenFaults.set(reason, now);
    try { globalThis.B30Diagnostic?.emit?.({ stage, source: "screen-display", reason }); }
    catch { /* Telemetry never gates the board. */ }
  }
  let departureRenderKey = "";

  // Reassigning HTMLElement.hidden can mutate the DOM even when its
  // boolean value is unchanged. These labels are visited on every frame.
  function setHidden(node, hidden) {
    if (node.hidden !== hidden) node.hidden = hidden;
  }

  function setText(node, text) {
    const next = String(text ?? "");
    if (node.textContent !== next) node.textContent = next;
  }

  // The track keeps fixed geometry. Per-tick width changes used to lay out
  // the entire board on every animation frame, including invisible rails.
  const paintedProgress=new WeakMap();
  function paintProgress(node,percent) {
    if(paintedProgress.get(node)===percent)return;
    paintedProgress.set(node,percent);
    node.style.transform='scaleX('+(percent/100).toFixed(5)+')';
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function cleanText(value, fallback, maxLength) {
    const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    return (text || fallback).slice(0, maxLength);
  }

  function normalizeSettings(value) {
    const source = value && typeof value === "object" ? value : {};
    const defaults = config.defaultSettings || {};
    const fontMode = ["standard", "compact", "large"].includes(source.fontMode) ? source.fontMode : (defaults.fontMode || "standard");
    return {
      enabled: source.enabled !== false,
      entryPageSeconds: clamp(Number(source.entryPageSeconds) || Number(defaults.entryPageSeconds) || 5, 2, 30),
      departurePageSeconds: clamp(Number(source.departurePageSeconds) || Number(defaults.departurePageSeconds) || 1.5, .5, 10),
      fontMode,
      mainTitle: cleanText(source.mainTitle === "芜湖站东广场负一层网约车上车区" ? "芜湖站东广场负一层网约车上车指引" : source.mainTitle, defaults.mainTitle || "芜湖站东广场负一层网约车上车指引", 40),
      aTitle: cleanText(["A区待上车车辆", "A区候车"].includes(source.aTitle) ? "A区上车" : source.aTitle, defaults.aTitle || "A区上车", 20),
      bTitle: cleanText(["B区待上车车辆", "B区候车"].includes(source.bTitle) ? "B区上车" : source.bTitle, defaults.bTitle || "B区上车", 20),
      mainAnnouncement: cleanText(!source.auxiliaryAnnouncement || source.auxiliaryAnnouncement === "文明乘车，有序出行" ? globalThis.B30BulletinLayout.migrateMain(source.mainAnnouncement) : source.mainAnnouncement, defaults.mainAnnouncement || "请核对车牌，前往对应分区上车", 80),
      auxiliaryAnnouncement: cleanText(source.auxiliaryAnnouncement, defaults.auxiliaryAnnouncement || "文明乘车，有序出行", 100),
    };
  }

  // Storage may be slow during Chrome startup. Keep displaying the live model,
  // but never write defaults or apply a late snapshot over a newer operator edit.
  function restoreSettings() {
    if (suspended || destroyed) return;
    const serial = ++restoreSerial, revisions = new Map(settingVersions);
    const untouched = key => settingVersions.get(key) === revisions.get(key);
    const active = () => !destroyed && !suspended && serial === restoreSerial;
    clearTimeout(restoreTimer);
    const retry = () => {
      if (!active()) return;
      reportScreen("screen-settings", "settings-read-delayed");
      if (!visualSettingsReady) applySettings(settings);
      clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(restoreSettings, restoreDelay);
      restoreDelay = Math.min(30000, restoreDelay * 2);
    };
    if (restoresInFlight >= 2) { retry(); return; }
    restoresInFlight++;
    let finished = false;
    const receive = stored => {
      if (finished) return;
      finished = true;
      restoresInFlight--;
      if (!active()) return;
      clearTimeout(restoreTimer);
      if (!stored || typeof stored !== "object") { retry(); return; }
      restoreDelay = 2400;
      if (untouched(PRESENTATION_KEY)) {
        presentationSettings = B30Calendar.normalize(stored[PRESENTATION_KEY]);
        presentationKey = "";
      }
      if (!presentationRestored) careScheduler = B30Care.createScheduler(stored[CARE_KEY]);
      presentationRestored = true;
      if (untouched(VOICE_SETTINGS_KEY)) applyVoiceSetting(stored[VOICE_SETTINGS_KEY]);
      if (untouched(SETTINGS_KEY)) {
        const parts = untouched(NOTICE_KEY)
          ? globalThis.B30BulletinLayout.splitNotice(stored[NOTICE_KEY])
          : [settings.mainAnnouncement, settings.auxiliaryAnnouncement];
        applySettings({
          ...(stored[SETTINGS_KEY] || {}),
          ...(parts[0] ? { mainAnnouncement: parts[0] } : {}),
          ...(parts[1] ? { auxiliaryAnnouncement: parts[1] } : {}),
        });
      }
      if (initialBulletin && bulletinPlan === initialBulletin) {
        updateBulletin({ kind: "reminder", title: settings.mainAnnouncement, meta: settings.auxiliaryAnnouncement });
      }
      initialBulletin = null;
    };
    restoreTimer = window.setTimeout(retry, 1500);
    try {
      if (!chrome.runtime?.id) { receive(null); return; }
      const work = chrome.storage.local.get(settingKeys, result => receive(chrome.runtime.lastError ? null : result));
      work?.catch?.(() => receive(null));
    } catch { receive(null); }
  }

  function updateScale() {
    const scale = Math.min(window.innerWidth / Number(config.width || 1920), window.innerHeight / Number(config.height || 1080));
    host.style.setProperty("--screen-scale", String(Math.max(.1, scale)));
    fitNewsBulletin();
  }

  function formatPlate(value) {
    const compact = String(value || "").replace(/[·•\s_-]/g, "").toUpperCase();
    if (compact.length < 3) return compact;
    return `${compact.slice(0, 2)}·${compact.slice(2)}`;
  }

  const clockFormat=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  function formatClock(timestamp, fallback = "--:--") {
    const value = Number(timestamp);
    if (!Number.isFinite(value)) {
      const match = String(timestamp || "").match(/(?:^|\D)((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?(?:\D|$)/);
      return match?.[1] || fallback;
    }
    return clockFormat.format(value);
  }

  let lastClockKey="";
  function renderClock() {
    const now = beijingNow();
    const key=[now===null?"-":Math.floor(now/60000),globalThis.B30BeijingClock?.status?.()?.status].join(":");
    if(key===lastClockKey){renderPresentation();return;}
    lastClockKey=key;
    const value = now === null ? "--:--" : formatClock(now);
    setText(refs.screenClockValue, value);
    refs.screenClock.setAttribute("aria-label", `北京时间 ${value}`);
    refs.screenClock.dataset.timeStatus = globalThis.B30BeijingClock?.status?.()?.status || "uncalibrated";
    refs.screenClock.title = now === null ? "联网时间尚未校准" : refs.screenClock.dataset.timeStatus === "holdover"
      ? "沿用最近联网校准时间，等待重新校准" : "根据联网校准时间显示";
    if (now === null) refs.screenClock.removeAttribute("datetime");
    else refs.screenClock.setAttribute("datetime", new Date(now).toISOString());
    renderPresentation();
  }

  function renderCalendarTags(c) {
    const label = $("screen-date-label"), key = [c.key,c.event,c.term,c.holiday].join("|");
    if (label.dataset.calendarKey === key) return;
    label.dataset.calendarKey = key;
    label.replaceChildren();
    const festival = c.event ? B30Calendar.labels[c.event] : c.holiday ? "国庆假期" : "";
    if (festival) {
      const tag = document.createElement("span"), icon = document.createElement("span"), name = document.createElement("span");
      tag.className = "festival-date-tag"; tag.dataset.event = c.event || "national";
      icon.className = "festival-date-icon"; icon.innerHTML = B30Themes.festivalIcon(c.event || "national");
      name.textContent = festival; tag.appendChild(icon); tag.appendChild(name); label.appendChild(tag);
    }
    if (c.term) {
      const tag = document.createElement("span"); tag.className = "solar-date-tag";
      tag.textContent = (festival ? " · " : "") + "今日节气：" + c.term; label.appendChild(tag);
    }
  }

  function renderPresentation(now = Date.now()) {
    if (destroyed || suspended || (visualSettingsReady && !settings.enabled)) return;
    try { renderPresentationFrame(now); }
    catch {
      // An optional artwork or weather failure must not stop car pagination.
      weatherFactsKey = cityAirRenderKey = presentationKey = "";
      reportScreen("screen-presentation", "presentation-render-failed");
    }
  }

  function currentCalendar(networkAt, now) {
    const c = B30Calendar.resolve(presentationSettings, networkAt ?? now);
    if (networkAt!==null) return c;
    // Only use the local clock for light/dark contrast during calibration.
    // Never show a holiday badge/art while the date itself is unconfirmed.
    return { ...c, key:"uncalibrated", event:"", holiday:"", term:"", label:"",
      valid:false, verified:false, hour:-1, solemn:true, themePreview:false,
      theme:c.mode==="original"?"original":"daily",actualTheme:"daily",dateText:"日期待校准" };
  }
  function renderPresentationFrame(now) {
    const networkAt = beijingNow();
    now = networkAt ?? now; // Existing theme/rotation housekeeping only.
    const c = currentCalendar(networkAt, now);
    setText($("screen-date"), networkAt === null ? "日期待校准" : c.dateText);
    if (networkAt !== null) renderCalendarTags(c);
    else { const label = $("screen-date-label"); if (label.firstChild) label.replaceChildren(); delete label.dataset.calendarKey; }
    const key = c.key + c.theme + c.tone;
    if (key !== presentationKey || globalThis.B30AnnualResources?.retryDue?.()) {
      presentationKey = key;
      const label = B30Themes.apply(refs.stage, c);
      const badge = $("theme-badge");
      badge.hidden = ["daily", "original"].includes(c.theme);
      setText(badge, label + (c.themePreview ? " · 主题预览" : ""));
      $("theme-left").innerHTML = B30Themes.decoration(c.theme);
      $("theme-right").innerHTML = B30Themes.decoration(c.theme);
      fitNewsBulletin();
    }
    // A protected date or a missing clock is temporary. Never write it back
    // as an operator change, and never unpin a saved theme on a solemn day.
    if (presentationRestored && networkAt!==null && presentationSettings.mode === "theme" &&
        !presentationSettings.pinned && (!presentationSettings.expiresAt || networkAt>=presentationSettings.expiresAt)) {
      presentationSettings = { ...presentationSettings, mode: "auto" };
      void chrome.storage.local.set({ [PRESENTATION_KEY]: presentationSettings })?.catch?.(()=>{});
    }
    const fresh = B30Care.freshness(networkAt === null ? {} : latestWeather, now, latestWeatherCached);
    renderWeatherFacts(fresh, networkAt);
    const withheld = !latestWeather.observedAt && withheldObservation && networkAt !== null
      ? B30Care.freshness({ observedAt: withheldObservation }, now, true) : null;
    setText(refs.weatherCache, withheld && !withheld.fresh ? withheld.label : fresh.label);
    const fetchedTitle = fresh.fetched && Number.isFinite(new Date(fresh.fetched).valueOf())
      ? "最近获取 " + formatClock(fresh.fetched) + "（北京时间，不等同资料时间）" : "获取时间未知";
    if(refs.weatherCache.title!==fetchedTitle)refs.weatherCache.title=fetchedTitle;
    const signal = warningRotation.read(networkAt, displayNow(), !document.hidden);
    if (signal) {
      if (signal !== displayedSignal) renderWeatherWarning(signal.row, signal);
    } else {
      const a=activeFor("A").length,b=activeFor("B").length;
      const reminder = careScheduler.next(networkAt === null ? {} : latestWeather, c, now, {a,busy:a+b>=10});
      if (reminder!==lastRenderedReminder) {renderWeatherWarning(reminder);lastRenderedReminder=reminder;}
      // This is only a rotation hint. Save at most once per two minutes,
      // not on every change of text; never delay a car or audio on this write.
      const slot = Math.floor(now / 120000);
      if (presentationRestored && careSavedSlot !== slot) {
        careSavedSlot = slot;
        try { void chrome.storage.local.set({ [CARE_KEY]: careScheduler.snapshot() })?.catch?.(()=>{}); }
        catch { /* Keep rotating in memory if extension storage is busy. */ }
      }
    }
  }

  function trimSeconds(value) {
    const numeric = Number(value);
    return Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(1).replace(/\.0$/, "");
  }

  function eventIdentity(candidate) {
    return String(candidate?.eventKey || candidate?.visitKey || candidate?.key || `${candidate?.plate || ""}|${candidate?.entryAt || candidate?.entryTime || ""}|${candidate?.areaNo || ""}`).slice(0, 220);
  }

  function arrivalLabelKey(candidate) {
    const plate = modelApi.normalizePlate(candidate?.plate);
    const zone = String(candidate?.zone || "").toUpperCase();
    const entryAt = recordEntryAt(candidate);
    if (!plate || !["A", "B"].includes(zone)) return "";
    return `${plate}|${zone}|${Number.isFinite(entryAt) ? entryAt : eventIdentity(candidate)}`;
  }

  function markRecentArrival(candidate, receivedAt = Date.now()) {
    const key = arrivalLabelKey(candidate);
    if (key && !recentArrivalLabels.has(key)) recentArrivalLabels.set(key, Number(receivedAt) + RECENT_ARRIVAL_LABEL_MS);
  }

  function isRecentArrival(candidate, now = Date.now()) {
    const key = arrivalLabelKey(candidate);
    const until = key ? Number(recentArrivalLabels.get(key)) : 0;
    return Boolean(until && now < until);
  }

  function pruneRecentArrivalLabels(now = Date.now()) {
    // Retain expired label deadlines as short-lived tombstones. A transient
    // list omission followed by the same trip must not restart its 35 seconds.
    for (const [key, until] of recentArrivalLabels) {
      if (now - until >= FOCUS_DEDUPE_MS) recentArrivalLabels.delete(key);
    }
  }

  function recordMatchesCandidate(record, candidate) {
    if (!record || !candidate) return false;
    if (formatPlate(record.plate) !== formatPlate(candidate.plate)) return false;
    const recordZone = String(record.zone || "").toUpperCase();
    const candidateZone = String(candidate.zone || "").toUpperCase();
    if (recordZone && candidateZone && recordZone !== candidateZone) return false;
    const recordTime = recordEntryAt(record);
    const candidateTime = recordEntryAt(candidate);
    if (Number.isFinite(recordTime) && Number.isFinite(candidateTime)) {
      return Math.abs(recordTime - candidateTime) < 1000;
    }
    const recordKeys = new Set([record.eventKey, record.visitKey, record.key, record.recordId].filter(Boolean).map(String));
    const candidateKeys = [candidate.eventKey, candidate.visitKey, candidate.key, candidate.recordId].filter(Boolean).map(String);
    // Missing entry times are not permission to cancel all visits of a plate.
    return candidateKeys.some((key) => recordKeys.has(key));
  }

  function recordEntryAt(record) {
    return Number(record?.entryAt ?? record?.entryTimestamp ?? record?.enteredAt) || Number(modelApi.parseTimestamp?.(record?.entryTime, Date.now())) || NaN;
  }

  function recordDepartureAt(record) {
    return Number(record?.departureAt ?? record?.departureTimestamp ?? record?.departedAt) || Number(modelApi.parseTimestamp?.(record?.departureTime, Date.now())) || NaN;
  }

  function isPublicVehicle(record) {
    const plate = modelApi.normalizePlate(record?.plate);
    return plate.startsWith("皖B") && modelApi.isValidPlate(plate);
  }

  // Materialize each projection only after a model write or expiry. Live
  // receipt-clock calculations, page turns and voice eligibility stay independent.
  let projection = {};
  const invalidateProjection = () => {projection={};};
  const copyRows = rows => rows.map(row=>({...row}));
  function activeFor(zone, options) {
    const order=options?.encounterOrder?"encounter":"operational";
    try {
      if(!projection[order]){
        const grouped=model.getActive(undefined,options);
        projection[order]={A:grouped.A.filter(isPublicVehicle),B:grouped.B.filter(isPublicVehicle)};
      }
      return projection[order][zone];
    } catch {return [];}
  }
  function recentDepartures() {
    try{return projection.departures ||= model.getRecentDepartures().filter(isPublicVehicle);}
    catch{return [];}
  }
  function voiceRows() {return projection.voiceRows ||= [...activeFor("A"),...activeFor("B")];}

  const layoutPaintCache = {A:null, B:null};
  let timingRevision = 0;
  function pageInfo(zone, now) {
    const encountered = activeFor(zone, { encounterOrder: true });
    const pager = zonePaging[zone];
    const durationMs = settings.entryPageSeconds * 1000;
    const memo=layoutPaintCache[zone];
    // A progress/age animation must not rebuild the full A/B visit ordering
    // ten times per second. Writes, calibration, page eligibility/deadline and
    // wall-clock transitions invalidate independently. Read real receipt timing
    // for the visible rows on every draw: 59.9→60 s still changes on that tick.
    const second=Math.floor(now/1000);
    if(memo && memo.members===encountered && memo.timingRevision===timingRevision
      && memo.second===second && memo.deadlineAt===pager.deadlineAt && memo.durationMs===durationMs
      && now<pager.deadlineAt){
      return memo.layout;
    }
    // Restrict identity resolution to the same plate. Model canonicalization
    // normally leaves one row per plate, avoiding the former quadratic scan.
    const byPlate = new Map();
    for (const record of encountered) {
      const key = record.plate;
      if (!byPlate.has(key)) byPlate.set(key, []);
      byPlate.get(key).push(record);
    }
    // Within a plate, prefer canonical ID; only an exact trip tuple may
    // promote an ID-less row. A second trip a fraction of a second later
    // must never inherit another trip's visible slot or already-read flag.
    const resolve = old => (byPlate.get(old.plate) || []).find(r => r.key === old.key
      || (r.entryAt === old.entryAt && !(r.recordId && old.recordId && r.recordId !== old.recordId)
        && !(r.areaNo && old.areaNo && r.areaNo !== old.areaNo)));
    const unique = records => [...new Map(records.filter(Boolean).map(r => [r.key, r])).values()];
    // Kept separately from page membership: an equal-time replay, a reordered
    // snapshot, or a tuple→ID promotion must not give a visit a new position.
    pager.pendingRecords = unique([...pager.pendingRecords.map(resolve), ...encountered]);
    const timings = new Map(pager.pendingRecords.map(r => [r, globalThis.B30EventClock?.publicArrival?.(r)]));
    const trusted = r => {
      const t = timings.get(r);
      return t?.calibrated === true && Number.isFinite(t.at) && t.at > 0;
    };
    // Sort the known slots by numeric first-receipt epoch. Unknown/estimated
    // times retain their encounter slots; neither vendor time nor age/HH:mm
    // text is a substitute. Stable sort preserves equal-time receipt order.
    const known = pager.pendingRecords.filter(trusted).sort((a, b) => timings.get(a).at - timings.get(b).at);
    let index = 0;
    const live = pager.pendingRecords.map(r => trusted(r) ? known[index++] : r);
    const totalPages = Math.max(1, Math.ceil(live.length / ZONE_PAGE_SIZE));
    // Track already-read visits, not padded slots. New arrivals join the real
    // vehicle queue; neither arrivals nor departures can create a synthetic page.
    pager.readRecords = unique((pager.readRecords || []).map(resolve));
    pager.visibleRecords = unique((pager.visibleRecords || []).map(resolve));
    const unread = () => {
      const read = new Set(pager.readRecords.map(r => r.key));
      return live.filter(record => !read.has(record.key));
    };
    if (!pager.deadlineAt || (!pager.hadLive && live.length)) pager.deadlineAt = now + durationMs;
    pager.hadLive = live.length > 0;
    if (now >= pager.deadlineAt) {
      let next = unread();
      if (!next.length) { pager.readRecords = []; next = live; pager.pageIndex = 0; }
      else pager.pageIndex = (pager.pageIndex + 1) % totalPages;
      pager.visibleRecords = next.slice(0, ZONE_PAGE_SIZE);
      pager.deadlineAt = now + durationMs; // One advance, even after a delayed browser tick.
    }
    if (totalPages === 1) {
      // A seven-car page receiving its eighth car remains one ordinary page.
      pager.visibleRecords = live;
    } else if (pager.visibleRecords.length < ZONE_PAGE_SIZE) {
      // Fill only from unread visits. A short final page has intentionally
      // blank rows, even if an entire earlier page disappeared during dwell.
      pager.visibleRecords = unique([...pager.visibleRecords, ...unread()]).slice(0, ZONE_PAGE_SIZE);
    }
    // Keep the currently reading page and its deadline, including on a new
    // arrival. Within that page, never put a later receipt above an earlier one.
    const onPage = new Set(pager.visibleRecords);
    pager.visibleRecords = live.filter(r => onPage.has(r));
    pager.readRecords = unique([...pager.readRecords, ...pager.visibleRecords]);
    // Page labels may shrink when a whole page disappears; the deadline never changes.
    pager.pageIndex = Math.min(pager.pageIndex, totalPages - 1);
    pager.cycleVisits = live.map(eventIdentity);
    const layout={items:live,visible:pager.visibleRecords,totalPages,pager,durationMs,liveCount:live.length};
    layoutPaintCache[zone]={members:encountered,timingRevision,second,deadlineAt:pager.deadlineAt,durationMs,layout};
    return {...layout,timings};
  }

  function createVehicleRows(container) {
    const rows = [];
    for (let index = 0; index < ZONE_PAGE_SIZE; index += 1) {
      const row = document.createElement("li");
      row.className = "vehicle-row empty";
      const plate = document.createElement("div");
      plate.className = "vehicle-plate";
      const time = document.createElement("div");
      time.className = "vehicle-time";
      const age = document.createElement("div");
      age.className = "arrival-age";
      const entry = document.createElement("div");
      entry.className = "entry-time";
      time.append(age, entry);
      row.append(plate, time);
      container.appendChild(row);
      rows.push({ row, plate, time, age, entry, rendered: false });
    }
    return rows;
  }

  const vehicleRows = {
    A: createVehicleRows(refs.aList),
    B: createVehicleRows(refs.bList),
  };

  function renderZone(zone, now = displayNow()) {
    const info = pageInfo(zone, now);
    const visible = info.visible;
    const rows = vehicleRows[zone];
    rows.forEach((nodes, index) => {
      const record = visible[index];
      const publicTiming = record && (info.timings?info.timings.get(record):globalThis.B30EventClock?.publicArrival?.(record));
      const entryAt = Number.isFinite(publicTiming?.at) ? publicTiming.at : NaN;
      const elapsedMs = Number.isFinite(publicTiming?.elapsedMs) ? Math.max(0, publicTiming.elapsedMs) : 0;
      // Display and age have ONE first-receipt origin. A live arrival stays
      // “刚刚到达” for its first complete minute; snapshot bootstrap is not a
      // new arrival and must not gain speech/focus eligibility from this UI.
      const freshArrival = Boolean(record && (record.timingVersion === 198
        ? record.timeBasis === "receipt" && elapsedMs < 60000
        : isRecentArrival(record, Date.now())));
      const ageMinutes = Math.max(1, Math.floor(elapsedMs / 60000));
      // Original wording is preserved. Never fall back to the box timestamp.
      const isCurrent = Boolean(record && currentFocus && recordMatchesCandidate(record, currentFocus.candidate));
      if(nodes.rendered && nodes.plateText===record?.plate && Object.is(nodes.entryAt,entryAt) &&
        nodes.freshArrival===freshArrival && nodes.ageMinutes===ageMinutes && nodes.isCurrent===isCurrent)return;
      nodes.rendered=true;nodes.plateText=record?.plate;nodes.entryAt=entryAt;
      nodes.freshArrival=freshArrival;nodes.ageMinutes=ageMinutes;nodes.isCurrent=isCurrent;
      nodes.row.className = "vehicle-row";
      nodes.plate.textContent = "";
      nodes.age.replaceChildren();
      nodes.entry.textContent = "";
      if (!record) {
        nodes.row.classList.add("empty");
        nodes.plate.className = "vehicle-plate";
        nodes.time.hidden = true;
        return;
      }
      nodes.plate.className = "vehicle-plate";
      nodes.time.hidden = false;
      nodes.plate.textContent = formatPlate(record.plate);
      if (freshArrival) {
        nodes.row.classList.add("is-fresh");
        nodes.age.textContent = "刚刚到达";
      } else {
        nodes.age.append(document.createTextNode("已到"));
        const strong = document.createElement("strong");
        strong.textContent = String(ageMinutes);
        nodes.age.append(strong, document.createTextNode("分钟"));
      }
      nodes.entry.textContent = `入场 ${Number.isFinite(entryAt) ? formatClock(entryAt) : "--:--"}`;
      if (isCurrent) nodes.row.classList.add("is-current");
    });
    const remainingSeconds = Math.max(1, Math.ceil(Math.max(0, info.pager.deadlineAt - now) / 1000));
    const showCountdown = info.totalPages > 1 || (info.items.length > 0 && info.liveCount === 0);
    const meta = showCountdown ? `${info.pager.pageIndex + 1}/${info.totalPages} · ${remainingSeconds}秒后换页` : "1/1";
    const progress = showCountdown ? clamp((info.durationMs - Math.max(0, info.pager.deadlineAt - now)) / info.durationMs, 0, 1) * 100 : 100;
    const empty = info.liveCount === 0;
    const readingPage = info.items.length > 0;
    setHidden(refs[`${zone.toLowerCase()}Empty`], !empty);
    setHidden(refs[`${zone.toLowerCase()}Meta`], empty && !readingPage);
    setHidden(refs[`${zone.toLowerCase()}ProgressTrack`], empty && !readingPage);
    setText(refs[`${zone.toLowerCase()}Meta`], meta);
    paintProgress(refs[`${zone.toLowerCase()}Progress`], progress);
    // A long spoken arrival may cover the normal zone header. Mirror its
    // current values in the focus rail without another pager or timer.
    setHidden(refs[`focus${zone}Meta`], empty && !readingPage);
    setHidden(refs[`focus${zone}ProgressTrack`], empty && !readingPage);
    setText(refs[`focus${zone}Meta`], meta);
    if(!refs.focus.hidden)paintProgress(refs[`focus${zone}Progress`], progress);
  }

  function renderDepartures(now = displayNow()) {
    const items = recentDepartures();
    const totalPages = Math.max(1, Math.ceil(items.length / DEPARTURE_PAGE_SIZE));
    departurePaging.pageIndex = clamp(departurePaging.pageIndex, 0, totalPages - 1);
    const durationMs = settings.departurePageSeconds * 1000;
    if (!departurePaging.deadlineAt) departurePaging.deadlineAt = now + durationMs;
    if (totalPages > 1 && now >= departurePaging.deadlineAt) {
      departurePaging.pageIndex = (departurePaging.pageIndex + 1) % totalPages;
      departurePaging.deadlineAt = now + durationMs;
    } else if (totalPages <= 1 && now >= departurePaging.deadlineAt) {
      departurePaging.deadlineAt = now + durationMs;
    }
    setText(refs.departureMeta, totalPages > 1
      ? `离场 ${departurePaging.pageIndex + 1}/${totalPages} · ${trimSeconds(settings.departurePageSeconds)}秒`
      : "最近离场 · 1/1");
    const progress = totalPages > 1 ? clamp((durationMs - Math.max(0, departurePaging.deadlineAt - now)) / durationMs, 0, 1) * 100 : 100;
    paintProgress(refs.departureProgress, progress);
    // One projection survives only until the next vehicle change. Keep
    // progress live without serialising the same departure rows every 100 ms.
    const second = Math.floor(now/1000);
    if (items === projection.departures && projection.paintedPage === departurePaging.pageIndex
        && projection.paintedSecond === second && projection.paintedRevision === timingRevision) return;
    projection.paintedPage = departurePaging.pageIndex;
    projection.paintedSecond = second;
    projection.paintedRevision = timingRevision;
    const visible = items.slice(departurePaging.pageIndex * DEPARTURE_PAGE_SIZE, (departurePaging.pageIndex + 1) * DEPARTURE_PAGE_SIZE);
    const nextKey = JSON.stringify(visible.map((record) => [eventIdentity(record), record.plate, recordDepartureAt(record), record.departureTime]));
    if (nextKey === departureRenderKey) return;
    departureRenderKey = nextKey;
    refs.departures.replaceChildren();
    if (!visible.length) {
      const empty = document.createElement("div");
      empty.className = "departure-empty";
      empty.textContent = "暂无最近离场车辆";
      refs.departures.appendChild(empty);
      return;
    }
    visible.forEach((record) => {
      const item = document.createElement("div");
      item.className = "departure-item";
      const plate = document.createElement("strong");
      plate.textContent = formatPlate(record.plate);
      item.append(plate, document.createTextNode(`${formatClock(recordDepartureAt(record) || record.departureTime)} 离场`));
      refs.departures.appendChild(item);
    });
  }

  let lastVoicePopulationSignature = "";
  let lastVoicePopulationAt = 0;
  let lastVoiceMemberSignature = "";
  function voicePopulation() {
    const connected = connectionState.transportConnected === true && connectionState.state === "connected";
    const businessValid = connectionState.businessState === "valid";
    return { active: voiceRows(), pageSize: ZONE_PAGE_SIZE, at: Date.now(),
      complete: populationBaselineComplete && Boolean(populationSession) && populationSession === connectionState.session,
      connected, businessValid, session: connectionState.session || "", snapshotAt: populationSnapshotAt,
      lastValidAt: Number(connectionState.lastValidAt) || 0, lastFrameAt: Number(connectionState.lastFrameAt) || 0,
      lastChunkAt: Number(connectionState.lastChunkAt) || 0 };
  }
  function publishVoicePopulation() {
    const population = voicePopulation();
    const signature = JSON.stringify([population.complete,
      population.connected, population.businessValid, population.session, population.snapshotAt]);
    const members=projection.signature ??= JSON.stringify(population.active.map(eventIdentity).sort());
    if (signature === lastVoicePopulationSignature && members===lastVoiceMemberSignature && population.at >= lastVoicePopulationAt && population.at - lastVoicePopulationAt < 15000) return;
    lastVoiceMemberSignature=members;
    lastVoicePopulationSignature = signature;
    lastVoicePopulationAt = population.at;
    try {
      chrome.runtime.sendMessage({ type: "B30_VOICE_POPULATION", population }, () => { void chrome.runtime.lastError; });
    } catch { /* Periodic heartbeat and arrival transport retry independently. */ }
  }

  function renderAll(now = displayNow()) {
    if (!settings.enabled || destroyed) return;
    pruneRecentArrivalLabels();
    renderZone("B", now);
    renderZone("A", now);
    renderDepartures(now);
    publishVoicePopulation();
  }

  function resetDeparturePager(now = displayNow()) {
    departurePaging.pageIndex = 0;
    departurePaging.deadlineAt = now + settings.departurePageSeconds * 1000;
  }

  function pruneFocusSeen(now = Date.now()) {
    for (const [key, seenAt] of focusSeen) {
      if (now - seenAt >= FOCUS_DEDUPE_MS) focusSeen.delete(key);
    }
    for (const stateMap of [startedVoiceTokens, finishedVoiceTokens, cancelledVoicePlaybacks]) {
      for (const [key, seenAt] of stateMap) {
        if (now - seenAt >= FOCUS_DEDUPE_MS) stateMap.delete(key);
      }
    }
  }

  function voiceToken(candidate) {
    const playbackId = String(candidate?.playbackId || "").trim().slice(0, 180);
    const round = Math.max(1, Math.floor(Number(candidate?.round) || 1));
    if (playbackId) return `${playbackId}|${round}`;
    const identity = eventIdentity(candidate);
    return identity ? `legacy:${identity}|${round}` : "";
  }

  function hasActiveVisit(candidate) {
    if (!isPublicVehicle(candidate)) return false;
    const zone = String(candidate?.zone || "").toUpperCase();
    if (!zone) return false;
    const items = activeFor(zone);
    return items.some((record) => recordMatchesCandidate(record, candidate));
  }

  function clearFocusTimer() {
    if (focusTimerId) window.clearTimeout(focusTimerId);
    focusTimerId = 0;
  }

  // If a worker disappeared between "started" and "ended", a voice banner
  // could remain for the entire visit. Elapsed time alone proves nothing:
  // dismiss only that banner and only on a positive, read-only idle reply.
  function checkStrandedFocus(item, attempt = 1) {
    if (destroyed || suspended || currentFocus !== item || focusExitTimerId) return;
    focusTimerId = attempt < 4 ? window.setTimeout(() => checkStrandedFocus(item, attempt+1), 30000) : 0;
    const queriedAt = displayNow();
    try {
      const probe = chrome.runtime.sendMessage({ type: "B30_SCREEN_FOCUS_CHECK" }, response => {
        if (chrome.runtime.lastError || !response?.ok || response.idle !== true ||
            currentFocus !== item || focusExitTimerId || destroyed || suspended || displayNow()-queriedAt>5000) return;
        reportScreen("screen-focus", "ended-message-missing-player-idle");
        completeCurrentFocus({ animateVoiceExit: true, markFinished: true });
      });
      probe?.catch?.(()=>{});
    } catch { /* An unreachable player is not an idle player. */ }
  }

  function clearFocusExitTimer() {
    if (focusExitTimerId) window.clearTimeout(focusExitTimerId);
    focusExitTimerId = 0;
  }

  function clearPendingVoiceStart(token, markFinished = false) {
    const pending = pendingVoiceStarts.get(token);
    if (pending) window.clearTimeout(pending.timer);
    pendingVoiceStarts.delete(token);
    if (markFinished && token) finishedVoiceTokens.set(token, Date.now());
  }

  function setIdleFocus() {
    currentFocus = null;
    refs.focus.hidden = true;
    refs.arrivalNotice.hidden = true;
    refs.stage.dataset.focusMode = "idle";
    refs.focus.dataset.zone = "none";
    refs.focus.dataset.phase = "idle";
    refs.focus.dataset.mode = "idle";
    refs.focusLabel.textContent = "车辆已到场";
    refs.focusState.textContent = "";
    refs.focusState.hidden = true;
    refs.focusPlate.textContent = "";
    refs.focusPlate.style.removeProperty("font-size");
    refs.focusDirectionText.textContent = "";
    refs.focusDirectionText.style.removeProperty("white-space");
    refs.focusArrow.textContent = "";
    renderAll();
  }

  function completeCurrentFocus({ animateVoiceExit = false, markFinished = false } = {}) {
    if (!currentFocus) return;
    const finishing = currentFocus;
    clearFocusTimer();
    clearFocusExitTimer();
    if (markFinished && finishing.voiceToken) finishedVoiceTokens.set(finishing.voiceToken, Date.now());
    if (animateVoiceExit && finishing.voice) {
      refs.focus.dataset.phase = "leaving";
      focusExitTimerId = window.setTimeout(() => {
        focusExitTimerId = 0;
        if (currentFocus !== finishing) return;
        currentFocus = null;
        showNextFocus();
      }, VOICE_FOCUS_EXIT_MS);
      return;
    }
    currentFocus = null;
    showNextFocus();
  }

  function showNextFocus() {
    clearFocusTimer();
    clearFocusExitTimer();
    while (focusQueue.length) {
      const next = focusQueue.shift();
      if (next.voice && (finishedVoiceTokens.has(next.voiceToken) || cancelledVoicePlaybacks.has(next.playbackId))) continue;
      if (!hasActiveVisit(next.candidate)) continue;
      if (!next.voice && Date.now() >= next.enqueuedAt + RECENT_ARRIVAL_LABEL_MS) continue;
      currentFocus = next;
      const zone = String(next.candidate.zone || "").toUpperCase();
      // Arrival is a quiet, compact note under the station title. Only the
      // real audio lifecycle may reveal the large shared voice banner.
      refs.stage.dataset.focusMode = next.voice ? "voice" : "arrival";
      refs.focus.hidden = !next.voice;
      refs.arrivalNotice.hidden = next.voice;
      refs.arrivalNotice.dataset.zone = zone;
      refs.arrivalNotice.textContent = zone === "B"
        ? `← B区 · ${formatPlate(next.candidate.plate)} · 刚刚到达`
        : `刚刚到达 · ${formatPlate(next.candidate.plate)} · A区 →`;
      refs.focus.dataset.zone = zone;
      refs.focus.dataset.phase = "active";
      refs.focus.dataset.mode = next.voice ? "voice" : "arrival";
      refs.focusLabel.textContent = "车辆已到场";
      refs.focusState.hidden = false;
      const round = Math.max(1, Math.floor(Number(next.candidate.round) || 1));
      const total = Math.min(10, Math.floor(Number(next.candidate.repeatCount) || 0));
      refs.focusState.textContent = next.voice
        ? (total >= round ? `正在播报 ${round}/${total}遍` : "正在播报") : "车辆已到达";
      refs.focusPlate.textContent = formatPlate(next.candidate.plate);
      refs.focusPlate.style.removeProperty("font-size");
      refs.focusDirectionText.textContent = `请前往\n${zone}区上车`;
      refs.focusDirectionText.style.whiteSpace = "pre-line";
      refs.focusArrow.textContent = zone === "B" ? "←" : "→";
      if (next.voice) {
        focusTimerId = window.setTimeout(() => checkStrandedFocus(next), 30000);
      } else {
        focusTimerId = window.setTimeout(() => {
          focusTimerId = 0;
          if (currentFocus !== next) return;
          currentFocus = null;
          showNextFocus();
        }, FOCUS_DURATION_MS);
      }
      renderAll();
      return;
    }
    setIdleFocus();
  }

  function queueFocus(candidate, { voice = false, priority = false, token = "" } = {}) {
    if (!settings.enabled || !isPublicVehicle(candidate) || !["A", "B"].includes(String(candidate.zone || "").toUpperCase())) return;
    const resolvedToken = voice ? (token || voiceToken(candidate)) : "";
    const playbackId = voice ? String(candidate.playbackId || "").trim().slice(0, 180) : "";
    if (voice && (!resolvedToken || finishedVoiceTokens.has(resolvedToken) || cancelledVoicePlaybacks.has(playbackId))) return;
    const key = voice ? `voice:${resolvedToken}` : `arrival:${eventIdentity(candidate)}`;
    if (currentFocus?.key === key) return;
    if (focusQueue.some((item) => item.key === key)) return;
    if (voice) {
      for (let i = focusQueue.length - 1; i >= 0; i--) {
        if (!focusQueue[i].voice && recordMatchesCandidate(focusQueue[i].candidate, candidate)) focusQueue.splice(i, 1);
      }
    }
    const item = { key, candidate: { ...candidate }, voice, voiceToken: resolvedToken, playbackId, enqueuedAt: Date.now() };
    if (priority && currentFocus) {
      const interrupted = currentFocus;
      clearFocusTimer();
      clearFocusExitTimer();
      currentFocus = null;
      if (!interrupted.voice && !recordMatchesCandidate(interrupted.candidate, candidate)) focusQueue.unshift(interrupted);
      if (interrupted.voice && interrupted.voiceToken) finishedVoiceTokens.set(interrupted.voiceToken, Date.now());
    }
    if (priority) focusQueue.unshift(item);
    else focusQueue.push(item);
    if (!currentFocus) showNextFocus();
  }

  function scheduleArrivalFocus(candidate, fresh) {
    if (!fresh || !isPublicVehicle(candidate)) return;
    const key = eventIdentity(candidate);
    pruneFocusSeen();
    if (!key || focusSeen.has(key)) return;
    focusSeen.set(key, Date.now());
    const zone = String(candidate.zone || "").toUpperCase();
    // Retain the row badge and compact arrival note while synthesis is pending.
    // Only actual audio-start reveals the large voice-held banner.
    if (!voiceSettingsReady) {
      deferredArrivalFocus.set(key, { ...candidate, zone });
      return;
    }
    queueFocus(candidate);
  }

  function focusCandidateMatches(focusCandidate, candidate) {
    const identity = eventIdentity(candidate);
    if (identity && eventIdentity(focusCandidate) === identity) return true;
    return recordMatchesCandidate(focusCandidate, candidate);
  }

  function cancelCandidateFocus(candidate) {
    const matches = (item) => focusCandidateMatches(item.candidate, candidate);
    for (let index = focusQueue.length - 1; index >= 0; index -= 1) {
      if (!matches(focusQueue[index])) continue;
      if (focusQueue[index].voiceToken) finishedVoiceTokens.set(focusQueue[index].voiceToken, Date.now());
      focusQueue.splice(index, 1);
    }
    for (const [key, deferred] of deferredArrivalFocus) {
      if (focusCandidateMatches(deferred, candidate)) deferredArrivalFocus.delete(key);
    }
    for (const [token, pending] of pendingVoiceStarts) {
      if (!focusCandidateMatches(pending.candidate, candidate)) continue;
      clearPendingVoiceStart(token, true);
    }
    if (currentFocus && matches(currentFocus)) {
      if (currentFocus.voiceToken) finishedVoiceTokens.set(currentFocus.voiceToken, Date.now());
      clearFocusTimer();
      clearFocusExitTimer();
      currentFocus = null;
      showNextFocus();
    }
  }

  function reconcileFocusVisits() {
    // Model acceptance is authoritative. An old departure for a plate may be
    // recorded in history while a newer visit of that plate remains active.
    for (const item of [...focusQueue]) {
      if (!hasActiveVisit(item.candidate)) cancelCandidateFocus(item.candidate);
    }
    for (const candidate of [...deferredArrivalFocus.values()]) {
      if (!hasActiveVisit(candidate)) cancelCandidateFocus(candidate);
    }
    for (const pending of [...pendingVoiceStarts.values()]) {
      if (!hasActiveVisit(pending.candidate)) cancelCandidateFocus(pending.candidate);
    }
    if (currentFocus && !hasActiveVisit(currentFocus.candidate)) {
      completeCurrentFocus({ markFinished: true });
    }
  }

  function applyVoiceSetting(value) {
    voiceEnabled = value?.enabled === true;
    const count = (value, fallback) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value))
      ? clamp(Math.round(Number(value)), 0, 10) : fallback;
    voiceRounds = { A: count(value?.repeatCountA, count(value?.repeatCount, 5)), B: count(value?.repeatCountB, 0) };
    voiceSettingsReady = true;
    const muted = (candidate) => !voiceEnabled || !voiceRounds[String(candidate?.zone || "A").toUpperCase()];
    const cancel = [...focusQueue.filter(item => item.voice && muted(item.candidate)).map(item => item.candidate),
      ...[...pendingVoiceStarts.values()].filter(item => muted(item.candidate)).map(item => item.candidate)];
    if (currentFocus?.voice && muted(currentFocus.candidate)) cancel.push(currentFocus.candidate);
    cancel.forEach(cancelCandidateFocus);
    const deferred = [...deferredArrivalFocus.values()];
    deferredArrivalFocus.clear();
    deferred.forEach((candidate) => queueFocus(candidate));
  }

  function removeQueuedVoiceEvents(event, token, { markFinished = true, entirePlayback = false } = {}) {
    const playbackId = String(event?.playbackId || "").trim().slice(0, 180);
    for (let index = focusQueue.length - 1; index >= 0; index -= 1) {
      const item = focusQueue[index];
      const matches = item.voice && (
        (token && item.voiceToken === token)
        || (entirePlayback && playbackId && item.playbackId === playbackId)
      );
      if (!matches) continue;
      if (markFinished && item.voiceToken) finishedVoiceTokens.set(item.voiceToken, Date.now());
      focusQueue.splice(index, 1);
    }
  }

  function startVoiceFocus(event, token) {
    pendingVoiceStarts.delete(token);
    if (destroyed || finishedVoiceTokens.has(token)) return;
    const zone = String(event?.zone || "A").toUpperCase();
    if (voiceSettingsReady && (!voiceEnabled || !voiceRounds[zone])) return;
    const playbackId = String(event?.playbackId || "").trim().slice(0, 180);
    if (playbackId && cancelledVoicePlaybacks.has(playbackId)) return;
    if (!hasActiveVisit(event)) {
      finishedVoiceTokens.set(token, Date.now());
      return;
    }
    queueFocus({ ...event, zone }, { voice: true, priority: true, token });
  }

  function applySettings(next) {
    visualSettingsReady = true;
    const previousSettings = settings;
    settings = normalizeSettings(next);
    refs.stage.dataset.fontMode = settings.fontMode;
    refs.screenTitle.textContent = settings.mainTitle;
    const titleShift = settings.fontMode === "large" ? 2 : settings.fontMode === "compact" ? -3 : 0;
    const mainTitleSize = settings.mainTitle.length <= 24
      ? 47
      : settings.mainTitle.length <= 30
        ? 40
        : 30;
    refs.screenTitle.style.fontSize = `${mainTitleSize + titleShift}px`;
    for (const zone of ["A", "B"]) {
      const title = settings[`${zone.toLowerCase()}Title`].replace(new RegExp(`^${zone}\\s*区?\\s*`, "i"), "");
      const size = title.length <= 3 ? 40 : title.length <= 6 ? 31 : title.length <= 10 ? 24 : title.length <= 14 ? 20 : 17;
      refs[`${zone.toLowerCase()}Title`].textContent = title;
      refs[`${zone.toLowerCase()}Title`].style.fontSize = `${size + titleShift}px`;
      const guide = refs[`focus${zone}Title`];
      const guideTitle = `${zone}区${title ? ` ${title}` : ""}`;
      guide.textContent = zone === "B" ? `← ${guideTitle}` : `${guideTitle} →`;
      const guideSize = title.length <= 3 ? 36 : title.length <= 6 ? 31 : title.length <= 10 ? 24 : title.length <= 14 ? 20 : 17;
      guide.style.fontSize = `${guideSize}px`;
    }
    host.hidden = !settings.enabled;
    if (host.hidden) {
      presentationKey="";
      globalThis.B30AnnualResources?.release?.();
      renderWeatherFacts(B30Care.freshness(latestWeather,beijingNow(),latestWeatherCached),beijingNow());
    }
    if (settings.enabled) fitNewsBulletin();
    for (const legacy of legacyHosts) legacy.style.setProperty("display", "none", "important");
    const restarting = !previousSettings.enabled && settings.enabled;
    if (restarting || previousSettings.entryPageSeconds !== settings.entryPageSeconds) {
      zonePaging.A.deadlineAt = displayNow() + settings.entryPageSeconds * 1000;
      zonePaging.B.deadlineAt = displayNow() + settings.entryPageSeconds * 1000;
    }
    if (restarting || previousSettings.departurePageSeconds !== settings.departurePageSeconds) {
      departurePaging.deadlineAt = displayNow() + settings.departurePageSeconds * 1000;
    }
    if (settings.enabled) {
      renderClock();
      startTicking();
      if (!currentFocus) setIdleFocus();
      renderAll();
    } else {
      stopTicking();
      clearFocusTimer();
      clearFocusExitTimer();
      for (const token of [...pendingVoiceStarts.keys()]) clearPendingVoiceStart(token, true);
      focusQueue.length = 0;
      currentFocus = null;
      refs.focus.hidden = true;
      refs.arrivalNotice.hidden = true;
      refs.stage.dataset.focusMode = "idle";
    }
  }

  function renderConnection(now = Date.now()) {
    let visualState = "connected";
    let text = "数据已连接";
    if (connectionState.state !== "connected") {
      const serious = ["disconnected", "reconnecting", "offline", "error", "degraded"].includes(connectionState.state)
        && now - connectionState.changedAt >= STATUS_ALERT_DELAY_MS;
      visualState = serious ? "error" : "connecting";
      text = connectionState.state === "degraded"
        ? (serious ? "数据更新异常" : "数据校验中")
        : (serious ? "数据连接异常" : "数据连接恢复中");
    }
    if (refs.connection.dataset.state !== visualState) refs.connection.dataset.state = visualState;
    setText(refs.connectionText, text);
  }

  function tick() {
    if (!settings.enabled || destroyed) return;
    const wall = Date.now(),now=displayNow();
    const second = Math.floor(now / 1000);
    if (second !== lastSweepSecond) {
      lastSweepSecond = second;
      // Vehicle animation remains on the original tick. Date, weather validity
      // and passenger guidance need only one pass per second plus event updates.
      renderClock();
      try {
        const result = model.sweep(wall);
        if (result?.changed || (Array.isArray(result) && result.length)) invalidateProjection();
        reconcileFocusVisits();
        if (result?.changed || (Array.isArray(result) && result.length)) publishVoicePopulation();
      } catch { /* The next SSE snapshot remains authoritative. */ }
    }
    renderZone("B", now);
    renderZone("A", now);
    renderDepartures(now);
    renderConnection(wall);
    if (wall-lastVoicePopulationAt>=15000 || wall<lastVoicePopulationAt) publishVoicePopulation();
    if (displayedSignal && !document.hidden) {
      const trusted = beijingNow();
      if (now >= displayedSignal.nextAt || trusted === null || trusted >= displayedSignal.expiresAt) renderPresentation();
    }
    renderBulletinPage(now);
    renderWeatherWarningPage(now);
  }

  function startTicking() {
    if (tickTimerId || destroyed || suspended) return;
    tickTimerId = window.setInterval(tick, TICK_MS);
  }

  function stopTicking() {
    if (tickTimerId) window.clearInterval(tickTimerId);
    tickTimerId = 0;
  }

  function handleSnapshot(snapshot = {}) {
    const now = Number(snapshot.receivedAt) || Date.now();
    const hasActiveList = snapshot.hasActiveList === true
      || (snapshot.hasActiveList !== false && (Array.isArray(snapshot.active) || Array.isArray(snapshot.inList)));
    const hasDepartureList = snapshot.hasDepartureList === true
      || (snapshot.hasDepartureList !== false && (Array.isArray(snapshot.departures) || Array.isArray(snapshot.outList)));
    // Out-list-only frames are deltas, not a replacement for a good roster.
    if ((hasActiveList && snapshot.activeComplete !== true) || snapshot.businessValid === false ||
        (!hasActiveList && !hasDepartureList)) populationBaselineComplete = false;
    const active = Array.isArray(snapshot.active) ? snapshot.active : (Array.isArray(snapshot.inList) ? snapshot.inList : []);
    const departures = Array.isArray(snapshot.departures) ? snapshot.departures : (Array.isArray(snapshot.outList) ? snapshot.outList : []);
    const previousA = activeFor("A");
    const previousB = activeFor("B");
    const beforeDepartureCount = recentDepartures().length;
    let snapshotResult = null;
    if (hasActiveList || hasDepartureList) invalidateProjection();
    try {
      if (hasActiveList) {
        snapshotResult = model.init({ ...snapshot, active, departures: hasDepartureList ? departures : [], hasActiveList, hasDepartureList }, now);
      } else if (hasDepartureList) {
        for (const departure of departures) model.depart(departure, now);
      } else {
        return;
      }
    } catch {
      populationBaselineComplete=false;
      return {activeComplete:false,businessValid:false,reason:"screen-model-error"};
    }
    if (hasActiveList) {
      populationBaselineComplete = snapshot.activeComplete === true && snapshot.businessValid !== false
        && snapshotResult?.activeComplete !== false;
      populationSession = String(snapshot.session || connectionState.session || "");
      if (populationBaselineComplete) populationSnapshotAt = now;
      const currentA = activeFor("A");
      const currentB = activeFor("B");
      for (const previous of previousA) {
        if (!currentA.some((record) => recordMatchesCandidate(record, previous))) cancelCandidateFocus(previous);
      }
      for (const previous of previousB) {
        if (!currentB.some((record) => recordMatchesCandidate(record, previous))) cancelCandidateFocus(previous);
      }
      const previous = [...previousA, ...previousB];
      const current = [...currentA, ...currentB];
      if (activeSnapshotReady) {
        for (const record of current) {
          const age = now - recordEntryAt(record);
          if (record.timingVersion !== 198 && !previous.some(old => recordMatchesCandidate(record, old)) && age >= 0 && age < 60000) {
            // Visual-only arrival notification. Speech remains owned by the
            // existing SSE/voice transport and actual audio lifecycle events.
            markRecentArrival(record, now);
            scheduleArrivalFocus(record, true);
          }
        }
      } else {
        // Bootstrap/reconnect rows establish a baseline, not a new-arrival queue.
        // Remember them so a transient list omission cannot replay a reminder.
        pruneFocusSeen();
        current.forEach(record => {
          focusSeen.set(eventIdentity(record), now);
          const key = arrivalLabelKey(record);
          if (record.timingVersion !== 198 && key && !recentArrivalLabels.has(key)) recentArrivalLabels.set(key, now);
        });
      }
      activeSnapshotReady = true;
    }
    reconcileFocusVisits();
    if (beforeDepartureCount !== recentDepartures().length) resetDeparturePager();
    renderAll();
    return snapshotResult;
  }

  function handleClosure(candidate) {
    let result;
    try { invalidateProjection(); result = model.correctClosure?.(candidate, Date.now()); } catch { return; }
    if (result?.changed) { reconcileFocusVisits(); renderAll(); }
    return result;
  }

  function handleArrival(candidate, options = {}) {
    const receivedAt = Date.now();
    const now = Number(candidate?.detectedAt) || receivedAt;
    let result;
    try { invalidateProjection(); result = model.upsert(candidate, now); } catch { return; }
    if (!result || result.action === "ignored" || result.action === "timed_out") return result;
    const normalized = result.visit || result.record || result.vehicle || result.value || candidate;
    if (!isPublicVehicle(normalized)) {
      reconcileFocusVisits();
      renderAll();
      return result;
    }
    const zone = String(normalized?.zone || candidate?.zone || "").toUpperCase();
    if (!["A", "B"].includes(zone)) return;
    // A newly inserted single-vehicle event is the strongest evidence that the
    // trip has just reached this browser. Mark it even if the supplier's own
    // timestamp is delayed; repeated events are “updated” and do not restart 35s.
    if (result.action === "inserted" && options.suppressArrivalLabel !== true) markRecentArrival({ ...candidate, ...normalized, zone }, receivedAt);
    renderAll();
    scheduleArrivalFocus({ ...candidate, ...normalized, zone }, result.action === "inserted" && options.fresh === true);
    return result;
  }

  function handleDeparture(candidate) {
    const now = Number(candidate?.detectedAt) || Date.now();
    const beforeDepartures = recentDepartures().map(eventIdentity).join("\u0001");
    let result;
    try { invalidateProjection(); result = model.depart(candidate, now); } catch { return; }
    pruneRecentArrivalLabels();
    // Reconcile against accepted active visits, never plate-only cancellation.
    // Also covers a departure already consumed from a preceding snapshot.
    reconcileFocusVisits();
    if (!result || result.action === "ignored") {
      renderAll();
      return;
    }
    if (result.changed && beforeDepartures !== recentDepartures().map(eventIdentity).join("\u0001")) resetDeparturePager();
    renderAll();
  }

  function handleVoiceEvent(event = {}) {
    const state = String(event?.state || "").toLowerCase();
    const zone = String(event?.zone || "A").toUpperCase();
    if (!["A", "B"].includes(zone)) return;
    pruneFocusSeen();
    const token = voiceToken(event);
    const playbackId = String(event?.playbackId || "").trim().slice(0, 180);

    if (state === "cancelled") {
      if (playbackId) cancelledVoicePlaybacks.set(playbackId, Date.now());
      if (token) {
        finishedVoiceTokens.set(token, Date.now());
        clearPendingVoiceStart(token);
      }
      for (const [pendingToken, pending] of pendingVoiceStarts) {
        if ((playbackId && pending.playbackId === playbackId) || (!playbackId && pendingToken === token)) {
          clearPendingVoiceStart(pendingToken, true);
        }
      }
      removeQueuedVoiceEvents(event, token, { entirePlayback: true });
      const currentMatches = currentFocus?.voice && (
        (token && currentFocus.voiceToken === token)
        || (playbackId && currentFocus.playbackId === playbackId)
      );
      if (currentMatches) completeCurrentFocus({ markFinished: true });
      return;
    }

    if (state === "ended") {
      if (!token) return;
      finishedVoiceTokens.set(token, Date.now());
      clearPendingVoiceStart(token);
      removeQueuedVoiceEvents(event, token);
      if (currentFocus?.voice && currentFocus.voiceToken === token) {
        completeCurrentFocus({ animateVoiceExit: true, markFinished: true });
      }
      return;
    }

    if (state !== "started" || !isPublicVehicle(event) || !token || finishedVoiceTokens.has(token)) return;
    if (voiceSettingsReady && (!voiceEnabled || !voiceRounds[zone])) return;
    if (playbackId && cancelledVoicePlaybacks.has(playbackId)) return;
    if (startedVoiceTokens.has(token)) return;
    startedVoiceTokens.set(token, Date.now());
    const requestedDelayMs = Math.max(0, (Number(event.at) || Date.now()) - Date.now());
    // Never put a plate on screen before the audio event's declared start.
    // Implausibly distant events are stale/corrupt rather than a reason to
    // reserve the public focus bar for an unbounded time.
    if (requestedDelayMs > VOICE_START_DELAY_MAX_MS) {
      finishedVoiceTokens.set(token, Date.now());
      return;
    }
    const delayMs = requestedDelayMs;
    if (delayMs > 0) {
      const timer = window.setTimeout(() => startVoiceFocus({ ...event, zone }, token), delayMs);
      pendingVoiceStarts.set(token, { timer, candidate: { ...event, zone }, playbackId });
      return;
    }
    startVoiceFocus({ ...event, zone }, token);
  }

  function setConnectionStatus(value, error = "") {
    const next = typeof value === "string" ? value : String(value?.state || "connecting");
    if (value?.transportConnected === false || ["disconnected", "reconnecting", "offline", "error"].includes(next)) {
      activeSnapshotReady = false;
      populationBaselineComplete = false;
    }
    if (value?.session && connectionState.session && value.session !== connectionState.session) populationBaselineComplete = false;
    if (value?.businessState === "invalid") populationBaselineComplete = false;
    if (connectionState.state !== next) connectionState.changedAt = Date.now();
    connectionState.state = next;
    connectionState.error = String(error || value?.error || "");
    if (value && typeof value === "object") {
      for (const key of ["transportConnected", "lastChunkAt", "lastFrameAt", "lastHeartbeatAt", "lastValidAt", "businessState", "session"]) {
        if (Object.hasOwn(value, key)) connectionState[key] = value[key];
      }
    }
    renderConnection();
    publishVoicePopulation();
  }

  // Avoid writing a weather record on every turn of the same healthy icons.
  // Keep the latest result per symbol, with a small, memory-only bound.
  const seenRotationIcons=new Map();
  let lastSignalResult=null;
  function reportSignalResult() {
    if (!lastSignalResult || !displayedSignal || destroyed || suspended) return;
    const {reason, symbol, at}=lastSignalResult;
    if (displayedSignal.size>1) {
      const k=symbol||reason;
      const sig=[reason,at,host.hidden,document.hidden].join(":");
      if(seenRotationIcons.get(k)===sig)return;
      if(seenRotationIcons.size>=64&&!seenRotationIcons.has(k))seenRotationIcons.delete(seenRotationIcons.keys().next().value);
      seenRotationIcons.set(k,sig);
    }
    reportField("warningIcon",reason!=="iconInactive",reason,[],at,false,[],symbol);
  }
  function stationSpan(name, text) {
    const part = document.createElement("span");
    if(name) part.className=name;
    if(text) part.textContent=text;
    return part;
  }
  // The graphic in these three cases belongs to B30, not the provider.
  // Require a scoped, affirmative local issue. A generic or absent NMC asset
  // is allowed; a conflicting grade or a named external asset never qualifies.
  function stationSignal(node,w,reason,info) {
    const {grade,kind,english}=info;
    const color=["","红","橙","黄","蓝"][grade];
    const level=["","red","orange","yellow","blue"][grade];
    const symbol=node.firstElementChild;
    const key=({低温冰冻:"freeze",冻雨:"sleet",森林草原火险:"fire"})[kind];
    if (!key || !color || symbol?.dataset?.kind!==key || w.alertLevel!==level ||
        w.withdrawn || w.source!=="官方气象预警" || w.label!==kind+color+"色预警" ||
        (w.shortLabel && w.shortLabel!==w.label) || (w.title && w.title!==w.text) ||
        (w.icon && w.icon!==w.iconUrl) || (w.status && !["live","stale"].includes(w.status)) ||
        w.warningIdentity!==w.warningRegion+":"+kind) return "";
    const title=String(w.text||"").replace(/\s+/g,"");
    const issuer=title.match(/^(?:安徽省)?(?:芜湖市)?(镜湖区|弋江区|鸠江区|湾沚区|繁昌区|南陵县|无为市|芜湖市?)气象(?:台|局)(.*)$/);
    if(!issuer || issuer[1]!==w.warningRegion) return "";
    const asset=String(w.iconUrl||"").match(/^(?:https?:)?\/\/image\.nmc\.cn\/assets\/img\/alarm\/p000000([1-4])\.png(?:[?#].*)?$/i);
    if(w.iconUrl&&Number(asset?.[1])!==grade) return "";
    // Only grade-checked, local actions resolved by the source parser.
    if(w.explicitAction===true){
      if(globalThis.B30WeatherAdvice?.confirmedAction?.(w)!==kind) return "";
    }else if(!/^(?:[0-9年月日时分秒:：./-]{0,24})(?:继续|重新|再次)?发布/.test(issuer[2]) ||
         issuer[2].replace(/^(?:[0-9年月日时分秒:：./-]{0,24})(?:继续|重新|再次)?发布/,"")
           .replace(/(?:信号)?[。！!]?$/,"")!==w.label)return "";
    const card=stationSpan("station-cold-note"),sign=stationSpan("station-cold-sign");
    const line=stationSpan("station-cold-line"),en=stationSpan("",key==="sleet"?"FREEZING\nRAIN":english);
    card.dataset.kind=key;
    card.title="B30 站内双语提示（非官方原图）";
    card.setAttribute("role","img");
    card.setAttribute("aria-label",w.label+" · "+english+" · "+card.title);
    en.lang="en";
    line.append(stationSpan("",color),en);
    const shortName=key==="sleet"?"冻\n雨":key==="fire"?"森林\n草原\n火险":"低温\n冰冻";
    card.append(sign,stationSpan("station-cold-name",shortName),line);
    node.replaceChildren(card);
    symbol.setAttribute("viewBox","6 0 96 80");
    sign.append(symbol);
    node.dataset.siteHint=key;
    return key!=="freeze"?"iconSiteBilingual":level==="blue"?"iconFreezeBlueHint":"iconFreezeColorHint";
  }
  function captionSignal(node,w,reason,info) {
    if(!info || reason==="iconInactive")return reason;
    if(reason==="iconFreezeHint" || reason==="iconStationHint"){
      const custom=stationSignal(node,w,reason,info);
      if(custom)return custom;
    }
    const original=reason==="iconLocal"||reason==="iconQualified"||reason==="iconRemote";
    if(original&&info.embedded)return reason;
    // Conflicted and unclassified warnings do not receive a guessed translation.
    const english=info.english||"ALERT";
    if(!original) node.dataset.siteHint="standby";
    const caption=stationSpan("station-gloss"),text=stationSpan("",english);
    caption.lang="en";
    caption.title=original?"站内英文提示，原图未改动":"站内提示图，非官方原图";
    // Fixed Arial bold uppercase advances, no synchronous DOM measurement.
    const advance=Array.from(english,c=>"I ".includes(c) ? .28:"MW".includes(c) ? .95:"JLTFS".includes(c) ? .67:
      "ABCEHKNPQRUVXY".includes(c) ? .73:.79).reduce((a,b)=>a+b,0);
    caption.style.setProperty("--fit",String(Math.min(1,102/(14*advance))));
    caption.append(text);
    node.dataset.gloss="true";
    node.append(caption);
    return reason;
  }
  function renderWarningIcon(warning, official, level) {
    lastSignalResult=null;
    const node = refs.weatherWarningIcon;
    if (node.dataset.siteHint) delete node.dataset.siteHint;
    if (node.dataset.gloss) {
      node.querySelector(".station-gloss")?.remove();
      delete node.dataset.gloss;
    }
    node.parentNode.dataset.level = ["red", "orange", "yellow", "blue"].includes(level) ? level : "unknown";
    node.title = warning.label || "天气提醒";
    if (official) {
      B30OfficialWarningIcons.render(node, warning, (reason,symbol,info)=>{
        lastSignalResult={reason:captionSignal(node,warning,reason,info),symbol,at:warning.updatedAt};
        reportSignalResult();
      });
      return;
    }
    node.dataset.fallback = "false";
    node.innerHTML = B30Themes.careIcon(B30Themes.careIconKey({id:warning.id, alertType:warning.alertType, label:warning.label}));
  }

  function renderWeatherWarningPage(now = displayNow()) {
    if (!weatherWarningPlan) return;
    const count = weatherWarningPlan.pages.length;
    const elapsed = Math.max(0, now - weatherWarningStartedAt);
    const index = weatherWarningPlan.slot ?
      Math.min(count - 1, Math.floor(elapsed * count / weatherWarningPlan.slot)) :
      Math.floor(elapsed / 12000) % count;
    if (weatherWarningPageIndex === index) return;
    weatherWarningPageIndex = index;
    const page = weatherWarningPlan.pages[index];
    refs.weatherWarningLabel.textContent = page.label;
    refs.weatherWarningText.replaceChildren();
    if (weatherWarningPlan.official) {
      if (weatherWarningPlan.position) {
        const counter = document.createElement("span");
        counter.className = "warning-index";
        counter.textContent = weatherWarningPlan.position;
        refs.weatherWarningLabel.appendChild(counter);
      } else if (weatherWarningPlan.update) {
        const stamp = document.createElement("span");
        stamp.className = "warning-update";
        stamp.textContent = weatherWarningPlan.update;
        refs.weatherWarningLabel.appendChild(stamp);
      }
      const source = document.createElement("div");
      source.className = "weather-warning-source";
      source.textContent = page.source;
      refs.weatherWarningText.appendChild(source);
    }
    if (page.advisory) {
      const advisory = document.createElement("div");
      advisory.className = "weather-warning-advisory";
      if (!weatherWarningPlan.official && page.lines) {
        for (const text of page.lines) {
          const line = document.createElement("span");
          line.className = "weather-warning-advisory-line";
          line.textContent = text;
          advisory.appendChild(line);
        }
      } else advisory.textContent = page.advisory;
      refs.weatherWarningText.appendChild(advisory);
    }
    refs.weatherWarningText.dataset.page = `${index + 1}/${count}`;
  }

  function setWeatherWarningContent(warning, official, signal) {
    const multi = signal?.size>1;
    const position = multi ? (signal.index+1)+" / "+signal.size : "";
    const label = [official && warning.warningRegion, String(warning.label || "天气提醒")].filter(Boolean).join(" · ");
    // expiresAt is the local cache deadline, not an official cancellation time.
    const update = !official ? "" : warning.stale ? "最近预警 · 待更新" :
      Number.isFinite(warning.updatedAt) && warning.updatedAt > 0 ? "更新于 " + formatClock(warning.updatedAt) : "";
    const issued = official ? String(warning.issuedText || "发布时间未知") : "";
    const published = issued.replace(/^\d{4}[\/-]0?(\d{1,2})[\/-]0?(\d{1,2})\s+(\d{2}:\d{2})(?::\d{2})?$/, "$1月$2日 $3 发布");
    const source = official ? [warning.source || "发布单位未提供", published, multi && update].filter(Boolean).join(" · ") : "";
    const advisory = String(official ? B30Care.officialAdvisory(warning) : (warning.text || "天气信息已更新"));
    const suppliedLines = Array.isArray(warning.semanticLines) ? warning.semanticLines.map(line => String(line)) : [];
    const key = JSON.stringify([official, label, source, advisory, suppliedLines, update, position, multi && signal.startedAt]);
    refs.weatherWarningText.title = [official && warning.source, issued, update, warning.text, warning.detail, warning.advisory].filter(Boolean).join(" · ");
    refs.weatherWarningLabel.title = label;
    refs.weatherWarningText.style.removeProperty("font-size");
    refs.weatherWarningLabel.style.removeProperty("font-size");
    if (weatherWarningPlan?.key === key) {
      renderWeatherWarningPage();
      return;
    }
    const split = globalThis.B30BulletinLayout.splitText;
    // Preserve long issuer names and guidance with readable semantic pages.
    // No 16px emergency shrink path and no clipping/truncating official text.
    const labels = split(label, official ? (multi ? 17 : 19) : 12);
    const sources = !official ? [source] : multi ?
      split(source, 30, ch => /[0-9]/.test(ch) ? .68 : /[ ·:/.-]/.test(ch) ? .45 : 1) : split(source, 40);
    // Copy authors may omit the comma at a semantic line break. Restore only
    // punctuation actually present in the original text, never rewrite words.
    let cursor = 0;
    const recoveredLines = suppliedLines.map((line, index) => {
      if (!advisory.startsWith(line, cursor)) return "";
      cursor += line.length;
      while (cursor < advisory.length && /[，。；、！？,.;!?\s]/.test(advisory[cursor])
        && (index === suppliedLines.length - 1 || !advisory.startsWith(suppliedLines[index + 1], cursor))) line += advisory[cursor++];
      return line;
    });
    const semanticLines = recoveredLines.length && recoveredLines.join("") === advisory ? recoveredLines : [advisory];
    const advisoryLines = semanticLines.flatMap(line => split(line, 16));
    const advisoryGroups = [];
    for (let index = 0; index < advisoryLines.length; index += 2) advisoryGroups.push(advisoryLines.slice(index, index + 2));
    const advisories = official ? split(advisory, multi ? 22 : 24) : advisoryGroups.map(lines => lines.join(""));
    const count = Math.max(labels.length, sources.length, advisories.length);
    weatherWarningPlan = { key, official, update, position, slot: multi ? signal.dwell : 0, pages: Array.from({ length: count }, (_, index) => ({
      label: labels[Math.min(index, labels.length - 1)],
      source: sources[Math.min(index, sources.length - 1)],
      advisory: advisories[Math.min(index, advisories.length - 1)],
      lines: official ? null : advisoryGroups[Math.min(index, advisoryGroups.length - 1)],
    })) };
    weatherWarningStartedAt = multi ? signal.startedAt : displayNow();
    weatherWarningPageIndex = -1;
    renderWeatherWarningPage();
  }

  function renderSignalPeers(signal) {
    const node = refs.warningPeers, peers = signal?.peers || [];
    node.hidden = !peers.length;
    if (node.firstChild) node.replaceChildren();
    if (!peers.length) return;
    const line = (tag, value, className) => {
      const el = document.createElement(tag);
      el.textContent = value;
      if (className) el.className = className;
      node.appendChild(el);
      return el;
    };
    const count = signal.size - 1;
    const pending = peers.some(w => w.stale);
    const heading = pending ? "其他预警 · 待更新" : (count>2 ? "另有 " + count + " 条 · 重点提示" :
      count===2 ? "同时生效 · 另有 2 条" : "同时生效");
    line("small", heading);
    for (const w of peers) {
      const region = w.warningRegion || "", label = w.label || "气象预警";
      const compact = label.replace(/([红橙黄蓝]色)预警$/, "$1");
      if (count===1 && region) line("span", region, "peer-zone");
      const entry = count===1 ? line("span", label, "peer-only") :
        line("span", [region, compact].filter(Boolean).join(" · "));
      entry.dataset.grade = w.alertLevel || "unknown";
    }
  }

  function renderWeatherWarning(warning = {}, signal = null) {
    lastRenderedReminder=null;
    const warningLevel = String(warning.alertLevel || "").toLowerCase();
    refs.weatherWarningLabel.dataset.level = ["red", "orange", "yellow", "blue"].includes(warningLevel) ? warningLevel : "unknown";
    const official = !!signal, multi = signal?.size>1;
    const box = refs.weatherWarningIcon.parentNode;
    box.dataset.official = String(official);
    box.dataset.multiple = String(multi);
    if (multi || displayedSignal?.size>1) renderSignalPeers(signal);
    if (!multi) seenRotationIcons.clear();
    setWeatherWarningContent(warning, official, signal);
    displayedSignal=signal;
    renderWarningIcon(warning, official, warningLevel);
  }

  function rememberFields(fields, fallbackCache, now) {
    if (!fields || !Number.isFinite(now)) return;
    for (const [key, stamp, cache, max, legacyStamp] of fieldDescriptions) {
      const value = fields[key], at = Object.prototype.hasOwnProperty.call(fields,stamp) ? fields[stamp] : fields[legacyStamp];
      if (!Number.isFinite(value) || value<0 || value>max || !Number.isSafeInteger(at) || at<=0 || at>now+60000) continue;
      const old = observedFields[key];
      if (old && old.at<=now+60000 && old.at>at) continue;
      const cached = typeof fields[cache]==="boolean" ? fields[cache] : (old?.at===at ? old.cached : fallbackCache===true);
      if (old?.at===at && old.value===value && old.cached===cached) continue;
      observedFields[key] = {at,value,cached}; fieldsRevision++;
    }
    const city=B30ChinaAir.recent(now,fields.cityAir,fields.cityAirRecent,fields);
    if (city && (!independentCityAir || independentCityAir.chinaAqiObservedAt>now+60000 || city.chinaAqiObservedAt>=independentCityAir.chinaAqiObservedAt)) {
      cityAirCached = typeof fields.cityAirCached==="boolean" ? fields.cityAirCached :
        (city.chinaAqiObservedAt===independentCityAir?.chinaAqiObservedAt ? cityAirCached : fallbackCache===true);
      independentCityAir = city;
    }
  }
  function updateWeatherFields(fields, fromWorker=true) {
    if(fromWorker) {
      fieldsOwnedByWorker=true;
      cityAirDelay=fields?.cityAirDelay||null;
    }
    const now=beijingNow(), before=fieldsRevision;
    rememberFields(fields,false,now);
    if (fieldsRevision!==before) renderWeatherFacts(B30Care.freshness(latestWeather,now,latestWeatherCached),now);
    else renderCityAir(now);
  }
  function updateWeather(payload = {}) {
    const now = beijingNow();
    warningRotation.update(payload, now);
    const data = payload.weather || payload.data || (payload.observedAt !== undefined ? payload : null);
    if (data && payload.ok !== false) {
      if (!fieldsOwnedByWorker) rememberFields(data,payload.status==="cached",now);
      if (Number.isSafeInteger(data.observedAt) && data.observedAt>0 &&
        (now===null || data.observedAt<=now+60000) &&
        (!latestWeather.observedAt || (now!==null && latestWeather.observedAt>now+60000) || data.observedAt >= latestWeather.observedAt)) {
        latestWeather = data; withheldObservation = null;
        latestWeatherPayload = payload;
        latestWeatherCached = payload.status === "cached";
        weatherFactsKey = '';
      }
    } else {
      latestWeatherCached = true;
      // A failed combined request is not a withdrawal of valid independent fields.
      if (!latestWeather.observedAt && Number.isFinite(payload.observationForStatus)) withheldObservation = payload.observationForStatus;
    }
    renderPresentation();
  }

  // These are DOM decisions, not transport success. Only transitions produce
  // local admin evidence; no plate, page URL or weather values are included.
  function onScreenVisibility() {
    if(!destroyed&&!suspended){weatherFactsKey=cityAirRenderKey="";renderPresentation();reportSignalResult();}
  }
  document.addEventListener("visibilitychange",onScreenVisibility);
  const appliedBatch = new Map();
  function reportField(source, shown, reason, fields, observedAt, cached, missingFields=[], symbol) {
    if (host.hidden || document.hidden) { shown=false; reason=host.hidden?"inactive":"backgrounded"; }
    const event={source,status:shown?"shown":"hidden",reason,fields,observedAt:observedAt||undefined,cached:!!cached,missingFields};
    if(source==="warningIcon" && symbol) event.symbol=symbol;
    // Collapse intermediate renders within one paint: a board has only six
    // reportable rows, so even cold start cannot overflow the intake limit.
    if (!appliedBatch.size) queueMicrotask(()=>{
      const events=[];
      for (const [source,event] of appliedBatch) {
        const signature=JSON.stringify(event);
        if(lastAppliedLog.get(source)===signature) continue;
        lastAppliedLog.set(source,signature); events.push(event);
      }
      appliedBatch.clear();
      if(events.length) try {
        chrome.runtime.sendMessage({type:"B30_WEATHER_APPLIED",events},()=>{void chrome.runtime.lastError;});
      } catch {}
    });
    appliedBatch.set(source,event);
  }

  function graded(node,extra,caption,kind,input) {
      const g=B30WeatherGrades.grade(kind,input);
      node.parentElement.hidden=!g;
      node.replaceChildren();
      if(!g){setText(extra,"");return null;}
      const tag=document.createElement("b");tag.className="wx-grade";
      tag.textContent=g.label;
      tag.style.setProperty("--grade",g.color); tag.style.setProperty("--grade-on-day",g.inkDay); tag.style.setProperty("--grade-on-night",g.inkNight);
      node.append(caption+" ",tag);
      const integer=Math.round(input);
      setText(extra,(kind==="aqi"?"AQI ":"")+integer);
      return integer;
    }

  function renderCityAir(now) {
    const report=B30ChinaAir.latest(now,independentCityAir,latestWeather);
    const historical=report?null:B30ChinaAir.recent(now,independentCityAir,latestWeather.cityAirRecent,latestWeather);
    const chosen=report||historical, at=chosen?.chinaAqiObservedAt;
    const priorDay=historical&&Math.floor((now+28800000)/86400000)!==Math.floor((at+28800000)/86400000);
    const mark=cityAirDelay?.observedAt, checked=cityAirDelay?.checkedAt;
    const delayAt=!chosen && Number.isFinite(now) && Number.isSafeInteger(mark) && mark>0 && mark%3600000===0
      && Number.isFinite(checked) && checked-mark>B30ChinaAir.historyMaxAgeMs && now-mark<86400000
      && now>=checked && now-checked<=420000 ? mark : null;
    const key=[at,chosen?.chinaAqi,!!report,priorDay,delayAt,cityAirCached,now===null,host.hidden,document.hidden].join(":");
    if(key===cityAirRenderKey)return;
    cityAirRenderKey=key;
    const row=refs.weatherAqi.parentElement;
    if(report){
      graded(refs.weatherAqi,refs.aqiValue,"空气","aqi",report.chinaAqi);
      row.dataset.reading="current";
    } else {
      row.hidden=false;row.dataset.reading=historical?"historical":"pending";
      refs.weatherAqi.textContent=historical?"AQI "+historical.chinaAqi:"空气";
      setText(refs.aqiValue,historical?(priorDay?"昨":"")+formatClock(at).slice(0,2)+"时记录":"待更新");
    }
    row.title=chosen?chosen.chinaAqiSource+" · "+new Date(at+28800000).toISOString().slice(0,16).replace("T"," ")+" 北京时间"+(historical?"（历史记录，非当前等级）":""):delayAt?
      "官方来源最近返回 "+new Date(delayAt+28800000).toISOString().slice(0,16).replace("T"," ")+"（北京时间），超过展示时限，等待更新":"暂无有效的官方空气质量指数";
    reportField("aqi",!!report,report?(cityAirCached?"cache":"fresh"):now===null?"clock":historical?"historical":delayAt?"releaseDelayed":"pending",["aqi"],at??delayAt??independentCityAir?.chinaAqiObservedAt,!!report&&cityAirCached);
  }
  function updateCityAir(report) {
    updateWeatherFields({cityAir:report},false);
  }
  function renderWeatherFacts(fresh, now) {
    const data=latestWeather,payload=latestWeatherPayload;
    const recent=(at,minutes)=>Number.isFinite(now) && Number.isFinite(at) && at>0 && now-at>=-60000 && now-at<=minutes*60000;
    const samples=observedFields;
    const pmOK=recent(samples.pm25?.at,60), uvOK=recent(samples.uvIndex?.at,60), visOK=recent(samples.visibilityMeters?.at,45);
    // Bridge only a trusted hourly transition, never promote a historical
    // sample to a current observation, UV grade, icon or passenger advice.
    const previousHour=sample=>Number.isFinite(now)&&sample?.at>0 &&
      sample.at%3600000===0 && now-sample.at>3600000 && now-sample.at<=3615000;
    const oldPM=previousHour(samples.pm25), oldUV=previousHour(samples.uvIndex);
    renderCityAir(now);
    const toneNight=refs.stage.classList.contains("modern") && refs.stage.dataset.tone==="night";
    const valid = now!==null && fresh.fresh;
    // A current temperature remains useful across midnight; yesterday's
    // high and low must not be presented as today's forecast.
    const localDay = ms => Math.floor((ms + 8*3600000) / 86400000);
    const available = (value,field) => {
      const stamp = data[field+"ObservedAt"] ?? data.observedAt;
      return valid && Number.isFinite(value) && recent(stamp,45) &&
        ((field!=="low" && field!=="high") || localDay(stamp)===localDay(now));
    };
    const fields=["temperature","apparentTemperature","low","high","windSpeed","humidity"];
    const key=[fresh.status,fieldsRevision,pmOK,uvOK,oldPM,oldUV,visOK,toneNight,host.hidden,document.hidden,now===null,latestWeatherCached,
      ...fields.map(k=>available(data[k],k))].join(":");
    if(key===weatherFactsKey)return;
    weatherFactsKey=key;
    const rating = value => value != null && !["","--","暂无"].includes(String(value)) ? String(value) : "";
    const piece = (node,text) => {setText(node,text);node.hidden=!text;};
    refs.weatherIcon.innerHTML = valid ? B30Themes.weatherIcon(data) : B30Themes.careIcon("temperature");
    refs.weatherTemperature.hidden = !available(data.temperature,"temperature");
    setText(refs.weatherValue,available(data.temperature,"temperature")?String(data.temperature):"");
    setText(refs.weatherPlace, valid ? (data.location||"芜湖")+" · "+(data.condition||"天气") : "芜湖 · 天气待更新");
    piece(refs.weatherFeels,available(data.apparentTemperature,"apparentTemperature")?"体感 "+data.apparentTemperature+"℃":"");
    piece(refs.weatherRange,available(data.low,"low")&&available(data.high,"high")&&data.low<=data.high?"今日 "+data.low+"～"+data.high+"℃":"");
    function metric(node,text,extraNode,extraText,pending="") {
      node.parentElement.dataset.reading=text?"current":"pending";
      node.parentElement.hidden=!text&&!pending;setText(node,text||pending);
      if(extraNode)setText(extraNode,extraText||"");
    }
    const wind=available(data.windSpeed,"windSpeed"),level=rating(payload.windLevel);
    metric(refs.weatherWindLevel,wind?(level?"风力 "+level+"级":"风速"):"",refs.weatherWind,wind?data.windSpeed+" m/s":"","风力待更新");
    function historical(node,extra,caption,sample,value) {
      node.parentElement.dataset.reading="historical";node.parentElement.hidden=false;
      setText(node,caption+" "+value);setText(extra,(localDay(sample.at)===localDay(now)?"":"昨")+formatClock(sample.at).slice(0,2)+"时");
    }
    if(oldPM)historical(refs.weatherPm,refs.pmValue,"PM2.5",samples.pm25,samples.pm25.value+" μg/m³");
    else metric(refs.weatherPm,pmOK?"PM2.5":"",refs.pmValue,pmOK?samples.pm25.value+" μg/m³":"","PM2.5 待更新");
    metric(refs.weatherHumidity,available(data.humidity,"humidity")?"湿度 "+data.humidity+"%":"",null,null,"湿度待更新");
    const grades=globalThis.B30WeatherGrades;
    const distance=visOK ? grades.visibility(samples.visibilityMeters.value) : "";
    metric(refs.weatherVisibility,distance?"室外能见度 "+distance:"",null,null,"室外能见度待更新");
    refs.weatherVisibility.parentElement.title=distance?"芜湖站附近室外气象预估，不是负一层现场实测":"";
    const uvi=graded(refs.weatherUv,refs.uvValue,"紫外线","uvi",uvOK?samples.uvIndex.value:null);
    const uvRow=refs.weatherUv.parentElement;
    uvRow.dataset.reading=uvOK?"current":"pending";
    if(oldUV)historical(refs.weatherUv,refs.uvValue,"紫外线",samples.uvIndex,Math.round(samples.uvIndex.value));
    else if(!uvOK){uvRow.hidden=false;refs.weatherUv.textContent="紫外线待更新";}
    uvRow.querySelector("svg[data-uv-art]")?.remove();
    const art=uvOK&&globalThis.B30UvArt.svg(uvi,{night:toneNight,isDay:data.isDay,size:32});
    if(art){
      // Only locally built SVG geometry and fixed grade names enter this fragment.
      refs.uvValue.insertAdjacentHTML("afterend",art);
      refs.uvValue.nextElementSibling.dataset.uvArt="true";
    }
    uvRow.classList.toggle("has-uv-art",!!art);
    const coreNodes=[["temperature",refs.weatherTemperature],["wind",refs.weatherWindLevel.parentElement],["humidity",refs.weatherHumidity.parentElement]];
    const shown=coreNodes.filter(([,node])=>!node.hidden&&node.dataset.reading!=="pending").map(([field])=>field);
    reportField("core",!!shown.length,shown.length?(latestWeatherCached?"cache":"fresh"):now===null?"clock":(data.observedAt||withheldObservation)?"stale":"missing",shown,data.observedAt||withheldObservation,!!shown.length&&latestWeatherCached,coreNodes.map(([f])=>f).filter(f=>!shown.includes(f)));
    for(const [source,sample,node] of [["pm25",samples.pm25,refs.weatherPm],["uv",samples.uvIndex,refs.weatherUv],["visibility",samples.visibilityMeters,refs.weatherVisibility]]) {
      const seen=!node.parentElement.hidden&&node.parentElement.dataset.reading==="current";
      const lastHour=node.parentElement.dataset.reading==="historical";
      reportField(source,seen||lastHour,lastHour?"hourHandoff":seen?(sample.cached?"cache":"fresh"):now===null?"clock":sample?"stale":"pending",[source],sample?.at,lastHour||seen&&sample.cached);
    }
  }

  function fitNewsBulletin() {
    if (!bulletinPlan || refs.bulletin.dataset.layout !== "news") return;
    const title = refs.bulletinTitle, box = refs.bulletin;
    const characters = Array.from(bulletinPlan.title).length;
    const measurable = Number(title.clientWidth) > 0;
    const setSize = (size, lineHeight) => {
      title.style.setProperty("font-size", `${size}px`);
      title.style.setProperty("line-height", `${lineHeight}px`);
    };
    const fits = (size, lineHeight, lines, width) => {
      setSize(size, lineHeight);
      if (!measurable) return characters * size <= width * lines;
      if (title.scrollWidth > title.clientWidth + 1) return false;
      // Font glyph bounds can extend beyond their CSS line boxes. Counting
      // scrollHeight would shrink even a fitting one-line headline with this
      // bundled font. Range fragments identify actual rendered text lines;
      // their top coordinates are all in the same (possibly scaled) space.
      if (typeof document.createRange === "function") {
        const range = document.createRange();
        range.selectNodeContents(title);
        const rectangles = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
        range.detach?.();
        if (rectangles.length) {
          const lineTops = [];
          for (const rect of rectangles) {
            const tolerance = Math.max(.1, Math.min(1, rect.height / 10));
            if (!lineTops.some(top => Math.abs(top - rect.top) <= tolerance)) lineTops.push(rect.top);
          }
          return lineTops.length <= lines;
        }
      }
      return title.clientHeight <= lineHeight * lines + 1;
    };
    refs.bulletinMeta.style.removeProperty("--bulletin-meta-font");
    const needsWideMetadata = Array.from(bulletinPlan.publisher).length > 11
      || Array.from(bulletinPlan.publishedText).length > 20
      || Number(refs.bulletinMeta.clientWidth) > 0 && refs.bulletinMeta.scrollWidth > refs.bulletinMeta.clientWidth + 1;
    const result=B30NewsPresentation.fit({wideMetadata:needsWideMetadata,fits,layout(lines,wide){
      box.dataset.headlineLines=String(lines);
      box.dataset.headlineWide=String(wide);
      if(wide)refs.bulletinMeta.style.setProperty('--bulletin-meta-font','18px');
    }});
    setSize(result.fontSize,result.lineHeight);
  }

  function renderBulletinPage(now) {
    if (!bulletinPlan) return;
    // Hold the final page at the deadline until the publisher replaces it;
    // never flash the first half of a long headline for one scheduler tick.
    const elapsed = Math.min(bulletinPlan.durationMs, Math.max(0, now - bulletinStartedAt));
    const index = globalThis.B30BulletinLayout.pageIndexAt(bulletinPlan, elapsed);
    if (index !== bulletinPageIndex) {
      bulletinPageIndex = index;
      const page = bulletinPlan.pages[index];
      refs.bulletinTitle.textContent = page.title;
      if (refs.bulletin.dataset.layout === "news") {
        const publisher = document.createElement("span"), publishedTime = document.createElement("span");
        publisher.id = "bulletin-publisher"; publisher.className = "bulletin-publisher";
        publisher.textContent = page.publisher;
        publishedTime.id = "bulletin-published-time"; publishedTime.className = "bulletin-published-time";
        publishedTime.textContent = page.publishedText;
        const sourceLine = document.createElement("div");
        sourceLine.className = "bulletin-source-line";
        sourceLine.appendChild(publisher);
        refs.bulletinMeta.replaceChildren(sourceLine, publishedTime);
        fitNewsBulletin();
      } else refs.bulletinMeta.textContent = page.meta;
      refs.bulletin.dataset.page = `${index + 1}/${bulletinPlan.pages.length}`;
    }
    // This is the whole item's countdown, not an individual title-page timer.
    // Reading the next semantic page must not look like a new news item began.
    const progress = elapsed / bulletinPlan.durationMs * 100;
    paintProgress(refs.bulletinProgress, progress);
    const percent = String(Math.floor(progress));
    if (refs.bulletinProgress.getAttribute("aria-valuenow") !== percent)
      refs.bulletinProgress.setAttribute("aria-valuenow", percent);
  }

  function updateBulletin(payload = {}) {
    const kind = ["news", "alert", "reminder"].includes(payload.kind) ? payload.kind : "reminder";
    const next = globalThis.B30BulletinLayout.plan({ ...payload, kind,
      title: payload.title || settings.mainAnnouncement,
      meta: payload.meta || payload.subtitle || settings.auxiliaryAnnouncement,
    });
    const suppliedStart = Number(payload.startedAt);
    const start = Number.isFinite(suppliedStart) && suppliedStart > 0 ? suppliedStart : displayNow();
    if (bulletinPlan?.key === next.key && (!payload.startedAt || start === bulletinStartedAt)) return;
    bulletinPlan = next;
    bulletinStartedAt = start;
    bulletinPageIndex = -1;
    refs.bulletin.dataset.kind = kind;
    const tag = kind === "alert" ? "重要提醒" : (payload.label || (kind === "news" ? "权威要闻" : "乘车提示"));
    refs.bulletinTag.textContent = tag;
    refs.bulletin.dataset.hasLabelMeta = String(Boolean(next.labelMeta));
    if (next.labelMeta) {
      const labelMeta = document.createElement("span");
      labelMeta.id = "bulletin-label-meta";
      labelMeta.className = "bulletin-tag-meta";
      labelMeta.textContent = next.labelMeta;
      refs.bulletinTag.appendChild(labelMeta);
    }
    // Keep the whole headline stationary. Long news uses two fitted lines;
    // source/date and the whole-item progress remain visible throughout.
    const shortNotice = kind === "reminder" && next.pages.length === 1
      && Array.from(next.title).length <= 30 && Array.from(next.meta).length <= 10
      && Array.from(tag).length <= 8;
    refs.bulletin.dataset.layout = kind === "news" ? "news" : shortNotice ? "short" : "full";
    refs.bulletin.dataset.headlineLines = "1";
    refs.bulletin.dataset.headlineWide = "false";
    // Keep the complete source accessible while displaying semantic pages.
    refs.bulletinTitle.title = next.title;
    refs.bulletinMeta.title = next.meta;
    refs.bulletinTitle.style.removeProperty("font-size");
    refs.bulletinTitle.style.removeProperty("line-height");
    refs.bulletinMeta.style.removeProperty("font-size");
    renderBulletinPage(displayNow());
  }

  function registerLegacyHost(element) {
    if (!(element instanceof Element)) return;
    legacyHosts.add(element);
    element.style.setProperty("display", "none", "important");
  }

  function handleDomScan() {
    // Compatibility no-op: an old caller cannot repopulate the screen from
    // webpage text when SSE disconnects. SSE snapshots/events own vehicles.
    return { ok: false, status: "ignored-non-sse-source" };
  }

  function suspendScreen(event) {
    if (!event.persisted) { destroy(); return; }
    suspended = true;
    restoreSerial++;
    clearTimeout(restoreTimer);
    stopTicking();
    clearFocusTimer();
    clearFocusExitTimer();
    for (const token of [...pendingVoiceStarts.keys()]) clearPendingVoiceStart(token, true);
    focusQueue.length = 0;
    deferredArrivalFocus.clear();
    currentFocus = null;
    refs.focus.hidden = refs.arrivalNotice.hidden = true;
    refs.stage.dataset.focusMode = "idle";
    activeSnapshotReady = populationBaselineComplete = false;
  }

  function resumeScreen(event) {
    if (!event.persisted || !suspended || destroyed) return;
    suspended = false;
    lastClockKey = weatherFactsKey = cityAirRenderKey = "";
    invalidateProjection();
    updateScale();
    setConnectionStatus({ state: "connecting", transportConnected: false });
    if (settings.enabled) {
      renderClock();
      setIdleFocus();
      startTicking();
    }
    restoreSettings();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    restoreSerial++;
    clearTimeout(restoreTimer);
    stopTicking();
    clearFocusTimer();
    clearFocusExitTimer();
    for (const token of [...pendingVoiceStarts.keys()]) clearPendingVoiceStart(token);
    deferredArrivalFocus.clear();
    recentArrivalLabels.clear();
    focusQueue.length = 0;
    unsubscribeClock?.();
    document.removeEventListener("visibilitychange", onScreenVisibility);
    window.removeEventListener("pagehide", suspendScreen);
    window.removeEventListener("pageshow", resumeScreen);
    chrome.runtime?.onMessage?.removeListener?.(onScreenMessage);
    chrome.storage?.onChanged?.removeListener?.(onSettingsChanged);
    window.removeEventListener("resize", updateScale);
    globalThis.B30AnnualResources?.release?.();
    host.remove();
  }

  globalThis.B30StationScreen = {
    handleSnapshot,
    handleArrival,
    handleDeparture,
    handleClosure,
    handleVoiceEvent,
    handleDomScan,
    setConnectionStatus,
    updateWeather, updateCityAir, updateWeatherFields,
    updateBulletin,
    registerLegacyHost,
    destroy,
    getVoicePopulation: () => {const p=voicePopulation();return {...p,active:copyRows(p.active)};},
    getPresentation: () => ({ ...currentCalendar(beijingNow(), Date.now()), weather: B30Care.freshness(beijingNow() === null ? {} : latestWeather, civilNow(), latestWeatherCached), care: careScheduler.snapshot() }),
    getSnapshot: () => ({
      settings: { ...settings },
      activeA: copyRows(activeFor("A")),
      activeB: copyRows(activeFor("B")),
      departures: copyRows(recentDepartures()),
      connection: { ...connectionState },
      paging: {
        A: { pageIndex: zonePaging.A.pageIndex, deadlineAt: zonePaging.A.deadlineAt, totalPages: Math.max(1, Math.ceil(zonePaging.A.cycleVisits.length / ZONE_PAGE_SIZE)) },
        B: { pageIndex: zonePaging.B.pageIndex, deadlineAt: zonePaging.B.deadlineAt, totalPages: Math.max(1, Math.ceil(zonePaging.B.cycleVisits.length / ZONE_PAGE_SIZE)) },
        departures: { ...departurePaging },
      },
      focus: currentFocus ? {
        zone: String(currentFocus.candidate?.zone || "").toUpperCase(),
        plate: String(currentFocus.candidate?.plate || ""),
        voice: currentFocus.voice === true,
        playbackId: currentFocus.playbackId || "",
        round: Number(currentFocus.candidate?.round) || 0,
      } : null,
    }),
  };

  function onScreenMessage(message) {
    if (!destroyed && !suspended && message?.type === "B30_SCREEN_VOICE_EVENT") handleVoiceEvent(message.event);
    return false;
  }
  chrome.runtime?.onMessage?.addListener(onScreenMessage);

  function onSettingsChanged(changes, areaName) {
    if (areaName !== "local" || destroyed || suspended) return;
    for (const key of settingKeys) if (changes[key]) settingVersions.set(key,(settingVersions.get(key)||0)+1);
    if (changes[PRESENTATION_KEY]) {
      presentationSettings = B30Calendar.normalize(changes[PRESENTATION_KEY].newValue);
      presentationKey = "";
      renderPresentation();
    }
    if (changes[SETTINGS_KEY]) applySettings(changes[SETTINGS_KEY].newValue);
    if (changes[VOICE_SETTINGS_KEY]) applyVoiceSetting(changes[VOICE_SETTINGS_KEY].newValue);
    if (changes[NOTICE_KEY] && !changes[SETTINGS_KEY]) {
      const parts = globalThis.B30BulletinLayout.splitNotice(changes[NOTICE_KEY].newValue);
      settings = normalizeSettings({ ...settings, mainAnnouncement: parts[0], auxiliaryAnnouncement: parts[1] });
      if (!currentFocus) setIdleFocus();
    }
  }
  chrome.storage?.onChanged?.addListener(onSettingsChanged);

  // Paint immediately at mount and on calibration; neither a storage roundtrip
  // nor the next vehicle/screen tick is a prerequisite for the passenger clock.
  const unsubscribeClock = globalThis.B30BeijingClock?.subscribe?.(() => { timingRevision++; if (!destroyed && !suspended && settings.enabled) renderClock(); });
  // event-clock.js follows this script in the manifest.
  window.setTimeout(() => { void globalThis.B30EventClock?.ready?.then?.(()=>{timingRevision++;},()=>{}); },0);
  renderClock();
  window.addEventListener("resize", updateScale);
  window.addEventListener("pagehide", suspendScreen);
  window.addEventListener("pageshow", resumeScreen);
  updateScale();
  updateBulletin({ kind: "reminder", title: settings.mainAnnouncement, meta: settings.auxiliaryAnnouncement });
  setIdleFocus();
  initialBulletin = bulletinPlan;
  restoreSettings();
})();
