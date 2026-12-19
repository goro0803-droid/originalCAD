/**
 * 描画。
 * 図面を「表示リスト」（色・線種ごとにまとめた Path2D）に変換しておき、
 * 毎フレームはそれを Canvas に描くだけにして高速化している。
 * 座標は表示リストの原点（origin）からの相対値で持ち、大きな座標値でも表示が揺れないようにする。
 */
import { aciToCss, nearestAci, rgbToCss } from '../core/aci.ts';
import { blockEntities } from '../core/attdef.ts';
import { ellipsePoints, splinePoints } from '../core/curves.ts';
import { key, type CadDocument } from '../core/document.ts';
import { BYBLOCK, BYLAYER, LW_BYBLOCK, LW_BYLAYER, LW_DEFAULT, type Entity, type HatchEntity } from '../core/entities.ts';
import {
  angleOf,
  apply,
  applyVec,
  arcPoints,
  bulgeToArc,
  compose,
  det,
  IDENTITY,
  insertMatrix,
  isUniform,
  len,
  polar,
  scaleOf,
  sweepAngle,
  TAU,
  type Mat,
  type Vec2,
} from '../core/geometry.ts';
import { hatchSegments, type Segment } from '../core/hatch.ts';
import { MAX_DEPTH } from '../core/prims.ts';
import { estimateWidth, glyphRuns, type Measure, type TextRun } from '../core/textlayout.ts';
import type { Viewport } from './viewport.ts';

export const FONT_FAMILY = '"MS Gothic", "ＭＳ ゴシック", "Yu Gothic", "Meiryo", sans-serif';

/**
 * 線の入れ物。画面では Canvas の Path2D、印刷・PDF では記録用の入れ物（plot/path.ts）を使う
 */
export interface PathLike {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  /** Canvas の arc と同じ（ccw=true で角度の減る向き） */
  arc(x: number, y: number, r: number, a0: number, a1: number, ccw?: boolean): void;
  closePath(): void;
}

export interface StrokeGroup {
  css: string;
  /** 色番号（1〜255。印刷スタイル表 CTB で使う） */
  aci: number;
  /** 印刷スタイル名（印刷スタイル表 STB で使う） */
  ps: string;
  /** 線の太さ（1/100 mm。-3 は既定。ByLayer・ByBlock はたどった先の値） */
  lw: number;
  dash: number[] | null;
  width: number;
  path: PathLike;
}

export interface FillGroup {
  css: string;
  aci: number;
  ps: string;
  lw: number;
  path: PathLike;
}

export interface TextItem {
  x: number;
  y: number;
  rot: number;
  h: number;
  wf: number;
  oblique: number;
  value: string;
  align: CanvasTextAlign;
  baseline: CanvasTextBaseline;
  css: string;
  aci: number;
  ps: string;
  lw: number;
  fitWidth?: number;
  fitMode?: 'fit' | 'aligned';
  mirror: boolean;
  /** 画面外判定用のおおよその半径（図面単位） */
  r: number;
}

export class DisplayList {
  strokes = new Map<string, StrokeGroup>();
  fills = new Map<string, FillGroup>();
  texts: TextItem[] = [];
  points: { x: number; y: number; css: string; aci: number; ps: string; lw: number }[] = [];
  origin: Vec2;
  private makePath: () => PathLike;

  constructor(origin: Vec2, makePath: () => PathLike = () => new Path2D()) {
    this.origin = origin;
    this.makePath = makePath;
  }

  stroke(pen: Pen, dash: number[] | null, width: number): PathLike {
    const k = `${pen.css}|${pen.aci}|${pen.ps}|${pen.lw}|${dash ? dash.join(',') : ''}|${width}`;
    let g = this.strokes.get(k);
    if (!g) {
      g = { css: pen.css, aci: pen.aci, ps: pen.ps, lw: pen.lw, dash, width, path: this.makePath() };
      this.strokes.set(k, g);
    }
    return g.path;
  }

  fill(pen: Pen): PathLike {
    const k = `${pen.css}|${pen.aci}|${pen.ps}|${pen.lw}`;
    let g = this.fills.get(k);
    if (!g) {
      g = { css: pen.css, aci: pen.aci, ps: pen.ps, lw: pen.lw, path: this.makePath() };
      this.fills.set(k, g);
    }
    return g.path;
  }
}

/** 描く色（画面の色と、印刷で使う色番号 1〜255・印刷スタイル名・線の太さ） */
export interface Pen {
  css: string;
  aci: number;
  ps: string;
  /** 線の太さ（1/100 mm。-3 は既定） */
  lw: number;
}

export interface BuildOptions {
  dark: boolean;
  /** すべてをこの色で描く（選択表示・仮線用） */
  override?: string;
  origin?: Vec2;
  measure?: Measure;
  /** 線の入れ物を作る関数（印刷・PDF 用。省略時は Canvas の Path2D） */
  makePath?: () => PathLike;
  /** すべての図形に掛ける変換（ビューポートの中身: モデル空間 → 用紙） */
  matrix?: Mat;
  /** 描かないレイヤー（大文字。ビューポートだけで非表示にしたレイヤー） */
  hiddenLayers?: Set<string>;
}

interface Ctx {
  m: Mat;
  uniform: boolean;
  s: number;
  mirrored: boolean;
  /** ブロック内のレイヤー0の図形が引き継ぐレイヤー */
  blockLayer: string | null;
  byBlockPen: Pen | null;
  byBlockLt: string | null;
  depth: number;
}

const ROOT: Ctx = {
  m: IDENTITY,
  uniform: true,
  s: 1,
  mirrored: false,
  blockLayer: null,
  byBlockPen: null,
  byBlockLt: null,
  depth: 0,
};

export function buildDisplayList(doc: CadDocument, entities: Iterable<Entity>, opts: BuildOptions): DisplayList {
  const b = new Builder(doc, opts);
  const m = opts.matrix;
  const root: Ctx = m ? { ...ROOT, m, uniform: isUniform(m), s: scaleOf(m), mirrored: det(m) < 0 } : ROOT;
  for (const e of entities) b.entity(e, root);
  return b.dl;
}

const hatchCache = new WeakMap<HatchEntity, Segment[] | null>();

/** トゥルーカラーに近い色番号（同じ色を何度も探さないように覚えておく） */
const nearestCache = new Map<number, number>();
function nearestAciCached(rgb: number): number {
  let v = nearestCache.get(rgb);
  if (v === undefined) {
    v = nearestAci(rgb);
    nearestCache.set(rgb, v);
  }
  return v;
}

/** 色番号として使える値（1〜255）か */
const isAci = (c: number): boolean => Number.isInteger(c) && c >= 1 && c <= 255;

function withAlpha(css: string, a: number): string {
  if (css.startsWith('#')) {
    const v = parseInt(css.slice(1), 16);
    return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
  }
  return css.replace(/^rgb\(([^)]+)\)$/, `rgba($1,${a})`);
}

class Builder {
  dl: DisplayList;
  private doc: CadDocument;
  private opts: BuildOptions;
  private O: Vec2;
  private fg: string;
  private measure: Measure;

  constructor(doc: CadDocument, opts: BuildOptions) {
    this.doc = doc;
    this.opts = opts;
    this.O = opts.origin ?? { x: 0, y: 0 };
    this.dl = new DisplayList(this.O, opts.makePath);
    this.fg = opts.dark ? '#ffffff' : '#000000';
    this.measure = opts.measure ?? estimateWidth;
  }

  private layerName(e: Entity, ctx: Ctx): string {
    return e.layer === '0' && ctx.blockLayer ? ctx.blockLayer : e.layer;
  }

  private visible(e: Entity, ctx: Ctx): boolean {
    if (this.opts.hiddenLayers?.size && this.opts.hiddenLayers.has(key(this.layerName(e, ctx)))) return false;
    const L = this.doc.getLayer(this.layerName(e, ctx));
    return !L || (L.visible && !L.frozen);
  }

  private color(e: Entity, ctx: Ctx): string {
    if (this.opts.override) return this.opts.override;
    if (e.trueColor !== undefined) return rgbToCss(e.trueColor);
    if (e.color === BYBLOCK) return ctx.byBlockPen?.css ?? this.fg;
    if (e.color === BYLAYER) {
      const L = this.doc.getLayer(this.layerName(e, ctx));
      if (!L) return this.fg;
      return L.trueColor !== undefined ? rgbToCss(L.trueColor) : aciToCss(L.color, this.opts.dark);
    }
    return aciToCss(e.color, this.opts.dark);
  }

  /**
   * 色番号（1〜255）。ByLayer・ByBlock はたどった先の番号。
   * トゥルーカラーだけの図形は、いちばん近い色番号にする（AutoCAD の CTB と同じ考え方）
   */
  private aciOf(e: Entity, ctx: Ctx): number {
    if (isAci(e.color)) return e.color;
    if (e.trueColor !== undefined) return nearestAciCached(e.trueColor);
    if (e.color === BYBLOCK) return ctx.byBlockPen?.aci ?? 7;
    if (e.color === BYLAYER) {
      const L = this.doc.getLayer(this.layerName(e, ctx));
      if (!L) return 7;
      const c = Math.abs(L.color);
      if (isAci(c)) return c;
      return L.trueColor !== undefined ? nearestAciCached(L.trueColor) : 7;
    }
    return 7;
  }

  /** 印刷スタイル名。ByLayer はレイヤーの印刷スタイル（なければ Normal）、ByBlock はブロック参照の印刷スタイル */
  private plotStyleOf(e: Entity, ctx: Ctx): string {
    const p = e.plotStyle;
    const u = p?.toUpperCase();
    if (!p || u === 'BYLAYER') return this.doc.getLayer(this.layerName(e, ctx))?.plotStyle || 'Normal';
    if (u === 'BYBLOCK') return ctx.byBlockPen?.ps ?? 'Normal';
    return p;
  }

  /** 線の太さ（1/100 mm）。ByLayer はレイヤーの太さ、ByBlock はブロック参照の太さ、分からなければ既定（-3） */
  private lineWeightOf(e: Entity, ctx: Ctx): number {
    const w = e.lineWeight ?? LW_BYLAYER;
    if (w === LW_BYLAYER) {
      const L = this.doc.getLayer(this.layerName(e, ctx))?.lineWeight;
      return L !== undefined && L >= 0 ? L : LW_DEFAULT;
    }
    if (w === LW_BYBLOCK) return ctx.byBlockPen?.lw ?? LW_DEFAULT;
    return w >= 0 ? w : LW_DEFAULT;
  }

  private ltName(e: Entity, ctx: Ctx): string | null {
    const u = (e.lineType || 'BYLAYER').toUpperCase();
    if (u === 'BYBLOCK') return ctx.byBlockLt;
    if (u === 'BYLAYER') return this.doc.getLayer(this.layerName(e, ctx))?.lineType ?? null;
    return e.lineType;
  }

  /** 線種パターンを Canvas の setLineDash 用（線, 空白, 線, 空白 …）に変換 */
  private dash(e: Entity, ctx: Ctx): number[] | null {
    if (this.opts.override) return null;
    const name = this.ltName(e, ctx);
    if (!name) return null;
    const lt = this.doc.getLineType(name);
    if (!lt || !lt.pattern.length) return null;
    const k = (this.doc.header.ltScale || 1) * (e.lineTypeScale || 1) * ctx.s;
    const total = lt.pattern.reduce((s, v) => s + Math.abs(v), 0);
    if (total <= 0) return null;
    const seq: number[] = [];
    let lastDash: boolean | null = null;
    for (const v of lt.pattern) {
      const isDash = v >= 0;
      const l = (isDash ? (v === 0 ? total * 0.015 : v) : -v) * k;
      if (lastDash === null && !isDash) {
        seq.push(0);
        lastDash = true;
      }
      if (lastDash === isDash) seq[seq.length - 1] += l;
      else seq.push(l);
      lastDash = isDash;
    }
    if (seq.length % 2 === 1) seq.push(0);
    return seq.map((v) => Number(v.toPrecision(6)));
  }

  private P(ctx: Ctx, p: Vec2): Vec2 {
    const q = apply(ctx.m, p);
    return { x: q.x - this.O.x, y: q.y - this.O.y };
  }

  private polyPath(path: PathLike, ctx: Ctx, pts: Vec2[], closed: boolean): void {
    if (pts.length < 2) return;
    const a = this.P(ctx, pts[0]);
    path.moveTo(a.x, a.y);
    for (let i = 1; i < pts.length; i++) {
      const q = this.P(ctx, pts[i]);
      path.lineTo(q.x, q.y);
    }
    if (closed) path.closePath();
  }

  /** 角度 start から end まで（ccw=反時計回り）の円弧をパスに加える */
  private arcPath(path: PathLike, ctx: Ctx, c: Vec2, r: number, start: number, end: number, ccw: boolean, first: boolean): void {
    if (ctx.uniform) {
      const C = this.P(ctx, c);
      const S = this.P(ctx, polar(c, r, start));
      const E = this.P(ctx, polar(c, r, end));
      if (first) path.moveTo(S.x, S.y);
      const worldCcw = ccw !== ctx.mirrored;
      path.arc(C.x, C.y, r * ctx.s, angleOf(C, S), angleOf(C, E), !worldCcw);
    } else {
      const sw = ccw ? sweepAngle(start, end) : -sweepAngle(end, start);
      const pts = arcPoints(c, r, start, sw, 96);
      const q0 = this.P(ctx, pts[0]);
      if (first) path.moveTo(q0.x, q0.y);
      else path.lineTo(q0.x, q0.y);
      for (let i = 1; i < pts.length; i++) {
        const q = this.P(ctx, pts[i]);
        path.lineTo(q.x, q.y);
      }
    }
  }

  private circlePath(path: PathLike, ctx: Ctx, c: Vec2, r: number): void {
    if (ctx.uniform) {
      const C = this.P(ctx, c);
      const R = r * ctx.s;
      path.moveTo(C.x + R, C.y);
      path.arc(C.x, C.y, R, 0, TAU);
    } else this.polyPath(path, ctx, arcPoints(c, r, 0, TAU, 96), true);
  }

  private addRun(run: TextRun, pen: Pen, ctx: Ctx): void {
    const A = apply(ctx.m, run.p);
    const dir = applyVec(ctx.m, { x: Math.cos(run.rot), y: Math.sin(run.rot) });
    const dl = len(dir) || 1;
    const hs = Math.abs(det(ctx.m)) / dl; // 高さ方向の倍率
    const h = run.h * hs;
    this.dl.texts.push({
      x: A.x,
      y: A.y,
      rot: Math.atan2(dir.y, dir.x),
      h,
      wf: (run.wf * dl) / (hs || 1),
      oblique: run.oblique,
      value: run.value,
      align: run.align,
      baseline: run.baseline,
      css: pen.css,
      aci: pen.aci,
      ps: pen.ps,
      lw: pen.lw,
      fitWidth: run.fitWidth !== undefined ? run.fitWidth * dl : undefined,
      fitMode: run.fitMode,
      mirror: ctx.mirrored,
      r: h * (run.value.length * Math.max(1, run.wf) + 2) + (run.fitWidth ?? 0) * dl,
    });
  }

  entity(e: Entity, ctx: Ctx): void {
    if (!this.visible(e, ctx)) return;
    const pen: Pen = { css: this.color(e, ctx), aci: this.aciOf(e, ctx), ps: this.plotStyleOf(e, ctx), lw: this.lineWeightOf(e, ctx) };
    switch (e.type) {
      case 'line': {
        const path = this.dl.stroke(pen, this.dash(e, ctx), 0);
        const a = this.P(ctx, e.p1);
        const b = this.P(ctx, e.p2);
        path.moveTo(a.x, a.y);
        path.lineTo(b.x, b.y);
        break;
      }
      case 'circle':
        this.circlePath(this.dl.stroke(pen, this.dash(e, ctx), 0), ctx, e.c, e.r);
        break;
      case 'arc': {
        const path = this.dl.stroke(pen, this.dash(e, ctx), 0);
        if (sweepAngle(e.a0, e.a1) >= TAU - 1e-12) this.circlePath(path, ctx, e.c, e.r);
        else this.arcPath(path, ctx, e.c, e.r, e.a0, e.a1, true, true);
        break;
      }
      case 'polyline': {
        const v = e.vertices;
        if (v.length < 2) break;
        const path = this.dl.stroke(pen, this.dash(e, ctx), e.width * ctx.s);
        const a = this.P(ctx, v[0]);
        path.moveTo(a.x, a.y);
        const n = e.closed ? v.length : v.length - 1;
        for (let i = 0; i < n; i++) {
          const p = v[i];
          const q = v[(i + 1) % v.length];
          if (Math.abs(p.bulge) < 1e-12) {
            const Q = this.P(ctx, q);
            path.lineTo(Q.x, Q.y);
          } else {
            const { arc, ccw } = bulgeToArc(p, q, p.bulge);
            this.arcPath(path, ctx, arc.c, arc.r, angleOf(arc.c, p), angleOf(arc.c, q), ccw, false);
          }
        }
        if (e.closed) path.closePath();
        break;
      }
      case 'ellipse':
        this.polyPath(this.dl.stroke(pen, this.dash(e, ctx), 0), ctx, ellipsePoints(e), false);
        break;
      case 'spline':
        this.polyPath(this.dl.stroke(pen, this.dash(e, ctx), 0), ctx, splinePoints(e), e.closed);
        break;
      case 'text':
        if (e.invisible) break;
        for (const run of glyphRuns(e, this.measure)) this.addRun(run, pen, ctx);
        break;
      case 'mtext':
        for (const run of glyphRuns(e, this.measure)) this.addRun(run, pen, ctx);
        break;
      case 'point': {
        const q = apply(ctx.m, e.p);
        this.dl.points.push({ x: q.x, y: q.y, css: pen.css, aci: pen.aci, ps: pen.ps, lw: pen.lw });
        break;
      }
      case 'solid': {
        const q = e.pts;
        this.polyPath(this.dl.fill(pen), ctx, q.length >= 4 ? [q[0], q[1], q[3], q[2]] : q, true);
        break;
      }
      case 'insert': {
        const blk = this.doc.getBlock(e.block);
        if (blk && ctx.depth < MAX_DEPTH) {
          const lt = this.ltName(e, ctx);
          for (let r = 0; r < Math.max(1, e.rows); r++) {
            for (let c = 0; c < Math.max(1, e.cols); c++) {
              const m = compose(
                ctx.m,
                insertMatrix(e.p, e.sx, e.sy, e.rotation, blk.base, c * e.colSpacing, r * e.rowSpacing),
              );
              const sub = this.child(m, e, ctx, pen, lt);
              for (const be of blockEntities(blk)) this.entity(be, sub);
            }
          }
        }
        for (const a of e.attribs) this.entity(a, ctx);
        break;
      }
      case 'dimension': {
        const blk = this.doc.getBlock(e.block);
        if (blk && ctx.depth < MAX_DEPTH) {
          const sub = this.child(compose(ctx.m, e.blockTransform ?? IDENTITY), e, ctx, pen, this.ltName(e, ctx));
          for (const be of blk.entities) this.entity(be, sub);
        } else {
          const path = this.dl.stroke(pen, null, 0);
          const a = this.P(ctx, e.p13);
          const b = this.P(ctx, e.p14);
          path.moveTo(a.x, a.y);
          path.lineTo(b.x, b.y);
        }
        break;
      }
      case 'viewport': {
        const path = this.dl.stroke(pen, this.dash(e, ctx), 0);
        this.polyPath(path, ctx, [
        { x: e.c.x - e.w / 2, y: e.c.y - e.h / 2 },
        { x: e.c.x + e.w / 2, y: e.c.y - e.h / 2 },
        { x: e.c.x + e.w / 2, y: e.c.y + e.h / 2 },
        { x: e.c.x - e.w / 2, y: e.c.y + e.h / 2 },
      ], true);
        break;
      }
      case 'hatch': {
        if (e.solid) {
          const path = this.dl.fill(pen);
          for (const loop of e.loops) this.polyPath(path, ctx, loop, true);
          break;
        }
        let segs = hatchCache.get(e);
        if (segs === undefined) {
          segs = hatchSegments(e.loops, e.patternLines);
          hatchCache.set(e, segs);
        }
        if (segs === null || (segs.length === 0 && e.patternLines.length === 0)) {
          // 模様が細かすぎる／模様データがない → 薄い塗りつぶしで代用
          const path = this.dl.fill({ ...pen, css: withAlpha(pen.css, 0.25) });
          for (const loop of e.loops) this.polyPath(path, ctx, loop, true);
        } else {
          const path = this.dl.stroke(pen, null, 0);
          for (const [a, b] of segs) {
            const A = this.P(ctx, a);
            const B = this.P(ctx, b);
            path.moveTo(A.x, A.y);
            path.lineTo(B.x, B.y);
          }
        }
        break;
      }
    }
  }

  private child(m: Mat, e: Entity, parent: Ctx, pen: Pen, lt: string | null): Ctx {
    return {
      m,
      uniform: isUniform(m),
      s: scaleOf(m),
      mirrored: det(m) < 0,
      blockLayer: this.layerName(e, parent),
      byBlockPen: pen,
      byBlockLt: lt,
      depth: parent.depth + 1,
    };
  }
}

export interface DrawOptions {
  dpr: number;
  /** 線の太さ（画面ピクセル）。いちばん細い太さ */
  lineWidthPx?: number;
  /**
   * 線の太さを表示するとき（AutoCAD の LWDISPLAY）、図形の線の太さ 1 mm を何ピクセルで描くか。
   * モデルは画面の拡大に関係なく一定（lwRound で整数のピクセルに丸める）、レイアウトは用紙の 1 mm の大きさ
   */
  lwPxPerMm?: number;
  lwRound?: boolean;
}

/** 線の太さが「既定」の図形の太さ（AutoCAD の LWDEFAULT の初期値 0.25 mm） */
export const LW_DEFAULT_MM = 0.25;

/** 線の太さ（1/100 mm。-3 は既定）を、画面のピクセルにする。0.00 mm と細い線は 1 ピクセル */
export function lineweightPx(lw: number, pxPerMm: number, round: boolean): number {
  if (lw === 0) return 1;
  const mm = lw > 0 ? lw / 100 : LW_DEFAULT_MM;
  const px = mm * pxPerMm;
  return Math.max(1, round ? Math.round(px) : px);
}

export function drawDisplayList(g: CanvasRenderingContext2D, view: Viewport, dl: DisplayList, o: DrawOptions): void {
  const s = view.scale;
  const dpr = o.dpr;
  const tx = (dl.origin.x - view.cx) * s + view.width / 2;
  const ty = view.height / 2 - (dl.origin.y - view.cy) * s;
  g.save();
  g.setTransform(dpr * s, 0, 0, -dpr * s, dpr * tx, dpr * ty);
  for (const f of dl.fills.values()) {
    g.fillStyle = f.css;
    g.fill(f.path as Path2D, 'evenodd');
  }
  const minPx = o.lineWidthPx ?? 1;
  const lwCache = new Map<number, number>();
  const pxOf = (lw: number): number => {
    if (!o.lwPxPerMm) return minPx;
    let px = lwCache.get(lw);
    if (px === undefined) lwCache.set(lw, (px = Math.max(minPx, lineweightPx(lw, o.lwPxPerMm, !!o.lwRound))));
    return px;
  };
  g.lineCap = 'butt';
  g.lineJoin = 'round';
  for (const st of dl.strokes.values()) {
    g.strokeStyle = st.css;
    g.lineWidth = Math.max(st.width, pxOf(st.lw) / s);
    if (st.dash) {
      const total = st.dash.reduce((a, b) => a + b, 0);
      g.setLineDash(total * s >= 4 ? st.dash : []);
    } else g.setLineDash([]);
    g.stroke(st.path as Path2D);
  }
  g.setLineDash([]);
  g.restore();

  // 文字（画面座標で描く）
  g.save();
  const W = view.width;
  const H = view.height;
  for (const t of dl.texts) {
    const px = t.h * s;
    if (px < 1 || px > 20000 || !t.value) continue;
    const sp = view.toScreen(t);
    const rr = t.r * s;
    if (sp.x + rr < 0 || sp.x - rr > W || sp.y + rr < 0 || sp.y - rr > H) continue;
    g.setTransform(dpr, 0, 0, dpr, dpr * sp.x, dpr * sp.y);
    g.rotate(-t.rot);
    if (t.oblique) g.transform(1, 0, -Math.tan(t.oblique), 1, 0, 0);
    g.font = `${px}px ${FONT_FAMILY}`;
    g.textAlign = t.align;
    g.textBaseline = t.baseline;
    g.fillStyle = t.css;
    let sx = t.wf;
    if (t.fitWidth) {
      const w = g.measureText(t.value).width;
      if (w > 0) {
        if (t.fitMode === 'fit') sx = (t.fitWidth * s) / w;
        else {
          // 両端揃え: 幅に合わせて高さも変える
          g.font = `${(px * t.fitWidth * s) / w}px ${FONT_FAMILY}`;
          sx = 1;
        }
      }
    }
    g.scale(sx, t.mirror ? -1 : 1);
    g.fillText(t.value, 0, 0);
  }
  g.restore();

  // 点
  g.save();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const p of dl.points) {
    const sp = view.toScreen(p);
    if (sp.x < -5 || sp.x > W + 5 || sp.y < -5 || sp.y > H + 5) continue;
    g.fillStyle = p.css;
    g.fillRect(sp.x - 1.5, sp.y - 1.5, 3, 3);
  }
  g.restore();
}

/** Canvas で実際の文字幅を測る関数（複数行文字の折り返しに使う） */
export function canvasMeasure(): Measure {
  const c = document.createElement('canvas').getContext('2d')!;
  c.font = `100px ${FONT_FAMILY}`;
  const cache = new Map<string, number>();
  return (str: string, h: number) => {
    let w = cache.get(str);
    if (w === undefined) {
      w = c.measureText(str).width / 100;
      if (cache.size < 50000) cache.set(str, w);
    }
    return w * h;
  };
}
