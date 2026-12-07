/**
 * 店家地址查詢：輸入店名（＋縣市），用 Gemini 搭配 Google 搜尋找出地址。
 * - 只回傳搜尋結果中找得到的地址；找不到就回傳空陣列（不可編造）
 * - 結果僅供使用者挑選，選了才會填入欄位
 */

function placeLookup_(p) {
  const key = aiKey_();
  if (!key) throw apiError_('AI_NOT_CONFIGURED', 'AI 尚未設定，請到「設定」輸入 Gemini 金鑰，或改用 Google 地圖搜尋');
  const name = String(p.name || '').trim().slice(0, 80);
  if (!name) throw apiError_('BAD_REQUEST', '請先輸入店家名稱');
  const city = String(p.city || '').trim().slice(0, 30);
  const country = String(p.country || '').trim().slice(0, 30) || '台灣';

  const cacheKey = 'place_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(
    Utilities.DigestAlgorithm.MD5, [name, city, country].join('|'), Utilities.Charset.UTF_8));
  const hit = CacheService.getScriptCache().get(cacheKey);
  if (hit) return JSON.parse(hit);

  const prompt = [
    '請用 Google 搜尋查詢以下店家（餐廳、咖啡廳、小吃等）的正確地址：',
    '店名：' + name,
    '縣市：' + (city || '不確定'),
    '國家：' + country,
    '',
    '規則：',
    '1. 地址必須來自搜尋結果（Google 地圖、官網、訂位網站等），不可猜測或編造。',
    '2. 同名店家有多家分店時，列出最多 4 間，並標明分店名稱。',
    '3. 查不到就回傳 {"results": []}。',
    '4. city 用「台北市、新竹縣」這種縣市名稱；台灣以外則填城市名。',
    '',
    '只輸出 JSON，不要其他文字：',
    '{"results":[{"name":"店名（含分店）","address":"完整地址","city":"縣市","country":"國家","phone":"電話或 null"}]}',
  ].join('\n');

  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    tools: [{ google_search: {} }],
    generationConfig: { temperature: 0 },
  };
  let list = [];
  try { list = JSON.parse(props_().getProperty('AI_MODELS') || '[]'); } catch (e) { /* ignore */ }
  const model = props_().getProperty('AI_MODEL') || pickModel_(key);
  const candidates = [model].concat(list.filter(m => m !== model)).slice(0, 3);
  let res, code;
  for (const m of candidates) {
    res = UrlFetchApp.fetch(GEMINI_BASE + '/models/' + m + ':generateContent', {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
      headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
    });
    code = res.getResponseCode();
    if (code === 200) break;
    if (code === 503 || code === 500) { Utilities.sleep(2000); continue; }
    if (code === 429 || code === 404 || code === 400) continue; // 換模型（部分模型不支援搜尋工具）
    break;
  }
  if (code === 429) throw apiError_('AI_RATE_LIMIT', 'AI 免費額度暫時用完，請稍後再試，或改用 Google 地圖搜尋');
  if (code !== 200) {
    let detail = '';
    try { detail = (JSON.parse(res.getContentText()).error || {}).message || ''; } catch (e) { detail = res.getContentText().slice(0, 150); }
    throw apiError_('AI_ERROR', '查詢失敗（' + code + '）：' + String(detail).slice(0, 200));
  }

  const out = JSON.parse(res.getContentText());
  const cand = (out.candidates || [])[0] || {};
  const text = ((cand.content || {}).parts || []).map(x => x.text || '').join('');
  const grounded = !!(cand.groundingMetadata && (cand.groundingMetadata.groundingChunks || []).length);
  let parsed = null;
  const m = /\{[\s\S]*\}/.exec(text);
  if (m) { try { parsed = JSON.parse(m[0]); } catch (e) { parsed = null; } }
  const results = (parsed && Array.isArray(parsed.results) ? parsed.results : [])
    .map(r => ({
      name: str_(r.name) || name,
      address: str_(r.address),
      city: normCity_(str_(r.city) || ''),
      country: str_(r.country) || country,
      phone: str_(r.phone),
    }))
    .filter(r => r.address && r.address.length >= 6)
    .slice(0, 4)
    .map(r => Object.assign(r, {
      mapUrl: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(r.name + ' ' + r.address),
    }));
  // 沒有實際搜尋依據的結果一律不採用，避免 AI 憑印象編地址
  const data = { results: grounded ? results : [], grounded };
  try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(data), 21600); } catch (e) { /* ignore */ }
  return data;
}
