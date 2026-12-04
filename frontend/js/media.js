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
export async function makeImageThumb(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bmp = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('無法讀取圖片'));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = bmp.width, h = bmp.height;
  const scale = Math.min(1, CONFIG.THUMB_MAX / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await canvasBlob(canvas);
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

function canvasBlob(canvas) {
  return new Promise(resolve => canvas.toBlob(b => {
    if (b) return resolve(b);
    canvas.toBlob(resolve, 'image/jpeg', CONFIG.THUMB_QUALITY);
  }, 'image/webp', CONFIG.THUMB_QUALITY));
}

/* ---------- 縮圖讀取（IndexedDB 永久快取 + 批次請求） ---------- */

const urlCache = new Map();   // itemId → objectURL
const waiting = new Map();    // itemId → [resolve]
let batchTimer = null;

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
  const ids = [...waiting.keys()];
  const need = [];
  for (const id of ids) {
    const cached = await idb.get('thumbs', id).catch(() => null);
    if (cached) settle(id, URL.createObjectURL(cached));
    else need.push(id);
  }
  const parts = [];
  for (let i = 0; i < need.length; i += 4) parts.push(need.slice(i, i + 4));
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
      part.forEach(id => settle(id, null, true));
    }
  }
}

function settle(id, url, noCache) {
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
export async function originalBlob(itemId) {
  if (origCache.has(itemId)) return origCache.get(itemId);
  const d = await api('original', { id: itemId }, { retries: 2 });
  if (d.tooLarge) return d;
  const res = { blob: base64ToBlob(d.data, d.mime), name: d.name, mime: d.mime };
  if (origCache.size > 8) origCache.delete(origCache.keys().next().value);
  origCache.set(itemId, res);
  return res;
}
