const B30_WEATHER_CONFIG = Object.freeze({
  locationName: "芜湖",
  latitude: 31.35,
  longitude: 118.43,
  refreshMinutes: 15,
  retryInitialMinutes: 1,
  retryMaxMinutes: 5,
  weatherMaxAgeMinutes: 45,
  airMaxAgeMinutes: 60,
  requestTimeoutMs: 5000,
  cacheMaxHours: 12,
  newsRefreshMinutes: 5,
  newsNormalRefreshMinutes: 10,
  newsAlertRefreshMinutes: 5,
  newsAuthorityRefreshMinutes: 30,
  newsSourceConcurrency: 2,
  newsSourceTimeoutMs: 4000,
  newsFailureThreshold: 2,
  newsCircuitBreakMinutes: 30,
  newsItemSeconds: 12,
  noticeItemSeconds: 8,
  newsTargetCount: 12,
  newsMaxCount: 12,
  newsDimensionTargets: Object.freeze({ local: 4, china: 4, world: 4 }),
  newsLocalSourceCap: 3,
  newsSourceCap: 2,
  newsFallbackSourceCap: 3,
  newsPublisherTotalCap: 4,
  newsCacheMaxHours: 2,
});
globalThis.B30_WEATHER_CONFIG = B30_WEATHER_CONFIG;

const B30_SCREEN_SETTINGS_KEY = "b30StationScreenSettingsV1";
const B30_SCREEN_CONFIG = Object.freeze({
  width: 1920,
  height: 1080,
  zonePageSize: 8,
  departurePageSize: 4,
  activeTimeoutMinutes: 15,
  focusDurationMs: 3000,
  defaultSettings: Object.freeze({
    enabled: true,
    entryPageSeconds: 5,
    departurePageSeconds: 1.5,
    fontMode: "standard",
    mainTitle: "芜湖站东广场负一层网约车上车指引",
    aTitle: "A区上车",
    bTitle: "B区上车",
    mainAnnouncement: "请核对车牌，前往对应分区上车",
    auxiliaryAnnouncement: "文明乘车，有序出行",
  }),
});

globalThis.B30_SCREEN_SETTINGS_KEY = B30_SCREEN_SETTINGS_KEY;
globalThis.B30_SCREEN_CONFIG = B30_SCREEN_CONFIG;
