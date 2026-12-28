// The player list saved in the browser between visits (IndexedDB: at 7 MB it no
// longer fits in sessionStorage, whose limit is about 5 MB). One entry per sport.
// Every call degrades quietly: with no storage (some private windows) the site
// just downloads the list, as if nothing had been saved.
let _db = null;
const clearListeners = new Set();

function openDb() {
  _db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("bp_boards", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("boards");
    req.onsuccess = () => {
      // Without this an open tab would block a later version's upgrade.
      req.result.onversionchange = () => { req.result.close(); _db = null; };
      resolve(req.result);
    };
    req.onerror = req.onblocked = () => reject(req.error);
  });
  return _db;
}

async function run(mode, action) {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("boards", mode), req = action(tx.objectStore("boards"));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("saved board unavailable:", err);
    return undefined;
  }
}

/** The saved { rows, ts, v }, or undefined. */
export const readBoard = key => run("readonly", s => s.get(key));
export const writeBoard = (key, value) => run("readwrite", s => s.put(value, key));
export const deleteBoard = key => run("readwrite", s => s.delete(key));

/** On sign-out: player data must not stay behind on a shared computer. */
export function clearSavedBoards() {
  clearListeners.forEach(fn => fn());
  return run("readwrite", s => s.clear());
}
export const onClearSavedBoards = fn => { clearListeners.add(fn); };
