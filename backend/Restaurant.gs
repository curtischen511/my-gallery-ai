/**
 * 美食 → 餐廳小卡
 * 以 Extra.shop_name（＋縣市）把美食收藏整合成「餐廳」，即時由 Gallery 計算，不另存資料表，
 * 因此修改任何一張照片的店名／縣市後，小卡會自動更新。
 */

function normShop_(s) {
  return String(s || '').replace(/[\s　·•・\-－_]/g, '').replace(/[（(].*?[)）]/g, '').toLowerCase();
}

const TW_CITIES = ['台北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '台中市', '彰化縣', '南投縣',
  '雲林縣', '嘉義市', '嘉義縣', '台南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '台東縣', '澎湖縣', '金門縣', '連江縣'];

/** 「臺北市」「台北市」視為同一縣市；只填「桃園」自動補成「桃園市」 */
function normCity_(s) {
  s = String(s || '').trim().replace(/臺/g, '台');
  if (s.length === 2) {
    const hit = TW_CITIES.filter(c => c.slice(0, 2) === s);
    if (hit.length === 1) return hit[0]; // 新竹、嘉義有市與縣，不自動判斷
  }
  return s;
}

/** 從地址取出行政區，例：「330桃園市八德區介壽路…」→「八德」 */
function areaFromAddress_(addr) {
  const s = String(addr || '').replace(/臺/g, '台').replace(/^[\d\s]+/, '').replace(/^台灣/, '');
  const m = /^(?:[^\d\s市縣]{2}[市縣])?([^\d\s市縣區鄉鎮路街]{1,3}?)(區|鄉|鎮|市)/.exec(s);
  if (!m) return '';
  return m[1].length === 1 ? m[1] + m[2] : m[1]; // 「東區」「北區」保留「區」
}

function restArea_(r) {
  const ex = r.Extra || {};
  return String(ex.area || '').trim() || areaFromAddress_(ex.address || r.Location);
}

function restaurants_(p) {
  p = p || {};
  const rows = activeRows_().filter(r => r.Category === 'food');
  const groups = {};
  rows.forEach(r => {
    const ex = r.Extra || {};
    const name = String(ex.shop_name || '').trim();
    const key = name ? normShop_(name) + '|' + normCity_(r.City) : '__unknown__';
    const g = groups[key] || (groups[key] = {
      key, name: name || '未辨識店家', unknown: !name, items: [], cities: {}, areas: {}, types: {}, dishes: {},
      address: '', mapUrl: '', country: '', ratings: [], favorite: false, unconfirmed: false, last: '',
    });
    g.items.push(r);
    if (r.City) g.cities[normCity_(r.City)] = (g.cities[normCity_(r.City)] || 0) + 1;
    const area = restArea_(r);
    if (area) g.areas[area] = (g.areas[area] || 0) + 1;
    if (r.Country && !g.country) g.country = r.Country;
    if (ex.food_type) String(ex.food_type).split(/[、,，/]/).map(s => s.trim()).filter(Boolean)
      .forEach(t => { g.types[t] = (g.types[t] || 0) + 1; });
    if (ex.food_name) g.dishes[ex.food_name] = (g.dishes[ex.food_name] || 0) + 1;
    if (!g.address && (ex.address || r.Location)) g.address = ex.address || r.Location;
    if (!g.mapUrl && ex.map_url) g.mapUrl = ex.map_url;
    if (r.Rating) g.ratings.push(r.Rating);
    if (r.Is_Favorite) g.favorite = true;
    const fs = r.Field_Status || {};
    if (fs['Extra.shop_name'] === 'unconfirmed' || fs.City === 'unconfirmed') g.unconfirmed = true;
    const d = r.Event_Date || String(r.Upload_Date).slice(0, 10);
    if (d > g.last) g.last = d;
  });

  const top = obj => Object.keys(obj).sort((a, b) => obj[b] - obj[a]);
  let list = Object.keys(groups).map(k => {
    const g = groups[k];
    const byRating = g.items.slice().sort((a, b) => (b.Rating - a.Rating) || cmp_(b.Upload_Date, a.Upload_Date));
    // 使用者指定的封面（Extra.rest_cover）優先，否則用評分最高的
    const cover = g.items.find(r => r.Extra && r.Extra.rest_cover && r.Thumbnail_File_ID)
      || byRating.find(r => r.Thumbnail_File_ID) || byRating[0];
    return {
      key: g.key, name: g.name, unknown: g.unknown,
      city: top(g.cities)[0] || '', area: top(g.areas)[0] || '', country: g.country,
      types: top(g.types), dishes: top(g.dishes).slice(0, 12),
      address: g.address, mapUrl: g.mapUrl,
      count: g.items.length,
      avgRating: g.ratings.length ? Math.round(g.ratings.reduce((a, b) => a + b, 0) / g.ratings.length * 10) / 10 : 0,
      favorite: g.favorite, unconfirmed: g.unconfirmed, lastDate: g.last,
      coverItemId: cover ? cover.ID : '',
      itemIds: g.items.map(r => r.ID),
    };
  });

  // 篩選面板資料（篩選前計算）
  const facet = (fn) => list.reduce((m, r) => { fn(r).forEach(v => { if (v) m[v] = (m[v] || 0) + 1; }); return m; }, {});
  const areas = {};
  list.forEach(r => {
    if (!r.city || !r.area) return;
    const m = areas[r.city] || (areas[r.city] = {});
    m[r.area] = (m[r.area] || 0) + 1;
  });
  const facets = { cities: facet(r => [r.city]), types: facet(r => r.types), areas };

  if (p.city) list = list.filter(r => r.city === normCity_(p.city));
  if (p.area) list = list.filter(r => r.area === p.area);
  if (p.type) list = list.filter(r => r.types.indexOf(p.type) >= 0);
  if (p.q) {
    const q = String(p.q).toLowerCase();
    list = list.filter(r => [r.name, r.city, r.area, r.address, r.types.join(' '), r.dishes.join(' ')].join(' ').toLowerCase().indexOf(q) >= 0);
  }
  const sorters = {
    recent: (a, b) => cmp_(b.lastDate, a.lastDate),
    rating: (a, b) => (b.avgRating - a.avgRating) || (b.count - a.count),
    count: (a, b) => (b.count - a.count) || cmp_(b.lastDate, a.lastDate),
  };
  list.sort((a, b) => (a.unknown - b.unknown) || (sorters[p.sort] || sorters.recent)(a, b));
  return { restaurants: list, facets, totalFood: rows.length };
}

/** 單一餐廳的照片 */
function restaurantItems_(p) {
  const want = {};
  (p.itemIds || []).forEach(id => { want[id] = true; });
  const rows = activeRows_().filter(r => want[r.ID])
    .sort((a, b) => cmp_(b.Event_Date || b.Upload_Date, a.Event_Date || a.Upload_Date));
  return { items: rows.map(r => clean_(r, LIST_OMIT)) };
}

/** 整間餐廳改名／改縣市（合併 AI 辨識不一致的店名） */
/**
 * 設定餐廳小卡的封面：itemId 那張標記 Extra.rest_cover，同一家店其他照片取消標記。
 * 只改有變動的列；回傳更新後的資料，讓手機直接套用。
 */
function restaurantSetCover_(p) {
  const coverId = String(p.itemId || '');
  const ids = (p.itemIds || []).map(String);
  if (!coverId || ids.indexOf(coverId) < 0) throw apiError_('BAD_REQUEST', '這張照片不屬於這家店');
  return withLock_(() => {
    const ts = now_();
    const items = [];
    ids.forEach(id => {
      const r = findRow_('Gallery', 'ID', id);
      if (!r || r.Category !== 'food') return;
      const want = id === coverId;
      if (want === !!(r.Extra && r.Extra.rest_cover)) return;
      const extra = Object.assign({}, r.Extra || {});
      if (want) extra.rest_cover = '1'; else delete extra.rest_cover;
      const patch = { Extra: extra, Updated_At: ts, Version: r.Version + 1 };
      updateRow_('Gallery', r._row, patch);
      items.push(clean_(Object.assign({}, r, patch)));
    });
    return { updated: items.length, items };
  });
}

function restaurantRename_(p) {
  const name = String(p.name || '').trim();
  if (!name) throw apiError_('BAD_REQUEST', '請輸入店名');
  return withLock_(() => {
    const ts = now_();
    let n = 0;
    (p.itemIds || []).forEach(id => {
      const r = findRow_('Gallery', 'ID', id);
      if (!r || r.Category !== 'food') return;
      const extra = Object.assign({}, r.Extra || {}, { shop_name: name });
      const fs = Object.assign({}, r.Field_Status || {});
      delete fs['Extra.shop_name'];
      if (p.address !== undefined) {
        extra.address = String(p.address).trim().slice(0, 300);
        delete fs['Extra.address'];
        if (p.mapUrl) extra.map_url = String(p.mapUrl).slice(0, 500);
      }
      if (p.area !== undefined) extra.area = String(p.area).trim().slice(0, 30);
      const patch = { Extra: extra, Field_Status: fs, Updated_At: ts, Version: r.Version + 1 };
      if (p.city !== undefined) { patch.City = normCity_(p.city); delete fs.City; }
      const still = Object.keys(fs).some(k => fs[k] === 'unconfirmed');
      if (r.Status === 'pending_review' && !still) patch.Status = 'active';
      updateRow_('Gallery', r._row, patch);
      n++;
    });
    return { updated: n };
  });
}
