// 美食 → 餐廳小卡：同一間店的照片整合成一張卡，可依縣市、餐點類型篩選
import { h, svg, ICONS, sheet, toast, confirmDialog, itemCard } from '../ui.js';
import { api } from '../api.js';
import * as data from '../data.js';
import { store } from '../store.js';
import { thumbUrl } from '../media.js';
import { openViewer } from './viewer.js';
import { cityInput, shopHelper, areaInput, setRestaurantCover } from '../place.js';

export async function renderRestaurants(view, query, ctx = {}) {
  const f = { city: query.get('city') || '', area: '', type: query.get('type') || '', q: '', sort: 'recent' };
  const search = h('input', { type: 'search', placeholder: '搜尋店名、餐點、地址', enterKeyHint: 'search' });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') { f.q = search.value.trim(); load(); } });
  search.addEventListener('search', () => { if (!search.value) { f.q = ''; load(); } });
  const cityChips = h('div.chips');
  const areaChips = h('div.chips.area-chips', { style: { marginTop: '8px' } });
  const typeChips = h('div.chips', { style: { marginTop: '8px' } });
  const countEl = h('span.count');
  const sortSel = h('select.sel', { 'aria-label': '排序', on: { change: () => { f.sort = sortSel.value; load(); } } },
    h('option', { value: 'recent' }, '最近去過'), h('option', { value: 'rating' }, '評分最高'), h('option', { value: 'count' }, '照片最多'));
  const aiBox = h('div');
  const grid = h('div.rest-grid');

  view.append(
    h('form.searchbar', { on: { submit: e => { e.preventDefault(); f.q = search.value.trim(); load(); } } }, svg(ICONS.search), search),
    aiBox,
    h('div', { style: { marginTop: '12px' } }, cityChips), areaChips, typeChips,
    h('div.toolbar', countEl, h('a.chip', { href: '#/gallery?cat=food' }, svg(ICONS.image), '全部美食照片'), sortSel),
    grid);

  const chipRow = (el, label, facet, key, onPick) => {
    const keys = Object.keys(facet || {}).sort((a, b) => facet[b] - facet[a]);
    el.replaceChildren(
      h('button.chip', { className: 'chip' + (!f[key] ? ' on' : ''), on: { click: () => { f[key] = ''; onPick?.(); load(); } } }, label),
      ...keys.map(k => h('button.chip', { className: 'chip' + (f[key] === k ? ' on' : ''),
        on: { click: () => { f[key] = f[key] === k ? '' : k; onPick?.(); load(); } } }, `${k} ${facet[k]}`)));
    el.hidden = !keys.length;
  };

  let shownSig = '';
  function render(d) {
    const sig = JSON.stringify([d, f]); // 篩選條件也要比對，否則標籤的選取狀態不會更新
    if (sig === shownSig) return; // 資料與條件都沒變：不重畫
    shownSig = sig;
    // 換縣市後，原本選的類型在這裡沒有：自動取消，重新計算
    if (f.type && !d.facets.types[f.type]) { f.type = ''; shownSig = ''; return load(); }
    chipRow(cityChips, '全部縣市', d.facets.cities, 'city', () => { f.area = ''; });
    // 選了縣市才出現該縣市已建立的區域（例：桃園市 → 青埔、八德）
    const areas = f.city ? (d.facets.areas || {})[f.city] : null;
    if (areas && Object.keys(areas).length) chipRow(areaChips, '全部區域', areas, 'area');
    else { areaChips.hidden = true; areaChips.replaceChildren(); }
    chipRow(typeChips, '全部類型', d.facets.types, 'type');
    const known = d.restaurants.filter(r => !r.unknown).length;
    countEl.textContent = `${known} 間餐廳 · ${d.totalFood} 張美食照片`;
    const filtered = f.city || f.area || f.type || f.q;
    grid.replaceChildren(...(d.restaurants.length ? d.restaurants.map(restCard)
      : filtered
        ? [h('div.empty', svg(ICONS.image), h('div', '沒有符合條件的餐廳'),
          h('div', { style: { marginTop: '12px' } }, h('button.btn', { on: { click: () => {
            Object.assign(f, { city: '', area: '', type: '', q: '' }); search.value = ''; load();
          } } }, '清除篩選')))]
        : [h('div.empty', svg(ICONS.image), h('div', '還沒有美食收藏。上傳美食照片後，AI 會自動整理成餐廳小卡。'))]));
    renderAiBox(d);
  }

  async function renderAiBox(d) {
    // 尚未被 AI 整理的美食照片：提供一鍵整理
    aiBox.replaceChildren();
    const unknown = d.restaurants.find(r => r.unknown);
    if (!unknown) return;
    aiBox.append(h('div.notice',
      h('div', h('b', `有 ${unknown.count} 張美食照片還沒辨識出店家`),
        h('div.muted', { style: { fontSize: '13px' } }, '讓 AI 辨識店名、縣市、餐點類型並自動整理成小卡（照片會傳給 Google Gemini）')),
      h('button.btn.primary.sm', { on: { click: () => batchAi(unknown.itemIds) } }, '✨ AI 整理')));
  }

  async function batchAi(ids) {
    const ok = await confirmDialog('用 AI 整理美食照片？',
      `共 ${ids.length} 張，每張約 10～30 秒。整理時可以離開這頁，但請不要關閉 App。只會填入空白欄位，不確定的會標示「待確認」。`, { okText: '開始整理' });
    if (!ok) return;
    let done = 0, fail = 0;
    const bar = h('i', { style: { width: '0%' } });
    const label = h('div', `整理中 0 / ${ids.length}`);
    aiBox.replaceChildren(h('div.notice', h('div', { style: { flex: 1 } }, label, h('div.progress', bar))));
    for (const id of ids) {
      try { await api('ai.analyze', { id, autoApply: true }, { retries: 0 }); done++; }
      catch (e) {
        fail++;
        if (e.code === 'AI_RATE_LIMIT' || e.code === 'AI_NOT_CONFIGURED') { toast(e.message, 'err'); break; }
      }
      label.textContent = `整理中 ${done + fail} / ${ids.length}${fail ? `（失敗 ${fail}）` : ''}`;
      bar.style.width = ((done + fail) / ids.length * 100) + '%';
    }
    toast(`AI 整理完成：成功 ${done} 張${fail ? `，失敗 ${fail} 張` : ''}`);
    store.home = null;
    load();
  }

  /** 本機計算（不連網，切換縣市／類型立即完成） */
  function load() {
    if (!view.isConnected) return;
    if (!data.hasData()) { grid.replaceChildren(h('div.load-more', h('span.spinner'), h('span.muted', { style: { marginLeft: '8px' } }, '第一次同步資料中…'))); return; }
    render(data.restaurants({ city: f.city, area: f.area, type: f.type, q: f.q, sort: f.sort }));
  }

  const onData = () => load();
  window.addEventListener('mg:data', onData);
  await data.ready();
  load();
  return () => window.removeEventListener('mg:data', onData);
}

function restCard(r) {
  const img = h('img', { alt: '' });
  const thumb = h('div.rest-cover', h('div.cat-ph', '🍽️'));
  if (r.coverItemId) thumbUrl(r.coverItemId).then(u => { if (u) { img.src = u; thumb.replaceChildren(img); } });
  return h('div.rest-card', { role: 'button', tabIndex: 0, on: { click: () => openRestaurant(r), keydown: e => { if (e.key === 'Enter') openRestaurant(r); } } },
    thumb,
    h('div.rest-body',
      h('div.rest-name', r.name, r.unconfirmed ? h('span.badge.warn', '待確認') : null),
      h('div.rest-sub', [[r.city, r.area].filter(Boolean).join(' '), r.types.slice(0, 3).join('・')].filter(Boolean).join(' · ') || '—'),
      h('div.rest-meta',
        r.avgRating ? h('span.rest-star', '★ ' + r.avgRating) : h('span.muted', '未評分'),
        h('span.muted', `${r.count} 張`),
        r.favorite ? h('span', { style: { color: 'var(--danger)' } }, '♥') : null)));
}

async function openRestaurant(r) {
  const photos = h('div.rest-photos', h('span.spinner'));
  const mapQ = encodeURIComponent([r.name, r.city, r.address].filter(Boolean).join(' '));
  const info = h('dl.kv',
    r.city ? [h('dt', '縣市'), h('dd', [r.country, r.city, r.area].filter(Boolean).join(' '))] : null,
    r.types.length ? [h('dt', '餐點類型'), h('dd', r.types.join('、'))] : null,
    r.dishes.length ? [h('dt', '吃過'), h('dd', r.dishes.join('、'))] : null,
    r.address ? [h('dt', '地址'), h('dd', r.address)] : null,
    r.avgRating ? [h('dt', '平均評分'), h('dd', '★ ' + r.avgRating)] : null,
    [h('dt', '最近'), h('dd', r.lastDate || '—')]);
  // 更換封面：按下後點一張照片即設為這家店小卡的封面
  let picking = false;
  const photosHead = h('h4', { style: { margin: '14px 0 8px' } });
  const coverBtn = h('button.btn.sm', { on: { click: () => { picking = !picking; renderPhotos(); } } }, svg(ICONS.cover), '更換封面');
  const actions = h('div.viewer-actions',
    !r.unknown ? h('a.btn.sm', { href: r.mapUrl || `https://www.google.com/maps/search/?api=1&query=${mapQ}`, target: '_blank', rel: 'noopener' }, '📍 地圖') : null,
    h('button.btn.sm', { on: { click: () => rename(r, s) } }, svg(ICONS.edit), r.unknown ? '設定店名' : '修改店名／地址'),
    !r.unknown && r.count > 1 ? coverBtn : null);
  const s = sheet(r.name, h('div', r.unconfirmed ? h('p.badge.warn', { style: { display: 'block', padding: '6px 10px' } }, 'AI 辨識的店名或縣市尚未確認，可按「修改店名」確認') : null,
    info, actions, photosHead, photos),
    [h('button.btn', { on: { click: () => s.close() } }, '關閉')]);
  const items = data.restaurantItems(r.itemIds);
  const renderPhotos = () => {
    photosHead.replaceChildren(picking ? h('span', { style: { color: 'var(--accent)' } }, '👆 點一張照片設為封面') : `照片（${r.count}）`);
    coverBtn.lastChild.textContent = picking ? '取消' : '更換封面';
    photos.classList.toggle('picking', picking);
    photos.replaceChildren(...items.map(it => {
      const card = itemCard(it, { square: true, onClick: async item => {
        if (!picking) { s.close(); store.lastList = items; openViewer(item.ID); return; }
        try {
          await setRestaurantCover(item.ID, r);
          r.coverItemId = item.ID; picking = false; renderPhotos();
        } catch (e) { toast(e.message, 'err'); }
      } });
      if (r.count > 1 && it.ID === r.coverItemId) card.querySelector('.thumb').appendChild(h('span.cover-tag', '封面'));
      return card;
    }));
  };
  renderPhotos();
}

function rename(r, parent) {
  const name = h('input', { type: 'text', value: r.unknown ? '' : r.name, placeholder: '店名' });
  const city = cityInput(r.city);
  const addr = h('input', { type: 'text', value: r.address || '', placeholder: '可按「查地址」自動帶入' });
  let mapUrl = '';
  addr.addEventListener('input', () => { mapUrl = ''; });
  const area = areaInput(r.area, () => city.value.trim());
  city.addEventListener('change', () => area.refresh());
  const helper = shopHelper(name, {
    getCity: () => city.value.trim(),
    onPick: p => {
      if (p.city) city.value = p.city; if (p.address) addr.value = p.address; mapUrl = p.mapUrl || '';
      if (p.area && !area.value) area.value = p.area;
    },
  });
  const btn = h('button.btn.primary', '儲存');
  const s = sheet(r.unknown ? '設定店名' : '修改店名／地址', h('div.form',
    h('p.muted', { style: { margin: 0, fontSize: '13px' } }, `會套用到這張卡片的 ${r.count} 張照片。輸入已存在的店名可合併成同一張卡。`),
    h('div.field', h('label', '店名'), name, helper),
    h('div.field', h('label', '縣市'), city),
    h('div.field', h('label', '區域'), area),
    h('div.field', h('label', '地址'), addr)),
  [h('button.btn', { on: { click: () => s.close() } }, '取消'), btn]);
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await api('restaurant.rename', { itemIds: r.itemIds, name: name.value, city: city.value, area: area.value, address: addr.value, mapUrl });
      s.close(); parent.close(); toast('已更新');
      data.sync(); // 立即同步，小卡會自動更新
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  };
}
