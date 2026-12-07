import { h, svg, ICONS, CAT_EMOJI, toast, starInput, confirmDialog } from '../ui.js';
import { ACCEPT } from '../config.js';
import { store, ensureCategories, categoriesNow } from '../store.js';
import { enqueue, onQueueChange, retry, remove, clearDone, clearUnfinished, replaceFile, thumbBlob } from '../uploader.js';
import { cityInput, shopHelper, areaInput } from '../place.js';
import { openViewer } from './viewer.js';

const LAST_CAT = 'mg_last_cat';

export async function renderUpload(view, query, ctx = {}) {
  let category = query.get('cat') || localStorage.getItem(LAST_CAT) || 'photo';
  const meta = { rating: 0, favorite: false };

  const catPick = h('div.cat-pick', { role: 'radiogroup', 'aria-label': '收藏分類' });
  const renderCats = () => catPick.replaceChildren(...categoriesNow().map(c => h('button', {
    type: 'button', className: c.id === category ? 'on' : '', 'aria-pressed': c.id === category,
    on: { click: () => { category = c.id; localStorage.setItem(LAST_CAT, category); renderCats(); syncCat(); } },
  }, h('span.e', CAT_EMOJI[c.id]), c.name)));


  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const picker = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true });
  const onFiles = async files => {
    if (!files.length) return;
    localStorage.setItem(LAST_CAT, category);
    const asGroup = groupIn.checked && files.length > 1;
    toast(asGroup ? `已加入 ${files.length} 個檔案，合併成一組` : `已加入 ${files.length} 個檔案`);
    const extra = {};
    if (category === 'food') {
      if (shopIn.value.trim()) extra.shop_name = shopIn.value.trim();
      if (addrIn.value.trim()) extra.address = addrIn.value.trim();
      if (areaIn.value.trim()) extra.area = areaIn.value.trim();
      if (mapUrl) extra.map_url = mapUrl;
    }
    await enqueue([...files], category, {
      title: titleIn.value.trim(), eventDate: dateIn.value, city: cityIn.value.trim(), country: countryIn.value.trim(),
      tags: tagsIn.value, rating: meta.rating, favorite: meta.favorite, extra,
    }, { ai: aiIn.checked, group: asGroup ? { title: groupName.value.trim() || titleIn.value.trim() } : null });
    groupName.value = '';
  };
  camInput.onchange = () => { onFiles(camInput.files); camInput.value = ''; };
  picker.onchange = () => { onFiles(picker.files); picker.value = ''; };

  const titleIn = h('input', { type: 'text', placeholder: '留空則使用檔名' });
  const dateIn = h('input', { type: 'date' });
  const countryIn = h('input', { type: 'text', placeholder: '例：台灣' });
  const cityIn = cityInput('');
  // 美食：店名、地址（可自動帶入）
  let mapUrl = '';
  const shopIn = h('input', { type: 'text', placeholder: '輸入店名，會出現建議' });
  const addrIn = h('input', { type: 'text', placeholder: '可按「查地址」自動帶入' });
  const areaIn = areaInput('', () => cityIn.value.trim());
  addrIn.addEventListener('input', () => { mapUrl = ''; });
  const shopTools = shopHelper(shopIn, {
    getCity: () => cityIn.value.trim(),
    onPick: r => {
      if (r.city) cityIn.value = r.city;
      if (r.country && !countryIn.value) countryIn.value = r.country;
      if (r.address) addrIn.value = r.address;
      if (r.area && !areaIn.value) areaIn.value = r.area;
      mapUrl = r.mapUrl || '';
    },
  });
  // 組合：多張屬於同一份（例如同一份簡報的多頁）
  const GROUP_PREF = 'mg_group_';
  const groupIn = h('input', { type: 'checkbox', on: { change: () => {
    localStorage.setItem(GROUP_PREF + category, groupIn.checked ? '1' : '0'); groupName.hidden = !groupIn.checked;
  } } });
  const groupName = h('input', { type: 'text', placeholder: '組合名稱（選填，例：2026 年度簡報）', style: { marginTop: '8px' } });
  const tagsIn = h('input', { type: 'text', placeholder: '以逗號分隔' });
  const favIn = h('input', { type: 'checkbox', on: { change: () => { meta.favorite = favIn.checked; } } });
  const aiPref = localStorage.getItem('mg_auto_ai');
  const aiIn = h('input', { type: 'checkbox', checked: aiPref === '1' || (aiPref === null && category === 'food'),
    on: { change: () => localStorage.setItem('mg_auto_ai', aiIn.checked ? '1' : '0') } });

  const foodBox = h('div.form', { style: { marginTop: '14px' } },
    h('div.field', h('label', '店家名稱'), shopIn, shopTools),
    h('div.field-row', h('div.field', h('label', '縣市'), cityIn), h('div.field', h('label', '國家'), countryIn)),
    h('div.field', h('label', '區域'), areaIn),
    h('div.field', h('label', '地址'), addrIn),
    h('div.muted', { style: { fontSize: '12px' } }, '選填。同一次上傳的照片都會套用；沒填的話可以讓 AI 從照片辨識。'));
  const cityRow = h('div.field-row');

  const drop = h('div.dropzone',
    svg(ICONS.image), h('div', h('b', '拍照或選擇圖片')),
    h('div.muted', { style: { fontSize: '13px' } }, '支援 JPG、PNG、WEBP、PDF、PPT、PPTX，可一次選多張'),
    h('div.btns',
      h('button.btn.primary', { type: 'button', on: { click: () => camInput.click() } }, svg(ICONS.camera), '拍照'),
      h('button.btn', { type: 'button', on: { click: () => picker.click() } }, svg(ICONS.image), '從相簿／檔案選擇')),
    camInput, picker,
    h('div', { style: { marginTop: '14px', textAlign: 'left' } },
      h('label.switch', { style: { fontSize: '13px' } },
        h('span', '📚 一次選的多張合併成一組', h('br'), h('small.muted', '例如同一份簡報的 5 頁：圖庫顯示成一張卡、放在同一個 Drive 資料夾')), groupIn),
      groupName),
    h('label.switch', { style: { marginTop: '14px', textAlign: 'left', fontSize: '13px' } },
      h('span', '✨ 上傳後讓 AI 分析', h('br'), h('small.muted', '照片會傳送給 Google Gemini 辨識；組合只分析第一張再套用到整組')), aiIn));
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => onFiles(e.dataTransfer.files));

  const field = (label, el) => h('div.field', h('label', label), el);
  const details = h('details', { style: { marginTop: '14px' } },
    h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '預先填寫資料（選填，套用到這次上傳的所有檔案）'),
    h('div.form', { style: { marginTop: '12px' } },
      field('標題', titleIn),
      field('事件／拍攝日期', dateIn),
      cityRow,
      field('標籤', tagsIn),
      field('喜好星級', starInput(0, v => { meta.rating = v; })),
      h('label.switch', h('span', '加入我的最愛'), favIn),
      h('div.muted', { style: { fontSize: '12px' } }, '未填日期時，會自動讀取照片的拍攝日期。')));

  const queueBox = h('div.list');
  const clearBadBtn = h('button.link', { on: { click: async () => {
    const ok = await confirmDialog('清除未完成的上傳？', '卡住、失敗、找不到原檔的項目都會移除（已上傳成功的不受影響），之後可以重新選擇圖片上傳。', { okText: '清除', danger: true });
    if (ok) clearUnfinished();
  } } }, '清除未完成');
  const queueHead = h('div.section-head', h('h2', '上傳進度'),
    h('div', { style: { display: 'flex', gap: '14px' } }, clearBadBtn,
      h('button.link', { on: { click: () => clearDone() } }, '清除已完成')));

  const foodSection = h('section.section', h('div.section-head', h('h2', '🍜 店家資訊')), foodBox);
  function syncCat() {
    const pref = localStorage.getItem(GROUP_PREF + category);
    groupIn.checked = pref === null ? category === 'ppt' : pref === '1';
    groupName.hidden = !groupIn.checked;
    const isFood = category === 'food';
    foodSection.hidden = !isFood;
    // 縣市／國家欄位：美食放在「店家資訊」，其他分類放在預先填寫區
    if (isFood) foodBox.children[1].replaceChildren(field('縣市', cityIn), field('國家', countryIn));
    else cityRow.replaceChildren(field('縣市', cityIn), field('國家', countryIn));
  }
  renderCats();
  syncCat();
  if (!store.categories.length) ensureCategories({ signal: ctx.signal }).then(() => { if (view.isConnected) renderCats(); }).catch(() => {});

  view.append(
    h('section.section', h('div.section-head', h('h2', '1. 選擇分類')), catPick),
    foodSection,
    h('section.section', h('div.section-head', h('h2', '2. 加入檔案')), drop, details),
    h('section.section', queueHead, queueBox));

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
