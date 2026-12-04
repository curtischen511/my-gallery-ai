// V1.0-a 後端整合測試：對實際部署的 Apps Script API 呼叫，驗證 Drive / Sheets 真的寫入。
// 用法：node tests/api-test.mjs <EXEC_URL> <DEV_KEY> <原圖.jpg> <縮圖.jpg>
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';

const [URL_, DEV_KEY, ORIG, THUMB] = process.argv.slice(2);
let pass = 0, fail = 0;
const ok = (cond, name, info = '') => {
  if (cond) { pass++; console.log('  ✓', name, info); }
  else { fail++; console.log('  ✗', name, info); }
};

async function api(action, payload = {}, extra = {}) {
  const res = await fetch(URL_, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, devKey: DEV_KEY, payload, ...extra }),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new Error(action + ' 非 JSON 回應：' + text.slice(0, 200)); }
}
const must = r => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.data; };

const file = readFileSync(ORIG);
const thumb = readFileSync(THUMB);
const hash = createHash('sha256').update(file).digest('hex');
const CHUNK = 512 * 1024; // 測試用較小分塊，以驗證多塊與續傳

console.log('1. 驗證');
let r = await api('home', {}, { devKey: 'wrong' });
ok(!r.ok && r.error.code === 'UNAUTHORIZED', '錯誤金鑰被拒絕', r.error?.code);
r = await api('home', {}, { devKey: undefined, token: 'fake-token' });
ok(!r.ok && r.error.code === 'UNAUTHORIZED', '偽造 token 被拒絕', r.error?.code);

console.log('2. 初始化與首頁');
const home0 = must(await api('home'));
ok(home0.categories.length === 6, '六大分類存在', home0.categories.map(c => c.name).join('、'));
const settings = must(await api('settings.get'));
ok(!!settings.dbUrl, '取得 DB 網址', settings.dbUrl);

// 若先前測試留下同一檔案（標題為「測試美食」），先移到回收筒，確保測試可重跑
const prev = must(await api('list', { q: '測試美食', limit: 50 }));
for (const it of prev.items.filter(i => i.Title === '測試美食')) {
  must(await api('delete', { id: it.ID, confirm: true }));
}

console.log('3. 分塊上傳＋中斷續傳');
const uploadId = 'T' + randomUUID().replace(/-/g, '');
const begin = must(await api('upload.begin', {
  uploadId, category: 'food', fileName: basename(ORIG), mimeType: 'image/jpeg', size: file.length, hash, device: 'api-test',
}));
ok(begin.status === 'new', 'begin 建立工作階段', begin.itemId);

// 只傳前兩塊，模擬斷線
let off = 0;
for (let i = 0; i < 2; i++) {
  const d = must(await api('upload.chunk', { uploadId, offset: off, data: file.subarray(off, off + CHUNK).toString('base64') }));
  off = d.offset;
}
ok(off === 2 * CHUNK, '前兩塊已傳', `offset=${off}`);

const st = must(await api('upload.status', { uploadId }));
ok(st.status === 'resumable' && st.offset === off, '斷線後查詢進度正確', JSON.stringify(st));

// 重新 begin（模擬 App 重開）應回傳續傳點，而非新工作階段
const again = must(await api('upload.begin', {
  uploadId, category: 'food', fileName: basename(ORIG), mimeType: 'image/jpeg', size: file.length, hash,
}));
ok(again.status === 'resumable' && again.offset === off, '重開 App 後從斷點續傳', JSON.stringify(again));

off = again.offset;
let done = false, fileId;
while (!done) {
  const d = must(await api('upload.chunk', { uploadId, offset: off, data: file.subarray(off, off + CHUNK).toString('base64') }));
  done = d.done; off = d.offset; fileId = d.fileId;
}
ok(!!fileId, '原檔上傳完成', fileId);

const fin = must(await api('upload.finish', {
  uploadId, thumbData: thumb.toString('base64'), thumbMime: 'image/jpeg',
  meta: { title: '測試美食', eventDate: '2026-03-15', city: '新竹市', country: '台灣', rating: 3, tags: ['測試', '拉麵'],
    width: 1920, height: 1080, extra: { shop_name: '測試拉麵店', price: 280, bogus: 'x' } },
}));
const item = fin.item;
ok(item.ID === begin.itemId && item.Original_File_ID === fileId, 'Gallery 寫入成功', item.ID);
ok(item.Extra.shop_name === '測試拉麵店' && !('bogus' in item.Extra), 'Extra 只保留 schema 欄位');

console.log('4. 冪等與去重');
const fin2 = must(await api('upload.finish', { uploadId, meta: { title: 'x' } }));
ok(fin2.alreadyRegistered && fin2.item.ID === item.ID, '重複 finish 不產生第二筆');
const dupId = 'T' + randomUUID().replace(/-/g, '');
const dup = must(await api('upload.begin', {
  uploadId: dupId, category: 'food', fileName: 'copy.jpg', mimeType: 'image/jpeg', size: file.length, hash,
}));
ok(dup.status === 'duplicate' && dup.itemId === item.ID, '相同檔案偵測為重複');

console.log('5. 縮圖與原圖');
const th = must(await api('thumbs', { ids: [item.ID] }));
ok(th.thumbs[item.ID] && Buffer.from(th.thumbs[item.ID].data, 'base64').equals(thumb), '縮圖內容正確');
const orig = must(await api('original', { id: item.ID }));
ok(Buffer.from(orig.data, 'base64').equals(file), '原圖逐位元組一致（未被覆蓋）', `${file.length} bytes`);

console.log('6. 編輯與重新讀取');
const up = must(await api('update', { id: item.ID, version: item.Version, fields: { Rating: 5, Is_Favorite: true } }));
ok(up.Rating === 5 && up.Version === 2, '更新星級');
const got = must(await api('get', { id: item.ID }));
ok(got.Rating === 5 && got.Is_Favorite === true, '重新讀取星級與最愛正確');
ok(got.Event_Date === '2026-03-15' && /^\d{4}-\d\d-\d\dT/.test(got.Upload_Date), '日期以文字格式保存（未被 Sheets 轉型）',
  `${got.Event_Date} / ${got.Upload_Date}`);
const conflict = await api('update', { id: item.ID, version: 1, fields: { Rating: 1 } });
ok(!conflict.ok && conflict.error.code === 'CONFLICT', '舊版本修改被擋下（防覆蓋）');

console.log('7. 篩選');
const f1 = must(await api('list', { category: 'food', city: '新竹市', ratingMin: 5, eventFrom: '2026-01-01', eventTo: '2026-12-31' }));
ok(f1.items.some(i => i.ID === item.ID), '美食＋新竹＋五星＋2026 找得到', `total=${f1.total}`);
const f2 = must(await api('list', { category: 'food', eventFrom: '2025-01-01', eventTo: '2025-12-31' }));
ok(!f2.items.some(i => i.ID === item.ID), '2025 年篩選排除此筆');
const f3 = must(await api('list', { q: '拉麵店' }));
ok(f3.items.some(i => i.ID === item.ID), '關鍵字搜尋 Extra 欄位');
const fav = must(await api('list', { favorite: true }));
ok(fav.items.some(i => i.ID === item.ID), '我的最愛篩選');

console.log('8. 刪除與還原');
const noConfirm = await api('delete', { id: item.ID });
ok(!noConfirm.ok && noConfirm.error.code === 'CONFIRM_REQUIRED', '未確認不能刪除');
must(await api('delete', { id: item.ID, confirm: true }));
const afterDel = must(await api('list', { category: 'food' }));
ok(!afterDel.items.some(i => i.ID === item.ID), '刪除後不出現在圖庫');
const tr = must(await api('trash'));
ok(tr.items.some(i => i.ID === item.ID), '出現在回收筒');
const rs = must(await api('restore', { id: item.ID }));
ok(rs.Status === 'active', '還原成功');
const orig2 = must(await api('original', { id: item.ID }));
ok(Buffer.from(orig2.data, 'base64').equals(file), '還原後原檔完整');

console.log('9. 備份');
const bk = must(await api('backup.create'));
ok(!!bk.id, '手動備份', bk.name);
const bl = must(await api('backup.list'));
ok(bl.backups.some(b => b.id === bk.id), '備份清單包含新備份');

console.log('10. 首頁統計');
const home1 = must(await api('home'));
const food = home1.categories.find(c => c.id === 'food');
ok(food.count >= 1 && food.coverItemId, '美食分類數量與封面', `count=${food.count}`);

console.log(`\n結果：${pass} 通過，${fail} 失敗`);
console.log('測試項目 ID：', item.ID);
process.exit(fail ? 1 : 0);
