import { h, svg, ICONS, CAT_EMOJI, toast, starInput } from '../ui.js';
import { ACCEPT } from '../config.js';
import { store, ensureCategories } from '../store.js';
import { enqueue, onQueueChange, retry, remove, clearDone } from '../uploader.js';
import { openViewer } from './viewer.js';

const LAST_CAT = 'mg_last_cat';

export async function renderUpload(view, query) {
  await ensureCategories().catch(() => {});
  let category = query.get('cat') || localStorage.getItem(LAST_CAT) || 'photo';
  const meta = { rating: 0, favorite: false };

  const catPick = h('div.cat-pick', { role: 'radiogroup', 'aria-label': '收藏分類' });
  const renderCats = () => catPick.replaceChildren(...store.categories.map(c => h('button', {
    type: 'button', className: c.id === category ? 'on' : '', 'aria-pressed': c.id === category,
    on: { click: () => { category = c.id; localStorage.setItem(LAST_CAT, category); renderCats(); } },
  }, h('span.e', CAT_EMOJI[c.id]), c.name)));
  renderCats();

  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const picker = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true });
  const onFiles = async files => {
    if (!files.length) return;
    localStorage.setItem(LAST_CAT, category);
    toast(`已加入 ${files.length} 個檔案`);
    await enqueue([...files], category, {
      title: titleIn.value.trim(), eventDate: dateIn.value, city: cityIn.value.trim(), country: countryIn.value.trim(),
      tags: tagsIn.value, rating: meta.rating, favorite: meta.favorite,
    }, { ai: aiIn.checked });
  };
  camInput.onchange = () => { onFiles(camInput.files); camInput.value = ''; };
  picker.onchange = () => { onFiles(picker.files); picker.value = ''; };

  const titleIn = h('input', { type: 'text', placeholder: '留空則使用檔名' });
  const dateIn = h('input', { type: 'date' });
  const countryIn = h('input', { type: 'text', placeholder: '例：台灣' });
  const cityIn = h('input', { type: 'text', placeholder: '例：新竹市' });
  const tagsIn = h('input', { type: 'text', placeholder: '以逗號分隔' });
  const favIn = h('input', { type: 'checkbox', on: { change: () => { meta.favorite = favIn.checked; } } });
  const aiPref = localStorage.getItem('mg_auto_ai');
  const aiIn = h('input', { type: 'checkbox', checked: aiPref === '1' || (aiPref === null && category === 'food'),
    on: { change: () => localStorage.setItem('mg_auto_ai', aiIn.checked ? '1' : '0') } });

  const drop = h('div.dropzone',
    svg(ICONS.image), h('div', h('b', '拍照或選擇圖片')),
    h('div.muted', { style: { fontSize: '13px' } }, '支援 JPG、PNG、WEBP、PDF、PPT、PPTX，可一次選多張'),
    h('div.btns',
      h('button.btn.primary', { type: 'button', on: { click: () => camInput.click() } }, svg(ICONS.camera), '拍照'),
      h('button.btn', { type: 'button', on: { click: () => picker.click() } }, svg(ICONS.image), '從相簿／檔案選擇')),
    camInput, picker,
    h('label.switch', { style: { marginTop: '14px', textAlign: 'left', fontSize: '13px' } },
      h('span', '✨ 上傳後讓 AI 分析', h('br'), h('small.muted', '照片會傳送給 Google Gemini 辨識；私人照片請勿勾選')), aiIn));
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => onFiles(e.dataTransfer.files));

  const field = (label, el) => h('div.field', h('label', label), el);
  const details = h('details', { style: { marginTop: '14px' } },
    h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '預先填寫資料（選填，套用到這次上傳的所有檔案）'),
    h('div.form', { style: { marginTop: '12px' } },
      field('標題', titleIn),
      h('div.field-row', field('事件／拍攝日期', dateIn), field('國家', countryIn)),
      h('div.field-row', field('縣市', cityIn), field('標籤', tagsIn)),
      field('喜好星級', starInput(0, v => { meta.rating = v; })),
      h('label.switch', h('span', '加入我的最愛'), favIn),
      h('div.muted', { style: { fontSize: '12px' } }, '未填日期時，會自動讀取照片的拍攝日期。')));

  const queueBox = h('div.list');
  const queueHead = h('div.section-head', h('h2', '上傳進度'),
    h('button.link', { on: { click: () => clearDone() } }, '清除已完成'));

  view.append(
    h('section.section', h('div.section-head', h('h2', '1. 選擇分類')), catPick),
    h('section.section', h('div.section-head', h('h2', '2. 加入檔案')), drop, details),
    h('section.section', queueHead, queueBox));

  const off = onQueueChange(items => {
    queueHead.hidden = !items.length;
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
  const thumb = h('img.qthumb', { alt: '' });
  if (it.thumb) thumb.src = URL.createObjectURL(it.thumb);
  const pct = Math.round((it.progress || 0) * 100);
  const cls = it.state === 'error' || it.state === 'duplicate' ? 'err' : it.state === 'done' ? 'ok' : '';
  let status = it.state === 'uploading' ? `上傳中 ${pct}%` : (it.error || STATE_TEXT[it.state]);
  if (it.state === 'done' && it.aiState === 'running') status = '上傳成功，AI 分析中…';
  if (it.state === 'done' && it.aiState === 'done') status = '上傳成功，AI 已自動整理' + (it.item && it.item.Status === 'pending_review' ? '（部分欄位待確認）' : '');
  if (it.state === 'done' && it.aiState === 'failed') status = '上傳成功（AI 分析失敗：' + (it.aiError || '') + '）';
  const actions = [];
  if (it.state === 'error' || it.state === 'waiting') {
    actions.push(h('button.btn.sm', { on: { click: () => retry(it.uploadId) } }, svg(ICONS.retry), '重試'));
  }
  if (it.state === 'duplicate') {
    actions.push(h('button.btn.sm', { on: { click: () => openViewer(it.itemId) } }, '查看'));
    actions.push(h('button.btn.sm', { on: { click: () => retry(it.uploadId, { allowDuplicate: true }) } }, '仍要上傳'));
  }
  if (it.state === 'done' && it.item) {
    actions.push(h('button.btn.sm', { on: { click: () => openViewer(it.item.ID) } }, '查看／編輯'));
  }
  if (['error', 'duplicate', 'done'].includes(it.state)) {
    actions.push(h('button.icon-btn', { 'aria-label': '移除', on: { click: () => remove(it.uploadId) } }, svg(ICONS.close)));
  }
  return h('div.q-item',
    thumb,
    h('div.qtext',
      h('b', it.name),
      h('small', { className: cls }, status),
      it.state === 'uploading' ? h('div.progress', h('i', { style: { width: pct + '%' } })) : null),
    ...actions);
}
