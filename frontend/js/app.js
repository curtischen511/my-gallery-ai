import { h, toast } from './ui.js';
import { isLoggedIn, renderLogin } from './auth.js';
import { loadQueue } from './uploader.js';
import { renderHome } from './views/home.js';
import { renderGallery } from './views/gallery.js';
import { renderUpload } from './views/upload.js';
import { renderSettings } from './views/settings.js';
import { renderRestaurants } from './views/restaurants.js';
import { showViewer, closeViewerUI } from './views/viewer.js';

const view = document.getElementById('view');
const titleEl = document.getElementById('pageTitle');
const tabbar = document.getElementById('tabbar');
let cleanup = null;
let currentBase = null;

const ROUTES = {
  home: { title: 'My Gallery AI', render: (v) => renderHome(v) },
  gallery: { title: '圖庫', render: (v, q) => renderGallery(v, q) },
  upload: { title: '上傳收藏', render: (v, q) => renderUpload(v, q) },
  favorites: { title: '我的最愛', render: (v, q) => renderGallery(v, q, { preset: { favorite: true }, title: '我的最愛' }) },
  settings: { title: '設定', render: (v) => renderSettings(v) },
  restaurants: { title: '美食餐廳', render: (v, q) => renderRestaurants(v, q), tab: 'gallery' },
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
    if (!currentBase) await renderBase('home', new URLSearchParams());
    return showViewer(parts[1]);
  }
  closeViewerUI();
  const name = ROUTES[parts[0]] ? parts[0] : 'home';
  const key = name + '?' + query.toString();
  if (currentBase === key && view.childElementCount) return; // 從檢視器返回：保留原頁面與捲動位置
  await renderBase(name, query);
}

async function renderBase(name, query) {
  if (typeof cleanup === 'function') cleanup();
  cleanup = null;
  currentBase = name + '?' + query.toString();
  tabbar.hidden = false;
  view.replaceChildren();
  window.scrollTo(0, 0);
  titleEl.textContent = ROUTES[name].title;
  const tab = ROUTES[name].tab || name;
  tabbar.querySelectorAll('a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));
  try {
    cleanup = await ROUTES[name].render(view, query);
  } catch (e) {
    console.error(e);
    view.replaceChildren(h('div.empty', '發生錯誤：' + e.message));
  }
}

function showLogin() {
  closeViewerUI();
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
      route();
    })
    .catch(e => { err.textContent = e.message; });
}

function updateNet() {
  const el = document.getElementById('netStatus');
  el.classList.toggle('offline', !navigator.onLine);
  el.title = navigator.onLine ? '已連線' : '離線中：上傳會在恢復連線後自動繼續';
}

window.addEventListener('hashchange', route);
// 其他分頁登入／登出時同步
window.addEventListener('storage', e => { if (e.key === 'mg_session') { currentBase = null; route(); } });
window.addEventListener('mg:logout', () => { toast('登入已失效，請重新登入', 'err'); showLogin(); });
window.addEventListener('online', () => { updateNet(); toast('網路已恢復'); });
window.addEventListener('offline', () => { updateNet(); toast('目前離線，上傳會在恢復後繼續', 'err'); });
updateNet();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW 註冊失敗', err));
  // 新版本已下載完成：剛開 App 時自動重新整理，否則提示
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    const busy = document.querySelector('.sheet-backdrop') || /^#\/(upload|item)/.test(location.hash);
    if (performance.now() < 15000 && !busy) { reloading = true; location.reload(); }
    else toast('新版本已就緒，下次開啟 App 會自動更新');
  });
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

if (isLoggedIn()) loadQueue();
route();
