/**
 * IGES の共通の部品: 単位・色・線種の表と、値の並び（パラメーター）の読み取り。
 *
 * ファイルは 80 文字の行の並び。73 文字目が区画（S 初め・G 全体の設定・D 図形の目録・P 図形の値・T 終わり）、
 * 74〜80 文字目が区画の中の行番号。文字列は「5HHELLO」のように、長さと H を前に付けて書く（ホレリス）。
 */

/** 単位の番号（全体の設定の 14 番目）→ 名前・1 単位の mm・図面の単位（DXF の $INSUNITS） */
export const IGES_UNITS: Record<number, { name: string; mm: number; ins: number }> = {
  1: { name: 'IN', mm: 25.4, ins: 1 },
  2: { name: 'MM', mm: 1, ins: 4 },
  4: { name: 'FT', mm: 304.8, ins: 2 },
  5: { name: 'MI', mm: 1609344, ins: 3 },
  6: { name: 'M', mm: 1000, ins: 6 },
  7: { name: 'KM', mm: 1e6, ins: 7 },
  8: { name: 'MIL', mm: 0.0254, ins: 8 },
  9: { name: 'UM', mm: 0.001, ins: 13 },
  10: { name: 'CM', mm: 10, ins: 5 },
  11: { name: 'UIN', mm: 0.0000254, ins: 9 },
};

/** 色の番号（1〜8）→ 色 */
export const IGES_COLORS: Record<number, number> = {
  1: 0x000000,
  2: 0xff0000,
  3: 0x00ff00,
  4: 0x0000ff,
  5: 0xffff00,
  6: 0xff00ff,
  7: 0x00ffff,
  8: 0xffffff,
};

/** 線種の番号（2〜5）→ 名前・形（mm。正 = 線、負 = すきま、0 = 点） */
export const IGES_FONTS: Record<number, { name: string; label: string; pattern: number[] }> = {
  2: { name: 'IGES_DASHED', label: '破線', pattern: [3, -1.5] },
  3: { name: 'IGES_PHANTOM', label: '二点鎖線', pattern: [6, -1.5, 0, -1.5, 0, -1.5] },
  4: { name: 'IGES_CENTER', label: '一点鎖線', pattern: [6, -1.5, 0, -1.5] },
  5: { name: 'IGES_DOTTED', label: '点線', pattern: [0, -1.5] },
};

/** 値の並びの 1 つ（数・文字列・空） */
export type Param = number | string | null;

/**
 * 値の並びを読む。pd は値の区切り（ふつうは ,）、rd は終わりの印（ふつうは ;）。
 * 文字列（nH…）は、バイトを 1 文字ずつにした文字列（latin1）のまま返す。
 */
export function parseParams(s: string, pd = ',', rd = ';'): Param[] {
  const out: Param[] = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    // 前の空白を飛ばす
    while (i < n && s[i] === ' ') i++;
    if (i >= n) break;
    const c = s[i];
    if (c === pd || c === rd) {
      out.push(null);
      if (c === rd) return out;
      i++;
      continue;
    }
    // ホレリス: 数字のあとに H
    const m = /^(\d+)\s*H/i.exec(s.slice(i, i + 12));
    if (m) {
      const len = Number(m[1]);
      const start = i + m[0].length;
      out.push(s.slice(start, start + len));
      i = start + len;
      while (i < n && s[i] === ' ') i++;
      if (i < n && s[i] === rd) return out;
      if (i < n && s[i] === pd) i++;
      continue;
    }
    let j = i;
    while (j < n && s[j] !== pd && s[j] !== rd) j++;
    const tok = s.slice(i, j).trim();
    out.push(tok === '' ? null : Number(tok.replace(/[dD]/, 'E')));
    if (j < n && s[j] === rd) return out;
    i = j + 1;
  }
  return out;
}

/** 数（なければ既定の値） */
export const num = (p: Param | undefined, def = 0): number => (typeof p === 'number' && Number.isFinite(p) ? p : def);

/** 数を IGES の書き方に（実数は小数点を付ける） */
export function fmtReal(v: number): string {
  if (!Number.isFinite(v)) return '0.';
  let s = Math.abs(v) < 1e-12 ? '0' : String(Number(v.toPrecision(15)));
  if (/e/i.test(s)) s = s.replace(/e/i, 'D');
  else if (!s.includes('.')) s += '.';
  return s;
}
