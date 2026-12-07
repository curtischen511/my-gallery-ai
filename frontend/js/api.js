import { CONFIG } from './config.js';

const TOKEN_KEY = 'mg_session';

export function getSession() {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); } catch { return null; }
}
export function setSession(s) {
  if (s) localStorage.setItem(TOKEN_KEY, JSON.stringify(s)); else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(code, message, extra) { super(message); this.code = code; this.extra = extra; }
}

const RETRYABLE = new Set(['NETWORK', 'BUSY', 'SERVER_ERROR', 'DRIVE_ERROR']);
export const isRetryable = e => RETRYABLE.has(e.code);

// 只讀取資料的操作：逾時可以安全重試；其他操作逾時不自動重試（避免重複寫入）
const READ_ACTIONS = new Set(['home', 'list', 'facets', 'get', 'trash', 'restaurants', 'restaurant.items',
  'group.items', 'groups.list', 'settings.get', 'ai.status', 'backup.list', 'preview.missing', 'ai.untitled',
  'upload.status', 'sync', 'thumbs', 'original', 'preview']);
const HEAVY_READ = new Set(['thumbs', 'original', 'preview']);
// 上傳以 uploadId 保證冪等（重送不會產生第二筆），逾時也可以重試
const IDEMPOTENT = new Set(['upload.begin', 'upload.chunk', 'upload.finish']);

/** 依操作決定逾時：一般讀取 30 秒、圖片 60 秒、寫入／AI 等 330 秒（GAS 單次上限 6 分鐘） */
function timeoutFor(action) {
  if (HEAVY_READ.has(action)) return 60000;
  if (READ_ACTIONS.has(action)) return 30000;
  return 330000;
}

// 頁面已離開而取消的請求：回傳永遠不會完成的 Promise，呼叫端不必處理錯誤，也不會在新頁面跳出錯誤訊息。
// 每次建立新的 Promise（沒有任何地方持有它），舊頁面的等待鏈才能被記憶體回收。
const never = () => new Promise(() => {});

/**
 * 呼叫 GAS API。使用 text/plain 避免 CORS 預檢。
 * - 網路錯誤自動重試（指數退避）
 * - signal：離開頁面時取消（見 app.js）
 * - 逾時：網路卡住時不會無限等待，改為失敗並由畫面退回本機資料
 */
export async function api(action, payload = {}, { retries = 2, extraBody = {}, signal, timeout } = {}) {
  const s = getSession();
  const body = JSON.stringify({ action, token: s?.token, payload, ...extraBody });
  const limit = timeout || timeoutFor(action);
  const canRetryTimeout = READ_ACTIONS.has(action) || IDEMPOTENT.has(action);
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    if (signal?.aborted) return never();
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, limit);
    try {
      if (!navigator.onLine) throw new ApiError('NETWORK', '目前沒有網路連線');
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST', redirect: 'follow', signal: ctl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body,
      });
      if (!res.ok) throw new ApiError('NETWORK', `伺服器回應 ${res.status}`);
      const j = await res.json().catch(e => {
        if (e?.name === 'AbortError') throw e;
        throw new ApiError('SERVER_ERROR', '伺服器回應格式錯誤');
      });
      if (!j.ok) {
        const e = new ApiError(j.error.code, j.error.message, j.error.extra);
        if (e.code === 'UNAUTHORIZED') {
          setSession(null);
          window.dispatchEvent(new CustomEvent('mg:logout'));
        }
        throw e;
      }
      // 寫入成功：通知本機資料庫（data.js）立即套用並在背景同步
      if (!READ_ACTIONS.has(action)) {
        window.dispatchEvent(new CustomEvent('mg:api-write', { detail: { action, payload, data: j.data } }));
      }
      return j.data;
    } catch (e) {
      if (signal?.aborted) return never();
      if (timedOut) lastErr = new ApiError(canRetryTimeout ? 'NETWORK' : 'TIMEOUT', '連線逾時，網路可能不穩定');
      else lastErr = e instanceof ApiError ? e : new ApiError('NETWORK', '網路連線失敗');
      if (!isRetryable(lastErr) || i === retries) throw lastErr;
      await sleep(800 * 2 ** i);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  throw lastErr;
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 先回傳上次的結果（立即顯示），同時向後端更新；更新完成後呼叫 onFresh */
export function cached(action, payload, onFresh, opts) {
  const key = 'mg_c_' + action + ':' + JSON.stringify(payload || {});
  let old = null;
  try { old = JSON.parse(localStorage.getItem(key) || 'null'); } catch { /* ignore */ }
  const p = api(action, payload, opts).then(d => {
    try { localStorage.setItem(key, JSON.stringify(d)); } catch { /* 空間不足時略過 */ }
    onFresh?.(d);
    return d;
  });
  return { old, fresh: p };
}
/** 只讀本機快取（同步，不連網） */
export function peekCached(action, payload) {
  try { return JSON.parse(localStorage.getItem('mg_c_' + action + ':' + JSON.stringify(payload || {})) || 'null'); } catch { return null; }
}
export function clearCached() {
  Object.keys(localStorage).filter(k => k.startsWith('mg_c_')).forEach(k => localStorage.removeItem(k));
}
