import { h, svg, ICONS, CAT_EMOJI, toast, starInput, confirmDialog } from '../ui.js';
import { ACCEPT } from '../config.js';
import { store, ensureCategories, categoriesNow } from '../store.js';
import { enqueue, onQueueChange, retry, remove, clearDone, clearUnfinished, replaceFile, thumbBlob } from '../uploader.js';
import { cityInput, shopHelper, areaInput, rememberCity, fill } from '../place.js';
import { exifDate } from '../media.js';
import { normShop, TW_CITIES } from '../geo.js';
import * as data from '../data.js';
import { openViewer } from './viewer.js';

const LAST_CAT = 'mg_last_cat';
const GROUP_PREF = 'mg_group_';
const AI_PREF = 'mg_auto_ai_';
const STEP_NAMES = ['分類', '照片', '資料', '確認'];

/*
 * 上傳流程：① 選分類 → ② 選照片 → ③ 填資料 → ④ 確認後才開始上傳。
 * 草稿（已選的照片與填到一半的資料）留在記憶體，切到別頁再回來還在；關閉 App 才會清掉。
 */
const blankFields = () => ({
  title: '', date: '', city: '', country: '', area: '', shop: '', address: '', mapUrl: '',
  tags: '', rating: 0, favorite: false, groupName: '',
});
const draft = { step: 1, category: '', files: [], f: blankFields(), group: null, ai: null, firstDate: '' };

function resetDraft() {
  draft.files.forEach(x => x.url && URL.revokeObjectURL(x.url));
  Object.assign(draft, { step: 2, files: [], f: blankFields(), group: null, firstDate: '' });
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
  const qCat = query.get('cat');
  if (qCat && qCat !== draft.category) { draft.category = qCat; draft.ai = null; draft.group = null; }
  if (qCat && draft.step < 2) draft.step = 2;
  if (!draft.category) draft.category = localStorage.getItem(LAST_CAT) || '';
  if (!draft.category) draft.step = 1;
  if (draft.step > 2 && !draft.files.length) draft.step = 2;

  const scroller = document.getElementById('view');
  const steps = h('nav.steps', { 'aria-label': '上傳步驟' });
  const body = h('section.section.step-body');
  const catOf = () => categoriesNow().find(c => c.id === draft.category);
  const catLabel = () => (CAT_EMOJI[draft.category] || '') + ' ' + (catOf()?.name || draft.category);
  const isFood = () => draft.category === 'food';
  const maxStep = () => (!draft.category ? 1 : !draft.files.length ? 2 : 4);
  const go = n => { draft.step = Math.min(n, maxStep()); render(); scroller?.scrollTo({ top: 0 }); };

  /* ---------- 選檔 ---------- */
  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const picker = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true });
  const onFiles = async list => {
    list = [...(list || [])];
    if (!list.length) return;
    const wasEmpty = !draft.files.length;
    for (const file of list) {
      try {
        // 立刻複製位元組：iOS 的暫存檔之後可能被清掉
        const buf = await file.arrayBuffer();
        const copy = new File([buf], file.name || 'photo.jpg', { type: file.type, lastModified: file.lastModified });
        const isImg = /^image\//.test(file.type);
        draft.files.push({ file: copy, isImg, url: isImg ? URL.createObjectURL(copy) : null });
      } catch (e) { toast(`無法讀取 ${file.name}：${e.message}`, 'err'); }
    }
    const firstImg = draft.files.find(x => x.isImg);
    if (firstImg && !draft.firstDate) draft.firstDate = await exifDate(firstImg.file).catch(() => '') || '';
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
      on: { click: () => { if (x.url) URL.revokeObjectURL(x.url); draft.files.splice(i, 1); render(); } } }, '×'));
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
      h('h2.step-title', '確認後開始上傳'),
      h('div.stage-strip', draft.files.slice(0, 8).map((x, i) => stageThumb(x, i, true))),
      h('dl.confirm-list', rows.map(([k, v]) => [h('dt', k), h('dd', v)])),
      warn,
      nav(backBtn('修改資料', 3), nextBtn(`開始上傳 ${n} 張`, start)),
    ];
  }

  async function start() {
    const f = draft.f;
    const n = draft.files.length;
    const extra = {};
    if (isFood()) {
      if (f.shop.trim()) extra.shop_name = f.shop.trim();
      if (f.address.trim()) extra.address = f.address.trim();
      if (f.area.trim()) extra.area = f.area.trim();
      if (f.mapUrl) extra.map_url = f.mapUrl;
    }
    const asGroup = n > 1 && !!draft.group;
    const files = draft.files.map(x => x.file);
    const meta = {
      title: f.title.trim(), eventDate: f.date, city: f.city.trim(), country: f.country.trim(),
      tags: f.tags, rating: f.rating, favorite: f.favorite, extra,
    };
    const opts = { ai: !!draft.ai, group: asGroup ? { title: f.groupName.trim() || f.title.trim() } : null };
    rememberCity(f.city);
    localStorage.setItem(LAST_CAT, draft.category);
    resetDraft();
    render();
    toast(`開始上傳 ${n} 張，可以繼續加下一批`);
    queueHead.scrollIntoView({ behavior: 'smooth', block: 'start' });
    await enqueue(files, draft.category, meta, opts);
  }

  function render() {
    const cur = draft.step;
    const max = maxStep();
    steps.replaceChildren(...STEP_NAMES.map((name, i) => {
      const n = i + 1;
      return h('button', { type: 'button', className: 'step' + (n === cur ? ' on' : n < cur ? ' done' : ''),
        disabled: n > max || n === cur, 'aria-current': n === cur ? 'step' : null, on: { click: () => go(n) } },
      h('span.step-n', n < cur ? '✓' : String(n)), name);
    }));
    body.replaceChildren(...[step1, step2, step3, step4][cur - 1]().flat(Infinity).filter(x => x != null && x !== false));
  }

  /* ---------- 上傳進度 ---------- */
  const queueBox = h('div.list');
  const clearBadBtn = h('button.link', { on: { click: async () => {
    const ok = await confirmDialog('清除未完成的上傳？', '卡住、失敗、找不到原檔的項目都會移除（已上傳成功的不受影響），之後可以重新選擇圖片上傳。', { okText: '清除', danger: true });
    if (ok) clearUnfinished();
  } } }, '清除未完成');
  const queueHead = h('div.section-head', h('h2', '上傳進度'),
    h('div', { style: { display: 'flex', gap: '14px' } }, clearBadBtn,
      h('button.link', { on: { click: () => clearDone() } }, '清除已完成')));

  render();
  if (!store.categories.length) ensureCategories({ signal: ctx.signal }).then(() => { if (view.isConnected) render(); }).catch(() => {});

  view.append(steps, body, camInput, picker, h('section.section', queueHead, queueBox));

  const off = onQueueChange(items => {
    queueHead.hidden = !items.length;
    clearBadBtn.hidden = !items.some(i => i.state !== 'done');
    queueBox.replaceChildren(...items.slice().reverse().map(qItem));
  });

  if (query.get('camera') === '1') {
    // 從首頁「拍照收藏」進入：直接開啟相機（部分瀏覽器需使用者手勢，失敗時使用者可再點按鈕）
    setTimeout(() => { try { camInput.click(); } catch { /* ignore */ } }, 50);
  }
  return off;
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
  const cls = it.state === 'error' || it.state === 'duplicate' ? 'err' : it.state === 'done' ? 'ok' : '';
  let status = it.state === 'uploading' ? `上傳中 ${pct}%` : (it.error || STATE_TEXT[it.state]);
  if (it.state === 'done' && it.aiState === 'running') status = '上傳成功，AI 分析中…';
  if (it.state === 'done' && it.aiState === 'done') status = '上傳成功，AI 已自動整理' + (it.item && it.item.Status === 'pending_review' ? '（部分欄位待確認）' : '');
  if (it.state === 'done' && it.aiState === 'failed') status = '上傳成功（AI 分析失敗：' + (it.aiError || '') + '）';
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
  if (it.state !== 'preparing') {
    actions.push(h('button.icon-btn', { 'aria-label': '移除', on: { click: () => remove(it.uploadId) } }, svg(ICONS.close)));
  }
  return h('div.q-item',
    thumb,
    h('div.qtext',
      h('b', it.name),
      it.group ? h('small.muted', `📚 ${it.group.title || '組合'} · 第 ${it.groupOrder}/${it.groupSize} 張`) : null,
      h('small', { className: cls }, status),
      it.state === 'uploading' ? h('div.progress', h('i', { style: { width: pct + '%' } })) : null),
    ...actions);
}
