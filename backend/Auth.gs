/**
 * 驗證流程：
 * 1. 前端以 Google 登入取得 ID Token → auth.login
 * 2. 後端向 Google 驗證 ID Token（簽章、aud、有效期、email 已驗證、白名單）
 * 3. 核發 App 自有的 session token（30 天），只保存其 SHA-256 雜湊
 * 4. 其他 API 一律需帶 session token
 */

function clientId_() {
  return props_().getProperty('OAUTH_CLIENT_ID') || APP.OAUTH_CLIENT_ID;
}

function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

function allowedEmails_() {
  const v = getSetting_('allowed_emails', Session.getEffectiveUser().getEmail());
  return String(v).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

function authLogin_(idToken, device) {
  if (!idToken) throw apiError_('UNAUTHORIZED', '缺少登入憑證');
  const cid = clientId_();
  if (!cid) throw apiError_('NOT_CONFIGURED', '後端尚未設定 OAuth Client ID');
  const res = UrlFetchApp.fetch(
    'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw apiError_('UNAUTHORIZED', 'Google 登入憑證無效');
  const info = JSON.parse(res.getContentText());
  if (info.aud !== cid) throw apiError_('UNAUTHORIZED', '登入憑證不屬於本應用程式');
  if (['accounts.google.com', 'https://accounts.google.com'].indexOf(info.iss) < 0) {
    throw apiError_('UNAUTHORIZED', '登入憑證來源不正確');
  }
  if (Number(info.exp) * 1000 < Date.now()) throw apiError_('UNAUTHORIZED', '登入憑證已過期');
  if (String(info.email_verified) !== 'true') throw apiError_('UNAUTHORIZED', 'Email 尚未驗證');
  const email = String(info.email).toLowerCase();
  if (allowedEmails_().indexOf(email) < 0) throw apiError_('FORBIDDEN', '此帳號沒有使用權限');

  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const exp = Date.now() + APP.SESSION_DAYS * 86400000;
  const sess = { email, exp, created: now_(), device: String(device || '').slice(0, 120) };
  props_().setProperty('sess_' + sha256Hex_(token), JSON.stringify(sess));
  return { token, email, name: info.name || '', picture: info.picture || '', expiresAt: exp };
}

function requireAuth_(req) {
  // 開發測試金鑰：僅在 DevConfig.gs 存在時有效（此檔不進版控，正式上線前移除）
  if (req.devKey && typeof DEV_KEY !== 'undefined' && DEV_KEY && req.devKey === DEV_KEY) {
    return { email: 'dev' };
  }
  const token = req.token;
  if (!token) throw apiError_('UNAUTHORIZED', '請先登入');
  const key = 'sess_' + sha256Hex_(token);
  const cache = CacheService.getScriptCache();
  let raw = cache.get(key);
  if (!raw) {
    raw = props_().getProperty(key);
    if (raw) cache.put(key, raw, 600);
  }
  if (!raw) throw apiError_('UNAUTHORIZED', '登入已失效，請重新登入');
  const s = JSON.parse(raw);
  if (s.exp < Date.now()) {
    props_().deleteProperty(key);
    cache.remove(key);
    throw apiError_('UNAUTHORIZED', '登入已過期，請重新登入');
  }
  if (allowedEmails_().indexOf(s.email) < 0) throw apiError_('FORBIDDEN', '此帳號沒有使用權限');
  return { email: s.email };
}

function authLogout_(req) {
  if (!req.token) return { ok: true };
  const key = 'sess_' + sha256Hex_(req.token);
  props_().deleteProperty(key);
  CacheService.getScriptCache().remove(key);
  return { ok: true };
}

function cleanupSessions_() {
  const all = props_().getProperties();
  Object.keys(all).forEach(k => {
    if (k.indexOf('sess_') !== 0) return;
    try {
      if (JSON.parse(all[k]).exp < Date.now()) props_().deleteProperty(k);
    } catch (e) { props_().deleteProperty(k); }
  });
}
