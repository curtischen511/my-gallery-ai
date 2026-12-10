/**
 * 資料庫備份／還原與每日維護
 */

function backupCreate_(reason) {
  const folder = DriveApp.getFolderById(folderId_('backup'));
  const stamp = Utilities.formatDate(new Date(), APP.TZ, 'yyyyMMdd_HHmmss');
  const name = 'DB_' + stamp + (reason ? '_' + reason : '');
  const copy = DriveApp.getFileById(props_().getProperty('DB_ID')).makeCopy(name, folder);
  return { id: copy.getId(), name, createdAt: now_() };
}

function backupList_() {
  const it = DriveApp.getFolderById(folderId_('backup')).getFilesByType(MimeType.GOOGLE_SHEETS);
  const list = [];
  while (it.hasNext()) {
    const f = it.next();
    if (f.getName().indexOf('DB_') !== 0) continue;
    list.push({ id: f.getId(), name: f.getName(), createdAt: f.getDateCreated().toISOString() });
  }
  list.sort((a, b) => cmp_(b.createdAt, a.createdAt));
  return { backups: list };
}

/** 還原：先自動備份目前狀態，再以備份內容覆寫各工作表 */
function backupRestore_(p) {
  if (p.confirm !== 'RESTORE') throw apiError_('CONFIRM_REQUIRED', '還原需要確認');
  const file = DriveApp.getFileById(p.backupId);
  const parents = file.getParents();
  const backupFolderId = folderId_('backup');
  let inBackup = false;
  while (parents.hasNext()) if (parents.next().getId() === backupFolderId) inBackup = true;
  if (!inBackup) throw apiError_('BAD_REQUEST', '只能從系統備份資料夾還原');

  return withLock_(() => {
    const safety = backupCreate_('before_restore');
    const src = SpreadsheetApp.openById(p.backupId);
    const dst = db_();
    Object.keys(SHEETS).forEach(name => {
      const s = src.getSheetByName(name);
      const d = dst.getSheetByName(name);
      if (!s || !d) return;
      const values = s.getDataRange().getValues();
      d.clearContents();
      if (values.length && values[0].length) {
        d.getRange(1, 1, values.length, values[0].length).setNumberFormat('@').setValues(values);
      }
    });
    Object.keys(SHEETS).forEach(invalidateTable_);
    // 檔案位置與資料列狀態一致化
    reconcileFiles_();
    // 還原會讓 Updated_At 倒退：通知各裝置整份重新同步
    bumpDataEpoch_();
    return { ok: true, safetyBackup: safety };
  });
}

/** 依資料列狀態，把原檔放回正確資料夾 */
function reconcileFiles_() {
  const rows = readTable_('Gallery').rows;
  const recycle = DriveApp.getFolderById(folderId_('recycle'));
  rows.forEach(r => {
    if (!r.Original_File_ID || r.Status === 'purged') return;
    const target = r.Status === 'deleted' ? recycle : DriveApp.getFolderById(folderId_(r.Category));
    try {
      const f = DriveApp.getFileById(r.Original_File_ID);
      if (f.isTrashed()) f.setTrashed(false);
      const ps = f.getParents();
      if (!ps.hasNext() || ps.next().getId() !== target.getId()) f.moveTo(target);
    } catch (e) { /* 檔案已不存在 */ }
  });
}

function pruneBackups_() {
  const list = backupList_().backups.filter(b => b.name.indexOf('_before_restore') < 0);
  list.slice(APP.BACKUP_KEEP).forEach(b => {
    try { DriveApp.getFileById(b.id).setTrashed(true); } catch (e) { /* ignore */ }
  });
}

/** 未完成上傳超過 24 小時：已上傳的孤兒檔移到回收資料夾（不直接刪除） */
function cleanupOrphans_() {
  const t = readTable_('Upload_Log');
  const limit = Date.now() - 86400000;
  const recycle = DriveApp.getFolderById(folderId_('recycle'));
  t.rows.forEach(r => {
    if (r.Status === 'registered' || r.Status === 'orphaned') return;
    if (new Date(r.Started_At).getTime() > limit) return;
    if (r.File_ID) moveIfExists_(r.File_ID, recycle);
    updateRow_('Upload_Log', r._row, { Status: 'orphaned', Finished_At: now_() });
  });
}

/** 時間觸發器：每天凌晨 3 點 */
function dailyMaintenance() {
  ensureSetup_(false);
  backupCreate_('auto');
  pruneBackups_();
  cleanupOrphans_();
  rebuildCounts_();
  cleanupSessions_();
}
