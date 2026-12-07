// V1.1 AI 建議確認畫面：AI 結果只是建議，使用者勾選確認後才寫入
import { h, sheet, toast } from '../ui.js';
import { api } from '../api.js';
import { catName, catSchema } from '../store.js';

/** 執行分析並開啟確認畫面。onApplied(updatedItem) */
export async function runAi(item, onApplied) {
  const s = sheet('AI 分析中…', h('div', { style: { textAlign: 'center', padding: '24px' } },
    h('span.spinner'), h('p.muted', '正在辨識圖片內容，約 5～20 秒')));
  try {
    const r = await api('ai.analyze', { id: item.ID }, { retries: 0 });
    s.close();
    reviewSuggestion(r.item, r.suggestion, onApplied);
  } catch (e) {
    s.close();
    toast(e.message, 'err');
  }
}

export function reviewSuggestion(item, sg, onApplied) {
  if (!sg) return toast('沒有 AI 建議', 'err');
  const unconf = new Set(sg.unconfirmed || []);
  const schema = catSchema(item.Category);
  const rows = [];
  const add = (key, label, value, current, apply) => {
    if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) return;
    const shown = Array.isArray(value) ? value.join('、') : String(value);
    const hasCurrent = current !== '' && current != null && !(Array.isArray(current) && !current.length);
    const chk = h('input', { type: 'checkbox', checked: !hasCurrent });
    const input = shown.length > 40 ? h('textarea', { value: shown }) : h('input', { type: 'text', value: shown });
    rows.push({ key, chk, input, apply, unconfirmed: unconf.has(key) });
    return h('div.field', { className: 'field' + (unconf.has(key) ? ' unconfirmed' : '') },
      h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, chk, label,
        unconf.has(key) ? h('span.badge.warn', '待確認') : null,
        hasCurrent ? h('span.badge', '已有：' + String(Array.isArray(current) ? current.join('、') : current).slice(0, 20)) : null),
      input);
  };

  const fields = [
    add('title', '標題', sg.title, item.Title, v => ({ Title: v })),
    add('description', '描述', sg.description, item.Description, v => ({ Description: v })),
    add('tags', '標籤', sg.tags, item.Tags, v => ({ Tags: v })),
    add('country', '國家', sg.country, item.Country, v => ({ Country: v })),
    add('city', '縣市', sg.city, item.City, v => ({ City: v })),
    add('location', '地點／地址', sg.location, item.Location, v => ({ Location: v })),
    add('event_date', '事件日期', sg.event_date, item.Event_Date, v => ({ Event_Date: v })),
    ...schema.map(f => {
      const cur = (item.Extra || {})[f.key];
      if (f.readonlyAfterSet && cur) return null; // 原始 OCR 不覆寫
      return add('extra.' + f.key, f.label, (sg.extra || {})[f.key], cur,
        v => ({ Extra: { [f.key]: f.type === 'multiselect' ? v.split(/[、,，]/).map(x => x.trim()).filter(Boolean) : v } }));
    }),
  ].filter(Boolean);

  const catHint = sg.suggested_category && sg.suggested_category !== item.Category
    ? h('p', { className: 'badge warn', style: { display: 'block', padding: '8px 12px' } },
      `AI 認為這張比較像「${catName(sg.suggested_category)}」，可在編輯中更改分類。`) : null;

  const applyBtn = h('button.btn.primary', '套用勾選的項目');
  const s = sheet('確認 AI 建議', h('div.form',
    h('p.muted', { style: { margin: 0, fontSize: '13px' } },
      '勾選要套用的欄位，可先修改內容。標示「待確認」的欄位 AI 不確定，套用後會保留待確認標記。'),
    catHint,
    fields.length ? fields : h('div.empty', 'AI 沒有可信的建議'),
  ), [h('button.btn', { on: { click: () => s.close() } }, '取消'), applyBtn]);

  applyBtn.onclick = async () => {
    const patch = { Extra: {}, Field_Status: {} };
    rows.filter(r => r.chk.checked).forEach(r => {
      const p = r.apply(r.input.value.trim());
      if (p.Extra) Object.assign(patch.Extra, p.Extra); else Object.assign(patch, p);
      const fsKey = { title: 'Title', country: 'Country', city: 'City', location: 'Location', event_date: 'Event_Date' }[r.key]
        || (r.key.startsWith('extra.') ? 'Extra.' + r.key.slice(6) : null);
      if (fsKey) patch.Field_Status[fsKey] = r.unconfirmed ? 'unconfirmed' : '';
    });
    if (!Object.keys(patch.Extra).length) delete patch.Extra;
    const stillUnconfirmed = Object.entries({ ...(item.Field_Status || {}), ...patch.Field_Status }).some(([, v]) => v === 'unconfirmed');
    patch.Status = stillUnconfirmed ? 'pending_review' : 'active';
    applyBtn.disabled = true;
    try {
      const updated = await api('update', { id: item.ID, fields: patch, force: true });
      s.close();
      toast('已套用 AI 建議');
      onApplied?.(updated);
    } catch (e) {
      applyBtn.disabled = false;
      toast(e.message, 'err');
    }
  };
}

/**
 * 「✨ AI 取名」按鈕：依圖片產生組合名稱，填入 input。
 * getTarget() 回傳圖片 ID 陣列，或 { id: 組合ID }
 */
export function aiNameBtn(input, getTarget) {
  const btn = h('button.btn.sm', { type: 'button', style: { marginTop: '8px' } }, '✨ AI 取名');
  btn.onclick = async () => {
    btn.disabled = true; const old = btn.textContent; btn.textContent = '取名中…（約 5～15 秒）';
    try {
      const t = await getTarget();
      const { name } = await api('group.suggestName', Array.isArray(t) ? { itemIds: t } : t, { retries: 0 });
      input.value = name;
    } catch (e) { toast(e.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = old; }
  };
  return btn;
}
