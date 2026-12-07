/**
 * V1.1 AI 智慧分析（Google Gemini）
 * - 金鑰存 Script Properties: GEMINI_API_KEY（永不回傳前端）
 * - 模型自動從 ListModels 挑選可用的 Flash 模型，亦可由 AI_MODEL 指定
 * - AI 只產生「建議」，存於 AI_Analysis；使用者確認後才寫入欄位
 * - 無法確認的內容必須為 null，不可編造
 */

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const AI_INLINE_MAX = 15 * 1024 * 1024;

function aiKey_() {
  return props_().getProperty('GEMINI_API_KEY') || '';
}

function aiStatus_() {
  const key = aiKey_();
  return { configured: !!key, model: key ? (props_().getProperty('AI_MODEL') || '') : '' };
}

/** 設定金鑰：先實際呼叫 API 驗證，成功才保存 */
function aiSetKey_(p) {
  const key = String(p.key || '').trim();
  if (!key) {
    props_().deleteProperty('GEMINI_API_KEY');
    props_().deleteProperty('AI_MODEL');
    setSetting_('ai_enabled', 'FALSE');
    return { configured: false };
  }
  // 只做基本檢查（Google 金鑰有 AIza… 與新版 AQ.… 等格式），實際有效性由下方 API 呼叫驗證
  if (key.length < 20 || /\s/.test(key)) throw apiError_('BAD_REQUEST', '金鑰格式不正確，請確認完整複製');
  const model = pickModel_(key);
  props_().setProperty('GEMINI_API_KEY', key);
  props_().setProperty('AI_MODEL', model);
  setSetting_('ai_enabled', 'TRUE');
  return { configured: true, model };
}

function pickModel_(key) {
  const res = UrlFetchApp.fetch(GEMINI_BASE + '/models?pageSize=200', {
    headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    throw apiError_('AI_KEY_INVALID', '金鑰無效或未啟用 Gemini API（' + res.getResponseCode() + '）');
  }
  const models = (JSON.parse(res.getContentText()).models || [])
    .filter(m => (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0)
    .map(m => m.name.replace(/^models\//, ''))
    .filter(n => /^gemini-/.test(n) && !/(image|tts|live|audio|embed|exp|preview|8b|neon|pro)/.test(n));
  if (!models.length) throw apiError_('AI_NO_MODEL', '找不到可用的 Gemini 模型');
  // 偏好：AI Studio 免費預設的 Hydrogen → Flash → Lite → 其他；同類版本號大者優先
  const ver = n => { const m = /gemini-(\d+(?:\.\d+)?)/.exec(n); return m ? Number(m[1]) : 0; };
  const rank = n => /hydrogen/.test(n) ? 0 : (/flash/.test(n) && !/lite/.test(n)) ? 1 : /lite/.test(n) ? 2 : 3;
  models.sort((a, b) => (rank(a) - rank(b)) || (ver(b) - ver(a)) || (a.length - b.length));
  props_().setProperty('AI_MODELS', JSON.stringify(models.slice(0, 5)));
  props_().setProperty('AI_MODEL', models[0]);
  return models[0];
}

/** 分析單筆收藏，回傳建議（不寫入欄位） */
function aiAnalyze_(p) {
  const key = aiKey_();
  if (!key) throw apiError_('AI_NOT_CONFIGURED', 'AI 尚未設定，請到「設定」輸入金鑰');
  const r = findRow_('Gallery', 'ID', p.id);
  if (!r) throw apiError_('NOT_FOUND', '找不到此收藏');

  const media = aiMedia_(r);
  if (!media) throw apiError_('AI_UNSUPPORTED', '此檔案類型無法分析');
  const category = r.Category;
  const prompt = aiPrompt_(category, r);
  if (props_().getProperty('MODEL_PICK_V') !== '2') { pickModel_(key); props_().setProperty('MODEL_PICK_V', '2'); }
  const model = props_().getProperty('AI_MODEL') || pickModel_(key);

  const body = {
    contents: [{ role: 'user', parts: [
      { inline_data: { mime_type: media.mime, data: Utilities.base64Encode(media.bytes) } },
      { text: prompt },
    ] }],
    // 降低思考強度以加快速度；若 API 不接受此參數會自動移除後重送
    generationConfig: { temperature: 0.2, responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' } },
  };
  if (!props_().getProperty('AI_MODELS')) { try { pickModel_(key); } catch (e) { /* ignore */ } }
  let list = [];
  try { list = JSON.parse(props_().getProperty('AI_MODELS') || '[]'); } catch (e) { /* ignore */ }
  const candidates = [model].concat(list.filter(m => m !== model)).slice(0, 2);
  let res, code, usedModel = model;
  outer:
  for (const m of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      res = UrlFetchApp.fetch(GEMINI_BASE + '/models/' + m + ':generateContent', {
        method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
        headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
      });
      code = res.getResponseCode();
      usedModel = m;
      if (code === 400 && /thinking/i.test(res.getContentText()) && body.generationConfig.thinkingConfig) {
        delete body.generationConfig.thinkingConfig;
        attempt--;
        continue;
      }
      if (code === 200) break outer;
      if (code === 503 || code === 500) { Utilities.sleep(2500 * (attempt + 1)); continue; }
      if (code === 429 || code === 404) break; // 換下一個模型（額度依模型分開計算）
      break outer;
    }
  }
  if ((code === 503 || code === 500) && /overload|unavailable|high demand/i.test(res.getContentText())) throw apiError_('AI_BUSY', 'Google AI 目前忙碌中，請過 1～2 分鐘再試');
  if (code === 429) throw apiError_('AI_RATE_LIMIT', 'AI 免費額度暫時用完，請稍後再試（約 1 分鐘或明天重置）');
  if (code === 404) { props_().deleteProperty('AI_MODEL'); throw apiError_('AI_ERROR', 'AI 模型已更新，請再試一次'); }
  if (code !== 200) {
    markAi_(r, 'failed');
    let detail = '';
    try { detail = (JSON.parse(res.getContentText()).error || {}).message || ''; } catch (e) { detail = res.getContentText().slice(0, 200); }
    throw apiError_('AI_ERROR', 'AI 分析失敗（' + code + ' ' + usedModel + '）：' + String(detail).slice(0, 300));
  }
  const out = JSON.parse(res.getContentText());
  const text = (((out.candidates || [])[0] || {}).content || {}).parts;
  let result;
  try {
    result = JSON.parse((text || []).map(x => x.text || '').join(''));
  } catch (e) {
    markAi_(r, 'failed');
    throw apiError_('AI_ERROR', 'AI 回應格式錯誤，請再試一次');
  }
  const suggestion = normalizeSuggestion_(result, category);
  suggestion._model = usedModel;
  suggestion._at = now_();

  withLock_(() => {
    const cur = findRow_('Gallery', 'ID', r.ID);
    const patch = { AI_Analysis: suggestion, AI_Status: 'done', Updated_At: now_(), Version: cur.Version + 1 };
    if (p.autoApply) Object.assign(patch, autoApplyPatch_(cur, suggestion));
    else if (cur.Status === 'active' && p.markReview) patch.Status = 'pending_review';
    updateRow_('Gallery', cur._row, patch);
    if (p.autoApply && p.propagate) propagateGroupAi_(cur, suggestion);
  });
  return { suggestion, item: clean_(findRow_('Gallery', 'ID', r.ID)) };
}

function markAi_(r, status) {
  try { withLock_(() => updateRow_('Gallery', findRow_('Gallery', 'ID', r.ID)._row, { AI_Status: status })); } catch (e) { /* ignore */ }
}

function aiMedia_(r) {
  const mime = r.Mime_Type || '';
  const useOriginal = (/^image\/(jpeg|png|webp|heic|heif)$/.test(mime) || mime === 'application/pdf') &&
    Number(r.Size) > 0 && Number(r.Size) <= AI_INLINE_MAX;
  try {
    if (useOriginal) {
      const b = DriveApp.getFileById(r.Original_File_ID).getBlob();
      return { mime, bytes: b.getBytes() };
    }
    let tid = r.Thumbnail_File_ID || generateDriveThumb_(r);
    if (!tid) return null;
    const t = DriveApp.getFileById(tid).getBlob();
    return { mime: t.getContentType(), bytes: t.getBytes() };
  } catch (e) {
    return null;
  }
}

const AI_HINTS = {
  food: '這是美食照片。辨識店家名稱（看招牌、菜單、收據、包裝）、食物名稱、食物類別（如拉麵、甜點、咖啡）、價格（看菜單或收據）。',
  quote: '這是名言金句圖片。請完整 OCR 圖中文字到 ocr_raw（逐字保留原文，含換行），再於 text_corrected 給出修正錯字後的版本，擷取 headline（標題）、key_sentence（最關鍵的一句）、meaning（含義說明，2-3 句），辨識 author 與 source；圖中未寫明作者或出處時必須為 null，不可憑印象猜測。',
  photo: '這是美圖收藏。描述 subject（主體）、scene（場景）、colors（主要色彩）、style（攝影或藝術風格），photo_tags 從以下選擇適用者：自然、風景、建築、人物、動物、攝影、藝術、設計。',
  ppt: '這是簡報（或簡報截圖）。辨識 deck_name、topic、purpose（用途）、design_style、palette（配色）、layout_features（版面特色）、reference_value（參考價值）。',
  ui: '這是 UI 介面截圖。辨識 product_name、product_type（軟體／網站／App）、ui_types（從 Dashboard、首頁、表格、圖表、表單、手機介面、網頁介面、專案管理、資料視覺化 選擇）、layout、palette、features、takeaways（值得參考的地方）。',
  travel: '這是旅遊照片。辨識 spot_name（景點名稱，看路牌、地標、告示）、交通方式（若可見）。國家與城市只有在圖中有明確線索（文字、知名地標）時才填寫。',
};

function aiPrompt_(category, r) {
  const cat = CATEGORIES.find(c => c.id === category);
  const keys = cat.schema.filter(f => !f.readonlyAfterSet || category === 'quote').map(f => {
    let t = f.key + '（' + f.label + '）';
    if (f.options) t += '，選項：' + f.options.join('/');
    if (f.type === 'multiselect') t += '，陣列';
    if (f.type === 'number') t += '，數字';
    return t;
  });
  return [
    '你是個人圖片收藏的整理助理。請分析這張圖片，以繁體中文回答，只輸出 JSON。',
    AI_HINTS[category] || '',
    '',
    '【最重要規則】不可編造。看不出來或不確定的欄位一律填 null。店家、地址、作者、出處、地點、日期，若圖中沒有明確證據，必須是 null。',
    '每個非 null 的欄位都要在 confidence 給 0~1 的信心分數；低於 0.7 視為待確認。',
    '',
    '輸出格式：',
    '{',
    '  "title": 簡短標題(15字內),',
    '  "description": 圖片內容描述(1-2句),',
    '  "tags": [3-6 個主題標籤],',
    '  "suggested_category": food|quote|photo|ppt|ui|travel,',
    '  "country": 國家或 null, "city": 縣市或 null, "location": 地點或地址或 null,',
    '  "event_date": 圖中可見的日期 YYYY-MM-DD 或 null（例如收據、票券上的日期）,',
    '  "extra": { ' + keys.join('、') + ' },',
    '  "confidence": { 欄位名: 分數 }   // extra 內欄位用 "extra.欄位名"',
    '}',
    '',
    '使用者目前的標題：' + (r.Title || '（無）'),
  ].join('\n');
}

function normalizeSuggestion_(s, category) {
  s = s || {};
  const conf = s.confidence || {};
  const out = {
    title: str_(s.title), description: str_(s.description),
    tags: Array.isArray(s.tags) ? s.tags.map(String).slice(0, 8) : [],
    suggested_category: CATEGORY_IDS.indexOf(s.suggested_category) >= 0 ? s.suggested_category : category,
    country: str_(s.country), city: str_(s.city), location: str_(s.location),
    event_date: normDate_(s.event_date) || null,
    extra: sanitizeExtra_(category, s.extra || {}),
    confidence: {}, unconfirmed: [],
  };
  Object.keys(out.extra).forEach(k => {
    const v = out.extra[k];
    if (v === '' || v === null || (Array.isArray(v) && !v.length)) delete out.extra[k];
  });
  const check = (name, has) => {
    if (!has) return;
    const c = Number(conf[name]);
    out.confidence[name] = isNaN(c) ? 0.5 : c;
    if (!(c >= 0.7)) out.unconfirmed.push(name);
  };
  ['title', 'country', 'city', 'location', 'event_date'].forEach(k => check(k, !!out[k]));
  Object.keys(out.extra).forEach(k => check('extra.' + k, true));
  // 這些欄位一律需人工確認，避免把 AI 推測當成事實
  ['location', 'event_date', 'extra.shop_name', 'extra.address', 'extra.author', 'extra.source', 'extra.spot_name']
    .forEach(k => { if (out.confidence[k] !== undefined && out.unconfirmed.indexOf(k) < 0 && out.confidence[k] < 0.9) out.unconfirmed.push(k); });
  return out;
}

function str_(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s && s.toLowerCase() !== 'null' && s !== '未知' ? s.slice(0, 500) : null;
}

/** 診斷：對候選模型送極短文字請求，回報各模型狀態（不送圖片） */
function aiDiagnose_() {
  const key = aiKey_();
  if (!key) throw apiError_('AI_NOT_CONFIGURED', 'AI 尚未設定');
  try { pickModel_(key); } catch (e) { return { listError: e.message }; }
  const models = JSON.parse(props_().getProperty('AI_MODELS') || '[]');
  return {
    current: props_().getProperty('AI_MODEL'),
    results: models.map(m => {
      const t0 = Date.now();
      const res = UrlFetchApp.fetch(GEMINI_BASE + '/models/' + m + ':generateContent', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { 'x-goog-api-key': key },
        payload: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '只回答 OK' }] }] }),
      });
      let msg = '';
      try { msg = (JSON.parse(res.getContentText()).error || {}).message || 'ok'; } catch (e) { msg = res.getContentText().slice(0, 120); }
      return { model: m, code: res.getResponseCode(), ms: Date.now() - t0, msg: String(msg).slice(0, 200) };
    }),
  };
}


/**
 * 自動套用：只填入「目前空白」的欄位，不覆蓋使用者已填的內容。
 * AI 不確定的欄位標記 unconfirmed，收藏狀態設為 pending_review（顯示「待確認」）。
 */
function autoApplyPatch_(cur, sg) {
  const patch = {};
  const fs = Object.assign({}, cur.Field_Status || {});
  const unc = sg.unconfirmed || [];
  const empty = v => v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length);
  const looksAuto = /^(img|dsc|pxl|photo|image|screenshot|螢幕擷取畫面)[-_ ]?\d*/i.test(cur.Title || '') ||
    cur.Title === String(cur.Original_File_Name || '').replace(/\.[^.]+$/, '');
  if (sg.title && (empty(cur.Title) || looksAuto)) { patch.Title = String(sg.title).slice(0, 200); if (unc.indexOf('title') >= 0) fs.Title = 'unconfirmed'; }
  if (sg.description && empty(cur.Description)) patch.Description = sg.description;
  const map = { country: 'Country', city: 'City', location: 'Location', event_date: 'Event_Date' };
  Object.keys(map).forEach(k => {
    if (sg[k] && empty(cur[map[k]])) {
      patch[map[k]] = k === 'event_date' ? normDate_(sg[k]) : sg[k];
      if (unc.indexOf(k) >= 0) fs[map[k]] = 'unconfirmed';
    }
  });
  if (sg.tags && sg.tags.length) {
    patch.Tags = normTags_(String(cur.Tags || '').split(',').concat(sg.tags));
  }
  const extra = Object.assign({}, cur.Extra || {});
  Object.keys(sg.extra || {}).forEach(k => {
    if (empty(extra[k])) {
      extra[k] = sg.extra[k];
      if (unc.indexOf('extra.' + k) >= 0) fs['Extra.' + k] = 'unconfirmed';
    }
  });
  patch.Extra = extra;
  patch.Field_Status = fs;
  if (Object.keys(fs).some(k => fs[k] === 'unconfirmed')) patch.Status = 'pending_review';
  return patch;
}
