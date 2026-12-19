/* DOM-free preflight. The board, vehicle feed and speech still start at their original stage. */
(() => {
  "use strict";
  if (globalThis.B30BoardStartup || !globalThis.chrome?.runtime?.id) return;
  const id = "board-" + Math.random().toString(36).slice(2) + "-" + Math.random().toString(36).slice(2);
  const key = "b30WeatherLastSuccessV3";
  const cache = (async () => {
    let timer;
    try {
      const stored = await Promise.race([chrome.storage.local.get(key),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000); })]);
      return stored?.[key] || null;
    } catch { return null; }
    finally { clearTimeout(timer); }
  })();
  // Partial deliveries may arrive before document_idle or clock calibration.
  // Keep delivery order (and a hard bound) until the screen attaches.
  let subscriber = null, syncPending = false, syncSince = 0, syncId = 0;
  const buffered = [];
  function accept(result, lane, requestStarted) {
    if (!result?.wpFields) return;
    if (subscriber) subscriber(result, lane, requestStarted); else { buffered.push([lane,result,requestStarted]); if (buffered.length>16) buffered.shift(); }
  }
  function subscribe(fn) {
    subscriber = fn;
    for (const [lane,result,started] of buffered) fn(result, lane, started);
    buffered.length = 0;
  }
  function sync(networkRestored = false) {
    const now = performance.now();
    if (syncPending && networkRestored !== true && now - syncSince < 12000) return;
    syncSince = now; syncPending = true;
    const request = ++syncId;
    try { chrome.runtime.sendMessage({type:"B30_WEATHER_SYNC",networkRestored:networkRestored === true}, result => {
      const error = chrome.runtime.lastError;
      if (request !== syncId) return;
      syncPending = false;
      if (!error) accept(result, "snapshot",now);
    }); } catch { syncPending = false; }
  }
  let resolveCore;
  const core = new Promise(resolve => { resolveCore = resolve; });
  const receive = message => {
    if (message?.type === "B30_WEATHER_PARTIAL") accept(message.result, message.lane);
    if (message?.type === "B30_WEATHER_STARTUP_CORE" && message.startupId === id) resolveCore(message.result);
    return false;
  };
  chrome.runtime.onMessage.addListener(receive);
  sync();
  const complete = new Promise(resolve => {
    let done = false;
    const finish = response => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolveCore(null); resolve(response || null);
    };
    const timer = setTimeout(() => finish(null), 20000);
    try { chrome.runtime.sendMessage({ type: "B30_GET_WEATHER", startupId: id }, response => finish(chrome.runtime.lastError ? null : response)); }
    catch { finish(null); }
  });
  globalThis.B30BoardStartup = Object.freeze({ cache, core, complete, sync, subscribe });
})();
