// 上傳草稿（V2.0-B4）：已選的照片與填到一半的資料存在手機的 IndexedDB，關閉 App 再開仍可接續。
// - 資料：meta store 的 'upload_draft'
// - 照片：files store，key 為 'D:<隨機碼>'（與上傳佇列的 'U…' 分開，佇列清理不會動到草稿）
// 草稿照片只有在「確實存進上傳佇列」或「已上傳完成」或使用者按「捨棄草稿」時才刪除，不會被自動清除。
import { idb } from './idb.js';
import { makeImageThumb } from './media.js';

const KEY = 'upload_draft';
const FILE_PREFIX = 'D:';

export const blankFields = () => ({
  title: '', date: '', city: '', country: '', area: '', shop: '', address: '', mapUrl: '',
  tags: '', rating: 0, favorite: false, groupName: '',
});

/**
 * 記憶體中的草稿（上傳頁與首頁共用）。
 * files: [{ id, file, isImg, url }]（url：小縮圖，背景產生，產生前為 null；順序 = 組合內順序）
 * cover: 組合封面的草稿照片 id（V2.0-B5；空字串或已移除 = 第 1 張，請用 coverOf() 讀取）
 * batch: 已確認送出的這一批（第 ⑤ 步顯示用）{ id, category, n, group, groupTitle, doneAt }
 * submitting: 正在把照片逐張加入上傳佇列（會存進 IndexedDB，App 中途關閉時重開可接續）
 *   { batchId, category, meta, ai, group: {id,title}|null, n, order: {draftId: 第幾張}, ids: [尚未加入], held: [只在記憶體、等上傳完成] }
 * saveFailed: 最近一次寫入草稿資料失敗（畫面要提示，不可顯示「已儲存」）
 */
export const draft = {
  step: 1, category: '', files: [], f: blankFields(), group: null, ai: null, firstDate: '', cover: '',
  batch: null, submitting: null, volatile: false, saveFailed: false,
};

let loaded = null;
let saveTimer = null;

const stateOf = () => ({
  step: draft.step, category: draft.category, f: draft.f, group: draft.group, ai: draft.ai, cover: draft.cover,
  firstDate: draft.firstDate, batch: draft.batch, submitting: draft.submitting,
  fileIds: draft.files.map(x => x.id), updatedAt: Date.now(),
});

const toEntry = (id, file) => {
  const isImg = /^image\//.test(file.type);
  const entry = { id, file, isImg, url: null };
  if (isImg) queueThumb(entry);
  return entry;
};

/* ---------- 草稿小縮圖（V2.0-B5 速度優化） ----------
 * 以前直接用原圖的 objectURL 顯示，一次選 20 張 1200 萬畫素照片時，手機要同時解碼 20 張原圖，畫面會卡住很久。
 * 改成背景逐張產生約 240px 的小縮圖（一次 2 張），產生好的才顯示；原檔不變。 */
const THUMB_PX = 240;
const thumbWait = [];
let thumbBusy = 0;
function queueThumb(entry) {
  thumbWait.push(entry);
  pumpThumbs();
}
function pumpThumbs() {
  while (thumbBusy < 2 && thumbWait.length) {
    const entry = thumbWait.shift();
    if (entry.dead) continue;
    thumbBusy++;
    makeImageThumb(entry.file, THUMB_PX, 0.75)
      .then(t => {
        if (entry.dead) return;
        entry.url = URL.createObjectURL(t.blob);
        window.dispatchEvent(new CustomEvent('mg:draft-thumb', { detail: entry.id }));
      })
      .catch(() => { entry.thumbFailed = true; window.dispatchEvent(new CustomEvent('mg:draft-thumb', { detail: entry.id })); })
      .finally(() => { thumbBusy--; pumpThumbs(); });
  }
}
const dropEntry = x => { x.dead = true; if (x.url) URL.revokeObjectURL(x.url); x.url = null; };

/** 組合封面的草稿照片 id：設定的那張不在草稿裡（已移除）時，回到第 1 張 */
export function coverOf() {
  return draft.files.some(x => x.id === draft.cover) ? draft.cover : (draft.files[0]?.id || '');
}

/** 調整順序：把 id 那張移到第 to 個位置（0 起算） */
export function moveDraftFile(id, to) {
  const i = draft.files.findIndex(x => x.id === id);
  if (i < 0) return false;
  to = Math.max(0, Math.min(draft.files.length - 1, to));
  if (to === i) return false;
  const [x] = draft.files.splice(i, 1);
  draft.files.splice(to, 0, x);
  return true;
}

/** 依 id 清單重新排序（拖曳結束時用；清單外的照片保持在後面） */
export function setDraftOrder(ids) {
  const pos = new Map(ids.map((id, i) => [id, i]));
  draft.files.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
}

/** 從 IndexedDB 讀出一張草稿照片（找不到回傳 null） */
export async function readDraftFile(id) {
  const r = await idb.get('files', id).catch(() => null);
  if (!r || !r.buf) return null;
  return new File([r.buf], r.name || 'photo.jpg', { type: r.type || '', lastModified: r.lastModified || Date.now() });
}

/** 開啟 App 後第一次進上傳頁（或首頁檢查草稿）時，從 IndexedDB 載入 */
export function loadDraft() {
  if (loaded) return loaded;
  loaded = (async () => {
    const s = await idb.get('meta', KEY).catch(() => null);
    if (!s) return;
    const ids = s.fileIds || [];
    const recs = ids.length ? await idb.getMany('files', ids).catch(() => []) : [];
    const files = [];
    let missing = 0;
    ids.forEach((id, i) => {
      const r = recs[i];
      if (!r || !r.buf) { missing++; return; } // 找不到的照片略過（不影響其他張），並記下張數
      files.push(toEntry(id, new File([r.buf], r.name || 'photo.jpg', { type: r.type || '', lastModified: r.lastModified || Date.now() })));
    });
    Object.assign(draft, {
      step: s.step || 1, category: s.category || '', f: { ...blankFields(), ...(s.f || {}) },
      group: s.group ?? null, ai: s.ai ?? null, cover: s.cover || '', firstDate: s.firstDate || '', batch: s.batch || null,
      submitting: s.submitting || null, files, missingOnLoad: missing,
    });
  })().catch(e => console.warn('草稿載入失敗', e));
  return loaded;
}

/** 有沒有值得提醒的草稿（有照片才算） */
export async function draftSummary() {
  await loadDraft();
  return draft.files.length ? { category: draft.category, count: draft.files.length, step: draft.step } : null;
}

/** 資料變更後呼叫：0.5 秒內的多次變更合併成一次寫入 */
export function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
}

/** 立即寫入。回傳 true／false：寫入失敗時 draft.saveFailed = true，並發出 mg:draft-save 事件讓畫面提示 */
export async function saveNow() {
  clearTimeout(saveTimer);
  let ok = true;
  try { await idb.put('meta', stateOf(), KEY); }
  catch (e) { ok = false; console.warn('草稿儲存失敗', e); }
  if (draft.saveFailed !== !ok) {
    draft.saveFailed = !ok;
    window.dispatchEvent(new CustomEvent('mg:draft-save', { detail: { ok } }));
  }
  return ok;
}

/**
 * 加入一張照片：位元組立即存進 IndexedDB。
 * 回傳 'saved'（已存進手機）、'memory'（空間不足，只在記憶體）、'too-big'（超過 200MB，未加入）
 */
export async function addDraftFile(file, maxSize, buf) {
  if (maxSize && file.size > maxSize) return 'too-big';
  const id = FILE_PREFIX + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const entry = toEntry(id, file);
  draft.files.push(entry);
  try {
    await idb.put('files', { buf: buf || await file.arrayBuffer(), name: file.name, type: file.type, lastModified: file.lastModified }, id);
    return 'saved';
  } catch {
    draft.volatile = true;
    return 'memory';
  }
}

/** 以 id 移除一張草稿照片（不用索引：快速連點時才不會刪到別張） */
export async function removeDraftFile(id) {
  const i = draft.files.findIndex(x => x.id === id);
  if (i < 0) return;
  const [x] = draft.files.splice(i, 1);
  dropEntry(x);
  if (draft.cover === id) draft.cover = '';
  await idb.del('files', id).catch(() => {});
}

/** 把照片放回目前的草稿（加入佇列失敗時，照片不可消失） */
export function returnToDraft(id, file) {
  if (draft.files.some(x => x.id === id)) return;
  draft.files.push(toEntry(id, file));
}

/** 刪除指定的草稿照片位元組（已確實存進上傳佇列或已上傳完成後呼叫） */
export async function dropDraftFiles(ids) {
  for (const id of ids) await idb.del('files', id).catch(() => {});
}

/** 清空照片與欄位，保留分類（「繼續新增」或送出後） */
export function resetFields(step = 2) {
  draft.files.forEach(dropEntry);
  Object.assign(draft, { step, files: [], f: blankFields(), group: null, firstDate: '', cover: '', volatile: false });
}

/** 捨棄目前草稿（照片與資料）。正在送出的上一批（submitting）不受影響 */
export async function discardDraft() {
  const ids = draft.files.map(x => x.id);
  resetFields(draft.category ? 2 : 1);
  if (draft.batch?.doneAt) draft.batch = null;
  await dropDraftFiles(ids);
  return saveNow();
}
