#!/usr/bin/env node
/**
 * 生成 favicon 相关资源：
 *   public/favicon.ico           16/32/48/64/128/256 六档（内含 PNG）
 *   public/favicon.svg           矢量版，现代浏览器优先使用
 *   public/apple-touch-icon.png  180x180，iOS「添加到主屏幕」用
 *
 * 设计：深色圆角方块 + 红色「Z」。
 *   - 底色用站点背景色 darkslate-700（#111111）
 *   - 字色用品牌色 primary-500（#E63946），和 OG 图的红框呼应
 *   - 只用一个大写 Z、不加任何细节：标签页图标常常只有 16px，
 *     加了细节在那个尺寸下只会糊成一团
 *
 * 用法：
 *   node scripts/build-favicon.mjs
 *
 * 没有依赖 SVG 光栅化工具（resvg / sharp / ImageMagick 都没有），
 * 所以这里手写渲染 + 3x 超采样做抗锯齿，再自己编码 PNG 和 ICO。
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

const BG = [0x11, 0x11, 0x11]; // darkslate-700
const FG = [0xe6, 0x39, 0x46]; // primary-500

/* ------------------------------------------------------------------ *
 * PNG 编码
 * ------------------------------------------------------------------ */

const crcTable = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let n = 0; n < buf.length; n++)
    c = crcTable[(c ^ buf[n]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([len, typed, crc]);
};

const encodePNG = (w, h, rgba) => {
  // 每行前面加一个 filter 字节（0 = None）
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowStart = y * (w * 4 + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * w * 4, (y + 1) * w * 4);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

/* ------------------------------------------------------------------ *
 * 几何
 * ------------------------------------------------------------------ */

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** 点到线段的距离 */
function distToSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = clamp01(t);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** 圆角矩形的有符号距离场（负数在内部） */
function sdRoundRect(px, py, halfW, halfH, r) {
  const qx = Math.abs(px) - (halfW - r);
  const qy = Math.abs(py) - (halfH - r);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
}

/* ------------------------------------------------------------------ *
 * 渲染
 * ------------------------------------------------------------------ */

/**
 * 画一个尺寸的图标，返回 RGBA buffer。
 *
 * 3x 超采样做抗锯齿：先在高分辨率网格上算每点覆盖度，再降采样平均。
 */
function renderIcon(size) {
  const SS = 3;
  const S = size * SS;
  const acc = new Float32Array(size * size * 4);

  const half = S / 2;
  const bHalf = S / 2;
  const bRadius = S * 0.2;

  // 笔画半宽：小尺寸下相对细一点，否则 16px 会糊成一团分不出 Z
  const strokeRatio = size <= 16 ? 0.075 : size <= 32 ? 0.082 : 0.088;
  const stroke = S * strokeRatio;
  const xL = half - S * 0.2;
  const xR = half + S * 0.2;
  const yT = half - S * 0.19;
  const yB = half + S * 0.19;

  // Z 的三笔：上横、斜线、下横
  const segs = [
    [xL, yT, xR, yT],
    [xR, yT, xL, yB],
    [xL, yB, xR, yB],
  ];

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;

      // 背景：圆角方块
      const dBg = sdRoundRect(cx - half, cy - half, bHalf, bHalf, bRadius);
      const bgCov = clamp01(0.5 - dBg);

      // 字母：到三段线段的最小距离
      let d = Infinity;
      for (const s of segs)
        d = Math.min(d, distToSeg(cx, cy, s[0], s[1], s[2], s[3]));
      const zCov = clamp01(0.5 - (d - stroke));

      // 字母覆盖在背景之上
      const alpha = bgCov;
      const r = BG[0] + (FG[0] - BG[0]) * zCov;
      const g = BG[1] + (FG[1] - BG[1]) * zCov;
      const b = BG[2] + (FG[2] - BG[2]) * zCov;

      const i = (Math.floor(y / SS) * size + Math.floor(x / SS)) * 4;
      acc[i] += r * alpha;
      acc[i + 1] += g * alpha;
      acc[i + 2] += b * alpha;
      acc[i + 3] += alpha * 255;
    }
  }

  const out = Buffer.alloc(size * size * 4);
  const n = SS * SS;
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = Math.round(acc[i * 4] / n);
    out[i * 4 + 1] = Math.round(acc[i * 4 + 1] / n);
    out[i * 4 + 2] = Math.round(acc[i * 4 + 2] / n);
    out[i * 4 + 3] = Math.round(acc[i * 4 + 3] / n);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 输出
 * ------------------------------------------------------------------ */

const SIZES = [16, 32, 48, 64, 128, 256];

const entries = SIZES.map((size) => ({
  size,
  png: encodePNG(size, size, renderIcon(size)),
}));

// ICO 容器：头部 + 目录项 + 各图数据。目录项里放 PNG 是合法的，
// Vista 以上的浏览器都认，老浏览器会退回到目录里最大的那张。
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: 1 = icon
header.writeUInt16LE(entries.length, 4);

let offset = 6 + entries.length * 16;
const dir = entries.map((e) => {
  const d = Buffer.alloc(16);
  d[0] = e.size >= 256 ? 0 : e.size;
  d[1] = e.size >= 256 ? 0 : e.size;
  d.writeUInt16LE(1, 4); // color planes
  d.writeUInt16LE(32, 6); // bits per pixel
  d.writeUInt32LE(e.png.length, 8);
  d.writeUInt32LE(offset, 12);
  offset += e.png.length;
  return d;
});

const ico = Buffer.concat([header, ...dir, ...entries.map((e) => e.png)]);
writeFileSync(join(OUT_DIR, "favicon.ico"), ico);
console.log(`favicon.ico: ${ico.length} 字节, ${entries.length} 档 (${SIZES.join("/")})`);

// 矢量版：现代浏览器优先用它，任意尺寸都清晰
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" rx="12" fill="#111111"/>
  <path d="M19.5 21 L44.5 21 L19.5 43 L44.5 43" fill="none" stroke="#E63946" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
writeFileSync(join(OUT_DIR, "favicon.svg"), svg);
console.log("favicon.svg: 已写出");

// iOS「添加到主屏幕」不支持 svg，得给一张 PNG
const appleTouch = encodePNG(180, 180, renderIcon(180));
writeFileSync(join(OUT_DIR, "apple-touch-icon.png"), appleTouch);
console.log(`apple-touch-icon.png: ${appleTouch.length} 字节 (180x180)`);
