// 縣市與地址的正規化（與後端 Restaurant.gs 相同規則）

export const TW_CITIES = [
  '台北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '台中市', '彰化縣', '南投縣',
  '雲林縣', '嘉義市', '嘉義縣', '台南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '台東縣', '澎湖縣', '金門縣', '連江縣',
];

/** 「臺北市」「台北市」視為同一縣市；只填「桃園」自動補成「桃園市」（新竹、嘉義有市與縣，不自動判斷） */
export function normCity(s) {
  s = String(s || '').trim().replace(/臺/g, '台');
  if (s.length === 2) {
    const hit = TW_CITIES.filter(c => c.slice(0, 2) === s);
    if (hit.length === 1) return hit[0];
  }
  return s;
}

/** 從地址取出行政區，例：「330桃園市八德區介壽路…」→「八德」 */
export function areaFromAddress(addr) {
  const s = String(addr || '').replace(/臺/g, '台').replace(/^[\d\s]+/, '').replace(/^台灣/, '');
  const m = /^(?:[^\d\s市縣]{2}[市縣])?([^\d\s市縣區鄉鎮路街]{1,3}?)(區|鄉|鎮|市)/.exec(s);
  if (!m) return '';
  return m[1].length === 1 ? m[1] + m[2] : m[1];
}

/** 店名比對用：去空白、符號、括號內容 */
export function normShop(s) {
  return String(s || '').replace(/[\s　·•・\-－_]/g, '').replace(/[（(].*?[)）]/g, '').toLowerCase();
}
