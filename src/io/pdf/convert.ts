/**
 * PDF のページから集めた線・文字（ページの座標 pt）を、CAD の図形にする。SVG の読み込みでも使う（SVG の座標を pt にして渡す）。
 *
 *  - 座標: pt（1/72 インチ）→ 用紙の mm → 縮尺の分母 S を掛けて実寸。ページの回転（/Rotate）も戻す
 *  - 曲線: 円の一部になっているベジェ曲線は円弧に。つながった円弧が一周なら円
 *  - 線: 1 本の直線は線、つながった線・円弧はポリライン（円弧はふくらみ）。ほかの曲線は細かい折れ線
 *  - 塗りつぶし: 三角形・四角形はソリッド、ほかは塗りつぶしのハッチング
 *  - 文字: 同じ行で続いている文字列をつなぐ。縦書きにも対応
 *  - レイヤー: PDF のレイヤー（Optional Content）。なければ「PDF_線」「PDF_塗り」「PDF_文字」に分ける
 *  - 色・線の太さ・破線も、なるべくそのまま写す
 */
import { CadDocument, key } from '../../core/document.ts';
import { aciToRgb, nearestAci } from '../../core/aci.ts';
import { baseProps, LINEWEIGHTS, newId, type Entity, type EntityBase, type PolyVertex, type TextEntity } from '../../core/entities.ts';
import type { Vec2 } from '../../core/geometry.ts';
import type { DrawnPath, DrawnText, PageContent, SubPath } from './content.ts';
import type { PdfPage } from './file.ts';

/** ページの見える範囲と回転（PDF のページ。SVG では回転 0 の仮のページ） */
export type PageBox = Pick<PdfPage, 'box' | 'rotate'>;

/** 1 pt を mm で */
export const PT_MM = 25.4 / 72;

export const LAYER_STROKE = 'PDF_線';
export const LAYER_FILL = 'PDF_塗り';
export const LAYER_TEXT = 'PDF_文字';

/** 元の形式ごとの名前（レイヤーがないときのレイヤー名と、破線の線種の名前） */
export interface SourceNames {
  stroke: string;
  fill: string;
  text: string;
  /** 線種の名前の頭（PDF_1 など）と説明（「PDF の破線 __ __」） */
  dash: string;
}

export const PDF_NAMES: SourceNames = { stroke: LAYER_STROKE, fill: LAYER_FILL, text: LAYER_TEXT, dash: 'PDF' };

export interface ConvertStats {
  counts: Record<string, number>;
  /** 白い線・塗りつぶしで読まなかった数 */
  white: number;
  /** 字の分からなかった数 */
  unknownChars: number;
  /** PDF のレイヤーの数 */
  pdfLayers: number;
}

/** ページの座標 → 図面の座標 */
export interface PageMapping {
  /** 図面の 1 単位あたりの pt（縮尺込み） */
  k: number;
  map(x: number, y: number): [number, number];
  vec(dx: number, dy: number): [number, number];
  /** 表示の向きの用紙の大きさ（mm） */
  widthMm: number;
  heightMm: number;
}

export function pageMapping(page: PageBox, scale: number, offsetX: number, offsetY = 0): PageMapping {
  const [x0, y0, x1, y1] = page.box;
  const W = x1 - x0;
  const H = y1 - y0;
  const k = PT_MM * scale;
  const R = page.rotate;
  const vec = (dx: number, dy: number): [number, number] => {
    switch (R) {
      case 90:
        return [dy * k, -dx * k];
      case 180:
        return [-dx * k, -dy * k];
      case 270:
        return [-dy * k, dx * k];
      default:
        return [dx * k, dy * k];
    }
  };
  const map = (x: number, y: number): [number, number] => {
    const u = x - x0;
    const v = y - y0;
    switch (R) {
      case 90:
        return [offsetX + v * k, offsetY + (W - u) * k];
      case 180:
        return [offsetX + (W - u) * k, offsetY + (H - v) * k];
      case 270:
        return [offsetX + (H - v) * k, offsetY + u * k];
      default:
        return [offsetX + u * k, offsetY + v * k];
    }
  };
  const turned = R === 90 || R === 270;
  return { k, map, vec, widthMm: (turned ? H : W) * PT_MM, heightMm: (turned ? W : H) * PT_MM };
}

// ---------------------------------------------------------------------------
// 線の区切り（ピース）
// ---------------------------------------------------------------------------

/** 線の 1 区間: 終わりの点と、円弧ならその形 */
interface Piece {
  x: number;
  y: number;
  arc?: { cx: number; cy: number; r: number; sweep: number };
}

const TAU = Math.PI * 2;
const normAngle = (a: number): number => ((a % TAU) + TAU) % TAU;

function bez(p: number[], t: number): [number, number] {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]];
}

/** 3 点を通る円 */
function circle3(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): { x: number; y: number; r: number } | null {
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const x = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const y = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return { x, y, r: Math.hypot(ax - x, ay - y) };
}

const distToLine = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const L = Math.hypot(dx, dy);
  if (L < 1e-12) return Math.hypot(px - ax, py - ay);
  return Math.abs((px - ax) * dy - (py - ay) * dx) / L;
};

/**
 * ベジェ曲線（図面の座標の 4 点 [x0 y0 x1 y1 x2 y2 x3 y3]）を区間にする。
 * まっすぐなら直線、円の一部なら円弧、それ以外は折れ線
 */
function curvePieces(p: number[], tol: number, out: Piece[]): void {
  const [x0, y0, , , , , x3, y3] = p;
  const chord = Math.hypot(x3 - x0, y3 - y0);
  const dev = Math.max(distToLine(p[2], p[3], x0, y0, x3, y3), distToLine(p[4], p[5], x0, y0, x3, y3));
  if (dev <= tol) {
    out.push({ x: x3, y: y3 });
    return;
  }
  const [mx, my] = bez(p, 0.5);
  const c = circle3(x0, y0, mx, my, x3, y3);
  if (c && chord > tol) {
    const rt = Math.max(tol, c.r * 0.004);
    let ok = true;
    for (const t of [0.15, 0.3, 0.7, 0.85]) {
      const [qx, qy] = bez(p, t);
      if (Math.abs(Math.hypot(qx - c.x, qy - c.y) - c.r) > rt) {
        ok = false;
        break;
      }
    }
    // 端の接線が半径に直角か（円の一部らしいか）
    if (ok) {
      const t0x = p[2] - x0;
      const t0y = p[3] - y0;
      const L0 = Math.hypot(t0x, t0y);
      if (L0 > 1e-12 && Math.abs((t0x * (x0 - c.x) + t0y * (y0 - c.y)) / (L0 * c.r)) > 0.03) ok = false;
    }
    if (ok) {
      const a0 = Math.atan2(y0 - c.y, x0 - c.x);
      const a3 = Math.atan2(y3 - c.y, x3 - c.x);
      // 円弧の中ほどの点が、弦の右にあれば反時計回り
      const ccw = (mx - x0) * (y3 - y0) - (my - y0) * (x3 - x0) > 0;
      const sweep = ccw ? normAngle(a3 - a0) : -normAngle(a0 - a3);
      if (Math.abs(sweep) > 1e-6 && Math.abs(sweep) < Math.PI * 1.25) {
        out.push({ x: x3, y: y3, arc: { cx: c.x, cy: c.y, r: c.r, sweep } });
        return;
      }
    }
  }
  // 折れ線にする（制御点の折れ線の長さに合わせて分ける）
  const len = Math.hypot(p[2] - x0, p[3] - y0) + Math.hypot(p[4] - p[2], p[5] - p[3]) + Math.hypot(x3 - p[4], y3 - p[5]);
  const n = Math.max(2, Math.min(64, Math.ceil(Math.sqrt(len / tol) / 2)));
  for (let i = 1; i <= n; i++) {
    const [x, y] = bez(p, i / n);
    out.push({ x, y });
  }
}

/** サブパスを区間の並びにする（同じ円の続いた円弧はまとめる） */
function piecesOf(s: SubPath, m: PageMapping, tol: number): { start: [number, number]; pieces: Piece[]; closed: boolean; hadSegments: boolean } {
  const start = m.map(s.x0, s.y0);
  const raw: Piece[] = [];
  let [px, py] = start;
  const d = s.d;
  for (let i = 0; i < d.length; ) {
    if (d[i] === 0) {
      const [x, y] = m.map(d[i + 1], d[i + 2]);
      raw.push({ x, y });
      px = x;
      py = y;
      i += 3;
    } else {
      const [x1, y1] = m.map(d[i + 1], d[i + 2]);
      const [x2, y2] = m.map(d[i + 3], d[i + 4]);
      const [x, y] = m.map(d[i + 5], d[i + 6]);
      curvePieces([px, py, x1, y1, x2, y2, x, y], tol, raw);
      px = x;
      py = y;
      i += 7;
    }
  }
  let closed = s.closed;
  // 閉じる線（終わり → 始め）
  if (closed && Math.hypot(px - start[0], py - start[1]) > tol) raw.push({ x: start[0], y: start[1] });
  // 長さのない区間を除き、続いた同じ円の円弧をまとめる
  const pieces: Piece[] = [];
  let lx = start[0];
  let ly = start[1];
  for (const p of raw) {
    if (!p.arc && Math.hypot(p.x - lx, p.y - ly) <= tol * 0.5) continue;
    const last = pieces[pieces.length - 1];
    if (
      p.arc &&
      last?.arc &&
      Math.sign(p.arc.sweep) === Math.sign(last.arc.sweep) &&
      Math.hypot(p.arc.cx - last.arc.cx, p.arc.cy - last.arc.cy) <= Math.max(tol, last.arc.r * 0.004) &&
      Math.abs(p.arc.r - last.arc.r) <= Math.max(tol, last.arc.r * 0.004) &&
      Math.abs(last.arc.sweep + p.arc.sweep) < TAU + 0.02
    ) {
      last.x = p.x;
      last.y = p.y;
      last.arc.sweep += p.arc.sweep;
    } else pieces.push({ ...p, arc: p.arc ? { ...p.arc } : undefined });
    lx = p.x;
    ly = p.y;
  }
  // 閉じる命令がなくても、始めに戻っていれば閉じた形とみなす
  if (!closed && pieces.length >= 2) {
    const e = pieces[pieces.length - 1];
    if (Math.hypot(e.x - start[0], e.y - start[1]) <= tol) closed = true;
  }
  return { start, pieces, closed, hadSegments: d.length > 0 };
}

/** 区間を点の並びにする（塗りつぶしの境界用。円弧は折れ線） */
function flatten(start: [number, number], pieces: Piece[]): Vec2[] {
  const pts: Vec2[] = [{ x: start[0], y: start[1] }];
  for (const p of pieces) {
    if (p.arc) {
      const { cx, cy, r, sweep } = p.arc;
      const prev = pts[pts.length - 1];
      const a0 = Math.atan2(prev.y - cy, prev.x - cx);
      const n = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
      for (let i = 1; i < n; i++) {
        const a = a0 + (sweep * i) / n;
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
    }
    pts.push({ x: p.x, y: p.y });
  }
  return pts;
}

// ---------------------------------------------------------------------------
// 変換
// ---------------------------------------------------------------------------

const isWhite = (rgb: number): boolean => ((rgb >> 16) & 255) >= 245 && ((rgb >> 8) & 255) >= 245 && (rgb & 255) >= 245;

/** 色 → 色番号（黒は 7 = 白/黒）と、色番号にない色ならトゥルーカラー */
export function colorProps(rgb: number): { color: number; trueColor?: number } {
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  if (r < 40 && g < 40 && b < 40) return { color: 7 };
  const aci = nearestAci(rgb);
  const [ar, ag, ab] = aciToRgb(aci);
  if (ar === r && ag === g && ab === b) return { color: aci };
  return { color: aci, trueColor: rgb & 0xffffff };
}

/** 線の太さ（用紙の mm）→ いちばん近い線の太さ（1/100 mm） */
export function lineweightOf(mm: number): number {
  const v = mm * 100;
  let best = LINEWEIGHTS[0];
  for (const w of LINEWEIGHTS) if (Math.abs(w - v) < Math.abs(best - v)) best = w;
  return best;
}

/** CAD のレイヤー名に使えない記号を置き換える */
export function safeLayerName(name: string): string {
  const s = name.replace(/[<>/\\":;?*|,=`\u0000-\u001f]/g, '_').trim().slice(0, 255);
  return s || '0';
}

export class PdfConverter {
  readonly doc: CadDocument;
  readonly stats: ConvertStats = { counts: {}, white: 0, unknownChars: 0, pdfLayers: 0 };
  private dashTypes = new Map<string, string>();
  private pdfLayerNames = new Set<string>();

  private baseScale: number;
  private names: SourceNames;
  constructor(fileName: string, baseScale: number, names: SourceNames = PDF_NAMES) {
    this.baseScale = baseScale;
    this.names = names;
    this.doc = new CadDocument();
    this.doc.fileName = fileName;
    this.doc.header.ltScale = baseScale;
  }

  addPage(content: PageContent, page: PageBox, scale: number, offsetX: number, withText: boolean, offsetY = 0): PageMapping {
    const m = pageMapping(page, scale, offsetX, offsetY);
    for (const [name, visible] of content.layers) {
      const ln = safeLayerName(name);
      const l = this.doc.ensureLayer(ln, 7);
      if (!visible) l.visible = false;
      if (!this.pdfLayerNames.has(key(ln))) {
        this.pdfLayerNames.add(key(ln));
        this.stats.pdfLayers++;
      }
    }
    const ltScale = scale / this.baseScale;
    // 許す誤差: 用紙の上で 0.01 pt（座標の小数の桁の分）
    const tol = Math.max(m.k * 0.01, 1e-9);
    for (const p of content.paths) this.addPath(p, m, tol, ltScale);
    if (withText) this.addTexts(content.texts, m);
    return m;
  }

  private push(e: Entity): void {
    this.doc.entities.push(e);
    this.stats.counts[e.type] = (this.stats.counts[e.type] ?? 0) + 1;
  }

  private layerFor(layer: string | null, def: string): string {
    const name = layer === null ? def : safeLayerName(layer);
    this.doc.ensureLayer(name, 7);
    return name;
  }

  private addPath(p: DrawnPath, m: PageMapping, tol: number, ltScale: number): void {
    const subs = p.subs.map((s) => piecesOf(s, m, tol));
    if (p.fill) {
      if (isWhite(p.fillRgb)) this.stats.white++;
      else this.addFill(p, subs);
    }
    if (p.stroke) {
      if (isWhite(p.strokeRgb)) {
        this.stats.white++;
        return;
      }
      const base: EntityBase = {
        ...baseProps(this.layerFor(p.layer, this.names.stroke)),
        ...colorProps(p.strokeRgb),
        lineWeight: lineweightOf(p.width * PT_MM),
      };
      if (p.dash) {
        base.lineType = this.dashType(p.dash, p.roundCap);
        base.lineTypeScale = ltScale;
      }
      for (const s of subs) {
        const e = this.strokeEntity(s, base);
        if (e) this.push(e);
      }
    }
  }

  private strokeEntity(s: ReturnType<typeof piecesOf>, base: EntityBase): Entity | null {
    const props = (): EntityBase => ({ ...base, id: newId() });
    const { start, pieces, closed } = s;
    if (!pieces.length) {
      // 長さのない線（丸い端の点として描かれていることが多い）
      if (!s.hadSegments) return null;
      return { ...props(), type: 'point', p: { x: start[0], y: start[1] } };
    }
    if (pieces.length === 1) {
      const pc = pieces[0];
      if (!pc.arc) return closed ? null : { ...props(), type: 'line', p1: { x: start[0], y: start[1] }, p2: { x: pc.x, y: pc.y } };
      const { cx, cy, r, sweep } = pc.arc;
      if (Math.abs(sweep) >= TAU - 0.02) return { ...props(), type: 'circle', c: { x: cx, y: cy }, r };
      const as = Math.atan2(start[1] - cy, start[0] - cx);
      const ae = Math.atan2(pc.y - cy, pc.x - cx);
      return { ...props(), type: 'arc', c: { x: cx, y: cy }, r, a0: normAngle(sweep > 0 ? as : ae), a1: normAngle(sweep > 0 ? ae : as) };
    }
    const vs: PolyVertex[] = [{ x: start[0], y: start[1], bulge: 0 }];
    for (let i = 0; i < pieces.length; i++) {
      const pc = pieces[i];
      vs[vs.length - 1].bulge = pc.arc ? Math.tan(pc.arc.sweep / 4) : 0;
      vs.push({ x: pc.x, y: pc.y, bulge: 0 });
    }
    if (closed) {
      // 最後の点は始めの点と同じなので除く（最後の区間のふくらみは、その前の点に残す）
      vs.pop();
    }
    return { ...props(), type: 'polyline', vertices: vs, closed, width: 0 };
  }

  private addFill(p: DrawnPath, subs: ReturnType<typeof piecesOf>[]): void {
    const base: EntityBase = { ...baseProps(this.layerFor(p.layer, this.names.fill)), ...colorProps(p.fillRgb) };
    const loops = subs.map((s) => flatten(s.start, s.pieces)).filter((l) => l.length >= 3);
    for (const l of loops) {
      const a = l[0];
      const b = l[l.length - 1];
      if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) l.pop();
    }
    const good = loops.filter((l) => l.length >= 3 && Math.abs(area(l)) > 1e-12);
    if (!good.length) return;
    if (good.length === 1 && good[0].length <= 4 && subs.length === 1 && subs[0].pieces.every((pc) => !pc.arc)) {
      const l = good[0];
      const pts = l.length === 3 ? [l[0], l[1], l[2], l[2]] : [l[0], l[1], l[3], l[2]];
      this.push({ ...base, type: 'solid', pts: pts.map((q) => ({ ...q })) });
      return;
    }
    this.push({ ...base, type: 'hatch', pattern: 'SOLID', solid: true, loops: good, patternLines: [], patternAngle: 0, patternScale: 1 });
  }

  /** 破線の長さ（pt）→ 線種の名前（同じ形は同じ線種にする） */
  private dashType(dash: number[], roundCap: boolean): string {
    // 単位の換算の端数（3.9999999…）を落とす
    let d = dash.map((v) => Math.round(v * PT_MM * 1e6) / 1e6);
    if (d.length % 2) d = [...d, ...d];
    const pattern = d.map((v, i) => (i % 2 === 0 ? (v < 0.05 && roundCap ? 0 : Math.max(v, 0)) : -Math.max(v, 0.01)));
    const k = pattern.map((v) => v.toFixed(2)).join(',');
    let name = this.dashTypes.get(k);
    if (!name) {
      name = `${this.names.dash}_${this.dashTypes.size + 1}`;
      this.dashTypes.set(k, name);
      const shape = pattern.map((v) => (v === 0 ? '.' : v > 0 ? '__' : ' ')).join('');
      this.doc.lineTypes.set(key(name), { name, description: `${this.names.dash} の破線 ${shape}`, pattern });
    }
    return name;
  }

  // -------------------------------------------------------------------------
  // 文字
  // -------------------------------------------------------------------------

  private addTexts(texts: DrawnText[], m: PageMapping): void {
    let g: Group | null = null;
    for (const t of texts) {
      this.stats.unknownChars += t.unknown;
      if (g && canJoin(g, t)) {
        const { along } = gaps(g, t);
        const space = along > 0.18 && !isCjk(g.text.slice(-1)) && !isCjk(t.text[0]) && !g.text.endsWith(' ') && !t.text.startsWith(' ');
        g.text += (space ? ' ' : '') + t.text;
        g.ex = t.ex;
        g.ey = t.ey;
      } else {
        if (g) this.flushText(g, m);
        g = { ...t };
      }
    }
    if (g) this.flushText(g, m);
  }

  private flushText(g: Group, m: PageMapping): void {
    const value = g.text.replace(/[\u0000-\u001f]/g, '').trimEnd();
    if (!value.trim()) return;
    const [ax, ay] = m.vec(g.ax, g.ay);
    const [bx, by] = m.vec(g.bx, g.by);
    const la = Math.hypot(ax, ay);
    if (la < 1e-12) return;
    const ux = ax / la;
    const uy = ay / la;
    const h = ux * by - uy * bx;
    const height = Math.abs(h);
    if (height < 1e-9) return;
    let [px, py] = m.map(g.x, g.y);
    let rotation = Math.atan2(uy, ux);
    const along = ux * bx + uy * by;
    const e: TextEntity = {
      ...baseProps(this.layerFor(g.layer, this.names.text)),
      ...colorProps(g.rgb),
      type: 'text',
      p: { x: px, y: py },
      height,
      rotation: normAngle(rotation),
      value,
      widthFactor: Math.round((la / height) * 1000) / 1000 || 1,
      oblique: h > 0 ? Math.atan2(along, h) : 0,
      hAlign: 0,
      vAlign: 0,
      style: 'STANDARD',
    };
    if (g.align && !g.vertical) {
      // 中央・右揃え（SVG の text-anchor）: 揃える点はそのまま
      e.hAlign = g.align;
      e.p2 = { x: px, y: py };
    }
    if (g.vertical) {
      // 縦書き: 字の列の中心の上端 → 基準線の始まり（列の中心から 0.45 字ぶん左）
      px -= ux * 0.45 * height;
      py -= uy * 0.45 * height;
      rotation -= Math.PI / 2;
      e.p = { x: px, y: py };
      e.rotation = normAngle(rotation);
      e.vertical = 'font';
    }
    this.push(e);
  }
}

type Group = DrawnText;

const isCjk = (ch: string | undefined): boolean => !!ch && ch.codePointAt(0)! >= 0x2e80;

/** 前の文字列の終わりから次の文字列の始まりまでの、字の向きに沿ったすき間（along）と、直角のずれ（perp）。文字の大きさ = 1 */
function gaps(g: Group, t: DrawnText): { along: number; perp: number } {
  const em = Math.hypot(g.bx, g.by) || 1;
  const dx = t.x - g.ex;
  const dy = t.y - g.ey;
  if (g.vertical) {
    const ux = g.bx / em;
    const uy = g.by / em;
    return { along: -(dx * ux + dy * uy) / em, perp: (dx * uy - dy * ux) / em };
  }
  const la = Math.hypot(g.ax, g.ay) || 1;
  const ux = g.ax / la;
  const uy = g.ay / la;
  return { along: (dx * ux + dy * uy) / em, perp: (dy * ux - dx * uy) / em };
}

function canJoin(g: Group, t: DrawnText): boolean {
  if (g.vertical !== t.vertical || g.rgb !== t.rgb || g.layer !== t.layer || g.align || t.align) return false;
  const em = Math.hypot(g.bx, g.by);
  if (!(em > 0)) return false;
  if (Math.abs(t.ax - g.ax) + Math.abs(t.ay - g.ay) + Math.abs(t.bx - g.bx) + Math.abs(t.by - g.by) > 0.02 * em) return false;
  const { along, perp } = gaps(g, t);
  // 行（列）が違う
  if (Math.abs(perp) > 0.12) return false;
  if (along >= -0.3 && along <= 0.3) return true;
  // 単語の間のすき間（英数字だけ）
  return along > 0.3 && along <= 1.0 && !isCjk(g.text.slice(-1)) && !isCjk(t.text[0]);
}

function area(l: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < l.length; i++) {
    const a = l[i];
    const b = l[(i + 1) % l.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}
