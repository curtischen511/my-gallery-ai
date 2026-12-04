// 產生 PWA 圖示（無外部相依）：深青綠底 + 兩張重疊相片卡 + 小星點
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// 圓角矩形 SDF（旋轉）
function sdRound(x, y, cx, cy, hw, hh, r, rot = 0) {
  const c = Math.cos(-rot), s = Math.sin(-rot);
  let dx = (x - cx) * c - (y - cy) * s, dy = (x - cx) * s + (y - cy) * c;
  const qx = Math.abs(dx) - hw + r, qy = Math.abs(dy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
const BG = [61, 90, 88], CARD = [247, 246, 243], CARD2 = [214, 226, 223], SUN = [224, 176, 79], HILL = [61, 90, 88];
function draw(size, { maskable = false, bgRound = true } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const S = size, k = maskable ? 0.78 : 1; // maskable：內容縮小到安全區
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x + 0.5) / S, v = (y + 0.5) / S;
    const aa = 1.2 / S;
    const mix = (base, col, d) => { const a = Math.min(1, Math.max(0, 0.5 - d / aa)); return base.map((b, i) => b + (col[i] - b) * a); };
    let alpha = 1, col = BG;
    if (bgRound && !maskable) {
      const d = sdRound(u, v, .5, .5, .5, .5, .22);
      alpha = Math.min(1, Math.max(0, 0.5 - d / aa));
    }
    const U = (u - .5) / k + .5, V = (v - .5) / k + .5;
    // 後方卡片
    col = mix(col, CARD2, sdRound(U, V, .56, .47, .25, .21, .05, 0.16));
    // 前方卡片
    const front = sdRound(U, V, .46, .55, .27, .22, .05, -0.07);
    col = mix(col, CARD, front);
    if (front < 0) {
      // 卡片內的「相片」：太陽 + 山
      const inner = sdRound(U, V, .46, .55, .225, .175, .025, -0.07);
      if (inner < 0.003) {
        col = mix(col, [233, 238, 236], inner);
        col = mix(col, SUN, Math.hypot(U - .38, V - .47) - .05);
        const hill = V - (.66 - .13 * Math.max(0, 1 - Math.abs(U - .53) / .17));
        col = mix(col, HILL, Math.max(hill * -1 < 0 ? -hill : -hill, inner) * -1 > 0 ? -1 : 1);
      }
    }
    const o = (y * S + x) * 4;
    px[o] = col[0]; px[o + 1] = col[1]; px[o + 2] = col[2]; px[o + 3] = Math.round(alpha * 255);
  }
  return png(S, px);
}
const out = process.argv[2];
writeFileSync(out + '/icon-192.png', draw(192));
writeFileSync(out + '/icon-512.png', draw(512));
writeFileSync(out + '/icon-maskable-512.png', draw(512, { maskable: true }));
writeFileSync(out + '/apple-touch-icon.png', draw(180, { bgRound: false }));
console.log('icons ok');
