/**
 * SXF（SFC・P21）読み込み: SXF の中間データを、共通の図形データ（CadDocument）に変換する。
 *
 * - 座標: SXF は用紙上の mm で、縮尺のある図は「部分図」（縮尺を付けて用紙に置いた図）に入っている。
 *   用紙に置いた部分図のうち一番多い縮尺を図面の縮尺とし、用紙全体をその縮尺で実寸（mm）に換算する。
 *   部分図・作図グループの中身は、その場に展開する（部分図の縮尺が図面の縮尺と同じなら、中身は元の実寸のまま）
 * - 作図部品: ブロックにする（置いた所はブロック参照）
 * - 色: 既定義色・ユーザ定義色を RGB 色にする（黒と白は、背景に合わせて白黒が入れ替わる 7 番）
 * - 線種: 線・空白の長さ（用紙上の mm）から破線を作り、図面の線種尺度を縮尺にする
 * - 線幅: 線の太さ（1/100 mm）にする
 * - 寸法: 寸法線・補助線・矢印・寸法値をまとめた寸法にする
 * - ハッチング: 塗り・ユーザ定義（平行線）のハッチングにする。外部定義・パターンは斜線で代用する
 */
import { nearestAci } from '../../core/aci.ts';
import { CadDocument, key } from '../../core/document.ts';
import { addDimBlock } from '../../core/dimension.ts';
import {
  BYLAYER,
  newId,
  type DimensionEntity,
  type Entity,
  type EntityBase,
  type HatchEntity,
  type HatchPatternLine,
  type TextEntity,
} from '../../core/entities.ts';
import {
  add,
  angleOf,
  apply,
  compose,
  DEG,
  dist,
  IDENTITY,
  normAngle,
  polar,
  rotation,
  scaleOf,
  scaling,
  TAU,
  translate,
  type Mat,
  type Vec2,
} from '../../core/geometry.ts';
import { ansi31 } from '../../core/hatch.ts';
import { transformEntity } from '../../core/transform.ts';
import type { ImportReport } from '../dxf/reader.ts';
import { sxfLineTypeName, textCells } from '../jww/common.ts';
import {
  colorRgb,
  lineTypeOf,
  sheetSize,
  widthOf,
  type CurveAttr,
  type SxfArrow,
  type SxfCurve,
  type SxfDimText,
  type SxfDrawing,
  type SxfFeature,
  type SxfSfig,
} from './model.ts';
import { $t } from '../../i18n/index.ts';

/** 読み込んだ SXF の情報（SXF で保存し直すときに使う） */
export interface SxfSourceInfo {
  sheet: SxfDrawing['sheet'];
  attribute?: SxfDrawing['attribute'];
  /** 図面の縮尺の分母（用紙上 1 mm が実寸の何 mm か） */
  scale: number;
}

/** 変換の場所: 座標の変換と、用紙上 1 mm が変換前の座標でいくつか（矢印・点マーカの大きさに使う） */
interface Ctx {
  m: Mat;
  /** 用紙上の 1 mm が、変換前の座標でいくつか */
  perPaper: number;
  /** 呼び出し中の複合図形（循環の検出用） */
  stack: string[];
}

const LABEL: Partial<Record<SxfFeature['k'], string>> = {
  point_marker: $t`点マーカ`,
  line: $t`線分`,
  polyline: $t`折線`,
  circle: $t`円`,
  arc: $t`円弧`,
  ellipse: $t`楕円`,
  ellipse_arc: $t`楕円弧`,
  text: $t`文字`,
  spline: $t`スプライン`,
  clothoid: $t`クロソイド`,
  sfig_locate: $t`複合図形配置`,
  symbol: $t`既定義シンボル`,
  linear_dim: $t`直線寸法`,
  curve_dim: $t`弧長寸法`,
  angular_dim: $t`角度寸法`,
  radius_dim: $t`半径寸法`,
  diameter_dim: $t`直径寸法`,
  label: $t`引出し線`,
  balloon: $t`バルーン`,
  hatch_ext: $t`ハッチング（外部定義）`,
  hatch_fill: $t`ハッチング（塗り）`,
  hatch_user: $t`ハッチング（ユーザ定義）`,
  hatch_tiles: $t`ハッチング（パターン）`,
};

type DimFeature = Extract<SxfFeature, { k: 'linear_dim' | 'curve_dim' | 'angular_dim' | 'radius_dim' | 'diameter_dim' }>;

/** 矢印の長さ（用紙上の mm。仕様書の矢印の図の大きさ 2.5 mm を倍率 1 とする） */
const ARROW_LEN = 2.5;

export function sxfToDocument(
  d: SxfDrawing,
  fileName: string,
  report: ImportReport,
): { doc: CadDocument; report: ImportReport } {
  return new SxfConverter(d, fileName, report).run();
}

class SxfConverter {
  doc = new CadDocument(false);
  private sfigs = new Map<string, SxfSfig>();
  private blockNames = new Map<string, string>();
  private scale = 1;
  /** 外形の線を描いた複合曲線（同じ場所で、同じ外形を二重に描かないように） */
  private drawnCurves = new WeakMap<Ctx, Set<SxfCurve>>();

  private d: SxfDrawing;
  private report: ImportReport;

  constructor(d: SxfDrawing, fileName: string, report: ImportReport) {
    this.d = d;
    this.report = report;
    this.doc.fileName = fileName;
    for (const s of d.sfigs) this.sfigs.set(s.name, s);
  }

  run(): { doc: CadDocument; report: ImportReport } {
    const { doc, d } = this;
    this.scale = this.mainScale();
    doc.header = { acadVer: 'AC1009', codePage: 'ANSI_932', ltScale: this.scale, insUnits: 4 };
    for (const [i, l] of d.layers.entries()) {
      const layer = doc.ensureLayer(this.layerName(i + 1), 7);
      layer.visible = l.visible;
    }
    const ctx: Ctx = { m: scaling(this.scale), perPaper: 1, stack: [] };
    for (const f of d.items) {
      const out = this.convert(f, ctx);
      if (out.length) this.count(f.k);
      doc.entities.push(...out);
    }
    const info: SxfSourceInfo = { sheet: d.sheet, attribute: d.attribute, scale: this.scale };
    doc.sourceExtras.sxf = info;
    const first = d.layers.findIndex((l) => l.visible);
    if (first >= 0) doc.currentLayer = this.layerName(first + 1);

    const { w, h } = sheetSize(d.sheet);
    const paper = d.sheet.type >= 0 && d.sheet.type <= 4 ? `A${d.sheet.type}` : $t`自由用紙`;
    this.report.warnings.unshift($t`用紙: ${paper}（${fmt(w)} × ${fmt(h)} mm）`);
    if (this.scale !== 1) {
      this.report.warnings.push($t`縮尺 1/${fmt(this.scale)} の部分図があるので、用紙全体を 1/${fmt(this.scale)} で実寸（mm）に換算しました`);
    }
    const a = d.attribute;
    if (a) {
      const parts = [a.title && $t`図面名 ${a.title}`, a.construction && $t`工事名 ${a.construction}`, a.scale && $t`尺度 ${a.scale}`].filter(Boolean);
      if (parts.length) this.report.warnings.push($t`図面表題欄: ${parts.join('、')}`);
    }
    return { doc, report: this.report };
  }

  /** 用紙に置いた部分図の縮尺のうち、一番多いもの（なければ 1） */
  private mainScale(): number {
    const counts = new Map<number, number>();
    for (const f of this.d.items) {
      if (f.k !== 'sfig_locate') continue;
      const s = this.sfigs.get(f.name);
      if (!s || (s.flag !== 1 && s.flag !== 2) || !(f.rx > 0) || Math.abs(f.rx - f.ry) > 1e-9 * f.rx) continue;
      const denom = Number((1 / f.rx).toPrecision(10));
      counts.set(denom, (counts.get(denom) ?? 0) + s.items.length + 1);
    }
    let best = 1;
    let bestN = 0;
    for (const [s, n] of counts) if (n > bestN) [best, bestN] = [s, n];
    return best;
  }

  private count(k: SxfFeature['k']): void {
    const label = LABEL[k] ?? k;
    this.report.counts[label] = (this.report.counts[label] ?? 0) + 1;
  }

  private skip(label: string, n = 1): void {
    this.report.unsupported[label] = (this.report.unsupported[label] ?? 0) + n;
  }

  // ------------------------------------------------------------ 属性

  private layerName(code: number): string {
    if (code < 1) return '0';
    const l = this.d.layers[code - 1];
    if (!l) return '0';
    const name = l.name.trim();
    return name || `レイヤ${code}`;
  }

  private layerOf(code: number): string {
    const name = this.layerName(code);
    this.doc.ensureLayer(name, 7);
    return name;
  }

  private colorOf(code: number): { color: number; trueColor?: number } {
    const rgb = colorRgb(this.d, code);
    if (rgb === undefined || rgb === 0 || rgb === 0xffffff) return { color: 7 };
    return { color: nearestAci(rgb), trueColor: rgb };
  }

  private lineTypeName(code: number): string {
    const t = lineTypeOf(this.d, code);
    if (!t || t.pitch.length < 2 || t.name.toLowerCase() === 'continuous') return 'CONTINUOUS';
    const name = t.predefined ? sxfLineTypeName(t.name) : sxfLineTypeName(t.name.replace(/^\$\$SXF_/i, '') || `USER${code}`);
    if (!this.doc.getLineType(name)) {
      const pattern = t.pitch.map((v, i) => (i % 2 === 0 ? v : -v));
      this.doc.lineTypes.set(key(name), { name, description: `${t.name}（SXF 線種）`, pattern });
    }
    return name;
  }

  private base(layer: number, color: number, type = 1, width = 0, ctx?: Ctx): EntityBase {
    const b: EntityBase = {
      id: newId(),
      layer: this.layerOf(layer),
      ...this.colorOf(color),
      lineType: this.lineTypeName(type),
      lineTypeScale: 1,
    };
    // 線種の長さは用紙上の mm（図面の線種尺度 = 縮尺）。図面と違う縮尺の場所では、その分だけ線種尺度を変える
    if (ctx) {
      const k = (scaleOf(ctx.m) * ctx.perPaper) / this.scale;
      if (Math.abs(k - 1) > 1e-9 && k > 0) b.lineTypeScale = k;
    }
    const w = widthOf(this.d, width);
    if (w !== undefined && w > 0) b.lineWeight = Math.min(211, Math.max(0, Math.round(w * 100)));
    return b;
  }

  private curveBase(f: CurveAttr, ctx: Ctx): EntityBase {
    return this.base(f.layer, f.color, f.type, f.width, ctx);
  }

  // ------------------------------------------------------------ 変換

  /** フィーチャ 1 個 → 図形（変換後の座標） */
  private convert(f: SxfFeature, ctx: Ctx): Entity[] {
    if (f.k === 'sfig_locate') return this.locate(f, ctx);
    let local: Entity[];
    try {
      local = this.local(f, ctx);
    } catch {
      this.skip($t`${LABEL[f.k] ?? f.k}（形の正しくないもの）`);
      return [];
    }
    const m = ctx.m;
    return local.map((e) => {
      const t = transformEntity(e, m);
      if (t.type === 'dimension') {
        delete t.blockTransform;
        // 寸法の見た目（この寸法専用のブロック）も同じように変換する
        const blk = this.doc.getBlock(t.block);
        if (blk) blk.entities = blk.entities.map((p) => transformEntity(p, m));
      }
      return t;
    });
  }

  /** フィーチャ 1 個 → 図形（変換前の座標） */
  private local(f: SxfFeature, ctx: Ctx): Entity[] {
    const P = (x: number, y: number): Vec2 => ({ x, y });
    switch (f.k) {
      case 'point_marker':
        return [{ ...this.base(f.layer, f.color, 1, 0, ctx), type: 'point', p: P(f.x, f.y) }];
      case 'line':
        return [{ ...this.curveBase(f, ctx), type: 'line', p1: P(f.x1, f.y1), p2: P(f.x2, f.y2) }];
      case 'polyline':
        return [this.polyline(this.curveBase(f, ctx), f.xs.map((x, i) => P(x, f.ys[i])))];
      case 'circle':
        return [{ ...this.curveBase(f, ctx), type: 'circle', c: P(f.cx, f.cy), r: f.r }];
      case 'arc': {
        // 向きフラグは形に関係させない（始角から終角へ反時計回り）。仕様書の説明が編によって食い違っていて、
        // 変換ソフトの出力例（寸法の円弧）も始角→終角の反時計回りになっているため
        const a0 = f.a0 * DEG;
        const a1 = f.a1 * DEG;
        return [{ ...this.curveBase(f, ctx), type: 'arc', c: P(f.cx, f.cy), r: f.r, a0: normAngle(a0), a1: normAngle(a1) }];
      }
      case 'ellipse':
      case 'ellipse_arc': {
        let major: Vec2 = polar({ x: 0, y: 0 }, f.rx, f.rot * DEG);
        let ratio = f.ry / f.rx;
        let t0 = f.k === 'ellipse_arc' ? f.a0 * DEG : 0;
        let t1 = f.k === 'ellipse_arc' ? f.a1 * DEG : TAU;
        if (ratio > 1) {
          // Y 方向のほうが長いときは、長軸を 90° 回した向きに取り直す
          major = polar({ x: 0, y: 0 }, f.ry, f.rot * DEG + Math.PI / 2);
          ratio = 1 / ratio;
          t0 -= Math.PI / 2;
          t1 -= Math.PI / 2;
        }
        if (f.k === 'ellipse') [t0, t1] = [0, TAU];
        else {
          t0 = normAngle(t0);
          t1 = normAngle(t1);
        }
        return [{ ...this.curveBase(f, ctx), type: 'ellipse', c: P(f.cx, f.cy), major, ratio, t0, t1 }];
      }
      case 'text': {
        const t = this.text(f, this.base(f.layer, f.color, 1, 0, ctx));
        return t ? [t] : [];
      }
      case 'spline':
        return [this.spline(this.curveBase(f, ctx), f.xs.map((x, i) => P(x, f.ys[i])), f.closed)];
      case 'clothoid':
        return [this.polyline(this.curveBase(f, ctx), clothoidPoints(f))];
      case 'symbol':
        this.skip($t`既定義シンボル（位置に点を置きました）`);
        return [{ ...this.base(f.layer, f.colorFlag ? f.color : 1, 1, 0, ctx), type: 'point', p: P(f.x, f.y) }];
      case 'linear_dim':
      case 'curve_dim':
      case 'angular_dim':
      case 'radius_dim':
      case 'diameter_dim':
        return this.dimension(f, ctx);
      case 'label':
      case 'balloon':
        return this.leader(f, ctx);
      case 'hatch_ext':
      case 'hatch_fill':
      case 'hatch_user':
      case 'hatch_tiles':
        return this.hatch(f, ctx);
      case 'sfig_locate':
        return [];
    }
  }

  private polyline(b: EntityBase, pts: Vec2[]): Entity {
    const closed = pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-9;
    const v = closed ? pts.slice(0, -1) : pts;
    return { ...b, type: 'polyline', vertices: v.map((p) => ({ x: p.x, y: p.y, bulge: 0 })), closed, width: 0 };
  }

  /** スプライン: 頂点は 3 次ベジェ曲線の制御点（4, 7, 10 … 個ならベジェ曲線をつないだもの） */
  private spline(b: EntityBase, pts: Vec2[], closed: boolean): Entity {
    const n = pts.length;
    if (n < 3) return this.polyline(b, pts);
    let degree = 3;
    let knots: number[];
    if (n >= 4 && (n - 1) % 3 === 0) {
      const segs = (n - 1) / 3;
      knots = [0, 0, 0, 0];
      for (let i = 1; i < segs; i++) knots.push(i, i, i);
      knots.push(segs, segs, segs, segs);
    } else {
      degree = Math.min(3, n - 1);
      const inner = n - degree - 1;
      knots = [...Array(degree + 1).fill(0)];
      for (let i = 1; i <= inner; i++) knots.push(i);
      knots.push(...Array(degree + 1).fill(inner + 1));
    }
    return { ...b, type: 'spline', degree, controlPoints: pts, knots, weights: [], fitPoints: [], closed };
  }

  /** 文字。基点の位置（1〜9）を文字の配置にする */
  private text(t: SxfDimText, b: EntityBase): TextEntity | null {
    const value = t.str;
    if (value === '' || !(t.h > 0)) return null;
    const ang = t.angle * DEG;
    const col = (t.bpnt - 1) % 3;
    const row = Math.floor((t.bpnt - 1) / 3);
    const p: Vec2 = { x: t.x, y: t.y };
    const oblique = Math.abs(t.slant) > 1e-9 ? t.slant * DEG : 0;
    if (t.direct === 2) {
      // 縦書き: 文字範囲高 = 列の幅、文字範囲幅 = 列の長さ。基点は列を囲む四角の 9 か所
      const X = polar({ x: 0, y: 0 }, 1, ang);
      const Y = polar({ x: 0, y: 0 }, 1, ang + Math.PI / 2);
      const len = t.w > 0 ? t.w : [...value].length * t.h;
      const topLeft = add(p, add(mulv(X, (-col / 2) * t.h), mulv(Y, (1 - row / 2) * len)));
      return {
        ...b,
        type: 'text',
        p: add(topLeft, mulv(X, 0.05 * t.h)),
        height: t.h,
        rotation: normAngle(ang - Math.PI / 2),
        vertical: 'font',
        value,
        widthFactor: 1,
        oblique,
        hAlign: 0,
        vAlign: 0,
        style: this.fontName(t.font),
      };
    }
    const cells = textCells(value);
    let wf = 1;
    if (t.w > 0 && cells > 0) {
      const fit = t.w / (t.h * cells);
      if (fit > 0.05 && fit < 20) wf = fit;
    }
    return {
      ...b,
      type: 'text',
      p,
      p2: { ...p },
      height: t.h,
      rotation: normAngle(ang),
      value,
      widthFactor: wf,
      oblique,
      hAlign: col,
      vAlign: row === 0 ? 1 : row === 1 ? 2 : 3,
      style: this.fontName(t.font),
    };
  }

  private fontName(code: number): string {
    const f = this.d.fonts[code - 1]?.trim();
    return f || 'STANDARD';
  }

  // ------------------------------------------------------------ 寸法・引出し線

  /** 矢印の図形（tip = 矢印の先、dir = 矢印の向き（ラジアン）、size = 長さ） */
  private arrow(code: number, tip: Vec2, dir: number, size: number, b: EntityBase): Entity[] {
    const back = polar(tip, size, dir + Math.PI);
    const half = size / 6;
    const l = polar(back, half, dir + Math.PI / 2);
    const r = polar(back, half, dir - Math.PI / 2);
    const line = (p1: Vec2, p2: Vec2): Entity => ({ ...b, id: newId(), type: 'line', p1, p2 });
    const disc = (c: Vec2, rad: number): Entity => ({
      ...b,
      id: newId(),
      type: 'hatch',
      pattern: 'SOLID',
      solid: true,
      loops: [Array.from({ length: 24 }, (_, i) => polar(c, rad, (i / 24) * TAU))],
      patternLines: [],
      patternAngle: 0,
      patternScale: 1,
    });
    const box = (filled: boolean): Entity[] => {
      const h = size / 2;
      const pts = [polar(polar(tip, h, dir), h, dir + Math.PI / 2), polar(polar(tip, h, dir), h, dir - Math.PI / 2)];
      const q = [polar(polar(tip, -h, dir), h, dir - Math.PI / 2), polar(polar(tip, -h, dir), h, dir + Math.PI / 2)];
      const loop = [pts[0], pts[1], q[0], q[1]];
      if (filled) return [{ ...b, id: newId(), type: 'solid', pts: [loop[0], loop[1], loop[3], loop[2]] }];
      return loop.map((p, i) => line(p, loop[(i + 1) % 4]));
    };
    switch (code) {
      case 6: // filled arrow
        return [{ ...b, id: newId(), type: 'solid', pts: [tip, l, r, r] }];
      case 1: // blanked arrow
      case 11: // unfilled arrow
        return [line(tip, l), line(l, r), line(r, tip)];
      case 9: // open arrow
        return [line(tip, l), line(tip, r)];
      case 3: // blanked dot
      case 4: // dimension origin
        return [{ ...b, id: newId(), type: 'circle', c: tip, r: size / 2 }];
      case 7: // filled dot
        return [disc(tip, size / 2)];
      case 2:
        return box(false);
      case 5:
        return box(true);
      case 8: // integral symbol（斜線で代用）
      case 10: // slash
        return [line(polar(tip, size / 2, dir + Math.PI / 4), polar(tip, size / 2, dir + Math.PI / 4 + Math.PI))];
      default:
        return [];
    }
  }

  /** 寸法の矢印。向きは P21 の向き、なければ外向き・内向きから決める（outward = 外向きの向き） */
  private dimArrow(a: SxfArrow, outward: number, ctx: Ctx, b: EntityBase): Entity[] {
    if (!a.inout || !a.code) return [];
    const dir = a.dir !== undefined ? a.dir * DEG : a.inout === 2 ? outward + Math.PI : outward;
    return this.arrow(a.code, { x: a.x, y: a.y }, dir, ARROW_LEN * (a.r > 0 ? a.r : 1) * ctx.perPaper, b);
  }

  private dimension(f: DimFeature, ctx: Ctx): Entity[] {
    const b = this.curveBase(f, ctx);
    const plain = (): EntityBase => ({ ...b, id: newId(), layer: '0' });
    const parts: Entity[] = [];
    const line = (p1: Vec2, p2: Vec2): void => {
      if (dist(p1, p2) > 1e-12) parts.push({ ...plain(), type: 'line', p1, p2 });
    };
    const ext = (e: { x1: number; y1: number; x2: number; y2: number } | null): void => {
      if (e) line({ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 });
    };
    let shape: Pick<DimensionEntity, 'dimType' | 'defPoint' | 'p13' | 'p14' | 'p15' | 'angle' | 'measurement'>;
    if (f.k === 'linear_dim' || f.k === 'radius_dim' || f.k === 'diameter_dim') {
      const p1 = { x: f.x1, y: f.y1 };
      const p2 = { x: f.x2, y: f.y2 };
      const ang = angleOf(p1, p2);
      line(p1, p2);
      if (f.k === 'linear_dim') {
        ext(f.ho1);
        ext(f.ho2);
        parts.push(...this.dimArrow(f.arr1, ang + Math.PI, ctx, plain()), ...this.dimArrow(f.arr2, ang, ctx, plain()));
        shape = {
          dimType: 0,
          defPoint: p2,
          p13: f.ho1 ? { x: f.ho1.x0, y: f.ho1.y0 } : p1,
          p14: f.ho2 ? { x: f.ho2.x0, y: f.ho2.y0 } : p2,
          p15: { x: 0, y: 0 },
          angle: ang,
          measurement: dist(p1, p2),
        };
      } else if (f.k === 'radius_dim') {
        parts.push(...this.dimArrow(f.arr, ang, ctx, plain()));
        shape = { dimType: 4, defPoint: p1, p13: { x: 0, y: 0 }, p14: { x: 0, y: 0 }, p15: p2, angle: 0, measurement: dist(p1, p2) };
      } else {
        parts.push(...this.dimArrow(f.arr1, ang + Math.PI, ctx, plain()), ...this.dimArrow(f.arr2, ang, ctx, plain()));
        shape = { dimType: 3, defPoint: p2, p13: { x: 0, y: 0 }, p14: { x: 0, y: 0 }, p15: p1, angle: 0, measurement: dist(p1, p2) };
      }
    } else {
      const c = { x: f.cx, y: f.cy };
      const a0 = f.a0 * DEG;
      const a1 = f.a1 * DEG;
      parts.push({ ...plain(), type: 'arc', c, r: f.r, a0: normAngle(a0), a1: normAngle(a1) });
      ext(f.ho1);
      ext(f.ho2);
      parts.push(...this.dimArrow(f.arr1, a0 - Math.PI / 2, ctx, plain()), ...this.dimArrow(f.arr2, a1 + Math.PI / 2, ctx, plain()));
      const sw = normAngle(a1 - a0) || TAU;
      shape =
        f.k === 'angular_dim'
          ? { dimType: 2, defPoint: polar(c, f.r, a1), p13: c, p14: polar(c, f.r, a0), p15: c, angle: 0, measurement: sw }
          : { dimType: 5, defPoint: polar(c, f.r, a1), p13: polar(c, f.r, a0), p14: polar(c, f.r, a1), p15: c, angle: 0, measurement: sw * f.r };
    }
    const t = f.text ? this.text(f.text, plain()) : null;
    if (t) parts.push(t);
    if (!parts.length) return [];
    const name = addDimBlock(this.doc, parts);
    return [
      {
        ...b,
        type: 'dimension',
        block: name,
        ...shape,
        textPoint: t ? { ...t.p } : shape.defPoint,
        text: f.text?.str ?? '',
        style: 'STANDARD',
      },
    ];
  }

  /** 引出し線・バルーン: 線・矢印・文字（バルーンは円も）を普通の図形にする */
  private leader(f: Extract<SxfFeature, { k: 'label' | 'balloon' }>, ctx: Ctx): Entity[] {
    const b = this.curveBase(f, ctx);
    const pts = f.xs.map((x, i) => ({ x, y: f.ys[i] }));
    const out: Entity[] = [];
    if (pts.length >= 2) {
      out.push(this.polyline(b, pts));
      const dir = angleOf(pts[1], pts[0]);
      out.push(...this.arrow(f.arrCode, pts[0], dir, ARROW_LEN * (f.arrR > 0 ? f.arrR : 1) * ctx.perPaper, { ...b, id: newId() }));
    }
    if (f.k === 'balloon' && f.r > 0) out.push({ ...b, id: newId(), type: 'circle', c: { x: f.cx, y: f.cy }, r: f.r });
    const t = f.text ? this.text(f.text, { ...b, id: newId() }) : null;
    if (t) out.push(t);
    return out;
  }

  // ------------------------------------------------------------ ハッチング

  /** 複合曲線 → 閉じた点列 */
  private curveLoop(c: SxfCurve): Vec2[] {
    const out: Vec2[] = [];
    const push = (p: Vec2): void => {
      if (!out.length || dist(out[out.length - 1], p) > 1e-9) out.push(p);
    };
    for (const s of c.segs) {
      switch (s.k) {
        case 'polyline':
          s.xs.forEach((x, i) => push({ x, y: s.ys[i] }));
          break;
        case 'arc': {
          const cc = { x: s.cx, y: s.cy };
          // 複合曲線の中では、つながりに合わせて向きを決める（前の点に近い方の端から描く）
          let a0 = s.a0 * DEG;
          let sw = normAngle((s.a1 - s.a0) * DEG) || TAU;
          const last = out[out.length - 1];
          if (last && dist(last, polar(cc, s.r, a0 + sw)) < dist(last, polar(cc, s.r, a0)) - 1e-9) {
            a0 += sw;
            sw = -sw;
          }
          const n = Math.max(4, Math.ceil((Math.abs(sw) / TAU) * 72));
          for (let i = 0; i <= n; i++) push(polar(cc, s.r, a0 + (sw * i) / n));
          break;
        }
        case 'ellipse_arc': {
          let a0 = s.a0 * DEG;
          let sw = normAngle((s.a1 - s.a0) * DEG) || TAU;
          const rot = rotation(s.rot * DEG);
          const at = (t: number): Vec2 => {
            const q = apply(rot, { x: s.rx * Math.cos(t), y: s.ry * Math.sin(t) });
            return { x: s.cx + q.x, y: s.cy + q.y };
          };
          const last = out[out.length - 1];
          if (last && dist(last, at(a0 + sw)) < dist(last, at(a0)) - 1e-9) {
            a0 += sw;
            sw = -sw;
          }
          const n = Math.max(4, Math.ceil((Math.abs(sw) / TAU) * 72));
          for (let i = 0; i <= n; i++) {
            const t = a0 + (sw * i) / n;
            const q = apply(rot, { x: s.rx * Math.cos(t), y: s.ry * Math.sin(t) });
            push({ x: s.cx + q.x, y: s.cy + q.y });
          }
          break;
        }
        case 'spline': {
          const e = this.spline({ ...EMPTY_BASE }, s.xs.map((x, i) => ({ x, y: s.ys[i] })), false);
          if (e.type === 'spline') for (const p of bezierPoints(e.controlPoints)) push(p);
          else if (e.type === 'polyline') for (const v of e.vertices) push(v);
          break;
        }
      }
    }
    if (out.length > 2 && dist(out[0], out[out.length - 1]) < 1e-9) out.pop();
    return out;
  }

  private hatch(f: Extract<SxfFeature, { out: SxfCurve }>, ctx: Ctx): Entity[] {
    const loops = [f.out, ...f.holes].map((c) => this.curveLoop(c)).filter((l) => l.length >= 3);
    if (!loops.length) return [];
    const out: Entity[] = [];
    // 見える複合曲線は、外形の線として描く
    let drawn = this.drawnCurves.get(ctx);
    if (!drawn) this.drawnCurves.set(ctx, (drawn = new Set()));
    for (const c of [f.out, ...f.holes]) {
      if (!c.visible || drawn.has(c)) continue;
      drawn.add(c);
      const b = this.base(f.layer, c.color, c.type, c.width, ctx);
      for (const s of c.segs) {
        const seg = this.local({ ...s, layer: f.layer, color: c.color, type: c.type, width: c.width } as SxfFeature, ctx);
        out.push(...seg.map((e) => ({ ...e, ...pickAttrs(b), id: newId() })));
      }
    }
    const mk = (color: number, solid: boolean, lines: HatchPatternLine[], pattern: string): HatchEntity => ({
      ...this.base(f.layer, color, 1, 0, ctx),
      type: 'hatch',
      pattern,
      solid,
      loops,
      patternLines: lines,
      patternAngle: 0,
      patternScale: 1,
    });
    switch (f.k) {
      case 'hatch_fill':
        out.push(mk(f.color, true, [], 'SOLID'));
        break;
      case 'hatch_user': {
        const lines: HatchPatternLine[] = f.lines.map((l) => {
          const a = l.angle * DEG;
          const t = lineTypeOf(this.d, l.type);
          const k = ctx.perPaper;
          return {
            angle: a,
            base: { x: l.x, y: l.y },
            offset: polar({ x: 0, y: 0 }, l.spacing, a + Math.PI / 2),
            dashes: t && t.pitch.length >= 2 ? t.pitch.map((v, i) => (i % 2 === 0 ? v : -v) * k) : [],
          };
        });
        out.push(mk(f.lines[0]?.color ?? 1, false, lines, 'USER'));
        break;
      }
      case 'hatch_ext':
      case 'hatch_tiles': {
        this.skip(f.k === 'hatch_ext' ? $t`ハッチング（外部定義）の模様（斜線で表示）` : $t`ハッチング（パターン）の模様（斜線で表示）`);
        const sp = 3 * ctx.perPaper;
        out.push(mk(f.k === 'hatch_tiles' ? f.color : 1, false, ansi31(sp / 3.175), 'ANSI31'));
        break;
      }
    }
    return out;
  }

  // ------------------------------------------------------------ 複合図形

  private locate(f: Extract<SxfFeature, { k: 'sfig_locate' }>, ctx: Ctx): Entity[] {
    const s = this.sfigs.get(f.name);
    if (!s) {
      this.skip($t`定義のない複合図形`);
      return [];
    }
    if (ctx.stack.includes(s.name)) {
      this.skip($t`入れ子が循環している複合図形`);
      return [];
    }
    const uniform = Math.abs(f.rx - f.ry) <= 1e-9 * Math.max(Math.abs(f.rx), 1e-300);
    const geodetic = s.flag === 2;
    // 測地座標系（X が北、Y が東）は、X と Y を入れ替えて数学座標系にする
    const swap: Mat = geodetic ? { a: 0, b: 1, c: 1, d: 0, e: 0, f: 0 } : IDENTITY;
    const place = compose(translate(f.x, f.y), compose(rotation(f.angle * DEG), compose(scaling(f.rx, f.ry), swap)));
    if ((s.flag === 1 || s.flag === 2 || s.flag === 3) && uniform && f.rx > 0) {
      // 部分図・作図グループは、その場に展開する
      const inner: Ctx = { m: compose(ctx.m, place), perPaper: ctx.perPaper / f.rx, stack: [...ctx.stack, s.name] };
      const out: Entity[] = [];
      for (const g of s.items) {
        const es = this.convert(g, inner);
        if (es.length) this.count(g.k);
        out.push(...es);
      }
      return out;
    }
    // 作図部品（と、縦横の尺度が違う部分図）はブロックにする
    const name = this.ensureBlock(s, ctx.perPaper / (Math.abs(f.rx) || 1), [...ctx.stack, s.name]);
    const ins: Entity = {
      id: newId(),
      layer: this.layerOf(f.layer),
      color: BYLAYER,
      lineType: 'BYLAYER',
      lineTypeScale: 1,
      type: 'insert',
      block: name,
      p: { x: f.x, y: f.y },
      sx: geodetic ? f.ry : f.rx,
      sy: geodetic ? f.rx : f.ry,
      rotation: f.angle * DEG,
      cols: 1,
      rows: 1,
      colSpacing: 0,
      rowSpacing: 0,
      attribs: [],
    };
    return [transformEntity(ins, ctx.m)];
  }

  private ensureBlock(s: SxfSfig, perPaper: number, stack: string[]): string {
    const known = this.blockNames.get(s.name);
    if (known) return known;
    let name = s.name.trim().replace(/[<>/\\":;?*|,=`]/g, '_') || 'SXF_PART';
    const base = name;
    for (let i = 2; this.doc.getBlock(name); i++) name = `${base}(${i})`;
    this.blockNames.set(s.name, name);
    const ctx: Ctx = { m: s.flag === 2 ? { a: 0, b: 1, c: 1, d: 0, e: 0, f: 0 } : IDENTITY, perPaper, stack };
    const entities: Entity[] = [];
    for (const g of s.items) entities.push(...this.convert(g, ctx));
    this.doc.blocks.set(key(name), { name, base: { x: 0, y: 0 }, flags: 0, entities });
    return name;
  }
}

const EMPTY_BASE: EntityBase = { id: 0, layer: '0', color: 7, lineType: 'CONTINUOUS', lineTypeScale: 1 };

const pickAttrs = (b: EntityBase): Partial<EntityBase> => {
  const o: Partial<EntityBase> = { layer: b.layer, color: b.color, lineType: b.lineType, lineTypeScale: b.lineTypeScale };
  if (b.trueColor !== undefined) o.trueColor = b.trueColor;
  if (b.lineWeight !== undefined) o.lineWeight = b.lineWeight;
  return o;
};

const mulv = (v: Vec2, s: number): Vec2 => ({ x: v.x * s, y: v.y * s });

const fmt = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/\.?0+$/, ''));

/** ベジェ曲線をつないだ制御点（4, 7, 10 … 個）の曲線上の点 */
function bezierPoints(c: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  if (c.length < 4 || (c.length - 1) % 3 !== 0) return c;
  for (let s = 0; s + 3 < c.length; s += 3) {
    const [a, b, d, e] = [c[s], c[s + 1], c[s + 2], c[s + 3]];
    for (let i = s === 0 ? 0 : 1; i <= 16; i++) {
      const t = i / 16;
      const u = 1 - t;
      out.push({
        x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * d.x + t * t * t * e.x,
        y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * d.y + t * t * t * e.y,
      });
    }
  }
  return out;
}

/**
 * クロソイド曲線の点列。配置基点が曲率 0 の点（原点）で、パラメータ A、曲線長 l0〜l1 の部分。
 * 時計回りのときは左右を反転し、回転角だけ回す
 */
export function clothoidPoints(f: { x: number; y: number; param: number; dir: number; angle: number; l0: number; l1: number }): Vec2[] {
  const A = f.param;
  const n = Math.max(16, Math.min(400, Math.ceil(Math.abs(f.l1 - f.l0) / Math.max(A / 50, 1e-6))));
  const steps = 8;
  const at = (L: number): Vec2 => {
    // ∫0^L (cos, sin)(s²/2A²) ds をシンプソン則で
    const m = Math.max(steps, Math.ceil((Math.abs(L) / Math.max(A, 1e-9)) * 40)) * 2;
    const h = L / m;
    let sx = 0;
    let sy = 0;
    for (let i = 0; i <= m; i++) {
      const s = i * h;
      const th = (s * s) / (2 * A * A);
      const w = i === 0 || i === m ? 1 : i % 2 ? 4 : 2;
      sx += w * Math.cos(th);
      sy += w * Math.sin(th);
    }
    return { x: (sx * h) / 3, y: (sy * h) / 3 };
  };
  const rot = rotation(f.angle * DEG);
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const L = f.l0 + ((f.l1 - f.l0) * i) / n;
    const q = at(L);
    if (f.dir === 1) q.y = -q.y;
    const r = apply(rot, q);
    out.push({ x: f.x + r.x, y: f.y + r.y });
  }
  return out;
}

