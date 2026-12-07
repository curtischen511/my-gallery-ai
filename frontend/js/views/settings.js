import { h, svg, ICONS, toast, confirmDialog, sheet, itemCard, fmtDate } from '../ui.js';
import { api, getSession } from '../api.js';
import { logout } from '../auth.js';
import { idb } from '../idb.js';
import { store } from '../store.js';
import { clearLocal } from '../data.js';
import { APP_VERSION, IS_BETA } from '../config.js';

export async function renderSettings(view, ctx = {}) {
  const s = getSession();
  const pvRow = previewRow();
  const info = h('div.panel', h('div.panel-row', h('span.spinner')));
  view.append(
    h('section.section', h('div.section-head', h('h2', '帳號')),
      h('div.panel',
        h('div.panel-row',
          s?.picture ? h('img', { src: s.picture, alt: '', style: { width: '40px', height: '40px', borderRadius: '50%' }, referrerPolicy: 'no-referrer' }) : null,
          h('div.pr-text', h('b', s?.name || s?.email || ''), h('small', s?.email || '')),
          h('button.btn.sm', { on: { click: doLogout } }, '登出')))),
    h('section.section', h('div.section-head', h('h2', '資料')), info),
    h('section.section', h('div.section-head', h('h2', '回收筒')),
      h('div.panel', row('回收筒', '已刪除的收藏，可還原或永久刪除', h('button.btn.sm', { on: { click: openTrash } }, '開啟')))),
    h('section.section', h('div.section-head', h('h2', '備份與還原')),
      h('div.panel',
        row('立即備份', '複製一份資料庫到「99_系統備份」。系統每天凌晨 3 點也會自動備份。',
          h('button.btn.sm', { on: { click: doBackup } }, '備份')),
        row('從備份還原', '還原前會先自動備份目前的資料。',
          h('button.btn.sm', { on: { click: openRestore } }, '選擇備份')))),
    h('section.section', h('div.section-head', h('h2', '速度')),
      h('div.panel', pvRow)),
    h('section.section', h('div.section-head', h('h2', '本機')),
      h('div.panel',
        row('清除圖片快取', '釋放手機空間（縮圖與預覽圖），需要時會重新下載。',
          h('button.btn.sm', { on: { click: async () => {
            await idb.clear('thumbs'); await idb.clear('previews').catch(() => {});
            localStorage.removeItem('mg_pv_idx'); toast('已清除');
          } } }, '清除')))),
  );

  try {
    const st = await api('settings.get', {}, { signal: ctx.signal });
    info.replaceChildren(
      aiRow(st),
      row('Google Drive 資料夾', 'My_Gallery_AI', h('a.btn.sm', { href: st.driveFolderUrl, target: '_blank', rel: 'noopener' }, svg(ICONS.drive), '開啟')),
      row('資料庫（Google Sheets）', 'My_Gallery_AI_DB', h('a.btn.sm', { href: st.dbUrl, target: '_blank', rel: 'noopener' }, '開啟')),
      row('版本', `App ${APP_VERSION}${IS_BETA ? '（測試版）' : ''}・後端 ${st.version}`, null));
  } catch (e) {
    info.replaceChildren(row('無法載入', e.message, null), row('版本', `App ${APP_VERSION}${IS_BETA ? '（測試版）' : ''}`, null));
  }
}

/** 為舊圖片補做中尺寸預覽圖：點開大圖更快 */
function previewRow() {
  const btn = h('button.btn.sm', '檢查中…');
  btn.disabled = true;
  const sub = h('small', '點開大圖時先顯示 1600px 預覽圖，比原圖快很多。新上傳的會自動產生。');
  const r = h('div.panel-row', h('div.pr-text', h('b', '為舊圖片產生預覽圖'), sub), btn);
  let ids = [];
  api('preview.missing').then(d => {
    ids = d.ids;
    btn.disabled = !ids.length;
    btn.textContent = ids.length ? `產生 ${ids.length} 張` : '都已完成';
  }).catch(e => { btn.textContent = '無法檢查'; sub.textContent = e.message; });
  btn.onclick = async () => {
    btn.disabled = true;
    let done = 0, failed = 0;
    for (let i = 0; i < ids.length; i += 8) {
      try {
        const res = await api('preview.build', { ids: ids.slice(i, i + 8) }, { retries: 1 });
        done += res.done; failed += res.failed;
      } catch (e) { failed += Math.min(8, ids.length - i); }
      btn.textContent = `${Math.min(i + 8, ids.length)} / ${ids.length}`;
    }
    btn.textContent = failed ? `完成（${failed} 張稍後再試）` : '都已完成';
    toast(`已產生 ${done} 張預覽圖${failed ? `，${failed} 張失敗（可稍後再按一次）` : ''}`);
    if (failed) { btn.disabled = false; api('preview.missing').then(d => { ids = d.ids; }).catch(() => {}); }
  };
  return r;
}

function row(title, sub, action) {
  return h('div.panel-row', h('div.pr-text', h('b', title), sub ? h('small', sub) : null), action);
}

async function doLogout() {
  if (!await confirmDialog('登出？', '登出後需要重新以 Google 帳號登入。', { okText: '登出' })) return;
  await logout();
  await clearLocal(); // 清除手機上的收藏資料鏡像
  location.hash = '#/home';
  location.reload();
}

async function doBackup(e) {
  const b = e.currentTarget; b.disabled = true;
  try { const r = await api('backup.create'); toast('已備份：' + r.name); }
  catch (err) { toast(err.message, 'err'); }
  b.disabled = false;
}

async function openRestore() {
  let list;
  try { list = (await api('backup.list')).backups; } catch (e) { return toast(e.message, 'err'); }
  const box = h('div.list', list.length ? list.map(b => h('div.list-row', { on: { click: () => doRestore(b) } },
    h('div.ltext', h('b', b.name), h('span', new Date(b.createdAt).toLocaleString('zh-TW'))))) : h('div.empty', '尚無備份'));
  const s = sheet('選擇要還原的備份', box, [h('button.btn', { on: { click: () => s.close() } }, '關閉')]);
  async function doRestore(b) {
    const ok = await confirmDialog('確定還原？',
      `資料庫會還原成「${b.name}」的狀態。系統會先自動備份目前的資料，若還原錯誤可再還原回來。`, { okText: '還原', danger: true });
    if (!ok) return;
    try {
      toast('還原中，請稍候…');
      await api('backup.restore', { backupId: b.id, confirm: 'RESTORE' }, { retries: 0 });
      store.home = null;
      s.close();
      toast('還原完成');
    } catch (e) { toast(e.message, 'err'); }
  }
}

async function openTrash() {
  const box = h('div.list', h('span.spinner'));
  const s = sheet('回收筒', box, [h('button.btn', { on: { click: () => s.close() } }, '關閉')]);
  const load = async () => {
    try {
      const { items } = await api('trash');
      box.replaceChildren(...(items.length ? items.map(it => h('div.list-row',
        h('div.ltext', h('b', it.Title || '（未命名）'), h('span', '刪除於 ' + fmtDate(it.Deleted_At))),
        h('button.btn.sm', { on: { click: async () => {
          try { await api('restore', { id: it.ID }); toast('已還原'); store.home = null; load(); }
          catch (e) { toast(e.message, 'err'); }
        } } }, svg(ICONS.restore), '還原'),
        h('button.btn.sm.danger', { on: { click: async () => {
          const ok = await confirmDialog('永久刪除？', `「${it.Title}」的檔案會移到 Google Drive 垃圾桶，無法從本系統還原。`, { okText: '永久刪除', danger: true });
          if (!ok) return;
          try { await api('purge', { id: it.ID, confirm: 'PURGE' }); toast('已永久刪除'); load(); }
          catch (e) { toast(e.message, 'err'); }
        } } }, '永久刪除'))) : [h('div.empty', '回收筒是空的')]));
    } catch (e) { box.replaceChildren(h('div.empty', e.message)); }
  };
  load();
}

function aiRow(st) {
  const sub = h('small', st.aiEnabled ? '已啟用（Google Gemini）' : '尚未設定。未設定時仍可正常手動收藏。');
  const btn = h('button.btn.sm', { on: { click: () => openAiKey(sub) } }, st.aiEnabled ? '更換金鑰' : '設定');
  return h('div.panel-row', h('div.pr-text', h('b', 'AI 智慧分析'), sub), btn);
}

function openAiKey(sub) {
  const input = h('input', { type: 'password', placeholder: '貼上 Gemini API 金鑰', autocomplete: 'off' });
  const saveBtn = h('button.btn.primary', '驗證並儲存');
  const s = sheet('設定 AI 金鑰', h('div.form',
    h('p.muted', { style: { margin: 0, fontSize: '13px' } },
      '金鑰只保存在您的 Google Apps Script 後端，不會存在手機或瀏覽器。可到 Google AI Studio 免費申請。'),
    h('div.field', h('label', 'Gemini API 金鑰'), input)),
  [h('button.btn.danger', { on: { click: async () => {
      if (!await confirmDialog('停用 AI？', '會刪除已儲存的金鑰。', { okText: '停用', danger: true })) return;
      await api('ai.setKey', { key: '' }); sub.textContent = '尚未設定。'; s.close(); toast('已停用 AI');
    } } }, '停用'),
   h('button.btn', { on: { click: () => s.close() } }, '取消'), saveBtn]);
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      const r = await api('ai.setKey', { key: input.value.trim() }, { retries: 0 });
      sub.textContent = '已啟用（' + r.model + '）';
      s.close(); toast('AI 已啟用');
    } catch (e) { toast(e.message, 'err'); saveBtn.disabled = false; }
  };
}
