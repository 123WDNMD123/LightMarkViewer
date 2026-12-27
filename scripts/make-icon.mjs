// 生成应用图标 build/icon.ico（纯 Node，无第三方依赖）。
// 图案：低饱和蓝圆角方块 + 三条“文本行”，呼应“阅读”这一件事。
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'build', 'icon.ico');
const SIZES = [16, 32, 48, 64, 128, 256];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(size, rgba) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRounded(px, py, x0, y0, x1, y1, r) {
  if (px < x0 || px > x1 || py < y0 || py > y1) return false;
  const cx = Math.min(Math.max(px, x0 + r), x1 - r);
  const cy = Math.min(Math.max(py, y0 + r), y1 - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

function draw(size) {
  const buf = Buffer.alloc(size * size * 4);
  const SS = 3; // 3x3 超采样抗锯齿
  const pad = size * 0.06;
  const x0 = pad;
  const y0 = pad;
  const x1 = size - pad;
  const y1 = size - pad;
  const radius = size * 0.22;
  const barHeight = size * 0.085;
  const bars = [
    [0.3, 0.52],
    [0.46, 0.52],
    [0.62, 0.34],
  ].map(([centerY, width]) => ({
    top: size * centerY - barHeight / 2,
    bottom: size * centerY + barHeight / 2,
    left: size * 0.24,
    right: size * 0.24 + size * width,
  }));

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let hits = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (!insideRounded(px, py, x0, y0, x1, y1, radius)) continue;
          const inBar = bars.some(
            (bar) => px >= bar.left && px <= bar.right && py >= bar.top && py <= bar.bottom,
          );
          if (inBar) {
            r += 250;
            g += 250;
            b += 248;
          } else {
            const t = (py - y0) / (y1 - y0);
            r += 58 - 10 * t;
            g += 102 - 12 * t;
            b += 196 - 14 * t;
          }
          hits += 1;
        }
      }
      if (hits === 0) continue;
      const i = (y * size + x) * 4;
      buf[i] = Math.round(r / hits);
      buf[i + 1] = Math.round(g / hits);
      buf[i + 2] = Math.round(b / hits);
      buf[i + 3] = Math.round((hits / (SS * SS)) * 255);
    }
  }
  return buf;
}

const images = SIZES.map((size) => ({ size, data: encodePng(size, draw(size)) }));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);

const dir = Buffer.alloc(16 * images.length);
const blobs = [];
let offset = 6 + dir.length;
images.forEach((image, i) => {
  const o = i * 16;
  dir[o] = image.size === 256 ? 0 : image.size;
  dir[o + 1] = image.size === 256 ? 0 : image.size;
  dir.writeUInt16LE(1, o + 4);
  dir.writeUInt16LE(32, o + 6);
  dir.writeUInt32LE(image.data.length, o + 8);
  dir.writeUInt32LE(offset, o + 12);
  offset += image.data.length;
  blobs.push(image.data);
});

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, Buffer.concat([header, dir, ...blobs]));
process.stdout.write(`icon written: ${OUT}\n`);
