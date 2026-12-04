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

/**
 * 呼叫 GAS API。使用 text/plain 避免 CORS 預檢。
 * 網路錯誤會自動重試（指數退避）。
 */
export async function api(action, payload = {}, { retries = 2, extraBody = {} } = {}) {
  const s = getSession();
  const body = JSON.stringify({ action, token: s?.token, payload, ...extraBody });
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      if (!navigator.onLine) throw new ApiError('NETWORK', '目前沒有網路連線');
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST', redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body,
      });
      if (!res.ok) throw new ApiError('NETWORK', `伺服器回應 ${res.status}`);
      const j = await res.json().catch(() => { throw new ApiError('SERVER_ERROR', '伺服器回應格式錯誤'); });
      if (!j.ok) {
        const e = new ApiError(j.error.code, j.error.message, j.error.extra);
        if (e.code === 'UNAUTHORIZED') {
          setSession(null);
          window.dispatchEvent(new CustomEvent('mg:logout'));
        }
        throw e;
      }
      return j.data;
    } catch (e) {
      lastErr = e instanceof ApiError ? e : new ApiError('NETWORK', '網路連線失敗');
      if (!isRetryable(lastErr) || i === retries) throw lastErr;
      await sleep(800 * 2 ** i);
    }
  }
  throw lastErr;
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 先回傳上次的結果（立即顯示），同時向後端更新；更新完成後呼叫 onFresh */
export function cached(action, payload, onFresh) {
  const key = 'mg_c_' + action + ':' + JSON.stringify(payload || {});
  let old = null;
  try { old = JSON.parse(localStorage.getItem(key) || 'null'); } catch { /* ignore */ }
  const p = api(action, payload).then(d => {
    try { localStorage.setItem(key, JSON.stringify(d)); } catch { /* 空間不足時略過 */ }
    onFresh?.(d);
    return d;
  });
  return { old, fresh: p };
}
export function clearCached() {
  Object.keys(localStorage).filter(k => k.startsWith('mg_c_')).forEach(k => localStorage.removeItem(k));
}
