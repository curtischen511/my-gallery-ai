/**
 * 美食 → 餐廳小卡
 * 以 Extra.shop_name（＋縣市）把美食收藏整合成「餐廳」，即時由 Gallery 計算，不另存資料表，
 * 因此修改任何一張照片的店名／縣市後，小卡會自動更新。
 */

function normShop_(s) {
  return String(s || '').replace(/[\s　·•・\-－_]/g, '').replace(/[（(].*?[)）]/g, '').toLowerCase();
}

/** 「臺北市」「台北市」視為同一縣市 */
function normCity_(s) {
  return String(s || '').trim().replace(/臺/g, '台');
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
      key, name: name || '未辨識店家', unknown: !name, items: [], cities: {}, types: {}, dishes: {},
      address: '', mapUrl: '', country: '', ratings: [], favorite: false, unconfirmed: false, last: '',
    });
    g.items.push(r);
    if (r.City) g.cities[normCity_(r.City)] = (g.cities[normCity_(r.City)] || 0) + 1;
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
    const cover = byRating.find(r => r.Thumbnail_File_ID) || byRating[0];
    return {
      key: g.key, name: g.name, unknown: g.unknown,
      city: top(g.cities)[0] || '', country: g.country,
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
  const facets = { cities: facet(r => [r.city]), types: facet(r => r.types) };

  if (p.city) list = list.filter(r => r.city === normCity_(p.city));
  if (p.type) list = list.filter(r => r.types.indexOf(p.type) >= 0);
  if (p.q) {
    const q = String(p.q).toLowerCase();
    list = list.filter(r => [r.name, r.city, r.address, r.types.join(' '), r.dishes.join(' ')].join(' ').toLowerCase().indexOf(q) >= 0);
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
      const patch = { Extra: extra, Field_Status: fs, Updated_At: ts, Version: r.Version + 1 };
      if (p.city !== undefined) { patch.City = String(p.city).trim(); delete fs.City; }
      const still = Object.keys(fs).some(k => fs[k] === 'unconfirmed');
      if (r.Status === 'pending_review' && !still) patch.Status = 'active';
      updateRow_('Gallery', r._row, patch);
      n++;
    });
    return { updated: n };
  });
}
