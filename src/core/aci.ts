/**
 * AutoCAD 色番号（ACI: AutoCAD Color Index, 1〜255）と RGB の変換。
 * 0 = ByBlock（ブロック色）, 256 = ByLayer（レイヤー色）は色そのものではないので別扱い。
 */

import { $t } from '../i18n/index.ts';
const FIXED: Record<number, [number, number, number]> = {
  1: [255, 0, 0],
  2: [255, 255, 0],
  3: [0, 255, 0],
  4: [0, 255, 255],
  5: [0, 0, 255],
  6: [255, 0, 255],
  7: [255, 255, 255],
  8: [65, 65, 65],
  9: [128, 128, 128],
  250: [51, 51, 51],
  251: [80, 80, 80],
  252: [105, 105, 105],
  253: [130, 130, 130],
  254: [190, 190, 190],
  255: [255, 255, 255],
};

const LEVELS = [1, 0.65, 0.5, 0.3, 0.15];

function hsv(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h / 60) % 6;
  const f = h / 60 - Math.floor(h / 60);
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  const rgb = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i];
  return [Math.floor(rgb[0] * 255), Math.floor(rgb[1] * 255), Math.floor(rgb[2] * 255)];
}

const TABLE: [number, number, number][] = [];
for (let i = 0; i <= 255; i++) {
  if (FIXED[i]) TABLE[i] = FIXED[i];
  else if (i >= 10 && i <= 249) {
    const g = Math.floor((i - 10) / 10);
    const j = (i - 10) % 10;
    TABLE[i] = hsv(g * 15, j % 2 ? 0.5 : 1, LEVELS[j >> 1]);
  } else TABLE[i] = [255, 255, 255];
}

export function aciToRgb(i: number): [number, number, number] {
  return TABLE[Math.abs(Math.round(i))] ?? [255, 255, 255];
}

export function rgbToCss(rgb: number): string {
  return '#' + (rgb & 0xffffff).toString(16).padStart(6, '0');
}

/** 色番号を画面表示用の色に。7番は背景色に応じて白/黒 */
export function aciToCss(i: number, darkBackground: boolean): string {
  if (i === 7 || i === 255) return darkBackground ? '#ffffff' : '#000000';
  const [r, g, b] = aciToRgb(i);
  return `rgb(${r},${g},${b})`;
}

/** RGB に最も近い色番号（1〜255） */
export function nearestAci(rgb: number): number {
  const r = (rgb >> 16) & 255, g = (rgb >> 8) & 255, b = rgb & 255;
  let best = 7;
  let bestD = Infinity;
  for (let i = 1; i <= 255; i++) {
    const [cr, cg, cb] = TABLE[i];
    const d = (cr - r) ** 2 + (cg - g) ** 2 + (cb - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export const ACI_NAMES: Record<number, string> = {
  1: $t`赤`,
  2: $t`黄`,
  3: $t`緑`,
  4: $t`シアン`,
  5: $t`青`,
  6: $t`マゼンタ`,
  7: $t`白/黒`,
  8: $t`濃い灰`,
  9: $t`灰`,
};
