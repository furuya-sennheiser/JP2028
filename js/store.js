// IndexedDB。照片存成 ArrayBuffer 而不是 Blob，避開 Safari 對 Blob 的老問題。

const DB = 'trip-shell';
let dbp = null;

function open() {
  dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('kv');
        db.createObjectStore('photos', { keyPath: 'id' }); // 參考圖；kind 是 'ticket' 的是票證
        db.createObjectStore('full');
        db.createObjectStore('thumb');
        db.createObjectStore('deleted'); // 刪掉的照片、註釋編號 → 時間
      }
      if (e.oldVersion < 2) db.createObjectStore('notes', { keyPath: 'id' }); // 註釋與連結
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbp = null; };
      db.onclose = () => { dbp = null; };
      resolve(db);
    };
    req.onerror = () => { dbp = null; reject(req.error); };
    req.onblocked = () => reject(new Error('資料庫被另一個分頁占用，請關掉其他分頁'));
  });
  return dbp;
}

// iOS 把 App 放到背景後偶爾會切斷連線，遇到時重開一次。
async function tx(stores, mode, fn, retry = true) {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const t = db.transaction(stores, mode);
      let out;
      const result = fn(...stores.map((s) => t.objectStore(s)));
      if (result instanceof IDBRequest) result.onsuccess = () => { out = result.result; };
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('寫入中斷'));
    });
  } catch (err) {
    if (retry && ['InvalidStateError', 'UnknownError'].includes(err?.name)) {
      dbp = null;
      return tx(stores, mode, fn, false);
    }
    if (err?.name === 'QuotaExceededError') throw new Error('儲存空間不足，請清出一些空間再試');
    throw err;
  }
}

export const getKV = (key) => tx(['kv'], 'readonly', (s) => s.get(key));
export const setKV = (key, value) => tx(['kv'], 'readwrite', (s) => { s.put(value, key); });

export const listPhotos = () => tx(['photos'], 'readonly', (s) => s.getAll());
export const getFull = (id) => tx(['full'], 'readonly', (s) => s.get(id));
export const getThumb = (id) => tx(['thumb'], 'readonly', (s) => s.get(id));
export const listDeleted = () => tx(['deleted'], 'readonly', (s) => s.getAllKeys());

/** rows：[{ meta, full, thumb }]，同一批要嘛全寫入、要嘛全不寫。 */
export const putPhotos = (rows) => tx(['photos', 'full', 'thumb', 'deleted'], 'readwrite', (p, f, t, d) => {
  for (const { meta, full, thumb } of rows) {
    p.put(meta);
    f.put(full, meta.id);
    t.put(thumb, meta.id);
    d.delete(meta.id);
  }
});

export const putMetas = (metas) => tx(['photos'], 'readwrite', (p) => { for (const m of metas) p.put(m); });

export const deletePhoto = (id) => tx(['photos', 'full', 'thumb', 'deleted'], 'readwrite', (p, f, t, d) => {
  p.delete(id); f.delete(id); t.delete(id); d.put(Date.now(), id);
});

export const listNotes = () => tx(['notes'], 'readonly', (s) => s.getAll());
export const putNotes = (notes) => tx(['notes', 'deleted'], 'readwrite', (s, d) => {
  for (const n of notes) { s.put(n); d.delete(n.id); }
});
export const deleteNote = (id) => tx(['notes', 'deleted'], 'readwrite', (s, d) => { s.delete(id); d.put(Date.now(), id); });
