// 上傳草稿（V2.0-B4）：已選的照片與填到一半的資料存在手機的 IndexedDB，關閉 App 再開仍可接續。
// - 資料：meta store 的 'upload_draft'
// - 照片：files store，key 為 'D:<隨機碼>'（與上傳佇列的 'U…' 分開，佇列清理不會動到草稿）
// 草稿照片只有在「確認收藏並上傳」成功加入佇列、或使用者按「捨棄草稿」時才刪除，不會被自動清除。
import { idb } from './idb.js';

const KEY = 'upload_draft';
const FILE_PREFIX = 'D:';

export const blankFields = () => ({
  title: '', date: '', city: '', country: '', area: '', shop: '', address: '', mapUrl: '',
  tags: '', rating: 0, favorite: false, groupName: '',
});

/**
 * 記憶體中的草稿（上傳頁與首頁共用）。
 * files: [{ id, file, isImg, url }]；batch: 已送出的這一批 { id, category, n, group }（第 ⑤ 步顯示用）
 */
export const draft = {
  step: 1, category: '', files: [], f: blankFields(), group: null, ai: null, firstDate: '',
  batch: null, volatile: false,
};

let loaded = null;
let saveTimer = null;
let paused = false;

const stateOf = () => ({
  step: draft.step, category: draft.category, f: draft.f, group: draft.group, ai: draft.ai,
  firstDate: draft.firstDate, batch: draft.batch, fileIds: draft.files.map(x => x.id), updatedAt: Date.now(),
});

/** 開啟 App 後第一次進上傳頁（或首頁檢查草稿）時，從 IndexedDB 載入 */
export function loadDraft() {
  if (loaded) return loaded;
  loaded = (async () => {
    const s = await idb.get('meta', KEY).catch(() => null);
    if (!s) return;
    const ids = s.fileIds || [];
    const recs = ids.length ? await idb.getMany('files', ids).catch(() => []) : [];
    const files = [];
    ids.forEach((id, i) => {
      const r = recs[i];
      if (!r || !r.buf) return; // 找不到的照片略過（不影響其他張）
      const file = new File([r.buf], r.name || 'photo.jpg', { type: r.type || '', lastModified: r.lastModified || Date.now() });
      const isImg = /^image\//.test(file.type);
      files.push({ id, file, isImg, url: isImg ? URL.createObjectURL(file) : null });
    });
    Object.assign(draft, {
      step: s.step || 1, category: s.category || '', f: { ...blankFields(), ...(s.f || {}) },
      group: s.group ?? null, ai: s.ai ?? null, firstDate: s.firstDate || '', batch: s.batch || null, files,
    });
  })().catch(e => console.warn('草稿載入失敗', e));
  return loaded;
}

/** 捨棄記憶體中的草稿，重新從 IndexedDB 載入（送出失敗時還原用） */
export function reloadDraft() {
  draft.files.forEach(x => x.url && URL.revokeObjectURL(x.url));
  draft.files = [];
  loaded = null;
  return loadDraft();
}

/** 有沒有值得提醒的草稿（有照片才算） */
export async function draftSummary() {
  await loadDraft();
  return draft.files.length ? { category: draft.category, count: draft.files.length } : null;
}

/** 資料變更後呼叫：0.5 秒內的多次變更合併成一次寫入 */
export function scheduleSave() {
  if (paused) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
}

export async function saveNow() {
  clearTimeout(saveTimer);
  if (paused) return;
  await idb.put('meta', stateOf(), KEY).catch(e => console.warn('草稿儲存失敗', e));
}

/** 送出上傳期間暫停自動儲存（避免把「已清空」的草稿先寫進去，App 中途關閉時保留原草稿） */
export function pauseSave(v) { paused = v; if (v) clearTimeout(saveTimer); }

/** 加入一張照片：位元組立即存進 IndexedDB。回傳 false 表示空間不足，只留在記憶體 */
export async function addDraftFile(file) {
  const id = FILE_PREFIX + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const isImg = /^image\//.test(file.type);
  const entry = { id, file, isImg, url: isImg ? URL.createObjectURL(file) : null };
  draft.files.push(entry);
  try {
    await idb.put('files', { buf: await file.arrayBuffer(), name: file.name, type: file.type, lastModified: file.lastModified }, id);
    return true;
  } catch {
    draft.volatile = true;
    return false;
  }
}

export async function removeDraftFile(index) {
  const [x] = draft.files.splice(index, 1);
  if (!x) return;
  if (x.url) URL.revokeObjectURL(x.url);
  await idb.del('files', x.id).catch(() => {});
}

/** 刪除指定的草稿照片位元組（已加入上傳佇列後呼叫） */
export async function dropDraftFiles(ids) {
  for (const id of ids) await idb.del('files', id).catch(() => {});
}

/** 清空照片與欄位，保留分類（「繼續新增」或送出後） */
export function resetFields(step = 2) {
  draft.files.forEach(x => x.url && URL.revokeObjectURL(x.url));
  Object.assign(draft, { step, files: [], f: blankFields(), group: null, firstDate: '', volatile: false });
}

/** 捨棄整份草稿（照片與資料） */
export async function discardDraft() {
  const ids = draft.files.map(x => x.id);
  resetFields(draft.category ? 2 : 1);
  draft.batch = null;
  await dropDraftFiles(ids);
  await idb.del('meta', KEY).catch(() => {});
}
