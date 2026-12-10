// 縣市／區域按鈕選擇、店名建議（來自已收藏的餐廳）、店家地址查詢（Gemini + Google 搜尋）
import { h, toast } from './ui.js';
import { api } from './api.js';
import * as data from './data.js';

import { TW_CITIES, areaFromAddress, normCity } from './geo.js';
export { TW_CITIES, areaFromAddress };

function datalist(id) {
  let dl = document.getElementById(id);
  if (!dl) { dl = h('datalist', { id }); document.body.appendChild(dl); }
  return dl;
}

/* ---------- 縣市／區域：點按鈕選擇 ---------- */
const RECENT_CITIES = 'mg_recent_cities';
const COMMON_CITIES = ['台北市', '新北市', '桃園市', '新竹市', '台中市', '台南市', '高雄市'];

/** 記住最近用過的縣市（上傳、儲存時呼叫），之後排在最前面 */
export function rememberCity(c) {
  c = normCity(c);
  if (!c) return;
  const list = [c, ...recentCities().filter(x => x !== c)].slice(0, 6);
  localStorage.setItem(RECENT_CITIES, JSON.stringify(list));
}
function recentCities() {
  try { return JSON.parse(localStorage.getItem(RECENT_CITIES)) || []; } catch { return []; }
}
/** 收藏裡出現最多次的縣市 */
function usedCities() {
  const n = {};
  try { data.restaurants({}).restaurants.forEach(r => { if (r.city) n[r.city] = (n[r.city] || 0) + r.count; }); } catch { /* 資料庫還沒準備好 */ }
  return Object.keys(n).sort((a, b) => n[b] - n[a]);
}
/* ---------- 標籤：最近用過＋這個分類常用的，一點帶入（V2.0-B5） ---------- */
const RECENT_TAGS = 'mg_recent_tags_';
const splitTags = v => String(v || '').split(/[,，\s]+/).map(t => t.trim()).filter(Boolean);

/** 上傳送出時呼叫：記住這個分類最近用過的標籤（最多 12 個，新的在前） */
export function rememberTags(tags, category) {
  const list = splitTags(tags);
  if (!list.length || !category) return;
  const merged = [...new Set([...list, ...recentTags(category)])].slice(0, 12);
  try { localStorage.setItem(RECENT_TAGS + category, JSON.stringify(merged)); } catch { /* 空間不足時略過 */ }
}
function recentTags(category) {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_TAGS + category));
    return Array.isArray(v) ? v.filter(t => typeof t === 'string') : [];
  } catch { return []; }
}

/**
 * 標籤快速點選：點一下加入輸入框、再點一下移除。onChange(新值) 讓呼叫端更新資料。
 * 清單：最近用過的在前，再補這個分類最常用的，共最多 10 個。資料庫還沒載入時只顯示最近用過的，載入後自動補上。
 */
export function tagPicker(input, category, onChange) {
  const wrap = h('div.tag-quick');
  let list = [], label = '';
  // 清單只在建立時與資料庫載入後計算一次；打字時只更新勾選狀態，不再掃過全部收藏（C 完成審查 #8）
  const build = () => {
    let popular = [];
    try {
      const n = data.tagCounts(category);
      popular = Object.keys(n).sort((a, b) => n[b] - n[a]);
    } catch { /* 資料庫還沒準備好 */ }
    const recent = recentTags(category);
    list = uniq([...recent, ...popular]).slice(0, 10);
    label = recent.length && popular.some(t => !recent.includes(t)) ? '最近用過／常用：' : recent.length ? '最近用過：' : '常用：';
  };
  const paint = () => {
    const cur = new Set(splitTags(input.value));
    fill(wrap, list.length ? h('span.tag-quick-label', label) : null,
      list.map(t => h('button.chip.sm', {
        type: 'button', className: 'chip sm' + (cur.has(t) ? ' on' : ''), 'aria-pressed': cur.has(t),
        on: { click: () => {
          const now = splitTags(input.value);
          const next = now.includes(t) ? now.filter(x => x !== t) : [...now, t];
          input.value = next.join(', ');
          onChange?.(input.value);
          paint();
        } },
      }, (cur.has(t) ? '✓ ' : '＋ ') + t)));
  };
  input.addEventListener('input', paint);
  build(); paint();
  data.ready().then(() => { if (wrap.isConnected) { build(); paint(); } }).catch(() => {});
  return wrap;
}

/** replaceChildren，但略過 null／false（條件式顯示用） */
export const fill = (el, ...c) => el.replaceChildren(...c.flat(Infinity).filter(x => x != null && x !== false));
const uniq = a => [...new Set(a.filter(Boolean))];

/**
 * 縣市選擇：最近用過／常用的縣市直接點，「更多縣市」展開全部 22 縣市，「海外／其他」可自行輸入（例：東京）。
 * 回傳的元素有 .value（讀寫皆可，與一般 input 相同），選擇改變時發出 change 事件。
 */
export function cityInput(value = '') {
  const wrap = h('div.pick');
  let cur = '', other = false, expanded = false;
  const otherIn = h('input', { type: 'text', placeholder: '輸入城市，例：東京、首爾', autocomplete: 'off' });
  otherIn.addEventListener('input', () => wrap.dispatchEvent(new Event('change')));
  const set = v => {
    v = normCity(v);
    if (!v) { cur = ''; other = false; }
    else if (TW_CITIES.includes(v)) { cur = v; other = false; }
    else { cur = ''; other = true; otherIn.value = v; }
  };
  const choose = v => { set(v); render(); wrap.dispatchEvent(new Event('change')); };
  const render = () => {
    const top = uniq([...recentCities(), ...usedCities(), ...COMMON_CITIES]).filter(c => TW_CITIES.includes(c)).slice(0, 7);
    const list = expanded ? TW_CITIES : uniq([...top, cur]);
    fill(wrap, 
      h('div.pick-chips',
        list.map(c => h('button.chip', { type: 'button', className: 'chip' + (c === cur ? ' on' : ''),
          on: { click: () => choose(c === cur ? '' : c) } }, c)),
        h('button.chip.ghost', { type: 'button', on: { click: () => { expanded = !expanded; render(); } } },
          expanded ? '收合' : '更多縣市…'),
        h('button.chip', { type: 'button', className: 'chip ghost' + (other ? ' on' : ''),
          on: { click: () => { other = !other; if (other) cur = ''; else otherIn.value = ''; render(); wrap.dispatchEvent(new Event('change'));
            if (other) otherIn.focus(); } } }, '🌏 海外／其他')),
      other ? otherIn : null);
  };
  Object.defineProperty(wrap, 'value', {
    get: () => (other ? otherIn.value.trim() : cur),
    set: v => { set(v); render(); },
  });
  set(value);
  render();
  // 本機資料庫準備好後，「常用縣市」才算得出來
  data.ready().then(() => { if (!expanded) render(); }).catch(() => {});
  return wrap;
}

/**
 * 區域選擇：列出所選縣市內已收藏過的區域（例：大園、青埔），也可以按「＋ 其他」自行輸入。
 * 回傳的元素有 .value 與 .refresh()（縣市改變時呼叫）。
 */
export function areaInput(value = '', getCity) {
  const wrap = h('div.pick');
  let cur = String(value || '').trim(), adding = false;
  const addIn = h('input', { type: 'text', placeholder: '輸入區域，例：中壢、西屯', autocomplete: 'off' });
  addIn.addEventListener('input', () => wrap.dispatchEvent(new Event('change')));
  const render = () => {
    const city = normCity(getCity?.() || '');
    const n = {};
    try {
      data.restaurants({}).restaurants.forEach(r => {
        if (r.area && (!city || r.city === city)) n[r.area] = (n[r.area] || 0) + r.count;
      });
    } catch { /* 資料庫還沒準備好 */ }
    const list = uniq([...Object.keys(n).sort((a, b) => n[b] - n[a]), cur]);
    fill(wrap, 
      h('div.pick-chips',
        list.map(a => h('button.chip', { type: 'button', className: 'chip' + (a === cur && !adding ? ' on' : ''),
          on: { click: () => { cur = a === cur ? '' : a; adding = false; render(); wrap.dispatchEvent(new Event('change')); } } }, a)),
        h('button.chip', { type: 'button', className: 'chip ghost' + (adding ? ' on' : ''),
          on: { click: () => { adding = !adding; addIn.value = ''; render(); if (adding) addIn.focus(); } } }, '＋ 其他')),
      adding ? addIn : null,
      !list.length && !adding ? h('div.hint', city ? `${city}還沒有收藏過的區域，可按「＋ 其他」輸入，或留空` : '先選縣市，會列出收藏過的區域（選填）') : null);
  };
  Object.defineProperty(wrap, 'value', {
    get: () => (adding ? addIn.value.trim() : cur),
    set: v => { cur = String(v || '').trim(); adding = false; render(); },
  });
  wrap.refresh = render;
  render();
  data.ready().then(render).catch(() => {});
  return wrap;
}

/* ---------- 已收藏的餐廳（店名建議） ---------- */
function loadShops() {
  // 本機資料庫計算（不連網）；每次重新計算，才會包含剛新增的店
  return data.ready().then(() => data.restaurants({}).restaurants.filter(r => !r.unknown)).catch(() => []);
}

/**
 * 店名欄位加上：
 *  1. 輸入時出現「已收藏過的店」建議，選了自動帶入縣市、地址
 *  2. 「🔍 查地址」按鈕：用店名＋縣市上網查地址，列出結果讓使用者挑
 * onPick({ name, city, country, address, mapUrl })
 * 回傳要放在店名欄位下方的元素
 */
export function shopHelper(nameInput, { getCity, onPick }) {
  const dl = datalist('dl-shops');
  nameInput.setAttribute('list', 'dl-shops');
  nameInput.autocomplete = 'off';
  let shops = [];
  loadShops().then(list => {
    shops = list;
    dl.replaceChildren(...list.map(r => h('option', { value: r.name }, [r.city, r.address].filter(Boolean).join(' '))));
  });
  nameInput.addEventListener('input', () => {
    const v = nameInput.value.trim();
    const hit = shops.find(r => r.name === v);
    if (hit) {
      onPick({ name: hit.name, city: hit.city, area: hit.area, country: hit.country, address: hit.address, mapUrl: hit.mapUrl });
      toast(`已帶入「${hit.name}」的縣市與地址`);
    }
  });

  const results = h('div.place-results');
  const btn = h('button.btn.sm', { type: 'button' }, '🔍 查地址');
  const mapLink = h('a.btn.sm', { target: '_blank', rel: 'noopener' }, '📍 Google 地圖');
  const refreshLink = () => {
    const q = [nameInput.value.trim(), getCity?.() || ''].filter(Boolean).join(' ');
    mapLink.href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q || '餐廳');
  };
  nameInput.addEventListener('input', refreshLink);
  refreshLink();
  mapLink.addEventListener('click', refreshLink);

  btn.onclick = async () => {
    const name = nameInput.value.trim();
    if (!name) { toast('請先輸入店家名稱', 'err'); nameInput.focus(); return; }
    btn.disabled = true;
    results.replaceChildren(h('div.muted', { style: { fontSize: '13px' } }, h('span.spinner'), ' 查詢中（約 5～15 秒）…'));
    try {
      const d = await api('place.lookup', { name, city: getCity?.() || '' }, { retries: 0 });
      if (!d.results.length) {
        results.replaceChildren(h('div.muted', { style: { fontSize: '13px' } },
          '查不到這家店的地址。可以加上縣市再查一次，或按「Google 地圖」自己找。'));
      } else {
        results.replaceChildren(
          h('div.muted', { style: { fontSize: '12px' } }, '點選正確的那一間，會自動填入縣市與地址：'),
          ...d.results.map(r => h('button.place-opt', { type: 'button', on: { click: () => {
            onPick({ ...r, area: areaFromAddress(r.address) });
            results.replaceChildren(h('div.muted', { style: { fontSize: '12px' } }, '✓ 已填入：' + r.address));
          } } }, h('b', r.name), h('span', [r.city, r.address].filter(Boolean).join(' · ')), r.phone ? h('small', r.phone) : null)));
      }
    } catch (e) {
      results.replaceChildren(h('div', { style: { fontSize: '13px', color: 'var(--danger)' } }, e.message));
    } finally { btn.disabled = false; }
  };

  return h('div.place-helper', h('div.place-btns', btn, mapLink), results);
}

/* ---------- 餐廳封面 ---------- */
/** 找出這張美食照片所屬的餐廳（本機計算） */
export function restaurantOf(itemId) {
  try { return data.restaurants({}).restaurants.find(r => !r.unknown && r.itemIds.includes(itemId)) || null; }
  catch { return null; }
}
/** 把 itemId 設為餐廳小卡的封面（同一家店其他照片自動取消） */
export async function setRestaurantCover(itemId, r) {
  await api('restaurant.setCover', { itemId, itemIds: r.itemIds }, { retries: 0 });
  toast(`已設為「${r.name}」的封面`);
}
