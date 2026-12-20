/**
 * JWW の読み込み・書き出しで共通に使う対応表。
 *  - Jw_cad の線色（1〜9）と AutoCAD 色番号
 *  - Jw_cad の線種番号と、このソフトの線種名
 *  - レイヤグループ・レイヤ（16×16）と、このソフトのレイヤー名
 *  - 用紙サイズ
 */
import { aciToRgb } from '../../core/aci.ts';
import type { JwwHeader, JwwLinePattern } from './format.ts';

export const HEX = '0123456789ABCDEF';

/** Jw_cad の線色 1〜9 → AutoCAD 色番号（Jw_cad の印刷色に合わせる。9 の補助線色は別扱い） */
export const PEN_TO_ACI = [7, 4, 7, 3, 2, 6, 5, 134, 1, 8];

/** 補助線色（線色9）を表す色。Jw_cad の既定の補助線色と同じ灰色 */
export const AUX_RGB = 0xc0c0c0;

/** AutoCAD 色番号 → Jw_cad の線色（よく使う色だけ。それ以外は近い色を探す） */
const ACI_TO_PEN: Record<number, number> = { 1: 8, 2: 4, 3: 3, 4: 1, 5: 6, 6: 5, 7: 2, 134: 7 };

/** 線色 1〜8 の印刷色（RGB）。近い色を探すときに使う。2（黒）は灰色・白・黒用 */
const PEN_RGB: [number, number][] = [
  [1, 0x00ffff],
  [3, 0x00ff00],
  [4, 0xffff00],
  [5, 0xff00ff],
  [6, 0x0000ff],
  [7, 0x008080],
  [8, 0xff0000],
];

/** Windows の COLORREF（0x00BBGGRR）→ 0xRRGGBB */
export const colorrefToRgb = (c: number): number => ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff);
/** 0xRRGGBB → COLORREF（0x00BBGGRR） */
export const rgbToColorref = colorrefToRgb;

/** RGB に近い Jw_cad の線色（1〜8）。灰色・白・黒は 2 */
export function rgbToPen(rgb: number): number {
  const r = (rgb >> 16) & 255, g = (rgb >> 8) & 255, b = rgb & 255;
  if (Math.max(r, g, b) - Math.min(r, g, b) < 64) return 2;
  let best = 2;
  let bestD = Infinity;
  for (const [pen, c] of PEN_RGB) {
    const d = (((c >> 16) & 255) - r) ** 2 + (((c >> 8) & 255) - g) ** 2 + ((c & 255) - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = pen;
    }
  }
  return best;
}

export function aciToPen(aci: number): number {
  const a = Math.abs(Math.round(aci));
  if (ACI_TO_PEN[a]) return ACI_TO_PEN[a];
  const [r, g, b] = aciToRgb(a);
  return rgbToPen((r << 16) | (g << 8) | b);
}

// ---------------------------------------------------------------- 線種

export interface JwLineTypeName {
  name: string;
  description: string;
}

/** Jw_cad の標準線種（2〜9）・ランダム線（11〜15）・倍長線種（16〜19）の名前 */
export const JW_LINETYPES: Record<number, JwLineTypeName> = {
  2: { name: 'JW_DOT1', description: '点線1（Jw_cad）' },
  3: { name: 'JW_DOT2', description: '点線2（Jw_cad）' },
  4: { name: 'JW_DOT3', description: '点線3（Jw_cad）' },
  5: { name: 'JW_CHAIN1', description: '一点鎖1（Jw_cad）' },
  6: { name: 'JW_CHAIN2', description: '一点鎖2（Jw_cad）' },
  7: { name: 'JW_DCHAIN1', description: '二点鎖1（Jw_cad）' },
  8: { name: 'JW_DCHAIN2', description: '二点鎖2（Jw_cad）' },
  9: { name: 'JW_AUX', description: '補助線種（Jw_cad、印刷されない線）' },
  11: { name: 'JW_RANDOM1', description: 'ランダム線1（Jw_cad、実線で表示）' },
  12: { name: 'JW_RANDOM2', description: 'ランダム線2（Jw_cad、実線で表示）' },
  13: { name: 'JW_RANDOM3', description: 'ランダム線3（Jw_cad、実線で表示）' },
  14: { name: 'JW_RANDOM4', description: 'ランダム線4（Jw_cad、実線で表示）' },
  15: { name: 'JW_RANDOM5', description: 'ランダム線5（Jw_cad、実線で表示）' },
  16: { name: 'JW_LONG6', description: '倍長線種6（Jw_cad）' },
  17: { name: 'JW_LONG7', description: '倍長線種7（Jw_cad）' },
  18: { name: 'JW_LONG8', description: '倍長線種8（Jw_cad）' },
  19: { name: 'JW_LONG9', description: '倍長線種9（Jw_cad）' },
};

/** SXF 拡張線種（30〜62）の線種名 */
export function sxfLineTypeName(name: string): string {
  return 'SXF_' + name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
}

/**
 * Jw_cad の線種パターン（32 ビットの点の並び）を、用紙上の mm の破線パターンにする。
 * 1 ビットの長さは「プリンタ出力ピッチ ÷ 32」mm（SXF 線種の mm 指定と突き合わせて決めた値）。
 */
export function bitsToPattern(p: JwwLinePattern): number[] {
  const n = p.unitDot >= 1 && p.unitDot <= 32 ? p.unitDot : 32;
  const unit = (p.prtPitch > 0 ? p.prtPitch : 10) / 32;
  const bits: number[] = [];
  for (let i = n - 1; i >= 0; i--) bits.push((p.pattern >>> i) & 1);
  if (bits.every((b) => b === 1) || bits.every((b) => b === 0)) return [];
  // 線の部分の始まりから並べる
  let start = 0;
  while (!(bits[start] === 1 && bits[(start + n - 1) % n] === 0)) start++;
  const out: number[] = [];
  let cur = 1;
  let run = 0;
  for (let k = 0; k < n; k++) {
    const b = bits[(start + k) % n];
    if (b === cur) run++;
    else {
      out.push(cur ? run * unit : -run * unit);
      cur = b;
      run = 1;
    }
  }
  out.push(cur ? run * unit : -run * unit);
  // 一番長い線から始まるように並べ替える（一点鎖なら「長い線・空白・点・空白」の順）
  let best = 0;
  for (let i = 0; i < out.length; i += 2) if (out[i] > out[best]) best = i;
  return [...out.slice(best), ...out.slice(0, best)];
}

/** 線種名 → Jw_cad の線種番号（DXF の標準線種は見た目の近いものに置き換える） */
export function lineTypeToPenStyle(name: string, pattern: number[] | undefined, header: JwwHeader): number {
  const n = name.toUpperCase();
  if (n === '' || n === 'CONTINUOUS' || n === 'BYLAYER' || n === 'BYBLOCK') return 1;
  for (const [k, v] of Object.entries(JW_LINETYPES)) if (v.name === n) return Number(k);
  if (n.startsWith('SXF_')) {
    const i = header.sxfLineParams.findIndex((p) => p.name && sxfLineTypeName(p.name) === n);
    if (i >= 0) return 30 + i;
  }
  if (n.startsWith('DOT')) return 2;
  if (n.startsWith('DASHED') || n.startsWith('HIDDEN')) return 3;
  if (n.startsWith('DASHDOT')) return 5;
  if (n.startsWith('CENTER')) return 6;
  if (n.startsWith('DIVIDE')) return 7;
  if (n.startsWith('PHANTOM')) return 8;
  if (!pattern || pattern.length === 0) return 1;
  // 線（点）の数で、破線・一点鎖・二点鎖のどれに近いかを決める
  const marks = pattern.filter((v) => v >= 0).length;
  if (marks <= 1) return 3;
  if (marks === 2) return 5;
  return 7;
}

// ---------------------------------------------------------------- レイヤー

/** このソフトでのレイヤー名（例: グループ 0・レイヤ 2・名前「壁」→「0-2_壁」） */
export function jwLayerName(group: number, layer: number, name: string): string {
  const id = `${HEX[group & 15]}-${HEX[layer & 15]}`;
  const clean = name
    .trim()
    .replace(/[<>/\\":;?*|,=`]/g, '_')
    .replace(/\s+/g, '_');
  return clean ? `${id}_${clean}` : id;
}

/** 「0-2_壁」のような名前なら、グループ・レイヤ番号と名前に分ける */
export function parseJwLayerName(s: string): { group: number; layer: number; name: string } | null {
  const m = /^([0-9A-F])-([0-9A-F])(?:_(.*))?$/i.exec(s);
  if (!m) return null;
  return { group: parseInt(m[1], 16), layer: parseInt(m[2], 16), name: m[3] ?? '' };
}

// ---------------------------------------------------------------- 用紙

export interface PaperSize {
  code: number;
  label: string;
  w: number;
  h: number;
}

/** Jw_cad の用紙サイズ（mm） */
export const PAPER_SIZES: PaperSize[] = [
  { code: 0, label: 'A0', w: 1189, h: 841 },
  { code: 1, label: 'A1', w: 841, h: 594 },
  { code: 2, label: 'A2', w: 594, h: 420 },
  { code: 3, label: 'A3', w: 420, h: 297 },
  { code: 4, label: 'A4', w: 297, h: 210 },
  { code: 8, label: '2A', w: 1682, h: 1189 },
  { code: 9, label: '3A', w: 2378, h: 1682 },
  { code: 10, label: '4A', w: 3364, h: 2378 },
  { code: 11, label: '5A', w: 4756, h: 3364 },
  { code: 12, label: '10m', w: 10000, h: 7073 },
  { code: 13, label: '50m', w: 50000, h: 35366 },
  { code: 14, label: '100m', w: 100000, h: 70732 },
];

export const paperOf = (code: number): PaperSize => PAPER_SIZES.find((p) => p.code === code) ?? PAPER_SIZES[3];

/** よく使う縮尺の分母 */
export const STANDARD_SCALES = [
  1, 2, 5, 10, 20, 25, 30, 40, 50, 60, 100, 150, 200, 250, 300, 400, 500, 600, 1000, 1200, 1500, 2000, 2500, 3000,
  5000, 6000, 10000, 20000, 25000, 50000, 100000,
];

/**
 * 文字が全角か（Jw_cad は半角文字の幅を全角の半分として扱う）。
 * Jw_cad は Shift_JIS で 1 バイトになる文字（ASCII と半角カナ）だけを半角とみなす。
 * 「°」「×」なども Shift_JIS では 2 バイトなので全角。
 */
export function isFullWidth(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  return !(c < 0x80 || (c >= 0xff61 && c <= 0xff9f));
}

/** 文字列の幅を「全角 1、半角 0.5」で数えた値 */
export function textCells(s: string): number {
  let n = 0;
  for (const ch of s) n += isFullWidth(ch) ? 1 : 0.5;
  return n;
}

/**
 * Jw_cad の文字列の長さ（始点から終点まで）。
 * 1文字ごとに（文字幅＋文字間隔）を足し、半角文字はその半分。最後の文字の後ろの間隔は含めない。
 */
export function jwTextSpan(s: string, sizeX: number, spacing: number): number {
  let span = 0;
  let last = 0;
  for (const ch of s) {
    last = isFullWidth(ch) ? 1 : 0.5;
    span += last * (sizeX + spacing);
  }
  return Math.max(0, span - last * spacing);
}

/**
 * 線幅の単位（mm）。Jw_cad の基本設定「線描画の最大幅」が -1 なら 1/100 mm、
 * それ以外はプリンターのドット（多いプリンターの 600 dpi とみなす。1 ドット ≒ 0.042 mm）
 */
export function jwWidthUnitMm(h: JwwHeader): number {
  return h.maxDrawWidth < 0 ? 0.01 : 25.4 / 600;
}

/**
 * 図形の印刷の線幅（用紙の mm）。図形の線幅（Ver.3.51 以降）があればそれ、
 * 0 なら線色ごとの印刷線幅（線色 1〜9）、SXF 拡張線色（100〜356）は 1/100 mm の線幅。決まらなければ undefined
 */
export function jwPenWidthMm(h: JwwHeader, penColor: number, penWidth: number): number | undefined {
  if (penWidth > 0) return penWidth * jwWidthUnitMm(h);
  if (penColor >= 1 && penColor <= 9) {
    const w = h.prtPens[penColor]?.width ?? 0;
    return w > 0 ? w * jwWidthUnitMm(h) : undefined;
  }
  if (penColor >= 100 && penColor <= 356) {
    const w = h.sxfPrtPens[penColor - 100]?.width ?? 0;
    return w > 0 ? w * 0.01 : undefined;
  }
  return undefined;
}

/**
 * 図形の指紋（JWW から読んだ図形が、保存までに変わったかを調べるためのもの）。
 * ID と元の記録を除いた中身を文字列にし、53 ビットのハッシュ（cyrb53）にする
 */
export function jwwEntityKey(e: object): number {
  const s = JSON.stringify(e, (k, v) => (k === 'id' || k === 'jwwSource' ? undefined : v));
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
