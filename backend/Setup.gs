/**
 * 初始化：建立 Drive 資料夾、Sheets 資料庫、工作表、觸發器。
 * 可重複執行（冪等），只補缺少的部分，不會刪除或覆蓋既有資料。
 *
 * 首次部署後，請在 Apps Script 編輯器中手動執行一次 setup()，
 * 以授權存取 Drive / Sheets。
 */
function setup() {
  const r = ensureSetup_(true);
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

function ensureSetup_(force) {
  const p = props_();
  if (!force && Number(p.getProperty('SETUP_VERSION')) === APP.SCHEMA_VERSION && p.getProperty('DB_ID')) {
    return { ok: true, skipped: true };
  }
  return withLock_(() => {
    const root = ensureFolder_('ROOT_ID', DriveApp.getRootFolder(), APP.ROOT_FOLDER);
    const folders = {};
    CATEGORIES.forEach(c => {
      folders[c.id] = ensureFolder_('FOLDER_' + c.id, root, c.folder).getId();
    });
    const thumbs = ensureFolder_('FOLDER_thumbs', root, SYS_FOLDERS.thumbs);
    ensureFolder_('FOLDER_previews', root, SYS_FOLDERS.previews);
    const backup = ensureFolder_('FOLDER_backup', root, SYS_FOLDERS.backup);
    const recycle = ensureFolder_('FOLDER_recycle', backup, '回收');

    // 資料庫
    let dbId = p.getProperty('DB_ID');
    if (dbId) {
      try { DriveApp.getFileById(dbId).getName(); } catch (e) { dbId = null; }
    }
    if (!dbId) {
      const it = root.getFilesByName(APP.DB_NAME);
      if (it.hasNext()) {
        dbId = it.next().getId();
      } else {
        const ss = SpreadsheetApp.create(APP.DB_NAME);
        dbId = ss.getId();
        DriveApp.getFileById(dbId).moveTo(root);
      }
      p.setProperty('DB_ID', dbId);
    }
    __db = null;
    const ss = db_();
    ss.setSpreadsheetTimeZone(APP.TZ);

    Object.keys(SHEETS).forEach(name => { ensureSheet_(ss, name, SHEETS[name]); invalidateTable_(name); });
    const def = ss.getSheetByName('Sheet1') || ss.getSheetByName('工作表1');
    if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);

    // 分類
    const cats = readTable_('Categories');
    CATEGORIES.forEach(c => {
      const row = cats.rows.find(r => r.ID === c.id);
      const data = {
        ID: c.id, Name: c.name, Folder_ID: folders[c.id], Sort: c.sort,
        Field_Schema: c.schema, Updated_At: now_(),
      };
      if (row) updateRow_('Categories', row._row, data);
      else insertRow_('Categories', Object.assign({ Cover_Item_ID: '', Item_Count: 0 }, data));
    });

    // 設定
    if (!findRow_('Settings', 'Key', 'allowed_emails')) {
      setSetting_('allowed_emails', Session.getEffectiveUser().getEmail());
    }
    setSetting_('root_folder_id', root.getId());
    setSetting_('thumbs_folder_id', thumbs.getId());
    setSetting_('backup_folder_id', backup.getId());
    setSetting_('recycle_folder_id', recycle.getId());
    setSetting_('schema_version', String(APP.SCHEMA_VERSION));
    if (!findRow_('Settings', 'Key', 'ai_enabled')) setSetting_('ai_enabled', 'FALSE');

    ensureTriggers_();
    p.setProperty('SETUP_VERSION', String(APP.SCHEMA_VERSION));
    return { ok: true, rootFolderId: root.getId(), dbId };
  });
}

function ensureFolder_(propKey, parent, name) {
  const p = props_();
  const id = p.getProperty(propKey);
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) { /* 資料夾已不存在，重新尋找 */ }
  }
  const it = parent.getFoldersByName(name);
  const f = it.hasNext() ? it.next() : parent.createFolder(name);
  p.setProperty(propKey, f.getId());
  return f;
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const lastCol = sh.getLastColumn();
  const existing = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  const missing = headers.filter(h => existing.indexOf(h) < 0);
  if (missing.length) {
    sh.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
  }
  const cols = existing.length + missing.length;
  // 全表純文字格式，避免自動轉型
  sh.getRange(1, 1, sh.getMaxRows(), cols).setNumberFormat('@');
  sh.getRange(1, 1, 1, cols).setFontWeight('bold').setBackground('#f1f3f4');
  sh.setFrozenRows(1);
  return sh;
}

function ensureTriggers_() {
  const exists = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'dailyMaintenance');
  if (!exists) {
    ScriptApp.newTrigger('dailyMaintenance').timeBased().everyDays(1).atHour(3).create();
  }
}

function folderId_(key) {
  const id = props_().getProperty('FOLDER_' + key);
  if (!id) throw apiError_('NOT_SETUP', '找不到資料夾：' + key);
  return id;
}
