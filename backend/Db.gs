/**
 * Google Sheets 資料存取層
 * 所有儲存格以純文字格式保存，避免 Sheets 自動把日期、數字轉型。
 */

function now_() {
  return Utilities.formatDate(new Date(), APP.TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function today_() {
  return Utilities.formatDate(new Date(), APP.TZ, 'yyyyMMdd');
}

function newId_(prefix) {
  const rnd = Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  return (prefix || 'G') + today_() + '-' + rnd;
}

function apiError_(code, message, extra) {
  const e = new Error(message);
  e.code = code;
  if (extra) e.extra = extra;
  return e;
}

function props_() {
  return PropertiesService.getScriptProperties();
}

let __db = null;
function db_() {
  if (__db) return __db;
  const id = props_().getProperty('DB_ID');
  if (!id) throw apiError_('NOT_SETUP', '系統尚未初始化');
  __db = SpreadsheetApp.openById(id);
  return __db;
}

function sheet_(name) {
  const sh = db_().getSheetByName(name);
  if (!sh) throw apiError_('NOT_SETUP', '找不到工作表：' + name);
  return sh;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw apiError_('BUSY', '系統忙碌中，請稍後重試');
  try {
    return fn();
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

const DATE_ONLY_COLUMNS = ['Event_Date', 'Start_Date', 'End_Date', 'Date'];

function decodeCell_(col, v) {
  if (v instanceof Date) {
    // 防護：若儲存格曾被 Sheets 自動轉成日期，轉回字串
    v = DATE_ONLY_COLUMNS.indexOf(col) >= 0
      ? Utilities.formatDate(v, APP.TZ, 'yyyy-MM-dd')
      : Utilities.formatDate(v, APP.TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
  }
  if (v === '' || v === null || v === undefined) {
    if (BOOL_COLUMNS.indexOf(col) >= 0) return false;
    if (NUMBER_COLUMNS.indexOf(col) >= 0) return 0;
    if (JSON_COLUMNS.indexOf(col) >= 0) return null;
    return '';
  }
  if (JSON_COLUMNS.indexOf(col) >= 0) {
    try { return JSON.parse(v); } catch (e) { return null; }
  }
  if (NUMBER_COLUMNS.indexOf(col) >= 0) return Number(v) || 0;
  if (BOOL_COLUMNS.indexOf(col) >= 0) return v === true || String(v).toUpperCase() === 'TRUE';
  return String(v);
}

function encodeCell_(col, v) {
  if (v === null || v === undefined) return '';
  if (JSON_COLUMNS.indexOf(col) >= 0) return typeof v === 'string' ? v : JSON.stringify(v);
  if (BOOL_COLUMNS.indexOf(col) >= 0) return v ? 'TRUE' : 'FALSE';
  return String(v);
}

/* ---------- 快取：避免每次請求都開啟試算表（開啟一次要數秒） ---------- */
const CACHE_TTL = 21600; // 6 小時；寫入時主動失效
const __mem = {};

function cacheGetBig_(key) {
  const c = CacheService.getScriptCache();
  const meta = c.get(key + ':n');
  if (!meta) return null;
  const n = Number(meta);
  const keys = Array.from({ length: n }, (_, i) => key + ':' + i);
  const parts = c.getAll(keys);
  let s = '';
  for (const k of keys) { if (parts[k] == null) return null; s += parts[k]; }
  try { return JSON.parse(s); } catch (e) { return null; }
}

function cachePutBig_(key, obj) {
  const s = JSON.stringify(obj);
  const size = 90000;
  const n = Math.ceil(s.length / size) || 1;
  if (n > 80) return; // 太大就不快取
  const map = {};
  for (let i = 0; i < n; i++) map[key + ':' + i] = s.slice(i * size, (i + 1) * size);
  map[key + ':n'] = String(n);
  try { CacheService.getScriptCache().putAll(map, CACHE_TTL); } catch (e) { /* 快取失敗不影響功能 */ }
}

function tableVer_(name) { return CacheService.getScriptCache().get('tblv_' + name) || '0'; }

function invalidateTable_(name) {
  delete __mem[name];
  try {
    const c = CacheService.getScriptCache();
    c.put('tblv_' + name, String(Date.now()) + Math.random(), CACHE_TTL);
    c.remove('tbl_' + name + ':n');
  } catch (e) { /* ignore */ }
}

/** 讀取整張表（優先使用快取）。回傳 { headers, rows: [{...obj, _row}] } */
function readTable_(name) {
  if (__mem[name]) return JSON.parse(JSON.stringify(__mem[name]));
  const ver = tableVer_(name);
  const cached = cacheGetBig_('tbl_' + name);
  if (cached && cached.ver === ver) { __mem[name] = cached; return JSON.parse(JSON.stringify(cached)); }
  const t = readTableRaw_(name);
  const data = { headers: t.headers, rows: t.rows, ver };
  __mem[name] = data;
  if (tableVer_(name) === ver) cachePutBig_('tbl_' + name, data);
  return JSON.parse(JSON.stringify(data));
}

function readTableRaw_(name) {
  const sh = sheet_(name);
  const values = sh.getDataRange().getValues();
  const headers = values[0].map(String);
  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (r[0] === '' || r[0] === null) continue;
    const o = { _row: i + 1 };
    headers.forEach((h, j) => { o[h] = decodeCell_(h, r[j]); });
    rows.push(o);
  }
  return { headers, rows, sheet: sh };
}

function findRow_(name, keyCol, keyVal) {
  const t = readTable_(name);
  return t.rows.find(r => r[keyCol] === keyVal) || null;
}

function insertRow_(name, obj) {
  const sh = sheet_(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const row = headers.map(h => encodeCell_(h, obj[h]));
  // 不用 appendRow：它會自動把 "2026-03-15" 轉成日期。先設純文字格式再寫入。
  const r = sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, headers.length).setNumberFormat('@').setValues([row]);
  invalidateTable_(name);
  return obj;
}

/** 以 _row 更新整列（只覆寫 obj 中出現的欄位） */
function updateRow_(name, rowNum, obj) {
  const sh = sheet_(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const range = sh.getRange(rowNum, 1, 1, headers.length);
  const cur = range.getValues()[0];
  const next = headers.map((h, j) => (h in obj ? encodeCell_(h, obj[h]) : encodeCell_(h, decodeCell_(h, cur[j]))));
  range.setNumberFormat('@').setValues([next]);
  invalidateTable_(name);
}

/** 移除內部欄位後回傳給前端 */
function clean_(o, omit) {
  const out = {};
  Object.keys(o).forEach(k => {
    if (k === '_row') return;
    if (omit && omit.indexOf(k) >= 0) return;
    out[k] = o[k];
  });
  return out;
}

function getSetting_(key, fallback) {
  const r = findRow_('Settings', 'Key', key);
  return r ? r.Value : fallback;
}

function setSetting_(key, value) {
  const r = findRow_('Settings', 'Key', key);
  if (r) updateRow_('Settings', r._row, { Value: value, Updated_At: now_() });
  else insertRow_('Settings', { Key: key, Value: value, Updated_At: now_() });
}
