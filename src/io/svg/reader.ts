/**
 * SVG の読み込み（図面化）。
 *
 * SVG の形と文字を、PDF の読み込みと同じ形（ページの座標 pt の線・文字）に集め、
 * PDF と同じ変換（src/io/pdf/convert.ts）で CAD の図形にする。
 *
 *  - 形: path（M L H V C S Q T A Z）・rect（角の丸みも）・circle・ellipse・line・polyline・polygon
 *  - 文字: text・tspan（位置 x・y・dx・dy、text-anchor、縦書き writing-mode、基準線の位置）
 *  - グループ g・入れ子の svg・use（symbol も）、transform、viewBox と preserveAspectRatio
 *  - 見た目: 属性・style 属性・<style> の CSS（単純なセレクター）。色・線の太さ・破線・不透明度・表示/非表示
 *  - レイヤー: Inkscape のレイヤー。なければ、名前の付いたいちばん外のグループ（Illustrator のレイヤーなど）
 *  - 単位: width・height が mm などならその大きさ。px は 96 dpi（1 px = 0.2646 mm）
 *  - originalCAD で書き出した SVG は、記録してある縮尺・位置で元の図面の座標に戻す
 *  - 読まないもの: 画像・模様とグラデーションの塗りつぶし・矢印などの印（marker）・切り抜き・フィルター
 */
import type { CadDocument } from '../../core/document.ts';
import type { ImportReport } from '../dxf/reader.ts';
import { mul, type DrawnPath, type DrawnText, type Mat, type PageContent, type SubPath } from '../pdf/content.ts';
import { PdfConverter, PT_MM, type SourceNames } from '../pdf/convert.ts';
import { detectScale, pageLabel, paperName, type PdfPageInfo, type ScaleGuess } from '../pdf/index.ts';
import { inflateRaw } from '../pdf/inflate.ts';
import { SHEET_NS } from '../../plot/svg.ts';
import { IDENT, parseColor, parseDecls, parseLength, parseNumbers, parseTransform, StyleSheet, type LengthContext } from './style.ts';
import { parseXml, textOf, type XmlElement } from './xml.ts';
import { $t } from '../../i18n/index.ts';

/** 1 px（SVG の利用者単位）を pt で */
const PX_PT = 72 / 96;

export const SVG_NAMES: SourceNames = { stroke: 'SVG_線', fill: 'SVG_塗り', text: 'SVG_文字', dash: 'SVG' };

// ---------------------------------------------------------------------------
// ファイルの文字
// ---------------------------------------------------------------------------

/** gzip（.svgz）を解く */
function gunzip(b: Uint8Array): Uint8Array {
  const flags = b[3];
  let p = 10;
  if (flags & 4) p += 2 + (b[p] | (b[p + 1] << 8));
  if (flags & 8) while (p < b.length && b[p++] !== 0);
  if (flags & 16) while (p < b.length && b[p++] !== 0);
  if (flags & 2) p += 2;
  const r = inflateRaw(b.subarray(p));
  if (!r.data.length) throw new Error($t`圧縮された SVG（SVGZ）を展開できません`);
  return r.data;
}

export const isGzip = (b: Uint8Array): boolean => b.length > 18 && b[0] === 0x1f && b[1] === 0x8b && b[2] === 8;

/** SVG の文字列にする（BOM と XML 宣言の encoding を見る） */
function decodeText(bytes: Uint8Array): { text: string; encoding: string } {
  const b = isGzip(bytes) ? gunzip(bytes) : bytes;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(b.subarray(3)), encoding: 'UTF-8' };
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), encoding: 'UTF-16' };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(b.subarray(2)), encoding: 'UTF-16' };
  const head = new TextDecoder('latin1').decode(b.subarray(0, 200));
  const m = /^<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i.exec(head);
  const label = m ? m[1] : 'utf-8';
  try {
    return { text: new TextDecoder(label, { fatal: false }).decode(b), encoding: label.toUpperCase() };
  } catch {
    return { text: new TextDecoder('utf-8').decode(b), encoding: 'UTF-8' };
  }
}

/** 中身が SVG らしいか（先頭の宣言・コメント・DOCTYPE のあとに <svg がある） */
export function looksLikeSvg(bytes: Uint8Array): boolean {
  if (isGzip(bytes)) return false;
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 16384)).replace(/^ï»¿/, '');
  return /^\s*(?:<\?[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^[>]*(?:\[[\s\S]*?\])?\s*>\s*)*<(?:[\w-]+:)?svg[\s>/]/.test(head);
}

// ---------------------------------------------------------------------------
// 見た目（継承する値）
// ---------------------------------------------------------------------------

interface Paint {
  kind: 'none' | 'color' | 'url';
  rgb: number;
  alpha: number;
}

interface Computed {
  fill: Paint;
  stroke: Paint;
  fillOpacity: number;
  strokeOpacity: number;
  /** 書かれたままの値（使う要素の座標で長さにする） */
  strokeWidth: string;
  dash: string;
  lineCap: string;
  fillRule: string;
  /** 文字の大きさ（利用者単位） */
  fontSize: number;
  anchor: string;
  writing: string;
  baseline: string;
  visible: boolean;
  color: number;
  /** 空白をそのまま残すか（xml:space="preserve"・white-space: pre） */
  preserve: boolean;
  layer: string | null;
  /** 矢印などの印（marker）が付く */
  marker: boolean;
}

const INITIAL: Computed = {
  fill: { kind: 'color', rgb: 0, alpha: 1 },
  stroke: { kind: 'none', rgb: 0, alpha: 1 },
  fillOpacity: 1,
  strokeOpacity: 1,
  strokeWidth: '1',
  dash: 'none',
  lineCap: 'butt',
  fillRule: 'nonzero',
  fontSize: 16,
  anchor: 'start',
  writing: 'horizontal-tb',
  baseline: 'auto',
  visible: true,
  color: 0,
  preserve: false,
  layer: null,
  marker: false,
};

/** 見た目の属性として読む名前（presentation attribute） */
const PROPS = new Set([
  'fill',
  'stroke',
  'fill-opacity',
  'stroke-opacity',
  'opacity',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'fill-rule',
  'font-size',
  'font',
  'text-anchor',
  'writing-mode',
  'dominant-baseline',
  'alignment-baseline',
  'visibility',
  'display',
  'color',
  'white-space',
  'marker-start',
  'marker-mid',
  'marker-end',
  'marker',
]);

/** 描かない要素（定義・説明など） */
const SKIP = new Set([
  'defs',
  'symbol',
  'clipPath',
  'mask',
  'pattern',
  'linearGradient',
  'radialGradient',
  'marker',
  'filter',
  'style',
  'script',
  'title',
  'desc',
  'metadata',
  'foreignObject',
  'font',
  'font-face',
  'cursor',
  'view',
  'namedview',
  'animate',
  'animateTransform',
  'animateMotion',
  'set',
]);

const FONT_KEYWORDS: Record<string, number> = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32 };

// ---------------------------------------------------------------------------
// 形（path の d）
// ---------------------------------------------------------------------------

/** 利用者単位の座標で線を組み、ページの座標（pt、下向き +Y）にして SubPath にする */
class PathBuilder {
  readonly subs: SubPath[] = [];
  private cur: SubPath | null = null;
  private m: Mat;
  constructor(m: Mat) {
    this.m = m;
  }
  private tx(x: number, y: number): [number, number] {
    const m = this.m;
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }
  get open(): boolean {
    return this.cur !== null;
  }
  moveTo(x: number, y: number): void {
    const [X, Y] = this.tx(x, y);
    this.cur = { x0: X, y0: Y, d: [], closed: false };
    this.subs.push(this.cur);
  }
  lineTo(x: number, y: number): void {
    if (!this.cur) this.moveTo(x, y);
    const [X, Y] = this.tx(x, y);
    this.cur!.d.push(0, X, Y);
  }
  curveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    const [a, b] = this.tx(x1, y1);
    const [c, d] = this.tx(x2, y2);
    const [e, f] = this.tx(x, y);
    this.cur!.d.push(1, a, b, c, d, e, f);
  }
  close(): void {
    if (this.cur) this.cur.closed = true;
    this.cur = null;
  }
}

/** 楕円弧（終点で指定する形）を 3 次ベジェにする（SVG 仕様の付録 F.6 の計算） */
function arcTo(b: PathBuilder, x1: number, y1: number, rx: number, ry: number, phiDeg: number, large: number, sweep: number, x2: number, y2: number): void {
  if (x1 === x2 && y1 === y2) return;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (rx < 1e-12 || ry < 1e-12) {
    b.lineTo(x2, y2);
    return;
  }
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cos * dx2 + sin * dy2;
  const y1p = -sin * dx2 + cos * dy2;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number): number => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const t1 = ang(1, 0, ux, uy);
  let dt = ang(ux, uy, vx, vy);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const delta = dt / n;
  const k = (4 / 3) * Math.tan(delta / 4);
  const pt = (a: number): [number, number] => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  const dv = (a: number): [number, number] => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
  for (let i = 0; i < n; i++) {
    const a1 = t1 + i * delta;
    const a2 = a1 + delta;
    const p1 = pt(a1);
    const p2 = i === n - 1 ? [x2, y2] : pt(a2);
    const d1 = dv(a1);
    const d2 = dv(a2);
    b.curveTo(p1[0] + k * d1[0], p1[1] + k * d1[1], p2[0] - k * d2[0], p2[1] - k * d2[1], p2[0], p2[1]);
  }
}

/** path の d を読む。読めない所からあとは捨てる（仕様どおり） */
function buildPath(d: string, b: PathBuilder): void {
  let i = 0;
  const n = d.length;
  const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  const skip = (): void => {
    while (i < n && (d[i] === ' ' || d[i] === ',' || d[i] === '\n' || d[i] === '\r' || d[i] === '\t')) i++;
  };
  const num = (): number => {
    skip();
    NUM.lastIndex = i;
    const m = NUM.exec(d);
    if (!m) throw new Error('num');
    i = NUM.lastIndex;
    return parseFloat(m[0]);
  };
  const flag = (): number => {
    skip();
    const c = d[i];
    if (c !== '0' && c !== '1') throw new Error('flag');
    i++;
    return c === '1' ? 1 : 0;
  };
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  // 直前の曲線の 2 つ目の制御点（S・T で使う）
  let lc: [number, number] | null = null;
  let lq: [number, number] | null = null;
  const start = (): void => {
    if (!b.open) b.moveTo(cx, cy);
  };
  try {
    for (;;) {
      skip();
      if (i >= n) break;
      const c = d[i];
      if (/[A-Za-z]/.test(c)) {
        cmd = c;
        i++;
      } else if (!cmd) break;
      else if (cmd === 'M') cmd = 'L';
      else if (cmd === 'm') cmd = 'l';
      else if (cmd === 'Z' || cmd === 'z') break;
      const rel = cmd === cmd.toLowerCase();
      const ox = rel ? cx : 0;
      const oy = rel ? cy : 0;
      let nc: [number, number] | null = null;
      let nq: [number, number] | null = null;
      switch (cmd.toUpperCase()) {
        case 'M': {
          const x = num() + ox;
          const y = num() + oy;
          b.moveTo(x, y);
          cx = sx = x;
          cy = sy = y;
          break;
        }
        case 'L': {
          const x = num() + ox;
          const y = num() + oy;
          start();
          b.lineTo(x, y);
          cx = x;
          cy = y;
          break;
        }
        case 'H': {
          const x = num() + ox;
          start();
          b.lineTo(x, cy);
          cx = x;
          break;
        }
        case 'V': {
          const y = num() + oy;
          start();
          b.lineTo(cx, y);
          cy = y;
          break;
        }
        case 'C': {
          const x1 = num() + ox;
          const y1 = num() + oy;
          const x2 = num() + ox;
          const y2 = num() + oy;
          const x = num() + ox;
          const y = num() + oy;
          start();
          b.curveTo(x1, y1, x2, y2, x, y);
          nc = [x2, y2];
          cx = x;
          cy = y;
          break;
        }
        case 'S': {
          const x2 = num() + ox;
          const y2 = num() + oy;
          const x = num() + ox;
          const y = num() + oy;
          const x1 = lc ? 2 * cx - lc[0] : cx;
          const y1 = lc ? 2 * cy - lc[1] : cy;
          start();
          b.curveTo(x1, y1, x2, y2, x, y);
          nc = [x2, y2];
          cx = x;
          cy = y;
          break;
        }
        case 'Q':
        case 'T': {
          let qx: number;
          let qy: number;
          if (cmd.toUpperCase() === 'Q') {
            qx = num() + ox;
            qy = num() + oy;
          } else {
            qx = lq ? 2 * cx - lq[0] : cx;
            qy = lq ? 2 * cy - lq[1] : cy;
          }
          const x = num() + ox;
          const y = num() + oy;
          start();
          // 2 次ベジェ → 3 次ベジェ
          b.curveTo(cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y);
          nq = [qx, qy];
          cx = x;
          cy = y;
          break;
        }
        case 'A': {
          const rx = num();
          const ry = num();
          const rot = num();
          const la = flag();
          const sw = flag();
          const x = num() + ox;
          const y = num() + oy;
          start();
          arcTo(b, cx, cy, rx, ry, rot, la, sw, x, y);
          cx = x;
          cy = y;
          break;
        }
        case 'Z':
          b.close();
          cx = sx;
          cy = sy;
          break;
        default:
          throw new Error('cmd');
      }
      lc = nc;
      lq = nq;
    }
  } catch {
    // 読めない所で終わり（そこまでの形は使う）
  }
}

const f = (v: number): string => String(v);

// ---------------------------------------------------------------------------
// 読み取り
// ---------------------------------------------------------------------------

interface Meta {
  scale: number;
  cx: number;
  cy: number;
}

interface Viewport {
  w: number;
  h: number;
}

interface Chunk {
  text: string;
  x: number;
  y: number;
  st: Computed;
}

/** viewBox と preserveAspectRatio から、利用者単位 → ビューポートの行列 */
function viewBoxMatrix(vb: number[] | null, par: string | undefined, w: number, h: number): Mat {
  if (!vb || !(vb[2] > 0) || !(vb[3] > 0)) return IDENT;
  let sx = w / vb[2];
  let sy = h / vb[3];
  const p = (par ?? '').trim().split(/\s+/);
  const align = p[0] && p[0] !== 'defer' ? p[0] : (p[1] ?? 'xMidYMid');
  const slice = p.includes('slice');
  if (align !== 'none') sx = sy = slice ? Math.max(sx, sy) : Math.min(sx, sy);
  let tx = -vb[0] * sx;
  let ty = -vb[1] * sy;
  if (align !== 'none') {
    const ex = w - vb[2] * sx;
    const ey = h - vb[3] * sy;
    if (align.includes('xMid')) tx += ex / 2;
    else if (align.includes('xMax')) tx += ex;
    if (align.includes('YMid')) ty += ey / 2;
    else if (align.includes('YMax')) ty += ey;
  }
  return [sx, 0, 0, sy, tx, ty];
}

const viewBoxOf = (el: XmlElement): number[] | null => {
  const v = parseNumbers(el.attrs.get('viewBox'));
  return v.length === 4 ? v : null;
};

/** 自動で付く ID（g123 など）はレイヤー名にしない */
const AUTO_ID = /^(?:g|svg_?|group|layer)[_-]?\d+$/i;

class SvgWalker {
  readonly paths: DrawnPath[] = [];
  readonly texts: DrawnText[] = [];
  readonly layers = new Map<string, boolean>();
  images = 0;
  imageArea = 0;
  patterns = 0;
  markers = 0;
  textPaths = 0;
  invisibleText = 0;
  private ids = new Map<string, XmlElement>();
  private css = new StyleSheet();
  private inkscapeLayers = false;
  private root: XmlElement;
  private useDepth = 0;
  private useStack: XmlElement[] = [];

  constructor(root: XmlElement) {
    this.root = root;
    const scan = (el: XmlElement): void => {
      const id = el.attrs.get('id');
      if (id && !this.ids.has(id)) this.ids.set(id, el);
      if (el.name === 'style') this.css.add(textOf(el));
      if (el.name === 'g' && el.attrs.get('inkscape:groupmode') === 'layer') this.inkscapeLayers = true;
      for (const c of el.children) if (typeof c !== 'string') scan(c);
    };
    scan(root);
  }

  /** 要素に当てる宣言（属性 → CSS → style 属性の順に強くなる） */
  private declsOf(el: XmlElement): Map<string, string> {
    const out = new Map<string, string>();
    for (const [k, v] of el.attrs) if (PROPS.has(k)) out.set(k, v.trim());
    for (const d of this.css.match(el)) for (const [k, v] of d) out.set(k, v);
    const st = el.attrs.get('style');
    if (st) for (const [k, v] of parseDecls(st)) out.set(k, v);
    const xs = el.attrs.get('xml:space');
    if (xs) out.set('xml:space', xs);
    return out;
  }

  private paint(v: string, parent: Paint, color: number): Paint {
    const s = v.trim();
    if (s === 'inherit') return parent;
    if (s === 'none') return { kind: 'none', rgb: 0, alpha: 1 };
    if (s === 'currentColor' || s === 'currentcolor') return { kind: 'color', rgb: color, alpha: 1 };
    if (s.startsWith('url(')) return { kind: 'url', rgb: 0, alpha: 1 };
    const c = parseColor(s);
    if (!c) return parent;
    return c.alpha <= 0 ? { kind: 'none', rgb: 0, alpha: 1 } : { kind: 'color', rgb: c.rgb, alpha: c.alpha };
  }

  private compute(parent: Computed, d: Map<string, string>, vp: Viewport): Computed {
    const s: Computed = { ...parent };
    const g = (k: string): string | undefined => {
      const v = d.get(k);
      return v === undefined || v === 'inherit' ? undefined : v;
    };
    const color = g('color');
    if (color) s.color = parseColor(color)?.rgb ?? s.color;
    const fill = g('fill');
    if (fill) s.fill = this.paint(fill, parent.fill, s.color);
    const stroke = g('stroke');
    if (stroke) s.stroke = this.paint(stroke, parent.stroke, s.color);
    const num01 = (v: string | undefined, def: number): number => {
      if (v === undefined) return def;
      const n = v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v);
      return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : def;
    };
    s.fillOpacity = num01(g('fill-opacity'), s.fillOpacity);
    s.strokeOpacity = num01(g('stroke-opacity'), s.strokeOpacity);
    s.strokeWidth = g('stroke-width') ?? s.strokeWidth;
    s.dash = g('stroke-dasharray') ?? s.dash;
    s.lineCap = g('stroke-linecap') ?? s.lineCap;
    s.fillRule = g('fill-rule') ?? s.fillRule;
    let fs = g('font-size');
    const font = g('font');
    if (!fs && font) fs = /(?:^|\s)([\d.]+(?:px|pt|mm|cm|in|em|%)?)(?:\/[\d.a-z%]+)?\s/i.exec(font + ' ')?.[1];
    if (fs) {
      const ctx: LengthContext = { vw: vp.w, vh: vp.h, fontSize: parent.fontSize };
      const v = FONT_KEYWORDS[fs] ?? (fs.endsWith('%') ? (parseFloat(fs) / 100) * parent.fontSize : parseLength(fs, ctx));
      if (v !== null && v > 0) s.fontSize = v;
    }
    s.anchor = g('text-anchor') ?? s.anchor;
    s.writing = g('writing-mode') ?? s.writing;
    s.baseline = g('dominant-baseline') ?? g('alignment-baseline') ?? s.baseline;
    const vis = g('visibility');
    if (vis) s.visible = vis === 'visible';
    const ws = g('white-space');
    const xs = d.get('xml:space');
    if (ws) s.preserve = /^pre/.test(ws);
    else if (xs) s.preserve = xs === 'preserve';
    const mk = ['marker', 'marker-start', 'marker-mid', 'marker-end'].map(g).filter((v) => v !== undefined);
    if (mk.length) s.marker = mk.some((v) => v !== 'none');
    return s;
  }

  /** レイヤーにするグループなら、その名前 */
  private layerName(el: XmlElement): string | null {
    if (el.name !== 'g') return null;
    if (this.inkscapeLayers) {
      if (el.attrs.get('inkscape:groupmode') !== 'layer') return null;
      return el.attrs.get('inkscape:label') ?? el.attrs.get('id') ?? null;
    }
    if (el.parent !== this.root) return null;
    const name = el.attrs.get('data-name') ?? el.attrs.get('inkscape:label') ?? el.attrs.get('id');
    if (!name || AUTO_ID.test(name)) return null;
    return name;
  }

  walk(el: XmlElement, ctm: Mat, parent: Computed, opacity: number, vp: Viewport): void {
    if (SKIP.has(el.name)) return;
    const d = this.declsOf(el);
    const layer = this.layerName(el);
    const hidden = d.get('display') === 'none';
    if (hidden && !layer) return;
    const st = this.compute(parent, d, vp);
    if (layer) {
      // 非表示のレイヤーも中身は読む（レイヤーを非表示にする）
      const visible = !hidden && st.visible;
      this.layers.set(layer, (this.layers.get(layer) ?? false) || visible);
      st.layer = layer;
      st.visible = true;
    }
    const op = d.get('opacity');
    const ov = op === undefined ? 1 : op.endsWith('%') ? parseFloat(op) / 100 : parseFloat(op);
    const alpha = opacity * (Number.isFinite(ov) ? Math.max(0, Math.min(1, ov)) : 1);
    const ctx: LengthContext = { vw: vp.w, vh: vp.h, fontSize: st.fontSize };
    const len = (k: string, axis: 'x' | 'y' | 'o', def = 0): number => parseLength(el.attrs.get(k), ctx, axis) ?? def;
    const local = el.name === 'svg' ? IDENT : parseTransform(el.attrs.get('transform'));
    const m = mul(local, ctm);

    switch (el.name) {
      case 'svg': {
        // 入れ子の svg（いちばん外の svg は呼ぶ側で行列を作ってある）
        if (el === this.root) {
          this.children(el, m, st, alpha, vp);
          break;
        }
        const w = parseLength(el.attrs.get('width') ?? '100%', ctx, 'x') ?? vp.w;
        const h = parseLength(el.attrs.get('height') ?? '100%', ctx, 'y') ?? vp.h;
        const vb = viewBoxOf(el);
        const inner = mul(mul(viewBoxMatrix(vb, el.attrs.get('preserveAspectRatio'), w, h), [1, 0, 0, 1, len('x', 'x'), len('y', 'y')]), m);
        this.children(el, inner, st, alpha, vb ? { w: vb[2], h: vb[3] } : { w, h });
        break;
      }
      case 'g':
      case 'a':
      case 'switch':
        this.children(el, m, st, alpha, vp);
        break;
      case 'use':
        this.use(el, m, st, alpha, vp, ctx);
        break;
      case 'path':
        this.shape(el.attrs.get('d') ?? '', m, st, alpha, ctx, true);
        break;
      case 'rect': {
        const x = len('x', 'x');
        const y = len('y', 'y');
        const w = len('width', 'x');
        const h = len('height', 'y');
        if (!(w > 0) || !(h > 0)) break;
        let rx = parseLength(el.attrs.get('rx'), ctx, 'x');
        let ry = parseLength(el.attrs.get('ry'), ctx, 'y');
        if (rx === null || rx < 0) rx = ry !== null && ry > 0 ? ry : 0;
        if (ry === null || ry < 0) ry = rx;
        rx = Math.min(rx, w / 2);
        ry = Math.min(ry, h / 2);
        const dd =
          rx > 0 && ry > 0
            ? `M${f(x + rx)} ${f(y)}H${f(x + w - rx)}A${f(rx)} ${f(ry)} 0 0 1 ${f(x + w)} ${f(y + ry)}V${f(y + h - ry)}` +
              `A${f(rx)} ${f(ry)} 0 0 1 ${f(x + w - rx)} ${f(y + h)}H${f(x + rx)}A${f(rx)} ${f(ry)} 0 0 1 ${f(x)} ${f(y + h - ry)}` +
              `V${f(y + ry)}A${f(rx)} ${f(ry)} 0 0 1 ${f(x + rx)} ${f(y)}Z`
            : `M${f(x)} ${f(y)}H${f(x + w)}V${f(y + h)}H${f(x)}Z`;
        this.shape(dd, m, st, alpha, ctx, true);
        break;
      }
      case 'circle':
      case 'ellipse': {
        const cx = len('cx', 'x');
        const cy = len('cy', 'y');
        let rx = el.name === 'circle' ? len('r', 'o') : (parseLength(el.attrs.get('rx'), ctx, 'x') ?? -1);
        let ry = el.name === 'circle' ? rx : (parseLength(el.attrs.get('ry'), ctx, 'y') ?? -1);
        if (rx < 0) rx = ry;
        if (ry < 0) ry = rx;
        if (!(rx > 0) || !(ry > 0)) break;
        const dd = `M${f(cx + rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 1 ${f(cx - rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 1 ${f(cx + rx)} ${f(cy)}Z`;
        this.shape(dd, m, st, alpha, ctx, true);
        break;
      }
      case 'line': {
        const dd = `M${f(len('x1', 'x'))} ${f(len('y1', 'y'))}L${f(len('x2', 'x'))} ${f(len('y2', 'y'))}`;
        this.shape(dd, m, st, alpha, ctx, false);
        break;
      }
      case 'polyline':
      case 'polygon': {
        const p = parseNumbers(el.attrs.get('points'));
        if (p.length < 4) break;
        let dd = `M${f(p[0])} ${f(p[1])}`;
        for (let i = 2; i + 1 < p.length; i += 2) dd += `L${f(p[i])} ${f(p[i + 1])}`;
        if (el.name === 'polygon') dd += 'Z';
        this.shape(dd, m, st, alpha, ctx, true);
        break;
      }
      case 'text':
        this.text(el, m, st, alpha, vp);
        break;
      case 'image': {
        const w = len('width', 'x');
        const h = len('height', 'y');
        this.images++;
        this.imageArea += Math.abs(w * h * (m[0] * m[3] - m[1] * m[2]));
        break;
      }
      default:
        // 知らない要素（Inkscape の独自の要素など）は、中身があれば読む
        if (el.children.some((c) => typeof c !== 'string')) this.children(el, m, st, alpha, vp);
    }
  }

  private children(el: XmlElement, m: Mat, st: Computed, alpha: number, vp: Viewport): void {
    for (const c of el.children) if (typeof c !== 'string') this.walk(c, m, st, alpha, vp);
  }

  private use(el: XmlElement, m: Mat, st: Computed, alpha: number, vp: Viewport, ctx: LengthContext): void {
    const href = el.attrs.get('href') ?? el.attrs.get('xlink:href') ?? '';
    const target = href.startsWith('#') ? this.ids.get(href.slice(1)) : undefined;
    if (!target || this.useStack.includes(target) || this.useDepth > 32) return;
    const x = parseLength(el.attrs.get('x'), ctx, 'x') ?? 0;
    const y = parseLength(el.attrs.get('y'), ctx, 'y') ?? 0;
    const mm = mul([1, 0, 0, 1, x, y], m);
    this.useStack.push(target);
    this.useDepth++;
    try {
      if (target.name === 'symbol' || target.name === 'svg') {
        const w = parseLength(el.attrs.get('width') ?? target.attrs.get('width') ?? '100%', ctx, 'x') ?? vp.w;
        const h = parseLength(el.attrs.get('height') ?? target.attrs.get('height') ?? '100%', ctx, 'y') ?? vp.h;
        const vb = viewBoxOf(target);
        const d = this.declsOf(target);
        const tst = this.compute(st, d, vp);
        const inner = mul(viewBoxMatrix(vb, target.attrs.get('preserveAspectRatio'), w, h), mm);
        this.children(target, inner, tst, alpha, vb ? { w: vb[2], h: vb[3] } : { w, h });
      } else this.walk(target, mm, st, alpha, vp);
    } finally {
      this.useStack.pop();
      this.useDepth--;
    }
  }

  private shape(d: string, m: Mat, st: Computed, alpha: number, ctx: LengthContext, fillable: boolean): void {
    if (!st.visible || alpha <= 0) return;
    const b = new PathBuilder(m);
    buildPath(d, b);
    const subs = b.subs;
    if (!subs.length) return;
    let fill = fillable && st.fill.kind !== 'none' && st.fillOpacity * st.fill.alpha * alpha > 0;
    let stroke = st.stroke.kind !== 'none' && st.strokeOpacity * st.stroke.alpha * alpha > 0;
    if (fill && st.fill.kind === 'url') {
      this.patterns++;
      fill = false;
    }
    if (stroke && st.stroke.kind === 'url') {
      this.patterns++;
      stroke = false;
    }
    if (!fill && !stroke) return;
    const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const w = parseLength(st.strokeWidth, ctx, 'o') ?? 1;
    if (stroke && !(w > 0)) stroke = false;
    if (!fill && !stroke) return;
    if (stroke && st.marker) this.markers++;
    let dash: number[] | null = null;
    if (st.dash && st.dash !== 'none') {
      const v = st.dash.split(/[\s,]+/).filter(Boolean).map((s) => parseLength(s, ctx, 'o') ?? NaN);
      if (v.length && v.every((x) => Number.isFinite(x) && x >= 0) && v.some((x) => x > 0)) dash = v.map((x) => x * scale);
    }
    this.paths.push({
      subs,
      stroke,
      fill,
      evenOdd: st.fillRule === 'evenodd',
      strokeRgb: st.stroke.rgb,
      fillRgb: st.fill.rgb,
      width: w * scale,
      dash,
      roundCap: st.lineCap === 'round',
      layer: st.layer,
    });
  }

  // -------------------------------------------------------------------------
  // 文字
  // -------------------------------------------------------------------------

  private text(el: XmlElement, m: Mat, st: Computed, alpha: number, vp: Viewport): void {
    const chunks: Chunk[] = [];
    let cur: Chunk | null = null;
    let px = 0;
    let py = 0;
    const visit = (node: XmlElement, s: Computed): void => {
      const ctx: LengthContext = { vw: vp.w, vh: vp.h, fontSize: s.fontSize };
      const list = (k: string, axis: 'x' | 'y'): number[] =>
        (node.attrs.get(k) ?? '')
          .trim()
          .split(/[\s,]+/)
          .filter(Boolean)
          .map((v) => parseLength(v, ctx, axis) ?? NaN)
          .filter(Number.isFinite);
      const xs = list('x', 'x');
      const ys = list('y', 'y');
      const dxs = list('dx', 'x');
      const dys = list('dy', 'y');
      if (xs.length || ys.length) {
        if (xs.length) px = xs[0];
        if (ys.length) py = ys[0];
        cur = null;
      }
      if (dxs.length) px += dxs[0];
      if (dys.length && dys[0] !== 0) {
        py += dys[0];
        cur = null;
      }
      for (const c of node.children) {
        if (typeof c === 'string') {
          // 改行は、空白を残すときは空白に、ふだんは消す（タブは空白）
          let t = s.preserve ? c.replace(/[\r\n\t]/g, ' ') : c.replace(/[\r\n]/g, '').replace(/\t/g, ' ');
          if (!s.preserve) t = t.replace(/ {2,}/g, ' ');
          if (!t) continue;
          if (!cur) {
            cur = { text: '', x: px, y: py, st: s };
            chunks.push(cur);
          }
          if (!cur.text.trim()) cur.st = s;
          cur.text += t;
          // 次の字の位置（字の幅は見積もり）
          const adv = advance(t) * s.fontSize;
          if (isVertical(s)) py += adv;
          else px += adv;
        } else if (c.name === 'tspan' || c.name === 'a' || c.name === 'textPath') {
          if (c.name === 'textPath') this.textPaths++;
          const d = this.declsOf(c);
          if (d.get('display') === 'none') continue;
          visit(c, this.compute(s, d, vp));
        }
      }
    };
    visit(el, st);
    for (const c of chunks) this.addChunk(c, m, alpha);
  }

  private addChunk(c: Chunk, m: Mat, alpha: number): void {
    const s = c.st;
    const text = s.preserve ? c.text.replace(/\s+$/, '') : c.text.trim();
    if (!text) return;
    if (!s.visible || alpha <= 0) return;
    let rgb = s.fill.rgb;
    if (s.fill.kind === 'none' || s.fillOpacity * s.fill.alpha <= 0) {
      if (s.stroke.kind === 'color' && s.strokeOpacity > 0) rgb = s.stroke.rgb;
      else {
        this.invisibleText++;
        return;
      }
    } else if (s.fill.kind === 'url') rgb = 0;
    const fs = s.fontSize;
    const vertical = isVertical(s);
    let y = c.y;
    if (!vertical) {
      // 基準線の位置
      const bl = s.baseline;
      if (bl === 'middle' || bl === 'central') y += 0.35 * fs;
      else if (bl === 'hanging' || bl === 'text-before-edge' || bl === 'text-top') y += 0.8 * fs;
      else if (bl === 'mathematical') y += 0.5 * fs;
      else if (bl === 'text-after-edge' || bl === 'ideographic' || bl === 'text-bottom') y -= 0.15 * fs;
    }
    const X = m[0] * c.x + m[2] * y + m[4];
    const Y = m[1] * c.x + m[3] * y + m[5];
    const ax = m[0] * fs;
    const ay = m[1] * fs;
    const bx = -m[2] * fs;
    const by = -m[3] * fs;
    const n = advance(text);
    const t: DrawnText = {
      text,
      x: X,
      y: Y,
      ex: vertical ? X - bx * [...text].length : X + ax * n,
      ey: vertical ? Y - by * [...text].length : Y + ay * n,
      ax,
      ay,
      bx,
      by,
      vertical,
      rgb,
      layer: s.layer,
      unknown: 0,
    };
    if (!vertical && s.anchor === 'middle') t.align = 1;
    else if (!vertical && s.anchor === 'end') t.align = 2;
    this.texts.push(t);
  }
}

const isVertical = (s: Computed): boolean => /^(tb|tb-rl|vertical-rl|vertical-lr)$/.test(s.writing);

/** 文字列の幅の見積もり（文字の大きさ = 1。半角 0.55・全角 1） */
function advance(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += c < 0x1100 || (c >= 0xff61 && c <= 0xff9f) ? 0.55 : 1;
  }
  return w;
}

// ---------------------------------------------------------------------------
// 窓口
// ---------------------------------------------------------------------------

/** 開いた SVG（読み込みの画面と読み込みで使う。SVG は 1 ページ） */
export class SvgSource {
  readonly version: string;
  readonly encoding: string;
  /** originalCAD で書き出したときの縮尺・位置 */
  readonly meta: Meta | null;
  readonly markers: number;
  readonly textPaths: number;
  /** 用紙の大きさ（pt） */
  readonly widthPt: number;
  readonly heightPt: number;
  private c: PageContent;

  constructor(bytes: Uint8Array) {
    const { text, encoding } = decodeText(bytes);
    this.encoding = encoding;
    const root = parseXml(text);
    if (root.name !== 'svg') throw new Error($t`SVG ではありません（いちばん外の要素が <svg> ではありません）`);
    this.version = root.attrs.get('version') ?? '';
    this.meta = findMeta(root);

    // 用紙の大きさ（px）: width・height。% や省略なら viewBox の大きさ
    const vb = viewBoxOf(root);
    const ctx: LengthContext = { vw: vb?.[2] ?? 100, vh: vb?.[3] ?? 100, fontSize: 16 };
    const sizeOf = (k: string): number | null => {
      const v = root.attrs.get(k);
      if (!v || v.trim().endsWith('%')) return null;
      const n = parseLength(v, ctx);
      return n !== null && n > 0 ? n : null;
    };
    let W = sizeOf('width');
    let H = sizeOf('height');
    if (vb && vb[2] > 0 && vb[3] > 0) {
      if (W === null && H === null) {
        W = vb[2];
        H = vb[3];
      } else if (W === null) W = (H! * vb[2]) / vb[3];
      else if (H === null) H = (W * vb[3]) / vb[2];
    }
    const auto = W === null || H === null;
    const w = W ?? 0;
    const h = H ?? 0;
    // 利用者単位 → px → pt（下向き +Y。最後に上向きに直す）
    const rootM = mul(auto ? IDENT : viewBoxMatrix(vb, root.attrs.get('preserveAspectRatio'), w, h), [PX_PT, 0, 0, PX_PT, 0, 0]);
    const walker = new SvgWalker(root);
    walker.walk(root, rootM, { ...INITIAL }, 1, vb ? { w: vb[2], h: vb[3] } : { w: w || 100, h: h || 100 });

    // 大きさの書いてない SVG は、図形の範囲を用紙にする
    let wPt = w * PX_PT;
    let hPt = h * PX_PT;
    if (auto) {
      let mx = 0;
      let my = 0;
      for (const p of walker.paths) {
        for (const s of p.subs) {
          mx = Math.max(mx, s.x0);
          my = Math.max(my, s.y0);
          for (let i = 0; i < s.d.length; ) {
            const k = s.d[i] === 0 ? 3 : 7;
            mx = Math.max(mx, s.d[i + k - 2]);
            my = Math.max(my, s.d[i + k - 1]);
            i += k;
          }
        }
      }
      for (const t of walker.texts) {
        mx = Math.max(mx, t.x, t.ex);
        my = Math.max(my, t.y);
      }
      wPt = Math.max(mx, 1);
      hPt = Math.max(my, 1);
    }
    this.widthPt = wPt;
    this.heightPt = hPt;
    // 上向き +Y に直す
    for (const p of walker.paths) {
      for (const s of p.subs) {
        s.y0 = hPt - s.y0;
        for (let i = 0; i < s.d.length; ) {
          if (s.d[i] === 0) {
            s.d[i + 2] = hPt - s.d[i + 2];
            i += 3;
          } else {
            s.d[i + 2] = hPt - s.d[i + 2];
            s.d[i + 4] = hPt - s.d[i + 4];
            s.d[i + 6] = hPt - s.d[i + 6];
            i += 7;
          }
        }
      }
    }
    for (const t of walker.texts) {
      t.y = hPt - t.y;
      t.ey = hPt - t.ey;
      t.ay = -t.ay;
      t.by = -t.by;
    }
    this.markers = walker.markers;
    this.textPaths = walker.textPaths;
    this.c = {
      paths: walker.paths,
      texts: walker.texts,
      images: walker.images,
      imageArea: walker.imageArea,
      invisibleText: walker.invisibleText,
      patterns: walker.patterns,
      layers: walker.layers,
    };
  }

  get pageCount(): number {
    return 1;
  }

  info(_i = 0): PdfPageInfo {
    const w = this.widthPt * PT_MM;
    const h = this.heightPt * PT_MM;
    return { index: 0, widthMm: w, heightMm: h, paper: paperName(w, h), landscape: w >= h };
  }

  content(_i = 0): PageContent {
    return this.c;
  }

  guessScale(_i = 0): ScaleGuess {
    if (this.meta) return { scale: this.meta.scale, found: null, fromFile: true };
    return detectScale(this.c.texts.map((t) => t.text), this.info().paper) ?? { scale: 1, found: null };
  }
}

/** originalCAD で書き出した SVG の記録（<metadata> の中の sheet） */
function findMeta(root: XmlElement): Meta | null {
  let found: Meta | null = null;
  const scan = (el: XmlElement): void => {
    if (found) return;
    if (el.name === 'sheet' && [...el.attrs].some(([k, v]) => k.startsWith('xmlns') && v === SHEET_NS)) {
      const scale = Number(el.attrs.get('scale'));
      const cx = Number(el.attrs.get('cx'));
      const cy = Number(el.attrs.get('cy'));
      if (scale > 0 && Number.isFinite(cx) && Number.isFinite(cy)) found = { scale, cx, cy };
      return;
    }
    for (const c of el.children) if (typeof c !== 'string') scan(c);
  };
  for (const c of root.children) if (typeof c !== 'string' && c.name === 'metadata') scan(c);
  return found;
}

export interface SvgReadOptions {
  /** 縮尺の分母。省略すると、記録された縮尺か図面の表記から（なければ 1/1） */
  scale?: number;
  /** 文字を読むか（省略時は読む） */
  text?: boolean;
  /** 開いてある SVG（読み込みの画面で使ったもの） */
  source?: SvgSource;
}

export function readSvg(bytes: Uint8Array, fileName: string, opts: SvgReadOptions = {}): { doc: CadDocument; report: ImportReport } {
  const src = opts.source ?? new SvgSource(bytes);
  const guess = src.guessScale();
  const S = opts.scale ?? guess.scale;
  const info = src.info();
  // originalCAD で書き出した SVG で、縮尺が記録と同じなら、元の図面の位置に戻す
  const meta = src.meta && Math.abs(src.meta.scale - S) <= 1e-9 * S ? src.meta : null;
  const ox = meta ? meta.cx - (info.widthMm * S) / 2 : 0;
  const oy = meta ? meta.cy - (info.heightMm * S) / 2 : 0;
  const conv = new PdfConverter(fileName, S, SVG_NAMES);
  const c = src.content();
  conv.addPage(c, { box: [0, 0, src.widthPt, src.heightPt], rotate: 0 }, S, ox, opts.text !== false, oy);
  const doc = conv.doc;
  const st = conv.stats;
  doc.sourceExtras.pdf = { sheets: [{ page: 0, x: ox, y: oy, widthMm: info.widthMm, heightMm: info.heightMm, scale: S, paper: info.paper, kind: 'svg' }] };

  const warnings: string[] = [];
  const how = meta
    ? $t`（originalCAD で書き出したときの縮尺・位置に戻しました）`
    : opts.scale !== undefined
      ? ''
      : guess.found
        ? $t`（図面の「${guess.found}」から）`
        : $t`（縮尺の表記が見つからないので、用紙の大きさのまま）`;
  warnings.push($t`${''}用紙 ${pageLabel(info)}、縮尺 1/${S}${how}で読み込みました`);
  if (st.pdfLayers) warnings.push($t`SVG のレイヤー（グループ）${st.pdfLayers} 個を、そのままレイヤーにしました`);
  else warnings.push($t`レイヤーのない SVG なので、線・塗りつぶし・文字をレイヤー「${SVG_NAMES.stroke}」「${SVG_NAMES.fill}」「${SVG_NAMES.text}」に分けました`);
  if (st.white) warnings.push($t`白い線・塗りつぶし ${st.white} 個は読み込んでいません（紙の上では見えない図形や、下を隠すための塗りつぶしです）`);
  if (c.patterns) warnings.push($t`模様・グラデーションの塗りつぶし ${c.patterns} 個は読み込んでいません`);
  if (src.markers) warnings.push($t`矢印などの印（マーカー）の付いた線 ${src.markers} 本は、印を読み込んでいません（線は読み込みました）`);
  if (src.textPaths) warnings.push($t`線に沿った文字 ${src.textPaths} 個は、まっすぐな文字にしました`);
  if (c.invisibleText) warnings.push($t`見えない文字 ${c.invisibleText} 個は読み込んでいません`);
  if (c.images && !doc.entities.length) throw new Error($t`この SVG には線や文字がなく、画像だけです。画像は CAD の図形にできません`);
  if (!doc.entities.length) throw new Error($t`この SVG には、図形にできる線や文字がありません`);
  if (c.images) warnings.push($t`画像 ${c.images} 個は読み込んでいません`);
  warnings.push($t`SVG は、保存すると DXF・JWW など別の形式になります（SVG への書き出しは、印刷の画面の「SVG で保存」で行います）`);

  const report: ImportReport = {
    format: 'SVG',
    version: src.version,
    encoding: src.encoding,
    counts: st.counts,
    unsupported: {},
    warnings,
  };
  return { doc, report };
}
