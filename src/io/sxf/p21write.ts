/**
 * SXF の P21 形式（STEP AP202 のサブセット）の書き出し。中間データ（SxfDrawing）から書く。
 * インスタンスの組み立て方は「SXF Ver.3.1 仕様書・同解説 STEP AP202 サブセット編」のサンプルに合わせている。
 * 文字は ASCII だけで書き、日本語は \X2\…\X0\（UTF-16）にする。
 */
import {
  SXF_ARROWS,
  SXF_COLORS,
  SXF_LINETYPES,
  SXF_MARKERS,
  SXF_WIDTHS,
  sheetSize,
  type CurveAttr,
  type SxfArrow,
  type SxfCurve,
  type SxfDimText,
  type SxfDrawing,
  type SxfExtLine,
  type SxfFeature,
} from './model.ts';
import { P21_BASELINE } from './p21.ts';
import { sxfHeader, type SxfFileInfo } from './sfc.ts';
import { encodeStepString, len6, real14, sq, StepWriter } from './step.ts';

const RAD = Math.PI / 180;
const PRE_COLOURS = new Set(['black', 'red', 'green', 'blue', 'yellow', 'magenta', 'cyan', 'white']);
const FLAG_PREFIX = ['', '$$SXF_FM_', '$$SXF_FG_', '$$SXF_G_', '$$SXF_P_'];
const ROW = ['baseline', 'middleline', 'topline'];
const COL = ['left', 'centre', 'right'];

export function writeP21(d: SxfDrawing, info: SxfFileInfo): { text: string; bytes: Uint8Array } {
  const text = new P21Writer(d).write(info);
  return { text, bytes: new TextEncoder().encode(text) };
}

class P21Writer {
  private w = new StepWriter();
  private d: SxfDrawing;
  private unit = '';
  private colours: string[] = [];
  private fonts: string[] = [];
  private widths: string[] = [];
  private fontRefs: string[] = [];
  /** レイヤコード → 入れる注記 */
  private layerItems = new Map<number, string[]>();
  private dummyLayer: string[] = [];
  private invisible: string[] = [];
  private maps = new Map<string, string>();

  constructor(d: SxfDrawing) {
    this.d = d;
  }

  write(info: SxfFileInfo): string {
    const { w, d } = this;
    this.unit = w.add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
    // 色
    for (const c of SXF_COLORS) {
      if (PRE_COLOURS.has(c.name)) this.colours.push(w.add(`DRAUGHTING_PRE_DEFINED_COLOUR('${c.name}')`));
      else this.colours.push(w.add(`COLOUR_RGB('$$SXF_${c.name}',${rgb(c.rgb)})`));
    }
    for (const [r, g, b] of d.userColors) this.colours.push(w.add(`COLOUR_RGB('',${rgb((r << 16) | (g << 8) | b)})`));
    // 線種
    for (const t of SXF_LINETYPES) this.fonts.push(w.add(`DRAUGHTING_PRE_DEFINED_CURVE_FONT('${t.name}')`));
    this.fonts.push(this.fonts[0]); // 16 番は使わない
    for (const t of d.userLineTypes) {
      const pats: string[] = [];
      for (let i = 0; i + 1 < t.pitch.length; i += 2) pats.push(w.add(`CURVE_STYLE_FONT_PATTERN(${len6(t.pitch[i])},${len6(t.pitch[i + 1])})`));
      this.fonts.push(w.add(`CURVE_STYLE_FONT(${sq(`$$SXF_${t.name}`)},(${pats.join(',')}))`));
    }
    // 線幅
    for (const v of SXF_WIDTHS) this.widths.push(w.add(`LENGTH_MEASURE_WITH_UNIT(POSITIVE_LENGTH_MEASURE(${len6(v)}),${this.unit})`));
    this.widths.push(this.widths[0]); // 10 番は使わない
    for (const v of d.userWidths) this.widths.push(w.add(`LENGTH_MEASURE_WITH_UNIT(POSITIVE_LENGTH_MEASURE(${len6(v)}),${this.unit})`));
    // 文字フォント
    for (const f of d.fonts) {
      const src = w.add(`EXTERNAL_SOURCE(IDENTIFIER('scadec'))`);
      this.fontRefs.push(w.add(`EXTERNALLY_DEFINED_TEXT_FONT(IDENTIFIER(${sq(f)}),${src})`));
    }
    // 複合図形
    for (const s of d.sfigs) {
      const items = s.items.flatMap((f) => this.feature(f));
      const origin = w.add(`AXIS2_PLACEMENT_2D(' ',${this.pt(0, 0)},$)`);
      const ctx = this.context();
      const rep = w.add(`DRAUGHTING_SUBFIGURE_REPRESENTATION(${sq(FLAG_PREFIX[s.flag] + s.name)},(${[...items, origin].join(',')}),${ctx})`);
      this.maps.set(s.name, w.add(`SYMBOL_REPRESENTATION_MAP(${origin},${rep})`));
    }
    // 用紙
    const items = d.items.flatMap((f) => this.feature(f));
    const { w: sw, h: sh } = sheetSize(d.sheet);
    const box = w.add(`PLANAR_BOX(' ',${len6(sw)},${len6(sh)},${w.add(`AXIS2_PLACEMENT_2D(' ',${this.pt(0, 0)},${this.dir(0)})`)})`);
    const ctx = this.context();
    const sheetName = d.sheet.type >= 0 && d.sheet.type <= 4 ? `A${d.sheet.type}_${d.sheet.orient === 0 ? 'vertical' : 'horizontal'}` : 'FREE';
    const sheet = w.add(`DRAWING_SHEET_REVISION('${sheetName}',(${[...items, box].join(',')}),${ctx},'01')`);
    this.attribute(sheet, box);
    // レイヤ
    if (this.dummyLayer.length) {
      const pla = w.add(`PRESENTATION_LAYER_ASSIGNMENT('$$SXF_dummy_layer_for_subfigure',' ',(${this.dummyLayer.join(',')}))`);
      w.add(`PRESENTATION_LAYER_USAGE(${pla},${sheet})`);
    }
    const hidden: string[] = [];
    d.layers.forEach((l, i) => {
      const its = this.layerItems.get(i + 1);
      if (!its?.length) return; // SXF の P21 では、図形のないレイヤは書けない
      const pla = w.add(`PRESENTATION_LAYER_ASSIGNMENT(${sq(l.name)},' ',(${its.join(',')}))`);
      w.add(`PRESENTATION_LAYER_USAGE(${pla},${sheet})`);
      if (!l.visible) hidden.push(pla);
    });
    const inv = [...hidden, ...this.invisible];
    if (inv.length) w.add(`INVISIBILITY((${inv.join(',')}))`);

    const lines = sxfHeader('AP202', info, encodeStepString);
    lines.push('DATA;', ...w.lines, 'ENDSEC;', 'END-ISO-10303-21;', '');
    return lines.join('\r\n');
  }

  // ------------------------------------------------------------ 道具

  private pt(x: number, y: number): string {
    return this.w.add(`CARTESIAN_POINT(' ',(${len6(x)},${len6(y)}))`);
  }

  /** 角度（度）の向き */
  private dir(angle: number): string {
    return this.w.add(`DIRECTION(' ',(${real14(Math.cos(angle * RAD))},${real14(Math.sin(angle * RAD))}))`);
  }

  private placement(x: number, y: number, angle?: number): string {
    return this.w.add(`AXIS2_PLACEMENT_2D(' ',${this.pt(x, y)},${angle === undefined ? '$' : this.dir(angle)})`);
  }

  private context(): string {
    const { w } = this;
    const ang = w.add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
    const ln = w.add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
    return w.add(`(GEOMETRIC_REPRESENTATION_CONTEXT(2)GLOBAL_UNIT_ASSIGNED_CONTEXT((${ang},${ln}))REPRESENTATION_CONTEXT('ID1','2D'))`);
  }

  private width(code: number): string {
    return this.widths[code - 1] ?? this.widths[0];
  }

  private colour(code: number): string {
    return this.colours[code - 1] ?? this.colours[0];
  }

  private curveStyle(a: { color: number; type: number; width: number }): string {
    const font = this.fonts[a.type - 1] ?? this.fonts[0];
    const cs = this.w.add(`CURVE_STYLE(' ',${font},${this.width(a.width)},${this.colour(a.color)})`);
    return this.w.add(`PRESENTATION_STYLE_ASSIGNMENT((${cs}))`);
  }

  private onLayer(layer: number, ref: string): void {
    if (layer >= 1 && layer <= this.d.layers.length) {
      let l = this.layerItems.get(layer);
      if (!l) this.layerItems.set(layer, (l = []));
      l.push(ref);
    }
  }

  /** 線の注記（complex instance）。extra は DIMENSION_CURVE() など、名前順に差し込む部分 */
  private curveOcc(psa: string, geom: string, extra: string[] = [], name = ' '): string {
    const parts = [
      'ANNOTATION_CURVE_OCCURRENCE()',
      'ANNOTATION_OCCURRENCE()',
      'DRAUGHTING_ANNOTATION_OCCURRENCE()',
      'GEOMETRIC_REPRESENTATION_ITEM()',
      `REPRESENTATION_ITEM(${sq(name)})`,
      `STYLED_ITEM((${psa}),${geom})`,
      ...extra,
    ].sort();
    return this.w.add(`(${parts.join('')})`);
  }

  // ------------------------------------------------------------ 曲線

  /** 線のフィーチャ → 曲線のジオメトリ */
  private geometry(f: SxfFeature): string | null {
    const { w } = this;
    switch (f.k) {
      case 'line':
        return this.lineGeom(f.x1, f.y1, f.x2, f.y2);
      case 'polyline':
        return w.add(`POLYLINE(' ',(${f.xs.map((x, i) => this.pt(x, f.ys[i])).join(',')}))`);
      case 'circle':
        return w.add(`CIRCLE(' ',${this.placement(f.cx, f.cy)},${len6(f.r)})`);
      case 'arc': {
        const c = w.add(`CIRCLE(' ',${this.placement(f.cx, f.cy)},${len6(f.r)})`);
        return w.add(`TRIMMED_CURVE(' ',${c},(PARAMETER_VALUE(${real14(f.a0 * RAD)})),(PARAMETER_VALUE(${real14(f.a1 * RAD)})),.T.,.PARAMETER.)`);
      }
      case 'ellipse':
        return w.add(`ELLIPSE(' ',${this.placement(f.cx, f.cy, f.rot)},${len6(f.rx)},${len6(f.ry)})`);
      case 'ellipse_arc': {
        const e = w.add(`ELLIPSE(' ',${this.placement(f.cx, f.cy, f.rot)},${len6(f.rx)},${len6(f.ry)})`);
        return w.add(`TRIMMED_CURVE(' ',${e},(PARAMETER_VALUE(${real14(f.a0 * RAD)})),(PARAMETER_VALUE(${real14(f.a1 * RAD)})),.T.,.PARAMETER.)`);
      }
      case 'spline':
        return w.add(`BEZIER_CURVE(' ',3,(${f.xs.map((x, i) => this.pt(x, f.ys[i])).join(',')}),.UNSPECIFIED.,${f.closed ? '.T.' : '.F.'},.U.)`);
      case 'clothoid': {
        const c = w.add(`CLOTHOID('${f.dir}',${this.placement(f.x, f.y, f.angle)},${len6(f.param)})`);
        return w.add(`TRIMMED_CURVE('${len6(f.l0)},${len6(f.l1)}',${c},(PARAMETER_VALUE(${len6(f.l0)})),(PARAMETER_VALUE(${len6(f.l1)})),.T.,.PARAMETER.)`);
      }
      default:
        return null;
    }
  }

  /** 線分（trimmed_curve。元の直線の点 base は、寸法の補助線の基点に使う） */
  private lineGeom(x1: number, y1: number, x2: number, y2: number, bx = x1, by = y1): string {
    const { w } = this;
    const p2 = this.pt(x2, y2);
    const p1 = this.pt(x1, y1);
    const d = w.add(`DIRECTION(' ',(${len6(x2 - x1)},${len6(y2 - y1)}))`);
    const v = w.add(`VECTOR(' ',${d},1.000000)`);
    const base = bx === x1 && by === y1 ? p1 : this.pt(bx, by);
    const l = w.add(`LINE(' ',${base},${v})`);
    return w.add(`TRIMMED_CURVE(' ',${l},(${p1}),(${p2}),.T.,.CARTESIAN.)`);
  }

  // ------------------------------------------------------------ フィーチャ

  /** フィーチャ → 表現の要素（注記・寸法）の参照 */
  private feature(f: SxfFeature): string[] {
    const { w } = this;
    switch (f.k) {
      case 'line':
      case 'polyline':
      case 'circle':
      case 'arc':
      case 'ellipse':
      case 'ellipse_arc':
      case 'spline':
      case 'clothoid': {
        const g = this.geometry(f);
        if (!g) return [];
        const occ = this.curveOcc(this.curveStyle(f), g);
        this.onLayer(f.layer, occ);
        return [occ];
      }
      case 'text': {
        const occ = this.textOcc(f, f.color);
        this.onLayer(f.layer, occ);
        return [occ];
      }
      case 'point_marker': {
        const target = w.add(`SYMBOL_TARGET(' ',${this.placement(f.x, f.y, f.angle)},${real14(f.scale || 1)},${real14(f.scale || 1)})`);
        const sym = w.add(`PRE_DEFINED_POINT_MARKER_SYMBOL('${SXF_MARKERS[f.marker - 1] ?? 'dot'}')`);
        const occ = this.symbolOcc(w.add(`DEFINED_SYMBOL(' ',${sym},${target})`), f.color);
        this.onLayer(f.layer, occ);
        return [occ];
      }
      case 'symbol': {
        const target = w.add(`SYMBOL_TARGET(' ',${this.placement(f.x, f.y, f.angle)},${real14(f.scale || 1)},${real14(f.scale || 1)})`);
        const src = w.add(`EXTERNAL_SOURCE(IDENTIFIER('scadec'))`);
        const sym = w.add(`EXTERNALLY_DEFINED_SYMBOL(IDENTIFIER(${sq(f.name)}),${src})`);
        const occ = this.symbolOcc(w.add(`DEFINED_SYMBOL(' ',${sym},${target})`), f.colorFlag ? f.color : undefined);
        this.onLayer(f.layer, occ);
        return [occ];
      }
      case 'sfig_locate': {
        const map = this.maps.get(f.name);
        if (!map) return [];
        const target = w.add(`SYMBOL_TARGET(' ',${this.placement(f.x, f.y, f.angle)},${real14(f.rx)},${real14(f.ry)})`);
        const mi = w.add(`(ANNOTATION_SYMBOL()GEOMETRIC_REPRESENTATION_ITEM()MAPPED_ITEM(${map},${target})REPRESENTATION_ITEM(' '))`);
        const psa = w.add('PRESENTATION_STYLE_ASSIGNMENT((NULL_STYLE(.NULL.)))');
        const s = this.d.sfigs.find((x) => x.name === f.name);
        const occ = w.add(
          `(ANNOTATION_OCCURRENCE()ANNOTATION_SUBFIGURE_OCCURRENCE()ANNOTATION_SYMBOL_OCCURRENCE()DRAUGHTING_ANNOTATION_OCCURRENCE()GEOMETRIC_REPRESENTATION_ITEM()REPRESENTATION_ITEM(${sq(FLAG_PREFIX[s?.flag ?? 4] + f.name)})STYLED_ITEM((${psa}),${mi}))`,
        );
        if (f.layer >= 1 && f.layer <= this.d.layers.length) this.onLayer(f.layer, occ);
        else this.dummyLayer.push(occ);
        return [occ];
      }
      case 'linear_dim':
      case 'curve_dim':
      case 'angular_dim':
      case 'radius_dim':
      case 'diameter_dim':
        return this.dimension(f);
      case 'label':
      case 'balloon':
        return this.leader(f);
      case 'hatch_ext':
      case 'hatch_fill':
      case 'hatch_user':
      case 'hatch_tiles':
        return this.hatch(f);
    }
  }

  /** 文字の注記。名前は寸法値なら 'dimension value' */
  private textOcc(t: SxfDimText, color: number, name = ' '): string {
    const { w } = this;
    const row = Math.floor((t.bpnt - 1) / 3);
    const col = (t.bpnt - 1) % 3;
    // 配置点は文字の下側の基準線の上（読み込みの逆）
    const up = (t.angle + 90) * RAD;
    const off = -P21_BASELINE * t.h + (row * t.h) / 2;
    const px = t.x - Math.cos(up) * off;
    const py = t.y - Math.sin(up) * off;
    const n = [...t.str].length || 1;
    const cw = t.w > 0 ? Math.max((t.w - t.spc * (n - 1)) / n, 1e-6) : t.h;
    const ext = w.add(`PLANAR_EXTENT(' ',${len6(t.w > 0 ? t.w : cw * n)},${len6(t.h)})`);
    const pl = this.placement(px, py, t.angle);
    const font = this.fontRefs[t.font - 1] ?? this.defaultFont();
    const lit = w.add(
      `TEXT_LITERAL_WITH_EXTENT('$$SXF_${ROW[row] ?? 'baseline'} ${COL[col] ?? 'left'}',${sq(t.str)},${pl},'baseline ${COL[col] ?? 'left'}',${t.direct === 2 ? '.DOWN.' : '.RIGHT.'},${font},${ext})`,
    );
    const fc = w.add(`TEXT_STYLE_FOR_DEFINED_FONT(${this.colour(color)})`);
    const ts = w.add(
      `(TEXT_STYLE(' ',${fc})TEXT_STYLE_WITH_BOX_CHARACTERISTICS((BOX_HEIGHT(${len6(t.h)}),BOX_WIDTH(${len6(cw)}),BOX_SLANT_ANGLE(${real14(t.slant * RAD)}),BOX_ROTATE_ANGLE(${real14(0)})))TEXT_STYLE_WITH_SPACING(LENGTH_MEASURE(${len6(t.spc)})))`,
    );
    const psa = w.add(`PRESENTATION_STYLE_ASSIGNMENT((${ts}))`);
    return w.add(
      `(ANNOTATION_OCCURRENCE()ANNOTATION_TEXT_OCCURRENCE()DRAUGHTING_ANNOTATION_OCCURRENCE()GEOMETRIC_REPRESENTATION_ITEM()REPRESENTATION_ITEM(${sq(name)})STYLED_ITEM((${psa}),${lit}))`,
    );
  }

  private defaultFont(): string {
    if (!this.fontRefs.length) {
      const src = this.w.add(`EXTERNAL_SOURCE(IDENTIFIER('scadec'))`);
      this.fontRefs.push(this.w.add(`EXTERNALLY_DEFINED_TEXT_FONT(IDENTIFIER(${sq('ＭＳ ゴシック')}),${src})`));
    }
    return this.fontRefs[0];
  }

  /** 記号の注記。extra は DIMENSION_CURVE_TERMINATOR(.ORIGIN.) など */
  private symbolOcc(defined: string, color: number | undefined, extra: string[] = [], name = ' '): string {
    const { w } = this;
    let psa: string;
    if (color !== undefined) {
      const ss = w.add(`SYMBOL_STYLE(' ',${w.add(`SYMBOL_COLOUR(${this.colour(color)})`)})`);
      psa = w.add(`PRESENTATION_STYLE_ASSIGNMENT((${ss}))`);
    } else psa = w.add('PRESENTATION_STYLE_ASSIGNMENT((NULL_STYLE(.NULL.)))');
    const parts = [
      'ANNOTATION_OCCURRENCE()',
      'ANNOTATION_SYMBOL_OCCURRENCE()',
      'DRAUGHTING_ANNOTATION_OCCURRENCE()',
      'GEOMETRIC_REPRESENTATION_ITEM()',
      `REPRESENTATION_ITEM(${sq(name)})`,
      `STYLED_ITEM((${psa}),${defined})`,
      ...extra,
    ].sort();
    return w.add(`(${parts.join('')})`);
  }

  /** 矢印（端末記号）。向き dir がなければ、tip から other の反対向き（外向き）・同じ向き（内向き） */
  private terminator(a: SxfArrow, outward: number, color: number, extra: string[], name: string): string | null {
    if (!a.code || !a.inout) return null;
    const { w } = this;
    const dir = a.dir ?? (a.inout === 2 ? outward + 180 : outward);
    const target = w.add(`SYMBOL_TARGET(' ',${this.placement(a.x, a.y, dir)},${real14(a.r || 1)},${real14(a.r || 1)})`);
    const sym = w.add(`PRE_DEFINED_TERMINATOR_SYMBOL('${SXF_ARROWS[a.code - 1] ?? 'filled arrow'}')`);
    return this.symbolOcc(w.add(`DEFINED_SYMBOL(' ',${sym},${target})`), color, extra, name);
  }

  // ------------------------------------------------------------ 寸法・引出し線

  private dimension(f: Extract<SxfFeature, { k: 'linear_dim' | 'curve_dim' | 'angular_dim' | 'radius_dim' | 'diameter_dim' }>): string[] {
    const { w } = this;
    const psa = this.curveStyle(f);
    let geom: string;
    let out1 = 0;
    let out2 = 0;
    if (f.k === 'curve_dim' || f.k === 'angular_dim') {
      const c = w.add(`CIRCLE(' ',${this.placement(f.cx, f.cy)},${len6(f.r)})`);
      geom = w.add(`TRIMMED_CURVE(' ',${c},(PARAMETER_VALUE(${real14(f.a0 * RAD)})),(PARAMETER_VALUE(${real14(f.a1 * RAD)})),.T.,.PARAMETER.)`);
      out1 = f.a0 - 90;
      out2 = f.a1 + 90;
    } else if (f.k === 'linear_dim' || f.k === 'radius_dim' || f.k === 'diameter_dim') {
      geom = this.lineGeom(f.x1, f.y1, f.x2, f.y2);
      out2 = (Math.atan2(f.y2 - f.y1, f.x2 - f.x1) * 180) / Math.PI;
      out1 = out2 + 180;
    } else return [];
    const dc = this.curveOcc(psa, geom, ['DIMENSION_CURVE()']);
    const members = [dc];
    this.onLayer(f.layer, dc);
    if (f.k === 'linear_dim' || f.k === 'curve_dim' || f.k === 'angular_dim') {
      const prj = (e: SxfExtLine | null, n: string): void => {
        if (!e) return;
        const occ = this.curveOcc(psa, this.lineGeom(e.x1, e.y1, e.x2, e.y2, e.x0, e.y0), ['PROJECTION_CURVE()'], n);
        members.push(occ);
        this.onLayer(f.layer, occ);
      };
      prj(f.ho1, '$$SXF_prj_1');
      prj(f.ho2, '$$SXF_prj_2');
    }
    let text: string | null = null;
    if (f.text) {
      text = this.textOcc(f.text, f.color, 'dimension value');
      members.push(text);
      this.onLayer(f.layer, text);
    }
    const term = (a: SxfArrow, outward: number, end: 'ORIGIN' | 'TARGET', name: string): void => {
      const occ = this.terminator(a, outward, f.color, [`DIMENSION_CURVE_TERMINATOR(.${end}.)`, `TERMINATOR_SYMBOL(${dc})`], name);
      if (occ) {
        members.push(occ);
        this.onLayer(f.layer, occ);
      }
    };
    if (f.k === 'radius_dim') term(f.arr, out2, 'TARGET', ' ');
    else {
      term(f.arr1, out1, 'ORIGIN', '$$SXF_arw_1');
      term(f.arr2, out2, 'TARGET', '$$SXF_arw_2');
    }
    const kind = {
      linear_dim: 'LINEAR_DIMENSION()',
      curve_dim: 'CURVE_DIMENSION()',
      angular_dim: 'ANGULAR_DIMENSION()',
      radius_dim: 'RADIUS_DIMENSION()',
      diameter_dim: 'DIAMETER_DIMENSION()',
    }[f.k];
    const parts = [
      kind,
      'DIMENSION_CURVE_DIRECTED_CALLOUT()',
      `DRAUGHTING_CALLOUT((${members.join(',')}))`,
      'DRAUGHTING_ELEMENTS()',
      'GEOMETRIC_REPRESENTATION_ITEM()',
      "REPRESENTATION_ITEM(' ')",
    ].sort();
    const callout = w.add(`(${parts.join('')})`);
    const out = [callout];
    if (text) {
      const sdc = w.add(`(DRAUGHTING_CALLOUT((${text}))DRAUGHTING_ELEMENTS()GEOMETRIC_REPRESENTATION_ITEM()REPRESENTATION_ITEM(' ')STRUCTURED_DIMENSION_CALLOUT())`);
      w.add(`DIMENSION_CALLOUT_RELATIONSHIP('primary',' ',${callout},${sdc})`);
      out.unshift(sdc);
    }
    return out;
  }

  private leader(f: Extract<SxfFeature, { k: 'label' | 'balloon' }>): string[] {
    const { w } = this;
    if (f.xs.length < 2) return [];
    const psa = this.curveStyle(f);
    const pl = w.add(`POLYLINE(' ',(${f.xs.map((x, i) => this.pt(x, f.ys[i])).join(',')}))`);
    const lc = this.curveOcc(psa, pl, ['LEADER_CURVE()']);
    const members = [lc];
    this.onLayer(f.layer, lc);
    if (f.k === 'balloon') {
      const c = this.curveOcc(psa, w.add(`CIRCLE(' ',${this.placement(f.cx, f.cy)},${len6(f.r)})`));
      members.push(c);
      this.onLayer(f.layer, c);
    }
    if (f.text) {
      const t = this.textOcc(f.text, f.color, 'dimension value');
      members.push(t);
      this.onLayer(f.layer, t);
    }
    if (f.arrCode) {
      const dir = (Math.atan2(f.ys[0] - f.ys[1], f.xs[0] - f.xs[1]) * 180) / Math.PI;
      const occ = this.terminator(
        { code: f.arrCode, inout: 1, x: f.xs[0], y: f.ys[0], r: f.arrR, dir },
        dir,
        f.color,
        ['LEADER_TERMINATOR()', `TERMINATOR_SYMBOL(${lc})`],
        ' ',
      );
      if (occ) {
        members.push(occ);
        this.onLayer(f.layer, occ);
      }
    }
    return [w.add(`(DRAUGHTING_CALLOUT((${members.join(',')}))DRAUGHTING_ELEMENTS()GEOMETRIC_REPRESENTATION_ITEM()LEADER_DIRECTED_CALLOUT()REPRESENTATION_ITEM(' '))`)];
  }

  // ------------------------------------------------------------ ハッチング

  /** 複合曲線（と、その線の注記） */
  private composite(c: SxfCurve): string {
    const { w } = this;
    const segs: string[] = [];
    for (const s of c.segs) {
      const g = this.geometry(s);
      if (g) segs.push(w.add(`COMPOSITE_CURVE_SEGMENT(.CONTINUOUS.,.T.,${g})`));
    }
    const cc = w.add(`COMPOSITE_CURVE(' ',(${segs.join(',')}),.T.)`);
    const attr: CurveAttr = { layer: 0, color: c.color, type: c.type, width: c.width };
    const occ = this.curveOcc(this.curveStyle(attr), cc);
    if (!c.visible) this.invisible.push(occ);
    return cc;
  }

  private hatch(f: Extract<SxfFeature, { out: SxfCurve }>): string[] {
    const { w } = this;
    const curves = [f.out, ...f.holes].map((c) => this.composite(c));
    const area = w.add(`ANNOTATION_FILL_AREA(' ',(${curves.join(',')}))`);
    let styles: string[];
    let at = firstPoint(f.out);
    switch (f.k) {
      case 'hatch_fill':
        styles = [w.add(`FILL_AREA_STYLE_COLOUR(' ',${this.colour(f.color)})`)];
        break;
      case 'hatch_ext': {
        const src = w.add(`EXTERNAL_SOURCE(IDENTIFIER('scadec'))`);
        styles = [w.add(`EXTERNALLY_DEFINED_HATCH_STYLE(IDENTIFIER(${sq(f.name)}),${src},' ')`)];
        break;
      }
      case 'hatch_user':
        styles = f.lines.map((l) => {
          const start = this.pt(l.x, l.y);
          const v = w.add(`VECTOR(' ',${this.dir(l.angle + 90)},${len6(l.spacing)})`);
          const rf = w.add(`ONE_DIRECTION_REPEAT_FACTOR(' ',${v})`);
          const cs = w.add(`CURVE_STYLE(' ',${this.fonts[l.type - 1] ?? this.fonts[0]},${this.width(l.width)},${this.colour(l.color)})`);
          return w.add(`FILL_AREA_STYLE_HATCHING(' ',${cs},${rf},${start},${start},${real14(l.angle * RAD)})`);
        });
        if (f.lines.length) at = { x: f.lines[0].x, y: f.lines[0].y };
        break;
      case 'hatch_tiles': {
        const target = w.add(`SYMBOL_TARGET(' ',${this.placement(f.x, f.y, f.angle)},${real14(f.sx || 1)},${real14(f.sy || 1)})`);
        const src = w.add(`EXTERNAL_SOURCE(IDENTIFIER('scadec'))`);
        const sym = w.add(`EXTERNALLY_DEFINED_SYMBOL(IDENTIFIER(${sq(f.name)}),${src})`);
        const occ = this.symbolOcc(w.add(`DEFINED_SYMBOL(' ',${sym},${target})`), f.color);
        const tile = w.add(`FILL_AREA_STYLE_TILE_SYMBOL_WITH_STYLE(' ',${occ})`);
        const v1 = w.add(`VECTOR(' ',${this.dir(f.a1)},${len6(f.v1)})`);
        const v2 = w.add(`VECTOR(' ',${this.dir(f.a2)},${len6(f.v2)})`);
        const rf = w.add(`TWO_DIRECTION_REPEAT_FACTOR(' ',${v2},${v1})`);
        styles = [w.add(`FILL_AREA_STYLE_TILES(' ',${rf},(${tile}),1.000000)`)];
        at = { x: f.x, y: f.y };
        break;
      }
    }
    const fas = w.add(`FILL_AREA_STYLE(' ',(${styles.join(',')}))`);
    const psa = w.add(`PRESENTATION_STYLE_ASSIGNMENT((${fas}))`);
    const occ = w.add(
      `(ANNOTATION_FILL_AREA_OCCURRENCE(${this.pt(at.x, at.y)})ANNOTATION_OCCURRENCE()DRAUGHTING_ANNOTATION_OCCURRENCE()GEOMETRIC_REPRESENTATION_ITEM()REPRESENTATION_ITEM(' ')STYLED_ITEM((${psa}),${area}))`,
    );
    this.onLayer(f.layer, occ);
    return [occ];
  }

  // ------------------------------------------------------------ 表題欄

  private attribute(sheet: string, box: string): void {
    const { w } = this;
    const a = this.d.attribute;
    const def = w.add(`DRAWING_DEFINITION(${sq(a?.number ?? ' ')},${sq(a?.kind ?? ' ')})`);
    const rev = w.add(`DRAUGHTING_DRAWING_REVISION('01',${def},${sq(a?.scale ?? ' ')})`);
    w.add(`DRAUGHTING_TITLE((${rev}),'JAPANESE',${sq(a?.title ?? ' ')})`);
    w.add(`DRAWING_SHEET_REVISION_USAGE(${sheet},${rev},'01')`);
    w.add(`PRESENTATION_SIZE(${sheet},${box})`);
    if (!a) return;
    const ct = w.add(`CONTRACT_TYPE(${sq(a.contractType || ' ')})`);
    const c = w.add(`CONTRACT(${sq(a.construction || ' ')},${sq(a.project || ' ')},${ct})`);
    w.add(`DRAUGHTING_CONTRACT_ASSIGNMENT(${c},(${rev}))`);
    const st = w.add(`APPROVAL_STATUS(' ')`);
    const ap = w.add(`APPROVAL(${st},' ')`);
    if (a.year > 0) {
      const date = w.add(`CALENDAR_DATE(${a.year},${a.day || 1},${a.month || 1})`);
      w.add(`APPROVAL_DATE_TIME(${date},${ap})`);
    }
    w.add(`DRAUGHTING_APPROVAL_ASSIGNMENT(${ap},(${rev}))`);
    for (const [role, name] of [
      ['creator', a.contractor],
      ['owner', a.owner],
    ]) {
      const r = w.add(`ORGANIZATION_ROLE('${role}')`);
      const o = w.add(`ORGANIZATION($,${sq(name || ' ')},' ')`);
      w.add(`DRAUGHTING_ORGANIZATION_ASSIGNMENT(${o},${r},(${rev}))`);
    }
  }
}

function rgb(v: number): string {
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => (c / 255).toFixed(6)).join(',');
}

function firstPoint(c: SxfCurve): { x: number; y: number } {
  const s = c.segs[0];
  if (s && (s.k === 'polyline' || s.k === 'spline')) return { x: s.xs[0], y: s.ys[0] };
  if (s && (s.k === 'arc' || s.k === 'ellipse_arc')) return { x: s.cx, y: s.cy };
  return { x: 0, y: 0 };
}
