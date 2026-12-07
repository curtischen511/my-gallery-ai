/**
 * 上傳流程（可續傳、冪等）
 *
 *  upload.begin   → 建立 Drive 可續傳工作階段（或回傳既有狀態）
 *  upload.chunk   → 將一塊資料轉送到 Drive（Content-Range）
 *  upload.status  → 斷線後查詢 Drive 已收到多少位元組
 *  upload.finish  → 存縮圖、寫入 Gallery（以 Upload_ID 保證只寫一次）
 */

const ALLOWED_MIME = [
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'application/pdf',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];

function uploadBegin_(p, user) {
  if (!p.uploadId || !/^[A-Za-z0-9_-]{8,64}$/.test(p.uploadId)) throw apiError_('BAD_REQUEST', 'uploadId 格式錯誤');
  if (CATEGORY_IDS.indexOf(p.category) < 0) throw apiError_('BAD_REQUEST', '分類錯誤');
  if (ALLOWED_MIME.indexOf(p.mimeType) < 0) throw apiError_('UNSUPPORTED', '不支援的檔案格式：' + p.mimeType);
  const size = Number(p.size);
  if (!(size > 0)) throw apiError_('BAD_REQUEST', '檔案大小錯誤');

  return withLock_(() => {
    const log = findRow_('Upload_Log', 'Upload_ID', p.uploadId);
    if (log) {
      if (log.Status === 'registered') return { status: 'registered', itemId: log.Item_ID };
      if (log.Status === 'file_uploaded') return { status: 'file_uploaded', itemId: log.Item_ID, offset: size };
      if (log.Session_URI && !p.restart) {
        const off = queryOffset_(log.Session_URI, size);
        if (off >= 0) return { status: 'resumable', itemId: log.Item_ID, offset: off, chunkSize: APP.CHUNK_SIZE };
      }
    }

    if (p.hash && !p.allowDuplicate) {
      const g = readTable_('Gallery');
      const dup = g.rows.find(r => r.File_Hash === p.hash && r.Status !== 'deleted' && r.Status !== 'purged');
      if (dup) return { status: 'duplicate', itemId: dup.ID, title: dup.Title };
    }

    const itemId = log ? log.Item_ID : newId_('G');
    const name = itemId + '__' + safeName_(p.fileName);
    const group = p.group && p.group.id ? ensureGroup_(p.group.id, p.group.title, p.category) : null;
    const parent = group ? group.Folder_ID : folderId_(p.category);
    const sessionUri = createSession_(name, p.mimeType, size, parent, itemId);
    const rec = {
      Upload_ID: p.uploadId, Item_ID: itemId, Category: p.category, File_Name: p.fileName,
      Mime_Type: p.mimeType, File_Hash: p.hash || '', Size: size, Status: 'started',
      Session_URI: sessionUri, Error: '', Device: String(p.device || '').slice(0, 120), Group_ID: group ? group.ID : '',
      Started_At: now_(), Finished_At: '',
    };
    if (log) updateRow_('Upload_Log', log._row, rec); else insertRow_('Upload_Log', rec);
    return { status: 'new', itemId, offset: 0, chunkSize: APP.CHUNK_SIZE };
  });
}

function uploadChunk_(p) {
  const log = findRow_('Upload_Log', 'Upload_ID', p.uploadId);
  if (!log) throw apiError_('NOT_FOUND', '找不到上傳紀錄');
  if (log.Status === 'file_uploaded' || log.Status === 'registered') return { done: true, fileId: log.File_ID };
  const bytes = Utilities.base64Decode(p.data);
  const total = Number(log.Size);
  const start = Number(p.offset);
  const end = start + bytes.length - 1;
  if (end >= total) throw apiError_('BAD_REQUEST', '資料超出檔案大小');
  if (end + 1 < total && bytes.length % (256 * 1024) !== 0) throw apiError_('BAD_REQUEST', '分塊大小須為 256KB 倍數');

  const res = UrlFetchApp.fetch(log.Session_URI, {
    method: 'put',
    contentType: log.Mime_Type,
    payload: bytes,
    headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + total },
    muteHttpExceptions: true,
    followRedirects: false,
  });
  return handleSessionResponse_(res, log);
}

function uploadStatus_(p) {
  const log = findRow_('Upload_Log', 'Upload_ID', p.uploadId);
  if (!log) throw apiError_('NOT_FOUND', '找不到上傳紀錄');
  if (log.Status === 'registered') return { status: 'registered', itemId: log.Item_ID };
  if (log.Status === 'file_uploaded') return { status: 'file_uploaded', offset: Number(log.Size) };
  const off = queryOffset_(log.Session_URI, Number(log.Size));
  if (off === -2) return { status: 'file_uploaded', offset: Number(log.Size) };
  if (off < 0) return { status: 'expired', offset: 0 };
  return { status: 'resumable', offset: off };
}

function uploadFinish_(p) {
  return withLock_(() => {
    const log = findRow_('Upload_Log', 'Upload_ID', p.uploadId);
    if (!log) throw apiError_('NOT_FOUND', '找不到上傳紀錄');
    if (log.Status === 'registered') {
      const existing = findRow_('Gallery', 'ID', log.Item_ID);
      return { item: existing ? clean_(existing) : null, alreadyRegistered: true };
    }
    if (log.Status !== 'file_uploaded' || !log.File_ID) {
      throw apiError_('NOT_READY', '原始檔尚未上傳完成');
    }

    let thumbId = '';
    if (p.thumbData) {
      const blob = Utilities.newBlob(Utilities.base64Decode(p.thumbData), p.thumbMime || 'image/jpeg',
        log.Item_ID + '_thumb.' + (p.thumbMime === 'image/webp' ? 'webp' : 'jpg'));
      thumbId = DriveApp.getFolderById(folderId_('thumbs')).createFile(blob).getId();
    }

    let previewId = '';
    if (p.previewData) {
      const blob = Utilities.newBlob(Utilities.base64Decode(p.previewData), p.previewMime || 'image/jpeg',
        log.Item_ID + '_preview.' + (p.previewMime === 'image/webp' ? 'webp' : 'jpg'));
      previewId = DriveApp.getFolderById(folderId_('previews')).createFile(blob).getId();
    }

    const m = p.meta || {};
    const ts = now_();
    const item = {
      ID: log.Item_ID,
      Category: log.Category,
      Title: String(m.title || stripExt_(log.File_Name)).slice(0, 200),
      Original_File_ID: log.File_ID,
      Thumbnail_File_ID: thumbId,
      Original_File_Name: log.File_Name,
      Upload_Date: ts,
      Event_Date: normDate_(m.eventDate),
      Country: m.country || '', City: normCity_(m.city), Location: m.location || '',
      Tags: normTags_(m.tags),
      Rating: clampRating_(m.rating),
      Is_Favorite: !!m.favorite,
      AI_Analysis: null,
      Description: m.description || '', Notes: m.notes || '',
      Status: 'active',
      Extra: sanitizeExtra_(log.Category, m.extra || {}),
      Field_Status: m.fieldStatus || {},
      Mime_Type: log.Mime_Type, Size: log.Size,
      Width: Number(m.width) || 0, Height: Number(m.height) || 0,
      File_Hash: log.File_Hash, Upload_ID: log.Upload_ID,
      Travel_ID: m.travelId || '',
      AI_Status: 'none',
      Created_At: ts, Updated_At: ts, Version: 1, Deleted_At: '',
      Group_ID: log.Group_ID || '', Group_Order: log.Group_ID ? (Number(p.groupOrder) || 0) : 0,
      Preview_File_ID: previewId,
    };
    insertRow_('Gallery', item);
    updateRow_('Upload_Log', log._row, { Status: 'registered', Finished_At: ts });
    if (item.Tags) touchTags_(item.Tags, item.Category);
    return { item };
  });
}

/* ---------- Drive REST ---------- */

function createSession_(name, mime, size, parentId, itemId) {
  const res = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size',
    {
      method: 'post',
      contentType: 'application/json; charset=UTF-8',
      headers: {
        Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
        'X-Upload-Content-Type': mime,
        'X-Upload-Content-Length': String(size),
      },
      payload: JSON.stringify({
        name, mimeType: mime, parents: [parentId],
        appProperties: { galleryItemId: itemId },
      }),
      muteHttpExceptions: true,
    });
  if (res.getResponseCode() !== 200) {
    throw apiError_('DRIVE_ERROR', '無法建立上傳工作階段：' + res.getContentText().slice(0, 200));
  }
  const h = res.getAllHeaders();
  const loc = h.Location || h.location;
  if (!loc) throw apiError_('DRIVE_ERROR', 'Drive 未回傳上傳位址');
  return loc;
}

/** 回傳已接收位元組數；-1 = 工作階段失效；-2 = 已完成 */
function queryOffset_(sessionUri, total) {
  const res = UrlFetchApp.fetch(sessionUri, {
    method: 'put',
    headers: { 'Content-Range': 'bytes */' + total },
    muteHttpExceptions: true,
    followRedirects: false,
  });
  const code = res.getResponseCode();
  if (code === 200 || code === 201) return -2;
  if (code === 308) return rangeEnd_(res) + 1;
  return -1;
}

function rangeEnd_(res) {
  const h = res.getAllHeaders();
  const range = h.Range || h.range;
  if (!range) return -1;
  const m = /bytes=0-(\d+)/.exec(range);
  return m ? Number(m[1]) : -1;
}

function handleSessionResponse_(res, log) {
  const code = res.getResponseCode();
  if (code === 308) return { done: false, offset: rangeEnd_(res) + 1 };
  if (code === 200 || code === 201) {
    const file = JSON.parse(res.getContentText());
    if (Number(file.size) !== Number(log.Size)) {
      throw apiError_('DRIVE_ERROR', '檔案大小不符，請重新上傳');
    }
    updateRow_('Upload_Log', log._row, { Status: 'file_uploaded', File_ID: file.id });
    return { done: true, fileId: file.id };
  }
  if (code === 404 || code === 410) {
    updateRow_('Upload_Log', log._row, { Status: 'expired', Error: 'session expired' });
    throw apiError_('SESSION_EXPIRED', '上傳工作階段已失效，將重新開始上傳');
  }
  updateRow_('Upload_Log', log._row, { Error: code + ' ' + res.getContentText().slice(0, 200) });
  throw apiError_('DRIVE_ERROR', 'Drive 上傳失敗（' + code + '），可重試');
}

/* ---------- 工具 ---------- */

function safeName_(n) {
  return String(n || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 150);
}

function stripExt_(n) {
  return String(n || '').replace(/\.[^.]+$/, '');
}

function normDate_(d) {
  if (!d) return '';
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(String(d));
  if (!m) return '';
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

function normTags_(t) {
  const arr = Array.isArray(t) ? t : String(t || '').split(/[,，、#\s]+/);
  const seen = {};
  return arr.map(s => String(s).trim()).filter(s => s && !seen[s] && (seen[s] = true)).slice(0, 30).join(',');
}

function clampRating_(r) {
  const n = Math.round(Number(r) || 0);
  return Math.max(0, Math.min(5, n));
}

function sanitizeExtra_(category, extra) {
  const cat = CATEGORIES.find(c => c.id === category);
  if (!cat || !extra || typeof extra !== 'object') return {};
  const out = {};
  cat.schema.forEach(f => {
    if (!(f.key in extra)) return;
    const v = extra[f.key];
    if (f.type === 'multiselect') out[f.key] = (Array.isArray(v) ? v : [v]).map(String).filter(Boolean);
    else if (f.type === 'number') out[f.key] = v === '' || v === null ? '' : Number(v);
    else out[f.key] = String(v == null ? '' : v).slice(0, 5000);
  });
  return out;
}
