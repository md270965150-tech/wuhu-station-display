// Critical voice state only. UI logs, SSE outbox, settings and speech audio
// remain in their own stores. Do not mirror permissions to two live writers.
(() => {
  "use strict";
  const JOURNAL = "b30VoiceTaskJournalV190", GRANTS = "b30VoiceTaskGrantsV1120";
  const HISTORY = "b30VoiceDepartureHistory", CORRECTIONS = "b30VoiceInferredDepartureCorrectionsV190";
  const KEYS = [JOURNAL, GRANTS, HISTORY, CORRECTIONS, "b30VoiceRecentVisitsV196", "b30VoiceAnnouncementDedupe"];
  const storeFor = key => key === JOURNAL ? "tasks" : key === HISTORY || key === CORRECTIONS ? "exits" : "state";
  let opening = null, previousRows = null;

  function transaction(db, stores, mode, body) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode, { durability: "strict" });
      let failure;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure || tx.error || new Error("voice-state-abort"));
      try { body(tx); } catch (error) {
        failure = error;
        try { tx.abort(); } catch { reject(error); }
      }
    });
  }

  async function connect(invalidate) {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("B30VoiceStateV1148", 1);
      req.onupgradeneeded = () => {
        for (const name of ["state","tasks","exits"]) req.result.createObjectStore(name);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // Explicit close() does not generate onclose. Invalidate the cached
    // connection on both paths, without starting two migrations concurrently.
    let readyForUse = false, closed = false;
    function disconnected() {
      closed = true;
      if (readyForUse) invalidate();
    }
    db.onversionchange = () => { disconnected(); db.close(); };
    db.onclose = disconnected;
    try {
      // The marker is stored in the legacy grant slot. If a rollback writes
      // its own checkpoint the next upgrade imports that state, not a stale DB.
      const marker = (await chrome.storage.local.get(GRANTS))[GRANTS]?.voiceState1148;
      if (marker) {
        let epoch;
        await transaction(db, ["state"], "readonly", tx => {
          tx.objectStore("state").get("epoch").onsuccess = e => { epoch = e.target.result; };
        });
        if (epoch !== marker) throw new Error("voice-state-migration-mismatch");
      } else {
        const old = await chrome.storage.local.get(KEYS);
        const epoch = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
        const rows = Array.isArray(old[JOURNAL]) ? old[JOURNAL].filter(r => r?.id) : [];
        await transaction(db, ["state","tasks","exits"], "readwrite", tx => {
          for (const name of ["state","tasks","exits"]) tx.objectStore(name).clear();
          for (const row of rows) tx.objectStore("tasks").put(row, row.id);
          for (const key of KEYS) if (key !== JOURNAL && old[key] !== undefined)
            tx.objectStore(storeFor(key)).put(old[key], key);
          tx.objectStore("state").put(epoch, "epoch");
        });
        // Publish only after the atomic import. Older readers cannot re-open
        // a migrated round. No new work is accepted before this write settles.
        await chrome.storage.local.set({
          [GRANTS]: { voiceState1148: epoch },
          [JOURNAL]: rows.map(r => r.phase === "terminal" ? r : {...r, phase:"terminal"})
        });
      }
      if (closed) throw new Error("voice-state-closed-during-open");
      readyForUse = true;
      return db;
    } catch (error) { db.close(); throw error; }
  }

  function ready() {
    if (!opening) {
      const invalidate = () => {
        if (opening !== owner) return;
        opening = null;
        previousRows = null;
      };
      const owner = connect(invalidate).catch(error => { invalidate(); throw error; });
      opening = owner;
    }
    return opening;
  }

  async function get(keys) {
    const db = await ready(), result = {};
    await transaction(db, [...new Set(keys.map(storeFor))], "readonly", tx => {
      for (const key of keys) {
        const store = tx.objectStore(storeFor(key));
        const req = key === JOURNAL ? store.getAll() : store.get(key);
        req.onsuccess = () => { result[key] = req.result; };
      }
    });
    return result;
  }

  async function set(values) {
    const owner = ready(), db = await owner, keys = Object.keys(values);
    // The manager serializes journal checkpoints and grants, including late
    // completions. Terminal rows are immutable: do not rewrite hours of old
    // visits on every new admission. Grant and journal still commit atomically.
    const next = values[JOURNAL] && new Map(values[JOURNAL].map(row => [row.id,row]));
    await transaction(db, [...new Set(keys.map(storeFor))], "readwrite", tx => {
      for (const key of keys) {
        const store = tx.objectStore(storeFor(key));
        if (key !== JOURNAL) { store.put(values[key], key); continue; }
        if (!previousRows) store.clear();
        else for (const id of previousRows.keys()) if (!next.has(id)) store.delete(id);
        for (const [id,row] of next) if (previousRows?.get(id) !== row) store.put(row,id);
      }
    });
    if (next && opening === owner) previousRows = next;
  }

  globalThis.B30VoiceStateStore = Object.freeze({ get, set });
})();
