// 縣市下拉（可選也可自行輸入）、店名建議（來自已收藏的餐廳）、店家地址查詢（Gemini + Google 搜尋）
import { h, toast } from './ui.js';
import { api, cached } from './api.js';

export const TW_CITIES = [
  '台北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '台中市', '彰化縣', '南投縣',
  '雲林縣', '嘉義市', '嘉義縣', '台南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '台東縣', '澎湖縣', '金門縣', '連江縣',
];

function datalist(id) {
  let dl = document.getElementById(id);
  if (!dl) { dl = h('datalist', { id }); document.body.appendChild(dl); }
  return dl;
}

/** 縣市欄位：點一下出現 22 縣市清單，也可以直接輸入其他城市（例：東京） */
export function cityInput(value = '', placeholder = '選擇或輸入縣市') {
  const dl = datalist('dl-cities');
  if (!dl.children.length) dl.append(...TW_CITIES.map(c => h('option', { value: c })));
  return h('input', { type: 'text', value: value || '', placeholder, list: 'dl-cities', autocomplete: 'off' });
}

/** 從地址取出行政區，例：「330桃園市八德區介壽路…」→「八德」 */
export function areaFromAddress(addr) {
  const s = String(addr || '').replace(/臺/g, '台').replace(/^[\d\s]+/, '').replace(/^台灣/, '');
  const m = /^(?:[^\d\s市縣]{2}[市縣])?([^\d\s市縣區鄉鎮路街]{1,3}?)(區|鄉|鎮|市)/.exec(s);
  if (!m) return '';
  return m[1].length === 1 ? m[1] + m[2] : m[1];
}

/** 區域欄位：建議清單來自已收藏餐廳（依縣市） */
export function areaInput(value = '', getCity) {
  const dl = datalist('dl-areas');
  const input = h('input', { type: 'text', value: value || '', placeholder: '例：青埔、八德（選填）', list: 'dl-areas', autocomplete: 'off' });
  input.addEventListener('focus', () => {
    loadShops().then(list => {
      const city = (getCity?.() || '').replace(/臺/g, '台');
      const set = new Set(list.filter(r => r.area && (!city || r.city.startsWith(city.slice(0, 2)))).map(r => r.area));
      dl.replaceChildren(...[...set].map(a => h('option', { value: a })));
    });
  });
  return input;
}

/* ---------- 已收藏的餐廳（店名建議） ---------- */
let shopsP = null;
function loadShops() {
  if (!shopsP) {
    const c = cached('restaurants', { city: '', type: '', q: '', sort: 'recent' });
    shopsP = c.old ? Promise.resolve(c.old) : c.fresh;
    c.fresh.catch(() => { shopsP = null; });
  }
  return shopsP.then(d => (d.restaurants || []).filter(r => !r.unknown)).catch(() => []);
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
