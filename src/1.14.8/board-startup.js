/* DOM-free preflight. The board, vehicle feed and speech still start at their original stage. */
(() => {
  "use strict";
  if (globalThis.B30BoardStartup || !globalThis.chrome?.runtime?.id) return;
  const id = "board-" + Math.random().toString(36).slice(2) + "-" + Math.random().toString(36).slice(2);
  const key = "b30WeatherLastSuccessV3";
  const cache = (async () => { try { return (await chrome.storage.local.get(key))?.[key] || null; } catch { return null; } })();
  // Partial deliveries may arrive before document_idle or clock calibration.
  // Keep delivery order (and a hard bound) until the screen attaches.
  let subscriber = null, syncPending = false, syncSince = 0;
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
  function sync() {
    const now = performance.now();
    if (syncPending && now - syncSince < 12000) return;
    syncSince = now; syncPending = true;
    try { chrome.runtime.sendMessage({type:"B30_WEATHER_SYNC"}, result => {
      syncPending = false;
      if (!chrome.runtime.lastError) accept(result, "snapshot",now);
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
