// 跨頁面共用狀態
import { api, cached } from './api.js';

export const store = {
  home: null,          // 首頁資料（含分類 schema）
  categories: [],      // [{id,name,schema,count,coverItemId}]
  galleryState: null,  // 圖庫目前篩選條件（返回時保留）
  lastList: [],        // 檢視器左右切換用的目前清單
};

export function homeCached(onFresh) {
  const c = cached('home', {}, d => { store.home = d; store.categories = d.categories; onFresh?.(d); });
  if (c.old && !store.home) { store.home = c.old; store.categories = c.old.categories; }
  return c;
}

export async function refreshHome() {
  store.home = await api('home');
  store.categories = store.home.categories;
  return store.home;
}

export async function ensureCategories() {
  if (!store.categories.length) await refreshHome();
  return store.categories;
}

export const catName = id => store.categories.find(c => c.id === id)?.name || id;
export const catSchema = id => store.categories.find(c => c.id === id)?.schema || [];
