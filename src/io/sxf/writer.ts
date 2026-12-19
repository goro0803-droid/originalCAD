/**
 * SXF 書き出し: 共通の図形データ（CadDocument）を SXF の中間データ（SxfDrawing）にする。
 * できた中間データを SFC か P21 の書き方で文字にするのは sfc.ts / p21write.ts。
 *
 * - 座標: SXF は用紙上の mm。縮尺 1/S の図面は、実寸のまま「部分図」に入れて、用紙に 1/S で置く
 *   （縮尺 1/1 のときは用紙に直接置く）。SXF から読んだ図面は、元の用紙と縮尺を使う
 * - ブロック → 作図部品（置いた所は複合図形配置）
 * - レイヤー → レイヤ（256 個まで）。色・線種・線幅は SXF の表の番号にする（表にない色・線種はユーザ定義）
 * - SXF にない図形は置き換える: スプライン → 折線（SXF から読んだベジェ曲線はスプラインのまま）、
 *   複数行文字 → 1 行ずつの文字、ソリッド・塗りつぶし → ハッチング（塗り）、ハッチング模様 → ハッチング（ユーザ定義）、
 *   点 → 点マーカ、角度寸法などの寸法 → 線・文字に分解
 */
import { aciToRgb } from '../../core/aci.ts';
import { blockEntities } from '../../core/attdef.ts';
import { boxValid } from '../../core/bbox.ts';
import { splinePoints } from '../../core/curves.ts';
import { key, type CadDocument } from '../../core/document.ts';
import { BYBLOCK, BYLAYER, type DimensionEntity, type Entity, type HatchEntity, type TextEntity } from '../../core/entities.ts';
import { angleOf, bulgeToArc, dist, insertMatrix, len, normAngle, polar, sweepAngle, type Vec2 } from '../../core/geometry.ts';
import { entitiesBBox } from '../../core/prims.ts';
import { textRuns } from '../../core/textlayout.ts';
import { transformEntity } from '../../core/transform.ts';
import { paperOf, STANDARD_SCALES, sxfLineTypeName, textCells } from '../jww/common.ts';
import {
  SXF_COLORS,
  SXF_LINETYPES,
  SXF_PAPERS,
  SXF_WIDTHS,
  emptyDrawing,
  sheetSize,
  type CurveAttr,
  type SxfArrow,
  type SxfCurve,
  type SxfDimText,
  type SxfDrawing,
  type SxfFeature,
  type SxfHatchLine,
} from './model.ts';
import type { SxfSourceInfo } from './reader.ts';
import { pdfSheetOf, sheetLabel } from '../pdf/sheet.ts';
import { $t } from '../../i18n/index.ts';

export interface SxfWriteOptions {
  /** 縮尺の分母（SXF 以外から作った図面のとき。省略時は図面の大きさから自動で決める） */
  scale?: number;
  /** 用紙サイズ（0〜4=A0〜A4。省略時は元の SXF の用紙か、図面の大きさから） */
  paperSize?: number;
  /** 図面を用紙の中央に移動する（SXF 以外から作った図面のとき。既定: する） */
  center?: boolean;
}

export interface SxfLayout {
  /** SXF から読んだ図面か（そのときは元の縮尺・用紙を使う） */
  fromSxf: boolean;
  scale: number;
  /** 用紙サイズ（0〜4=A0〜A4、9=自由） */
  paperSize: number;
  center: boolean;
}

/** 保存画面に出す、縮尺・用紙の初期値 */
export function suggestSxfLayout(doc: CadDocument, paperSize?: number): SxfLayout {
  const src = sourceInfo(doc);
  // SXF から読んだ図面は、元の用紙・縮尺のまま（座標を変えないため）
  if (src) return { fromSxf: true, scale: src.scale, paperSize: src.sheet.type, center: false };
  // PDF から読んだ図面は、元の用紙・縮尺を初めに選ぶ
  const pdf = pdfSheetOf(doc);
  if (pdf?.code !== null && pdf && (paperSize === undefined || paperSize === pdf.code) && STANDARD_SCALES.includes(pdf.scale)) {
    return { fromSxf: false, scale: pdf.scale, paperSize: pdf.code, center: true };
  }
  const paper = paperOf(paperSize ?? 3);
  const b = entitiesBBox(modelEntities(doc), doc);
  let scale = 1;
  if (boxValid(b)) {
    const need = Math.max((b.maxX - b.minX) / (paper.w * 0.85), (b.maxY - b.minY) / (paper.h * 0.85));
    scale = STANDARD_SCALES.find((s) => s >= need) ?? STANDARD_SCALES[STANDARD_SCALES.length - 1];
  }
  return { fromSxf: false, scale, paperSize: paper.code, center: true };
}

function sourceInfo(doc: CadDocument): SxfSourceInfo | undefined {
  const s = doc.sourceExtras.sxf as SxfSourceInfo | undefined;
  return s && typeof s.scale === 'number' && s.sheet ? s : undefined;
}

const modelEntities = (doc: CadDocument): Entity[] => doc.entities.filter((e) => !e.paperSpace);

export function documentToSxf(doc: CadDocument, opts: SxfWriteOptions = {}): { drawing: SxfDrawing; warnings: string[]; layout: SxfLayout } {
  return new SxfBuilder(doc, opts).build();
}

/** 分解したブロックの中身が受け継ぐ、親の図形の属性 */
interface Inherit {
  layer: string;
  color: number;
  trueColor?: number;
  lineType: string;
  lineWeight?: number;
}

/** 書き出し先（用紙か、複合図形の中） */
interface Target {
  items: SxfFeature[];
  /** 座標の平行移動（用紙に直接置くとき、用紙の中央へ寄せる分） */
  dx: number;
  dy: number;
  /** 用紙上の 1 mm が、この座標でいくつか（矢印の大きさ・線種のピッチの換算） */
  perPaper: number;
}

const SFIG_MODEL = '図面';
const DEFAULT_FONT = 'ＭＳ ゴシック';

class SxfBuilder {
  private doc: CadDocument;
  private d: SxfDrawing = emptyDrawing();
  private layout: SxfLayout;
  private warnings: string[] = [];
  private layerCodes = new Map<string, number>();
  private colorCodes = new Map<number, number>();
  private typeCodes = new Map<string, number>();
  private fontCodes = new Map<string, number>();
  private sfigNames = new Map<string, string>();
  private building = new Set<string>();
  private count = { paper: 0, wide: 0, colors: 0, types: 0, layers: 0, hatchLines: 0, mirrored: 0, dims: 0, viewport: 0 };

  constructor(doc: CadDocument, opts: SxfWriteOptions) {
    this.doc = doc;
    const s = suggestSxfLayout(doc, opts.paperSize);
    this.layout = {
      fromSxf: s.fromSxf,
      scale: s.fromSxf ? s.scale : opts.scale && opts.scale > 0 ? opts.scale : s.scale,
      paperSize: s.paperSize,
      center: s.fromSxf ? false : (opts.center ?? true),
    };
  }

  build(): { drawing: SxfDrawing; warnings: string[]; layout: SxfLayout } {
    const { doc, d, layout, warnings } = this;
    const src = sourceInfo(doc);
    if (src) d.sheet = { ...src.sheet };
    else {
      const p = Math.round(layout.paperSize);
      if (p >= 0 && p <= 4) d.sheet = { name: 'sheet', type: p, orient: 1, x: SXF_PAPERS[p][0], y: SXF_PAPERS[p][1] };
      else {
        // SXF の用紙サイズは A0〜A4 だけなので、それより大きい用紙（2A・10m など）は自由用紙にする
        const pp = paperOf(p);
        d.sheet = { name: 'sheet', type: 9, orient: 1, x: pp.w, y: pp.h };
      }
    }
    if (src?.attribute) d.attribute = { ...src.attribute };
    // レイヤーは図面の順に、すべて作る（空のレイヤーも表示・非表示を残すため）
    for (const L of doc.layers.values()) this.layerCode(L.name);

    const S = layout.scale;
    const { w, h } = sheetSize(d.sheet);
    let ox = 0;
    let oy = 0;
    const pdf = pdfSheetOf(doc);
    if (layout.center && pdf) {
      // PDF・SVG から読んだ図面は、元の用紙の中心を SXF の用紙の中心に合わせる
      ox = w / 2 - pdf.cx / S;
      oy = h / 2 - pdf.cy / S;
      warnings.push($t`${sheetLabel(pdf.kind)} の用紙の中心を、用紙の中央に合わせました`);
    } else if (layout.center) {
      const b = entitiesBBox(modelEntities(doc), doc);
      if (boxValid(b)) {
        // 図面の中心を用紙の中心に合わせる（用紙上の位置）
        ox = w / 2 - (b.minX + b.maxX) / 2 / S;
        oy = h / 2 - (b.minY + b.maxY) / 2 / S;
        warnings.push($t`図面を用紙の中央に置きました`);
      }
    }
    const model: Target =
      S === 1
        ? { items: d.items, dx: ox, dy: oy, perPaper: 1 }
        : { items: [], dx: 0, dy: 0, perPaper: S };
    for (const e of doc.entities) {
      if (e.paperSpace) {
        this.count.paper++;
        continue;
      }
      this.emit(e, model);
    }
    if (S !== 1) {
      let name = SFIG_MODEL;
      for (let i = 2; this.d.sfigs.some((s) => s.name === name); i++) name = `${SFIG_MODEL}${i}`;
      d.sfigs.push({ name, flag: 1, items: model.items });
      d.items.push({ k: 'sfig_locate', layer: this.layerCode(doc.currentLayer || '0'), name, x: ox, y: oy, angle: 0, rx: 1 / S, ry: 1 / S });
    }

    const c = this.count;
    if (c.paper) warnings.push($t`レイアウト（ペーパー空間）の図形 ${c.paper} 個は、SXF にないため書き出していません`);
    if (c.layers) warnings.push($t`SXF のレイヤは 256 個までなので、${c.layers} 個のレイヤーを最後のレイヤにまとめました`);
    if (c.colors) warnings.push($t`SXF のユーザ定義色（240 色）が足りないため、${c.colors} 色を近い既定義色にしました`);
    if (c.types) warnings.push($t`SXF のユーザ定義線種（16 種）が足りないため、${c.types} 種を破線にしました`);
    if (c.wide) warnings.push($t`線幅のあるポリライン ${c.wide} 個は、幅のない線で書き出しました`);
    if (c.hatchLines) warnings.push($t`ハッチングの模様のうち ${c.hatchLines} 本の線（破線の模様・5 本目以降）は、実線で書くか省きました`);
    if (c.mirrored) warnings.push($t`反転・負の尺度のブロック参照 ${c.mirrored} 個は、分解して書き出しました`);
    if (c.dims) warnings.push($t`SXF にない種類の寸法 ${c.dims} 個は、線と文字に分解して書き出しました`);
    return { drawing: d, warnings, layout };
  }

  // ------------------------------------------------------------ 表

  private layerCode(name: string): number {
    const k = key(name);
    const known = this.layerCodes.get(k);
    if (known !== undefined) return known;
    let code: number;
    if (this.d.layers.length >= 256) {
      this.count.layers++;
      code = 256;
    } else {
      const L = this.doc.getLayer(name);
      this.d.layers.push({ name: L?.name ?? name, visible: L ? L.visible && !L.frozen : true });
      code = this.d.layers.length;
    }
    this.layerCodes.set(k, code);
    return code;
  }

  private colorCode(rgb: number): number {
    const known = this.colorCodes.get(rgb);
    if (known !== undefined) return known;
    let code = SXF_COLORS.findIndex((c) => c.rgb === rgb) + 1;
    if (code === 0) {
      if (this.d.userColors.length < 240) {
        this.d.userColors.push([(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255]);
        code = 16 + this.d.userColors.length;
      } else {
        this.count.colors++;
        let best = 0;
        let bd = Infinity;
        SXF_COLORS.forEach((c, i) => {
          const dd = rgbDist(c.rgb, rgb);
          if (dd < bd) [best, bd] = [i, dd];
        });
        code = best + 1;
      }
    }
    this.colorCodes.set(rgb, code);
    return code;
  }

  private typeCode(name: string, ltScale: number): number {
    const n = (name || 'CONTINUOUS').toUpperCase();
    if (n === 'CONTINUOUS' || n === 'BYLAYER' || n === 'BYBLOCK') return 1;
    const k = `${n}@${ltScale.toPrecision(8)}`;
    const known = this.typeCodes.get(k);
    if (known !== undefined) return known;
    let code = SXF_LINETYPES.findIndex((t) => sxfLineTypeName(t.name) === n) + 1;
    if (code === 0 && ltScale === 1) {
      const alias: Record<string, string> = {
        DASHED: 'dashed',
        HIDDEN: 'dashed',
        DASHED2: 'dashed',
        HIDDEN2: 'dashed',
        CENTER: 'chain',
        CENTER2: 'chain',
        DASHDOT: 'dashed dotted',
        PHANTOM: 'chain double dash',
        PHANTOM2: 'chain double dash',
        DIVIDE: 'dashed double-dotted',
        DOT: 'dotted',
        DOT2: 'dotted',
      };
      const a = alias[n];
      if (a) code = SXF_LINETYPES.findIndex((t) => t.name === a) + 1;
    }
    if (code === 0) {
      const lt = this.doc.getLineType(name);
      const pitch = toPitch(lt?.pattern ?? [], ltScale);
      if (pitch.length < 2) code = 1;
      else {
        // 同じ形の既定義線種があればそれを使う
        code = SXF_LINETYPES.findIndex((t) => samePitch(t.pitch, pitch)) + 1;
        if (code === 0) {
          const u = this.d.userLineTypes.findIndex((t) => samePitch(t.pitch, pitch));
          if (u >= 0) code = u + 17;
          else if (this.d.userLineTypes.length < 16) {
            this.d.userLineTypes.push({ name: name.replace(/^SXF_/i, '') || `user${this.d.userLineTypes.length + 1}`, pitch });
            code = 16 + this.d.userLineTypes.length;
          } else {
            this.count.types++;
            code = 2;
          }
        }
      }
    }
    this.typeCodes.set(k, code);
    return code;
  }

  private widthCode(mm: number): number {
    const p = SXF_WIDTHS.findIndex((w) => Math.abs(w - mm) < 1e-6);
    if (p >= 0) return p + 1;
    const u = this.d.userWidths.findIndex((w) => Math.abs(w - mm) < 1e-6);
    if (u >= 0) return u + 11;
    if (this.d.userWidths.length < 6 && mm > 0) {
      this.d.userWidths.push(mm);
      return 10 + this.d.userWidths.length;
    }
    let best = 0;
    SXF_WIDTHS.forEach((w, i) => {
      if (Math.abs(w - mm) < Math.abs(SXF_WIDTHS[best] - mm)) best = i;
    });
    return best + 1;
  }

  private fontCode(style: string): number {
    // 文字スタイル名をフォント名とする（JWW・SXF から読んだ文字は、スタイル名に元のフォント名が入っている）
    const name = (style && style.toUpperCase() !== 'STANDARD' ? style : DEFAULT_FONT).replace(/^@/, '');
    let code = this.fontCodes.get(name);
    if (code === undefined) {
      this.d.fonts.push(name);
      code = this.d.fonts.length;
      this.fontCodes.set(name, code);
    }
    return code;
  }

  // ------------------------------------------------------------ 属性

  private resolve(e: Entity, parent?: Inherit): Inherit & { rgb: number } {
    const layer = parent && e.layer === '0' ? parent.layer : e.layer;
    const L = this.doc.getLayer(layer);
    let aci = e.color;
    let rgb = e.trueColor;
    if (rgb === undefined) {
      if (aci === BYBLOCK && parent) {
        aci = parent.color;
        rgb = parent.trueColor;
      }
      if (aci === BYLAYER) {
        aci = L?.color ?? 7;
        rgb = L?.trueColor;
      }
      if (aci === BYBLOCK || aci === BYLAYER) aci = 7;
    }
    if (rgb === undefined) {
      // 7 番（白黒）は、白い用紙に描く SXF では黒
      if (aci === 7) rgb = 0;
      else {
        const [r, g, b] = aciToRgb(aci);
        rgb = (r << 16) | (g << 8) | b;
      }
    }
    let lineType = e.lineType || 'CONTINUOUS';
    if (lineType.toUpperCase() === 'BYBLOCK') lineType = parent?.lineType ?? 'CONTINUOUS';
    if (lineType.toUpperCase() === 'BYLAYER') lineType = L?.lineType ?? 'CONTINUOUS';
    let lw = e.lineWeight;
    if (lw === undefined || lw === -1) lw = L?.lineWeight;
    if (lw === -2) lw = parent?.lineWeight;
    return { layer, color: aci, trueColor: e.trueColor ?? rgb, rgb, lineType, lineWeight: lw };
  }

  private attr(e: Entity, t: Target, parent?: Inherit): CurveAttr {
    const r = this.resolve(e, parent);
    const lw = r.lineWeight !== undefined && r.lineWeight >= 0 ? r.lineWeight / 100 : 0.25;
    // 線種のピッチは用紙上の mm。図面の線種尺度と図形の線種尺度を掛け、置く場所の縮尺で割る
    const lts = ((this.doc.header.ltScale || 1) * (e.lineTypeScale || 1)) / t.perPaper;
    return {
      layer: this.layerCode(r.layer),
      color: this.colorCode(r.rgb),
      type: this.typeCode(r.lineType, Math.abs(lts - 1) < 1e-9 ? 1 : lts),
      width: this.widthCode(lw > 0 ? lw : 0.13),
    };
  }

  private inheritFrom(e: Entity, parent?: Inherit): Inherit {
    const r = this.resolve(e, parent);
    return { layer: r.layer, color: 7, trueColor: r.rgb, lineType: r.lineType, lineWeight: r.lineWeight };
  }

  // ------------------------------------------------------------ 図形

  private emit(e: Entity, t: Target, parent?: Inherit): void {
    const P = (p: Vec2): Vec2 => ({ x: p.x + t.dx, y: p.y + t.dy });
    const out = t.items;
    switch (e.type) {
      case 'line': {
        const a = this.attr(e, t, parent);
        const p1 = P(e.p1);
        const p2 = P(e.p2);
        out.push({ k: 'line', ...a, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
        break;
      }
      case 'circle': {
        const c = P(e.c);
        out.push({ k: 'circle', ...this.attr(e, t, parent), cx: c.x, cy: c.y, r: e.r });
        break;
      }
      case 'arc': {
        const c = P(e.c);
        out.push({ k: 'arc', ...this.attr(e, t, parent), cx: c.x, cy: c.y, r: e.r, dir: 0, a0: deg(e.a0), a1: deg(e.a1) });
        break;
      }
      case 'polyline': {
        const a = this.attr(e, t, parent);
        if (e.width > 0) this.count.wide++;
        const v = e.vertices;
        if (v.length === 1) {
          const p = P(v[0]);
          out.push({ k: 'point_marker', layer: a.layer, color: a.color, x: p.x, y: p.y, marker: 3, angle: 0, scale: 1 });
          break;
        }
        out.push(...this.polySegs(v, e.closed, a, P));
        break;
      }
      case 'ellipse': {
        const a = this.attr(e, t, parent);
        const c = P(e.c);
        const rx = len(e.major);
        const rot = deg(Math.atan2(e.major.y, e.major.x));
        const full = Math.abs(sweepAngle(e.t0, e.t1) - 2 * Math.PI) < 1e-9 || Math.abs(e.t1 - e.t0) < 1e-12;
        if (full) out.push({ k: 'ellipse', ...a, cx: c.x, cy: c.y, rx, ry: rx * e.ratio, rot });
        else out.push({ k: 'ellipse_arc', ...a, cx: c.x, cy: c.y, rx, ry: rx * e.ratio, rot, dir: 0, a0: deg(e.t0), a1: deg(e.t1) });
        break;
      }
      case 'spline': {
        const a = this.attr(e, t, parent);
        const bez = isBezierChain(e.degree, e.knots, e.weights, e.controlPoints.length);
        if (bez) {
          const pts = e.controlPoints.map(P);
          out.push({ k: 'spline', ...a, closed: e.closed, xs: pts.map((p) => p.x), ys: pts.map((p) => p.y) });
        } else {
          const pts = splinePoints(e).map(P);
          if (e.closed && pts.length > 2) pts.push(pts[0]);
          if (pts.length >= 2) out.push({ k: 'polyline', ...a, xs: pts.map((p) => p.x), ys: pts.map((p) => p.y) });
        }
        break;
      }
      case 'text':
      case 'mtext': {
        if (e.type === 'text' && e.invisible) break;
        const a = this.attr(e, t, parent);
        for (const tx of this.texts(e, P)) out.push({ k: 'text', layer: a.layer, color: a.color, ...tx });
        break;
      }
      case 'point': {
        const a = this.attr(e, t, parent);
        const p = P(e.p);
        out.push({ k: 'point_marker', layer: a.layer, color: a.color, x: p.x, y: p.y, marker: 3, angle: 0, scale: 1 });
        break;
      }
      case 'solid': {
        const a = this.attr(e, t, parent);
        const q = e.pts;
        const loop = (q.length >= 4 && dist(q[2], q[3]) > 1e-12 ? [q[0], q[1], q[3], q[2]] : [q[0], q[1], q[2]]).map(P);
        out.push({ k: 'hatch_fill', layer: a.layer, color: a.color, out: this.loopCurve(loop, a), holes: [] });
        break;
      }
      case 'hatch':
        this.hatch(e, t, P, parent);
        break;
      case 'insert':
        this.insert(e, t, parent);
        break;
      case 'dimension':
        this.dimension(e, t, P, parent);
        break;
      case 'viewport':
        break;
    }
  }

  /** ポリラインの頂点 → 折線と円弧 */
  private polySegs(v: { x: number; y: number; bulge: number }[], closed: boolean, a: CurveAttr, P: (p: Vec2) => Vec2): SxfFeature[] {
    const out: SxfFeature[] = [];
    let run: Vec2[] = [];
    const flush = (): void => {
      if (run.length >= 2) {
        if (run.length === 2) out.push({ k: 'line', ...a, x1: run[0].x, y1: run[0].y, x2: run[1].x, y2: run[1].y });
        else out.push({ k: 'polyline', ...a, xs: run.map((p) => p.x), ys: run.map((p) => p.y) });
      }
      run = [];
    };
    const n = closed ? v.length : v.length - 1;
    for (let i = 0; i < n; i++) {
      const p = v[i];
      const q = v[(i + 1) % v.length];
      if (Math.abs(p.bulge) < 1e-12) {
        if (!run.length) run.push(P(p));
        run.push(P(q));
      } else {
        flush();
        const { arc } = bulgeToArc(p, q, p.bulge);
        const c = P(arc.c);
        out.push({ k: 'arc', ...a, cx: c.x, cy: c.y, r: arc.r, dir: 0, a0: deg(arc.a0), a1: deg(arc.a1) });
      }
    }
    flush();
    return out;
  }

  /** 閉じた点列 → 見えない複合曲線（ハッチングの外形） */
  private loopCurve(loop: Vec2[], a: CurveAttr): SxfCurve {
    const pts = [...loop];
    if (dist(pts[0], pts[pts.length - 1]) > 1e-12) pts.push(pts[0]);
    return {
      color: a.color,
      type: 1,
      width: a.width,
      visible: false,
      segs: [{ k: 'polyline', ...a, type: 1, xs: pts.map((p) => p.x), ys: pts.map((p) => p.y) }],
    };
  }

  private hatch(e: HatchEntity, t: Target, P: (p: Vec2) => Vec2, parent?: Inherit): void {
    const a = this.attr(e, t, parent);
    const loops = e.loops.filter((l) => l.length >= 3).map((l) => l.map(P));
    if (!loops.length) return;
    // 一番大きい境界を外形、ほかを中抜きにする
    loops.sort((p, q) => Math.abs(area(q)) - Math.abs(area(p)));
    const out = this.loopCurve(loops[0], a);
    const holes = loops.slice(1).map((l) => this.loopCurve(l, a));
    if (e.solid) {
      t.items.push({ k: 'hatch_fill', layer: a.layer, color: a.color, out, holes });
      return;
    }
    const lines: SxfHatchLine[] = [];
    for (const pl of e.patternLines) {
      const dir = { x: Math.cos(pl.angle), y: Math.sin(pl.angle) };
      const spacing = Math.abs(dir.x * pl.offset.y - dir.y * pl.offset.x);
      if (!(spacing > 1e-9)) continue;
      if (lines.length >= 4) {
        this.count.hatchLines++;
        continue;
      }
      if (pl.dashes.length) this.count.hatchLines++;
      const b = P(pl.base);
      lines.push({ color: a.color, type: 1, width: a.width, x: b.x, y: b.y, spacing, angle: normDeg(deg(pl.angle)) });
    }
    if (!lines.length) {
      t.items.push({ k: 'hatch_fill', layer: a.layer, color: a.color, out, holes });
      return;
    }
    t.items.push({ k: 'hatch_user', layer: a.layer, lines, out, holes });
  }

  // ------------------------------------------------------------ 文字

  /** 文字 → SXF の文字（1 行ずつ） */
  private texts(e: TextEntity | Extract<Entity, { type: 'mtext' }>, P: (p: Vec2) => Vec2): SxfDimText[] {
    const font = this.fontCode(e.style);
    const out: SxfDimText[] = [];
    for (const run of textRuns(e)) {
      // 直径記号は Shift_JIS にないので、図面でよく使う「φ」にする
      const value = run.value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/[Ø⌀∅]/g, 'φ');
      if (value === '') continue;
      const cells = textCells(value) || 1;
      if (run.vertical) {
        // 縦書き: 列の上端・左端を基点（左上）にする。文字の並ぶ向きが rotation、SXF の角度はそれに 90° 足した向き
        const ang = run.rot + Math.PI / 2;
        const X = { x: Math.cos(ang), y: Math.sin(ang) };
        const n = [...value].length;
        const p = P({ x: run.p.x - X.x * 0.05 * run.h, y: run.p.y - X.y * 0.05 * run.h });
        out.push({ font, str: value, x: p.x, y: p.y, h: run.h, w: n * run.h, spc: 0, angle: normDeg(deg(ang)), slant: 0, bpnt: 7, direct: 2 });
        continue;
      }
      let h = run.h;
      let w = cells * run.h * run.wf;
      let col = run.align === 'center' ? 1 : run.align === 'right' ? 2 : 0;
      let row = run.baseline === 'middle' ? 1 : run.baseline === 'top' ? 2 : 0;
      if (run.fitWidth !== undefined) {
        w = run.fitWidth;
        if (run.fitMode === 'aligned') h = run.fitWidth / (cells || 1);
        col = 0;
        row = 0;
      }
      const p = P(run.p);
      out.push({
        font,
        str: value,
        x: p.x,
        y: p.y,
        h,
        w,
        spc: 0,
        angle: normDeg(deg(run.rot)),
        slant: Math.abs(run.oblique) > 1e-9 ? deg(run.oblique) : 0,
        bpnt: row * 3 + col + 1,
        direct: 1,
      });
    }
    return out;
  }

  // ------------------------------------------------------------ ブロック

  private insert(e: Extract<Entity, { type: 'insert' }>, t: Target, parent?: Inherit): void {
    const blk = this.doc.getBlock(e.block);
    const inh = this.inheritFrom(e, parent);
    if (blk) {
      const P = (p: Vec2): Vec2 => ({ x: p.x + t.dx, y: p.y + t.dy });
      const name = e.sx > 0 && e.sy > 0 ? this.ensureSfig(blk.name) : undefined;
      for (let row = 0; row < Math.max(1, e.rows); row++) {
        for (let col = 0; col < Math.max(1, e.cols); col++) {
          const off = { x: col * e.colSpacing, y: row * e.rowSpacing };
          const c = Math.cos(e.rotation);
          const s = Math.sin(e.rotation);
          const at = { x: e.p.x + off.x * c - off.y * s, y: e.p.y + off.x * s + off.y * c };
          if (name) {
            const p = P(at);
            t.items.push({ k: 'sfig_locate', layer: this.layerCode(inh.layer), name, x: p.x, y: p.y, angle: normDeg(deg(e.rotation)), rx: e.sx, ry: e.sy });
          } else {
            // 反転・負の尺度は SXF の複合図形配置で表せないので、分解する
            this.count.mirrored++;
            const m = insertMatrix(at, e.sx, e.sy, e.rotation, blk.base);
            for (const be of blockEntities(blk)) this.emit(transformEntity(be, m), t, inh);
          }
        }
      }
    }
    // 属性は普通の文字として書く
    for (const a of e.attribs) this.emit(a, t, inh);
  }

  /** ブロック → 作図部品（中で使うブロックを先に）。循環しているときは undefined */
  private ensureSfig(block: string): string | undefined {
    const k = key(block);
    const known = this.sfigNames.get(k);
    if (known) return known;
    if (this.building.has(k)) return undefined;
    const blk = this.doc.getBlock(block);
    if (!blk) return undefined;
    this.building.add(k);
    const t: Target = { items: [], dx: -blk.base.x, dy: -blk.base.y, perPaper: this.layout.scale };
    for (const e of blockEntities(blk)) this.emit(e, t);
    this.building.delete(k);
    let name = blk.name.replace(/[\\'"]/g, '_') || 'block';
    for (let i = 2; this.d.sfigs.some((s) => s.name === name); i++) name = `${blk.name}(${i})`;
    this.d.sfigs.push({ name, flag: 4, items: t.items });
    this.sfigNames.set(k, name);
    return name;
  }

  // ------------------------------------------------------------ 寸法

  private dimension(e: DimensionEntity, t: Target, P: (p: Vec2) => Vec2, parent?: Inherit): void {
    const blk = this.doc.getBlock(e.block);
    const m = e.blockTransform;
    const parts = blk ? blk.entities.map((be) => (m ? transformEntity(be, m) : be)) : [];
    const inh = this.inheritFrom(e, parent);
    const f = this.dimFeature(e, parts, t, P, parent);
    if (f) {
      t.items.push(f);
      return;
    }
    this.count.dims++;
    for (const p of parts) this.emit(p, t, inh);
  }

  private dimFeature(e: DimensionEntity, parts: Entity[], t: Target, P: (p: Vec2) => Vec2, parent?: Inherit): SxfFeature | null {
    const kind = e.dimType & 7;
    if (kind !== 0 && kind !== 1 && kind !== 3 && kind !== 4) return null;
    const a = this.attr(e, t, parent);
    const txt = parts.find((p): p is TextEntity => p.type === 'text' || p.type === 'mtext');
    const tx = txt ? this.texts(txt as TextEntity, P)[0] : undefined;
    const text: SxfDimText | null = tx ?? null;
    // 矢印: 塗りつぶし（ソリッド）があれば塗り矢印。大きさはソリッドの長さから
    const solid = parts.find((p) => p.type === 'solid');
    let r = 1;
    if (solid && solid.type === 'solid') {
      const q = solid.pts;
      const l = Math.max(dist(q[0], q[1]), dist(q[0], q[2]), dist(q[1], q[2]));
      if (l > 0) r = l / 2.5 / t.perPaper;
    }
    const code = solid ? 6 : 0;
    const arrow = (p: Vec2, dirDeg: number): SxfArrow => {
      const q = P(p);
      return { code, inout: code ? 1 : 0, x: q.x, y: q.y, r, dir: dirDeg };
    };
    if (kind === 0 || kind === 1) {
      // 寸法線は defPoint を通り、角度 angle（平行寸法は 2 点を結ぶ向き）
      const ang = kind === 1 ? angleOf(e.p13, e.p14) : e.angle;
      const u = { x: Math.cos(ang), y: Math.sin(ang) };
      const proj = (p: Vec2): Vec2 => {
        const s = (p.x - e.defPoint.x) * u.x + (p.y - e.defPoint.y) * u.y;
        return { x: e.defPoint.x + u.x * s, y: e.defPoint.y + u.y * s };
      };
      const d1 = proj(e.p13);
      const d2 = proj(e.p14);
      if (dist(d1, d2) < 1e-9) return null;
      const ext = (o: Vec2, d: Vec2) => {
        if (dist(o, d) < 1e-9) return null;
        const po = P(o);
        const pd = P(d);
        return { x0: po.x, y0: po.y, x1: po.x, y1: po.y, x2: pd.x, y2: pd.y };
      };
      const q1 = P(d1);
      const q2 = P(d2);
      const out12 = deg(angleOf(d2, d1));
      return {
        k: 'linear_dim',
        ...a,
        x1: q1.x,
        y1: q1.y,
        x2: q2.x,
        y2: q2.y,
        ho1: ext(e.p13, d1),
        ho2: ext(e.p14, d2),
        arr1: arrow(d1, out12),
        arr2: arrow(d2, normDeg(out12 + 180)),
        text,
      };
    }
    if (kind === 4) {
      const c = e.defPoint;
      const p = e.p15;
      if (dist(c, p) < 1e-9) return null;
      const q1 = P(c);
      const q2 = P(p);
      return { k: 'radius_dim', ...a, x1: q1.x, y1: q1.y, x2: q2.x, y2: q2.y, arr: arrow(p, deg(angleOf(c, p))), text };
    }
    // 直径
    const p1 = e.p15;
    const p2 = e.defPoint;
    if (dist(p1, p2) < 1e-9) return null;
    const q1 = P(p1);
    const q2 = P(p2);
    const out12 = deg(angleOf(p2, p1));
    return { k: 'diameter_dim', ...a, x1: q1.x, y1: q1.y, x2: q2.x, y2: q2.y, arr1: arrow(p1, out12), arr2: arrow(p2, normDeg(out12 + 180)), text };
  }
}

// ---------------------------------------------------------------- 小道具

const deg = (r: number): number => normDeg((r * 180) / Math.PI);

function normDeg(a: number): number {
  let v = a % 360;
  if (v < 0) v += 360;
  if (v > 360 - 1e-9) v = 0;
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function rgbDist(a: number, b: number): number {
  const dr = ((a >> 16) & 255) - ((b >> 16) & 255);
  const dg = ((a >> 8) & 255) - ((b >> 8) & 255);
  const db = (a & 255) - (b & 255);
  return dr * dr + dg * dg + db * db;
}

function area(l: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < l.length; i++) {
    const p = l[i];
    const q = l[(i + 1) % l.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}

/** 線種のパターン（正=線、負=空白、0=点）→ SXF のピッチ（線・空白の組。用紙上の mm） */
export function toPitch(pattern: number[], scale: number): number[] {
  if (!pattern.length) return [];
  let p = pattern.map((v) => v * scale);
  // 空白から始まるときは、線から始まるように回す
  const first = p.findIndex((v) => v >= 0);
  if (first < 0) return [];
  p = [...p.slice(first), ...p.slice(0, first)];
  const out: number[] = [];
  for (const v of p) {
    const on = v >= 0;
    const l = Math.max(Math.abs(v), on ? 0.25 : 0.25);
    const wantOn = out.length % 2 === 0;
    if (on === wantOn) out.push(l);
    else out[out.length - 1] += l;
  }
  if (out.length % 2) out.push(out.length > 1 ? 0.25 : 0.25);
  return out.map((v) => Number(v.toFixed(6)));
}

const samePitch = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-6);

/** ベジェ曲線をつないだ形のスプラインか（SXF から読んだスプライン） */
function isBezierChain(degree: number, knots: number[], weights: number[], n: number): boolean {
  if (degree !== 3 || n < 4 || (n - 1) % 3 !== 0) return false;
  if (weights.length && weights.some((w) => Math.abs(w - 1) > 1e-12)) return false;
  const segs = (n - 1) / 3;
  const want = [0, 0, 0, 0];
  for (let i = 1; i < segs; i++) want.push(i, i, i);
  want.push(segs, segs, segs, segs);
  if (knots.length !== want.length) return false;
  const k0 = knots[0];
  const span = knots[knots.length - 1] - k0;
  if (!(span > 0)) return false;
  return knots.every((k, i) => Math.abs(((k - k0) / span) * segs - want[i]) < 1e-9);
}

export const _internal = { isBezierChain, polar, normAngle };
