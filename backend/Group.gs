/**
 * 組合：同一份內容的多張圖片（例如同一份簡報的 5 頁、同一間餐廳的多張照片）
 * - Gallery.Group_ID / Group_Order 記錄所屬組合與順序
 * - 檔案放在分類資料夾下的子資料夾（Groups.Folder_ID）
 * - 圖庫列表可折疊成一張卡（list_ 的 collapse 參數）
 */

const AUTO_GROUP_TITLE = /^組合_\d{8}/;

/** 取得或建立組合（呼叫端須持有鎖） */
function ensureGroup_(id, title, category) {
  if (!/^S[A-Za-z0-9]{6,40}$/.test(String(id || ''))) throw apiError_('BAD_REQUEST', '組合代碼格式錯誤');
  const g = findRow_('Groups', 'ID', id);
  if (g) {
    try { if (!DriveApp.getFolderById(g.Folder_ID).isTrashed()) return g; } catch (e) { /* 資料夾不見了，重建 */ }
    const folder = DriveApp.getFolderById(folderId_(g.Category)).createFolder(groupFolderName_(g.Title, id));
    updateRow_('Groups', g._row, { Folder_ID: folder.getId(), Updated_At: now_() });
    return Object.assign({}, g, { Folder_ID: folder.getId() });
  }
  const t = String(title || '').trim().slice(0, 100) ||
    '組合_' + Utilities.formatDate(new Date(), APP.TZ, 'yyyyMMdd_HHmm');
  const folder = DriveApp.getFolderById(folderId_(category)).createFolder(groupFolderName_(t, id));
  const ts = now_();
  const row = { ID: id, Title: t, Category: category, Folder_ID: folder.getId(), Created_At: ts, Updated_At: ts };
  insertRow_('Groups', row);
  return row;
}

function groupFolderName_(title, id) {
  return safeName_(title) + '_' + String(id).slice(1, 7);
}

function groupMap_() {
  const m = {};
  readTable_('Groups').rows.forEach(g => { m[g.ID] = g; });
  return m;
}

/** 列表折疊：同組只留一張代表（順序最前的那張），並附上張數與組名 */
function collapseGroups_(rows) {
  const all = activeRows_();
  const count = {}, first = {};
  all.forEach(r => {
    if (!r.Group_ID) return;
    count[r.Group_ID] = (count[r.Group_ID] || 0) + 1;
  });
  rows.forEach(r => {
    if (!r.Group_ID) return;
    const f = first[r.Group_ID];
    if (!f || (r.Group_Order || 0) < (f.Group_Order || 0)) first[r.Group_ID] = r;
  });
  const groups = groupMap_();
  const seen = {};
  const out = [];
  rows.forEach(r => {
    if (!r.Group_ID || count[r.Group_ID] < 2) { out.push(r); return; }
    if (seen[r.Group_ID]) return;
    seen[r.Group_ID] = true;
    const rep = Object.assign({}, first[r.Group_ID]);
    rep.Group_Count = count[r.Group_ID];
    rep.Group_Title = (groups[r.Group_ID] || {}).Title || '';
    out.push(rep);
  });
  return out;
}

/** 某組合的全部圖片（依順序） */
function groupItems_(p) {
  const g = findRow_('Groups', 'ID', p.id);
  const rows = activeRows_().filter(r => r.Group_ID === p.id)
    .sort((a, b) => ((a.Group_Order || 0) - (b.Group_Order || 0)) || cmp_(a.Upload_Date, b.Upload_Date));
  return { group: g ? clean_(g) : { ID: p.id, Title: '' }, items: rows.map(r => clean_(r, LIST_OMIT)) };
}

/** 把已上傳的多張合併成一組（同分類）。若其中已有組合，沿用該組合。 */
function groupMerge_(p) {
  const ids = (p.itemIds || []).slice(0, 200);
  if (ids.length < 2) throw apiError_('BAD_REQUEST', '請至少選 2 張');
  return withLock_(() => {
    const rows = ids.map(id => findRow_('Gallery', 'ID', id)).filter(r => r && (r.Status === 'active' || r.Status === 'pending_review'));
    if (rows.length < 2) throw apiError_('BAD_REQUEST', '請至少選 2 張');
    const category = rows[0].Category;
    if (rows.some(r => r.Category !== category)) throw apiError_('BAD_REQUEST', '只能合併同一分類的收藏');

    const existing = rows.find(r => r.Group_ID && findRow_('Groups', 'ID', r.Group_ID));
    const gid = existing ? existing.Group_ID : 'S' + Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    let g = ensureGroup_(gid, p.title, category);
    if (p.title && String(p.title).trim() !== g.Title) g = renameGroupRow_(g, p.title);
    const folder = DriveApp.getFolderById(g.Folder_ID);

    const members = activeRows_().filter(r => r.Group_ID === gid);
    let order = members.reduce((m, r) => Math.max(m, r.Group_Order || 0), 0);
    const ts = now_();
    rows.forEach(r => {
      if (r.Group_ID === gid) return;
      moveIfExists_(r.Original_File_ID, folder);
      updateRow_('Gallery', r._row, { Group_ID: gid, Group_Order: ++order, Updated_At: ts, Version: r.Version + 1 });
    });
    return groupItems_({ id: gid });
  });
}

/** 移出組合：檔案搬回分類資料夾 */
function groupUngroup_(p) {
  return withLock_(() => {
    const ts = now_();
    const touched = {};
    (p.itemIds || []).forEach(id => {
      const r = findRow_('Gallery', 'ID', id);
      if (!r || !r.Group_ID) return;
      touched[r.Group_ID] = true;
      moveIfExists_(r.Original_File_ID, DriveApp.getFolderById(folderId_(r.Category)));
      updateRow_('Gallery', r._row, { Group_ID: '', Group_Order: 0, Updated_At: ts, Version: r.Version + 1 });
    });
    // 只剩 1 張的組合自動解散；空的子資料夾移到垃圾桶（Drive 保留 30 天）
    Object.keys(touched).forEach(gid => {
      const left = readTable_('Gallery').rows.filter(r => r.Group_ID === gid && r.Status !== 'purged');
      if (left.length === 1 && left[0].Status !== 'deleted') {
        moveIfExists_(left[0].Original_File_ID, DriveApp.getFolderById(folderId_(left[0].Category)));
        updateRow_('Gallery', left[0]._row, { Group_ID: '', Group_Order: 0, Updated_At: ts, Version: left[0].Version + 1 });
      }
      const g = findRow_('Groups', 'ID', gid);
      if (g) {
        try {
          const f = DriveApp.getFolderById(g.Folder_ID);
          if (!f.getFiles().hasNext()) f.setTrashed(true);
        } catch (e) { /* ignore */ }
      }
    });
    return { ok: true };
  });
}

function groupRename_(p) {
  const title = String(p.title || '').trim();
  if (!title) throw apiError_('BAD_REQUEST', '請輸入名稱');
  return withLock_(() => {
    const g = findRow_('Groups', 'ID', p.id);
    if (!g) throw apiError_('NOT_FOUND', '找不到組合');
    return clean_(renameGroupRow_(g, title));
  });
}

function renameGroupRow_(g, title) {
  const t = String(title).trim().slice(0, 100);
  updateRow_('Groups', g._row, { Title: t, Updated_At: now_() });
  try { DriveApp.getFolderById(g.Folder_ID).setName(groupFolderName_(t, g.ID)); } catch (e) { /* ignore */ }
  return Object.assign({}, g, { Title: t });
}

/** AI 分析組合第一張後，把結果帶入同組其他張（只填空白欄位） */
function propagateGroupAi_(src, sg) {
  if (!src.Group_ID) return;
  const g = findRow_('Groups', 'ID', src.Group_ID);
  if (g && sg.title && AUTO_GROUP_TITLE.test(g.Title || '')) renameGroupRow_(g, sg.title);
  const others = activeRows_().filter(r => r.Group_ID === src.Group_ID && r.ID !== src.ID);
  const shared = Object.assign({}, sg, { description: null });
  others.forEach(r => {
    const patch = autoApplyPatch_(r, Object.assign({}, shared, {
      title: sg.title ? sg.title + '（' + (r.Group_Order || '') + '）' : null,
    }));
    patch.AI_Status = 'done';
    patch.Updated_At = now_();
    patch.Version = r.Version + 1;
    updateRow_('Gallery', r._row, patch);
  });
}
