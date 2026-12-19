/**
 * SVG の見た目の指定を読む: 色・長さ・変換（transform）・CSS（<style> の規則と style 属性）。
 */
import type { Mat } from '../pdf/content.ts';
import { mul } from '../pdf/content.ts';
import type { XmlElement } from './xml.ts';

// ---------------------------------------------------------------------------
// 色
// ---------------------------------------------------------------------------

/** CSS の色の名前（CSS Color Level 4 の 148 色） */
const NAMED_SRC =
  'aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,black:000000,' +
  'blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,' +
  'chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b,' +
  'darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9,darkkhaki:bdb76b,darkmagenta:8b008b,' +
  'darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f,' +
  'darkslateblue:483d8b,darkslategray:2f4f4f,darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,' +
  'deepskyblue:00bfff,dimgray:696969,dimgrey:696969,dodgerblue:1e90ff,firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,' +
  'fuchsia:ff00ff,gainsboro:dcdcdc,ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f,' +
  'grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,' +
  'lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,' +
  'lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,' +
  'lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,lightsteelblue:b0c4de,' +
  'lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,' +
  'mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee,' +
  'mediumspringgreen:00fa9a,mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,' +
  'mistyrose:ffe4e1,moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,' +
  'orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,' +
  'palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,' +
  'purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,' +
  'sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,slateblue:6a5acd,' +
  'slategray:708090,slategrey:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,thistle:d8bfd8,' +
  'tomato:ff6347,turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,yellow:ffff00,yellowgreen:9acd32';

const NAMED = new Map(NAMED_SRC.split(',').map((p) => [p.slice(0, p.indexOf(':')), parseInt(p.slice(p.indexOf(':') + 1), 16)]));

const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

/** 色の値と不透明度（0〜1） */
export interface Color {
  rgb: number;
  alpha: number;
}

function hsl(h: number, s: number, l: number): number {
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return (clamp(f(0) * 255) << 16) | (clamp(f(8) * 255) << 8) | clamp(f(4) * 255);
}

/** CSS の色を読む。読めなければ null。transparent は不透明度 0 */
export function parseColor(s: string): Color | null {
  const v = s.trim().toLowerCase();
  if (v === 'transparent') return { rgb: 0, alpha: 0 };
  const named = NAMED.get(v);
  if (named !== undefined) return { rgb: named, alpha: 1 };
  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    const h = hex[1];
    if (h.length === 3 || h.length === 4) {
      const c = [...h].map((x) => parseInt(x + x, 16));
      return { rgb: (c[0] << 16) | (c[1] << 8) | c[2], alpha: h.length === 4 ? c[3] / 255 : 1 };
    }
    if (h.length === 6 || h.length === 8) {
      return { rgb: parseInt(h.slice(0, 6), 16), alpha: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
    }
    return null;
  }
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(v);
  if (!fn) return null;
  const args = fn[2].split(/[\s,/]+/).filter(Boolean);
  const num = (a: string | undefined, max: number): number => {
    if (a === undefined) return NaN;
    return a.endsWith('%') ? (parseFloat(a) / 100) * max : parseFloat(a);
  };
  const alpha = args.length >= 4 ? Math.max(0, Math.min(1, num(args[3], 1))) : 1;
  if (fn[1].startsWith('rgb')) {
    const [r, g, b] = [num(args[0], 255), num(args[1], 255), num(args[2], 255)];
    if (![r, g, b].every(Number.isFinite)) return null;
    return { rgb: (clamp(r) << 16) | (clamp(g) << 8) | clamp(b), alpha: Number.isFinite(alpha) ? alpha : 1 };
  }
  const hh = parseFloat(args[0]);
  const ss = num(args[1], 1);
  const ll = num(args[2], 1);
  if (![hh, ss, ll].every(Number.isFinite)) return null;
  return { rgb: hsl(((hh % 360) + 360) % 360, ss, ll), alpha: Number.isFinite(alpha) ? alpha : 1 };
}

// ---------------------------------------------------------------------------
// 長さ
// ---------------------------------------------------------------------------

/** 単位 → 利用者単位（px）。1 in = 96 px */
const UNITS: Record<string, number> = { '': 1, px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, q: 96 / 101.6 };

export interface LengthContext {
  /** % の基準（ビューポートの幅・高さ） */
  vw: number;
  vh: number;
  /** em の基準（文字の大きさ） */
  fontSize: number;
}

/** 長さを利用者単位にする。axis は % の基準（x = 幅、y = 高さ、o = 対角） */
export function parseLength(s: string | undefined, ctx: LengthContext, axis: 'x' | 'y' | 'o' = 'o'): number | null {
  if (s === undefined) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(s);
  if (!m) return null;
  const v = parseFloat(m[1]);
  const u = m[2].toLowerCase();
  if (u === '%') {
    const base = axis === 'x' ? ctx.vw : axis === 'y' ? ctx.vh : Math.sqrt((ctx.vw * ctx.vw + ctx.vh * ctx.vh) / 2);
    return (v / 100) * base;
  }
  if (u === 'em') return v * ctx.fontSize;
  if (u === 'ex') return v * ctx.fontSize * 0.5;
  if (u === 'rem') return v * 16;
  const k = UNITS[u];
  return k === undefined ? null : v * k;
}

/** 数の並び（「1,2 3」「1-2」「.5.5」）を読む */
export function parseNumbers(s: string | undefined): number[] {
  if (!s) return [];
  const out: number[] = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  for (let m = re.exec(s); m; m = re.exec(s)) out.push(parseFloat(m[0]));
  return out;
}

// ---------------------------------------------------------------------------
// 変換（transform）
// ---------------------------------------------------------------------------

export const IDENT: Mat = [1, 0, 0, 1, 0, 0];

/** transform 属性を行列にする（「translate(10) rotate(30)」は、点に rotate を先に当てる） */
export function parseTransform(s: string | undefined): Mat {
  if (!s) return IDENT;
  const items: Mat[] = [];
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const a = parseNumbers(m[2]);
    const op = m[1].toLowerCase();
    let t: Mat | null = null;
    if (op === 'matrix' && a.length >= 6) t = [a[0], a[1], a[2], a[3], a[4], a[5]];
    else if (op === 'translate' && a.length >= 1) t = [1, 0, 0, 1, a[0], a[1] ?? 0];
    else if (op === 'scale' && a.length >= 1) t = [a[0], 0, 0, a[1] ?? a[0], 0, 0];
    else if (op === 'rotate' && a.length >= 1) {
      const r = (a[0] * Math.PI) / 180;
      const c = Math.cos(r);
      const sn = Math.sin(r);
      const cx = a[1] ?? 0;
      const cy = a[2] ?? 0;
      // 中心 (cx, cy) のまわりに回す: 中心を原点へ → 回す → 戻す
      t = mul(mul([1, 0, 0, 1, -cx, -cy], [c, sn, -sn, c, 0, 0]), [1, 0, 0, 1, cx, cy]);
    } else if (op === 'skewx' && a.length >= 1) t = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0];
    else if (op === 'skewy' && a.length >= 1) t = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0];
    if (t) items.push(t);
  }
  let m: Mat = IDENT;
  // 後ろに書いたものから先に点に当てる
  for (let i = items.length - 1; i >= 0; i--) m = mul(m, items[i]);
  return m;
}

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------

interface Rule {
  /** 1 つの単純なセレクター（タグ名・.クラス・#ID の組み合わせ） */
  tag: string | null;
  id: string | null;
  classes: string[];
  specificity: number;
  order: number;
  decls: Map<string, string>;
}

/** 「fill: red; stroke-width: 2」を読む */
export function parseDecls(s: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of s.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    const v = part
      .slice(i + 1)
      .replace(/!important/i, '')
      .trim();
    if (k && v) out.set(k, v);
  }
  return out;
}

/** <style> の CSS。単純なセレクター（tag・.class・#id とその組み合わせ）だけを使う */
export class StyleSheet {
  private rules: Rule[] = [];

  add(css: string): void {
    const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf('{', i);
      if (open < 0) break;
      const head = src.slice(i, open).trim();
      // 対応する } を探す（@media などの入れ子は読み飛ばす）
      let depth = 1;
      let j = open + 1;
      for (; j < src.length && depth > 0; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
      }
      const body = src.slice(open + 1, j - 1);
      i = j;
      if (head.startsWith('@')) continue;
      const decls = parseDecls(body);
      for (const sel of head.split(',')) {
        const r = parseSelector(sel.trim());
        if (r) this.rules.push({ ...r, order: this.rules.length, decls });
      }
    }
  }

  /** 要素に当てはまる宣言（弱いものから順） */
  match(el: XmlElement): Map<string, string>[] {
    if (!this.rules.length) return [];
    const id = el.attrs.get('id') ?? null;
    const cls = (el.attrs.get('class') ?? '').split(/\s+/).filter(Boolean);
    const hit = this.rules.filter(
      (r) => (r.tag === null || r.tag === '*' || r.tag === el.name) && (r.id === null || r.id === id) && r.classes.every((c) => cls.includes(c)),
    );
    hit.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
    return hit.map((r) => r.decls);
  }
}

function parseSelector(sel: string): Omit<Rule, 'order' | 'decls'> | null {
  // 子孫・兄弟の組み合わせ、属性・疑似クラスは扱わない
  if (!sel || /[\s>+~[:]/.test(sel)) return null;
  const m = /^([A-Za-z*][\w-]*)?((?:[.#][\w-]+)*)$/.exec(sel);
  if (!m) return null;
  const tag = m[1] ?? null;
  let id: string | null = null;
  const classes: string[] = [];
  for (const p of m[2].match(/[.#][\w-]+/g) ?? []) {
    if (p[0] === '#') id = p.slice(1);
    else classes.push(p.slice(1));
  }
  const specificity = (id ? 10000 : 0) + classes.length * 100 + (tag && tag !== '*' ? 1 : 0);
  return { tag: tag ? tag.replace(/^svg:/, '') : null, id, classes, specificity };
}
