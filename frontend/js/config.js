// 前端設定（皆非機密）
export const CONFIG = {
  API_URL: 'https://script.google.com/macros/s/AKfycbwDcvpjdB9Fbu9MUykWDRBPdm2IwE4f9jRs-Z8X3dcJpcDhib0ATDGRIQndNoqjQvNK5w/exec',
  GOOGLE_CLIENT_ID: '636781736646-n9j03hln04ij3uvtor46t533mf4n7m71.apps.googleusercontent.com',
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
