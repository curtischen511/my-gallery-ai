/**
 * 收藏查詢、編輯、刪除、縮圖與原圖讀取
 */

const LIST_OMIT = ['AI_Analysis', 'Upload_ID', 'File_Hash'];

function activeRows_() {
  return readTable_('Gallery').rows.filter(r => r.Status === 'active' || r.Status === 'pending_review');
}

/** 首頁資料：統計、分類封面、最近收藏、我的最愛、最新上傳 */
function home_() {
  const rows = activeRows_();
  const cats = readTable_('Categories').rows.sort((a, b) => a.Sort - b.Sort);
  const byUpload = rows.slice().sort((a, b) => cmp_(b.Upload_Date, a.Upload_Date));
  const byUpdate = rows.slice().sort((a, b) => cmp_(b.Updated_At, a.Updated_At));
  const pick = r => clean_(r, LIST_OMIT);
  const categories = cats.map(c => {
    const items = byUpload.filter(r => r.Category === c.ID);
    const coverRow = (c.Cover_Item_ID && items.find(r => r.ID === c.Cover_Item_ID)) ||
      items.find(r => r.Thumbnail_File_ID) || null;
    return {
      id: c.ID, name: c.Name, sort: c.Sort, schema: c.Field_Schema || [],
      count: items.length, coverItemId: coverRow ? coverRow.ID : '',
    };
  });
  return {
    total: rows.length,
    favoriteCount: rows.filter(r => r.Is_Favorite).length,
    categories,
    latest: byUpload.slice(0, 12).map(pick),
    recent: byUpdate.slice(0, 12).map(pick),
    favorites: byUpload.filter(r => r.Is_Favorite).slice(0, 12).map(pick),
  };
}

/**
 * 多條件篩選
 * p: { category, q, ratingMin, favorite, country, city, tags[], uploadFrom, uploadTo,
 *      eventFrom, eventTo, sort('newest'|'oldest'|'rating'|'event'), status, offset, limit, since }
 */
function list_(p) {
  p = p || {};
  const status = p.status === 'deleted' ? ['deleted'] : ['active', 'pending_review'];
  let rows = readTable_('Gallery').rows.filter(r => status.indexOf(r.Status) >= 0);

  if (p.since) {
    // 增量同步：包含已刪除的變更
    rows = readTable_('Gallery').rows.filter(r => cmp_(r.Updated_At, p.since) > 0);
  }
  if (p.category) {
    const cs = Array.isArray(p.category) ? p.category : [p.category];
    rows = rows.filter(r => cs.indexOf(r.Category) >= 0);
  }
  if (p.favorite) rows = rows.filter(r => r.Is_Favorite);
  if (p.ratingMin) rows = rows.filter(r => r.Rating >= Number(p.ratingMin));
  if (p.ratingExact) rows = rows.filter(r => r.Rating === Number(p.ratingExact));
  if (p.country) rows = rows.filter(r => r.Country === p.country);
  if (p.city) rows = rows.filter(r => r.City === p.city);
  if (p.tags && p.tags.length) {
    rows = rows.filter(r => {
      const t = String(r.Tags || '').split(',');
      return p.tags.every(x => t.indexOf(x) >= 0);
    });
  }
  const day = s => String(s || '').slice(0, 10);
  if (p.uploadFrom) rows = rows.filter(r => day(r.Upload_Date) >= p.uploadFrom);
  if (p.uploadTo) rows = rows.filter(r => day(r.Upload_Date) <= p.uploadTo);
  if (p.eventFrom) rows = rows.filter(r => r.Event_Date && r.Event_Date >= p.eventFrom);
  if (p.eventTo) rows = rows.filter(r => r.Event_Date && r.Event_Date <= p.eventTo);
  if (p.q) {
    const words = String(p.q).toLowerCase().split(/\s+/).filter(Boolean);
    rows = rows.filter(r => {
      const hay = [r.Title, r.Description, r.Notes, r.Tags, r.Country, r.City, r.Location,
        r.Original_File_Name, JSON.stringify(r.Extra || {})].join(' ').toLowerCase();
      return words.every(w => hay.indexOf(w) >= 0);
    });
  }

  const sorters = {
    newest: (a, b) => cmp_(b.Upload_Date, a.Upload_Date),
    oldest: (a, b) => cmp_(a.Upload_Date, b.Upload_Date),
    rating: (a, b) => (b.Rating - a.Rating) || cmp_(b.Upload_Date, a.Upload_Date),
    event: (a, b) => cmp_(b.Event_Date || b.Upload_Date, a.Event_Date || a.Upload_Date),
  };
  rows.sort(sorters[p.sort] || sorters.newest);
  if (p.collapse && !p.since && p.status !== 'deleted') rows = collapseGroups_(rows);

  const total = rows.length;
  const offset = Math.max(0, Number(p.offset) || 0);
  const limit = Math.min(APP.LIST_MAX, Number(p.limit) || 40);
  return {
    total, offset, limit,
    items: rows.slice(offset, offset + limit).map(r => clean_(r, LIST_OMIT)),
    serverTime: now_(),
  };
}

/** 篩選面板用：國家、縣市、標籤、年份清單 */
function facets_() {
  const rows = activeRows_();
  const count = (arr) => arr.reduce((m, k) => { if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
  return {
    countries: count(rows.map(r => r.Country)),
    cities: count(rows.map(r => r.City)),
    tags: count([].concat.apply([], rows.map(r => String(r.Tags || '').split(',')))),
    eventYears: count(rows.map(r => String(r.Event_Date || '').slice(0, 4))),
    uploadYears: count(rows.map(r => String(r.Upload_Date || '').slice(0, 4))),
  };
}

function get_(p) {
  const r = findRow_('Gallery', 'ID', p.id);
  if (!r) throw apiError_('NOT_FOUND', '找不到此收藏');
  return clean_(r);
}

function update_(p) {
  return withLock_(() => {
    const r = findRow_('Gallery', 'ID', p.id);
    if (!r) throw apiError_('NOT_FOUND', '找不到此收藏');
    if (p.version && Number(p.version) !== r.Version && !p.force) {
      throw apiError_('CONFLICT', '此收藏已在其他裝置被修改', { current: clean_(r) });
    }
    const f = p.fields || {};
    const patch = {};
    EDITABLE_FIELDS.forEach(k => { if (k in f) patch[k] = f[k]; });

    if ('Category' in patch) {
      if (CATEGORY_IDS.indexOf(patch.Category) < 0) throw apiError_('BAD_REQUEST', '分類錯誤');
      if (patch.Category !== r.Category && r.Status !== 'deleted') {
        DriveApp.getFileById(r.Original_File_ID).moveTo(DriveApp.getFolderById(folderId_(patch.Category)));
        if (r.Group_ID) { patch.Group_ID = ''; patch.Group_Order = 0; } // 換分類即移出組合
      }
    }
    if ('Status' in patch && ['active', 'pending_review'].indexOf(patch.Status) < 0) {
      delete patch.Status; // 刪除／還原必須走專用 API
    }
    if ('Title' in patch) patch.Title = String(patch.Title).slice(0, 200);
    if ('City' in patch) patch.City = normCity_(patch.City);
    if ('Rating' in patch) patch.Rating = clampRating_(patch.Rating);
    if ('Is_Favorite' in patch) patch.Is_Favorite = !!patch.Is_Favorite;
    if ('Event_Date' in patch) patch.Event_Date = normDate_(patch.Event_Date);
    if ('Tags' in patch) patch.Tags = normTags_(patch.Tags);
    if ('Extra' in patch) {
      const cat = patch.Category || r.Category;
      patch.Extra = Object.assign({}, r.Extra || {}, sanitizeExtra_(cat, patch.Extra));
    }
    if ('Field_Status' in patch) {
      patch.Field_Status = Object.assign({}, r.Field_Status || {}, patch.Field_Status || {});
      Object.keys(patch.Field_Status).forEach(k => { if (!patch.Field_Status[k]) delete patch.Field_Status[k]; });
    }
    patch.Updated_At = now_();
    patch.Version = r.Version + 1;
    updateRow_('Gallery', r._row, patch);
    if (patch.Tags) touchTags_(patch.Tags, patch.Category || r.Category);
    return clean_(Object.assign({}, r, patch));
  });
}

/** 軟刪除：檔案移到回收資料夾，資料列保留 */
function delete_(p) {
  if (!p.confirm) throw apiError_('CONFIRM_REQUIRED', '刪除需要確認');
  return withLock_(() => {
    const r = findRow_('Gallery', 'ID', p.id);
    if (!r) throw apiError_('NOT_FOUND', '找不到此收藏');
    if (r.Status === 'deleted') return { ok: true };
    const recycle = DriveApp.getFolderById(folderId_('recycle'));
    moveIfExists_(r.Original_File_ID, recycle);
    const ts = now_();
    updateRow_('Gallery', r._row, { Status: 'deleted', Deleted_At: ts, Updated_At: ts, Version: r.Version + 1 });
    clearCoverIfNeeded_(r.ID);
    return { ok: true };
  });
}

function restore_(p) {
  return withLock_(() => {
    const r = findRow_('Gallery', 'ID', p.id);
    if (!r) throw apiError_('NOT_FOUND', '找不到此收藏');
    if (r.Status !== 'deleted') return clean_(r);
    const g = r.Group_ID ? findRow_('Groups', 'ID', r.Group_ID) : null;
    let target;
    try { target = g ? DriveApp.getFolderById(g.Folder_ID) : null; if (target && target.isTrashed()) target = null; } catch (e) { target = null; }
    moveIfExists_(r.Original_File_ID, target || DriveApp.getFolderById(folderId_(r.Category)));
    const patch = { Status: 'active', Deleted_At: '', Updated_At: now_(), Version: r.Version + 1 };
    if (r.Group_ID && !target) { patch.Group_ID = ''; patch.Group_Order = 0; }
    updateRow_('Gallery', r._row, patch);
    return clean_(Object.assign({}, r, patch));
  });
}

/** 永久刪除：檔案移到 Drive 垃圾桶（Drive 仍保留 30 天），資料列標記 purged 保留歷史 */
function purge_(p) {
  if (p.confirm !== 'PURGE') throw apiError_('CONFIRM_REQUIRED', '永久刪除需要再次確認');
  return withLock_(() => {
    const r = findRow_('Gallery', 'ID', p.id);
    if (!r) throw apiError_('NOT_FOUND', '找不到此收藏');
    if (r.Status !== 'deleted') throw apiError_('BAD_REQUEST', '只能永久刪除回收筒中的項目');
    [r.Original_File_ID, r.Thumbnail_File_ID, r.Preview_File_ID].forEach(id => {
      if (!id) return;
      try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* 已不存在 */ }
    });
    updateRow_('Gallery', r._row, { Status: 'purged', Updated_At: now_(), Version: r.Version + 1 });
    return { ok: true };
  });
}

function setCover_(p) {
  const c = findRow_('Categories', 'ID', p.category);
  if (!c) throw apiError_('NOT_FOUND', '分類不存在');
  if (p.itemId) {
    const r = findRow_('Gallery', 'ID', p.itemId);
    if (!r || r.Category !== p.category) throw apiError_('BAD_REQUEST', '封面必須是此分類的收藏');
  }
  updateRow_('Categories', c._row, { Cover_Item_ID: p.itemId || '', Updated_At: now_() });
  return { ok: true };
}

function clearCoverIfNeeded_(itemId) {
  const t = readTable_('Categories');
  t.rows.filter(c => c.Cover_Item_ID === itemId)
    .forEach(c => updateRow_('Categories', c._row, { Cover_Item_ID: '', Updated_At: now_() }));
}

function moveIfExists_(fileId, folder) {
  if (!fileId) return;
  try { DriveApp.getFileById(fileId).moveTo(folder); } catch (e) { /* 檔案已不存在 */ }
}

/**
 * 批次取得縮圖（base64）。前端會永久快取，縮圖不會變動。
 * 若無縮圖（如 PPTX），嘗試使用 Drive 自動產生的縮圖並保存。
 */
function thumbs_(p) {
  const ids = (p.ids || []).slice(0, 40);
  const want = {};
  ids.forEach(id => { want[id] = true; });
  const rows = readTable_('Gallery').rows.filter(r => want[r.ID]);
  const out = {};
  let budget = 8 * 1024 * 1024;
  rows.forEach(r => {
    if (budget <= 0) return;
    let fid = r.Thumbnail_File_ID;
    if (!fid) fid = generateDriveThumb_(r);
    if (!fid) { out[r.ID] = null; return; }
    try {
      const blob = DriveApp.getFileById(fid).getBlob();
      const bytes = blob.getBytes();
      budget -= bytes.length;
      out[r.ID] = { mime: blob.getContentType(), data: Utilities.base64Encode(bytes) };
    } catch (e) {
      out[r.ID] = null;
    }
  });
  return { thumbs: out };
}

function generateDriveThumb_(r) {
  if (!r.Original_File_ID) return '';
  try {
    const meta = Drive.Files.get(r.Original_File_ID, { fields: 'thumbnailLink,hasThumbnail' });
    if (!meta.thumbnailLink) return '';
    const url = meta.thumbnailLink.replace(/=s\d+$/, '=s480');
    const res = UrlFetchApp.fetch(url, {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) return '';
    const blob = res.getBlob().setName(r.ID + '_thumb.png');
    const fid = DriveApp.getFolderById(folderId_('thumbs')).createFile(blob).getId();
    withLock_(() => {
      const cur = findRow_('Gallery', 'ID', r.ID);
      if (cur && !cur.Thumbnail_File_ID) updateRow_('Gallery', cur._row, { Thumbnail_File_ID: fid });
    });
    return fid;
  } catch (e) {
    return '';
  }
}

/** 原檔（大圖檢視／下載）。超過上限時改提供 Drive 連結（僅擁有者可開啟） */
function original_(p) {
  const r = findRow_('Gallery', 'ID', p.id);
  if (!r) throw apiError_('NOT_FOUND', '找不到此收藏');
  const file = DriveApp.getFileById(r.Original_File_ID);
  if (file.getSize() > APP.MAX_ORIGINAL_INLINE) {
    return { tooLarge: true, driveUrl: file.getUrl(), name: r.Original_File_Name };
  }
  const blob = file.getBlob();
  return {
    name: r.Original_File_Name, mime: blob.getContentType(),
    data: Utilities.base64Encode(blob.getBytes()),
  };
}

/** 回收筒 */
function trash_() {
  const rows = readTable_('Gallery').rows.filter(r => r.Status === 'deleted')
    .sort((a, b) => cmp_(b.Deleted_At, a.Deleted_At));
  return { items: rows.map(r => clean_(r, LIST_OMIT)) };
}

function touchTags_(tagsCsv, category) {
  const tags = String(tagsCsv || '').split(',').filter(Boolean);
  if (!tags.length) return;
  const t = readTable_('Tags');
  const ts = now_();
  tags.forEach(tag => {
    if (!t.rows.find(r => r.Tag === tag)) {
      insertRow_('Tags', { Tag: tag, Category: category, Count: 0, Created_At: ts, Updated_At: ts });
      t.rows.push({ Tag: tag });
    }
  });
}

/** 重新計算標籤與分類數量（每日維護時執行） */
function rebuildCounts_() {
  const rows = activeRows_();
  const tagCount = {};
  rows.forEach(r => String(r.Tags || '').split(',').filter(Boolean)
    .forEach(t => { tagCount[t] = (tagCount[t] || 0) + 1; }));
  const tags = readTable_('Tags');
  tags.rows.forEach(r => updateRow_('Tags', r._row, { Count: tagCount[r.Tag] || 0, Updated_At: now_() }));
  const cats = readTable_('Categories');
  cats.rows.forEach(c => updateRow_('Categories', c._row, {
    Item_Count: rows.filter(r => r.Category === c.ID).length, Updated_At: now_(),
  }));
}

function cmp_(a, b) {
  a = String(a || ''); b = String(b || '');
  return a < b ? -1 : a > b ? 1 : 0;
}
