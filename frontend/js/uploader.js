// 上傳佇列：選檔當下就把原檔位元組複製到 IndexedDB，斷網、關閉 App 或 iOS 清除暫存檔後仍可接續。
import { CONFIG, mimeOf } from './config.js';
import { api, isRetryable, sleep } from './api.js';
import { idb } from './idb.js';
import { sha256, blobToBase64, exifDate, makeImageThumb, makePdfThumb, primeThumb } from './media.js';
import { groupOf, ready as dataReady, sync as dataSync } from './data.js';

const listeners = new Set();
let running = false;
let items = [];            // 記憶體中的佇列快照（不含原檔位元組）
const removed = new Set(); // 使用者已移除：上傳中的流程不要再把它寫回來
const mem = new Map();     // uploadId → ArrayBuffer（本次開啟 App 期間的原檔，免重讀 IndexedDB）

export const LOST_FILE_MSG = '手機已清除這張圖片的暫存檔，請按「重新選擇」再選一次同一張圖片';

/** iOS 讀取已被清除的暫存檔時可能永遠不回應：逾時就視為遺失 */
function readWithTimeout(blob, ms = 8000) {
  return Promise.race([
    blob.arrayBuffer(),
    new Promise((_, reject) => setTimeout(() => {
      const e = new Error('file read timeout'); e.name = 'NotFoundError'; reject(e);
    }, ms)),
  ]);
}

let readyResolve;
/** 第一次從 IndexedDB 載入佇列完成（草稿對帳必須等佇列載入後才進行，否則會誤判為「不在佇列」） */
export const queueReady = new Promise(r => { readyResolve = r; });

export function onQueueChange(fn) { listeners.add(fn); fn(items); return () => listeners.delete(fn); }
const emit = () => listeners.forEach(fn => fn(items));

export async function loadQueue() {
  try { await loadQueueInner(); }
  finally { readyResolve(); } // 載入失敗也要放行，否則送出對帳與完成判定會永遠等待
  if (items.some(i => i.state !== 'done')) processQueue();
}
async function loadQueueInner() {
  items = (await idb.all('queue')).sort((a, b) => a.createdAt - b.createdAt);
  emit();
  // 舊版佇列（只存 File 參照）：檢查檔案是否還讀得到（同時檢查，每張最多等 8 秒）
  await Promise.all(items.filter(it => it.file && !it.hasData && it.state !== 'done').map(async it => {
    try { await storeData(it, await readWithTimeout(it.file)); delete it.file; }
    catch { markLost(it); }
    await save(it).catch(() => {});
  }));
  // 沒有原檔、也不是新版存法的未完成項目 → 視為遺失
  for (const it of items) {
    if (!['done', 'duplicate', 'error'].includes(it.state) && !it.hasData && !it.file && !mem.has(it.uploadId)) {
      const buf = await idb.get('files', it.uploadId).catch(() => null);
      if (!buf) { markLost(it); await save(it).catch(() => {}); }
    }
  }
  emit();
}

async function save(it) {
  if (removed.has(it.uploadId)) return;
  await idb.put('queue', it);
  const i = items.findIndex(x => x.uploadId === it.uploadId);
  if (i >= 0) items[i] = it; else items.push(it);
  emit();
}

async function storeData(it, buf) {
  mem.set(it.uploadId, buf);
  it.hasData = true;
  try { await idb.put('files', buf, it.uploadId); it.volatile = false; }
  catch { it.volatile = true; /* 空間不足：只留在記憶體，關閉 App 前要傳完 */ }
}

async function getData(it) {
  if (mem.has(it.uploadId)) return mem.get(it.uploadId);
  const buf = await idb.get('files', it.uploadId).catch(() => null);
  if (buf) { mem.set(it.uploadId, buf); return buf; }
  if (it.file) return readWithTimeout(it.file); // 舊版
  return null;
}

async function dropData(uploadId) {
  mem.delete(uploadId);
  await idb.del('files', uploadId).catch(() => {});
  await idb.del('files', uploadId + ':p').catch(() => {});
}

function markLost(it) {
  it.state = 'error'; it.lost = true; it.hasData = false; it.error = LOST_FILE_MSG;
  delete it.file;
}

const isLostError = e => e && (e.name === 'NotFoundError' || e.name === 'NotReadableError' ||
  /can ?not be found|could not be found|not readable/i.test(e.message || ''));

/** 讀檔、算雜湊、產生縮圖（不動原檔） */
async function prepare(it, file) {
  const buf = await file.arrayBuffer();          // 立刻複製位元組（iOS 暫存檔之後可能消失）
  const blob = new Blob([buf], { type: it.mime });
  it.size = buf.byteLength;
  it.hash = await sha256(blob);
  await storeData(it, buf);
  if (it.mime.startsWith('image/')) {
    it.meta.eventDate = it.meta.eventDate || await exifDate(new File([blob], it.name, { type: it.mime }));
    try { await setThumb(it, await makeImageThumb(blob)); } catch { /* HEIC 等無法解碼：由後端以 Drive 縮圖補上 */ }
    // 中尺寸預覽圖（長邊 1600px）：點開大圖時用，比原圖快很多。原圖已經很小就不用做
    if (buf.byteLength > 700 * 1024) {
      try {
        const pv = await makeImageThumb(blob, 1600, 0.85);
        if (pv.blob.size < buf.byteLength) {
          await idb.put('files', { buf: await pv.blob.arrayBuffer(), mime: pv.blob.type }, it.uploadId + ':p');
          it.hasPreview = true;
        }
      } catch { /* 交由後端用 Drive 縮圖補做 */ }
    }
  } else if (it.mime === 'application/pdf') {
    try { await setThumb(it, await makePdfThumb(blob)); } catch { /* 交由 Drive 縮圖 */ }
  }
}

async function setThumb(it, t) {
  it.thumbBuf = await t.blob.arrayBuffer();
  it.thumbType = t.blob.type;
  it.width = t.width; it.height = t.height;
}

export const thumbBlob = it => it.thumbBuf ? new Blob([it.thumbBuf], { type: it.thumbType || 'image/jpeg' })
  : (it.thumb instanceof Blob ? it.thumb : null);

/**
 * 加入佇列。opts.group = { id?, title } 時，這批檔案會合併成同一組（同一個 Drive 子資料夾）。
 * 分次加入同一組時（V2.0-B4 逐張送出）傳 opts.group.id、opts.groupOrder、opts.groupSize。
 * opts.batchId：第 ⑤ 步顯示用；opts.draftId：對應的草稿照片（重開 App 時對帳，避免重複送出）。
 * 回傳與 files 對齊的 [{ it, persisted }]：persisted = 佇列資料與原檔位元組都已確實寫入 IndexedDB。
 * 佇列資料無法寫入（例如空間不足）時，該張回傳 { it: null, persisted: false }，不會加入佇列。
 */
export async function enqueue(files, category, meta = {}, opts = {}) {
  const results = [];
  const groupSize = opts.groupSize || files.length;
  const group = opts.group && groupSize > 1
    ? { id: opts.group.id || 'S' + crypto.randomUUID().replace(/-/g, '').slice(0, 16), title: opts.group.title || '' } : null;
  let order = 0;
  for (const file of files) {
    const mime = mimeOf(file);
    const it = {
      uploadId: 'U' + crypto.randomUUID().replace(/-/g, ''),
      name: file.name || 'photo.jpg', mime, size: file.size, category,
      meta: { ...meta }, ai: !!opts.ai, state: 'preparing', progress: 0, error: '', createdAt: Date.now() + results.length,
      batchId: opts.batchId || '', draftId: opts.draftId || '',
    };
    if (group) {
      it.group = group; it.groupOrder = opts.groupOrder || ++order; it.groupSize = groupSize;
      if (opts.groupCover) it.groupCover = true; // V2.0-B5：使用者指定的組合封面
    }
    try {
      if (file.size > CONFIG.MAX_FILE_SIZE) {
        it.state = 'error'; it.error = '檔案超過 200MB'; it.rejected = true;
        await save(it); results.push({ it, persisted: false }); continue;
      }
      await save(it);
      try {
        await prepare(it, file);
        it.state = 'pending';
      } catch (e) {
        if (isLostError(e)) markLost(it);
        else { it.state = 'error'; it.error = '檔案讀取失敗：' + (e.message || e.name); }
      }
      await save(it);
      results.push({ it, persisted: !!it.hasData && !it.volatile && !it.lost });
    } catch (e) {
      // 佇列本身寫不進 IndexedDB：不留下半套的項目，交給呼叫端保留原始照片
      console.warn('加入佇列失敗', e);
      await remove(it.uploadId).catch(() => {});
      removed.delete(it.uploadId);
      results.push({ it: null, persisted: false, error: e });
    }
  }
  processQueue();
  return results;
}

/** 目前佇列（唯讀快照） */
export const queueItems = () => items;
/** 這次開啟 App 期間，原檔位元組是否還在記憶體（只存在記憶體的項目關閉 App 後會遺失） */
export const inMemory = uploadId => mem.has(uploadId);
/** 佇列項目已安全：已上傳完成，或原檔已確實存進手機 */
export const isSafe = it => !!it && (it.state === 'done' || (!!it.hasData && !it.volatile && !it.lost));

/** 暫存檔遺失後，讓使用者重新選擇同一張圖片 */
export async function replaceFile(uploadId, file) {
  const it = items.find(i => i.uploadId === uploadId);
  if (!it) return;
  it.name = file.name || it.name;
  it.mime = mimeOf(file);
  it.state = 'preparing'; it.error = ''; it.lost = false; it.restart = true; it.progress = 0;
  it.fileUploaded = false; it.unregistered = false;
  await save(it);
  try { await prepare(it, file); it.state = 'pending'; }
  catch (e) { it.state = 'error'; it.error = '檔案讀取失敗：' + (e.message || e.name); }
  await save(it);
  processQueue();
}

export async function retry(uploadId, opts = {}) {
  const it = items.find(i => i.uploadId === uploadId);
  if (!it) return;
  if (it.lost) return;
  Object.assign(it, { state: 'pending', error: '' }, opts);
  await save(it);
  processQueue();
}

export async function remove(uploadId) {
  removed.add(uploadId);
  await idb.del('queue', uploadId);
  await dropData(uploadId);
  items = items.filter(i => i.uploadId !== uploadId);
  emit();
}

/** 清除所有未完成（卡住、失敗、遺失）的項目 */
export async function clearUnfinished() {
  for (const it of items.filter(i => i.state !== 'done')) { removed.add(it.uploadId); await idb.del('queue', it.uploadId); await dropData(it.uploadId); }
  items = items.filter(i => i.state === 'done');
  emit();
}

export async function clearDone() {
  for (const it of items.filter(i => i.state === 'done')) { await idb.del('queue', it.uploadId); await dropData(it.uploadId); }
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
  it.state = 'uploading'; it.error = ''; it.unregistered = false;
  await save(it);
  try {
    let data;
    try { data = await getData(it); } catch (e) { if (isLostError(e)) { markLost(it); return save(it); } throw e; }
    if (!data) { markLost(it); return save(it); }
    const file = new Blob([data], { type: it.mime });

    const begin = await api('upload.begin', {
      uploadId: it.uploadId, category: it.category, fileName: it.name, mimeType: it.mime,
      size: file.size, hash: it.hash, device: navigator.userAgent.slice(0, 100),
      allowDuplicate: !!it.allowDuplicate, restart: !!it.restart,
      group: it.group ? { id: it.group.id, title: it.group.title } : null,
    });
    it.restart = false;
    if (begin.status === 'duplicate') {
      it.state = 'duplicate'; it.itemId = begin.itemId;
      it.error = `此檔案已收藏過（${begin.title || begin.itemId}）`;
      return save(it);
    }
    it.itemId = begin.itemId;
    // 依後端實際狀態判斷原檔是否已在雲端（重傳時不可沿用上次的判斷，避免誤顯示「登記資料中」）
    it.fileUploaded = begin.status === 'file_uploaded' || begin.status === 'registered';
    if (begin.status !== 'registered') {
      let offset = begin.offset || 0;
      const chunk = begin.chunkSize || CONFIG.CHUNK_SIZE;
      while (offset < file.size) {
        it.progress = offset / file.size; await save(it);
        const b64 = await blobToBase64(file.slice(offset, offset + chunk));
        let r;
        try {
          r = await api('upload.chunk', { uploadId: it.uploadId, offset, data: b64 }, { retries: 1 });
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
    // 原檔已完整在 Drive。接下來若登記失敗，顯示「待完成登記」；重試時後端回 file_uploaded，不會重傳圖片
    it.progress = 1; it.fileUploaded = true; await save(it);

    const tb = thumbBlob(it);
    const pv = it.hasPreview ? await idb.get('files', it.uploadId + ':p').catch(() => null) : null;
    const pvBlob = pv && pv.buf ? new Blob([pv.buf], { type: pv.mime }) : null;
    const fin = await api('upload.finish', {
      uploadId: it.uploadId,
      thumbData: tb ? await blobToBase64(tb) : '',
      thumbMime: tb?.type || '',
      previewData: pvBlob ? await blobToBase64(pvBlob) : '',
      previewMime: pvBlob?.type || '',
      meta: { ...it.meta, width: it.width || 0, height: it.height || 0 },
      groupOrder: it.groupOrder || 0,
    }, { retries: 3 });
    if (tb && fin.item) await primeThumb(fin.item.ID, tb);
    if (pv && pv.buf && fin.item) await idb.put('previews', pv, fin.item.ID).catch(() => {}); // 剛上傳的圖點開立即顯示
    it.state = 'done'; it.item = fin.item; it.unregistered = false; it.error = '';
    await dropData(it.uploadId); // 完成後釋放原檔空間
    delete it.file; it.hasData = false;
    await save(it);
    window.dispatchEvent(new CustomEvent('mg:uploaded', { detail: fin.item }));
    await setCoverAfter(it); // 自己處理錯誤：封面設定失敗不影響這張照片的「完成」狀態（C 審查 #2）
    await runAiAfter(it);
  } catch (e) {
    if (isLostError(e)) { markLost(it); return save(it); }
    if (it.restart && (it.restarts || 0) < 2) {
      it.restarts = (it.restarts || 0) + 1;
      it.state = 'pending';
      return save(it);
    }
    // 圖片已上傳、資料登記失敗：絕不顯示成功，標成「待完成登記」
    it.unregistered = !!it.fileUploaded;
    const pre = it.unregistered ? '待完成登記（圖片已在雲端，資料尚未登記）：' : '';
    if (isRetryable(e) || !navigator.onLine) {
      it.state = 'waiting'; it.error = pre + (e.message || '網路中斷') + '，連線恢復後自動繼續';
      await save(it);
      scheduleRetry();
    } else {
      it.state = 'error'; it.error = pre + (e.message || String(e));
      await save(it);
    }
  }
}

/* ---------- 組合封面（V2.0-B5） ----------
 * 封面那張上傳並登記完成後立即設定（不等整組、與 AI 無關；C 審查 #1）。
 * 封面是第 1 張時不需設定（圖庫預設就顯示順序第一張）。
 * 失敗時記 coverPending，於網路恢復、App 重新開啟、使用者按「重試設定封面」時再試；自動重試最多 3 次。
 * 重試前若雲端已經有封面（例如使用者在檢視器手動改過），放棄重試，不覆蓋（C 審查 #10）。 */
const COVER_TRIES = 3;
async function setCoverAfter(it, { manual = false } = {}) {
  if (!it.group || !it.groupCover || it.coverSet || !it.item || it.state !== 'done') return;
  if (it.groupOrder === 1) { it.coverSet = true; it.coverPending = false; return save(it).catch(() => {}); }
  if (!manual && (it.coverTries || 0) >= COVER_TRIES) return;
  if (it.coverTries) {
    const cur = groupOf(it.group.id)?.Cover_Item_ID;
    if (cur && cur !== it.item.ID) { it.coverPending = false; it.coverSkipped = true; return save(it).catch(() => {}); }
  }
  it.coverTries = (it.coverTries || 0) + 1;
  try {
    await api('group.setCover', { id: it.group.id, itemId: it.item.ID }, { retries: 1, timeout: 30000 });
    it.coverSet = true; it.coverPending = false; it.coverError = '';
    window.dispatchEvent(new CustomEvent('mg:uploaded', { detail: it.item }));
  } catch (e) {
    it.coverPending = true;
    // 白話說明（不直接顯示技術訊息）
    it.coverError = isRetryable(e) || !navigator.onLine ? '網路不穩定' : '伺服器暫時無法處理';
  }
  await save(it).catch(() => {});
}

/** 重試尚未設定成功的組合封面（網路恢復、App 啟動時自動呼叫；manual = 使用者按「重試」） */
// 同一時間只跑一次（網路恢復、App 啟動、手動按鈕可能同時觸發；C 完成審查 #4）
let coverRun = null;
export function retryCovers({ manual = false, uploadId } = {}) {
  if (coverRun) return coverRun.then(() => (manual ? retryCovers({ manual, uploadId }) : undefined));
  coverRun = (async () => {
    // 先等本機資料庫載入：重試前要看雲端是否已有使用者手動選的封面（C 完成審查 #3）
    const pending = items.filter(x => x.coverPending && (!uploadId || x.uploadId === uploadId));
    if (!pending.length) return;
    await dataReady().catch(() => {});
    await dataSync().catch(() => {}); // 取得最新的組合封面（可能已在別台裝置或檢視器改過）
    for (const it of pending) {
      if (!navigator.onLine) return;
      await setCoverAfter(it, { manual });
    }
  })().finally(() => { coverRun = null; emit(); });
  return coverRun;
}

/** AI：單張直接分析；同一組等全部傳完，只分析封面那張（沒指定則第一張），再把結果帶入同組其他張 */
/**
 * 逐張送出時，有照片沒能加入（放回草稿或找不到）：把這一組的張數改成實際加入的張數，
 * 否則「整組完成才 AI」會永遠等不到缺少的成員（V2.0-B4.1，C 複審 N2）
 */
export async function resizeGroup(groupId, n) {
  const members = items.filter(x => x.group && x.group.id === groupId);
  if (!members.length) return;
  for (const m of members) if (m.groupSize !== n) { m.groupSize = n; await save(m).catch(() => {}); }
  emit();
  const done = members.find(x => x.state === 'done' && x.item);
  if (done && done.ai) await runAiAfter(done);
}

async function runAiAfter(it) {
  if (!it.ai || !it.item) return;
  if (!it.group) {
    it.aiState = 'running'; await save(it);
    try {
      const r = await api('ai.analyze', { id: it.item.ID, autoApply: true }, { retries: 0 });
      it.item = r.item; it.aiState = 'done';
    } catch (e) { it.aiState = 'failed'; it.aiError = e.message; }
    return save(it);
  }
  const members = items.filter(x => x.group && x.group.id === it.group.id);
  if (members.length < (it.groupSize || 0) || members.some(x => x.state !== 'done' && x.state !== 'duplicate' && x.state !== 'error')) return;
  const done = members.filter(x => x.state === 'done' && x.item).sort((a, b) => a.groupOrder - b.groupOrder);
  if (!done.length || done.some(x => x.aiState)) return;
  const target = done.find(x => x.groupCover) || done[0]; // V2.0-B5：使用者決定 AI 分析組合封面
  for (const m of done) { m.aiState = 'running'; await save(m); }
  try {
    const r = await api('ai.analyze', { id: target.item.ID, autoApply: true, propagate: true }, { retries: 0 });
    for (const m of done) { m.aiState = 'done'; if (m === target) m.item = r.item; await save(m); }
    window.dispatchEvent(new CustomEvent('mg:uploaded', { detail: r.item }));
  } catch (e) {
    for (const m of done) { m.aiState = 'failed'; m.aiError = e.message; await save(m); }
  }
}

let retryTimer;
function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(processQueue, 15000);
}
window.addEventListener('online', () => { processQueue(); retryCovers(); });
