import { CONFIG } from './config.js';
import { api, getSession, setSession } from './api.js';

let gisReady;
function loadGis() {
  if (gisReady) return gisReady;
  gisReady = new Promise((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('無法載入 Google 登入元件，請檢查網路'));
    document.head.appendChild(s);
  });
  return gisReady;
}

export function isLoggedIn() {
  const s = getSession();
  return !!(s && s.token && s.expiresAt > Date.now());
}

/** 在 container 內顯示 Google 登入按鈕，登入成功後 resolve 使用者資訊 */
export async function renderLogin(container, onError) {
  await loadGis();
  return new Promise(resolve => {
    google.accounts.id.initialize({
      client_id: CONFIG.GOOGLE_CLIENT_ID,
      ux_mode: 'popup',
      use_fedcm_for_prompt: true,
      callback: async (resp) => {
        try {
          const data = await api('auth.login', {}, {
            retries: 1,
            extraBody: { idToken: resp.credential, device: navigator.userAgent },
          });
          setSession(data);
          resolve(data);
        } catch (e) {
          onError?.(e);
        }
      },
    });
    google.accounts.id.renderButton(container, {
      theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', locale: 'zh-TW', width: 260,
    });
  });
}

export async function logout() {
  try { await api('auth.logout', {}, { retries: 0 }); } catch { /* ignore */ }
  setSession(null);
  try { google.accounts.id.disableAutoSelect(); } catch { /* ignore */ }
}
