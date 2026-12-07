/**
 * 中尺寸預覽圖（長邊約 1600px）：點開大圖時先載入，比原圖小很多、快很多。
 * - 新上傳：前端產生後隨 upload.finish 送來
 * - 舊圖片／HEIC／PDF／PPT：用 Drive 自動產生的縮圖（=s1600）補做，存到「91_預覽」
 * - 原圖本來就很小（≤ 700KB 的圖片）不另做，前端直接載入原圖
 */

const PREVIEW_PX = 1600;
const PREVIEW_SKIP_BYTES = 700 * 1024;

function previewNeeded_(r) {
  if (r.Preview_File_ID) return false;
  const isImg = /^image\//.test(r.Mime_Type || '');
  return !(isImg && /^image\/(jpeg|png|webp)$/.test(r.Mime_Type) && Number(r.Size) > 0 && Number(r.Size) <= PREVIEW_SKIP_BYTES);
}

/** 取得預覽圖（沒有就當場用 Drive 縮圖產生）。{ useOriginal: true } 表示直接用原圖即可 */
function preview_(p) {
  const r = findRow_('Gallery', 'ID', p.id);
  if (!r) throw apiError_('NOT_FOUND', '找不到此收藏');
  let fid = r.Preview_File_ID;
  if (!fid) {
    if (!previewNeeded_(r)) return { useOriginal: true };
    fid = buildPreview_(r);
  }
  if (!fid) return { missing: true };
  try {
    const blob = DriveApp.getFileById(fid).getBlob();
    return { mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
  } catch (e) {
    return { missing: true };
  }
}

function buildPreview_(r) {
  if (!r.Original_File_ID) return '';
  try {
    const meta = Drive.Files.get(r.Original_File_ID, { fields: 'thumbnailLink' });
    if (!meta.thumbnailLink) return ''; // Drive 還在處理剛上傳的檔案
    const url = meta.thumbnailLink.replace(/=s\d+(-[a-z]+)?$/, '') + '=s' + PREVIEW_PX;
    const res = UrlFetchApp.fetch(url, {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) return '';
    const blob = res.getBlob();
    const ext = /png/.test(blob.getContentType()) ? 'png' : 'jpg';
    const fid = DriveApp.getFolderById(folderId_('previews')).createFile(blob.setName(r.ID + '_preview.' + ext)).getId();
    withLock_(() => {
      const cur = findRow_('Gallery', 'ID', r.ID);
      if (cur && !cur.Preview_File_ID) updateRow_('Gallery', cur._row, { Preview_File_ID: fid });
    });
    return fid;
  } catch (e) {
    return '';
  }
}

/** 還沒有預覽圖的收藏 */
function previewMissing_() {
  const ids = activeRows_().filter(previewNeeded_)
    .sort((a, b) => cmp_(b.Upload_Date, a.Upload_Date)).map(r => r.ID);
  return { ids, count: ids.length };
}

/** 批次補做（一次最多 8 張，約 10～20 秒） */
function previewBuild_(p) {
  const out = { done: 0, failed: 0 };
  (p.ids || []).slice(0, 8).forEach(id => {
    const r = findRow_('Gallery', 'ID', id);
    if (!r || !previewNeeded_(r)) return;
    if (buildPreview_(r)) out.done++; else out.failed++;
  });
  return out;
}
