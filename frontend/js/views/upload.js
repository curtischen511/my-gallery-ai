import { h, svg, ICONS, CAT_EMOJI, toast, starInput, confirmDialog, sheet } from '../ui.js';
import { ACCEPT, CONFIG } from '../config.js';
import { store, ensureCategories, categoriesNow } from '../store.js';
import { enqueue, onQueueChange, retry, remove, clearDone, clearUnfinished, replaceFile, thumbBlob,
  queueItems, queueReady, inMemory, isSafe, resizeGroup, retryCovers } from '../uploader.js';
import { cityInput, shopHelper, areaInput, rememberCity, fill, tagPicker, rememberTags } from '../place.js';
import { exifDate } from '../media.js';
import { normShop, TW_CITIES } from '../geo.js';
import * as data from '../data.js';
import { draft, loadDraft, scheduleSave, saveNow, addDraftFile, removeDraftFile, dropDraftFiles, resetFields,
  discardDraft, readDraftFile, returnToDraft, coverOf, moveDraftFile, setDraftOrder } from '../draft.js';
import { openViewer, openEditor } from './viewer.js';

const LAST_CAT = 'mg_last_cat';
const GROUP_PREF = 'mg_group_';
const AI_PREF = 'mg_auto_ai_';
const STEP_NAMES = ['分類', '照片', '資料', '確認', '完成'];

/*
 * 上傳流程：① 選分類 → ② 選照片 → ③ 填資料 → ④ 確認後才開始上傳 → ⑤ 這一批的上傳進度與完成。
 * 草稿（已選的照片與填到一半的資料）存在手機的 IndexedDB（draft.js），關閉 App 再開仍可接續。
 */
const seen = new Map(); // 第 ⑤ 步：這一批曾出現的佇列項目（使用者按「清除已完成」後仍能顯示結果）

/* ---------- 送出：把草稿照片逐張安全地移進上傳佇列（V2.0-B4 修正 M2、M6） ----------
 * 規則：
 * 1. 每張照片的佇列資料與原檔都確實寫進 IndexedDB（isSafe）之後，才刪除該張草稿照片。
 * 2. 佇列只能放在記憶體（空間不足）時，草稿照片保留到該張上傳完成（held）。
 * 3. 加入失敗（寫不進手機、讀檔失敗）時，照片放回草稿，不會消失。
 * 4. 送出狀態存在 IndexedDB；App 中途關閉，重開後以 draftId 與佇列對帳，已加入的不會再送一次。
 */
const memFiles = new Map(); // draftId → File（本次開啟 App 期間；包含只在記憶體的草稿照片）
let submitRun = null;       // 同一時間只有一個送出流程（防止重複點擊、重複送出）
let heldWatch = null;

const notify = () => window.dispatchEvent(new CustomEvent('mg:draft-change'));

/** App 啟動（佇列載入完成）後呼叫：接續上次沒送完的一批，並開始追蹤只在記憶體的照片 */
// 佇列載入完成前，onQueueChange 會先給空清單：不可據此判定這一批已完成
let queueLoaded = false;
queueReady.then(() => { queueLoaded = true; notify(); }); // 載入完成後重畫一次（N3）

export async function resumeUploads() {
  await queueReady;
  await loadDraft();
  watchHeld();
  retryCovers().catch(() => {}); // 上次沒設定成功的組合封面（V2.0-B5）
  if (draft.submitting) await runSubmit();
}

function runSubmit() {
  if (submitRun) return submitRun;
  submitRun = (async () => {
    const s = draft.submitting;
    if (!s) return;
    s.held = s.held || [];
    // 重開 App 後：上次只在記憶體的照片若已不在記憶體，放回待加入（草稿照片還在）
    s.held = s.held.filter(id => {
      const it = queueItems().find(x => x.draftId === id && x.batchId === s.batchId);
      if (it && (it.state === 'done' || inMemory(it.uploadId))) return true;
      s.ids.push(id);
      return false;
    });
    const failed = [];
    while (s.ids.length) {
      const id = s.ids[0];
      const ex = queueItems().find(x => x.draftId === id && x.batchId === s.batchId);
      if (isSafe(ex)) { // 已在佇列（上次加入後、刪草稿前被中斷）：不再送一次
        memFiles.delete(id); await dropDraftFiles([id]); s.ids.shift(); await saveNow(); notify(); continue;
      }
      if (ex && inMemory(ex.uploadId) && !ex.lost) { s.ids.shift(); s.held.push(id); await saveNow(); continue; }
      if (ex) await remove(ex.uploadId); // 上次中斷留下的半套項目（原檔已不在），改用草稿照片重新加入
      const file = memFiles.get(id) || await readDraftFile(id);
      if (!file) { // 連草稿照片也不在（例如只在記憶體時 App 被關閉）
        s.ids.shift(); if (draft.batch?.id === s.batchId) draft.batch.missing = (draft.batch.missing || 0) + 1;
        await saveNow(); notify(); continue;
      }
      const [r] = await enqueue([file], s.category, s.meta,
        { ai: s.ai, group: s.group, groupOrder: s.order[id], groupSize: s.n, batchId: s.batchId, draftId: id,
          groupCover: !!s.group && s.coverId === id });
      s.ids.shift();
      if (r.persisted || r.it?.rejected) { memFiles.delete(id); await dropDraftFiles([id]); }
      else if (r.it && inMemory(r.it.uploadId) && !r.it.lost) s.held.push(id);
      else { if (r.it) await remove(r.it.uploadId); failed.push([id, file]); }
      await saveNow();
      notify();
    }
    if (failed.length) {
      // 整批都沒加入、且目前沒有新的草稿：回到第 ④ 步並還原原本填的資料，使用者不必重填
      const wholeBatch = failed.length === s.n && !draft.files.length && draft.batch?.id === s.batchId;
      failed.forEach(([id, file]) => { memFiles.delete(id); returnToDraft(id, file); });
      if (wholeBatch && s.form) {
        Object.assign(draft, { ...s.form, category: s.category, batch: null, step: 4 });
        toast('照片無法加入上傳（手機空間可能不足），尚未上傳任何一張；照片與資料都還在，可以稍後再試', 'err');
      } else {
        if (draft.batch?.id === s.batchId) draft.batch.returned = (draft.batch.returned || 0) + failed.length;
        toast(`${failed.length} 張照片無法加入上傳（手機空間可能不足），已放回草稿，照片沒有遺失`, 'err');
      }
    }
    // 組合中有照片沒加入：把這一組改成實際張數，否則「整組完成才 AI」永遠等不到（C 複審 N2）
    if (s.group) {
      const joined = queueItems().filter(x => x.group && x.group.id === s.group.id).length;
      if (joined && joined < s.n) await resizeGroup(s.group.id, joined);
    }
    if (!s.held.length) draft.submitting = null;
    await saveNow();
    notify();
  })().catch(e => { console.warn('送出失敗', e); toast('送出時發生錯誤：' + (e.message || e) + '。照片仍保留在手機上，重新開啟 App 會自動接續', 'err'); })
    .finally(() => { submitRun = null; });
  return submitRun;
}

/** 只在記憶體的照片：上傳完成（或使用者從佇列移除）後才刪除草稿照片 */
function watchHeld() {
  if (heldWatch) return;
  heldWatch = onQueueChange(items => {
    const s = draft.submitting;
    if (!s || !s.held?.length) return;
    const keep = [];
    for (const id of s.held) {
      const it = items.find(x => x.draftId === id && x.batchId === s.batchId);
      if (!it || it.state === 'done' || it.state === 'duplicate') { memFiles.delete(id); dropDraftFiles([id]); } else keep.push(id);
    }
    if (keep.length === s.held.length) return;
    s.held = keep;
    if (!keep.length && !s.ids.length && !submitRun) draft.submitting = null;
    saveNow().then(notify);
  });
}

/* ---------- 佇列縮圖網址：每張只建立一次，項目消失時釋放（修正 M8 記憶體累積） ---------- */
const thumbUrls = new Map(); // uploadId → objectURL
function qThumbSrc(it) {
  if (thumbUrls.has(it.uploadId)) return thumbUrls.get(it.uploadId);
  const tb = thumbBlob(it);
  if (!tb) return null;
  const u = URL.createObjectURL(tb);
  thumbUrls.set(it.uploadId, u);
  return u;
}
function pruneThumbUrls(items) {
  const live = new Set(items.map(i => i.uploadId));
  seen.forEach((_, k) => live.add(k));
  for (const [k, u] of thumbUrls) if (!live.has(k)) { URL.revokeObjectURL(u); thumbUrls.delete(k); }
}

const aiDefault = cat => {
  const v = localStorage.getItem(AI_PREF + cat) ?? localStorage.getItem('mg_auto_ai');
  return v === null ? cat === 'food' : v === '1';
};
const groupDefault = cat => {
  const v = localStorage.getItem(GROUP_PREF + cat);
  return v === null ? cat === 'ppt' : v === '1';
};

export async function renderUpload(view, query, ctx = {}) {
  await loadDraft(); // 本機 IndexedDB，不等網路
  const qCat = query.get('cat');
  const wantCam = query.get('camera') === '1';
  const wantPick = query.get('pick') === '1';
  const fresh = qCat || wantCam || wantPick;
  // 上一批已全部完成（D-D）、或從首頁／分類進來要新增時：完成畫面收起來，回到第 ② 步
  const batchBusy = () => draft.submitting && draft.submitting.batchId === draft.batch?.id;
  if (draft.step === 5 && (draft.batch?.doneAt || (fresh && !batchBusy()))) { draft.batch = null; draft.step = 2; seen.clear(); }
  if (qCat && qCat !== draft.category) { draft.category = qCat; draft.ai = null; draft.group = null; }
  if (qCat && draft.step < 2) draft.step = 2;
  if (!draft.category) draft.category = localStorage.getItem(LAST_CAT) || '';
  if (!draft.category) draft.step = 1;
  if (draft.step === 5 && !draft.batch) draft.step = 2;
  if (draft.step > 2 && draft.step < 5 && !draft.files.length) draft.step = 2;

  const scroller = document.getElementById('view');
  const steps = h('nav.steps', { 'aria-label': '上傳步驟' });
  const body = h('section.section.step-body');
  const catOf = (id = draft.category) => categoriesNow().find(c => c.id === id);
  const catLabel = (id = draft.category) => (CAT_EMOJI[id] || '') + ' ' + (catOf(id)?.name || id);
  const isFood = () => draft.category === 'food';
  const groupNow = () => (draft.group ?? groupDefault(draft.category)); // 第 ③ 步之前還沒決定時用預設
  const maxStep = () => (draft.step === 5 ? 5 : !draft.category ? 1 : !draft.files.length ? 2 : 4);
  const go = n => { draft.step = Math.min(n, maxStep()); render(); scroller?.scrollTo({ top: 0 }); scheduleSave(); };
  // 表單任何變更都自動存草稿（各欄位自己的事件先更新 draft.f，這裡再排程寫入）
  ['input', 'change', 'click'].forEach(ev => body.addEventListener(ev, () => { if (draft.step < 5) scheduleSave(); }));
  const flush = () => { if (document.visibilityState === 'hidden') saveNow(); };
  document.addEventListener('visibilitychange', flush);
  window.addEventListener('pagehide', saveNow);

  // 提示區（獨立於表單，更新時不會打斷正在輸入的欄位）
  const notices = h('div.upload-notices');
  function renderNotices() {
    const cur = draft.step;
    fill(notices,
      draft.saveFailed && cur < 5 ? h('div.notice.warn', '⚠️ 草稿沒有存進手機（空間可能不足）。現在關閉 App，已填的資料與照片會遺失。請先移除部分照片或清出手機空間，再按「儲存草稿」或「確認收藏並上傳」。') : null,
      draft.submitting?.held?.length && cur < 5 ? h('div.notice.warn', `⚠️ 上一批還有 ${draft.submitting.held.length} 張照片只在記憶體中上傳（手機空間不足），上傳完成前請不要關閉 App；完成前也無法送出下一批。`) : null,
      draft.volatile && cur > 1 && cur < 5 ? h('div.notice.warn', '⚠️ 手機空間不足：部分草稿照片只在記憶體中，關閉 App 會遺失，請盡快上傳。') : null,
      draft.missingOnLoad ? h('div.notice.warn', `⚠️ 有 ${draft.missingOnLoad} 張草稿照片在手機上找不到（可能在儲存前關閉了 App），請重新加入。`,
        h('button.link', { type: 'button', on: { click: () => { draft.missingOnLoad = 0; renderNotices(); } } }, '知道了')) : null);
  }
  const onDraftSave = () => renderNotices();
  window.addEventListener('mg:draft-save', onDraftSave);

  /* ---------- 選檔 ---------- */
  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const picker = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true });
  // 一次選很多張時（V2.0-B5 速度優化）：逐張處理並顯示「正在加入 3／20 張」，期間停用選圖按鈕；
  // 每張之間讓出主執行緒，畫面不會凍住；位元組只讀一次（以前讀兩次）
  let adding = null; // { done, total }
  const addingBox = h('div.adding', { role: 'status', 'aria-live': 'polite' });
  const paintAdding = () => {
    addingBox.hidden = !adding;
    if (!adding) return;
    fill(addingBox, h('div', h('b', `正在加入照片 ${adding.done}／${adding.total} 張…`), h('span.muted', '請稍候，不要關閉 App')),
      h('div.progress', h('i', { style: { width: Math.round(adding.done / adding.total * 100) + '%' } })));
    view.querySelectorAll('.dropzone button, .step-nav .btn.primary').forEach(b => { b.disabled = true; }); // 加入中不可按「下一步」
  };
  const yieldUI = () => new Promise(r => setTimeout(r, 0));
  const onFiles = async list => {
    list = [...(list || [])];
    if (!list.length || adding) return;
    const wasEmpty = !draft.files.length;
    let memOnly = false;
    adding = { done: 0, total: list.length };
    paintAdding();
    try {
      for (const file of list) {
        await yieldUI();
        if (file.size > CONFIG.MAX_FILE_SIZE) { toast(`${file.name} 超過 200MB，無法上傳`, 'err'); adding.done++; paintAdding(); continue; }
        try {
          // 立刻複製位元組：iOS 的暫存檔之後可能被清掉；同時存進草稿（關閉 App 後仍在）
          const buf = await file.arrayBuffer();
          const copy = new File([buf], file.name || 'photo.jpg', { type: file.type, lastModified: file.lastModified });
          if (await addDraftFile(copy, CONFIG.MAX_FILE_SIZE, buf) === 'memory') memOnly = true;
        } catch (e) { toast(`無法讀取 ${file.name}：${e.message}`, 'err'); }
        adding.done++;
        paintAdding();
      }
    } finally {
      adding = null;
      paintAdding();
    }
    if (memOnly) toast('手機空間不足：部分照片只暫存在記憶體，關閉 App 前請完成上傳', 'err');
    const firstImg = draft.files.find(x => x.isImg);
    if (firstImg && !draft.firstDate) draft.firstDate = await exifDate(firstImg.file).catch(() => '') || '';
    await saveNow();
    if (!view.isConnected) return;
    // 只選 1 張：直接到 ③ 填資料；一次選 2 張以上：停在 ②，讓使用者看到排序與組合封面（B 完成審查 🟠）
    if (wasEmpty && draft.files.length === 1) go(3); else render();
  };
  camInput.onchange = () => { onFiles(camInput.files); camInput.value = ''; };
  picker.onchange = () => { onFiles(picker.files); picker.value = ''; };

  // 草稿縮圖：小縮圖在背景產生（draft.js），產生好之前顯示圖示；產生好時只換掉這一張的圖，不重畫整頁
  const stageImg = (x, small) => {
    const ph = () => h('div.stage-ph', x.isImg && !x.thumbFailed ? '⏳' : x.isImg ? '🖼️' : '📄', small ? null : h('small', x.file.name));
    if (!x.url) { const p = ph(); p.dataset.thumbFor = x.id; return p; }
    const img = h('img', { src: x.url, alt: '', draggable: false });
    img.onerror = () => img.replaceWith(ph());
    return img;
  };
  const onDraftThumb = e => {
    const x = draft.files.find(f => f.id === e.detail);
    if (!x) return;
    view.querySelectorAll(`[data-thumb-for="${e.detail}"]`).forEach(el => el.replaceWith(stageImg(x, !el.querySelector('small'))));
  };
  window.addEventListener('mg:draft-thumb', onDraftThumb);

  // 螢幕閱讀器播報（排序、設封面後）
  const live = h('div.sr-only', { role: 'status', 'aria-live': 'polite' });
  const announce = msg => { live.textContent = ''; setTimeout(() => { live.textContent = msg; }, 50); };

  const multi = () => draft.files.length > 1;
  const coverBadge = id => (multi() && coverOf() === id ? h('span.stage-cover', '封面') : null);
  // 小縮圖（第 ③、④ 步）：封面不在前 8 張時，把封面那張放在最前面，確認時看得到（B 審查 R8）
  const stripThumbs = () => {
    const list = draft.files.slice(0, 8);
    const c = draft.files.find(x => x.id === coverOf());
    if (multi() && draft.group && c && !list.includes(c)) list.unshift(c);
    return list.map(x => h('div.stage-item', stageImg(x, true), draft.group ? coverBadge(x.id) : null));
  };
  const removeBtn = x => h('button.stage-x', { type: 'button', 'aria-label': `移除第 ${draft.files.indexOf(x) + 1} 張`,
    on: { click: async e => { e.currentTarget.disabled = true; await removeDraftFile(x.id); render(); saveNow(); } } }, '×');

  // 第 ② 步的一格：縮圖（點一下設封面、長按拖曳）＋下方 ‹ › 按鈕（拖曳的備援，也給螢幕閱讀器用）
  const stageCell = (x, i, n) => {
    const move = (dir) => h('button.stage-mv', {
      type: 'button', disabled: dir < 0 ? i === 0 : i === n - 1, 'data-mv': String(dir),
      'aria-label': `第 ${i + 1} 張往${dir < 0 ? '前' : '後'}移`,
      on: { click: () => {
        if (!moveDraftFile(x.id, i + dir)) return;
        render(); saveNow();
        announce(`已移到第 ${i + dir + 1} 張`);
        // 焦點留在同一張照片的按鈕上（到邊緣時改到另一顆）
        const cell = view.querySelector(`.stage-cell[data-id="${x.id}"]`);
        (cell?.querySelector(`[data-mv="${dir}"]:not(:disabled)`) || cell?.querySelector('.stage-mv:not(:disabled)'))?.focus();
      } } }, dir < 0 ? '‹' : '›');
    // 縮圖本身是一顆按鈕（點一下設封面），× 是旁邊的另一顆按鈕，不巢狀（B 完成審查）
    const pick = n > 1
      ? h('button.stage-pick', { type: 'button', 'aria-label': `第 ${i + 1} 張${coverOf() === x.id ? '（組合封面）' : '，點一下設為組合封面'}` },
        stageImg(x), h('span.stage-n', String(i + 1)), coverBadge(x.id))
      : stageImg(x);
    return h('div.stage-cell', { 'data-id': x.id },
      h('div.stage-item', pick, removeBtn(x)),
      n > 1 ? h('div.stage-ctl', move(-1), move(1)) : null);
  };
  const setCover = id => {
    if (coverOf() === id) return;
    draft.cover = id; render(); saveNow();
    view.querySelector(`.stage-cell[data-id="${id}"] .stage-pick`)?.focus();
    announce(`第 ${draft.files.findIndex(x => x.id === id) + 1} 張設為組合封面`);
  };

  /* 長按拖曳排序（手機長按 0.3 秒、滑鼠按住移動）
   * - 長按前手指移動超過 8px 視為捲動，取消拖曳（C 審查 #4、B 審查）
   * - 拖曳中以非 passive 的 touchmove 阻止頁面捲動；pointercancel 時放回原位；阻擋長按選單
   * - 拖到畫面上下緣自動捲動；拖曳期間暫停整頁重畫（C 審查 R7）
   * - 拖曳結束後抑制緊接著的 click，不會順便把那張設成封面
   * - 被拖的那格永遠不移出畫面（改移動其他格），pointer capture 與 touch 事件目標不會失效（C 完成審查 🟠）；
   *   放開／取消另在 window 監聽，手指在縮圖區外放開也能結束；縮圖區離開畫面時自動結束 */
  let sorting = null;       // 拖曳中的狀態
  let renderLater = false;  // 拖曳期間被要求重畫：結束後補畫
  let swallowClick = false;
  let endSort = () => {};   // 離開頁面時結束拖曳
  function enableSort(grid) {
    let press = null;
    const cells = () => [...grid.querySelectorAll('.stage-cell')];
    const renumber = () => cells().forEach((c, k) => { const b = c.querySelector('.stage-n'); if (b) b.textContent = String(k + 1); });
    const begin = () => {
      const p = press; if (!p) return;
      clearTimeout(p.timer);
      sorting = { cell: p.cell, pid: p.pid, start: cells().map(c => c.dataset.id), moved: false, x: p.x, y: p.y };
      p.cell.classList.add('dragging'); grid.classList.add('sorting');
      try { p.cell.setPointerCapture(p.pid); } catch { /* ignore */ }
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onCancel, true);
      navigator.vibrate?.(12);
      autoScroll();
    };
    const onUp = e => { if (sorting && e.pointerId === sorting.pid) finish(true); };
    const onCancel = e => { if (sorting && e.pointerId === sorting.pid) finish(false); };
    const finish = commit => {
      clearTimeout(press?.timer); press = null;
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      const st = sorting; if (!st) return;
      sorting = null;
      if (!grid.isConnected) return; // 已離開上傳頁
      st.cell.classList.remove('dragging'); grid.classList.remove('sorting');
      swallowClick = true; setTimeout(() => { swallowClick = false; }, 350);
      const ids = cells().map(c => c.dataset.id);
      if (commit && st.moved && ids.join() !== st.start.join()) { setDraftOrder(ids); saveNow(); }
      renderLater = false;
      render(); // 取消時以 draft.files（未改變）重畫，自然放回原位
    };
    endSort = () => finish(false);
    function autoScroll() {
      if (!sorting) return;
      if (!grid.isConnected) { finish(false); return; }
      const edge = 70, y = sorting.y, H = window.innerHeight;
      const dy = y < edge + 60 ? -10 : y > H - edge - 80 ? 10 : 0; // 頂部標題、底部導覽列也算邊緣
      if (dy && scroller) { scroller.scrollBy(0, dy); place(); }
      requestAnimationFrame(autoScroll);
    }
    function place() {
      const st = sorting; if (!st) return;
      const over = document.elementFromPoint(st.x, st.y)?.closest('.stage-cell');
      if (!over || over === st.cell || over.parentNode !== grid) return;
      const list = cells();
      const from = list.indexOf(st.cell), to = list.indexOf(over);
      // 不移動被拖的那格：把中間的格子搬到它的另一側（結果與把它插到目標位置相同）
      if (from < to) list.slice(from + 1, to + 1).forEach(c => grid.insertBefore(c, st.cell));
      else { const ref = st.cell.nextSibling; list.slice(to, from).forEach(c => grid.insertBefore(c, ref)); }
      st.moved = true;
      renumber();
    }
    grid.addEventListener('pointerdown', e => {
      if (sorting || draft.files.length < 2) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const cell = e.target.closest('.stage-cell');
      if (!cell || e.target.closest('.stage-x, .stage-mv')) return;
      press = { cell, pid: e.pointerId, x: e.clientX, y: e.clientY, mouse: e.pointerType === 'mouse' };
      if (!press.mouse) press.timer = setTimeout(begin, 300);
    });
    grid.addEventListener('pointermove', e => {
      if (sorting) { if (e.pointerId !== sorting.pid) return; sorting.x = e.clientX; sorting.y = e.clientY; place(); return; }
      if (!press || e.pointerId !== press.pid) return;
      const d = Math.hypot(e.clientX - press.x, e.clientY - press.y);
      if (press.mouse && d > 6) begin();
      else if (!press.mouse && d > 8) { clearTimeout(press.timer); press = null; } // 手指在滑動：交給頁面捲動
    });
    grid.addEventListener('pointerup', () => { if (!sorting) { clearTimeout(press?.timer); press = null; } });
    grid.addEventListener('pointercancel', () => { if (!sorting) { clearTimeout(press?.timer); press = null; } });
    grid.addEventListener('touchmove', e => { if (sorting) e.preventDefault(); }, { passive: false });
    grid.addEventListener('contextmenu', e => { if (press || sorting) e.preventDefault(); });
    grid.addEventListener('click', e => {
      const pick = e.target.closest('.stage-pick');
      if (!pick) return;
      if (swallowClick) { e.preventDefault(); return; }
      setCover(pick.closest('.stage-cell').dataset.id);
    });
  }
  const nav = (back, next) => h('div.step-nav', back || h('span'), next || h('span'));
  const backBtn = (label, n) => h('button.btn', { type: 'button', on: { click: () => go(n) } }, '← ' + label);
  const nextBtn = (label, onClick, disabled) => h('button.btn.primary', { type: 'button', disabled, on: { click: onClick } }, label);
  const field = (label, el, hint) => h('div.field', h('label', label), el, hint ? h('div.hint', hint) : null);

  /* ---------- ① 分類 ---------- */
  function step1() {
    return [
      h('h2.step-title', '要收藏到哪一類？'),
      h('div.cat-pick', { role: 'radiogroup', 'aria-label': '收藏分類' }, categoriesNow().map(c => h('button', {
        type: 'button', className: c.id === draft.category ? 'on' : '', 'aria-pressed': c.id === draft.category,
        on: { click: () => {
          if (c.id !== draft.category) { draft.ai = null; draft.group = null; }
          draft.category = c.id; localStorage.setItem(LAST_CAT, c.id); go(2);
        } },
      }, h('span.e', CAT_EMOJI[c.id]), c.name))),
    ];
  }

  /* ---------- ② 照片 ---------- */
  function step2() {
    const n = draft.files.length;
    const grid = h('div.stage-grid', draft.files.map((x, i) => stageCell(x, i, n)));
    enableSort(grid);
    queueMicrotask(paintAdding);
    const drop = h('div.dropzone',
      svg(ICONS.image), h('div', h('b', n ? '再加幾張？' : '拍照或選擇圖片')),
      h('div.muted', { style: { fontSize: '13px' } }, '支援 JPG、PNG、WEBP、PDF、PPT、PPTX，可一次選多張'),
      h('div.btns',
        h('button.btn.primary', { type: 'button', on: { click: () => camInput.click() } }, svg(ICONS.camera), '拍照'),
        h('button.btn', { type: 'button', on: { click: () => picker.click() } }, svg(ICONS.image), '從相簿／檔案選擇')));
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
    drop.addEventListener('drop', e => onFiles(e.dataTransfer.files));
    return [
      h('h2.step-title', `加入${catLabel()}的照片`),
      n ? h('div.muted.stage-help', n > 1
        ? [`已選 ${n} 張・`, h('b', '長按拖曳'), '或按 ‹ › 調整順序，',
          h('b', '點照片設為組合封面'), groupNow() ? '' : '（下一步打開「合併成一組」才會用到）']
        : `已選 ${n} 張（點 × 可移除）`) : null,
      n ? grid : null,
      addingBox,
      drop,
      nav(backBtn('換分類', 1), nextBtn(n ? `下一步：填資料（${n} 張）→` : '下一步 →', () => go(3), !n)),
    ];
  }

  /* ---------- ③ 資料 ---------- */
  function step3() {
    const f = draft.f;
    const n = draft.files.length;
    const bind = (el, key, ev = 'input') => { el.addEventListener(ev, () => { f[key] = el.value; }); return el; };
    const text = (key, placeholder, type = 'text') => bind(h('input', { type, value: f[key], placeholder }), key);
    const strip = h('div.stage-strip', stripThumbs(),
      h('button.link', { type: 'button', on: { click: () => go(2) } }, n > 8 ? `共 ${n} 張・修改` : '＋ 加／移除照片'));

    // 縣市（點按鈕）與區域（依縣市列出收藏過的）
    const city = cityInput(f.city);
    const area = areaInput(f.area, () => city.value);
    const country = text('country', '例：日本');
    const countryField = field('國家', country);
    const syncCountry = () => { countryField.hidden = !(city.value && !TW_CITIES.includes(city.value)); };
    // 換縣市：原本的區域屬於別的縣市，清掉
    city.addEventListener('change', () => { f.city = city.value; f.area = ''; area.value = ''; syncCountry(); });
    area.addEventListener('change', () => { f.area = area.value; });
    syncCountry();

    const date = text('date', '', 'date');
    const dateHint = draft.firstDate ? `留空：每張使用照片的拍攝日期（例：${draft.firstDate}）` : '留空：使用照片的拍攝日期';
    const rating = starInput(f.rating, v => { f.rating = v; });
    const fav = h('input', { type: 'checkbox', checked: f.favorite, on: { change: () => { f.favorite = fav.checked; } } });
    if (draft.ai === null) draft.ai = aiDefault(draft.category);
    if (n > 1 && draft.group === null) draft.group = groupDefault(draft.category); // AI 說明要先知道是否合併
    const ai = h('input', { type: 'checkbox', checked: draft.ai, on: { change: () => {
      draft.ai = ai.checked; localStorage.setItem(AI_PREF + draft.category, ai.checked ? '1' : '0');
    } } });
    const aiSwitch = h('label.switch.ai-switch',
      h('span', isFood() ? '✨ 不確定的交給 AI 辨識' : '✨ 上傳後讓 AI 分析', h('br'),
        h('small.muted', (isFood() ? '店名、菜色、類型、縣市沒填的話，AI 會從照片推測（標成「待確認」）。AI 也會補上幾個標籤（不會刪掉你填的）'
          : '照片會傳送給 Google Gemini 辨識標題、標籤與內容；你填的標籤會保留')
          + (n > 1 && draft.group ? '。合併成一組時，AI 以組合封面那張辨識' : ''))), ai);

    let groupBox = null;
    if (n > 1) {
      if (draft.group === null) draft.group = groupDefault(draft.category);
      const gName = text('groupName', '選填，例：2026 年度簡報');
      const coverNo = draft.files.findIndex(x => x.id === coverOf()) + 1;
      const coverLine = h('div.hint.cover-line', `組合封面：第 ${coverNo} 張・`,
        h('button.link', { type: 'button', on: { click: () => go(2) } }, '回第 ② 步更換'));
      gName.hidden = coverLine.hidden = !draft.group;
      const g = h('input', { type: 'checkbox', checked: draft.group, on: { change: () => {
        draft.group = g.checked; localStorage.setItem(GROUP_PREF + draft.category, g.checked ? '1' : '0');
        gName.hidden = coverLine.hidden = !g.checked;
        render(); // 縮圖列的「封面」標記、AI 說明跟著更新
      } } });
      const gNameField = field('組合名稱', gName);
      gNameField.hidden = !draft.group;
      g.addEventListener('change', () => { gNameField.hidden = !g.checked; });
      groupBox = h('div', h('label.switch', h('span', `📚 這 ${n} 張合併成一組`, h('br'),
        h('small.muted', '例如同一份簡報的多頁：圖庫顯示成一張卡、放在同一個 Drive 資料夾')), g), coverLine, gNameField);
    }

    // 標籤：輸入框＋最近用過／這個分類常用的標籤一點帶入（V2.0-B5）
    const tagsIn = text('tags', isFood() ? '以逗號或空白分隔，例：拉麵, 宵夜' : '以逗號或空白分隔，例：配色, 簡約');
    const tagsField = field('標籤', h('div', tagsIn, tagPicker(tagsIn, draft.category, v => { f.tags = v; scheduleSave(); })));

    const common = [
      field('日期', date, dateHint),
      field('喜好星級', rating),
      h('label.switch', h('span', '❤️ 加入我的最愛'), fav),
      groupBox,
      aiSwitch,
    ];

    if (!isFood()) {
      return [
        h('h2.step-title', '補充資料'), h('div.muted.step-sub', '全部選填，可以直接按「下一步」。'), strip,
        h('div.form',
          field('標題', text('title', n > 1 ? '留空則使用檔名（套用到每一張）' : '留空則使用檔名')),
          field('縣市', city), countryField,
          tagsField,
          ...common),
        nav(backBtn('上一步', 2), nextBtn('下一步：確認 →', () => go(4))),
      ];
    }

    // 美食：先找店（收藏過的店一點就帶入縣市、區域、地址）
    const shopIn = text('shop', '輸入店名搜尋，或輸入新的店名');
    const addr = text('address', '選填，可按「查地址」自動帶入');
    addr.addEventListener('input', () => { f.mapUrl = ''; });
    const applyPlace = p => {
      if (p.name) { shopIn.value = p.name; f.shop = p.name; }
      if (p.city) { city.value = p.city; f.city = city.value; area.refresh(); syncCountry(); }
      if (p.area) { area.value = p.area; f.area = p.area; }
      if (p.address) { addr.value = p.address; f.address = p.address; }
      f.mapUrl = p.mapUrl || '';
      if (p.country && !f.country) { f.country = p.country; country.value = p.country; }
      renderSugg();
    };
    const tools = shopHelper(shopIn, { getCity: () => city.value, onPick: applyPlace });
    shopIn.removeAttribute('list'); // 改用下方的清單，不用瀏覽器的下拉建議
    const sugg = h('div.place-results');
    const allShops = () => {
      try { return data.restaurants({}).restaurants.filter(r => !r.unknown).sort((a, b) => String(b.lastDate).localeCompare(String(a.lastDate))); }
      catch { return []; }
    };
    const renderSugg = () => {
      const q = normShop(shopIn.value);
      const all = allShops();
      const exact = q && all.find(r => normShop(r.name) === q);
      if (exact) {
        fill(sugg, h('div.hint.ok', `✓ 收藏過的店：${[exact.city, exact.area].filter(Boolean).join(' ') || '—'}・${exact.count} 張`));
        return;
      }
      const list = (q ? all.filter(r => normShop(r.name).includes(q)) : all).slice(0, q ? 6 : 4);
      fill(sugg, 
        !q && list.length ? h('div.hint', '最近收藏的店（點一下帶入）：') : null,
        ...list.map(r => h('button.place-opt', { type: 'button', on: { click: () => applyPlace({ ...r, mapUrl: r.mapUrl }) } },
          h('b', r.name), h('span', [r.city, r.area, `${r.count} 張`, r.lastDate].filter(Boolean).join(' · ')))),
        q ? h('div.hint', `＋ 新的店「${shopIn.value.trim()}」：在下方點選縣市即可`) : null);
    };
    shopIn.addEventListener('input', renderSugg);
    renderSugg();
    data.ready().then(() => { if (sugg.isConnected) renderSugg(); }).catch(() => {});

    return [
      h('h2.step-title', '這是哪家店？'), h('div.muted.step-sub', '都可以留空，交給 AI 從照片辨識。'), strip,
      h('div.form',
        field('店名', h('div', shopIn, sugg, tools)),
        field('縣市', city), countryField,
        field('區域', area),
        field('地址', addr),
        tagsField,
        ...common),
      nav(backBtn('上一步', 2), nextBtn('下一步：確認 →', () => go(4))),
    ];
  }

  /* ---------- ④ 確認 ---------- */
  function step4() {
    const f = draft.f;
    const n = draft.files.length;
    const rows = [
      ['分類', catLabel()],
      ['照片', `${n} 張` + (n > 1 && draft.group ? `，合併成一組${f.groupName ? `「${f.groupName}」` : ''}，組合封面：第 ${draft.files.findIndex(x => x.id === coverOf()) + 1} 張` : '')],
      isFood() ? ['店名', f.shop] : ['標題', f.title],
      ['縣市', [f.city, f.country && !TW_CITIES.includes(f.city) ? f.country : ''].filter(Boolean).join('，')],
      isFood() ? ['區域', f.area] : null,
      isFood() ? ['地址', f.address] : null,
      ['日期', f.date || '照片拍攝日期'],
      ['標籤', f.tags],
      ['星級', f.rating ? '★'.repeat(f.rating) : ''],
      ['我的最愛', f.favorite ? '是' : ''],
      ['AI 辨識', draft.ai ? '開啟' : '關閉'],
    ].filter(r => r && r[1]);
    const warn = isFood() && !f.shop && !draft.ai
      ? h('div.notice', '沒有填店名，也沒有開 AI 辨識：照片會先放在「未辨識店家」，之後可以在美食頁設定店名。') : null;
    return [
      h('h2.step-title', '確認收藏內容'),
      h('div.muted.step-sub', '按「確認收藏並上傳」之前，不會上傳任何照片。'),
      h('div.stage-strip', stripThumbs()),
      h('dl.confirm-list', rows.map(([k, v]) => [h('dt', k), h('dd', v)])),
      warn,
      nav(backBtn('修改資料', 3), nextBtn(`確認收藏並上傳 ${n} 張`, start)),
      h('button.btn.block.draft-save', { type: 'button', on: { click: saveDraft } }, '💾 儲存草稿，稍後再上傳'),
    ];
  }

  async function saveDraft() {
    const ok = await saveNow();
    if (!ok || draft.volatile) {
      // 失敗不可顯示「已儲存」：留在本頁，讓使用者直接上傳或減少照片
      toast(!ok ? '草稿沒有存進手機（空間可能不足）。請不要關閉 App，可以直接上傳或移除部分照片後再存' :
        '資料已儲存，但部分照片因手機空間不足只在記憶體，關閉 App 會遺失。建議直接上傳', 'err');
      renderNotices();
      return;
    }
    toast('草稿已儲存，下次打開 App 可以從首頁繼續');
    location.hash = '#/home';
  }

  async function start(e) {
    // 防止重複送出：同一時間只有一個送出狀態。上一批還在加入佇列、或還有只在記憶體的照片（held）時都不可再送，
    // 否則新的送出狀態會蓋掉上一批的追蹤，App 被關閉後那些照片就找不回來（C 複審 N1／B 複審 N5）
    const busy = draft.submitting;
    if (busy) {
      if (busy.ids.length || submitRun) return; // 連按：第一次已在處理，不顯示錯誤（N12）
      const stuck = queueItems().filter(x => x.batchId === busy.batchId && busy.held.includes(x.draftId) && x.state === 'error').length;
      toast(stuck
        ? `上一批有 ${stuck} 張照片上傳失敗（只在記憶體中）。請到下方「上傳進度」按「重試」或移除後，再送出這一批；草稿會保留。`
        : `上一批還有 ${busy.held.length} 張照片只在記憶體中上傳（手機空間不足）。為避免照片遺失，請等它們上傳完成再送出這一批；草稿會保留。`, 'err');
      return;
    }
    if (e?.currentTarget) e.currentTarget.disabled = true;
    const f = draft.f;
    const n = draft.files.length;
    if (!n) return;
    const category = draft.category;
    const food = isFood();
    const extra = {};
    if (food) {
      if (f.shop.trim()) extra.shop_name = f.shop.trim();
      if (f.address.trim()) extra.address = f.address.trim();
      if (f.area.trim()) extra.area = f.area.trim();
      if (f.mapUrl) extra.map_url = f.mapUrl;
    }
    const asGroup = n > 1 && !!draft.group;
    // D-B：只送出這個分類適用、且在確認頁看得到的欄位（換分類前填的資料留在草稿，不會被送出）
    const meta = {
      title: food ? '' : f.title.trim(), eventDate: f.date, city: f.city.trim(), country: f.country.trim(),
      tags: f.tags, rating: f.rating, favorite: f.favorite, extra,
    };
    const groupTitle = f.groupName.trim() || (food ? f.shop.trim() : f.title.trim());
    const batchId = 'B' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const entries = draft.files.slice();
    const ids = entries.map(x => x.id);
    const prev = { f: draft.f, group: draft.group, firstDate: draft.firstDate, cover: draft.cover, batch: draft.batch, submitting: draft.submitting, volatile: draft.volatile };
    const coverId = asGroup ? coverOf() : '';
    const coverOrder = asGroup ? ids.indexOf(coverId) + 1 : 0;

    draft.submitting = {
      batchId, category, meta, ai: !!draft.ai, n,
      group: asGroup ? { id: 'S' + crypto.randomUUID().replace(/-/g, '').slice(0, 16), title: groupTitle } : null,
      order: Object.fromEntries(ids.map((id, i) => [id, i + 1])), ids, held: [], coverId,
      form: { f: draft.f, group: draft.group, ai: draft.ai, firstDate: draft.firstDate, cover: draft.cover }, // 整批失敗時還原用
    };
    draft.batch = { id: batchId, category, n, group: asGroup, groupTitle: asGroup ? groupTitle : '', coverOrder };
    entries.forEach(x => memFiles.set(x.id, x.file));
    seen.clear();
    resetFields(5);
    // 先把「送出中」狀態寫進手機；寫不進去就不開始，照片留在草稿（避免中途關閉後重複送出）
    if (!await saveNow()) {
      Object.assign(draft, prev, { step: 4, files: [] });
      entries.forEach(x => { memFiles.delete(x.id); returnToDraft(x.id, x.file); });
      toast('無法儲存送出狀態（手機空間可能不足），尚未開始上傳，照片仍在草稿中', 'err');
      if (view.isConnected) render();
      return;
    }
    rememberCity(f.city);
    rememberTags(f.tags, category);
    localStorage.setItem(LAST_CAT, category);
    render();
    scroller?.scrollTo({ top: 0 });
    await runSubmit();
    if (view.isConnected) render();
  }

  /* ---------- ⑤ 這一批的進度與完成 ---------- */
  const batchBox = h('div.batch');
  let queueNow = queueItems(); // 第一次畫面就用已載入的佇列（不可先用空清單判定完成）
  function step5() {
    const b = draft.batch;
    return [
      h('h2.step-title', b.group ? `上傳組合${b.groupTitle ? `「${b.groupTitle}」` : ''}` : `上傳 ${b.n} 張到${catLabel(b.category)}`),
      batchBox,
    ];
  }
  function renderBatch() {
    const b = draft.batch;
    if (!b || draft.step !== 5) return;
    queueNow.filter(i => i.batchId === b.id).forEach(i => seen.set(i.uploadId, i));
    // 已從佇列移除的項目：只保留「已完成」的（使用者按了清除已完成）；被移除或重新加入的半套項目不再顯示
    const live = new Set(queueNow.map(i => i.uploadId));
    for (const [k, it] of seen) if (!live.has(k) && it.state !== 'done') seen.delete(k);
    const list = [...seen.values()].filter(i => i.batchId === b.id).sort((x, y) => x.createdAt - y.createdAt);
    const st = list.map(stageOf);
    const s = draft.submitting && draft.submitting.batchId === b.id ? draft.submitting : null;
    const adding = !!(s && (s.ids.length || submitRun)); // 還在把照片加入佇列
    const expected = Math.max(0, b.n - (b.returned || 0) - (b.missing || 0));
    const finishedN = st.filter(x => x.finished).length;
    const okItems = list.filter((it, i) => st[i].ok && it.item);
    const problems = st.filter(x => x.problem).length;
    // M5：完成與否只看「實際找得到的項目」；不再用總張數等待已被清除或移除的項目
    const allDone = queueLoaded && !adding && finishedN === list.length; // 佇列還沒從手機載入完成前不判定完成
    const total = adding ? Math.max(expected, list.length) : list.length;
    const pct = total ? Math.round(st.reduce((a, x) => a + x.weight, 0) / total * 100) : 100;
    if (allDone && !b.doneAt) { b.doneAt = Date.now(); saveNow(); }
    const heldN = list.filter(it => it.state !== 'done' && it.volatile && inMemory(it.uploadId)).length;

    const notSent = (b.returned || 0) + (b.missing || 0); // 放回草稿或找不到、沒有上傳的張數（B 複審 N4）
    const bad = problems + notSent;
    const headText = !queueLoaded ? '讀取中…'
      : !list.length && !adding ? (notSent ? `這一批沒有照片上傳成功（${notSent} 張沒有上傳）` : '這一批的上傳紀錄已從清單清除')
      : allDone ? (bad ? `完成 ${okItems.length} 張，${bad} 張需要處理`
        : `✓ 全部完成（${okItems.length} 張）` + (list.some(it => it.coverPending) ? '・組合封面待設定' : ''))
        : adding ? `正在加入上傳：${list.length}／${expected} 張` : `進行中：${finishedN}／${total} 張`;
    const head = h('div.batch-head',
      h('div', h('b', headText), h('span.muted', allDone ? '' : `${pct}%`)),
      list.length ? h('div.progress', h('i', { style: { width: (allDone && !bad ? 100 : pct) + '%' } })) : null);
    const rows = list.map((it, i) => batchRow(it, st[i]));
    if (adding) for (let k = list.length; k < expected; k++) rows.push(h('div.q-item', h('div.qthumb.qph', '⏳'), h('div.qtext', h('b', '正在準備…'))));
    // 組合封面（V2.0-B5）：封面那張沒上傳成功或設定失敗時，依原因說明並提供補救（B 審查 R4）
    let coverNote = null;
    if (b.group && b.coverOrder > 1 && queueLoaded && !adding) {
      const ci = list.find(it => it.groupCover);
      const fix = '可在圖庫開啟想要的照片，按「設為組合封面」。';
      if (!ci && allDone) coverNote = h('div.notice', `組合封面改用排序最前面的照片：你選的第 ${b.coverOrder} 張沒有上傳（放回草稿或找不到）。${fix}`);
      else if (ci && ci.state === 'duplicate') coverNote = h('div.notice', `組合封面改用排序最前面的照片：你選的那張已經收藏過，沒有再上傳。${fix}`);
      else if (ci && ci.state === 'error') coverNote = h('div.notice', `組合封面那張上傳失敗，重試成功後會自動設為封面。`);
      else if (ci && ci.coverSkipped) coverNote = h('div.notice', '組合封面已經在別處改過，保留你後來選的封面。');
      else if (ci && ci.coverPending) {
        coverNote = h('div.notice.warn', `組合封面還沒設定成功（${ci.coverError || '網路問題'}），照片都已收藏。`,
          h('button.btn.sm', { type: 'button', on: { click: async ev => {
            if (!navigator.onLine) { toast('目前沒有網路，連線後會自動重試設定封面', 'err'); return; }
            ev.currentTarget.disabled = true; await retryCovers({ manual: true, uploadId: ci.uploadId }); renderBatch();
            if (ci.coverPending) toast('組合封面仍無法設定，請稍後再試，或在圖庫開啟照片按「設為組合封面」', 'err');
          } } }, '重試設定封面'), ` 或${fix}`);
      }
    }
    const notes = [
      coverNote,
      heldN ? h('div.notice.warn', `⚠️ 手機空間不足：${heldN} 張照片只在記憶體中，上傳完成前請不要關閉 App。照片也仍保留在草稿裡。`) : null,
      b.returned ? h('div.notice.warn', `${b.returned} 張照片無法加入上傳，已放回草稿（照片沒有遺失），可以稍後再試。`) : null,
      b.missing ? h('div.notice.warn', `${b.missing} 張照片在手機上找不到（App 在儲存前被關閉），沒有上傳，請重新選擇。`) : null,
      !allDone ? h('div.hint', '可以切到別頁或繼續新增下一批，上傳會在背景繼續；斷網時會暫停，恢復後自動續傳。')
        : problems ? h('div.notice', '有照片需要處理：「待完成登記」表示圖片已在雲端但資料還沒登記，請按「重試」；若雲端已收到完整圖片，就不會重新上傳。') : null,
    ];

    const firstOk = okItems[0];
    const viewBtn = h('button.btn.primary', { type: 'button', disabled: !firstOk, on: { click: () => {
      if (okItems.length === 1 || b.group) openViewer(firstOk.item.ID);
      else location.hash = '#/gallery?cat=' + encodeURIComponent(b.category) + '&sort=newest';
    } } }, '查看收藏');
    const editBtn = h('button.btn', { type: 'button', disabled: !firstOk, on: { click: () => {
      openEditor(data.get(firstOk.item.ID) || firstOk.item);
    } } }, '編輯資料');
    const moreBtn = h('button.btn' + (allDone ? '' : '.block'), { type: 'button', on: { click: () => {
      draft.batch = null; seen.clear(); draft.step = draft.category ? 2 : 1; render(); saveNow(); scroller?.scrollTo({ top: 0 });
    } } }, allDone ? '繼續新增' : '＋ 繼續新增下一批');
    const actions = allDone ? h('div.batch-actions', viewBtn, editBtn, moreBtn) : moreBtn;
    fill(batchBox, head, h('div.list', rows), ...notes, actions);
  }

  function render() {
    if (sorting) { renderLater = true; return; } // 拖曳中不重畫（結束時會補畫）
    const cur = draft.step;
    const max = maxStep();
    steps.replaceChildren(...STEP_NAMES.map((name, i) => {
      const n = i + 1;
      return h('button', { type: 'button', className: 'step' + (n === cur ? ' on' : n < cur ? ' done' : ''),
        disabled: n > max || n === cur || cur === 5, 'aria-current': n === cur ? 'step' : null, on: { click: () => go(n) } },
      h('span.step-n', n < cur ? '✓' : String(n)), name);
    }));
    body.replaceChildren(...[[step1, step2, step3, step4, step5][cur - 1]()].flat(Infinity).filter(x => x != null && x !== false));
    renderNotices();
    if (cur === 5) renderBatch();
    renderQueue();
  }

  /* ---------- 其他上傳（之前的批次、舊版佇列） ---------- */
  const queueBox = h('div.list');
  const clearBadBtn = h('button.link', { on: { click: async () => {
    const ok = await confirmDialog('清除未完成的上傳？', '卡住、失敗、找不到原檔的項目都會移除（已上傳成功的不受影響），之後可以重新選擇圖片上傳。', { okText: '清除', danger: true });
    if (ok) clearUnfinished();
  } } }, '清除未完成');
  const queueHead = h('div.section-head', h('h2', '上傳進度'),
    h('div', { style: { display: 'flex', gap: '14px' } }, clearBadBtn,
      h('button.link', { on: { click: () => clearDone() } }, '清除已完成')));
  const queueSec = h('section.section', queueHead, queueBox);
  function renderQueue() {
    // 第 ⑤ 步已在上方顯示這一批，下方只列其他項目
    const cur = draft.step === 5 && draft.batch ? draft.batch.id : null;
    const others = queueNow.filter(i => !cur || i.batchId !== cur);
    queueSec.hidden = !others.length;
    clearBadBtn.hidden = !others.some(i => i.state !== 'done');
    queueBox.replaceChildren(...others.slice().reverse().map(qItem));
  }

  render();
  if (!store.categories.length) ensureCategories({ signal: ctx.signal }).then(() => { if (view.isConnected) render(); }).catch(() => {});

  view.append(steps, notices, body, camInput, picker, queueSec, live);

  const off = onQueueChange(items => {
    queueNow = items;
    pruneThumbUrls(items);
    renderBatch();
    renderQueue();
  });
  // 送出流程有進展（照片加入佇列、放回草稿）時更新畫面
  const onDraftChange = () => { if (draft.step === 5) renderBatch(); else render(); };
  window.addEventListener('mg:draft-change', onDraftChange);

  // M3：已有草稿時從首頁「拍照收藏」「選擇圖片」進來，每次詢問要加入舊草稿或開始新的一批
  const openInput = () => { try { (wantCam ? camInput : picker).click(); } catch { /* ignore */ } };
  if ((wantCam || wantPick) && draft.files.length && draft.step < 5) {
    const n = draft.files.length;
    let dlg;
    const choose = fn => () => { dlg.close(); fn(); };
    dlg = sheet('有未完成的草稿',
      h('p.muted', `目前的草稿：${catLabel()}・${n} 張照片${draft.f.shop ? `（${draft.f.shop}）` : draft.f.title ? `（${draft.f.title}）` : ''}。新${wantCam ? '拍' : '選'}的照片要怎麼處理？`),
      [
        h('button.btn.primary', { type: 'button', on: { click: choose(() => {
          draft.step = 2; render(); saveNow(); openInput(); // 回到 ② 讓使用者看到新照片加進哪一份草稿
        }) } }, '加入目前草稿'),
        h('button.btn.danger', { type: 'button', on: { click: choose(() => {
          // 捨棄的同步部分（清空畫面）先完成，再於同一個點擊中開啟相機（iOS 需要使用者手勢）
          const p = discardDraft();
          draft.step = draft.category ? 2 : 1;
          render();
          openInput();
          p.then(() => { toast(`已捨棄舊草稿（${n} 張）`); renderNotices(); });
        }) } }, `捨棄舊草稿（${n} 張，無法復原），開始新的`),
        h('button.btn', { type: 'button', on: { click: choose(() => {}) } }, '取消'),
      ]);
    dlg.el.classList.add('sheet-stack'); // 直向排列：手機窄螢幕不會擠掉按鈕，主要選項在最上面（B 複審 N3）
  } else if (wantCam) {
    // 從首頁「拍照收藏」進入：直接開啟相機（部分瀏覽器需使用者手勢，失敗時使用者可再點按鈕）
    setTimeout(openInput, 50);
  }
  // 快捷參數只用一次：之後返回或重新整理不再重複詢問／開相機（B 複審 N11）
  if (wantCam || wantPick || query.get('fix') === '1') history.replaceState(null, '', '#/upload');
  if (query.get('fix') === '1') {
    // 首頁「前往處理」：捲到需要處理的照片（B 複審 N1）
    setTimeout(() => {
      const target = [...view.querySelectorAll('.batch .q-item, .section .q-item')].find(x => x.querySelector('small.err')) || queueSec;
      if (!queueSec.hidden || target !== queueSec) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
  }
  return () => {
    off();
    document.removeEventListener('visibilitychange', flush);
    window.removeEventListener('pagehide', saveNow);
    window.removeEventListener('mg:draft-save', onDraftSave);
    window.removeEventListener('mg:draft-change', onDraftChange);
    window.removeEventListener('mg:draft-thumb', onDraftThumb);
    endSort();
    if (draft.step < 5) saveNow();
  };
}

/* ---------- 第 ⑤ 步：每張照片的階段 ---------- */
const TRACK = ['準備', '上傳', '登記', 'AI', '完成'];

/** 佇列項目 → 顯示階段。weight：佔整批進度的比例（0～1）；finished：不再自動變化 */
function stageOf(it) {
  const pct = Math.round((it.progress || 0) * 100);
  const aiPending = it.ai && it.state === 'done' && (!it.aiState || it.aiState === 'running');
  if (it.state === 'done') {
    if (aiPending) return { idx: 3, text: it.aiState === 'running' ? 'AI 分析中…' : '資料登記完成，等待整組上傳完再 AI 分析', weight: 0.95 };
    const aiNote = it.aiState === 'done' ? (it.item && it.item.Status === 'pending_review' ? '，AI 已整理（部分欄位待確認）' : '，AI 已整理')
      : it.aiState === 'failed' ? `（AI 分析失敗：${it.aiError || ''}，可之後在照片頁重試）` : '';
    return { idx: 5, text: '完成' + aiNote, cls: 'ok', weight: 1, finished: true, ok: true };
  }
  if (it.state === 'duplicate') return { idx: 1, text: it.error || '此檔案已收藏過', cls: 'err', weight: 1, finished: true, problem: true };
  if (it.unregistered) {
    return { idx: 2, text: it.error || '待完成登記', cls: 'err', weight: 0.9, finished: it.state === 'error', problem: true };
  }
  if (it.state === 'error') return { idx: it.fileUploaded ? 2 : 1, text: it.error || '失敗', cls: 'err', weight: 1, finished: true, problem: true };
  if (it.state === 'waiting') return { idx: 1, text: it.error || '等待網路連線…', cls: 'warn', weight: 0.05 + 0.8 * (it.progress || 0) };
  if (it.state === 'uploading' && it.fileUploaded) return { idx: 2, text: '圖片上傳完成，登記資料中…', weight: 0.9 };
  if (it.state === 'uploading') return { idx: 1, text: `上傳中 ${pct}%`, weight: 0.05 + 0.8 * (it.progress || 0), bar: pct };
  if (it.state === 'pending') return { idx: 1, text: '等待上傳', weight: 0.05 };
  return { idx: 0, text: '正在準備（產生縮圖）…', weight: 0.02 };
}

function batchRow(it, s) {
  const src = qThumbSrc(it);
  const ph = () => h('div.qthumb.qph', it.mime && it.mime.startsWith('image/') ? '🖼️' : '📄');
  const thumb = src ? h('img.qthumb', { alt: '', src }) : ph();
  if (src) thumb.onerror = () => thumb.replaceWith(ph());
  const track = h('div.track', { 'aria-hidden': 'true' }, TRACK.map((t, i) => h('span', {
    className: i < s.idx ? 'done' : i === s.idx ? (s.cls === 'err' ? 'err' : 'on') : '',
  }, t)));
  return h('div.q-item',
    thumb,
    h('div.qtext',
      h('b', it.name),
      track,
      h('small', { className: s.cls || '' }, s.text),
      s.bar != null ? h('div.progress', h('i', { style: { width: s.bar + '%' } })) : null),
    ...itemActions(it, { noRemove: it.state === 'done' }));
}

const STATE_TEXT = {
  preparing: '準備中（產生縮圖）…', pending: '等待上傳', uploading: '上傳中', waiting: '', done: '上傳成功',
  error: '', duplicate: '',
};

function qItem(it) {
  const src = qThumbSrc(it);
  // 沒有縮圖（HEIC、PPT 等）時顯示圖示，避免出現破圖的「?」
  const ph = () => h('div.qthumb.qph', it.mime && it.mime.startsWith('image/') ? '🖼️' : '📄');
  const thumb = src ? h('img.qthumb', { alt: '', src }) : ph();
  if (src) thumb.onerror = () => thumb.replaceWith(ph());
  const pct = Math.round((it.progress || 0) * 100);
  const cls = it.state === 'error' || it.state === 'duplicate' || it.unregistered ? 'err' : it.state === 'done' ? 'ok' : '';
  let status = it.state === 'uploading' ? `上傳中 ${pct}%` : (it.error || STATE_TEXT[it.state]);
  if (it.state === 'done' && it.aiState === 'running') status = '上傳成功，AI 分析中…';
  if (it.state === 'done' && it.aiState === 'done') status = '上傳成功，AI 已自動整理' + (it.item && it.item.Status === 'pending_review' ? '（部分欄位待確認）' : '');
  if (it.state === 'done' && it.aiState === 'failed') status = '上傳成功（AI 分析失敗：' + (it.aiError || '') + '）';
  const actions = itemActions(it);
  return h('div.q-item',
    thumb,
    h('div.qtext',
      h('b', it.name),
      it.group ? h('small.muted', `📚 ${it.group.title || '組合'} · 第 ${it.groupOrder}/${it.groupSize} 張`) : null,
      h('small', { className: cls }, status),
      it.state === 'uploading' ? h('div.progress', h('i', { style: { width: pct + '%' } })) : null),
    ...actions);
}

/** 單張的操作按鈕（第 ⑤ 步與下方「上傳進度」共用） */
function itemActions(it, { noRemove = false } = {}) {
  const actions = [];
  if (it.lost) {
    const pick = h('input', { type: 'file', accept: ACCEPT, hidden: true });
    pick.onchange = () => { if (pick.files[0]) replaceFile(it.uploadId, pick.files[0]); };
    actions.push(pick, h('button.btn.sm', { on: { click: () => pick.click() } }, svg(ICONS.image), '重新選擇'));
  } else if (it.state === 'error' || it.state === 'waiting') {
    actions.push(h('button.btn.sm', { on: { click: () => retry(it.uploadId) } }, svg(ICONS.retry), '重試'));
  }
  if (it.state === 'duplicate') {
    actions.push(h('button.btn.sm', { on: { click: () => openViewer(it.itemId) } }, '查看'));
    actions.push(h('button.btn.sm', { on: { click: () => retry(it.uploadId, { allowDuplicate: true }) } }, '仍要上傳'));
  }
  if (it.state === 'done' && it.item) {
    actions.push(h('button.btn.sm', { on: { click: () => openViewer(it.item.ID) } }, '查看／編輯'));
  }
  if (it.state !== 'preparing' && !noRemove) {
    actions.push(h('button.icon-btn', { 'aria-label': '移除', on: { click: () => remove(it.uploadId) } }, svg(ICONS.close)));
  }
  return actions;
}
