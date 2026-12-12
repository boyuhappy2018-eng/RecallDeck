// Triple-layer durable persistence engine:
// 1. Native macOS Swift bridge (writes atomically to ~/Library/Application Support/RecallDeck/state.json)
// 2. IndexedDB (durable on iOS Safari PWA + desktop browsers, immune to small quota limits)
// 3. localStorage (instant sync fallback)
// Also detects restricted/ephemeral environments (like iOS Files QuickLook or sandboxed previews)
// and warns the user clearly instead of silently losing progress!

(function () {
  const LS_KEY = 'recalldeck_state_v2';
  const LEGACY_KEY = 'ib_econ_docx_48_flashcards_v1';
  const IDB_NAME = 'RecallDeckDB';
  const IDB_STORE = 'kv';
  const IDB_KEY = 'app_state_v2';

  let idbPromise = null;
  let storageBackend = 'checking'; // 'native' | 'idb+ls' | 'ls' | 'memory-only'
  let isPersistentGranted = false;
  let lastSavedAt = null;
  let saveInFlight = Promise.resolve();

  function hasNativeBridge() {
    return !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativeStore);
  }

  function openIDB() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('No IndexedDB'));
        return;
      }
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IDB open error'));
      } catch (err) {
        reject(err);
      }
    });
    return idbPromise;
  }

  async function idbGet(key) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, val) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function lsGet(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function lsSet(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (e) {
      return false;
    }
  }

  function requestNativeLoad() {
    return new Promise(resolve => {
      if (!hasNativeBridge()) return resolve(null);
      const cbName = '__rcNativeLoadCb_' + Date.now();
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
        window.webkit.messageHandlers.nativeStore.postMessage({ action: 'load', callback: cbName });
      } catch (e) {
        clearTimeout(timer);
        delete window[cbName];
        resolve(null);
      }
    });
  }

  function sendNativeSave(data) {
    if (!hasNativeBridge()) return false;
    try {
      window.webkit.messageHandlers.nativeStore.postMessage({
        action: 'save',
        payload: JSON.stringify(data)
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  async function loadAll() {
    // Request browser persistent storage (prevents Safari/Chrome eviction)
    if (navigator.storage && navigator.storage.persist) {
      try {
        isPersistentGranted = await navigator.storage.persist();
      } catch (e) {}
    }

    let nativeData = null;
    let idbData = null;
    let lsData = null;
    let idbAvailable = false;
    let lsAvailable = false;

    if (hasNativeBridge()) {
      nativeData = await requestNativeLoad();
    }

    try {
      idbData = await idbGet(IDB_KEY);
      idbAvailable = true;
    } catch (e) {
      idbAvailable = false;
    }

    try {
      localStorage.setItem('__rc_probe__', '1');
      localStorage.removeItem('__rc_probe__');
      lsAvailable = true;
      lsData = lsGet(LS_KEY);
    } catch (e) {
      lsAvailable = false;
    }

    if (hasNativeBridge()) {
      storageBackend = 'native';
    } else if (idbAvailable && lsAvailable) {
      storageBackend = 'idb+ls';
    } else if (idbAvailable) {
      storageBackend = 'idb';
    } else if (lsAvailable) {
      storageBackend = 'ls';
    } else {
      storageBackend = 'memory-only';
    }

    // Pick the newest valid snapshot across all available layers
    const candidates = [nativeData, idbData, lsData].filter(x => x && typeof x === 'object');
    candidates.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    let best = candidates[0] || null;

    // Also migrate legacy progress from original HTML if present and no v2 state exists yet
    let legacy = null;
    if (!best && lsAvailable) {
      legacy = lsGet(LEGACY_KEY);
    }

    return {
      data: best,
      legacy,
      backend: storageBackend,
      isPersistentGranted,
      isFileProtocol: location.protocol === 'file:' && !hasNativeBridge()
    };
  }

  function saveAll(stateObj) {
    const payload = { ...stateObj, savedAt: Date.now() };
    lastSavedAt = payload.savedAt;

    let ok = false;
    if (hasNativeBridge()) {
      if (sendNativeSave(payload)) ok = true;
    }
    if (lsSet(LS_KEY, payload)) ok = true;

    saveInFlight = saveInFlight.then(async () => {
      try {
        await idbSet(IDB_KEY, payload);
      } catch (e) {
        // Ignore if IDB unavailable
      }
    });

    return { ok, savedAt: lastSavedAt, backend: storageBackend };
  }

  function getStatus() {
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const isFile = location.protocol === 'file:' && !hasNativeBridge();
    return {
      backend: storageBackend,
      isPersistentGranted,
      isStandalone,
      isFile,
      lastSavedAt,
      isSafe: storageBackend === 'native' || (!isFile && (storageBackend === 'idb+ls' || storageBackend === 'idb' || storageBackend === 'ls'))
    };
  }

  window.RecallStorage = {
    loadAll,
    saveAll,
    getStatus,
    hasNativeBridge
  };
})();
