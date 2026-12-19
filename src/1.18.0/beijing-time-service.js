/* HTTPS server-Date consensus. This is second-level civil time, not precision NTP. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.B30BeijingTimeService = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (env) {
  'use strict';
  const REFRESH_MS = 10 * 60 * 1000, RETRY_MS = 60 * 1000, HOLDOVER_MS = 24 * 60 * 60 * 1000;
  const TIMEOUT_MS = 2500, MAX_RTT_MS = 2500, MAX_DISAGREEMENT_MS = 3000;
  // These origins are already in the extension's explicit host permissions.
  const SOURCES = Object.freeze([
    'https://www.gov.cn/lianbo/YAOWENLIEBIAO.json',
    'https://www.news.cn/world/jsxw/index.html',
  ]);
  const mono = () => typeof env.performance?.now === 'function' ? env.performance.now() : env.Date.now();
  let coldMiss = 0;
  let anchor = null, inFlight = null, nextAttemptMono = -Infinity, lastError = '', diagnostics = [];
  function numericTime(value) { return Number.isFinite(value) && value >= 1577836800000 && value < 4102444800000; }
  function state() {
    const at = mono(), elapsed = anchor ? at - anchor.mono : Infinity;
    const usable = !!anchor && elapsed >= 0 && elapsed <= HOLDOVER_MS;
    if (!usable) return { ok: false,
      retryAfterMs: Number.isFinite(nextAttemptMono) ? Math.ceil(Math.max(0, nextAttemptMono - at)) : null, epochMs: null, syncedAt: anchor?.syncedAt || null, uncertaintyMs: null,
      status: anchor ? 'expired' : 'unavailable', source: 'https-date-consensus', error: lastError || 'not-yet-synchronized', sources: diagnostics.map(row => ({ ...row })) };
    return { ok: true, epochMs: Math.round(anchor.epochMs + elapsed), syncedAt: anchor.syncedAt,
      uncertaintyMs: Math.ceil(anchor.uncertaintyMs + elapsed * .0001),
      status: lastError || elapsed >= REFRESH_MS ? 'holdover' : 'synced', source: 'https-date-consensus',
      ...(lastError ? { error: lastError } : {}), sources: diagnostics.map(row => ({ ...row })) };
  }
  async function probe(source) {
    const started = mono();
    const controller = new env.AbortController();
    let timer;
    const operation = (async () => {
      const url = new env.URL(source);
      // Unique cache key + no-store + explicit Age validation: do not let an old
      // cached page's Date header masquerade as current time.
      url.searchParams.set('_b30_time', env.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));
      const response = await env.fetch(url.href, { method: 'HEAD', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal });
      const ended = mono(), rtt = ended - started;
      if (!response.ok) throw new Error('http-' + response.status);
      const finalUrl = new env.URL(response.url || url.href);
      if (finalUrl.protocol !== 'https:' || finalUrl.origin !== url.origin || response.redirected === true) throw new Error('redirect-rejected');
      if (!Number.isFinite(rtt) || rtt < 0 || rtt > MAX_RTT_MS) throw new Error('roundtrip-too-long');
      const age = response.headers?.get?.('age');
      if (age !== null && age !== undefined && (!/^\d+$/.test(String(age).trim()) || Number(age) > 0)) throw new Error('stale-cache-date');
      const raw = response.headers?.get?.('date');
      if (typeof raw !== 'string' || !/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) 20\d{2} \d{2}:\d{2}:\d{2} GMT$/.test(raw)) throw new Error('missing-or-invalid-date');
      const date = env.Date.parse(raw);
      if (!numericTime(date) || new Date(date).toUTCString() !== raw) throw new Error('date-out-of-range');
      // HTTP Date is rounded to seconds. Use the middle of that second and
      // compensate half RTT; retain uncertainty instead of claiming exact ms.
      return { source, ok: true, ended, rttMs: Math.round(rtt), epochMs: date + 500 + rtt / 2,
        uncertaintyMs: 500 + rtt / 2, headerDate: raw };
    })();
    const timeout = new Promise((_, reject) => {
      timer = env.setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, TIMEOUT_MS);
    });
    try { return await Promise.race([operation, timeout]); }
    catch (error) { return { source, ok: false, error: String(error?.message || error).slice(0, 120) }; }
    finally { env.clearTimeout(timer); }
  }
  async function synchronize() {
    const samples = await Promise.all(SOURCES.map(probe));
    diagnostics = samples.map(({ ended, epochMs, uncertaintyMs, ...row }) => row);
    const nowMono = mono();
    if (samples.length !== 2 || samples.some(row => !row.ok)) {
      lastError = 'time-source-unavailable';
      // Only two early cold-start retries for a transient miss. No acceleration
      // for HTTP errors, untrusted dates, conflicting clocks or holdover.
      const transient = !anchor && samples.length === 2 && samples.every(row =>
        row.ok || /^(timeout|roundtrip-too-long|failed to fetch|networkerror|load failed|network|offline|the operation was aborted)/i.test(row.error));
      const delay = transient && coldMiss < 2 ? [5000, 15000][coldMiss++] : RETRY_MS;
      if (!transient) coldMiss = 2;
      nextAttemptMono = nowMono + delay;
      return state();
    }
    const times = samples.map(row => row.epochMs + nowMono - row.ended);
    const disagreement = Math.abs(times[0] - times[1]);
    if (disagreement > MAX_DISAGREEMENT_MS) {
      coldMiss = 2; lastError = 'time-sources-disagree'; nextAttemptMono = nowMono + RETRY_MS; return state();
    }
    const epochMs = (times[0] + times[1]) / 2;
    anchor = { mono: nowMono, epochMs, syncedAt: Math.round(epochMs),
      uncertaintyMs: Math.max(...samples.map(row => row.uncertaintyMs)) + disagreement / 2 };
    coldMiss = 0; lastError = ''; nextAttemptMono = nowMono + REFRESH_MS;
    return state();
  }
  function getTime(options = {}) {
    if (typeof env.performance?.now !== 'function') return Promise.resolve({ ok: false, status: 'unavailable', error: 'monotonic-clock-unavailable' });
    if (inFlight) return inFlight;
    if (!options.force && mono() < nextAttemptMono) return Promise.resolve(state());
    inFlight = synchronize().catch(error => {
      lastError = String(error?.message || error).slice(0, 120);
      nextAttemptMono = mono() + RETRY_MS; return state();
    }).finally(() => { inFlight = null; });
    return inFlight;
  }
  return Object.freeze({ getTime, now: () => state().epochMs, status: state, constants: Object.freeze({ REFRESH_MS, RETRY_MS, HOLDOVER_MS, TIMEOUT_MS, MAX_DISAGREEMENT_MS }) });
});
