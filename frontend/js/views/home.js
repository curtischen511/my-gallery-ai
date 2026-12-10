import { h, svg, ICONS, CAT_EMOJI, itemCard, toast, confirmDialog } from '../ui.js';
import { store, catName } from '../store.js';
import { draftSummary, discardDraft } from '../draft.js';
import { onQueueChange } from '../uploader.js';
import * as data from '../data.js';
import { thumbUrl } from '../media.js';
import { openViewer } from './viewer.js';

export async function renderHome(view, ctx = {}) {
  const search = h('input', { type: 'search', placeholder: '搜尋標題、地點、標籤、店家…', enterKeyHint: 'search' });
  const goSearch = () => { location.hash = '#/gallery?q=' + encodeURIComponent(search.value.trim()); };
  search.addEventListener('keydown', e => { if (e.key === 'Enter') goSearch(); });

  const body = h('div', skeleton());
  const draftBox = h('div');
  const pendingBox = h('div');
  view.append(
    h('form.searchbar', { role: 'search', on: { submit: e => { e.preventDefault(); goSearch(); } } },
      svg(ICONS.search), search),
    h('div.quick-upload',
      h('a.btn.primary', { href: '#/upload?camera=1' }, svg(ICONS.camera), '拍照收藏'),
      h('a.btn', { href: '#/upload?pick=1' }, svg(ICONS.image), '選擇圖片')),
    pendingBox,
    draftBox,
    body);
  showDraft(draftBox); // 本機 IndexedDB，不等網路

  let shown = '';
  const show = d => {
    const sig = JSON.stringify(d);
    if (sig === shown) return; // 資料沒變：不重畫，圖片不會閃一下重新載入
    shown = sig;
    body.replaceChildren(content(d));
  };
  // 本機資料庫：立即顯示；同步完成後自動更新
  const refresh = () => {
    if (!view.isConnected) return;
    if (data.hasData()) { show(data.home()); prefetchGallery(); }
  };
  const onData = () => refresh();
  const onStatus = e => {
    // 第一次使用且同步失敗：顯示錯誤與重試（有本機資料時只在頂部狀態列提示）
    if (!view.isConnected || data.hasData() || e.detail.state !== 'error') return;
    body.replaceChildren(h('div.empty', '無法載入：' + e.detail.error,
      h('div', { style: { marginTop: '12px' } }, h('button.btn', { on: { click: () => { body.replaceChildren(skeleton()); data.sync(); } } }, '重試'))));
  };
  window.addEventListener('mg:data', onData);
  window.addEventListener('mg:sync-status', onStatus);
  // D-A：上傳佇列中「待完成登記」與失敗的照片，在首頁提醒並提供入口
  const offQueue = onQueueChange(items => showPending(pendingBox, items));
  await data.ready();
  refresh();
  return () => {
    window.removeEventListener('mg:data', onData);
    window.removeEventListener('mg:sync-status', onStatus);
    offQueue();
  };
}

/** 上傳未完成的照片：待完成登記（圖片已在雲端、資料未登記）與上傳失敗 */
function showPending(box, items) {
  const unreg = items.filter(i => i.unregistered && i.state !== 'done').length;
  const failed = items.filter(i => !i.unregistered && i.state === 'error').length;
  if (!unreg && !failed) return box.replaceChildren();
  const text = [unreg ? `${unreg} 張待完成登記` : '', failed ? `${failed} 張上傳失敗` : ''].filter(Boolean).join('、');
  box.replaceChildren(h('div.draft-banner.warn',
    h('div', h('b', `⚠️ 有 ${text}`), h('small', unreg ? '圖片已在雲端，但資料還沒登記，請重試完成登記' : '請到上傳頁查看原因並重試')),
    h('a.btn.sm.primary', { href: '#/upload?fix=1' }, '前往處理')));
}

/** 有未完成的上傳草稿：提醒繼續或捨棄 */
async function showDraft(box) {
  const d = await draftSummary().catch(() => null);
  if (!d || !box.isConnected) return box.replaceChildren();
  box.replaceChildren(h('div.draft-banner',
    h('div', h('b', '📝 有未完成的上傳草稿'), h('small', `${CAT_EMOJI[d.category] || ''} ${catName(d.category)}・${d.count} 張照片`)),
    h('a.btn.sm.primary', { href: '#/upload' }, '繼續'),
    h('button.btn.sm', { type: 'button', on: { click: async () => {
      if (!await confirmDialog('捨棄這份草稿？', `已選的 ${d.count} 張照片與填寫的資料會從這支手機刪除（不影響已上傳的收藏）。`, { okText: '捨棄', danger: true })) return;
      await discardDraft();
      box.replaceChildren();
      toast('已捨棄草稿');
    } } }, '捨棄')));
}

/** 依時段的問候語（V2.0-B5 介面人性化） */
function greeting(d) {
  const hr = new Date().getHours();
  const hi = hr < 5 ? '夜深了 🌙' : hr < 11 ? '早安 ☀️' : hr < 14 ? '午安 🍱' : hr < 18 ? '午後愉快 ☕' : hr < 22 ? '晚上好 🌆' : '晚安 🌙';
  const sub = !d.total ? '還沒有收藏，按上方「拍照收藏」放進第一張吧！'
    : hr >= 11 && hr < 14 || hr >= 17 && hr < 21 ? '吃到好吃的？拍下來收藏吧。' : '今天想收藏什麼呢？';
  return h('div.greeting', h('b', hi), h('span', sub));
}

function content(d) {
  const open = list => item => { store.lastList = list; openViewer(item.ID); };
  return h('div',
    greeting(d),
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

/** 閒置時先把圖庫第一頁的縮圖抓好，切到圖庫時立即顯示 */
let prefetched = false;
function prefetchGallery() {
  if (prefetched) return;
  prefetched = true;
  (window.requestIdleCallback || (fn => setTimeout(fn, 1500)))(() => {
    data.query({ sort: 'newest', collapse: true }).slice(0, 24).forEach(it => thumbUrl(it.ID));
  });
}

function skeleton() {
  return h('div', { style: { marginTop: '16px' } },
    h('div.cat-grid', Array.from({ length: 6 }, () => h('div.skeleton', { style: { aspectRatio: '4/5' } }))));
}
