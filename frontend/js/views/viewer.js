// 大圖檢視：左右滑動、完整資訊、編輯、星級、最愛、下載、刪除
import { h, svg, ICONS, sheet, toast, confirmDialog, stars, starInput, fmtDate, isImage, fileLabel, hasUnconfirmed } from '../ui.js';
import { api } from '../api.js';
import { store, catName, catSchema, ensureCategories, refreshHome } from '../store.js';
import { thumbUrl, originalBlob } from '../media.js';
import { runAi, reviewSuggestion } from './ai.js';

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

  // 觸控滑動
  let sx = 0, sy = 0, dx = 0, tracking = false;
  stage.addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; dx = 0; tracking = true; }, { passive: true });
  stage.addEventListener('touchmove', e => {
    if (!tracking) return;
    dx = e.touches[0].clientX - sx;
    if (Math.abs(e.touches[0].clientY - sy) > Math.abs(dx)) { tracking = false; return; }
    const img = stage.querySelector('img'); if (img) img.style.transform = `translateX(${dx}px)`;
  }, { passive: true });
  stage.addEventListener('touchend', () => {
    const img = stage.querySelector('img'); if (img) img.style.transform = '';
    if (tracking && Math.abs(dx) > 60) step(dx < 0 ? 1 : -1);
    tracking = false;
  });
  const onKey = e => {
    if (document.querySelector('.sheet-backdrop')) return;
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);

  document.body.style.overflow = 'hidden';
  document.getElementById('overlay-root').appendChild(el);
  current = { el, stage, info, titleEl, prevBtn, nextBtn, id: null, item: null, cleanup: () => document.removeEventListener('keydown', onKey) };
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
  const seed = list[i];
  c.stage.querySelectorAll('img,.doc-ph,.vload').forEach(n => n.remove());
  const img = h('img', { alt: seed?.Title || '' });
  c.stage.prepend(img);
  thumbUrl(id).then(u => { if (u && c.id === id && !img.dataset.full) img.src = u; });
  if (seed) renderInfo(seed);

  let item;
  try {
    item = await api('get', { id });
  } catch (e) {
    toast(e.message, 'err');
    return;
  }
  if (c.id !== id) return;
  c.item = item;
  renderInfo(item);

  if (isImage(item.Mime_Type)) {
    const loading = h('div.vload', '載入原圖…');
    c.stage.appendChild(loading);
    try {
      const o = await originalBlob(id);
      if (c.id !== id) return;
      if (o.tooLarge) { loading.textContent = '原檔過大，請用下載開啟'; return; }
      img.dataset.full = '1';
      img.src = URL.createObjectURL(o.blob);
      loading.remove();
    } catch (e) {
      loading.textContent = '原圖載入失敗（' + e.message + '）';
    }
  } else {
    const label = fileLabel(item.Mime_Type, item.Original_File_Name);
    img.onerror = () => img.replaceWith(h('div.doc-ph', svg(ICONS.file), h('div', label)));
    if (!img.src) thumbUrl(id).then(u => { if (!u) img.onerror(); });
  }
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
      h('button.btn.sm', { on: { click: setCover } }, svg(ICONS.cover), '設為封面'),
      h('button.btn.sm.danger', { on: { click: remove } }, svg(ICONS.trash), '刪除')),
    h('dl.kv', kv),
  ].filter(Boolean));
}

function applied(updated) {
  if (!current || current.id !== updated.ID) return;
  current.item = updated;
  renderInfo(updated);
  syncLists(updated);
  store.home = null;
}

async function save(fields) {
  const c = current;
  const item = c.item;
  if (!item) return;
  try {
    const updated = await api('update', { id: item.ID, version: item.Version, fields });
    if (c.id !== item.ID) return;
    c.item = updated;
    renderInfo(updated);
    syncLists(updated);
    store.home = null;
    return updated;
  } catch (e) {
    if (e.code === 'CONFLICT') {
      const latest = e.extra?.current;
      const ok = await confirmDialog('資料已在其他裝置更新',
        '這筆收藏剛在其他裝置被修改。要以您目前的修改覆蓋嗎？選「取消」會載入最新版本。', { okText: '覆蓋' });
      if (ok) {
        const updated = await api('update', { id: item.ID, fields, force: true });
        c.item = updated; renderInfo(updated); syncLists(updated);
        return updated;
      }
      if (latest) { c.item = latest; renderInfo(latest); syncLists(latest); }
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
  const catSel = h('select', store.categories.map(c => h('option', { value: c.id, selected: c.id === category }, c.name)));
  const eventDate = inp(item.Event_Date, 'date');
  const country = inp(item.Country), city = inp(item.City), loc = inp(item.Location);
  const tags = inp(item.Tags ? item.Tags.split(',').join(', ') : '');
  const desc = h('textarea', { value: item.Description || '' });
  const notes = h('textarea', { value: item.Notes || '' });
  let rating = item.Rating || 0;
  const extraBox = h('div.form');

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
      return field(f.label, input, key);
    }));
  };
  catSel.onchange = () => { category = catSel.value; renderExtra(); };
  renderExtra();

  const saveBtn = h('button.btn.primary', '儲存');
  const s = sheet('編輯收藏', h('div.form',
    field('標題', title),
    h('div.field-row', field('分類', catSel), field('事件／拍攝日期', eventDate, 'Event_Date')),
    field('喜好星級', starInput(rating, v => { rating = v; })),
    h('div.field-row', field('國家', country, 'Country'), field('縣市', city, 'City')),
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
    const updated = current ? await save(fields) : null;
    saveBtn.disabled = false;
    if (updated) {
      s.close();
      toast('已儲存');
      if (updated.Category !== item.Category) refreshHome().catch(() => {});
    }
  };
}
