import { h, svg, ICONS, CAT_EMOJI, toast, starInput, confirmDialog } from '../ui.js';
import { ACCEPT } from '../config.js';
import { store, ensureCategories, categoriesNow } from '../store.js';
import { enqueue, onQueueChange, retry, remove, clearDone, clearUnfinished, replaceFile, thumbBlob } from '../uploader.js';
import { cityInput, shopHelper, areaInput, rememberCity, fill } from '../place.js';
import { exifDate } from '../media.js';
import { normShop, TW_CITIES } from '../geo.js';
import * as data from '../data.js';
import { draft, loadDraft, reloadDraft, scheduleSave, saveNow, pauseSave, addDraftFile, removeDraftFile, dropDraftFiles, resetFields } from '../draft.js';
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
  const fresh = qCat || query.get('camera') === '1';
  // 從首頁或分類進來要新增時：上一批的完成畫面收起來，開始新的一批
  if (fresh && draft.step === 5) { draft.batch = null; draft.step = 2; seen.clear(); }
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
  const maxStep = () => (draft.step === 5 ? 5 : !draft.category ? 1 : !draft.files.length ? 2 : 4);
  const go = n => { draft.step = Math.min(n, maxStep()); render(); scroller?.scrollTo({ top: 0 }); scheduleSave(); };
  // 表單任何變更都自動存草稿（各欄位自己的事件先更新 draft.f，這裡再排程寫入）
  ['input', 'change', 'click'].forEach(ev => body.addEventListener(ev, () => { if (draft.step < 5) scheduleSave(); }));
  const flush = () => { if (document.visibilityState === 'hidden') saveNow(); };
  document.addEventListener('visibilitychange', flush);
  window.addEventListener('pagehide', saveNow);

  /* ---------- 選檔 ---------- */
  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const picker = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true });
  const onFiles = async list => {
    list = [...(list || [])];
    if (!list.length) return;
    const wasEmpty = !draft.files.length;
    let memOnly = false;
    for (const file of list) {
      try {
        // 立刻複製位元組：iOS 的暫存檔之後可能被清掉；同時存進草稿（關閉 App 後仍在）
        const buf = await file.arrayBuffer();
        const copy = new File([buf], file.name || 'photo.jpg', { type: file.type, lastModified: file.lastModified });
        if (!await addDraftFile(copy)) memOnly = true;
      } catch (e) { toast(`無法讀取 ${file.name}：${e.message}`, 'err'); }
    }
    if (memOnly) toast('手機空間不足：部分照片只暫存在記憶體，關閉 App 前請完成上傳', 'err');
    const firstImg = draft.files.find(x => x.isImg);
    if (firstImg && !draft.firstDate) draft.firstDate = await exifDate(firstImg.file).catch(() => '') || '';
    await saveNow();
    if (!view.isConnected) return;
    if (wasEmpty && draft.files.length) go(3); else render();
  };
  camInput.onchange = () => { onFiles(camInput.files); camInput.value = ''; };
  picker.onchange = () => { onFiles(picker.files); picker.value = ''; };

  const stageThumb = (x, i, small) => {
    const ph = () => h('div.stage-ph', x.isImg ? '🖼️' : '📄', small ? null : h('small', x.file.name));
    let img = ph();
    if (x.url) { img = h('img', { src: x.url, alt: '' }); img.onerror = () => img.replaceWith(ph()); }
    return h('div.stage-item', img, small ? null : h('button.stage-x', { type: 'button', 'aria-label': '移除這張',
      on: { click: async () => { await removeDraftFile(i); render(); saveNow(); } } }, '×'));
  };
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
      n ? h('div.muted', { style: { fontSize: '13px', marginBottom: '8px' } }, `已選 ${n} 張（點 × 可移除）`) : null,
      n ? h('div.stage-grid', draft.files.map((x, i) => stageThumb(x, i))) : null,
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
    const strip = h('div.stage-strip', draft.files.slice(0, 8).map((x, i) => stageThumb(x, i, true)),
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
    const dateHint = draft.firstDate ? `留空：每張使用照片的拍攝日期（第一張是 ${draft.firstDate}）` : '留空：使用照片的拍攝日期';
    const rating = starInput(f.rating, v => { f.rating = v; });
    const fav = h('input', { type: 'checkbox', checked: f.favorite, on: { change: () => { f.favorite = fav.checked; } } });
    if (draft.ai === null) draft.ai = aiDefault(draft.category);
    const ai = h('input', { type: 'checkbox', checked: draft.ai, on: { change: () => {
      draft.ai = ai.checked; localStorage.setItem(AI_PREF + draft.category, ai.checked ? '1' : '0');
    } } });
    const aiSwitch = h('label.switch.ai-switch',
      h('span', isFood() ? '✨ 不確定的交給 AI 辨識' : '✨ 上傳後讓 AI 分析', h('br'),
        h('small.muted', isFood() ? '店名、菜色、類型、縣市沒填的話，AI 會從照片推測（標成「待確認」）' : '照片會傳送給 Google Gemini 辨識標題、標籤與內容')), ai);

    let groupBox = null;
    if (n > 1) {
      if (draft.group === null) draft.group = groupDefault(draft.category);
      const gName = text('groupName', '組合名稱（選填，例：2026 年度簡報）');
      gName.hidden = !draft.group;
      const g = h('input', { type: 'checkbox', checked: draft.group, on: { change: () => {
        draft.group = g.checked; localStorage.setItem(GROUP_PREF + draft.category, g.checked ? '1' : '0'); gName.hidden = !g.checked;
      } } });
      groupBox = h('div', h('label.switch', h('span', `📚 這 ${n} 張合併成一組`, h('br'),
        h('small.muted', '例如同一份簡報的多頁：圖庫顯示成一張卡、放在同一個 Drive 資料夾')), g), gName);
    }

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
          field('標籤', text('tags', '以逗號分隔，例：配色, 簡約')),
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
      ['照片', `${n} 張` + (n > 1 && draft.group ? `，合併成一組${f.groupName ? `「${f.groupName}」` : ''}` : '')],
      isFood() ? ['店名', f.shop] : ['標題', f.title],
      ['縣市', [f.city, f.country && !TW_CITIES.includes(f.city) ? f.country : ''].filter(Boolean).join('，')],
      isFood() ? ['區域', f.area] : null,
      isFood() ? ['地址', f.address] : null,
      ['日期', f.date || '照片拍攝日期'],
      !isFood() ? ['標籤', f.tags] : null,
      ['星級', f.rating ? '★'.repeat(f.rating) : ''],
      ['我的最愛', f.favorite ? '是' : ''],
      ['AI 辨識', draft.ai ? '開啟' : '關閉'],
    ].filter(r => r && r[1]);
    const warn = isFood() && !f.shop && !draft.ai
      ? h('div.notice', '沒有填店名，也沒有開 AI 辨識：照片會先放在「未辨識店家」，之後可以在美食頁設定店名。') : null;
    return [
      h('h2.step-title', '確認收藏內容'),
      h('div.muted.step-sub', '按「確認收藏並上傳」之前，不會上傳任何照片。'),
      h('div.stage-strip', draft.files.slice(0, 8).map((x, i) => stageThumb(x, i, true))),
      h('dl.confirm-list', rows.map(([k, v]) => [h('dt', k), h('dd', v)])),
      warn,
      nav(backBtn('修改資料', 3), nextBtn(`確認收藏並上傳 ${n} 張`, start)),
      h('button.btn.block.draft-save', { type: 'button', on: { click: saveDraft } }, '💾 儲存草稿，稍後再上傳'),
    ];
  }

  async function saveDraft() {
    await saveNow();
    toast(draft.volatile ? '已儲存資料；部分照片因手機空間不足只在記憶體，關閉 App 會遺失' : '草稿已儲存，下次打開 App 可以從首頁繼續', draft.volatile ? 'err' : '');
    location.hash = '#/home';
  }

  let starting = false;
  async function start() {
    if (starting) return;
    starting = true;
    const f = draft.f;
    const n = draft.files.length;
    const category = draft.category;
    const extra = {};
    if (isFood()) {
      if (f.shop.trim()) extra.shop_name = f.shop.trim();
      if (f.address.trim()) extra.address = f.address.trim();
      if (f.area.trim()) extra.area = f.area.trim();
      if (f.mapUrl) extra.map_url = f.mapUrl;
    }
    const asGroup = n > 1 && !!draft.group;
    const files = draft.files.map(x => x.file);
    const draftIds = draft.files.map(x => x.id);
    const meta = {
      title: f.title.trim(), eventDate: f.date, city: f.city.trim(), country: f.country.trim(),
      tags: f.tags, rating: f.rating, favorite: f.favorite, extra,
    };
    const batchId = 'B' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const opts = { ai: !!draft.ai, group: asGroup ? { title: f.groupName.trim() || f.title.trim() } : null, batchId };
    rememberCity(f.city);
    localStorage.setItem(LAST_CAT, category);

    // 加入佇列完成前，IndexedDB 裡仍保留原草稿：App 中途被關閉也不會遺失
    pauseSave(true);
    seen.clear();
    draft.batch = { id: batchId, category, n, group: asGroup, groupTitle: opts.group?.title || '' };
    resetFields(5);
    render();
    scroller?.scrollTo({ top: 0 });
    try {
      await enqueue(files, category, meta, opts);
    } catch (e) {
      pauseSave(false);
      starting = false;
      toast('無法加入上傳：' + (e.message || e) + '。草稿已保留，可以再試一次', 'err');
      await reloadDraft();
      draft.step = 4;
      if (view.isConnected) render();
      return;
    }
    pauseSave(false);
    starting = false;
    await dropDraftFiles(draftIds);
    await saveNow();
  }

  /* ---------- ⑤ 這一批的進度與完成 ---------- */
  const batchBox = h('div.batch');
  let queueNow = [];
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
    const list = [...seen.values()].sort((x, y) => x.createdAt - y.createdAt);
    const st = list.map(stageOf);
    const finishedN = st.filter(s => s.finished).length;
    const okItems = list.filter((it, i) => st[i].ok && it.item);
    const problems = st.filter(s => s.problem).length;
    const total = Math.max(b.n, list.length);
    const allDone = list.length >= b.n && finishedN === list.length;
    const pct = Math.round(st.reduce((a, s) => a + s.weight, 0) / total * 100);

    const head = h('div.batch-head',
      h('div', h('b', allDone ? (problems ? `完成 ${okItems.length} 張，${problems} 張需要處理` : `✓ 全部完成（${okItems.length} 張）`) : `進行中：${finishedN}／${total} 張`),
        h('span.muted', allDone ? '' : `${pct}%`)),
      h('div.progress', h('i', { style: { width: (allDone && !problems ? 100 : pct) + '%' } })));
    const rows = list.map((it, i) => batchRow(it, st[i]));
    for (let k = list.length; k < b.n; k++) rows.push(h('div.q-item', h('div.qthumb.qph', '⏳'), h('div.qtext', h('b', '正在準備…'))));
    const note = !allDone ? h('div.hint', '可以切到別頁或繼續新增下一批，上傳會在背景繼續；斷網時會暫停，恢復後自動續傳。')
      : problems ? h('div.notice', '有照片需要處理：「待完成登記」表示圖片已在雲端但資料還沒登記，請按「重試」，不會重複上傳。') : null;

    const firstOk = okItems[0];
    const viewBtn = h('button.btn.primary', { type: 'button', disabled: !firstOk, on: { click: () => {
      if (okItems.length === 1 || b.group) openViewer(firstOk.item.ID);
      else location.hash = '#/gallery?cat=' + encodeURIComponent(b.category) + '&sort=newest';
    } } }, '查看收藏');
    const editBtn = h('button.btn', { type: 'button', disabled: !firstOk, on: { click: () => {
      openEditor(data.get(firstOk.item.ID) || firstOk.item);
    } } }, '編輯資料');
    const moreBtn = h('button.btn' + (allDone ? '' : '.block'), { type: 'button', on: { click: () => {
      draft.batch = null; seen.clear(); draft.step = 2; render(); saveNow(); scroller?.scrollTo({ top: 0 });
    } } }, allDone ? '繼續新增' : '＋ 繼續新增下一批');
    const actions = allDone ? h('div.batch-actions', viewBtn, editBtn, moreBtn) : moreBtn;
    fill(batchBox, head, h('div.list', rows), note, actions);
  }

  function render() {
    const cur = draft.step;
    const max = maxStep();
    steps.replaceChildren(...STEP_NAMES.map((name, i) => {
      const n = i + 1;
      return h('button', { type: 'button', className: 'step' + (n === cur ? ' on' : n < cur ? ' done' : ''),
        disabled: n > max || n === cur || cur === 5, 'aria-current': n === cur ? 'step' : null, on: { click: () => go(n) } },
      h('span.step-n', n < cur ? '✓' : String(n)), name);
    }));
    const vol = draft.volatile && cur > 1 && cur < 5
      ? h('div.notice', '⚠️ 手機空間不足：部分草稿照片只在記憶體中，關閉 App 會遺失，請盡快上傳。') : null;
    body.replaceChildren(...[vol, [step1, step2, step3, step4, step5][cur - 1]()].flat(Infinity).filter(x => x != null && x !== false));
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

  view.append(steps, body, camInput, picker, queueSec);

  const off = onQueueChange(items => {
    queueNow = items;
    renderBatch();
    renderQueue();
  });

  if (query.get('camera') === '1') {
    // 從首頁「拍照收藏」進入：直接開啟相機（部分瀏覽器需使用者手勢，失敗時使用者可再點按鈕）
    setTimeout(() => { try { camInput.click(); } catch { /* ignore */ } }, 50);
  }
  return () => {
    off();
    document.removeEventListener('visibilitychange', flush);
    window.removeEventListener('pagehide', saveNow);
    saveNow();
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
  const tb = thumbBlob(it);
  const ph = () => h('div.qthumb.qph', it.mime && it.mime.startsWith('image/') ? '🖼️' : '📄');
  const thumb = tb ? h('img.qthumb', { alt: '', src: URL.createObjectURL(tb) }) : ph();
  if (tb) thumb.onerror = () => thumb.replaceWith(ph());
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
  const tb = thumbBlob(it);
  // 沒有縮圖（HEIC、PPT 等）時顯示圖示，避免出現破圖的「?」
  const ph = () => h('div.qthumb.qph', it.mime && it.mime.startsWith('image/') ? '🖼️' : '📄');
  const thumb = tb ? h('img.qthumb', { alt: '', src: URL.createObjectURL(tb) }) : ph();
  if (tb) thumb.onerror = () => thumb.replaceWith(ph());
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
