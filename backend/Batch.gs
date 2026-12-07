/**
 * 批次操作與 AI 命名
 * - items.delete / items.move：批次刪除、移到其他分類或組合
 * - ai.title：只有檔名（IMG_1234、S__863…）的圖片，由 AI 依內容取標題
 * - group.suggestName：AI 依整組圖片取組合名稱
 * - group.setCover：組合封面
 */

/** 標題只是檔名或相機預設名稱 */
function titleLooksAuto_(r) {
  const t = String(r.Title || '').trim();
  if (!t) return true;
  if (t === String(r.Original_File_Name || '').replace(/\.[^.]+$/, '')) return true;
  return /^(img|dsc|dscn|pxl|photo|image|screenshot|screen ?shot|螢幕擷取畫面|截圖|s_+|line_|mvimg|wp_|pic|未命名)[-_ ]?[\d_-]*/i.test(t) ||
    /^[\d_\-\s.]+$/.test(t) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(t);
}

/** AI 用的縮圖（命名不需要原圖，較快也較省額度） */
function thumbMedia_(r) {
  try {
    const tid = r.Thumbnail_File_ID || generateDriveThumb_(r);
    if (tid) {
      const b = DriveApp.getFileById(tid).getBlob();
      return { mime: b.getContentType(), bytes: b.getBytes() };
    }
  } catch (e) { /* 改用原圖 */ }
  return aiMedia_(r);
}

/** 呼叫 Gemini，回傳解析後的 JSON；自動換模型重試 */
function geminiJson_(parts) {
  const key = aiKey_();
  if (!key) throw apiError_('AI_NOT_CONFIGURED', 'AI 尚未設定，請到「設定」輸入金鑰');
  let list = [];
  try { list = JSON.parse(props_().getProperty('AI_MODELS') || '[]'); } catch (e) { /* ignore */ }
  const model = props_().getProperty('AI_MODEL') || pickModel_(key);
  const candidates = [model].concat(list.filter(m => m !== model)).slice(0, 3);
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0.3, responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' } },
  };
  let res, code;
  outer:
  for (const m of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      res = UrlFetchApp.fetch(GEMINI_BASE + '/models/' + m + ':generateContent', {
        method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
        headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
      });
      code = res.getResponseCode();
      if (code === 400 && /thinking/i.test(res.getContentText()) && body.generationConfig.thinkingConfig) {
        delete body.generationConfig.thinkingConfig; attempt--; continue;
      }
      if (code === 200) break outer;
      if (code === 503 || code === 500) { Utilities.sleep(2000 * (attempt + 1)); continue; }
      break; // 429 / 404 等：換下一個模型
    }
  }
  if (code === 429) throw apiError_('AI_RATE_LIMIT', 'AI 免費額度暫時用完，請稍後再試（約 1 分鐘或明天重置）');
  if (code === 503 || code === 500) throw apiError_('AI_BUSY', 'Google AI 目前忙碌中，請過 1～2 分鐘再試');
  if (code !== 200) throw apiError_('AI_ERROR', 'AI 呼叫失敗（' + code + '）');
  const out = JSON.parse(res.getContentText());
  const text = ((((out.candidates || [])[0] || {}).content || {}).parts || []).map(x => x.text || '').join('');
  const m = /\{[\s\S]*\}/.exec(text);
  try { return JSON.parse(m ? m[0] : text); } catch (e) { throw apiError_('AI_ERROR', 'AI 回應格式錯誤，請再試一次'); }
}

const TITLE_HINTS = {
  food: '美食：用「店名＋餐點」或只用餐點名稱，例如「鼎泰豐小籠包」「抹茶千層蛋糕」。看不到店名就不要寫店名。',
  quote: '名言金句：用圖中文字的主旨或標題，例如「早安正念」「把握當下」。',
  photo: '美圖：描述主體與意境，例如「雨中紅傘少女」「夕陽海岸」。',
  ppt: '簡報：用簡報主題，例如「年度營運報告封面」「產品功能比較表」。',
  ui: 'UI：用產品名稱＋畫面類型，例如「Notion 首頁」「電商後台儀表板」。',
  travel: '旅遊：用景點或場景，例如「京都清水寺」「海邊步道」。看不出地點就描述場景。',
};

/** 為多張圖片取標題（一次最多 4 張，前端分批呼叫） */
function aiTitle_(p) {
  const ids = (p.ids || []).slice(0, 4);
  const out = [];
  ids.forEach(id => {
    const r = findRow_('Gallery', 'ID', id);
    if (!r) return;
    if (!p.force && !titleLooksAuto_(r)) { out.push({ id, skipped: true, title: r.Title }); return; }
    const media = thumbMedia_(r);
    if (!media) { out.push({ id, error: '無法讀取圖片' }); return; }
    const ex = r.Extra || {};
    const known = [ex.shop_name, ex.food_name, ex.deck_name, ex.product_name, ex.spot_name, ex.headline, r.Description]
      .filter(Boolean).join('；');
    const res = geminiJson_([
      { inline_data: { mime_type: media.mime, data: Utilities.base64Encode(media.bytes) } },
      { text: [
        '請替這張收藏圖片取一個簡短的繁體中文標題（4～15 個字），讓人一看就知道是哪張圖。',
        TITLE_HINTS[r.Category] || '',
        '不可編造：圖中看不到的店名、人名、地名不要寫。不要加引號、不要加「圖片」「照片」字樣。',
        known ? '已知資訊（可參考）：' + known : '',
        '只輸出 JSON：{"title": "標題"}',
      ].join('\n') },
    ]);
    const title = str_(res.title);
    if (!title) { out.push({ id, error: 'AI 沒有給出標題' }); return; }
    const t = title.replace(/^["「『]|["」』]$/g, '').slice(0, 60);
    withLock_(() => {
      const cur = findRow_('Gallery', 'ID', id);
      const fs = Object.assign({}, cur.Field_Status || {});
      delete fs.Title;
      updateRow_('Gallery', cur._row, { Title: t, Field_Status: fs, Updated_At: now_(), Version: cur.Version + 1 });
    });
    out.push({ id, title: t });
  });
  return { results: out };
}

/** 標題只有檔名的圖片清單 */
function aiUntitled_(p) {
  let rows = activeRows_().filter(titleLooksAuto_);
  if (p && p.category) rows = rows.filter(r => r.Category === p.category);
  rows.sort((a, b) => cmp_(b.Upload_Date, a.Upload_Date));
  return { ids: rows.map(r => r.ID), count: rows.length };
}

/** AI 依整組圖片（最多 4 張）取組合名稱 */
function groupSuggestName_(p) {
  let rows;
  if (p.id) rows = activeRows_().filter(r => r.Group_ID === p.id);
  else {
    const want = {};
    (p.itemIds || []).forEach(id => { want[id] = true; });
    rows = activeRows_().filter(r => want[r.ID]);
  }
  if (!rows.length) throw apiError_('NOT_FOUND', '找不到圖片');
  rows.sort((a, b) => (a.Group_Order || 0) - (b.Group_Order || 0));
  const g = p.id ? findRow_('Groups', 'ID', p.id) : null;
  if (g && g.Cover_Item_ID) rows.sort((a, b) => (b.ID === g.Cover_Item_ID) - (a.ID === g.Cover_Item_ID));
  const parts = [];
  rows.slice(0, 4).forEach(r => {
    const m = thumbMedia_(r);
    if (m) parts.push({ inline_data: { mime_type: m.mime, data: Utilities.base64Encode(m.bytes) } });
  });
  if (!parts.length) throw apiError_('AI_UNSUPPORTED', '無法讀取圖片');
  const cat = CATEGORIES.find(c => c.id === rows[0].Category);
  const hints = rows.map(r => {
    const ex = r.Extra || {};
    return [titleLooksAuto_(r) ? '' : r.Title, ex.deck_name, ex.shop_name, ex.product_name, ex.spot_name, ex.topic].filter(Boolean).join('、');
  }).filter(Boolean).slice(0, 10);
  parts.push({ text: [
    '這幾張圖片屬於同一組收藏（分類：' + (cat ? cat.name : '') + '，共 ' + rows.length + ' 張）。',
    '請取一個能代表整組的繁體中文名稱（4～15 個字），例如簡報就用簡報主題，餐廳就用店名，旅遊就用地點＋主題。',
    '不可編造圖中看不到的店名、人名、地名。',
    hints.length ? '各張已知資訊：' + hints.join('；') : '',
    '只輸出 JSON：{"name": "名稱"}',
  ].join('\n') });
  const res = geminiJson_(parts);
  const name = str_(res.name);
  if (!name) throw apiError_('AI_ERROR', 'AI 沒有給出名稱');
  return { name: name.replace(/^["「『]|["」』]$/g, '').slice(0, 60) };
}

function groupSetCover_(p) {
  return withLock_(() => {
    const g = findRow_('Groups', 'ID', p.id);
    if (!g) throw apiError_('NOT_FOUND', '找不到組合');
    const r = findRow_('Gallery', 'ID', p.itemId);
    if (!r || r.Group_ID !== g.ID) throw apiError_('BAD_REQUEST', '封面必須是這個組合裡的圖片');
    updateRow_('Groups', g._row, { Cover_Item_ID: r.ID, Updated_At: now_() });
    return { ok: true };
  });
}

/** 組合清單（移動用） */
function groupsList_() {
  const count = {};
  activeRows_().forEach(r => { if (r.Group_ID) count[r.Group_ID] = (count[r.Group_ID] || 0) + 1; });
  return {
    groups: readTable_('Groups').rows.filter(g => count[g.ID])
      .sort((a, b) => cmp_(b.Updated_At, a.Updated_At))
      .map(g => ({ id: g.ID, title: g.Title, category: g.Category, count: count[g.ID], coverItemId: g.Cover_Item_ID || '' })),
  };
}

/** 批次刪除（移到回收筒，可還原） */
function itemsDelete_(p) {
  if (!p.confirm) throw apiError_('CONFIRM_REQUIRED', '刪除需要確認');
  const ids = (p.itemIds || []).slice(0, 200);
  const groups = {};
  let n = 0;
  ids.forEach(id => {
    const r = findRow_('Gallery', 'ID', id);
    if (!r) return;
    if (r.Group_ID) groups[r.Group_ID] = true;
    delete_({ id, confirm: true });
    n++;
  });
  withLock_(() => cleanupGroups_(Object.keys(groups)));
  return { deleted: n };
}

/**
 * 批次移動
 *  { itemIds, category }        → 換分類（會移出原組合）
 *  { itemIds, groupId }         → 加入既有組合（分類跟著組合）
 *  { itemIds, newGroupTitle }   → 建立新組合
 *  { itemIds, ungroup: true }   → 移出組合
 */
function itemsMove_(p) {
  const ids = (p.itemIds || []).slice(0, 200);
  if (!ids.length) throw apiError_('BAD_REQUEST', '請先選擇圖片');
  if (p.ungroup) return groupUngroup_({ itemIds: ids });
  if (p.category && !p.groupId && p.newGroupTitle === undefined) {
    if (CATEGORY_IDS.indexOf(p.category) < 0) throw apiError_('BAD_REQUEST', '分類錯誤');
    const groups = {};
    let n = 0;
    ids.forEach(id => {
      const r = findRow_('Gallery', 'ID', id);
      if (!r || r.Category === p.category) return;
      if (r.Group_ID) groups[r.Group_ID] = true;
      update_({ id, fields: { Category: p.category } });
      n++;
    });
    withLock_(() => cleanupGroups_(Object.keys(groups)));
    return { moved: n };
  }
  const out = withLock_(() => {
    const rows = ids.map(id => findRow_('Gallery', 'ID', id)).filter(r => r && (r.Status === 'active' || r.Status === 'pending_review'));
    if (!rows.length) throw apiError_('BAD_REQUEST', '找不到圖片');
    let g;
    if (p.groupId) {
      g = findRow_('Groups', 'ID', p.groupId);
      if (!g) throw apiError_('NOT_FOUND', '找不到組合');
      g = ensureGroup_(g.ID, g.Title, g.Category);
    } else {
      const cat = p.category && CATEGORY_IDS.indexOf(p.category) >= 0 ? p.category : rows[0].Category;
      g = ensureGroup_('S' + Utilities.getUuid().replace(/-/g, '').slice(0, 16), p.newGroupTitle, cat);
    }
    const folder = DriveApp.getFolderById(g.Folder_ID);
    let order = activeRows_().filter(r => r.Group_ID === g.ID).reduce((m, r) => Math.max(m, r.Group_Order || 0), 0);
    const old = {};
    const ts = now_();
    rows.forEach(r => {
      if (r.Group_ID === g.ID) return;
      if (r.Group_ID) old[r.Group_ID] = true;
      moveIfExists_(r.Original_File_ID, folder);
      const patch = { Group_ID: g.ID, Group_Order: ++order, Updated_At: ts, Version: r.Version + 1 };
      if (r.Category !== g.Category) patch.Category = g.Category; // 分類跟著組合
      updateRow_('Gallery', r._row, patch);
    });
    cleanupGroups_(Object.keys(old));
    return { group: clean_(findRow_('Groups', 'ID', g.ID)), moved: rows.length };
  });
  // 新組合沒填名稱：AI 取名
  if (!p.groupId && !String(p.newGroupTitle || '').trim() && aiKey_()) {
    try {
      const name = groupSuggestName_({ id: out.group.ID }).name;
      out.group = clean_(withLock_(() => renameGroupRow_(findRow_('Groups', 'ID', out.group.ID), name)));
    } catch (e) { /* 保留「組合_日期」 */ }
  }
  return out;
}

/** 只剩 1 張的組合自動解散；空的子資料夾移到垃圾桶（呼叫端須持有鎖） */
function cleanupGroups_(gids) {
  const ts = now_();
  gids.forEach(gid => {
    const left = activeRows_().filter(r => r.Group_ID === gid);
    if (left.length === 1) {
      moveIfExists_(left[0].Original_File_ID, DriveApp.getFolderById(folderId_(left[0].Category)));
      updateRow_('Gallery', left[0]._row, { Group_ID: '', Group_Order: 0, Updated_At: ts, Version: left[0].Version + 1 });
    }
    const g = findRow_('Groups', 'ID', gid);
    if (!g) return;
    try {
      const f = DriveApp.getFolderById(g.Folder_ID);
      if (!f.getFiles().hasNext()) f.setTrashed(true);
    } catch (e) { /* ignore */ }
  });
}
