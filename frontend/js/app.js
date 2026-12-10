import { h, toast } from './ui.js';
import { isLoggedIn, renderLogin } from './auth.js';
import { loadQueue } from './uploader.js';
import { renderHome } from './views/home.js';
import { renderGallery } from './views/gallery.js';
import { renderUpload, resumeUploads } from './views/upload.js';
import { renderSettings } from './views/settings.js';
import { renderRestaurants } from './views/restaurants.js';
import { showViewer, closeViewerUI } from './views/viewer.js';
import * as data from './data.js';
import { clearCached } from './api.js';
import { APP_VERSION } from './config.js';

// 換版本後第一次開啟：清除舊版留下的回應快取（mg_c_*），避免 v1.x 的格式殘留（建置指令第 8 步）。
// 只清快取；登入、上傳佇列、草稿、本機資料庫都不動
try {
  if (localStorage.getItem('mg_app_ver') !== APP_VERSION) { clearCached(); localStorage.setItem('mg_app_ver', APP_VERSION); }
} catch { /* 無法使用 localStorage 時略過 */ }

const view = document.getElementById('view');
const titleEl = document.getElementById('pageTitle');
const tabbar = document.getElementById('tabbar');
let cleanup = null;
let currentBase = null;
let navSeq = 0;              // 每次導覽 +1：較舊的導覽完成時一律丟棄，不可寫入新頁面
const scrollMem = new Map(); // 各頁面離開時的捲動位置

const ROUTES = {
  home: { title: 'My Gallery AI', render: (v, q, ctx) => renderHome(v, ctx) },
  gallery: { title: '圖庫', render: (v, q, ctx) => renderGallery(v, q, { ctx }) },
  upload: { title: '上傳收藏', render: (v, q, ctx) => renderUpload(v, q, ctx) },
  favorites: { title: '我的最愛', render: (v, q, ctx) => renderGallery(v, q, { preset: { favorite: true }, title: '我的最愛', ctx }) },
  settings: { title: '設定', render: (v, q, ctx) => renderSettings(v, ctx) },
  restaurants: { title: '美食餐廳', render: (v, q, ctx) => renderRestaurants(v, q, ctx), tab: 'gallery' },
};

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'home';
  const [path, qs] = raw.split('?');
  return { parts: path.split('/'), query: new URLSearchParams(qs || '') };
}

async function route() {
  if (!isLoggedIn()) return showLogin();
  const { parts, query } = parseHash();

  // 檢視器疊在目前頁面上
  if (parts[0] === 'item' && parts[1]) {
    if (!currentBase) renderBase('home', new URLSearchParams());
    return showViewer(parts[1]);
  }
  closeViewerUI();
  const name = ROUTES[parts[0]] ? parts[0] : 'home';
  const key = name + '?' + query.toString();
  if (currentBase === key && view.firstElementChild?.isConnected) return; // 從檢視器返回：保留原頁面與捲動位置
  renderBase(name, query);
}

/**
 * 換頁：
 * 1. 立即建立新的頁面容器並放進畫面（框架先出現，不等網路）
 * 2. 舊頁面的請求全部取消（AbortController），舊頁面晚到的結果不會寫進新頁面
 * 3. 每個頁面有自己的容器，頁面內以 page.isConnected 判斷自己是否仍在畫面上
 */
async function renderBase(name, query) {
  const seq = ++navSeq;
  if (currentBase) scrollMem.set(currentBase, view.scrollTop);
  if (typeof cleanup === 'function') { try { cleanup(); } catch (e) { console.error(e); } }
  const ctl = new AbortController();
  cleanup = () => ctl.abort();

  const key = name + '?' + query.toString();
  currentBase = key;
  tabbar.hidden = false;
  const page = h('div.page');
  view.replaceChildren(page);
  view.scrollTop = 0;
  titleEl.textContent = ROUTES[name].title;
  const tab = ROUTES[name].tab || name;
  tabbar.querySelectorAll('a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));

  const savedY = scrollMem.get(key) || 0;
  const restoreScroll = () => {
    if (seq === navSeq && savedY && view.scrollTop === 0) view.scrollTop = savedY;
  };
  const ctx = { signal: ctl.signal, isCurrent: () => seq === navSeq };
  try {
    const p = ROUTES[name].render(page, query, ctx);
    requestAnimationFrame(restoreScroll); // 有本機資料的頁面在第一個畫面就能回到原位置
    const pageCleanup = await p;
    if (seq !== navSeq) { if (typeof pageCleanup === 'function') pageCleanup(); return; }
    cleanup = () => { ctl.abort(); if (typeof pageCleanup === 'function') pageCleanup(); };
    restoreScroll();
  } catch (e) {
    if (seq !== navSeq) return;
    console.error(e);
    page.replaceChildren(h('div.empty', '發生錯誤：' + e.message));
  }
}

function showLogin() {
  closeViewerUI();
  navSeq++;
  if (typeof cleanup === 'function') { try { cleanup(); } catch { /* ignore */ } }
  cleanup = null;
  currentBase = null;
  tabbar.hidden = true;
  titleEl.textContent = '';
  const btnBox = h('div', { style: { minHeight: '44px' } });
  const err = h('p', { style: { color: 'var(--danger)' } });
  view.replaceChildren(h('div.login',
    h('img.logo', { src: 'icons/icon-192.png', alt: '' }),
    h('h2', 'My Gallery AI'),
    h('p', '你的個人智慧圖庫。照片與資料都儲存在你自己的 Google Drive。'),
    btnBox, err));
  renderLogin(btnBox, e => { err.textContent = e.message; })
    .then(user => {
      tabbar.hidden = false;
      toast(`歡迎，${user.name || user.email}`);
      loadQueue();
      resumeUploads(); // 接續上次沒送完的一批（等佇列載入後對帳）
      data.start();
      route();
    })
    .catch(e => { err.textContent = e.message; });
}

/* ---------- 同步狀態（頂部）：已同步／更新中／離線／同步失敗 ---------- */
const netEl = document.getElementById('netStatus');
function fmtAgo(s) {
  const t = new Date(s).getTime();
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? '剛剛' : m < 60 ? `${m} 分鐘前` : m < 1440 ? `${Math.round(m / 60)} 小時前` : new Date(t).toLocaleDateString();
}
function updateNet() {
  const s = data.status();
  let state = s.state, label = '', title = '';
  if (!navigator.onLine) state = 'offline';
  if (state === 'syncing') { label = '更新中'; title = '正在與雲端同步'; }
  else if (state === 'offline') { label = s.hasData ? '離線' : '離線中'; title = s.hasData ? `離線：顯示手機上的資料（最後同步 ${fmtAgo(s.lastSync)}）` : '目前離線'; }
  else if (state === 'error') { label = '同步失敗'; title = '同步失敗：' + s.error + '（點一下重試）'; }
  else { label = ''; title = s.lastSync ? `已同步（${fmtAgo(s.lastSync)}，${s.count} 筆）` : '已連線'; }
  netEl.className = 'sync-chip ' + state;
  netEl.querySelector('.sync-label').textContent = label;
  netEl.title = title;
  netEl.setAttribute('aria-label', title);
}
netEl.addEventListener('click', () => {
  updateNet();
  toast(netEl.title, data.status().state === 'error' ? 'err' : '');
  if (navigator.onLine && data.status().state !== 'syncing') data.sync();
});
window.addEventListener('mg:sync-status', updateNet);

window.addEventListener('hashchange', route);
// 其他分頁登入／登出時同步
window.addEventListener('storage', e => { if (e.key === 'mg_session') { currentBase = null; route(); } });
window.addEventListener('mg:logout', () => { toast('登入已失效，請重新登入', 'err'); showLogin(); });
window.addEventListener('online', () => { updateNet(); toast('網路已恢復'); });
window.addEventListener('offline', () => { updateNet(); toast('目前離線：可以繼續瀏覽手機上的資料，上傳會在恢復後繼續', 'err'); });
updateNet();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadController = !!navigator.serviceWorker.controller;
  const regP = navigator.serviceWorker.register('sw.js').catch(err => { console.warn('SW 註冊失敗', err); return null; });
  // 每次回到 App 都檢查有沒有新版（PWA 很少完全關閉，否則可能一直停在舊版）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') regP.then(r => r?.update()).catch(() => {});
  });
  // 新版本已下載完成：剛開 App 時自動重新整理；使用中則顯示「立即更新」，由使用者決定時機
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    const busy = document.querySelector('.sheet-backdrop') || /^#\/(upload|item)/.test(location.hash);
    if (performance.now() < 15000 && !busy) { reloading = true; location.reload(); return; }
    if (document.getElementById('updateBar')) return;
    const bar = h('div.update-bar#updateBar', h('span', '有新版本'),
      h('button.btn.sm.primary', { on: { click: () => { reloading = true; location.reload(); } } }, '立即更新'),
      h('button.link', { 'aria-label': '稍後', on: { click: () => bar.remove() } }, '稍後'));
    document.body.appendChild(bar);
  });
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

if (isLoggedIn()) { loadQueue(); resumeUploads(); data.start(); }
route();
