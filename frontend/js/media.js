// 瀏覽器端媒體處理：縮圖、EXIF 日期、SHA-256、base64、縮圖快取
import { CONFIG } from './config.js';
import { api } from './api.js';
import { idb } from './idb.js';

export async function sha256(blob) {
  const buf = await blob.arrayBuffer();
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export function base64ToBlob(b64, mime) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

/** 讀 JPEG EXIF DateTimeOriginal → 'YYYY-MM-DD'（無則回傳 ''） */
export async function exifDate(file) {
  if (!/jpe?g/i.test(file.type) && !/\.jpe?g$/i.test(file.name)) return '';
  try {
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xffd8) return '';
    let off = 2;
    while (off < v.byteLength - 4) {
      const marker = v.getUint16(off);
      const len = v.getUint16(off + 2);
      if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) {
        const tiff = off + 10;
        const le = v.getUint16(tiff) === 0x4949;
        const u16 = o => v.getUint16(o, le);
        const u32 = o => v.getUint32(o, le);
        const readStr = (o, n) => String.fromCharCode(...new Uint8Array(buf, o, n)).replace(/\0+$/, '');
        const findTag = (ifd, tag) => {
          const n = u16(ifd);
          for (let i = 0; i < n; i++) {
            const e = ifd + 2 + i * 12;
            if (u16(e) === tag) return e;
          }
          return -1;
        };
        const ifd0 = tiff + u32(tiff + 4);
        let dateStr = '';
        const exifPtr = findTag(ifd0, 0x8769);
        if (exifPtr > 0) {
          const exifIfd = tiff + u32(exifPtr + 8);
          const e = findTag(exifIfd, 0x9003);
          if (e > 0) dateStr = readStr(tiff + u32(e + 8), 19);
        }
        if (!dateStr) {
          const e = findTag(ifd0, 0x0132);
          if (e > 0) dateStr = readStr(tiff + u32(e + 8), 19);
        }
        const m = /^(\d{4}):(\d{2}):(\d{2})/.exec(dateStr);
        return m && m[1] !== '0000' ? `${m[1]}-${m[2]}-${m[3]}` : '';
      }
      off += 2 + len;
    }
  } catch { /* 無 EXIF */ }
  return '';
}

/** 圖片 → 縮圖 Blob（不改動原檔），回傳 { blob, width, height } */
export async function makeImageThumb(file, max = CONFIG.THUMB_MAX, quality = CONFIG.THUMB_QUALITY) {
  let bmp, tmpUrl = null;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    tmpUrl = URL.createObjectURL(file);
    bmp = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => { URL.revokeObjectURL(tmpUrl); reject(new Error('無法讀取圖片')); };
      img.src = tmpUrl;
    });
  }
  const w = bmp.width, h = bmp.height;
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  // 釋放解碼後的原圖記憶體（V2.0-B5：每張草稿照片都會產生小縮圖；C 完成審查 #7）
  if (typeof bmp.close === 'function') bmp.close();
  if (tmpUrl) URL.revokeObjectURL(tmpUrl);
  const blob = await canvasBlob(canvas, quality);
  return { blob, width: w, height: h };
}

/** PDF 首頁 → 縮圖（動態載入 pdf.js） */
export async function makePdfThumb(file) {
  const pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const page = await doc.getPage(1);
  const vp0 = page.getViewport({ scale: 1 });
  const scale = CONFIG.THUMB_MAX / Math.max(vp0.width, vp0.height);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  const blob = await canvasBlob(canvas);
  return { blob, width: Math.round(vp0.width), height: Math.round(vp0.height), pages: doc.numPages };
}

function canvasBlob(canvas, quality = CONFIG.THUMB_QUALITY) {
  // iPhone Safari 不支援輸出 WebP，會默默改成很大的 PNG：此時改用 JPEG
  return new Promise(resolve => canvas.toBlob(b => {
    if (b && b.type === 'image/webp') return resolve(b);
    canvas.toBlob(resolve, 'image/jpeg', quality);
  }, 'image/webp', quality));
}

/* ---------- 縮圖讀取（IndexedDB 永久快取 + 批次請求） ---------- */

const urlCache = new Map();   // itemId → objectURL
const waiting = new Map();    // itemId → [resolve]
const inflight = new Set();   // 正在讀取中的縮圖（避免重複請求）
let batchTimer = null;

/** 已在記憶體的縮圖網址（同步取得，切頁時可立即顯示，不必等待） */
export const thumbUrlSync = itemId => urlCache.get(itemId) || null;

/**
 * 縮圖網址。回傳 objectURL；雲端沒有縮圖時回傳 null；
 * 網路失敗（逾時、斷線）時回傳 false（V2.0-B5：呼叫端可稍後重試，不要當成「沒有縮圖」）。
 */
export function thumbUrl(itemId) {
  if (urlCache.has(itemId)) return Promise.resolve(urlCache.get(itemId));
  return new Promise(resolve => {
    const list = waiting.get(itemId) || [];
    list.push(resolve);
    waiting.set(itemId, list);
    clearTimeout(batchTimer);
    batchTimer = setTimeout(flushThumbs, 30);
  });
}

async function flushThumbs() {
  const ids = [...waiting.keys()].filter(id => !inflight.has(id));
  if (!ids.length) return;
  ids.forEach(id => inflight.add(id));
  const need = [];
  const cached = await idb.getMany('thumbs', ids).catch(() => []);
  ids.forEach((id, i) => {
    if (cached[i]) settle(id, URL.createObjectURL(cached[i]));
    else need.push(id);
  });
  const parts = [];
  for (let i = 0; i < need.length; i += 8) parts.push(need.slice(i, i + 8));
  await Promise.all(Array.from({ length: Math.min(4, parts.length) }, async () => {
    for (let part; (part = parts.shift());) await fetchThumbs(part);
  }));
}

async function fetchThumbs(part) {
  {
    try {
      const { thumbs } = await api('thumbs', { ids: part });
      for (const id of part) {
        const t = thumbs[id];
        if (!t) { settle(id, null); continue; }
        const blob = base64ToBlob(t.data, t.mime);
        idb.put('thumbs', blob, id).catch(() => {});
        settle(id, URL.createObjectURL(blob));
      }
    } catch {
      part.forEach(id => settle(id, false, true));
    }
  }
}

function settle(id, url, noCache) {
  inflight.delete(id);
  if (url && !noCache) urlCache.set(id, url);
  (waiting.get(id) || []).forEach(r => r(url));
  waiting.delete(id);
}

/** 上傳後直接把本地縮圖放入快取，免再下載 */
export async function primeThumb(itemId, blob) {
  await idb.put('thumbs', blob, itemId).catch(() => {});
  urlCache.set(itemId, URL.createObjectURL(blob));
}

/* ---------- 原圖 ---------- */
const origCache = new Map();
/** 原圖（記憶體保留最近 12 張；同一張同時要求時只下載一次） */
export function originalBlob(itemId) {
  if (origCache.has(itemId)) {
    const p = origCache.get(itemId);
    origCache.delete(itemId); origCache.set(itemId, p); // 最近使用移到最後
    return p;
  }
  const p = api('original', { id: itemId }, { retries: 2 }).then(d => {
    if (d.tooLarge) return d;
    return { blob: base64ToBlob(d.data, d.mime), name: d.name, mime: d.mime };
  });
  p.catch(() => origCache.delete(itemId));
  origCache.set(itemId, p);
  while (origCache.size > 12) {
    const k = origCache.keys().next().value;
    origCache.get(k).then(o => { if (o && o.url) URL.revokeObjectURL(o.url); }).catch(() => {});
    origCache.delete(k);
  }
  return p;
}

/* ---------- 中尺寸預覽圖（點開大圖用；手機永久快取最近 300 張） ---------- */
const PV_INDEX = 'mg_pv_idx';
const PV_MAX = 300;
const pvMem = new Map();
function pvTouch(id) {
  let idx = [];
  try { idx = JSON.parse(localStorage.getItem(PV_INDEX) || '[]'); } catch { /* ignore */ }
  idx = idx.filter(x => x !== id); idx.push(id);
  while (idx.length > PV_MAX) idb.del('previews', idx.shift()).catch(() => {});
  try { localStorage.setItem(PV_INDEX, JSON.stringify(idx)); } catch { /* ignore */ }
}

/**
 * 回傳 { blob } 或 { useOriginal: true }（原圖本來就小）或 { missing: true }
 */
export function previewBlob(itemId) {
  if (pvMem.has(itemId)) return pvMem.get(itemId);
  const p = (async () => {
    const c = await idb.get('previews', itemId).catch(() => null);
    if (c && c.buf) { pvTouch(itemId); return { blob: new Blob([c.buf], { type: c.mime }) }; }
    const d = await api('preview', { id: itemId }, { retries: 2 });
    if (!d.data) return d;
    const blob = base64ToBlob(d.data, d.mime);
    blob.arrayBuffer().then(buf => idb.put('previews', { buf, mime: d.mime }, itemId)).then(() => pvTouch(itemId)).catch(() => {});
    return { blob };
  })();
  p.then(r => { if (r.missing) pvMem.delete(itemId); }, () => pvMem.delete(itemId));
  pvMem.set(itemId, p);
  if (pvMem.size > 20) pvMem.delete(pvMem.keys().next().value);
  return p;
}
