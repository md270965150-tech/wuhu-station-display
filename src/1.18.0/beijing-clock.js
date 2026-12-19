/* Passenger clock: trusted UTC anchor + monotonic elapsed time. Never replaces Date. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else if (!root.B30BeijingClock) root.B30BeijingClock = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (env) {
  'use strict';
  const REFRESH_MS = 10 * 60 * 1000, RETRY_MS = 60 * 1000, HOLDOVER_MS = 24 * 60 * 60 * 1000, MESSAGE_TIMEOUT_MS = 4000;
  const hasMonotonic = typeof env.performance?.now === 'function';
  const mono = () => hasMonotonic ? env.performance.now() : env.Date.now();
  const initialMono = mono(), initialLocal = env.Date.now();
  const sessionId = String(env.crypto?.randomUUID?.() || (initialLocal + '-' + Math.random().toString(36).slice(2)));
  let anchor = null, inFlight = null, timer = null, lastError = '', lastResponseStatus = 'unavailable', destroyed = false;
  const subscribers = new Set();
  function validTime(value) { return Number.isFinite(value) && value >= 1577836800000 && value < 4102444800000; }
  function runtimeNow() { return Math.round(initialLocal + mono() - initialMono); }
  function status() {
    const elapsed = anchor ? mono() - anchor.mono : Infinity;
    // No persisted wall-clock offset is restored on a new page: the OS clock
    // may have changed while this page was closed.
    const usable = hasMonotonic && !!anchor && elapsed >= 0 && anchor.syncAgeAtAnchor + elapsed <= HOLDOVER_MS;
    return { ok: usable, hasTime: usable, calibrated: usable, sessionId,
      status: !usable ? anchor ? 'expired' : 'unavailable' : lastError || lastResponseStatus === 'holdover' || anchor.syncAgeAtAnchor + elapsed >= REFRESH_MS ? 'holdover' : 'synced',
      epochMs: usable ? Math.round(anchor.epochMs + elapsed) : null, syncedAt: anchor?.syncedAt || null,
      uncertaintyMs: usable ? Math.ceil(anchor.uncertaintyMs + elapsed * .0001) : null,
      source: usable ? 'https-date-consensus' : null, ...(lastError ? { error: lastError } : {}) };
  }
  function now() { return status().epochMs; }
  function capture() {
    const monotonicMs = mono();
    const current = status();
    return { at: current.epochMs, monotonicMs, sessionId, localAt: env.Date.now(),
      runtimeAt: Math.round(initialLocal + monotonicMs - initialMono),
      timeBasis: current.hasTime ? current.status : 'pending-network' };
  }
  function resolveCapture(value) {
    if (!value || typeof value !== 'object') return null;
    if (validTime(value.at)) return value.at;
    if (value.sessionId !== sessionId || !Number.isFinite(value.monotonicMs)
      || value.monotonicMs < initialMono || value.monotonicMs > mono() + 1 || !status().hasTime) return null;
    const resolved = anchor.epochMs + value.monotonicMs - anchor.mono;
    return validTime(resolved) ? Math.round(resolved) : null;
  }
  function notify() {
    const current = status();
    for (const listener of subscribers) { try { listener(current); } catch { /* A view must not break the clock. */ } }
  }
  let coldMiss = 0;
  function retryDelay(response) {
    if (anchor || !hasMonotonic || destroyed) return RETRY_MS;
    // Respect the background gate, including calls made while it was already
    // cooling down. A missing reply at startup gets at most two early checks.
    const left = response?.retryAfterMs;
    if (Number.isFinite(left) && left >= 0 && left <= RETRY_MS) return Math.max(1000, Math.ceil(left));
    if (response?.error === 'time-sources-disagree' || response?.error === 'extension-unavailable') return RETRY_MS;
    return coldMiss < 2 ? [5000, 15000][coldMiss++] : RETRY_MS;
  }
  function schedule(delay) {
    if (timer !== null) env.clearTimeout(timer);
    if (destroyed) return;
    timer = env.setTimeout(() => { timer = null; void refresh(); }, delay);
  }
  function requestTime(force) {
    return new Promise(resolve => {
      let done = false;
      const finish = value => { if (done) return; done = true; env.clearTimeout(watchdog); resolve(value); };
      const watchdog = env.setTimeout(() => finish({ ok: false, error: 'time-message-timeout' }), MESSAGE_TIMEOUT_MS);
      if (!env.chrome?.runtime?.id || typeof env.chrome.runtime.sendMessage !== 'function') { finish({ ok: false, error: 'extension-unavailable' }); return; }
      try {
        const result = env.chrome.runtime.sendMessage({ type: 'B30_GET_BEIJING_TIME', force: Boolean(force) }, response => {
          if (env.chrome.runtime.lastError) finish({ ok: false, error: 'time-message-failed' });
          else finish(response);
        });
        if (result?.then) result.then(response => { if (response !== undefined) finish(response); }, () => finish({ ok: false, error: 'time-message-failed' }));
      } catch { finish({ ok: false, error: 'time-message-failed' }); }
    });
  }
  function refresh(options = {}) {
    if (inFlight) return inFlight;
    if (destroyed) return Promise.resolve(status());
    const requestStarted = mono();
    inFlight = requestTime(options.force === true).then(response => {
      if (destroyed) return status();
      // A stalled page can dispatch the IPC callback before an overdue watchdog.
      const received = mono(), roundTrip = received - requestStarted;
      const valid = hasMonotonic && roundTrip >= 0 && roundTrip <= MESSAGE_TIMEOUT_MS && response?.ok === true && ['synced', 'holdover'].includes(response.status)
        && validTime(response.epochMs) && validTime(response.syncedAt)
        && Number.isFinite(response.uncertaintyMs) && response.uncertaintyMs >= 0
        && response.uncertaintyMs <= 60000
        && response.epochMs >= response.syncedAt - 3000
        && response.epochMs - response.syncedAt <= HOLDOVER_MS;
      if (valid) {
        coldMiss = 0;
        // epochMs was generated immediately before the background response.
        // The request may include HTTP waiting, so adding half the entire IPC
        // RTT here would count network travel twice. Retain a conservative
        // transport uncertainty instead.
        anchor = { mono: received, epochMs: response.epochMs, syncedAt: response.syncedAt,
          syncAgeAtAnchor: Math.max(0, response.epochMs - response.syncedAt),
          uncertaintyMs: response.uncertaintyMs + roundTrip };
        lastResponseStatus = response.status;
        lastError = response.status === 'holdover' ? String(response.error || 'network-refresh-unavailable') : '';
      } else {
        lastError = String(response?.error || 'untrusted-time-response').slice(0, 120);
      }
      notify();
      schedule(valid && response.status === 'synced' ? REFRESH_MS : retryDelay(response));
      return status();
    }).catch(error => {
      lastError = String(error?.message || error).slice(0, 120); notify(); schedule(retryDelay()); return status();
    }).finally(() => { inFlight = null; });
    return inFlight;
  }
  function subscribe(listener) { if (typeof listener !== 'function') return () => {}; subscribers.add(listener); return () => subscribers.delete(listener); }
  function onOnline() { void refresh({ force: true }); }
  function onVisible() { if (!env.document?.hidden) void refresh(); }
  env.addEventListener?.('online', onOnline);
  env.document?.addEventListener?.('visibilitychange', onVisible);
  const ready = refresh();
  function destroy() {
    destroyed = true; if (timer !== null) env.clearTimeout(timer); subscribers.clear();
    env.removeEventListener?.('online', onOnline); env.document?.removeEventListener?.('visibilitychange', onVisible);
  }
  return Object.freeze({ now, runtimeNow, capture, resolveCapture, status, subscribe, refresh, ready, destroy,
    constants: Object.freeze({ REFRESH_MS, RETRY_MS, HOLDOVER_MS, MESSAGE_TIMEOUT_MS }) });
});
