// 跨頁面共用狀態
import { api, cached, peekCached } from './api.js';
import { localCategories } from './data.js';

export const store = {
  home: null,          // 首頁資料（含分類 schema）
  categories: [],      // [{id,name,schema,count,coverItemId}]
  galleryState: null,  // 圖庫目前篩選條件（從底部導覽回到圖庫時沿用）
  lastList: [],        // 檢視器左右切換用的目前清單
};

// 還沒有任何資料時的分類清單（名稱固定），讓畫面不必等網路就能先畫出來
const FALLBACK_CATEGORIES = [
  ['food', '美食收藏'], ['quote', '名言金句'], ['photo', '美圖收藏'],
  ['ppt', 'PPT 收藏'], ['ui', 'UI 介面收藏'], ['travel', '旅遊紀錄'],
].map(([id, name], i) => ({ id, name, sort: i + 1, schema: [], count: 0, coverItemId: '', fallback: true }));

function setHome(d) {
  store.home = d;
  store.categories = d.categories;
}

/** 從本機資料庫或快取載入分類（同步、不連網） */
function loadHomeFromCache() {
  const lc = localCategories();
  if (lc.length) { store.categories = lc; return true; }
  if (store.home) return true;
  const old = peekCached('home', {});
  if (old && old.categories) { setHome(old); return true; }
  return false;
}

export function homeCached(onFresh, opts) {
  loadHomeFromCache();
  const c = cached('home', {}, d => { setHome(d); onFresh?.(d); }, opts);
  c.fresh.catch(() => {});
  return c;
}

export async function refreshHome(opts) {
  setHome(await api('home', {}, opts));
  return store.home;
}

/** 分類（含欄位 schema）：優先用記憶體或本機快取，都沒有才等網路 */
export async function ensureCategories(opts) {
  if (store.categories.length || loadHomeFromCache()) return store.categories;
  await refreshHome(opts);
  return store.categories;
}

/** 同步取得分類：沒有資料時回傳固定的六大分類（無 schema），並在背景更新 */
export function categoriesNow() {
  if (store.categories.length || loadHomeFromCache()) return store.categories;
  refreshHome().catch(() => {});
  return FALLBACK_CATEGORIES;
}

// 本機資料庫同步後，分類（名稱、欄位 schema）以它為準
window.addEventListener('mg:data', () => { const lc = localCategories(); if (lc.length) store.categories = lc; });

export const catName = id => (store.categories.length ? store.categories : FALLBACK_CATEGORIES).find(c => c.id === id)?.name || id;
export const catSchema = id => store.categories.find(c => c.id === id)?.schema || [];
