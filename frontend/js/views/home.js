import { h, svg, ICONS, CAT_EMOJI, itemCard, toast } from '../ui.js';
import { store, homeCached } from '../store.js';
import { thumbUrl } from '../media.js';
import { cached } from '../api.js';
import { CONFIG } from '../config.js';
import { openViewer } from './viewer.js';

export async function renderHome(view, ctx = {}) {
  const search = h('input', { type: 'search', placeholder: '搜尋標題、地點、標籤、店家…', enterKeyHint: 'search' });
  const goSearch = () => { location.hash = '#/gallery?q=' + encodeURIComponent(search.value.trim()); };
  search.addEventListener('keydown', e => { if (e.key === 'Enter') goSearch(); });

  const body = h('div', skeleton());
  view.append(
    h('form.searchbar', { role: 'search', on: { submit: e => { e.preventDefault(); goSearch(); } } },
      svg(ICONS.search), search),
    h('div.quick-upload',
      h('a.btn.primary', { href: '#/upload?camera=1' }, svg(ICONS.camera), '拍照收藏'),
      h('a.btn', { href: '#/upload' }, svg(ICONS.image), '選擇圖片')),
    body);

  let shown = '';
  const show = d => {
    const sig = JSON.stringify(d);
    if (sig === shown) return; // 資料沒變：不重畫，圖片不會閃一下重新載入
    shown = sig;
    body.replaceChildren(content(d));
  };
  const c = homeCached(d => { if (view.isConnected) show(d); }, { signal: ctx.signal });
  const first = store.home || c.old;
  if (first) show(first);
  c.fresh.then(() => prefetchGallery()).catch(() => {});
  try {
    await c.fresh;
  } catch (e) {
    if (!view.isConnected) return;
    // 網路失敗：保留本機資料，只有完全沒有資料時才顯示錯誤
    if (!first) body.replaceChildren(h('div.empty', '無法載入：' + e.message,
      h('div', { style: { marginTop: '12px' } }, h('button.btn', { on: { click: () => location.reload() } }, '重試'))));
    else toast('目前顯示的是上次的資料（' + e.message + '）', 'err');
  }
}

function content(d) {
  const open = list => item => { store.lastList = list; openViewer(item.ID); };
  return h('div',
    h('div.hero-stats',
      h('div.stat', h('b', d.total), h('span', '收藏總數')),
      h('div.stat', h('b', d.favoriteCount), h('span', '我的最愛')),
      h('div.stat', h('b', d.categories.filter(c => c.count).length + '/6'), h('span', '使用中分類'))),

    h('section.section',
      h('div.section-head', h('h2', '收藏分類')),
      h('div.cat-grid', d.categories.map(catCard))),

    strip('最新上傳', d.latest, '#/gallery?sort=newest', open(d.latest)),
    strip('最近收藏', d.recent, '#/gallery?sort=newest', open(d.recent)),
    strip('我的最愛', d.favorites, '#/favorites', open(d.favorites)),
  );
}

function catCard(c) {
  const img = h('img', { alt: '', draggable: false });
  const card = h('a.cat-card', { href: c.id === 'food' ? '#/restaurants' : '#/gallery?cat=' + c.id, 'aria-label': `${c.name}，${c.count} 筆` },
    h('div.cat-ph', CAT_EMOJI[c.id] || '📁'),
    h('div.cat-info', h('b', c.name), h('span', c.id === 'food' ? `${c.count} 張 · 餐廳小卡` : `${c.count} 筆收藏`)));
  if (c.coverItemId) {
    thumbUrl(c.coverItemId).then(url => {
      if (!url) return;
      img.src = url;
      card.querySelector('.cat-ph')?.remove();
      card.prepend(img);
    });
  }
  return card;
}

function strip(title, items, more, onClick) {
  return h('section.section',
    h('div.section-head', h('h2', title), items.length ? h('a', { href: more }, '查看全部') : null),
    items.length
      ? h('div.hscroll', items.map(it => itemCard(it, { square: true, onClick })))
      : h('div.empty', { style: { padding: '20px' } }, '目前沒有項目'));
}

/** 閒置時先把圖庫第一頁與縮圖抓好，切到圖庫時立即顯示 */
let prefetched = false;
function prefetchGallery() {
  if (prefetched) return;
  prefetched = true;
  const run = () => cached('list', { sort: 'newest', offset: 0, limit: CONFIG.PAGE_SIZE, collapse: true }).fresh
    .then(r => r.items.slice(0, 24).forEach(it => thumbUrl(it.ID)))
    .catch(() => { prefetched = false; });
  (window.requestIdleCallback || (fn => setTimeout(fn, 1500)))(run);
}

function skeleton() {
  return h('div', { style: { marginTop: '16px' } },
    h('div.cat-grid', Array.from({ length: 6 }, () => h('div.skeleton', { style: { aspectRatio: '4/5' } }))));
}
