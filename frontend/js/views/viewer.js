// 大圖檢視：左右滑動、完整資訊、編輯、星級、最愛、下載、刪除
import { h, svg, ICONS, sheet, toast, confirmDialog, stars, starInput, fmtDate, isImage, fileLabel, hasUnconfirmed } from '../ui.js';
import { api } from '../api.js';
import * as data from '../data.js';
import { store, catName, catSchema, ensureCategories, categoriesNow, refreshHome } from '../store.js';
import { thumbUrl, originalBlob, previewBlob } from '../media.js';
import { runAi, reviewSuggestion, aiNameBtn } from './ai.js';
import { cityInput, shopHelper, areaFromAddress, rememberCity, restaurantOf, setRestaurantCover } from '../place.js';

let current = null; // { el, id, item, cleanup }

/** 由列表開啟：寫入歷史紀錄，讓手機返回鍵可關閉 */
export function openViewer(id) {
  location.hash = '#/item/' + id;
}

/** router 呼叫：顯示 / 切換 */
export async function showViewer(id) {
  await ensureCategories().catch(() => {});
  if (!current) build();
  load(id);
}

export function closeViewerUI() {
  if (!current) return;
  current.cleanup();
  current.el.remove();
  current = null;
  document.body.style.overflow = '';
}

function build() {
  const titleEl = h('div.vt-title');
  const stage = h('div.viewer-stage');
  const info = h('div.viewer-info');
  const prevBtn = h('button.viewer-nav.prev', { 'aria-label': '上一張', on: { click: () => step(-1) } }, svg(ICONS.left));
  const nextBtn = h('button.viewer-nav.next', { 'aria-label': '下一張', on: { click: () => step(1) } }, svg(ICONS.right));
  const el = h('div.viewer', { role: 'dialog', 'aria-modal': 'true', 'aria-label': '圖片檢視' },
    h('div.viewer-top',
      h('button.icon-btn', { 'aria-label': '關閉', on: { click: close } }, svg(ICONS.close)),
      titleEl,
      h('button.icon-btn', { 'aria-label': '下載原檔', title: '下載原檔', on: { click: download } }, svg(ICONS.download))),
    h('div.viewer-stage-wrap', { style: { display: 'contents' } }, stage),
    info);
  stage.append(prevBtn, nextBtn);

  const zoom = setupZoom(stage);
  const onKey = e => {
    if (document.querySelector('.sheet-backdrop')) return;
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);

  document.body.style.overflow = 'hidden';
  document.getElementById('overlay-root').appendChild(el);
  current = { el, stage, info, titleEl, prevBtn, nextBtn, zoom, id: null, item: null, cleanup: () => { document.removeEventListener('keydown', onKey); zoom.destroy(); } };
}

/**
 * 縮放：雙指捏合放大縮小、放大後單指拖曳、點兩下放大／還原；
 * 未放大時左右滑動切換上一張／下一張。電腦可用滑鼠滾輪縮放、拖曳移動、雙擊放大。
 */
function setupZoom(stage) {
  const z = { s: 1, tx: 0, ty: 0 };
  const MAX = 6;
  const img = () => stage.querySelector('img');
  const rel = (x, y) => { const r = stage.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function apply(anim) {
    const el = img(); if (!el) return;
    if (z.s > 1.6) upgradeOnZoom();
    el.style.transition = anim ? 'transform .25s' : 'none';
    el.style.transform = z.s === 1 && !z.tx && !z.ty ? '' : `translate(${z.tx}px, ${z.ty}px) scale(${z.s})`;
  }
  // 讓圖片不會被拖出畫面（以實際顯示的圖片範圍計算，扣掉 contain 的留白）
  function clamp() {
    const el = img(); if (!el) return;
    const W = stage.clientWidth, H = stage.clientHeight;
    const nw = el.naturalWidth || W, nh = el.naturalHeight || H;
    const fit = Math.min(W / nw, H / nh);
    const fix = (len, disp, off, t) => {
      const size = disp * z.s;
      if (size <= len) return (len - size) / 2 - off * z.s;
      return Math.min(-off * z.s, Math.max(len - (off + disp) * z.s, t));
    };
    z.tx = fix(W, nw * fit, (W - nw * fit) / 2, z.tx);
    z.ty = fix(H, nh * fit, (H - nh * fit) / 2, z.ty);
  }
  function zoomAt(px, py, ns) {
    ns = Math.max(1, Math.min(MAX, ns));
    z.tx = px - (px - z.tx) * ns / z.s;
    z.ty = py - (py - z.ty) * ns / z.s;
    z.s = ns;
    if (z.s === 1) { z.tx = 0; z.ty = 0; }
    clamp();
  }
  function reset(anim) { z.s = 1; z.tx = 0; z.ty = 0; apply(anim); }
  function toggleAt(p) { if (z.s > 1) reset(true); else { zoomAt(p.x, p.y, 2.5); apply(true); } }

  // 觸控
  let mode = null, st = {}, lastTap = 0;
  stage.addEventListener('touchstart', e => {
    if (e.target.closest('button')) return;
    const t = [...e.touches].map(t => rel(t.clientX, t.clientY));
    if (t.length >= 2) {
      mode = 'pinch';
      st = { d: dist(t[0], t[1]) || 1, s: z.s, mx: (t[0].x + t[1].x) / 2, my: (t[0].y + t[1].y) / 2, tx: z.tx, ty: z.ty };
    } else if (t.length === 1) {
      mode = z.s > 1 ? 'pan' : 'swipe';
      st = { x: t[0].x, y: t[0].y, tx: z.tx, ty: z.ty, t: Date.now(), moved: false, dx: 0 };
    }
  }, { passive: true });
  stage.addEventListener('touchmove', e => {
    if (!mode) return;
    const t = [...e.touches].map(t => rel(t.clientX, t.clientY));
    if (mode === 'pinch' && t.length >= 2) {
      e.preventDefault();
      const ns = Math.max(0.8, Math.min(MAX, st.s * dist(t[0], t[1]) / st.d));
      const mx = (t[0].x + t[1].x) / 2, my = (t[0].y + t[1].y) / 2;
      const k = ns / st.s;
      z.s = ns;
      z.tx = mx - (st.mx - st.tx) * k;
      z.ty = my - (st.my - st.ty) * k;
      apply(false);
    } else if (mode === 'pan' && t.length === 1) {
      e.preventDefault();
      z.tx = st.tx + (t[0].x - st.x); z.ty = st.ty + (t[0].y - st.y);
      if (Math.hypot(t[0].x - st.x, t[0].y - st.y) > 8) st.moved = true;
      clamp(); apply(false);
    } else if (mode === 'swipe' && t.length === 1) {
      const dx = t[0].x - st.x, dy = t[0].y - st.y;
      if (Math.hypot(dx, dy) > 8) st.moved = true;
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 12) { mode = null; reset(true); return; }
      e.preventDefault();
      st.dx = dx; z.tx = dx; apply(false);
    }
  }, { passive: false });
  stage.addEventListener('touchend', e => {
    if (mode === 'pinch') {
      if (e.touches.length === 1) {
        // 放開一指：改成拖曳
        const p = rel(e.touches[0].clientX, e.touches[0].clientY);
        if (z.s < 1.05) { reset(true); mode = null; return; }
        clamp(); apply(true);
        mode = 'pan'; st = { x: p.x, y: p.y, tx: z.tx, ty: z.ty, t: 0, moved: true };
        return;
      }
      if (z.s < 1.05) reset(true); else { clamp(); apply(true); }
      mode = null; return;
    }
    if (mode === 'swipe') {
      const dx = st.dx;
      z.tx = 0;
      if (Math.abs(dx) > 60) { apply(false); step(dx < 0 ? 1 : -1); }
      else apply(true);
    }
    if ((mode === 'swipe' || mode === 'pan') && !st.moved && Date.now() - st.t < 300) {
      const now = Date.now();
      if (now - lastTap < 320) { toggleAt({ x: st.x, y: st.y }); lastTap = 0; }
      else lastTap = now;
    }
    if (!e.touches.length) mode = null;
  });

  // iOS Safari：避免整頁跟著縮放
  stage.addEventListener('gesturestart', e => e.preventDefault());

  // 滑鼠
  stage.addEventListener('wheel', e => {
    if (!img()) return;
    e.preventDefault();
    const p = rel(e.clientX, e.clientY);
    zoomAt(p.x, p.y, z.s * Math.exp(-e.deltaY * 0.0022));
    apply(false);
  }, { passive: false });
  stage.addEventListener('dblclick', e => { if (!e.target.closest('button')) toggleAt(rel(e.clientX, e.clientY)); });
  let drag = null;
  stage.addEventListener('mousedown', e => {
    if (z.s <= 1 || e.button !== 0 || e.target.closest('button')) return;
    e.preventDefault();
    drag = { x: e.clientX, y: e.clientY, tx: z.tx, ty: z.ty };
    stage.classList.add('dragging');
  });
  const onMove = e => {
    if (!drag) return;
    z.tx = drag.tx + e.clientX - drag.x; z.ty = drag.ty + e.clientY - drag.y;
    clamp(); apply(false);
  };
  const onUp = () => { drag = null; stage.classList.remove('dragging'); };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);

  return {
    reset: () => reset(false), refit: () => { clamp(); apply(false); },
    destroy: () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); },
  };
}

function close() {
  if (history.length > 1 && location.hash.startsWith('#/item/')) history.back();
  else location.hash = '#/home';
}

function step(d) {
  const list = store.lastList || [];
  const i = list.findIndex(x => x.ID === current?.id);
  const next = list[i + d];
  if (next) location.replace('#/item/' + next.ID);
}

async function load(id) {
  const c = current;
  c.id = id;
  const list = store.lastList || [];
  const i = list.findIndex(x => x.ID === id);
  c.prevBtn.hidden = i <= 0;
  c.nextBtn.hidden = i < 0 || i >= list.length - 1;

  // 先用縮圖立即顯示，再載入原圖
  const seed = list[i] || data.get(id);
  c.stage.querySelectorAll('img,.doc-ph,.vload').forEach(n => n.remove());
  const img = h('img', { alt: seed?.Title || '', draggable: false });
  img.addEventListener('load', () => c.zoom.refit());
  c.stage.prepend(img);
  c.zoom.reset();
  c.shown = { id, kind: 'thumb' };
  thumbUrl(id).then(u => { if (u && c.id === id && !img.dataset.full) img.src = u; });
  if (seed) renderInfo(seed);

  // 預覽圖與資料同時開始載入（不必等資料回來）
  const pvP = previewBlob(id).catch(() => ({ missing: true }));
  // 完整資料（含 AI 分析）向後端取得；離線或失敗時用本機資料
  const itemP = api('get', { id }).catch(e => { const local = data.get(id); if (local) return local; throw e; });
  showLarge(id, img, seed, pvP, itemP);

  let item;
  try {
    item = await itemP;
  } catch (e) {
    toast(e.message, 'err');
    return;
  }
  if (c.id !== id) return;
  c.item = item;
  renderInfo(item);
}

/** 大圖：先顯示中尺寸預覽圖；原圖本來就小或沒有預覽圖時才載原圖；放大時再換原圖 */
async function showLarge(id, img, seed, pvP, itemP) {
  const c = current;
  const setSrc = (url, kind) => { if (c.id !== id) return; img.dataset.full = '1'; img.src = url; c.shown = { id, kind }; };
  const loading = h('div.vload', '載入中…');
  const t = setTimeout(() => { if (c.id === id && !loading.isConnected) c.stage.appendChild(loading); }, 250);
  const done = () => { clearTimeout(t); loading.remove(); };
  try {
    const pv = await pvP;
    if (c.id !== id) return done();
    if (pv.blob) {
      setSrc(pv.url || (pv.url = URL.createObjectURL(pv.blob)), 'preview');
      done(); preloadNeighbors(id);
      return;
    }
    const mime = seed?.Mime_Type || (await itemP.catch(() => ({}))).Mime_Type || '';
    if (!isImage(mime)) {
      done();
      const label = fileLabel(mime, seed?.Original_File_Name);
      img.onerror = () => img.replaceWith(h('div.doc-ph', svg(ICONS.file), h('div', label)));
      if (!img.src) thumbUrl(id).then(u => { if (!u) img.onerror(); });
      return;
    }
    loading.textContent = '載入原圖…';
    await loadOriginal(id, img, loading);
    clearTimeout(t);
    preloadNeighbors(id);
  } catch (e) {
    loading.textContent = '圖片載入失敗（' + e.message + '）';
  }
}

async function loadOriginal(id, img, loading) {
  const c = current;
  const o = await originalBlob(id);
  if (c.id !== id) return;
  if (o.tooLarge) { if (loading) loading.textContent = '原檔過大，請用下載開啟'; return; }
  img.dataset.full = '1';
  img.src = o.url || (o.url = URL.createObjectURL(o.blob));
  c.shown = { id, kind: 'original' };
  loading?.remove();
}

/** 放大超過 1.6 倍：預覽圖換成原圖，細節更清楚 */
function upgradeOnZoom() {
  const c = current;
  if (!c || !c.shown || c.shown.kind !== 'preview' || c.upgrading === c.id) return;
  if (!isImage(c.item?.Mime_Type)) return;
  const id = c.id;
  c.upgrading = id;
  const img = c.stage.querySelector('img');
  const loading = h('div.vload', '載入原圖（更清晰）…');
  c.stage.appendChild(loading);
  loadOriginal(id, img, loading).catch(() => loading.remove()).finally(() => { if (c.upgrading === id) c.upgrading = null; });
}

/** 預先載入前後各一張：左右滑動時立即顯示 */
function preloadNeighbors(id) {
  const list = store.lastList || [];
  const i = list.findIndex(x => x.ID === id);
  [list[i + 1], list[i - 1]].filter(Boolean).forEach(x => {
    previewBlob(x.ID).then(pv => {
      if (!pv.blob && pv.useOriginal && isImage(x.Mime_Type)) originalBlob(x.ID).catch(() => {});
    }).catch(() => {});
    thumbUrl(x.ID);
  });
}

function renderInfo(item) {
  const c = current;
  c.titleEl.textContent = item.Title || '';
  const extra = item.Extra || {};
  const fs = item.Field_Status || {};
  const schema = catSchema(item.Category);
  const kv = [];
  const row = (label, val, key) => {
    if (val === '' || val == null || (Array.isArray(val) && !val.length)) return;
    kv.push(h('dt', label), h('dd', Array.isArray(val) ? val.join('、') : String(val),
      fs[key] === 'unconfirmed' ? h('span.badge.warn', { style: { marginLeft: '6px' } }, '待確認') : null));
  };
  row('分類', catName(item.Category));
  row('事件日期', item.Event_Date, 'Event_Date');
  row('上傳日期', fmtDate(item.Upload_Date));
  row('國家', item.Country, 'Country');
  row('縣市', item.City, 'City');
  row('地點', item.Location, 'Location');
  schema.forEach(f => row(f.label, extra[f.key], 'Extra.' + f.key));
  row('標籤', item.Tags ? item.Tags.split(',').map(t => '#' + t).join(' ') : '');
  row('描述', item.Description);
  row('備註', item.Notes);
  row('原始檔名', item.Original_File_Name);

  let groupBox = null;
  if (item.Group_ID) {
    const members = (store.lastList || []).filter(x => x.Group_ID === item.Group_ID);
    const k = members.findIndex(x => x.ID === item.ID);
    const label = members.length > 1 && k >= 0 ? `第 ${k + 1} / ${members.length} 張` : '';
    groupBox = h('div.group-box',
      h('div', h('b', '📚 ' + (members[0]?.Group_Title || item.Group_Title || '組合')), label ? h('span.muted', ' · ' + label) : null),
      h('div.viewer-actions', { style: { margin: '8px 0 0' } },
        members.length < 2 || k < 0 ? h('button.btn.sm', { on: { click: () => browseGroup(item) } }, '瀏覽整組') : null,
        h('button.btn.sm', { on: { click: () => setGroupCover(item) } }, svg(ICONS.cover), '設為組合封面'),
        h('button.btn.sm', { on: { click: () => renameGroup(item) } }, svg(ICONS.edit), '組合名稱'),
        h('button.btn.sm', { on: { click: () => ungroup(item) } }, '移出這組')));
  }

  // 美食：設為這家店小卡的封面
  const rest = item.Category === 'food' ? restaurantOf(item.ID) : null;
  const restBtn = rest && rest.count > 1 && rest.coverItemId !== item.ID
    ? h('button.btn.sm', { on: { click: async () => {
      try { await setRestaurantCover(item.ID, rest); restBtn.remove(); } catch (e) { toast(e.message, 'err'); }
    } } }, svg(ICONS.cover), `設為「${rest.name}」封面`)
    : null;
  const favBtn = h('button.btn.sm', { on: { click: () => save({ Is_Favorite: !item.Is_Favorite }) } },
    svg(ICONS.heart), item.Is_Favorite ? '取消最愛' : '加入最愛');
  if (item.Is_Favorite) favBtn.querySelector('svg').style.fill = 'currentColor';

  c.info.replaceChildren(...[
    h('h2', item.Title || '（未命名）'),
    hasUnconfirmed(item) ? h('span.badge.warn', '有欄位待確認') : null,
    h('div', { style: { margin: '6px 0' } }, starInput(item.Rating || 0, v => save({ Rating: v }))),
    h('div.viewer-actions',
      favBtn,
      h('button.btn.sm', { on: { click: () => openEditor(item) } }, svg(ICONS.edit), '編輯'),
      h('button.btn.sm', { on: { click: () => runAi(item, applied) } }, '✨ AI 分析'),
      item.AI_Analysis ? h('button.btn.sm', { on: { click: () => reviewSuggestion(item, item.AI_Analysis, applied) } }, '查看 AI 建議') : null,
      restBtn,
      h('button.btn.sm', { on: { click: setCover } }, svg(ICONS.cover), `設為「${catName(item.Category)}」封面`),
      h('button.btn.sm.danger', { on: { click: remove } }, svg(ICONS.trash), '刪除')),
    groupBox,
    h('dl.kv', kv),
  ].filter(Boolean));
}

async function browseGroup(item) {
  const { group, items } = data.groupItems(item.Group_ID);
  store.lastList = items.map(x => ({ ...x, Group_Title: group.Title }));
  load(item.ID);
}

async function renameGroup(item) {
  const cur = (store.lastList || []).find(x => x.Group_ID === item.Group_ID && x.Group_Title)?.Group_Title || '';
  const input = h('input', { type: 'text', value: cur, placeholder: '組合名稱' });
  const btn = h('button.btn.primary', '儲存');
  const s = sheet('組合名稱', h('div.form', h('div.field', h('label', '名稱（也會改 Drive 資料夾名稱）'), input,
    aiNameBtn(input, () => ({ id: item.Group_ID })))),
    [h('button.btn', { on: { click: () => s.close() } }, '取消'), btn]);
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      const g = await api('group.rename', { id: item.Group_ID, title: input.value });
      (store.lastList || []).forEach(x => { if (x.Group_ID === item.Group_ID) x.Group_Title = g.Title; });
      s.close(); toast('已更新');
      if (current?.item) renderInfo(current.item);
      window.dispatchEvent(new CustomEvent('mg:uploaded'));
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  };
}

async function setGroupCover(item) {
  try {
    await api('group.setCover', { id: item.Group_ID, itemId: item.ID });
    toast('已設為組合封面，圖庫會顯示這張');
    window.dispatchEvent(new CustomEvent('mg:uploaded'));
  } catch (e) { toast(e.message, 'err'); }
}

async function ungroup(item) {
  const ok = await confirmDialog('移出這組？', '這張會變回單獨的收藏，檔案搬回分類資料夾。', { okText: '移出' });
  if (!ok) return;
  try {
    await api('group.ungroup', { itemIds: [item.ID] });
    toast('已移出組合');
    const updated = await api('get', { id: item.ID });
    if (current?.id === item.ID) { current.item = updated; renderInfo(updated); }
    window.dispatchEvent(new CustomEvent('mg:uploaded'));
  } catch (e) { toast(e.message, 'err'); }
}

function applied(updated) {
  if (!current || current.id !== updated.ID) return;
  current.item = updated;
  renderInfo(updated);
  syncLists(updated);
  store.home = null;
}

/**
 * 儲存欄位。base：要修改的收藏（編輯器傳入）；省略時為檢視器目前顯示的那張。
 * 檢視器沒開（例如從上傳完成畫面直接編輯）也能儲存；檢視器正顯示同一張時一併更新畫面。
 */
async function save(fields, base) {
  const c = current;
  const item = (base && c?.id === base.ID ? c.item : base) || c?.item;
  if (!item) return;
  const showing = () => c && c === current && c.id === item.ID;
  const shown = updated => {
    if (showing()) { c.item = updated; renderInfo(updated); }
    syncLists(updated);
    store.home = null;
  };
  try {
    const updated = await api('update', { id: item.ID, version: item.Version, fields });
    shown(updated);
    return updated;
  } catch (e) {
    if (e.code === 'CONFLICT') {
      const latest = e.extra?.current;
      const ok = await confirmDialog('資料已在其他裝置更新',
        '這筆收藏剛在其他裝置被修改。要以您目前的修改覆蓋嗎？選「取消」會載入最新版本。', { okText: '覆蓋' });
      if (ok) {
        const updated = await api('update', { id: item.ID, fields, force: true });
        shown(updated);
        return updated;
      }
      if (latest) shown(latest);
    } else toast(e.message, 'err');
  }
}

function syncLists(item) {
  const list = store.lastList || [];
  const i = list.findIndex(x => x.ID === item.ID);
  if (i >= 0) list[i] = { ...list[i], ...item };
  window.dispatchEvent(new CustomEvent('mg:item-changed', { detail: item }));
}

async function setCover() {
  const item = current.item;
  if (!item) return;
  try {
    await api('setCover', { category: item.Category, itemId: item.ID });
    store.home = null;
    toast(`已設為「${catName(item.Category)}」封面`);
  } catch (e) { toast(e.message, 'err'); }
}

async function remove() {
  const item = current.item;
  if (!item) return;
  const ok = await confirmDialog('刪除這筆收藏？',
    `「${item.Title || '未命名'}」會移到回收筒，可以在「設定 → 回收筒」還原。`, { okText: '刪除', danger: true });
  if (!ok) return;
  try {
    await api('delete', { id: item.ID, confirm: true });
    toast('已移到回收筒');
    store.home = null;
    const list = store.lastList || [];
    const i = list.findIndex(x => x.ID === item.ID);
    const next = list[i + 1] || list[i - 1];
    if (i >= 0) list.splice(i, 1);
    window.dispatchEvent(new CustomEvent('mg:item-changed', { detail: { ...item, _deleted: true } }));
    if (next) location.replace('#/item/' + next.ID); else close();
  } catch (e) { toast(e.message, 'err'); }
}

async function download() {
  const item = current?.item;
  if (!item) return;
  toast('準備下載…');
  try {
    const o = await originalBlob(item.ID);
    if (o.tooLarge) { window.open(o.driveUrl, '_blank', 'noopener'); return; }
    const a = h('a', { href: URL.createObjectURL(o.blob), download: o.name || item.Original_File_Name });
    document.body.appendChild(a); a.click(); a.remove();
  } catch (e) { toast('下載失敗：' + e.message, 'err'); }
}

/* ---------- 編輯器 ---------- */
export function openEditor(item) {
  const extra = { ...(item.Extra || {}) };
  const fs = { ...(item.Field_Status || {}) };
  let category = item.Category;
  const field = (label, input, key) => {
    const wrap = h('div.field', { className: 'field' + (fs[key] === 'unconfirmed' ? ' unconfirmed' : '') }, h('label', label), input);
    if (key) {
      const chk = h('input', { type: 'checkbox', checked: fs[key] === 'unconfirmed' });
      chk.onchange = () => { fs[key] = chk.checked ? 'unconfirmed' : ''; wrap.classList.toggle('unconfirmed', chk.checked); };
      wrap.appendChild(h('label.hint', { style: { display: 'flex', gap: '6px', alignItems: 'center', fontWeight: 400 } }, chk, '標記為待確認'));
    }
    return wrap;
  };
  const inp = (v, type = 'text') => h('input', { type, value: v ?? '' });
  const title = inp(item.Title);
  const titleAi = h('button.btn.sm', { type: 'button', style: { marginTop: '8px' } }, '✨ AI 依圖片取名');
  titleAi.onclick = async () => {
    titleAi.disabled = true; titleAi.textContent = '取名中…';
    try {
      const { results } = await api('ai.title', { ids: [item.ID], force: true }, { retries: 0 });
      const r = results[0] || {};
      if (r.error) throw new Error(r.error);
      title.value = r.title;
      // 後端已寫入標題（版本 +1）：更新目前資料，避免儲存時被判定衝突
      const fresh = await api('get', { id: item.ID });
      item.Version = fresh.Version;
      if (current?.id === item.ID) { current.item = fresh; renderInfo(fresh); syncLists(fresh); }
    } catch (e) { toast(e.message, 'err'); }
    finally { titleAi.disabled = false; titleAi.textContent = '✨ AI 依圖片取名'; }
  };
  const catSel = h('select', categoriesNow().map(c => h('option', { value: c.id, selected: c.id === category }, c.name)));
  const eventDate = inp(item.Event_Date, 'date');
  const country = inp(item.Country), city = cityInput(item.City), loc = inp(item.Location);
  const tags = inp(item.Tags ? item.Tags.split(',').join(', ') : '');
  const desc = h('textarea', { value: item.Description || '' });
  const notes = h('textarea', { value: item.Notes || '' });
  let rating = item.Rating || 0;
  const extraBox = h('div.form');
  const inputs = {};
  const wraps = {};

  const renderExtra = () => {
    extraBox.replaceChildren(...catSchema(category).map(f => {
      const key = 'Extra.' + f.key;
      let input;
      if (f.type === 'textarea') input = h('textarea', { value: extra[f.key] ?? '' });
      else if (f.type === 'select') input = h('select', h('option', { value: '' }, '—'),
        f.options.map(o => h('option', { value: o, selected: extra[f.key] === o }, o)));
      else if (f.type === 'multiselect') {
        const cur = new Set(Array.isArray(extra[f.key]) ? extra[f.key] : []);
        input = h('div.checks', f.options.map(o => {
          const b = h('button.chip', { type: 'button', className: 'chip' + (cur.has(o) ? ' on' : '') }, o);
          b.onclick = () => { cur.has(o) ? cur.delete(o) : cur.add(o); b.classList.toggle('on'); extra[f.key] = [...cur]; };
          return b;
        }));
        return field(f.label, input, key);
      } else input = inp(extra[f.key], f.type === 'number' ? 'number' : f.type === 'url' ? 'url' : 'text');
      if (f.readonlyAfterSet && extra[f.key]) input.readOnly = true;
      input.addEventListener('input', () => { extra[f.key] = input.value; });
      input.addEventListener('change', () => { extra[f.key] = input.value; });
      inputs[f.key] = input;
      const w = field(f.label, input, key);
      wraps[key] = w;
      // 美食：輸入店名 → 建議已收藏的店／上網查地址，選了自動帶入縣市與地址
      if (f.key === 'shop_name' && category === 'food') {
        w.insertBefore(shopHelper(input, {
          getCity: () => city.value.trim(),
          onPick: r => {
            const setX = (k, v) => {
              if (!v || !inputs[k]) return;
              inputs[k].value = v; extra[k] = v; confirmField('Extra.' + k);
            };
            if (r.name && r.name !== input.value && !input.value.trim()) { input.value = r.name; extra.shop_name = r.name; }
            confirmField('Extra.shop_name');
            setX('address', r.address);
            if (inputs.area && !inputs.area.value) setX('area', r.area || areaFromAddress(r.address));
            setX('map_url', r.mapUrl);
            if (r.city) { city.value = r.city; confirmField('City'); }
            if (r.country && !country.value) country.value = r.country;
            if (r.address && !loc.value) loc.value = r.address;
          },
        }), w.querySelector('label.hint'));
      }
      return w;
    }));
  };
  // 使用者親自挑選的值：取消「待確認」
  const confirmField = key => {
    fs[key] = '';
    const w = wraps[key];
    if (w) { w.classList.remove('unconfirmed'); const c = w.querySelector('label.hint input'); if (c) c.checked = false; }
  };
  city.addEventListener('change', () => { confirmField('City'); rememberCity(city.value); }); // 親自點選縣市 = 已確認
  catSel.onchange = () => { category = catSel.value; renderExtra(); };
  renderExtra();

  const saveBtn = h('button.btn.primary', '儲存');
  const s = sheet('編輯收藏', h('div.form',
    h('div.field', h('label', '標題'), title, titleAi),
    h('div.field-row', field('分類', catSel), field('事件／拍攝日期', eventDate, 'Event_Date')),
    field('喜好星級', starInput(rating, v => { rating = v; })),
    (wraps.City = field('縣市', city, 'City')),
    field('國家', country, 'Country'),
    field('地點／地址', loc, 'Location'),
    extraBox,
    field('標籤（以逗號分隔）', tags),
    field('描述', desc),
    field('備註', notes),
  ), [h('button.btn', { on: { click: () => s.close() } }, '取消'), saveBtn]);

  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    const fields = {
      Title: title.value.trim(), Category: category, Event_Date: eventDate.value,
      Country: country.value.trim(), City: city.value.trim(), Location: loc.value.trim(),
      Tags: tags.value, Rating: rating, Description: desc.value, Notes: notes.value,
      Extra: extra, Field_Status: fs,
    };
    if (item.Status === 'pending_review' && !Object.values(fs).includes('unconfirmed')) fields.Status = 'active';
    const updated = await save(fields, item);
    saveBtn.disabled = false;
    if (updated) {
      s.close();
      toast('已儲存');
      if (updated.Category !== item.Category) refreshHome().catch(() => {});
    }
  };
}
