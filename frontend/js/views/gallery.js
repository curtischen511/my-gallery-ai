import { h, svg, ICONS, itemCard, listRow, sheet, toast, confirmDialog, CAT_EMOJI } from '../ui.js';
import { aiNameBtn } from './ai.js';
import { api, cached } from '../api.js';
import { CONFIG } from '../config.js';
import { store, ensureCategories, categoriesNow, catName } from '../store.js';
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

/** 由網址參數建立篩選；從底部導覽進入圖庫（網址沒有條件）時沿用上次的篩選 */
function filtersFromQuery(q, preset) {
  if (!preset.favorite && ![...q.keys()].length && store.galleryState) return { ...store.galleryState };
  const f = { sort: q.get('sort') || 'newest', ...preset };
  if (q.get('cat')) f.category = q.get('cat');
  if (q.get('q')) f.q = q.get('q');
  if (q.get('fav')) f.favorite = true;
  return f;
}

export async function renderGallery(view, query, { preset = {}, title, ctx = {} } = {}) {
  const signal = ctx.signal;
  const scroller = document.getElementById('view');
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
  // 選取模式：勾選多張 → 合併、移動、AI 命名、刪除
  let selecting = false;
  const selected = new Map(); // ID → item
  const selectBtn = h('button.chip', { on: { click: () => setSelecting(!selecting) } }, '☑ 選取');
  const selCount = h('b');
  const actBtn = (label, fn, cls = '') => h('button.btn.sm' + cls, { on: { click: fn } }, label);
  const mergeBtn = actBtn('📚 合併', mergeSelected, '.primary');
  const moveBtn = actBtn('↪ 移動', moveSelected);
  const titleBtn = actBtn('✨ 取名', titleSelected);
  const delBtn = actBtn('🗑 刪除', deleteSelected, '.danger');
  const selBar = h('div.selbar', { hidden: true },
    h('div.selbar-top', selCount, h('button.link', { on: { click: () => setSelecting(false) } }, '取消')),
    h('div.selbar-acts', mergeBtn, moveBtn, titleBtn, delBtn));
  // 只有檔名（IMG_1234）的圖片：提示一鍵 AI 取名
  const untitledBox = h('div');
  const foodLink = h('a.chip.on', { href: '#/restaurants' }, '🍽️ 餐廳小卡');
  const activeChips = h('div.chips', { style: { marginTop: '8px' } });
  const results = h('div');
  const more = h('div.load-more');

  view.append(
    h('form.searchbar', { on: { submit: e => { e.preventDefault(); f.q = search.value.trim(); reload(); } } },
      svg(ICONS.search), search),
    h('div', { style: { marginTop: '12px' } }, catChips),
    activeChips,
    untitledBox,
    h('div.toolbar', countEl, foodLink, filterBtn, selectBtn, sortSel, modeSeg),
    results, more, selBar);

  function setSelecting(on) {
    selecting = on;
    selected.clear();
    selectBtn.classList.toggle('on', on);
    results.classList.toggle('selecting', on);
    results.querySelectorAll('.sel').forEach(n => n.classList.remove('sel'));
    updateSelBar();
  }
  const selN = () => [...selected.values()].reduce((a, it) => a + (it.Group_Count > 1 ? it.Group_Count : 1), 0);
  function updateSelBar() {
    selBar.hidden = !selecting;
    const n = selN();
    selCount.textContent = n ? `已選 ${n} 張` : '點選圖片';
    mergeBtn.disabled = n < 2;
    moveBtn.disabled = titleBtn.disabled = delBtn.disabled = !n;
  }
  function toggleSelect(item) {
    const el = results.querySelector(`[data-id="${item.ID}"]`);
    if (selected.has(item.ID)) selected.delete(item.ID); else selected.set(item.ID, item);
    el?.classList.toggle('sel', selected.has(item.ID));
    updateSelBar();
  }
  /** 已是組合的卡片：展開成整組的每一張 */
  async function expandIds(picked = [...selected.values()]) {
    const ids = [];
    for (const it of picked) {
      if (it.Group_Count > 1) ids.push(...(await api('group.items', { id: it.Group_ID })).items.map(x => x.ID));
      else ids.push(it.ID);
    }
    return [...new Set(ids)];
  }
  const finishSel = msg => { toast(msg); setSelecting(false); store.home = null; reload(); };

  async function mergeSelected() {
    const picked = [...selected.values()];
    const cats = new Set(picked.map(x => x.Category));
    if (cats.size > 1) { toast('只能合併同一分類的圖片；可先用「移動」改分類', 'err'); return; }
    const named = picked.find(x => x.Group_Count > 1 && x.Group_Title);
    const name = h('input', { type: 'text', value: named?.Group_Title || '', placeholder: '留空讓 AI 依圖片自動取名' });
    const btn = h('button.btn.primary', '合併');
    const s = sheet('合併成一組', h('div.form',
      h('p.muted', { style: { margin: 0, fontSize: '13px' } }, '圖庫會顯示成一張卡，檔案移到同一個 Drive 子資料夾。'),
      h('div.field', h('label', '組合名稱'), name, aiNameBtn(name, () => expandIds(picked)))),
    [h('button.btn', { on: { click: () => s.close() } }, '取消'), btn]);
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = name.value.trim() ? '合併中…' : '合併並取名中…';
      try {
        await api('group.merge', { itemIds: await expandIds(picked), title: name.value.trim() }, { retries: 0 });
        s.close(); finishSel('已合併成一組');
      } catch (e) { toast(e.message, 'err'); btn.disabled = false; btn.textContent = '合併'; }
    };
  }

  async function moveSelected() {
    const picked = [...selected.values()];
    let groups = [];
    try { groups = (await api('groups.list', {}, { signal })).groups; } catch (e) { toast(e.message, 'err'); }
    const inGroup = new Set(picked.filter(x => x.Group_ID && x.Group_Count > 1).map(x => x.Group_ID));
    const target = h('select',
      h('optgroup', { label: '移到分類' }, categoriesNow().map(c => h('option', { value: 'cat:' + c.id }, `${CAT_EMOJI[c.id] || ''} ${c.name}`))),
      h('optgroup', { label: '組合' },
        h('option', { value: 'new' }, '➕ 建立新組合'),
        h('option', { value: 'ungroup' }, '⤴ 移出組合（變回單張）'),
        groups.filter(g => !inGroup.has(g.id)).map(g => h('option', { value: 'grp:' + g.id }, `📚 ${g.title || '組合'}（${g.count} 張・${catName(g.category)}）`))));
    const newName = h('input', { type: 'text', placeholder: '留空讓 AI 依圖片自動取名' });
    const newBox = h('div.field', { hidden: true }, h('label', '新組合名稱'), newName, aiNameBtn(newName, () => expandIds(picked)));
    const hint = h('p.muted', { style: { margin: 0, fontSize: '12px' } });
    const sync = () => {
      const v = target.value;
      newBox.hidden = v !== 'new';
      hint.textContent = v.startsWith('cat:') ? '換分類後會移出原本的組合，檔案搬到該分類的 Drive 資料夾。'
        : v.startsWith('grp:') ? '加入後分類會跟著這個組合。' : v === 'ungroup' ? '檔案搬回分類資料夾。' : '';
    };
    target.onchange = sync;
    const pre = picked[0]?.Group_ID ? 'ungroup' : 'new';
    target.value = pre; sync();
    const btn = h('button.btn.primary', '移動');
    const s = sheet(`移動 ${selN()} 張`, h('div.form', h('div.field', h('label', '移到'), target), newBox, hint),
      [h('button.btn', { on: { click: () => s.close() } }, '取消'), btn]);
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = '移動中…';
      try {
        const v = target.value;
        const itemIds = await expandIds(picked);
        const payload = { itemIds };
        if (v.startsWith('cat:')) payload.category = v.slice(4);
        else if (v.startsWith('grp:')) payload.groupId = v.slice(4);
        else if (v === 'ungroup') payload.ungroup = true;
        else payload.newGroupTitle = newName.value.trim();
        await api('items.move', payload, { retries: 0 });
        s.close(); finishSel('已移動');
      } catch (e) { toast(e.message, 'err'); btn.disabled = false; btn.textContent = '移動'; }
    };
  }

  async function deleteSelected() {
    const n = selN();
    const ok = await confirmDialog(`刪除 ${n} 張？`, '會移到回收筒，30 天內可以在「設定 → 回收筒」還原。', { okText: '刪除', danger: true });
    if (!ok) return;
    try {
      await api('items.delete', { itemIds: await expandIds(), confirm: true }, { retries: 0 });
      finishSel(`已刪除 ${n} 張`);
    } catch (e) { toast(e.message, 'err'); }
  }

  async function titleSelected() {
    const ids = await expandIds();
    const ok = await confirmDialog(`用 AI 幫 ${ids.length} 張取標題？`, '依圖片內容產生標題，會取代目前的標題（圖片會傳給 Google Gemini）。', { okText: '開始' });
    if (!ok) return;
    setSelecting(false);
    await runTitles(ids, true);
  }

  /** 批次 AI 取名（每次 4 張） */
  async function runTitles(ids, force) {
    let ok = 0, fail = 0;
    const bar = h('i', { style: { width: '0%' } });
    const label = h('div', `AI 取名中 0 / ${ids.length}`);
    untitledBox.replaceChildren(h('div.notice', h('div', { style: { flex: 1 } }, label, h('div.progress', bar))));
    for (let i = 0; i < ids.length; i += 4) {
      try {
        const { results: rs } = await api('ai.title', { ids: ids.slice(i, i + 4), force }, { retries: 0 });
        rs.forEach(r => { if (r.title && !r.error) ok++; else if (r.error) fail++; });
      } catch (e) {
        fail += Math.min(4, ids.length - i);
        if (['AI_RATE_LIMIT', 'AI_NOT_CONFIGURED'].includes(e.code)) { toast(e.message, 'err'); break; }
      }
      const d = Math.min(i + 4, ids.length);
      label.textContent = `AI 取名中 ${d} / ${ids.length}${fail ? `（失敗 ${fail}）` : ''}`;
      bar.style.width = (d / ids.length * 100) + '%';
    }
    toast(`AI 取名完成：${ok} 張${fail ? `，失敗 ${fail} 張` : ''}`);
    untitledBox.replaceChildren();
    store.home = null;
    reload();
  }

  async function checkUntitled() {
    try {
      const d = await api('ai.untitled', f.category ? { category: f.category } : {}, { signal });
      if (!view.isConnected) return;
      untitledBox.replaceChildren(d.count ? h('div.notice',
        h('div', h('b', `有 ${d.count} 張圖片的名稱只有檔名`),
          h('div.muted', { style: { fontSize: '13px' } }, '例如 IMG_1234。讓 AI 看圖自動取名（圖片會傳給 Google Gemini）')),
        h('button.btn.primary.sm', { on: { click: () => runTitles(d.ids, false) } }, '✨ AI 取名')) : '');
    } catch { /* 略過 */ }
  }

  function renderCatChips() {
    catChips.replaceChildren(
      h('button.chip', { className: 'chip' + (!f.category ? ' on' : ''), on: { click: () => { delete f.category; reload(); } } }, '全部'),
      ...categoriesNow().map(c => h('button.chip', {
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
      // 整齊方格：每張同樣大小（正方形裁切），排版一致
      const n = colsFor(results.clientWidth || scroller.clientWidth, pref.mode);
      const el = results.appendChild(h('div.ugrid', { className: 'ugrid' + (pref.mode === 'dense' ? ' dense' : ''),
        style: { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` } }));
      masonry = { n, add: card => el.appendChild(card) };
    }
    items.forEach(addItem);
  }
  const open = async item => {
    if (selecting) return toggleSelect(item);
    if (item.Group_Count > 1) {
      // 組合：進入後左右滑動瀏覽整組
      try {
        const { group, items: members } = await api('group.items', { id: item.Group_ID });
        store.lastList = members.map(x => ({ ...x, Group_Title: group.Title }));
        openViewer(group.Cover_Item_ID || members[0]?.ID || item.ID);
      } catch (e) { toast(e.message, 'err'); }
      return;
    }
    store.lastList = items; openViewer(item.ID);
  };
  function addItem(it) {
    const el = list ? list.appendChild(listRow(it, open)) : masonry.add(itemCard(it, { square: true, onClick: open }));
    if (el && selected.has(it.ID)) el.classList.add('sel');
  }

  async function load() {
    if (loading || done) return;
    loading = true;
    more.replaceChildren(h('span.spinner'));
    try {
      const payload = { ...f, offset, limit: CONFIG.PAGE_SIZE, collapse: true };
      let r;
      if (offset === 0) {
        const c = cached('list', payload, null, { signal });
        if (c.old && !items.length) {
          // 先顯示上次結果，再以最新資料取代
          c.old.items.forEach(it => { items.push(it); addItem(it); });
          countEl.textContent = '共 ' + c.old.total + ' 筆';
          more.replaceChildren();
        }
        r = await c.fresh;
        const sig = list => list.map(x => [x.ID, x.Updated_At, x.Group_Count || 0, x.Group_Title || ''].join('|')).join(',');
        if (c.old && items.length && sig(c.old.items) === sig(r.items)) {
          // 與快取相同：不重畫（避免圖片閃爍重新載入）
          total = r.total; offset = r.items.length; done = offset >= total;
          countEl.textContent = `共 ${total} 筆`;
          more.replaceChildren(done ? '' : h('button.btn', { on: { click: load } }, '載入更多'));
          return;
        }
        items = []; layout();
      } else {
        r = await api('list', payload, { signal });
      }
      total = r.total;
      r.items.forEach(it => { items.push(it); addItem(it); });
      offset += r.items.length;
      done = offset >= total;
      countEl.textContent = `共 ${total} 筆`;
      if (!total) results.replaceChildren(h('div.empty', svg(ICONS.image), h('div', '沒有符合條件的收藏')));
      more.replaceChildren(done ? '' : h('button.btn', { on: { click: load } }, '載入更多'));
    } catch (e) {
      if (!view.isConnected) return;
      more.replaceChildren(h('button.btn', { on: { click: load } }, svg(ICONS.retry), '重試'));
      // 已顯示本機資料時不清空，只提示
      toast(items.length ? '目前顯示的是上次的資料（' + e.message + '）' : e.message, 'err');
    } finally {
      loading = false;
    }
  }

  function reload() {
    if (!view.isConnected) return;
    if (!preset.favorite) store.galleryState = { ...f };
    offset = 0; total = 0; done = false; items = [];
    search.value = f.q || '';
    renderCatChips(); renderActive();
    foodLink.hidden = f.category !== 'food';
    if (title) document.getElementById('pageTitle').textContent = title;
    else document.getElementById('pageTitle').textContent = f.category ? catName(f.category) : '圖庫';
    layout();
    load();
    checkUntitled();
  }

  async function openFilters() {
    let facets = { countries: {}, cities: {}, tags: {}, eventYears: {} };
    try { facets = await api('facets', {}, { signal }); } catch (e) { toast(e.message, 'err'); }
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
  const sentinelObs = new IntersectionObserver(en => { if (en[0].isIntersecting) load(); }, { root: scroller, rootMargin: '800px' });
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
    const y = scroller.scrollTop; layout(); scroller.scrollTop = y;
  };
  const onUploaded = () => { if (view.isConnected) reload(); };
  window.addEventListener('mg:item-changed', onChanged);
  window.addEventListener('mg:uploaded', onUploaded);

  renderModeSeg();
  reload();
  // 第一次使用、本機還沒有分類資料：先用固定分類名稱，取得後補上
  if (!store.categories.length) ensureCategories({ signal }).then(() => { if (view.isConnected) renderCatChips(); }).catch(() => {});

  return () => {
    sentinelObs.disconnect();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('mg:item-changed', onChanged);
    window.removeEventListener('mg:uploaded', onUploaded);
  };
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
