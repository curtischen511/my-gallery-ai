// 上傳佇列：原檔存在 IndexedDB，斷網或關閉 App 後可接續。
import { CONFIG, mimeOf } from './config.js';
import { api, isRetryable, sleep } from './api.js';
import { idb } from './idb.js';
import { sha256, blobToBase64, exifDate, makeImageThumb, makePdfThumb, primeThumb } from './media.js';

const listeners = new Set();
let running = false;
let items = [];   // 記憶體中的佇列快照

export function onQueueChange(fn) { listeners.add(fn); fn(items); return () => listeners.delete(fn); }
const emit = () => listeners.forEach(fn => fn(items));

export async function loadQueue() {
  items = (await idb.all('queue')).sort((a, b) => a.createdAt - b.createdAt);
  emit();
  if (items.some(i => i.state !== 'done')) processQueue();
}

async function save(it) {
  await idb.put('queue', it);
  const i = items.findIndex(x => x.uploadId === it.uploadId);
  if (i >= 0) items[i] = it; else items.push(it);
  emit();
}

/** 準備檔案（雜湊、縮圖、EXIF），加入佇列 */
export async function enqueue(files, category, meta = {}, opts = {}) {
  const added = [];
  for (const file of files) {
    const mime = mimeOf(file);
    const it = {
      uploadId: 'U' + crypto.randomUUID().replace(/-/g, ''),
      name: file.name || 'photo.jpg', mime, size: file.size, category,
      meta: { ...meta }, ai: !!opts.ai, state: 'preparing', progress: 0, error: '', createdAt: Date.now() + added.length,
    };
    if (file.size > CONFIG.MAX_FILE_SIZE) { it.state = 'error'; it.error = '檔案超過 200MB'; await save(it); continue; }
    it.file = file;
    await save(it);
    try {
      it.hash = await sha256(file);
      if (mime.startsWith('image/')) {
        it.meta.eventDate = it.meta.eventDate || await exifDate(file);
        try {
          const t = await makeImageThumb(file);
          Object.assign(it, { thumb: t.blob, width: t.width, height: t.height });
        } catch { /* HEIC 等無法在此瀏覽器解碼：由後端以 Drive 縮圖補上 */ }
      } else if (mime === 'application/pdf') {
        try {
          const t = await makePdfThumb(file);
          Object.assign(it, { thumb: t.blob, width: t.width, height: t.height });
        } catch { /* 交由 Drive 縮圖 */ }
      }
      it.state = 'pending';
    } catch (e) {
      it.state = 'error'; it.error = '檔案讀取失敗：' + e.message;
    }
    await save(it);
    added.push(it);
  }
  processQueue();
  return added;
}

export async function retry(uploadId, opts = {}) {
  const it = items.find(i => i.uploadId === uploadId);
  if (!it) return;
  Object.assign(it, { state: 'pending', error: '' }, opts);
  await save(it);
  processQueue();
}

export async function remove(uploadId) {
  await idb.del('queue', uploadId);
  items = items.filter(i => i.uploadId !== uploadId);
  emit();
}

export async function clearDone() {
  for (const it of items.filter(i => i.state === 'done')) await idb.del('queue', it.uploadId);
  items = items.filter(i => i.state !== 'done');
  emit();
}

export async function processQueue() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const it = items.find(i => i.state === 'pending' || i.state === 'uploading' || i.state === 'waiting');
      if (!it) break;
      if (!navigator.onLine) { it.state = 'waiting'; it.error = '等待網路連線…'; await save(it); break; }
      await uploadOne(it);
      if (it.state === 'waiting') break;
    }
  } finally {
    running = false;
  }
}

async function uploadOne(it) {
  it.state = 'uploading'; it.error = '';
  await save(it);
  try {
    const begin = await api('upload.begin', {
      uploadId: it.uploadId, category: it.category, fileName: it.name, mimeType: it.mime,
      size: it.size, hash: it.hash, device: navigator.userAgent.slice(0, 100),
      allowDuplicate: !!it.allowDuplicate, restart: !!it.restart,
    });
    it.restart = false;
    if (begin.status === 'duplicate') {
      it.state = 'duplicate'; it.itemId = begin.itemId;
      it.error = `此檔案已收藏過（${begin.title || begin.itemId}）`;
      return save(it);
    }
    it.itemId = begin.itemId;
    if (begin.status !== 'registered') {
      let offset = begin.offset || 0;
      const chunk = begin.chunkSize || CONFIG.CHUNK_SIZE;
      while (offset < it.size) {
        it.progress = offset / it.size; await save(it);
        const data = await blobToBase64(it.file.slice(offset, offset + chunk));
        let r;
        try {
          r = await api('upload.chunk', { uploadId: it.uploadId, offset, data }, { retries: 1 });
        } catch (e) {
          if (e.code === 'SESSION_EXPIRED') { it.restart = true; throw e; }
          if (!isRetryable(e)) throw e;
          // 斷線後向 Drive 查詢實際收到的位置再續傳
          await sleep(1500);
          const st = await api('upload.status', { uploadId: it.uploadId }, { retries: 3 });
          if (st.status === 'expired') { it.restart = true; throw new Error('上傳工作階段已失效，將重新開始'); }
          offset = st.offset;
          continue;
        }
        if (r.done) break;
        offset = r.offset;
      }
    }
    it.progress = 1; await save(it);

    const fin = await api('upload.finish', {
      uploadId: it.uploadId,
      thumbData: it.thumb ? await blobToBase64(it.thumb) : '',
      thumbMime: it.thumb?.type || '',
      meta: { ...it.meta, width: it.width || 0, height: it.height || 0 },
    }, { retries: 3 });
    if (it.thumb && fin.item) await primeThumb(fin.item.ID, it.thumb);
    it.state = 'done'; it.item = fin.item;
    if (it.ai && fin.item) {
      it.aiState = 'running'; await save(it);
      try {
        const r = await api('ai.analyze', { id: fin.item.ID, markReview: true }, { retries: 0 });
        it.item = r.item; it.aiState = 'done';
      } catch (e) { it.aiState = 'failed'; it.aiError = e.message; }
    }
    delete it.file; // 完成後釋放原檔空間
    await save(it);
    window.dispatchEvent(new CustomEvent('mg:uploaded', { detail: fin.item }));
  } catch (e) {
    if (it.restart && (it.restarts || 0) < 2) {
      it.restarts = (it.restarts || 0) + 1;
      it.state = 'pending';
      return save(it);
    }
    if (isRetryable(e) || !navigator.onLine) {
      it.state = 'waiting'; it.error = (e.message || '網路中斷') + '，連線恢復後自動繼續';
      await save(it);
      scheduleRetry();
    } else {
      it.state = 'error'; it.error = e.message || String(e);
      await save(it);
    }
  }
}

let retryTimer;
function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(processQueue, 15000);
}
window.addEventListener('online', () => processQueue());
