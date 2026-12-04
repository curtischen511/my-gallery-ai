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

function decodeCell_(col, v) {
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

/** 讀取整張表。回傳 { headers, rows: [{...obj, _row}] } */
function readTable_(name) {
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
  sh.appendRow(row);
  return obj;
}

/** 以 _row 更新整列（只覆寫 obj 中出現的欄位） */
function updateRow_(name, rowNum, obj) {
  const sh = sheet_(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const range = sh.getRange(rowNum, 1, 1, headers.length);
  const cur = range.getValues()[0];
  const next = headers.map((h, j) => (h in obj ? encodeCell_(h, obj[h]) : cur[j]));
  range.setValues([next]);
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
