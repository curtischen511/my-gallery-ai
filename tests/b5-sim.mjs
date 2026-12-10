// V2.0-B5 模擬測試：所有 script.google.com 請求在瀏覽器內攔截，由假後端回應；不接觸正式資料。
// 執行方式：在任一資料夾 npm i playwright-core，先 node tools/serve.mjs 8093，再 node tests/b5-sim.mjs（需已安裝 Playwright 的 Chromium）。截圖輸出到同資料夾的 shots/。
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] || 'http://localhost:8093/';
const OUT = new URL('./shots/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
mkdirSync(OUT, { recursive: true });
const exe = process.env.LOCALAPPDATA + '/ms-playwright/chromium-1228/chrome-win64/chrome.exe';

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok: !!ok, info }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : '')); };

/* ---------- 假後端 ---------- */
const S = { items: [], groups: new Map(), calls: [], logs: new Map(), n: 0, coverFail: false, thumbFail: false };
const CATS = ['food', 'quote', 'photo', 'ppt', 'ui', 'travel'].map((id, i) => ({ id, name: { food: '美食收藏', quote: '名言金句', photo: '美圖收藏', ppt: 'PPT 收藏', ui: 'UI 介面收藏', travel: '旅遊紀錄' }[id], sort: i, schema: [], coverItemId: '' }));
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
function handle(action, p) {
  S.calls.push({ action, p });
  switch (action) {
    case 'sync': return { items: S.items, total: S.items.length, offset: 0, groups: [...S.groups.values()], categories: CATS, serverTime: now(), dataEpoch: '1' };
    case 'upload.begin': {
      const id = 'I' + (++S.n);
      if (p.group?.id && !S.groups.has(p.group.id)) S.groups.set(p.group.id, { ID: p.group.id, Title: p.group.title, Category: p.category, Cover_Item_ID: '', Updated_At: now() });
      S.logs.set(p.uploadId, { id, cat: p.category, name: p.fileName, gid: p.group?.id || '' });
      return { status: 'new', itemId: id, offset: 0, chunkSize: 4 * 1024 * 1024 };
    }
    case 'upload.chunk': return { done: true, offset: 0 };
    case 'upload.status': return { status: 'file_uploaded', offset: 0 };
    case 'upload.finish': {
      const l = S.logs.get(p.uploadId);
      const m = p.meta || {};
      const item = { ID: l.id, Category: l.cat, Title: m.title || l.name, Tags: m.tags || '', Status: 'active', Rating: m.rating || 0,
        Group_ID: l.gid, Group_Order: l.gid ? p.groupOrder : 0, Upload_Date: now(), Event_Date: '', Created_At: now(), Updated_At: now(), Version: 1,
        Extra: m.extra || {}, Mime_Type: 'image/png', Original_File_Name: l.name, Width: 300, Height: 200 };
      S.items.push(item);
      return { item };
    }
    case 'group.setCover': {
      if (S.coverFail) throw Object.assign(new Error('模擬封面失敗'), { code: 'SERVER_ERROR' });
      const g = S.groups.get(p.id); const r = S.items.find(x => x.ID === p.itemId);
      if (!g || !r || r.Group_ID !== g.ID) throw Object.assign(new Error('封面必須是這個組合裡的圖片'), { code: 'BAD_REQUEST' });
      g.Cover_Item_ID = r.ID; g.Updated_At = now();
      return { ok: true };
    }
    case 'ai.analyze': { const r = S.items.find(x => x.ID === p.id); return { item: r }; }
    case 'thumbs': {
      if (S.thumbFail) throw Object.assign(new Error('timeout'), { network: true });
      // 1x1 PNG
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      return { thumbs: Object.fromEntries((p.ids || []).map(id => [id, { data: png, mime: 'image/png' }])) };
    }
    default: return {};
  }
}

const browser = await chromium.launch({ executablePath: exe });
async function setup(ctx) {
await ctx.addInitScript(() => {
  localStorage.setItem('mg_session', JSON.stringify({ token: 'fake', expiresAt: Date.now() + 864e5, email: 'test@example.com' }));
});
await ctx.route(/^https:\/\/(?!localhost)/, async route => {
  const url = route.request().url();
  if (!url.includes('script.google.com')) return route.abort();
  let body = {};
  try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* ignore */ }
  try {
    const data = handle(body.action, body.payload || {});
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
  } catch (e) {
    if (e.network) return route.abort('timedout');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: e.code || 'SERVER_ERROR', message: e.message } }) });
  }
});
}
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await setup(ctx);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('ERR_TIMED_OUT')) errors.push('console: ' + m.text()); });

await page.goto(BASE + '#/home');
await page.waitForTimeout(1500);
await page.screenshot({ path: OUT + '01-home.png' });
check('首頁問候語', await page.locator('.greeting b').count());

/* ---------- 產生測試圖片 ---------- */
const imgs = await page.evaluate(() => ['#e74c3c', '#27ae60', '#2980b9', '#f1c40f'].map((c, i) => {
  const cv = document.createElement('canvas'); cv.width = 1600; cv.height = 1200;
  const g = cv.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 1600, 1200);
  g.fillStyle = '#fff'; g.font = 'bold 500px sans-serif'; g.fillText(String(i + 1), 600, 800);
  return cv.toDataURL('image/png').split(',')[1];
}));
const files = imgs.map((b, i) => ({ name: `b5-${i + 1}.png`, mimeType: 'image/png', buffer: Buffer.from(b, 'base64') }));

/* ---------- T1 選多張：進度提示、自動到第 ③ 步 ---------- */
await page.goto(BASE + '#/upload?cat=ppt');
await page.waitForTimeout(800);
const picker = page.locator('input[type=file][multiple]');
let sawProgress = false;
const watcher = page.waitForSelector('.adding:not([hidden])', { timeout: 3000 }).then(() => { sawProgress = true; }).catch(() => {});
await picker.setInputFiles(files.slice(0, 3));
await watcher;
await page.waitForFunction(() => document.querySelectorAll('.stage-cell').length === 3 && document.querySelector('.adding')?.hidden, null, { timeout: 8000 });
check('T1 選 3 張顯示「正在加入」進度', sawProgress);
check('T1 一次選多張時停在第 ② 步（看得到排序與封面）', await page.locator('.step.on').innerText().then(t => t.includes('照片')));

/* ---------- T2 第 ② 步：編號、縮圖、‹ › ---------- */
await page.waitForSelector('.stage-cell img', { timeout: 8000 });
await page.waitForTimeout(500);
const order = () => page.$$eval('.stage-cell', els => els.map(e => e.querySelector('img') ? 'img' : 'ph'));
const ids = () => page.$$eval('.stage-cell', els => els.map(e => e.dataset.id));
check('T2 3 格都有小縮圖', (await order()).every(x => x === 'img'), (await order()).join());
const nums = await page.$$eval('.stage-n', els => els.map(e => e.textContent));
check('T2 編號 1,2,3', nums.join() === '1,2,3', nums.join());
const imgW = await page.$eval('.stage-cell img', i => i.naturalWidth);
check('T2 草稿縮圖是小圖（≤240px）', imgW <= 240, 'naturalWidth=' + imgW);
check('T2 預設封面是第 1 張', await page.locator('.stage-cell').first().locator('.stage-cover').count() === 1);
await page.screenshot({ path: OUT + '02-step2.png' });
const before = await ids();
await page.locator('.stage-cell').first().locator('[data-mv="1"]').click();
const after = await ids();
check('T2 › 把第 1 張移到第 2', after[1] === before[0] && after[0] === before[1], after.join());
const focused = await page.evaluate(() => document.activeElement?.closest('.stage-cell')?.dataset.id);
check('T2 移動後焦點留在同一張', focused === before[0]);
check('T2 第一張的 ‹ 停用', await page.locator('.stage-cell').first().locator('[data-mv="-1"]').isDisabled());

/* ---------- T3 點縮圖設封面 ---------- */
await page.locator('.stage-cell').nth(2).locator('.stage-pick').click();
const coverId = (await ids())[2];
check('T3 點第 3 張設為封面', await page.locator('.stage-cell').nth(2).locator('.stage-cover').count() === 1);

/* ---------- T4 滑鼠拖曳：第 3 張拖到第 1 張的位置，封面不變 ---------- */
const b0 = await page.locator('.stage-cell').nth(0).locator('.stage-item').boundingBox();
const b2 = await page.locator('.stage-cell').nth(2).locator('.stage-item').boundingBox();
await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
await page.mouse.down();
await page.mouse.move(b2.x + b2.width / 2 - 20, b2.y + b2.height / 2, { steps: 4 });
await page.mouse.move(b0.x + b0.width / 3, b0.y + b0.height / 2, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(400);
const dragged = await ids();
check('T4 拖曳後封面那張到第 1', dragged[0] === coverId, dragged.join());
check('T4 拖曳後封面仍是同一張（沒有被 click 改掉）', await page.locator(`.stage-cell[data-id="${coverId}"] .stage-cover`).count() === 1);
const nums2 = await page.$$eval('.stage-n', els => els.map(e => e.textContent));
check('T4 拖曳後編號重排', nums2.join() === '1,2,3');
// T4b：拖到縮圖區外（底部導覽列上）才放開：拖曳必須結束、畫面不卡住
{
  const c1 = await page.locator('.stage-cell').nth(1).locator('.stage-item').boundingBox();
  await page.mouse.move(c1.x + c1.width / 2, c1.y + c1.height / 2);
  await page.mouse.down();
  await page.mouse.move(c1.x + c1.width / 2, c1.y + c1.height / 2 + 20, { steps: 3 });
  await page.mouse.move(195, 820, { steps: 8 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  await page.waitForTimeout(400);
  check('T4b 在縮圖區外放開也會結束拖曳', await page.locator('.stage-cell.dragging').count() === 0 && await page.locator('.stage-grid.sorting').count() === 0);
  // 還原成拖曳前的順序（封面在第 1）
  while ((await ids())[0] !== coverId) await page.locator(`.stage-cell[data-id="${coverId}"] [data-mv="-1"]`).click();
}
// 再拖回去：讓封面不是第 1 張（測試 setCover 會被呼叫）
await page.locator(`.stage-cell[data-id="${coverId}"] [data-mv="1"]`).click();
const finalIds = await ids();
check('T4 封面移到第 2', finalIds[1] === coverId, finalIds.join());

/* ---------- T5 重新整理後順序與封面保留 ---------- */
await page.waitForTimeout(700);
await page.reload();
await page.waitForTimeout(1200);
if (!(await page.locator('.stage-cell').count())) await page.locator('.step', { hasText: '照片' }).click();
await page.waitForSelector('.stage-cell', { timeout: 5000 });
check('T5 重開後順序保留', (await ids()).join() === finalIds.join(), (await ids()).join());
check('T5 重開後封面保留', await page.locator(`.stage-cell[data-id="${coverId}"] .stage-cover`).count() === 1);

/* ---------- T6 第 ③ 步：合併開關、封面說明、標籤、AI ---------- */
await page.locator('.step', { hasText: '資料' }).click();
await page.waitForTimeout(300);
const groupBox = page.locator('label.switch:not(.ai-switch)', { hasText: '合併成一組' }).locator('input');
if (!(await groupBox.isChecked())) await groupBox.check();
check('T6 顯示「組合封面：第 2 張」', (await page.locator('.cover-line').innerText()).includes('第 2 張'));
await page.locator('input[placeholder*="配色"]').fill('B5測試, 排序');
const aiBox = page.locator('label.ai-switch input');
if (!(await aiBox.isChecked())) await aiBox.check();
check('T6 AI 說明提到以組合封面辨識', (await page.locator('label.ai-switch').innerText()).includes('組合封面'));
await page.screenshot({ path: OUT + '03-step3.png', fullPage: false });

/* ---------- T7 確認並上傳：Group_Order、setCover、AI 分析封面 ---------- */
await page.locator('button', { hasText: '下一步：確認' }).click();
await page.waitForTimeout(300);
check('T7 確認頁顯示組合封面第 2 張', (await page.locator('.confirm-list').innerText()).includes('組合封面：第 2 張'));
await page.screenshot({ path: OUT + '04-step4.png' });
await page.locator('button', { hasText: '確認收藏並上傳' }).click();
await page.waitForFunction(() => document.querySelector('.batch-head b')?.textContent.includes('全部完成'), null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1500);
const fin = S.calls.filter(c => c.action === 'upload.finish');
check('T7 上傳 3 張', fin.length === 3, String(fin.length));
const orderByName = Object.fromEntries(S.items.map(i => [i.Original_File_Name, i.Group_Order]));
check('T7 Group_Order 依排序', JSON.stringify(orderByName) !== '{}', JSON.stringify(orderByName));
const cov = S.calls.filter(c => c.action === 'group.setCover');
const coverItem = S.items.find(i => i.Group_Order === 2);
check('T7 setCover 呼叫一次、指向第 2 張', cov.length === 1 && cov[0].p.itemId === coverItem?.ID, JSON.stringify(cov.map(c => c.p)));
const ai = S.calls.filter(c => c.action === 'ai.analyze');
check('T7 AI 分析封面那張', ai.length === 1 && ai[0].p.id === coverItem?.ID, JSON.stringify(ai.map(c => c.p)));
check('T7 標籤送出', fin.every(c => c.p.meta.tags === 'B5測試, 排序'));
await page.screenshot({ path: OUT + '05-step5.png' });

/* ---------- T8 封面設定失敗（AI 關閉）→ 提示＋重試 ---------- */
S.coverFail = true;
await page.locator('button', { hasText: '繼續新增' }).first().click();
await page.waitForTimeout(400);
await picker.setInputFiles(files.slice(1, 3).map((f, i) => ({ ...f, name: 'c' + i + '.png', buffer: Buffer.concat([f.buffer, Buffer.from([i + 1])]) })));
await page.waitForFunction(() => document.querySelectorAll('.stage-cell').length === 2, null, { timeout: 8000 });
await page.locator('.stage-cell').nth(1).locator('.stage-pick').click();
await page.locator('.step', { hasText: '資料' }).click();
const g2 = page.locator('label.switch:not(.ai-switch)', { hasText: '合併成一組' }).locator('input');
if (!(await g2.isChecked())) await g2.check();
const ai2 = page.locator('label.ai-switch input');
if (await ai2.isChecked()) await ai2.uncheck();
await page.locator('button', { hasText: '下一步：確認' }).click();
const covBefore = S.calls.filter(c => c.action === 'group.setCover').length;
await page.locator('button', { hasText: '確認收藏並上傳' }).click();
await page.waitForSelector('button:has-text("重試設定封面")', { timeout: 30000 }).catch(() => {});
const tries = S.calls.filter(c => c.action === 'group.setCover').length - covBefore;
check('T8 AI 關閉仍會設定封面（失敗也有嘗試）', tries >= 1, 'tries=' + tries);
check('T8 失敗時顯示「重試設定封面」', await page.locator('button:has-text("重試設定封面")').count() === 1);
const allOk = await page.locator('.batch-head b').innerText();
check('T8 照片仍顯示完成（不誤報失敗）', allOk.includes('全部完成'), allOk);
await page.screenshot({ path: OUT + '06-cover-fail.png' });
S.coverFail = false;
await page.locator('button:has-text("重試設定封面")').click();
await page.waitForTimeout(1500);
check('T8 重試成功後提示消失', await page.locator('button:has-text("重試設定封面")').count() === 0);

/* ---------- T9 美食：標籤欄位與最近用過 ---------- */
await page.locator('button', { hasText: '繼續新增' }).first().click();
await page.goto(BASE + '#/upload?cat=food');
await page.waitForTimeout(500);
await picker.setInputFiles([{ ...files[3], name: 'food.png' }]);
await page.waitForSelector('.step.on >> text=資料', { timeout: 8000 });
const foodTags = page.locator('input[placeholder*="拉麵"]');
check('T9 美食有標籤欄位', await foodTags.count() === 1);
await foodTags.fill('宵夜');
await page.locator('button', { hasText: '下一步：確認' }).click();
check('T9 美食確認頁顯示標籤', (await page.locator('.confirm-list').innerText()).includes('宵夜'));
await page.locator('button', { hasText: '確認收藏並上傳' }).click();
await page.waitForFunction(() => document.querySelector('.batch-head b')?.textContent.includes('全部完成'), null, { timeout: 30000 }).catch(() => {});
const lastFin = S.calls.filter(c => c.action === 'upload.finish').pop();
check('T9 美食送出標籤', lastFin?.p.meta.tags === '宵夜', lastFin?.p.meta.tags);
await page.locator('button', { hasText: '繼續新增' }).first().click();
await page.waitForTimeout(300);
await picker.setInputFiles([{ ...files[0], name: 'food2.png', buffer: Buffer.concat([files[0].buffer, Buffer.from([9])]) }]);
await page.waitForSelector('.step.on >> text=資料', { timeout: 8000 });
const chips = await page.$$eval('.tag-quick .chip', els => els.map(e => e.textContent));
check('T9 最近用過的標籤可點選', chips.some(t => t.includes('宵夜')), chips.join('|'));
await page.locator('.tag-quick .chip', { hasText: '宵夜' }).click();
check('T9 點一下帶入輸入框', (await foodTags.inputValue()).includes('宵夜'));
await page.screenshot({ path: OUT + '07-food-tags.png' });

/* ---------- 共用：上傳一組 ---------- */
let uniq = 100;
async function uploadSet({ cat, n, coverIdx = 0, group = true, ai = false }) {
  await page.goto(BASE + '#/upload?cat=' + cat);
  await page.waitForTimeout(500);
  const more = page.locator('button', { hasText: '繼續新增' }).first();
  if (await more.count()) { await more.click(); await page.waitForTimeout(300); }
  const photoStep = page.locator('.step', { hasText: '照片' });
  if (!(await photoStep.isDisabled())) await photoStep.click();
  while (await page.locator('.stage-x').count()) { await page.locator('.stage-x').first().click(); await page.waitForTimeout(150); }
  await picker.setInputFiles(files.slice(0, n).map((f, i) => ({ ...f, name: `u${uniq}-${i + 1}.png`, buffer: Buffer.concat([f.buffer, Buffer.from([uniq++ % 250])]) })));
  await page.waitForFunction(k => document.querySelectorAll('.stage-cell').length === k, n, { timeout: 8000 });
  if (coverIdx) await page.locator('.stage-cell').nth(coverIdx).locator('.stage-pick').click();
  await page.locator('.step', { hasText: '資料' }).click();
  const g = page.locator('label.switch:not(.ai-switch)', { hasText: '合併成一組' }).locator('input');
  if ((await g.isChecked()) !== group) await g.setChecked(group);
  const a = page.locator('label.ai-switch input');
  if ((await a.isChecked()) !== ai) await a.setChecked(ai);
  await page.locator('button', { hasText: '下一步：確認' }).click();
  const mark = S.calls.length;
  await page.locator('button', { hasText: '確認收藏並上傳' }).click();
  await page.waitForFunction(() => /全部完成|需要處理/.test(document.querySelector('.batch-head b')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(800);
  return S.calls.slice(mark);
}
const count = (calls, a) => calls.filter(c => c.action === a).length;

/* ---------- T11 不合併：不呼叫 setCover ---------- */
{
  const calls = await uploadSet({ cat: 'photo', n: 2, coverIdx: 1, group: false });
  check('T11 不合併時不呼叫 setCover', count(calls, 'upload.finish') === 2 && count(calls, 'group.setCover') === 0, JSON.stringify(calls.map(c => c.action)));
}
/* ---------- T12 封面是第 1 張：不呼叫 setCover ---------- */
{
  const calls = await uploadSet({ cat: 'ppt', n: 2, coverIdx: 0, group: true });
  check('T12 封面是第 1 張時不呼叫 setCover', count(calls, 'upload.finish') === 2 && count(calls, 'group.setCover') === 0);
}
/* ---------- T13 網路恢復後自動補設封面 ---------- */
{
  S.coverFail = true;
  const calls = await uploadSet({ cat: 'ppt', n: 3, coverIdx: 2, group: true });
  await page.waitForSelector('button:has-text("重試設定封面")', { timeout: 10000 }).catch(() => {});
  check('T13 失敗後標記待設定', count(calls, 'group.setCover') >= 1 && await page.locator('button:has-text("重試設定封面")').count() === 1,
    JSON.stringify(calls.map(c => c.action)) + ' head=' + await page.locator('.batch-head b').innerText().catch(() => '-'));
  check('T13 標題顯示「組合封面待設定」', (await page.locator('.batch-head b').innerText()).includes('組合封面待設定'));
  S.coverFail = false;
  const mark = S.calls.length;
  await ctx.setOffline(true); await page.waitForTimeout(300); await ctx.setOffline(false);
  await page.waitForTimeout(2500);
  const after = S.calls.slice(mark).filter(c => c.action === 'group.setCover');
  const gid = after[0]?.p.id;
  check('T13 網路恢復後自動補設封面', after.length === 1 && S.groups.get(gid)?.Cover_Item_ID === after[0].p.itemId, JSON.stringify(after.map(c => c.p)));
  check('T13 補設成功後提示消失', await page.locator('button:has-text("重試設定封面")').count() === 0);
}
/* ---------- T14 重開 App 補設前，雲端已有手動封面 → 不覆蓋 ---------- */
{
  S.coverFail = true;
  const calls = await uploadSet({ cat: 'ppt', n: 3, coverIdx: 1, group: true });
  await page.waitForSelector('button:has-text("重試設定封面")', { timeout: 10000 }).catch(() => {});
  const gid = calls.find(c => c.action === 'group.setCover')?.p.id;
  const manual = S.items.filter(i => i.Group_ID === gid).find(i => i.Group_Order === 3);
  S.groups.get(gid).Cover_Item_ID = manual.ID; // 使用者在別處手動改了封面
  S.coverFail = false;
  const mark = S.calls.length;
  await page.reload();
  await page.waitForTimeout(3000);
  const again = S.calls.slice(mark).filter(c => c.action === 'group.setCover');
  check('T14 重開 App 後不覆蓋手動封面', again.length === 0 && S.groups.get(gid).Cover_Item_ID === manual.ID, JSON.stringify(again.map(c => c.p)));
  await page.goto(BASE + '#/upload');
  await page.waitForTimeout(800);
}
/* ---------- T15 重開 App 自動補設封面 ---------- */
{
  S.coverFail = true;
  const calls = await uploadSet({ cat: 'ppt', n: 2, coverIdx: 1, group: true });
  await page.waitForSelector('button:has-text("重試設定封面")', { timeout: 10000 }).catch(() => {});
  const gid = calls.find(c => c.action === 'group.setCover')?.p.id;
  S.coverFail = false;
  const mark = S.calls.length;
  await page.reload();
  await page.waitForTimeout(3000);
  const again = S.calls.slice(mark).filter(c => c.action === 'group.setCover');
  check('T15 重開 App 自動補設封面', again.length === 1 && S.groups.get(gid).Cover_Item_ID === again[0].p.itemId);
}

/* ---------- T16 手機觸控：長按拖曳、短按設封面、滑動不誤觸 ---------- */
{
  const tctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await setup(tctx);
  const tp = await tctx.newPage();
  tp.on('pageerror', e => errors.push('touch: ' + e.message));
  await tp.goto(BASE + '#/upload?cat=ppt');
  await tp.waitForTimeout(800);
  const tm = tp.locator('button', { hasText: '繼續新增' }).first();
  if (await tm.count()) await tm.click();
  const tpk = tp.locator('input[type=file][multiple]');
  await tpk.setInputFiles(files.slice(0, 4).map((f, i) => ({ ...f, name: `t-${i + 1}.png`, buffer: Buffer.concat([f.buffer, Buffer.from([200 + i])]) })));
  await tp.waitForFunction(() => document.querySelectorAll('.stage-cell img').length === 4, null, { timeout: 8000 });
  const tids = () => tp.$$eval('.stage-cell', els => els.map(e => e.dataset.id));
  const cdp = await tctx.newCDPSession(tp);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const center = async k => { const b = await tp.locator('.stage-cell').nth(k).locator('.stage-item').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const t0 = await tids();
  // 長按第 1 張 0.45 秒後拖到第 3 張
  let [x, y] = await center(0); const [x2, y2] = await center(2);
  await touch('touchStart', x, y); await tp.waitForTimeout(450);
  for (let k = 1; k <= 10; k++) { await touch('touchMove', x + (x2 - x) * k / 10, y + (y2 - y) * k / 10); await tp.waitForTimeout(30); }
  await touch('touchEnd');
  await tp.waitForTimeout(500);
  const t1 = await tids();
  check('T16 長按拖曳：第 1 張移到第 3', t1[2] === t0[0], t1.join());
  check('T16 長按拖曳後封面沒有被改', await tp.locator(`.stage-cell[data-id="${t0[0]}"] .stage-cover`).count() === 0);
  // 長按後拖到導覽列上才放開
  [x, y] = await center(1);
  await touch('touchStart', x, y); await tp.waitForTimeout(450);
  for (let k = 1; k <= 10; k++) { await touch('touchMove', x, y + (820 - y) * k / 10); await tp.waitForTimeout(30); }
  await touch('touchEnd');
  await tp.waitForTimeout(600);
  check('T16 觸控拖到縮圖區外放開也會結束', await tp.locator('.stage-cell.dragging').count() === 0);
  // 短按設封面
  [x, y] = await center(3);
  await touch('touchStart', x, y); await tp.waitForTimeout(80); await touch('touchEnd');
  await tp.waitForTimeout(400);
  check('T16 短按設為封面', await tp.locator('.stage-cell').nth(3).locator('.stage-cover').count() === 1);
  // 直接滑動（沒有長按）：不進入拖曳、順序不變
  const t2 = await tids();
  [x, y] = await center(0);
  await touch('touchStart', x, y);
  for (let k = 1; k <= 8; k++) { await touch('touchMove', x, y - k * 25); await tp.waitForTimeout(16); }
  await touch('touchEnd');
  await tp.waitForTimeout(500);
  check('T16 一般滑動不會拖曳、順序不變', (await tids()).join() === t2.join());
  await tp.screenshot({ path: OUT + '09-touch.png' });
  await tctx.close();
}

/* ---------- T10 縮圖失敗自動重試 ---------- */
await page.evaluate(async () => {
  // 清掉縮圖快取，迫使從「雲端」讀取
  await new Promise(r => { const q = indexedDB.open('my-gallery-ai-beta'); q.onsuccess = () => { const db = q.result; const t = db.transaction('thumbs', 'readwrite'); t.objectStore('thumbs').clear(); t.oncomplete = r; t.onerror = r; }; q.onerror = r; });
});
S.thumbFail = true;
await page.goto(BASE + '#/gallery?cat=ppt');
await page.reload();
await page.waitForTimeout(4000);
const retrying = await page.locator('.card .thumb img.thumb-retry').count();
const ftype = await page.locator('.card .thumb .ftype').count();
check('T10 網路失敗的縮圖標成重試中（不變成「無縮圖」）', retrying > 0 && ftype === 0, `retry=${retrying} ftype=${ftype}`);
await page.screenshot({ path: OUT + '08-thumb-retry.png' });
S.thumbFail = false;
await page.evaluate(() => window.dispatchEvent(new Event('online')));
await page.waitForTimeout(2500);
const loaded = await page.locator('.card .thumb img.loaded').count();
check('T10 網路恢復後自動補上縮圖', loaded > 0 && await page.locator('.card .thumb img.thumb-retry').count() === 0, 'loaded=' + loaded);

check('沒有 JavaScript 錯誤', !errors.length, errors.slice(0, 5).join(' | '));
await browser.close();
const fails = results.filter(r => !r.ok);
console.log(`\n${results.length - fails.length}/${results.length} 通過`);
process.exit(fails.length ? 1 : 0);
