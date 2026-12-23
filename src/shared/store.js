// Resume version store: keeps several parsed resumes (each with its profile snapshot) in IndexedDB so
// the reviewer can switch between, say, a general and a backend-tailored resume. IndexedDB is chosen
// over chrome.storage.local because resume text + profile can exceed the quota and because versions
// are a list with per-item delete. All local; no network.
(() => {
  const NS = (globalThis.RAF ??= {});

  const DB_NAME = 'raf-resumes';
  const STORE = 'versions';
  const VERSION = 1;

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const os = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
          os.createIndex('byName', 'name', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function tx(db, mode) { return db.transaction(STORE, mode).objectStore(STORE); }

  // list() -> [{ id, name, savedAt, text, profile }] newest first.
  async function list() {
    const db = await open();
    return new Promise((resolve, reject) => {
      const req = tx(db, 'readonly').getAll();
      req.onsuccess = () => {
        const rows = (req.result || []).slice().sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  }

  // save({ name, text, profile }) -> the new row (id assigned by the store).
  async function save(entry) {
    const db = await open();
    const row = { name: String(entry.name || 'resume').trim() || 'resume', text: String(entry.text || ''),
      profile: entry.profile || null, savedAt: Date.now() };
    return new Promise((resolve, reject) => {
      const req = tx(db, 'readwrite').add(row);
      req.onsuccess = () => resolve({ ...row, id: req.result });
      req.onerror = () => reject(req.error);
    });
  }

  async function remove(id) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const req = tx(db, 'readwrite').delete(id);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  NS.store = { list, save, remove, DB_NAME, STORE };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();