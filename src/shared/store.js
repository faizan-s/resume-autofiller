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

  // save({ name, text, profile, file }) -> the new row (id assigned by the store). file is
  // { name, mime, dataUrl } or null; storing it lets a loaded version restore the resume-upload file.
  async function save(entry) {
    const db = await open();
    const row = { name: String(entry.name || 'resume').trim() || 'resume', text: String(entry.text || ''),
      profile: entry.profile || null, file: entry.file || null, savedAt: Date.now() };
    return new Promise((resolve, reject) => {
      const req = tx(db, 'readwrite').add(row);
      req.onsuccess = () => resolve({ ...row, id: req.result });
      req.onerror = () => reject(req.error);
    });
  }

  // get(id) -> the full row, or null. Used by RA:LOAD_VERSION to make one version the active resume.
  async function get(id) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const req = tx(db, 'readonly').get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  // listMeta() -> [{ id, name, hasFile, savedAt }] newest first. The panel dropdown renders this:
  // only metadata crosses to the UI, never resume text or file bytes.
  async function listMeta() {
    const rows = await list();
    return rows.map((r) => ({ id: r.id, name: r.name, hasFile: !!r.file, savedAt: r.savedAt }));
  }

  async function remove(id) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const req = tx(db, 'readwrite').delete(id);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  NS.store = { list, listMeta, get, save, remove, DB_NAME, STORE };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();