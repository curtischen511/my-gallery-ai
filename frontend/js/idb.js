// IndexedDB：縮圖快取、上傳佇列、待上傳原檔（以 ArrayBuffer 保存位元組，App 關閉後仍保留）
import { CONFIG } from './config.js';
const DB_NAME = CONFIG.IDB_NAME;
const VERSION = 3;
let dbp;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'uploadId' });
      // iOS Safari 的 File 只是暫存檔參照，之後可能被系統清除（"The object can not be found here."）。
      // 因此選檔當下就把位元組複製一份存在這裡。
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      // 中尺寸預覽圖快取（點開大圖用）
      if (!db.objectStoreNames.contains('previews')) db.createObjectStore('previews');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const idb = {
  get: (store, key) => tx(store, 'readonly', s => s.get(key)),
  put: (store, val, key) => tx(store, 'readwrite', s => (key === undefined ? s.put(val) : s.put(val, key))),
  del: (store, key) => tx(store, 'readwrite', s => s.delete(key)),
  all: (store) => tx(store, 'readonly', s => s.getAll()),
  /** 一次交易讀多筆（比逐筆 get 快很多） */
  getMany: async (store, keys) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, 'readonly');
      const s = t.objectStore(store);
      const out = new Array(keys.length);
      keys.forEach((k, i) => { const r = s.get(k); r.onsuccess = () => { out[i] = r.result; }; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
    });
  },
  clear: (store) => tx(store, 'readwrite', s => s.clear()),
};
