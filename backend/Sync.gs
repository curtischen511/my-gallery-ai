/**
 * V2.0-A 增量同步（唯讀，不修改任何資料）
 *
 * 前端在手機保存一份 Gallery 鏡像，之後只取變更：
 *   payload: { since?: Updated_At 字串, offset?: number, limit?: number }
 *   - 沒有 since：完整下載（只含使用中與待確認的收藏）
 *   - 有 since：Updated_At > since 的所有列，包含 deleted / purged（前端據此移除）
 * 回應：{ items, total, offset, groups, categories, serverTime, dataEpoch }
 *
 * dataEpoch：備份還原後換成新值。前端發現與本機不同時整份重新下載（還原會讓 Updated_At 倒退，增量同步會漏）。
 */

const SYNC_MAX = 1000;

function sync_(p) {
  p = p || {};
  const since = String(p.since || '');
  const offset = Math.max(0, Number(p.offset) || 0);
  const limit = Math.min(SYNC_MAX, Math.max(1, Number(p.limit) || 500));

  let rows = readTable_('Gallery').rows;
  if (since) rows = rows.filter(r => cmp_(r.Updated_At || r.Created_At, since) > 0);
  else rows = rows.filter(r => r.Status === 'active' || r.Status === 'pending_review');
  // 固定排序，分頁時不會漏或重複
  rows.sort((a, b) => cmp_(a.Updated_At || a.Created_At, b.Updated_At || b.Created_At) || cmp_(a.ID, b.ID));

  return {
    items: rows.slice(offset, offset + limit).map(r => clean_(r, LIST_OMIT)),
    total: rows.length,
    offset,
    // 組合與分類都是小表：每次完整附上（改組名、改封面不會改到 Gallery 列）
    groups: readTable_('Groups').rows.map(g => ({
      ID: g.ID, Title: g.Title, Category: g.Category, Cover_Item_ID: g.Cover_Item_ID || '', Updated_At: g.Updated_At,
    })),
    categories: readTable_('Categories').rows.sort((a, b) => a.Sort - b.Sort).map(c => ({
      id: c.ID, name: c.Name, sort: c.Sort, schema: c.Field_Schema || [], coverItemId: c.Cover_Item_ID || '',
    })),
    serverTime: now_(),
    dataEpoch: String(getSetting_('data_epoch', '1')),
  };
}

/**
 * 備份還原後呼叫：讓所有裝置整份重新同步。
 * 用不會重複的值（而非 +1）：還原也會覆寫 Settings 表，計數器可能退回到手機上已有的數字。
 */
function bumpDataEpoch_() {
  setSetting_('data_epoch', Utilities.formatDate(new Date(), APP.TZ, 'yyyyMMddHHmmss') + '-' + Utilities.getUuid().slice(0, 6));
}
