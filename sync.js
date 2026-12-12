// RecallDeck — Bidirectional Smart Merge & LAN Wi-Fi Sync Engine

(function () {
  function ts(val) {
    return typeof val === 'number' && !Number.isNaN(val) ? val : 0;
  }

  function mergeDeckProgress(deck, progA, progB) {
    if (!progA && !progB) return null;
    if (!progA) return JSON.parse(JSON.stringify(progB));
    if (!progB) return JSON.parse(JSON.stringify(progA));

    const resetA = ts(progA.resetAt);
    const resetB = ts(progB.resetAt);
    const studiedA = ts(progA.lastStudiedAt);
    const studiedB = ts(progB.lastStudiedAt);

    // If one side explicitly reset this deck AFTER the other side last studied, reset wins
    if (resetA > studiedB && resetA >= resetB) {
      return JSON.parse(JSON.stringify(progA));
    }
    if (resetB > studiedA && resetB > resetA) {
      return JSON.parse(JSON.stringify(progB));
    }

    const mSetA = new Set(progA.masteredIds || []);
    const mSetB = new Set(progB.masteredIds || []);
    const revA = progA.lastReviewedAt || {};
    const revB = progB.lastReviewedAt || {};
    const missA = progA.missedCounts || {};
    const missB = progB.missedCounts || {};
    const passA = progA.passCounts || {};
    const passB = progB.passCounts || {};

    const mergedMastered = [];
    const mergedRev = {};
    const mergedMiss = {};
    const mergedPass = {};

    for (const c of deck.cards) {
      const id = c.id;
      const tA = ts(revA[id]);
      const tB = ts(revB[id]);

      let isMastered = false;
      if (tA > tB) {
        isMastered = mSetA.has(id);
      } else if (tB > tA) {
        isMastered = mSetB.has(id);
      } else {
        // Equal or no timestamp (e.g. legacy migrated): union mastered
        isMastered = mSetA.has(id) || mSetB.has(id);
      }

      if (isMastered) mergedMastered.push(id);

      const maxT = Math.max(tA, tB);
      if (maxT > 0) mergedRev[id] = maxT;

      const maxMiss = Math.max(missA[id] || 0, missB[id] || 0);
      if (maxMiss > 0) mergedMiss[id] = maxMiss;

      const maxPass = Math.max(passA[id] || 0, passB[id] || 0);
      if (maxPass > 0) mergedPass[id] = maxPass;
    }

    // Take active session state from whichever device studied more recently
    const newer = studiedB > studiedA ? progB : progA;
    const validIds = new Set(deck.cards.map(c => c.id));
    const mergedMasteredSet = new Set(mergedMastered);

    let queue = (newer.quizQueue || []).filter(id => validIds.has(id));
    if (!newer.isRetestSession) {
      queue = queue.filter(id => !mergedMasteredSet.has(id));
    }

    return {
      masteredIds: mergedMastered,
      missedCounts: mergedMiss,
      passCounts: mergedPass,
      lastReviewedAt: mergedRev,
      currentSetId: newer.currentSetId || 1,
      phase: newer.phase || 'learn',
      quizQueue: queue,
      quizSessionTotal: newer.quizSessionTotal || 0,
      quizSessionPassed: newer.quizSessionPassed || 0,
      isRetestSession: !!newer.isRetestSession,
      hideAllDefs: !!newer.hideAllDefs,
      lastStudiedAt: Math.max(studiedA, studiedB) || null,
      resetAt: Math.max(resetA, resetB) || null
    };
  }

  function mergeAppData(localData, remoteData) {
    if (!remoteData || !Array.isArray(remoteData.decks)) {
      return localData;
    }
    if (!localData || !Array.isArray(localData.decks)) {
      return remoteData;
    }

    // 1. Merge deletedDeckIds tombstones
    const deleted = {};
    const delA = localData.deletedDeckIds || {};
    const delB = remoteData.deletedDeckIds || {};
    for (const k of new Set([...Object.keys(delA), ...Object.keys(delB)])) {
      deleted[k] = Math.max(ts(delA[k]), ts(delB[k]));
    }

    // 2. Merge decks map
    const deckMap = new Map();
    for (const d of localData.decks) {
      deckMap.set(d.id, d);
    }
    for (const d of remoteData.decks) {
      const existing = deckMap.get(d.id);
      if (!existing) {
        deckMap.set(d.id, d);
      } else {
        const tExisting = Math.max(ts(existing.updatedAt), ts(existing.createdAt));
        const tIncoming = Math.max(ts(d.updatedAt), ts(d.createdAt));
        if (tIncoming > tExisting) {
          deckMap.set(d.id, d);
        }
      }
    }

    // Filter out decks deleted more recently than their last update
    const mergedDecks = [];
    for (const d of deckMap.values()) {
      const delTime = ts(deleted[d.id]);
      const deckTime = Math.max(ts(d.updatedAt), ts(d.createdAt));
      if (delTime > deckTime) continue;
      mergedDecks.push(JSON.parse(JSON.stringify(d)));
    }

    // Safety: keep at least one deck if everything got deleted accidentally
    if (mergedDecks.length === 0 && localData.decks.length > 0) {
      mergedDecks.push(JSON.parse(JSON.stringify(localData.decks[0])));
    }

    // 3. Merge progress per surviving deck
    const mergedProgress = {};
    const pA = localData.progressByDeck || {};
    const pB = remoteData.progressByDeck || {};
    for (const deck of mergedDecks) {
      const mp = mergeDeckProgress(deck, pA[deck.id], pB[deck.id]);
      if (mp) mergedProgress[deck.id] = mp;
    }

    // 4. Active deck & theme from newer snapshot
    const remoteNewer = ts(remoteData.savedAt) > ts(localData.savedAt);
    const preferredActive = remoteNewer ? remoteData.activeDeckId : localData.activeDeckId;
    const activeExists = mergedDecks.some(d => d.id === preferredActive);

    return {
      version: 2,
      theme: (remoteNewer ? remoteData.theme : localData.theme) || 'light',
      activeDeckId: activeExists ? preferredActive : (mergedDecks[0] ? mergedDecks[0].id : null),
      decks: mergedDecks,
      progressByDeck: mergedProgress,
      deletedDeckIds: deleted,
      lanServerUrl: localData.lanServerUrl || remoteData.lanServerUrl || '',
      savedAt: Date.now()
    };
  }

  function getDefaultLanOrigin() {
    if (location.protocol === 'http:' && location.hostname && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      return location.origin;
    }
    if (location.protocol === 'http:' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      return location.origin;
    }
    return '';
  }

  async function syncWithMac(serverUrl, localAppData) {
    const base = String(serverUrl || '').replace(/\/+$/, '');
    if (!base) throw new Error('请先输入 Mac 局域网同步地址');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`${base}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appData: localAppData }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!json || !json.ok || !json.merged) {
        throw new Error(json && json.error ? json.error : '同步返回格式异常');
      }
      return json.merged;
    } catch (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') {
        throw new Error('连接超时：请确认手机与电脑在同一 Wi-Fi，且电脑端已打开 RecallDeck');
      }
      throw err;
    }
  }

  function requestNativeLanInfo() {
    return new Promise(resolve => {
      if (!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativeLan)) {
        return resolve(null);
      }
      const cbName = '__rcLanInfoCb_' + Date.now();
      const timer = setTimeout(() => {
        delete window[cbName];
        resolve(null);
      }, 1500);
      window[cbName] = function (jsonStr) {
        clearTimeout(timer);
        delete window[cbName];
        try {
          resolve(jsonStr ? JSON.parse(jsonStr) : null);
        } catch (e) {
          resolve(null);
        }
      };
      try {
        window.webkit.messageHandlers.nativeLan.postMessage({ action: 'info', callback: cbName });
      } catch (e) {
        clearTimeout(timer);
        delete window[cbName];
        resolve(null);
      }
    });
  }

  window.RecallSync = {
    mergeAppData,
    getDefaultLanOrigin,
    syncWithMac,
    requestNativeLanInfo
  };
})();
