/**
 * DGN（MicroStation V7・ISFF）の共通の部品: 数の読み書き・色・線の太さ・線種。
 *
 *  - ファイルは「要素」の並び。要素の先頭 4 バイト: レベル（下位 6 ビット）と複合の印（0x80）、
 *    種類（下位 7 ビット）と削除の印（0x80）、続く語（2 バイト）の数
 *  - 32 ビットの整数は、2 バイトずつリトルエンディアンで、上位の語が先（PDP-11 の並び）
 *  - 小数は VAX の D 形式（8 バイト。指数 8 ビット・仮数 55 ビット）
 */

/** 16 ビット（リトルエンディアン、符号なし） */
export const u16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);

/** 32 ビット（上位の語が先、符号付き） */
export const i32 = (b: Uint8Array, o: number): number => (b[o + 1] << 24) | (b[o] << 16) | (b[o + 3] << 8) | b[o + 2] | 0;

export function putU16(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
}

export function putI32(b: Uint8Array, o: number, v: number): void {
  const u = v >>> 0;
  b[o] = (u >>> 16) & 0xff;
  b[o + 1] = (u >>> 24) & 0xff;
  b[o + 2] = u & 0xff;
  b[o + 3] = (u >>> 8) & 0xff;
}

/** VAX の D 形式の小数 */
export function vax(b: Uint8Array, o: number): number {
  const w0 = u16(b, o);
  const w1 = u16(b, o + 2);
  const w2 = u16(b, o + 4);
  const w3 = u16(b, o + 6);
  const hi = ((w0 << 16) | w1) >>> 0;
  const lo = ((w2 << 16) | w3) >>> 0;
  const exp = (hi >>> 23) & 0xff;
  if (exp === 0) return 0;
  const frac = (hi & 0x7fffff) * 2 ** 32 + lo;
  const v = (1 + frac / 2 ** 55) * 2 ** (exp - 129);
  return hi >>> 31 ? -v : v;
}

const f64 = new DataView(new ArrayBuffer(8));

export function putVax(b: Uint8Array, o: number, v: number): void {
  if (!Number.isFinite(v) || v === 0) {
    for (let i = 0; i < 8; i++) b[o + i] = 0;
    return;
  }
  f64.setFloat64(0, v);
  const bh = f64.getUint32(0);
  const bl = f64.getUint32(4);
  const sign = bh >>> 31;
  let exp = ((bh >>> 20) & 0x7ff) - 894;
  let f55 = ((bh & 0xfffff) * 2 ** 32 + bl) * 8;
  if (exp <= 0) {
    // 小さすぎる値は 0
    for (let i = 0; i < 8; i++) b[o + i] = 0;
    return;
  }
  if (exp > 255) {
    exp = 255;
    f55 = 2 ** 55 - 1;
  }
  const hi = ((sign << 31) | (exp << 23) | Math.floor(f55 / 2 ** 32)) >>> 0;
  const lo = (f55 % 2 ** 32) >>> 0;
  putU16(b, o, hi >>> 16);
  putU16(b, o + 2, hi & 0xffff);
  putU16(b, o + 4, lo >>> 16);
  putU16(b, o + 6, lo & 0xffff);
}

/** 角度の単位（1/360000 度）→ ラジアン */
export const DGN_ANGLE = Math.PI / 180 / 360000;

/** 要素の種類 */
export const T = {
  CELL_LIBRARY: 1,
  CELL_HEADER: 2,
  LINE: 3,
  LINE_STRING: 4,
  GROUP_DATA: 5,
  SHAPE: 6,
  TEXT_NODE: 7,
  DIGITIZER: 8,
  TCB: 9,
  LEVEL_SYMBOLOGY: 10,
  CURVE: 11,
  COMPLEX_CHAIN: 12,
  COMPLEX_SHAPE: 14,
  ELLIPSE: 15,
  ARC: 16,
  TEXT: 17,
  SURFACE: 18,
  SOLID: 19,
  BSPLINE_POLE: 21,
  POINT_STRING: 22,
  CONE: 23,
  BSPLINE_SURFACE: 24,
  BSPLINE_BOUNDARY: 25,
  BSPLINE_KNOT: 26,
  BSPLINE_CURVE: 27,
  BSPLINE_WEIGHT: 28,
  DIMENSION: 33,
  SHARED_CELL_DEF: 34,
  SHARED_CELL: 35,
  TAG_VALUE: 37,
  APPLICATION: 66,
} as const;

/** MicroStation の初めの色表（はじめの 16 色。それより先は近い色の段階で作る） */
const BASE_COLORS = [
  0xffffff, 0x0000ff, 0x00ff00, 0xff0000, 0xffff00, 0xff00ff, 0xff7f00, 0x00ffff, 0x404040, 0xc0c0c0, 0xfe0060, 0xa0e000, 0x00fea0, 0x8000a0, 0xb0b0b0,
  0x00f0f0,
];

/** 色表がないときの 256 色 */
export function defaultColorTable(): number[] {
  const t = BASE_COLORS.slice();
  for (let i = 16; i < 256; i++) {
    // 色相を回し、明るさを 3 段階に
    const h = ((i - 16) % 48) / 48;
    const l = [0.5, 0.35, 0.7, 0.25, 0.85][Math.floor((i - 16) / 48)] ?? 0.5;
    t.push(hsl(h, 1, l));
  }
  return t;
}

function hsl(h: number, s: number, l: number): number {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number): number => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const c = (v: number): number => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return (c(f(h + 1 / 3)) << 16) | (c(f(h)) << 8) | c(f(h - 1 / 3));
}

/** 線の太さ（0〜31）→ mm */
export const weightMm = (w: number): number => 0.13 + w * 0.12;

/** mm → 線の太さ（0〜31） */
export const mmWeight = (mm: number): number => Math.max(0, Math.min(31, Math.round((mm - 0.13) / 0.12)));

/** 線種 1〜7 の形（mm。正 = 線、負 = すきま、0 = 点） */
export const LINE_STYLES: Record<number, { name: string; pattern: number[] }> = {
  1: { name: '点線', pattern: [0, -1.5] },
  2: { name: '破線（中）', pattern: [3, -1.5] },
  3: { name: '破線（長）', pattern: [6, -1.5] },
  4: { name: '一点鎖線', pattern: [6, -1.5, 0, -1.5] },
  5: { name: '破線（短）', pattern: [1.5, -1.5] },
  6: { name: '二点鎖線', pattern: [6, -1.5, 0, -1.5, 0, -1.5] },
  7: { name: '長短の鎖線', pattern: [9, -1.5, 3, -1.5] },
};

/** 色を塗った形の印（属性の結び付けの 0x0041） */
export const FILL_LINKAGE = [0x07, 0x10, 0x41, 0x00, 0x02, 0x08, 0x01, 0x00];
