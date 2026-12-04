import { h, svg, ICONS, itemCard, listRow, Masonry, sheet, toast, CAT_EMOJI } from '../ui.js';
import { api, cached } from '../api.js';
import { CONFIG } from '../config.js';
import { store, ensureCategories, catName } from '../store.js';
import { openViewer } from './viewer.js';

const SORTS = { newest: '最新', oldest: '最舊', rating: '最高星級', event: '事件日期' };
const pref = {
  get mode() { return localStorage.getItem('mg_mode') || 'grid'; },     // grid | dense | list
  set mode(v) { localStorage.setItem('mg_mode', v); },
};

function colsFor(width, mode) {
  const base = width < 600 ? 2 : Math.max(3, Math.min(6, Math.floor(width / 230)));
  return mode === 'dense' ? (width < 600 ? 3 : base + 2) : base;
}

/** 由網址參數建立篩選 */
function filtersFromQuery(q, preset) {
  const f = { sort: q.get('sort') || 'newest', ...preset };
  if (q.get('cat')) f.category = q.get('cat');
  if (q.get('q')) f.q = q.get('q');
  if (q.get('fav')) f.favorite = true;
  return f;
}

export async function renderGallery(view, query, { preset = {}, title } = {}) {
  await ensureCategories().catch(() => {});
  const f = filtersFromQuery(query, preset);
  let offset = 0, total = 0, loading = false, done = false;
  let items = [];

  const search = h('input', { type: 'search', placeholder: '關鍵字', value: f.q || '', enterKeyHint: 'search' });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') { f.q = search.value.trim(); reload(); } });
  search.addEventListener('search', () => { if (!search.value) { f.q = ''; reload(); } });

  const catChips = h('div.chips');
  const countEl = h('span.count');
  const sortSel = h('select.sel', { 'aria-label': '排序', on: { change: () => { f.sort = sortSel.value; reload(); } } },
    Object.entries(SORTS).map(([k, v]) => h('option', { value: k, selected: f.sort === k }, v)));
  const modeSeg = h('div.seg', { role: 'group', 'aria-label': '顯示模式' });
  const filterBtn = h('button.chip', { on: { click: openFilters } }, svg(ICONS.filter), '篩選');
  const foodLink = h('a.chip.on', { href: '#/restaurants' }, '🍽️ 餐廳小卡');
  const activeChips = h('div.chips', { style: { marginTop: '8px' } });
  const results = h('div');
  const more = h('div.load-more');

  view.append(
    h('form.searchbar', { on: { submit: e => { e.preventDefault(); f.q = search.value.trim(); reload(); } } },
      svg(ICONS.search), search),
    h('div', { style: { marginTop: '12px' } }, catChips),
    activeChips,
    h('div.toolbar', countEl, foodLink, filterBtn, sortSel, modeSeg),
    results, more);

  function renderCatChips() {
    catChips.replaceChildren(
      h('button.chip', { className: 'chip' + (!f.category ? ' on' : ''), on: { click: () => { delete f.category; reload(); } } }, '全部'),
      ...store.categories.map(c => h('button.chip', {
        className: 'chip' + (f.category === c.id ? ' on' : ''),
        on: { click: () => { f.category = c.id; reload(); } },
      }, `${CAT_EMOJI[c.id] || ''} ${c.name}`)));
  }

  function renderActive() {
    const tags = [];
    const rm = (label, fn) => tags.push(h('button.chip.on', { on: { click: () => { fn(); reload(); } } }, label, ' ✕'));
    if (f.favorite && !preset.favorite) rm('我的最愛', () => delete f.favorite);
    if (f.ratingMin) rm(`${f.ratingMin} 星以上`, () => delete f.ratingMin);
    if (f.country) rm(f.country, () => delete f.country);
    if (f.city) rm(f.city, () => delete f.city);
    (f.tags || []).forEach(t => rm('#' + t, () => { f.tags = f.tags.filter(x => x !== t); }));
    if (f.eventFrom || f.eventTo) rm(`事件 ${f.eventFrom || '…'}～${f.eventTo || '…'}`, () => { delete f.eventFrom; delete f.eventTo; });
    if (f.uploadFrom || f.uploadTo) rm(`上傳 ${f.uploadFrom || '…'}～${f.uploadTo || '…'}`, () => { delete f.uploadFrom; delete f.uploadTo; });
    activeChips.replaceChildren(...tags);
    activeChips.hidden = !tags.length;
  }

  function renderModeSeg() {
    const mk = (m, icon, label) => h('button', {
      className: pref.mode === m ? 'on' : '', 'aria-label': label, title: label,
      on: { click: () => { pref.mode = m; renderModeSeg(); layout(); } },
    }, svg(icon));
    modeSeg.replaceChildren(mk('grid', ICONS.grid2, '大縮圖'), mk('dense', ICONS.grid3, '小縮圖'), mk('list', ICONS.list, '列表'));
  }

  let masonry = null, list = null;
  function layout() {
    results.innerHTML = '';
    masonry = list = null;
    if (pref.mode === 'list') list = results.appendChild(h('div.list'));
    else {
      masonry = new Masonry(results, colsFor(results.clientWidth || view.clientWidth, pref.mode));
      masonry.el.classList.toggle('dense', pref.mode === 'dense');
    }
    items.forEach(addItem);
  }
  const open = item => { store.lastList = items; openViewer(item.ID); };
  function addItem(it) {
    if (list) list.appendChild(listRow(it, open));
    else masonry.add(itemCard(it, { onClick: open }), it);
  }

  async function load() {
    if (loading || done) return;
    loading = true;
    more.replaceChildren(h('span.spinner'));
    try {
      const payload = { ...f, offset, limit: CONFIG.PAGE_SIZE };
      let r;
      if (offset === 0) {
        const c = cached('list', payload);
        if (c.old && !items.length) {
          // 先顯示上次結果，再以最新資料取代
          c.old.items.forEach(it => { items.push(it); addItem(it); });
          countEl.textContent = '共 ' + c.old.total + ' 筆';
          more.replaceChildren();
        }
        r = await c.fresh;
        items = []; layout();
      } else {
        r = await api('list', payload);
      }
      total = r.total;
      r.items.forEach(it => { items.push(it); addItem(it); });
      offset += r.items.length;
      done = offset >= total;
      countEl.textContent = `共 ${total} 筆`;
      if (!total) results.replaceChildren(h('div.empty', svg(ICONS.image), h('div', '沒有符合條件的收藏')));
      more.replaceChildren(done ? '' : h('button.btn', { on: { click: load } }, '載入更多'));
    } catch (e) {
      more.replaceChildren(h('button.btn', { on: { click: load } }, svg(ICONS.retry), '重試'));
      toast(e.message, 'err');
    } finally {
      loading = false;
    }
  }

  function reload() {
    store.galleryState = { ...f };
    offset = 0; total = 0; done = false; items = [];
    search.value = f.q || '';
    renderCatChips(); renderActive();
    foodLink.hidden = f.category !== 'food';
    if (title) document.getElementById('pageTitle').textContent = title;
    else document.getElementById('pageTitle').textContent = f.category ? catName(f.category) : '圖庫';
    layout();
    load();
  }

  async function openFilters() {
    let facets = { countries: {}, cities: {}, tags: {}, eventYears: {} };
    try { facets = await api('facets'); } catch (e) { toast(e.message, 'err'); }
    const t = { ...f, tags: [...(f.tags || [])] };
    const opts = (obj, cur, empty) => [h('option', { value: '' }, empty),
      ...Object.keys(obj).sort().map(k => h('option', { value: k, selected: cur === k }, `${k}（${obj[k]}）`))];
    const ratingSel = h('select', h('option', { value: '' }, '不限'),
      [5, 4, 3, 2, 1].map(n => h('option', { value: n, selected: Number(t.ratingMin) === n }, `${'★'.repeat(n)} ${n === 5 ? '' : '以上'}`)));
    const countrySel = h('select', opts(facets.countries, t.country, '全部國家'));
    const citySel = h('select', opts(facets.cities, t.city, '全部縣市'));
    const yearSel = h('select', h('option', { value: '' }, '不限年份'),
      Object.keys(facets.eventYears).filter(Boolean).sort().reverse().map(y => h('option', { value: y }, y)));
    const evFrom = h('input', { type: 'date', value: t.eventFrom || '' });
    const evTo = h('input', { type: 'date', value: t.eventTo || '' });
    const upFrom = h('input', { type: 'date', value: t.uploadFrom || '' });
    const upTo = h('input', { type: 'date', value: t.uploadTo || '' });
    yearSel.addEventListener('change', () => {
      if (yearSel.value) { evFrom.value = yearSel.value + '-01-01'; evTo.value = yearSel.value + '-12-31'; }
    });
    const favChk = h('input', { type: 'checkbox', checked: !!t.favorite, disabled: !!preset.favorite });
    const tagBox = h('div.checks', Object.keys(facets.tags).filter(Boolean).sort().map(tag => {
      const b = h('button.chip', { type: 'button', className: 'chip' + (t.tags.includes(tag) ? ' on' : '') }, '#' + tag);
      b.onclick = () => {
        t.tags = t.tags.includes(tag) ? t.tags.filter(x => x !== tag) : [...t.tags, tag];
        b.classList.toggle('on');
      };
      return b;
    }));
    const field = (label, ...el) => h('div.field', h('label', label), ...el);
    const s = sheet('篩選條件', h('div.form',
      field('喜好星級', ratingSel),
      h('label.switch', h('span', '只顯示我的最愛'), favChk),
      h('div.field-row', field('國家', countrySel), field('縣市', citySel)),
      field('事件／拍攝年份', yearSel),
      h('div.field-row', field('事件日期 從', evFrom), field('到', evTo)),
      h('div.field-row', field('上傳日期 從', upFrom), field('到', upTo)),
      Object.keys(facets.tags).length ? field('標籤', tagBox) : null,
    ), [
      h('button.btn', { on: { click: () => {
        ['ratingMin', 'country', 'city', 'eventFrom', 'eventTo', 'uploadFrom', 'uploadTo', 'tags'].forEach(k => delete f[k]);
        if (!preset.favorite) delete f.favorite;
        s.close(); reload();
      } } }, '清除'),
      h('button.btn.primary', { on: { click: () => {
        const set = (k, v) => { if (v) f[k] = v; else delete f[k]; };
        set('ratingMin', Number(ratingSel.value) || 0);
        set('country', countrySel.value); set('city', citySel.value);
        set('eventFrom', evFrom.value); set('eventTo', evTo.value);
        set('uploadFrom', upFrom.value); set('uploadTo', upTo.value);
        set('favorite', favChk.checked || preset.favorite);
        set('tags', t.tags.length ? t.tags : null);
        s.close(); reload();
      } } }, '套用'),
    ]);
  }

  // 無限捲動
  const sentinelObs = new IntersectionObserver(en => { if (en[0].isIntersecting) load(); }, { rootMargin: '800px' });
  sentinelObs.observe(more);
  const onResize = debounce(() => { if (masonry && colsFor(results.clientWidth, pref.mode) !== masonry.n) layout(); }, 200);
  window.addEventListener('resize', onResize);
  // 檢視器中修改／刪除後，就地更新，不重新載入（保留捲動位置）
  const onChanged = e => {
    if (!view.isConnected) return;
    const d = e.detail || {};
    const i = items.findIndex(x => x.ID === d.ID);
    if (i < 0) return;
    if (d._deleted || (preset.favorite && !d.Is_Favorite)) { items.splice(i, 1); total--; }
    else items[i] = d;
    countEl.textContent = `共 ${total} 筆`;
    const y = window.scrollY; layout(); window.scrollTo(0, y);
  };
  const onUploaded = () => { if (view.isConnected) reload(); };
  window.addEventListener('mg:item-changed', onChanged);
  window.addEventListener('mg:uploaded', onUploaded);

  renderModeSeg();
  reload();

  return () => {
    sentinelObs.disconnect();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('mg:item-changed', onChanged);
    window.removeEventListener('mg:uploaded', onUploaded);
  };
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
