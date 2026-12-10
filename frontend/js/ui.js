// UI 小工具：DOM 建構、Toast、確認對話框、底部表單、星級、卡片
import { thumbUrl, thumbUrlSync } from './media.js';

/** h('div.cls#id', {attrs, on:{click}}, ...children) */
export function h(sel, attrs, ...children) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
    if (attrs != null) children.unshift(attrs);
    attrs = {};
  }
  const [tag, ...rest] = sel.split(/(?=[.#])/);
  const el = document.createElement(tag || 'div');
  rest.forEach(p => {
    if (p[0] === '.') el.classList.add(p.slice(1));
    else if (p[0] === '#') el.id = p.slice(1);
  });
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'on') Object.entries(v).forEach(([ev, fn]) => el.addEventListener(ev, fn));
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const svg = (inner, cls = '') => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  if (cls) s.setAttribute('class', cls);
  s.innerHTML = inner;
  return s;
};
export const ICONS = {
  star: '<path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/>',
  heart: '<path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
  file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  left: '<path d="M15 18l-6-6 6-6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  grid2: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  grid3: '<path d="M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4zM4 16h4v4H4zM10 16h4v4h-4zM16 16h4v4h-4z"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  retry: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
  restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/>',
  cover: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 15l5-4 4 3 3-2 6 4"/>',
  drive: '<path d="M8 3h8l6 10-4 7H6l-4-7z"/>',
};

export const CAT_EMOJI = { food: '🍜', quote: '❝', photo: '🌄', ppt: '📊', ui: '🖥️', travel: '✈️' };

export function toast(msg, type = '') {
  const el = h('div.toast', { className: 'toast ' + type }, msg);
  document.getElementById('toast-root').appendChild(el);
  setTimeout(() => el.remove(), type === 'err' ? 5000 : 2800);
}

/** 底部表單。content 為 Node；回傳 { el, close } */
export function sheet(title, content, actions = []) {
  const root = document.getElementById('overlay-root');
  const back = h('div.sheet-backdrop');
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  const box = h('div.sheet', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div.grab'), h('h3', title), content,
    actions.length ? h('div.sheet-actions', actions) : null);
  back.appendChild(box);
  back.addEventListener('click', e => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey);
  root.appendChild(back);
  return { el: box, close };
}

/** 確認對話框（刪除等需二次確認） */
export function confirmDialog(title, message, { okText = '確定', danger = false } = {}) {
  return new Promise(resolve => {
    let s;
    const done = v => { s.close(); resolve(v); };
    s = sheet(title, h('p.muted', message), [
      h('button.btn', { on: { click: () => done(false) } }, '取消'),
      h('button.btn', { className: 'btn ' + (danger ? 'danger solid' : 'primary'), on: { click: () => done(true) } }, okText),
    ]);
  });
}

export function stars(n) {
  const wrap = h('span.stars', { 'aria-label': `${n} 顆星` });
  for (let i = 1; i <= 5; i++) wrap.appendChild(svg(ICONS.star, i <= n ? '' : 'off'));
  return wrap;
}

export function starInput(value, onChange) {
  const wrap = h('div.star-input', { role: 'radiogroup', 'aria-label': '喜好星級' });
  const render = () => {
    wrap.innerHTML = '';
    for (let i = 1; i <= 5; i++) {
      const b = h('button', {
        type: 'button', className: i <= value ? 'on' : '', 'aria-label': `${i} 顆星`,
        on: { click: () => { value = value === i ? 0 : i; render(); onChange(value); } },
      }, svg(ICONS.star));
      wrap.appendChild(b);
    }
  };
  render();
  return wrap;
}

export const fmtDate = s => (s ? String(s).slice(0, 10) : '');

export function isImage(mime) { return /^image\//.test(mime || ''); }
export function fileLabel(mime, name) {
  if (/pdf/.test(mime)) return 'PDF';
  if (/powerpoint|presentation/.test(mime)) return (name || '').toLowerCase().endsWith('.ppt') ? 'PPT' : 'PPTX';
  return '';
}

/** 懶載入縮圖 */
const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
  entries.forEach(en => {
    if (!en.isIntersecting) return;
    io.unobserve(en.target);
    loadThumb(en.target);
  });
}, { root: document.getElementById('view'), rootMargin: '400px' }) : null;

/* 縮圖載入失敗自動重試（V2.0-B5 速度優化）
 * 網路失敗的縮圖不再變成「無縮圖」，而是顯示重試中的佔位；依 5 秒、15 秒、45 秒…（最長 5 分鐘）退避重試，
 * 網路恢復、回到 App、或卡片重新捲進畫面且已到重試時間時立即再試。離開頁面的卡片不再重試。 */
const failedThumbs = new Set();
let thumbRetryTimer = null;
function thumbFailed(img) {
  const n = Number(img.dataset.fails || 0) + 1;
  img.dataset.fails = String(n);
  img.dataset.next = String(Date.now() + Math.min(300000, 5000 * 3 ** (n - 1)));
  img.classList.add('thumb-retry');
  failedThumbs.add(img);
  retryIo?.observe(img); // 重新捲進畫面時檢查是否到了重試時間
  scheduleThumbRetry();
}
// 失敗的縮圖另用一個持續觀察的 observer（不在 callback 裡重新 observe，避免立即觸發造成迴圈）
const retryIo = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
  entries.forEach(en => {
    const img = en.target;
    if (!en.isIntersecting || !failedThumbs.has(img)) return;
    if (navigator.onLine && Date.now() >= Number(img.dataset.next || 0)) reloadFailed(img);
  });
}, { root: document.getElementById('view'), rootMargin: '200px' }) : null;
function reloadFailed(img) {
  failedThumbs.delete(img);
  retryIo?.unobserve(img);
  loadThumb(img);
}
function scheduleThumbRetry() {
  clearTimeout(thumbRetryTimer);
  let next = Infinity;
  for (const img of failedThumbs) {
    if (!img.isConnected) { failedThumbs.delete(img); retryIo?.unobserve(img); continue; }
    next = Math.min(next, Number(img.dataset.next || 0));
  }
  if (next < Infinity) thumbRetryTimer = setTimeout(() => retryThumbs(false), Math.max(1000, next - Date.now()));
}
function retryThumbs(now) {
  if (!navigator.onLine) return; // 離線時不輪詢，等 online 事件（C 完成審查 #5）
  for (const img of [...failedThumbs]) {
    if (!img.isConnected) { failedThumbs.delete(img); retryIo?.unobserve(img); continue; }
    if (now || Date.now() >= Number(img.dataset.next || 0)) reloadFailed(img);
  }
  scheduleThumbRetry();
}
window.addEventListener('online', () => retryThumbs(true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && failedThumbs.size) retryThumbs(true); });

function loadThumb(img) {
  thumbUrl(img.dataset.id).then(url => {
    if (url) {
      img.classList.remove('thumb-retry');
      img.src = url; img.onload = () => img.classList.add('loaded');
    } else if (url === false) thumbFailed(img);
    else img.replaceWith(h('div.ftype', img.dataset.label || '無縮圖'));
  });
}

export function lazyThumb(item) {
  const img = h('img', { alt: item.Title || '', decoding: 'async', draggable: false });
  img.dataset.id = item.ID;
  img.dataset.label = fileLabel(item.Mime_Type, item.Original_File_Name) || '無縮圖';
  // 已載入過的縮圖：直接顯示，不淡入、不等捲動偵測
  const ready = thumbUrlSync(item.ID);
  if (ready) { img.src = ready; img.classList.add('loaded'); return img; }
  if (io) io.observe(img); else loadThumb(img);
  return img;
}

/** 圖片卡片：保持原始比例 */
export function itemCard(item, { square = false, onClick } = {}) {
  const ratio = item.Width && item.Height ? (item.Height / item.Width) : 1;
  const thumb = h('div.thumb', { className: 'thumb' + (square ? ' thumb-square' : ''),
    style: square ? {} : { paddingTop: Math.min(Math.max(ratio, 0.5), 2) * 100 + '%' } },
    lazyThumb(item),
    item.Is_Favorite ? h('span.fav', svg(ICONS.heart)) : null,
    hasUnconfirmed(item) ? h('span.badge.warn.pending', '待確認') : null,
    item.Group_Count > 1 ? h('span.stack', '📚 ' + item.Group_Count) : null);
  return h('a.card', { className: 'card' + (item.Group_Count > 1 ? ' is-group' : ''), 'data-id': item.ID,
    href: '#/item/' + item.ID, on: onClick ? { click: e => { e.preventDefault(); onClick(item); } } : {} },
    thumb,
    h('div.meta',
      h('div.title', (item.Group_Count > 1 && item.Group_Title) || item.Title || '（未命名）'),
      h('div.sub', h('span', fmtDate(item.Event_Date || item.Upload_Date)), item.Rating ? stars(item.Rating) : null)));
}

export function hasUnconfirmed(item) {
  return item.Status === 'pending_review' ||
    Object.values(item.Field_Status || {}).some(v => v === 'unconfirmed');
}

export function listRow(item, onClick) {
  return h('div.list-row', { 'data-id': item.ID, on: { click: () => onClick(item) } },
    h('div.lthumb', lazyThumb(item)),
    h('div.ltext',
      h('b', (item.Group_Count > 1 ? `📚 ${item.Group_Count} · ` : '') + ((item.Group_Count > 1 && item.Group_Title) || item.Title || '（未命名）')),
      h('span', [fmtDate(item.Event_Date || item.Upload_Date), item.City, item.Tags].filter(Boolean).join(' · '))),
    item.Rating ? stars(item.Rating) : null);
}

/** 瀑布流：依已知長寬比分配到最短欄 */
export class Masonry {
  constructor(container, cols) {
    this.el = h('div.masonry');
    container.appendChild(this.el);
    this.setCols(cols);
  }
  setCols(n) {
    this.n = n;
    this.el.innerHTML = '';
    this.cols = Array.from({ length: n }, () => this.el.appendChild(h('div.col')));
    this.heights = new Array(n).fill(0);
  }
  add(card, item) {
    const ratio = item.Width && item.Height ? Math.min(Math.max(item.Height / item.Width, 0.5), 2) : 1;
    const i = this.heights.indexOf(Math.min(...this.heights));
    this.cols[i].appendChild(card);
    this.heights[i] += ratio + 0.25;
    return card;
  }
}
