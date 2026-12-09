// Service Worker：App Shell 快取優先（開 App 立即顯示，不必每次重新下載程式）。
// ⚠️ 每次修改前端都要改 VERSION，手機才會更新到新版。
// API 與 Google 登入不經快取；縮圖由 IndexedDB 負責。
// 正式版與 /beta/ 測試版在同一網域：快取名稱加上各自的前綴，啟用新版時只清除自己的舊快取
const PREFIX = /\/beta\/$/.test(new URL(self.registration.scope).pathname) ? 'mgb-' : 'mg-';
const VERSION = PREFIX + 'v2.0.0-b4.1'; // 與 js/config.js 的 APP_VERSION 一起改
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/api.js', 'js/auth.js', 'js/config.js', 'js/idb.js', 'js/media.js', 'js/store.js',
  'js/ui.js', 'js/uploader.js', 'js/place.js', 'js/data.js', 'js/geo.js', 'js/draft.js',
  'js/views/home.js', 'js/views/gallery.js', 'js/views/viewer.js', 'js/views/upload.js', 'js/views/settings.js', 'js/views/ai.js', 'js/views/restaurants.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  // 每個檔案都加上版本參數下載：略過瀏覽器與 GitHub CDN 的快取（部署後幾分鐘內 CDN 可能仍給舊檔），
  // 確保同一版本的檔案一起更新、不會新舊混用。存入快取時用原本的路徑。
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(async u => {
    const res = await fetch(new Request(u + (u.includes('?') ? '&' : '?') + 'v=' + VERSION, { cache: 'reload' }));
    if (!res.ok) throw new Error('下載失敗 ' + u + ' ' + res.status);
    await c.put(new URL(u, self.location).href, res);
  }))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(async c => {
      // 程式檔：快取優先（同一版本的檔案一起更新，不會新舊混用）
      const hit = await c.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      try {
        const res = await fetch(e.request);
        if (res.ok) c.put(e.request, res.clone());
        return res;
      } catch (err) {
        return (await c.match('index.html')) || Response.error();
      }
    }),
  );
});
