// 前端設定（皆非機密）

// 前端版本：與 sw.js 的 VERSION 一起改（設定頁會顯示，用來確認手機已更新）
export const APP_VERSION = '2.0.0-b4.1';

// 測試版（GitHub Pages 的 /beta/ 子路徑）：使用獨立的本機資料庫與後端部署，不影響正式版的本機資料與上傳佇列
// 本機開發（localhost）也視為測試版，使用測試用後端
export const IS_BETA = /\/beta\//.test(location.pathname) || location.hostname === 'localhost';

const PROD_API = 'https://script.google.com/macros/s/AKfycbwDcvpjdB9Fbu9MUykWDRBPdm2IwE4f9jRs-Z8X3dcJpcDhib0ATDGRIQndNoqjQvNK5w/exec';
// V2.0 測試用的後端部署（同一份 Apps Script 程式與資料，不同的部署版本）。未設定時沿用正式網址。
const BETA_API = 'https://script.google.com/macros/s/AKfycby9vJ8ubT1PjBaFQhzavcJJqUlv9kiXSczWZvBC2ioroyhFIsd4kvSLaoW7BqurYujd2Q/exec'; // @20 V2.0-A

export const CONFIG = {
  API_URL: IS_BETA && BETA_API ? BETA_API : PROD_API,
  GOOGLE_CLIENT_ID: '636781736646-n9j03hln04ij3uvtor46t533mf4n7m71.apps.googleusercontent.com',
  IDB_NAME: IS_BETA ? 'my-gallery-ai-beta' : 'my-gallery-ai',
  PAGE_SIZE: 40,
  THUMB_MAX: 480,          // 縮圖長邊
  THUMB_QUALITY: 0.82,
  CHUNK_SIZE: 4 * 1024 * 1024,
  MAX_FILE_SIZE: 200 * 1024 * 1024,
};
export const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.pdf,.ppt,.pptx,application/pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation';

export function mimeOf(file) {
  if (file.type) return file.type;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    heic: 'image/heic', heif: 'image/heif', pdf: 'application/pdf',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  }[ext] || 'application/octet-stream';
}
