/**
 * V2.0-A 本機資料庫 + 增量同步
 *
 * - 手機保存一份雲端 Gallery 的鏡像（IndexedDB items），開 App、切頁、篩選都直接讀本機，不等網路
 * - 同步：第一次完整下載；之後只取 Updated_At 之後的變更（含刪除）；備份還原（dataEpoch 改變）時整份重抓
 * - 自己的寫入（編輯、刪除、上傳…）成功後立即套用到本機，再在背景同步一次
 * - 篩選、排序、組合折疊、首頁統計、餐廳小卡的計算方式與後端（Gallery.gs / Group.gs / Restaurant.gs）相同
 *
 * 事件：
 *   mg:data         本機資料有變更（畫面據此更新）
 *   mg:sync-status  同步狀態改變（detail = status()）
 */
import { api } from './api.js';
import { idb } from './idb.js';
import { normCity, normShop, areaFromAddress } from './geo.js';

const OVERLAP_MS = 2 * 60 * 1000;    // 增量同步往前重疊 2 分鐘（Updated_At 只到秒，避免漏掉同一秒的修改）
const PAGE = 500;
const AUTO_EVERY_MS = 5 * 60 * 1000; // 前景時每 5 分鐘同步一次
const STALE_MS = 30 * 1000;          // 回到 App 時，距上次同步超過 30 秒才同步

const items = new Map();   // ID → item（只放使用中與待確認）
let groups = new Map();    // ID → { ID, Title, Category, Cover_Item_ID }
let categories = [];
let meta = { lastSync: '', dataEpoch: '' };
let lastSyncAt = 0;        // 本機時間（毫秒），用於判斷是否需要再同步

const st = { state: 'idle', error: '', lastSync: '' };

/* ---------- 載入本機資料 ---------- */

let readyP = null;
export function ready() {
  if (!readyP) {
    readyP = (async () => {
      try {
        const [rows, m] = await Promise.all([idb.all('items'), idb.get('meta', 'state')]);
        (rows || []).forEach(r => { if (r && r.ID) items.set(r.ID, r); });
        if (m) {
          meta = { lastSync: m.lastSync || '', dataEpoch: m.dataEpoch || '' };
          groups = new Map((m.groups || []).map(g => [g.ID, g]));
          categories = m.categories || [];
          st.lastSync = meta.lastSync;
        }
      } catch (e) {
        console.warn('本機資料讀取失敗', e);
      }
    })();
  }
  return readyP;
}

/** 本機是否已有同步過的資料 */
export const hasData = () => !!meta.lastSync;
export const localCategories = () => categories;

/* ---------- 同步 ---------- */

export function status() {
  return { ...st, count: items.size, hasData: hasData() };
}
function setStatus(state, error = '') {
  st.state = state; st.error = error;
  window.dispatchEvent(new CustomEvent('mg:sync-status', { detail: status() }));
}
function emitData() {
  window.dispatchEvent(new CustomEvent('mg:data'));
}

/** 'yyyy-MM-ddTHH:mm:ss+08:00' 往前推 ms，維持相同時區格式（字串比較才正確） */
function shiftTime(s, ms) {
  const m = /([+-]\d\d:\d\d|Z)$/.exec(s);
  const tz = m ? m[1] : 'Z';
  const t = new Date(s).getTime();
  if (isNaN(t)) return '';
  const offMin = tz === 'Z' ? 0 : (tz[0] === '-' ? -1 : 1) * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(4, 6)));
  return new Date(t - ms + offMin * 60000).toISOString().slice(0, 19) + tz;
}

const isActive = r => r && (r.Status === 'active' || r.Status === 'pending_review');

let running = null;
let again = false;

/** 同步（同時只會有一個在執行；執行中又被要求時，結束後再跑一次） */
export function sync({ full = false } = {}) {
  if (running) { again = true; return running; }
  running = doSync(full)
    .catch(() => false)
    .finally(() => {
      running = null;
      if (again) { again = false; sync(); }
    });
  return running;
}

async function fetchAll(since) {
  let offset = 0, first = null;
  const rows = [];
  for (;;) {
    const r = await api('sync', { since, offset, limit: PAGE }, { retries: 2 });
    if (!first) first = r;
    rows.push(...r.items);
    offset += r.items.length;
    if (!r.items.length || offset >= first.total) break;
  }
  return { first, rows };
}

async function doSync(full) {
  await ready();
  if (!navigator.onLine) { setStatus('offline'); return false; }
  setStatus('syncing');
  try {
    let incremental = !full && !!meta.lastSync && !!meta.dataEpoch;
    let { first, rows } = await fetchAll(incremental ? shiftTime(meta.lastSync, OVERLAP_MS) : '');
    if (incremental && first.dataEpoch !== meta.dataEpoch) {
      // 雲端做過備份還原：整份重新下載
      incremental = false;
      ({ first, rows } = await fetchAll(''));
    }

    let changed = false;
    if (incremental) {
      const puts = [], dels = [];
      rows.forEach(r => {
        const cur = items.get(r.ID);
        if (isActive(r)) {
          if (cur && (cur.Version || 0) > (r.Version || 0)) return; // 本機已有較新的版本
          if (!cur || JSON.stringify(cur) !== JSON.stringify(r)) { items.set(r.ID, r); puts.push([r.ID, r]); changed = true; }
        } else if (cur) {
          items.delete(r.ID); dels.push(r.ID); changed = true;
        }
      });
      if (puts.length || dels.length) await idb.bulk('items', puts, dels);
    } else {
      const next = new Map(rows.filter(isActive).map(r => [r.ID, r]));
      changed = next.size !== items.size || [...next].some(([k, v]) => JSON.stringify(items.get(k)) !== JSON.stringify(v));
      await idb.replaceAll('items', [...next]);
      items.clear();
      next.forEach((v, k) => items.set(k, v));
    }

    const gNext = new Map((first.groups || []).map(g => [g.ID, g]));
    if (JSON.stringify([...gNext]) !== JSON.stringify([...groups])) { groups = gNext; changed = true; }
    if (JSON.stringify(first.categories) !== JSON.stringify(categories)) { categories = first.categories || []; changed = true; }

    meta = { lastSync: first.serverTime, dataEpoch: first.dataEpoch };
    await idb.put('meta', { ...meta, groups: [...groups.values()], categories }, 'state');
    lastSyncAt = Date.now();
    st.lastSync = meta.lastSync;
    setStatus('ok');
    if (changed) emitData();
    return changed;
  } catch (e) {
    setStatus(navigator.onLine ? 'error' : 'offline', e.message || String(e));
    throw e;
  }
}

let soonTimer = null;
/** 稍後同步（合併短時間內的多次寫入） */
export function syncSoon(ms = 1200) {
  clearTimeout(soonTimer);
  soonTimer = setTimeout(() => sync(), ms);
}

/* ---------- 自己的寫入：立即套用到本機 ---------- */

const NO_SYNC = new Set(['auth.login', 'auth.logout', 'ai.setKey', 'ai.diagnose', 'ai.status', 'backup.create',
  'place.lookup', 'group.suggestName', 'preview.build', 'upload.begin', 'upload.chunk', 'settings.get']);

function upsertLocal(r) {
  if (!r || !r.ID) return;
  const cur = items.get(r.ID);
  if (cur && (cur.Version || 0) > (r.Version || 0)) return;
  const { AI_Analysis, Upload_ID, File_Hash, ...row } = r; // 與同步資料相同的欄位
  if (isActive(row)) { items.set(row.ID, { ...cur, ...row }); idb.put('items', items.get(row.ID), row.ID).catch(() => {}); }
  else removeLocal([row.ID]);
}
function removeLocal(ids) {
  const dels = ids.filter(id => items.delete(id));
  if (dels.length) idb.bulk('items', [], dels).catch(() => {});
}

window.addEventListener('mg:api-write', e => {
  const { action, payload = {}, data } = e.detail || {};
  if (NO_SYNC.has(action)) return;
  let touched = true;
  if (action === 'update' || action === 'restore') upsertLocal(data);
  else if (action === 'upload.finish' || action === 'ai.analyze') upsertLocal(data && data.item);
  else if (action === 'delete') removeLocal([payload.id]);
  else if (action === 'items.delete') removeLocal(payload.itemIds || []);
  else if (action === 'restaurant.setCover') (data?.items || []).forEach(upsertLocal);
  else touched = false;
  if (touched) emitData();
  syncSoon();
});

/* ---------- 啟動與自動同步 ---------- */

let started = false;
export function start() {
  if (started) return;
  started = true;
  ready().then(() => { if (hasData()) emitData(); sync(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastSyncAt > STALE_MS) sync();
  });
  window.addEventListener('online', () => sync());
  window.addEventListener('offline', () => setStatus('offline'));
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, AUTO_EVERY_MS);
}

/** 登出：清除本機鏡像（照片資料屬於個人隱私） */
export async function clearLocal() {
  items.clear(); groups = new Map(); categories = []; meta = { lastSync: '', dataEpoch: '' };
  await Promise.all([idb.clear('items'), idb.del('meta', 'state')]).catch(() => {});
}

/* ---------- 查詢（與後端相同規則） ---------- */

const cmp = (a, b) => { a = String(a || ''); b = String(b || ''); return a < b ? -1 : a > b ? 1 : 0; };
export const get = id => items.get(id) || null;
/** 組合主檔（本機；同步後才有最新的封面） */
export const groupOf = id => groups.get(id) || null;
const allRows = () => [...items.values()];

const SORTS = {
  newest: (a, b) => cmp(b.Upload_Date, a.Upload_Date),
  oldest: (a, b) => cmp(a.Upload_Date, b.Upload_Date),
  rating: (a, b) => (b.Rating - a.Rating) || cmp(b.Upload_Date, a.Upload_Date),
  event: (a, b) => cmp(b.Event_Date || b.Upload_Date, a.Event_Date || a.Upload_Date),
};

/** 多條件篩選（對應後端 list_） */
export function query(p = {}) {
  let rows = allRows();
  if (p.category) {
    const cs = Array.isArray(p.category) ? p.category : [p.category];
    rows = rows.filter(r => cs.includes(r.Category));
  }
  if (p.favorite) rows = rows.filter(r => r.Is_Favorite);
  if (p.ratingMin) rows = rows.filter(r => r.Rating >= Number(p.ratingMin));
  if (p.country) rows = rows.filter(r => r.Country === p.country);
  if (p.city) rows = rows.filter(r => r.City === p.city);
  if (p.tags && p.tags.length) {
    rows = rows.filter(r => { const t = String(r.Tags || '').split(','); return p.tags.every(x => t.includes(x)); });
  }
  const day = s => String(s || '').slice(0, 10);
  if (p.uploadFrom) rows = rows.filter(r => day(r.Upload_Date) >= p.uploadFrom);
  if (p.uploadTo) rows = rows.filter(r => day(r.Upload_Date) <= p.uploadTo);
  if (p.eventFrom) rows = rows.filter(r => r.Event_Date && r.Event_Date >= p.eventFrom);
  if (p.eventTo) rows = rows.filter(r => r.Event_Date && r.Event_Date <= p.eventTo);
  if (p.q) {
    const words = String(p.q).toLowerCase().split(/\s+/).filter(Boolean);
    rows = rows.filter(r => {
      const hay = [r.Title, r.Description, r.Notes, r.Tags, r.Country, r.City, r.Location,
        r.Original_File_Name, JSON.stringify(r.Extra || {})].join(' ').toLowerCase();
      return words.every(w => hay.includes(w));
    });
  }
  rows.sort(SORTS[p.sort] || SORTS.newest);
  if (p.collapse) rows = collapseGroups(rows);
  return rows;
}

/** 同組只留一張代表（封面或順序最前），附上張數與組名（對應後端 collapseGroups_） */
function collapseGroups(rows) {
  const count = {};
  items.forEach(r => { if (r.Group_ID) count[r.Group_ID] = (count[r.Group_ID] || 0) + 1; });
  const first = {};
  rows.forEach(r => {
    if (!r.Group_ID) return;
    const f = first[r.Group_ID];
    const cover = groups.get(r.Group_ID)?.Cover_Item_ID;
    if (f && f.ID === cover) return;
    if (!f || r.ID === cover || (r.Group_Order || 0) < (f.Group_Order || 0)) first[r.Group_ID] = r;
  });
  const seen = {};
  const out = [];
  rows.forEach(r => {
    if (!r.Group_ID || count[r.Group_ID] < 2) { out.push(r); return; }
    if (seen[r.Group_ID]) return;
    seen[r.Group_ID] = true;
    out.push({ ...first[r.Group_ID], Group_Count: count[r.Group_ID], Group_Title: groups.get(r.Group_ID)?.Title || '' });
  });
  return out;
}

/** 首頁（對應後端 home_） */
export function home() {
  const rows = allRows();
  const byUpload = rows.slice().sort((a, b) => cmp(b.Upload_Date, a.Upload_Date));
  const byUpdate = rows.slice().sort((a, b) => cmp(b.Updated_At, a.Updated_At));
  return {
    total: rows.length,
    favoriteCount: rows.filter(r => r.Is_Favorite).length,
    categories: categories.map(c => {
      const list = byUpload.filter(r => r.Category === c.id);
      const cover = (c.coverItemId && list.find(r => r.ID === c.coverItemId)) || list.find(r => r.Thumbnail_File_ID) || null;
      return { ...c, count: list.length, coverItemId: cover ? cover.ID : '' };
    }),
    latest: byUpload.slice(0, 12),
    recent: byUpdate.slice(0, 12),
    favorites: byUpload.filter(r => r.Is_Favorite).slice(0, 12),
  };
}

/** 篩選面板（對應後端 facets_） */
export function facets() {
  const rows = allRows();
  const count = arr => arr.reduce((m, k) => { if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
  return {
    countries: count(rows.map(r => r.Country)),
    cities: count(rows.map(r => r.City)),
    tags: count(rows.flatMap(r => String(r.Tags || '').split(','))),
    eventYears: count(rows.map(r => String(r.Event_Date || '').slice(0, 4))),
  };
}

/** 某分類各標籤的使用次數（上傳表單「常用標籤」用；V2.0-B5） */
export function tagCounts(category) {
  const n = {};
  allRows().forEach(r => {
    if (category && r.Category !== category) return;
    String(r.Tags || '').split(/[,，\s]+/).forEach(t => { t = t.trim(); if (t) n[t] = (n[t] || 0) + 1; });
  });
  return n;
}

/** 某組合的全部圖片（對應後端 groupItems_） */
export function groupItems(gid) {
  const g = groups.get(gid);
  const list = allRows().filter(r => r.Group_ID === gid)
    .sort((a, b) => ((a.Group_Order || 0) - (b.Group_Order || 0)) || cmp(a.Upload_Date, b.Upload_Date));
  return { group: g || { ID: gid, Title: '' }, items: list };
}

/** 組合清單（移動用，對應後端 groupsList_） */
export function groupsList() {
  const count = {};
  items.forEach(r => { if (r.Group_ID) count[r.Group_ID] = (count[r.Group_ID] || 0) + 1; });
  return [...groups.values()].filter(g => count[g.ID])
    .sort((a, b) => cmp(b.Updated_At, a.Updated_At))
    .map(g => ({ id: g.ID, title: g.Title, category: g.Category, count: count[g.ID], coverItemId: g.Cover_Item_ID || '' }));
}

/** 標題只是檔名或相機預設名稱（對應後端 titleLooksAuto_） */
export function titleLooksAuto(r) {
  const t = String(r.Title || '').trim();
  if (!t) return true;
  if (t === String(r.Original_File_Name || '').replace(/\.[^.]+$/, '')) return true;
  return /^(img|dsc|dscn|pxl|photo|image|screenshot|screen ?shot|螢幕擷取畫面|截圖|s_+|line_|mvimg|wp_|pic|未命名)[-_ ]?[\d_-]*/i.test(t) ||
    /^[\d_\-\s.]+$/.test(t) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(t);
}
export function untitled(category) {
  return allRows().filter(r => (!category || r.Category === category) && titleLooksAuto(r))
    .sort((a, b) => cmp(b.Upload_Date, a.Upload_Date)).map(r => r.ID);
}

/* ---------- 美食 → 餐廳小卡（對應後端 restaurants_） ---------- */

function restArea(r) {
  const ex = r.Extra || {};
  return String(ex.area || '').trim() || areaFromAddress(ex.address || r.Location);
}

export function restaurants(p = {}) {
  const rows = allRows().filter(r => r.Category === 'food');
  const map = {};
  rows.forEach(r => {
    const ex = r.Extra || {};
    const name = String(ex.shop_name || '').trim();
    const key = name ? normShop(name) + '|' + normCity(r.City) : '__unknown__';
    const g = map[key] || (map[key] = {
      key, name: name || '未辨識店家', unknown: !name, items: [], cities: {}, areas: {}, types: {}, dishes: {},
      address: '', mapUrl: '', country: '', ratings: [], favorite: false, unconfirmed: false, last: '',
    });
    g.items.push(r);
    if (r.City) { const c = normCity(r.City); g.cities[c] = (g.cities[c] || 0) + 1; }
    const area = restArea(r);
    if (area) g.areas[area] = (g.areas[area] || 0) + 1;
    if (r.Country && !g.country) g.country = r.Country;
    if (ex.food_type) String(ex.food_type).split(/[、,，/]/).map(s => s.trim()).filter(Boolean)
      .forEach(t => { g.types[t] = (g.types[t] || 0) + 1; });
    if (ex.food_name) g.dishes[ex.food_name] = (g.dishes[ex.food_name] || 0) + 1;
    if (!g.address && (ex.address || r.Location)) g.address = ex.address || r.Location;
    if (!g.mapUrl && ex.map_url) g.mapUrl = ex.map_url;
    if (r.Rating) g.ratings.push(r.Rating);
    if (r.Is_Favorite) g.favorite = true;
    const fs = r.Field_Status || {};
    if (fs['Extra.shop_name'] === 'unconfirmed' || fs.City === 'unconfirmed') g.unconfirmed = true;
    const d = r.Event_Date || String(r.Upload_Date).slice(0, 10);
    if (d > g.last) g.last = d;
  });

  const top = obj => Object.keys(obj).sort((a, b) => obj[b] - obj[a]);
  let list = Object.values(map).map(g => {
    const byRating = g.items.slice().sort((a, b) => (b.Rating - a.Rating) || cmp(b.Upload_Date, a.Upload_Date));
    // 使用者指定的封面（Extra.rest_cover）優先，否則用評分最高的（與後端相同）
    const cover = g.items.find(r => r.Extra && r.Extra.rest_cover && r.Thumbnail_File_ID)
      || byRating.find(r => r.Thumbnail_File_ID) || byRating[0];
    return {
      key: g.key, name: g.name, unknown: g.unknown,
      city: top(g.cities)[0] || '', area: top(g.areas)[0] || '', country: g.country,
      types: top(g.types), dishes: top(g.dishes).slice(0, 12),
      address: g.address, mapUrl: g.mapUrl, count: g.items.length,
      avgRating: g.ratings.length ? Math.round(g.ratings.reduce((a, b) => a + b, 0) / g.ratings.length * 10) / 10 : 0,
      favorite: g.favorite, unconfirmed: g.unconfirmed, lastDate: g.last,
      coverItemId: cover ? cover.ID : '', itemIds: g.items.map(r => r.ID),
    };
  });

  const facet = fn => list.reduce((m, r) => { fn(r).forEach(v => { if (v) m[v] = (m[v] || 0) + 1; }); return m; }, {});
  const areas = {};
  list.forEach(r => {
    if (!r.city || !r.area) return;
    const m = areas[r.city] || (areas[r.city] = {});
    m[r.area] = (m[r.area] || 0) + 1;
  });
  const cities = facet(r => [r.city]);

  if (p.city) list = list.filter(r => r.city === normCity(p.city));
  if (p.area) list = list.filter(r => r.area === p.area);
  // 餐點類型只列出所選縣市／區域內有的（避免選到「桃園市＋只在台北的類型」而變成 0 間）
  const facets = { cities, types: facet(r => r.types), areas };
  if (p.type) list = list.filter(r => r.types.includes(p.type));
  if (p.q) {
    const q = String(p.q).toLowerCase();
    list = list.filter(r => [r.name, r.city, r.area, r.address, r.types.join(' '), r.dishes.join(' ')].join(' ').toLowerCase().includes(q));
  }
  const sorters = {
    recent: (a, b) => cmp(b.lastDate, a.lastDate),
    rating: (a, b) => (b.avgRating - a.avgRating) || (b.count - a.count),
    count: (a, b) => (b.count - a.count) || cmp(b.lastDate, a.lastDate),
  };
  list.sort((a, b) => (a.unknown - b.unknown) || (sorters[p.sort] || sorters.recent)(a, b));
  return { restaurants: list, facets, totalFood: rows.length };
}

/** 單一餐廳的照片（新到舊） */
export function restaurantItems(ids) {
  return ids.map(get).filter(Boolean)
    .sort((a, b) => cmp(b.Event_Date || b.Upload_Date, a.Event_Date || a.Upload_Date));
}
