/**
 * SXF の P21 形式（STEP AP202 のサブセット）の読み込み。
 * STEP のインスタンスをたどって、SFC と同じ中間データ（SxfDrawing）にする。
 *
 *  - 図形: annotation_curve_occurrence（線）・annotation_text_occurrence（文字）・annotation_symbol_occurrence（点マーカ・シンボル・複合図形配置）
 *    ・annotation_fill_area_occurrence（ハッチング）・draughting_callout（寸法・引出し線・バルーン）
 *  - 複合図形: draughting_subfigure_representation（名前の頭の $$SXF_FM_ / FG_ / G_ / P_ が種類）
 *  - 用紙: drawing_sheet_revision。レイヤ: presentation_layer_assignment。非表示: invisibility
 *  - 角度はラジアン（中間データは度にする）
 */
import {
  SXF_ARROWS,
  SXF_COLORS,
  SXF_LINETYPES,
  SXF_MARKERS,
  SXF_WIDTHS,
  emptyDrawing,
  type CurveAttr,
  type SxfArrow,
  type SxfCurve,
  type SxfDimText,
  type SxfDrawing,
  type SxfExtLine,
  type SxfFeature,
  type SxfHatchLine,
} from './model.ts';
import type { SxfParseResult } from './sfc.ts';
import { isEnum, isRef, isStr, isTyped, parseStep, type StepFile, type StepInstance, type StepValue } from './step.ts';
import { $t } from '../../i18n/index.ts';

const RAD = 180 / Math.PI;

/** 文字の基準線（配置点）が、文字の枠の下端から文字高のどれだけ上にあるか */
export const P21_BASELINE = 0.25;

const FLAG_PREFIX: [string, number][] = [
  ['$$SXF_FM_', 1],
  ['$$SXF_FG_', 2],
  ['$$SXF_G_', 3],
  ['$$SXF_P_', 4],
];

export function parseP21(text: string): SxfParseResult {
  const step = parseStep(text);
  return new P21Reader(step).run();
}

interface Placement {
  x: number;
  y: number;
  /** 度 */
  angle: number;
}

class P21Reader {
  private d: SxfDrawing = emptyDrawing();
  private unsupported: Record<string, number> = {};
  private warnings: string[] = [];
  private step: StepFile;
  private colorCodes = new Map<number, number>();
  private userColorKeys = new Map<string, number>();
  private typeCodes = new Map<number, number>();
  private widthCodes = new Map<number, number>();
  private fontCodes = new Map<string, number>();
  /** 図形のインスタンス番号 → レイヤコード */
  private layerOf = new Map<number, number>();
  /** 非表示の注記（複合曲線の線など） */
  private invisible = new Set<number>();
  /** 複合曲線の番号 → 線の見え方（styled_item から） */
  private curveStyle = new Map<number, { occ: number; style: number }>();
  /** symbol_representation_map の番号 → 複合図形の名前 */
  private mapName = new Map<number, string>();
  private broken = 0;

  constructor(step: StepFile) {
    this.step = step;
  }

  // ------------------------------------------------------------ 道具

  private get(ref: StepValue | undefined): StepInstance | undefined {
    return isRef(ref) ? this.step.data.get(ref.r) : undefined;
  }

  private part(i: StepInstance | undefined, name: string): StepValue[] | undefined {
    return i?.parts.get(name);
  }

  /** 単純インスタンスの名前（複合なら undefined） */
  private kind(i: StepInstance | undefined): string | undefined {
    if (!i || i.parts.size !== 1) return undefined;
    return i.parts.keys().next().value;
  }

  private str(v: StepValue | undefined): string {
    if (isStr(v)) return v.s;
    if (isTyped(v)) return this.str(v.v[0]);
    return '';
  }

  private num(v: StepValue | undefined): number {
    if (typeof v === 'number') return v;
    if (isTyped(v)) return this.num(v.v[0]);
    if (isStr(v)) {
      const n = Number(v.s.trim());
      return Number.isFinite(n) ? n : 0;
    }
    return 0;
  }

  private list(v: StepValue | undefined): StepValue[] {
    return Array.isArray(v) ? v : [];
  }

  private point(ref: StepValue | undefined): { x: number; y: number } {
    const p = this.part(this.get(ref), 'CARTESIAN_POINT');
    const c = this.list(p?.[1]);
    return { x: this.num(c[0]), y: this.num(c[1]) };
  }

  /** direction → 角度（度） */
  private direction(ref: StepValue | undefined): number | undefined {
    const p = this.part(this.get(ref), 'DIRECTION');
    if (!p) return undefined;
    const c = this.list(p[1]);
    const x = this.num(c[0]);
    const y = this.num(c[1]);
    if (x === 0 && y === 0) return undefined;
    return normDeg(Math.atan2(y, x) * RAD);
  }

  private placement(ref: StepValue | undefined): Placement {
    const p = this.part(this.get(ref), 'AXIS2_PLACEMENT_2D');
    const pt = this.point(p?.[1]);
    return { ...pt, angle: this.direction(p?.[2]) ?? 0 };
  }

  // ------------------------------------------------------------ 表（色・線種・線幅・フォント）

  private colorCode(ref: StepValue | undefined): number {
    if (!isRef(ref)) return 1;
    const known = this.colorCodes.get(ref.r);
    if (known !== undefined) return known;
    const i = this.get(ref);
    let code = 1;
    const pre = this.part(i, 'DRAUGHTING_PRE_DEFINED_COLOUR');
    const rgb = this.part(i, 'COLOUR_RGB');
    if (pre) {
      const n = SXF_COLORS.findIndex((c) => c.name === this.str(pre[0]).trim().toLowerCase());
      code = n >= 0 ? n + 1 : 1;
    } else if (rgb) {
      const name = this.str(rgb[0]).trim();
      const n = SXF_COLORS.findIndex((c) => `$$sxf_${c.name}` === name.toLowerCase());
      if (n >= 0) code = n + 1;
      else {
        const c: [number, number, number] = [rgb[1], rgb[2], rgb[3]].map((v) =>
          Math.max(0, Math.min(255, Math.round(this.num(v) * 255))),
        ) as [number, number, number];
        const k = c.join(',');
        const u = this.userColorKeys.get(k);
        if (u !== undefined) code = u;
        else if (this.d.userColors.length < 240) {
          this.d.userColors.push(c);
          code = 16 + this.d.userColors.length;
          this.userColorKeys.set(k, code);
        }
      }
    }
    this.colorCodes.set(ref.r, code);
    return code;
  }

  private typeCode(ref: StepValue | undefined): number {
    if (!isRef(ref)) return 1;
    const known = this.typeCodes.get(ref.r);
    if (known !== undefined) return known;
    const i = this.get(ref);
    let code = 1;
    const pre = this.part(i, 'DRAUGHTING_PRE_DEFINED_CURVE_FONT');
    const user = this.part(i, 'CURVE_STYLE_FONT');
    if (pre) {
      const n = SXF_LINETYPES.findIndex((t) => t.name === this.str(pre[0]).trim().toLowerCase());
      code = n >= 0 ? n + 1 : 1;
    } else if (user && this.d.userLineTypes.length < 16) {
      const pitch: number[] = [];
      for (const r of this.list(user[1])) {
        const p = this.part(this.get(r), 'CURVE_STYLE_FONT_PATTERN');
        if (p) pitch.push(this.num(p[0]), this.num(p[1]));
      }
      const name = this.str(user[0]).trim().replace(/^\$\$SXF_/i, '') || `user${this.d.userLineTypes.length + 1}`;
      this.d.userLineTypes.push({ name, pitch });
      code = 16 + this.d.userLineTypes.length;
    }
    this.typeCodes.set(ref.r, code);
    return code;
  }

  private widthCode(ref: StepValue | undefined): number {
    if (!isRef(ref)) return 1;
    const known = this.widthCodes.get(ref.r);
    if (known !== undefined) return known;
    const p = this.part(this.get(ref), 'LENGTH_MEASURE_WITH_UNIT');
    const w = this.num(p?.[0]);
    let code = SXF_WIDTHS.findIndex((v) => Math.abs(v - w) < 1e-6) + 1;
    if (code === 0) {
      const u = this.d.userWidths.findIndex((v) => Math.abs(v - w) < 1e-6);
      if (u >= 0) code = u + 11;
      else if (this.d.userWidths.length < 6 && w > 0) {
        this.d.userWidths.push(w);
        code = 10 + this.d.userWidths.length;
      } else {
        // 表に入りきらないときは、一番近い既定義線幅
        let best = 0;
        SXF_WIDTHS.forEach((v, k) => {
          if (Math.abs(v - w) < Math.abs(SXF_WIDTHS[best] - w)) best = k;
        });
        code = best + 1;
      }
    }
    this.widthCodes.set(ref.r, code);
    return code;
  }

  private fontCode(ref: StepValue | undefined): number {
    const p = this.part(this.get(ref), 'EXTERNALLY_DEFINED_TEXT_FONT');
    const name = this.str(p?.[0]).trim() || 'ＭＳ ゴシック';
    let code = this.fontCodes.get(name);
    if (code === undefined) {
      this.d.fonts.push(name);
      code = this.d.fonts.length;
      this.fontCodes.set(name, code);
    }
    return code;
  }

  /** presentation_style_assignment の一覧から、名前の合う様式を探す */
  private style(styles: StepValue | undefined, name: string): StepInstance | undefined {
    for (const psaRef of this.list(styles)) {
      const psa = this.part(this.get(psaRef), 'PRESENTATION_STYLE_ASSIGNMENT');
      for (const s of this.list(psa?.[0])) {
        const si = this.get(s);
        if (si?.parts.has(name)) return si;
      }
    }
    return undefined;
  }

  private curveAttr(styles: StepValue | undefined, layer: number): CurveAttr {
    const cs = this.part(this.style(styles, 'CURVE_STYLE'), 'CURVE_STYLE');
    return {
      layer,
      type: this.typeCode(cs?.[1]),
      width: this.widthCode(cs?.[2]),
      color: this.colorCode(cs?.[3]),
    };
  }

  // ------------------------------------------------------------ 全体

  run(): SxfParseResult {
    const { data } = this.step;
    // レイヤ（順番がレイヤコード）と非表示
    const layerInst = new Map<number, number>();
    for (const i of data.values()) {
      const p = this.part(i, 'PRESENTATION_LAYER_ASSIGNMENT');
      if (!p) continue;
      const name = this.str(p[0]);
      const items = this.list(p[2]);
      if (/^\$\$SXF_dummy_layer/i.test(name.trim())) continue;
      if (this.d.layers.length >= 256) continue;
      this.d.layers.push({ name: name.trim() || `レイヤ${this.d.layers.length + 1}`, visible: true });
      const code = this.d.layers.length;
      layerInst.set(i.id, code);
      for (const r of items) if (isRef(r)) this.layerOf.set(r.r, code);
    }
    for (const i of data.values()) {
      const p = this.part(i, 'INVISIBILITY');
      if (!p) continue;
      for (const r of this.list(p[0])) {
        if (!isRef(r)) continue;
        const code = layerInst.get(r.r);
        if (code !== undefined) this.d.layers[code - 1].visible = false;
        else this.invisible.add(r.r);
      }
    }
    // 複合曲線の線の見え方（複合曲線を指す styled_item）
    for (const i of data.values()) {
      const s = this.part(i, 'STYLED_ITEM');
      if (!s || !i.parts.has('ANNOTATION_CURVE_OCCURRENCE')) continue;
      const g = this.get(s[1]);
      if (g && this.part(g, 'COMPOSITE_CURVE') && isRef(s[1])) this.curveStyle.set(s[1].r, { occ: i.id, style: i.id });
    }
    // 複合図形の定義
    const reps: { id: number; name: string; flag: number; items: StepValue[] }[] = [];
    for (const i of data.values()) {
      const p = this.part(i, 'DRAUGHTING_SUBFIGURE_REPRESENTATION');
      if (!p) continue;
      const raw = this.str(p[0]).trim();
      let flag = 4;
      let name = raw;
      for (const [prefix, f] of FLAG_PREFIX) {
        if (raw.toUpperCase().startsWith(prefix.toUpperCase())) {
          flag = f;
          name = raw.slice(prefix.length);
          break;
        }
      }
      reps.push({ id: i.id, name: name || `sfig${reps.length + 1}`, flag, items: this.list(p[1]) });
    }
    const repName = new Map(reps.map((r) => [r.id, r.name]));
    for (const i of data.values()) {
      const p = this.part(i, 'SYMBOL_REPRESENTATION_MAP');
      if (p && isRef(p[1])) {
        const n = repName.get(p[1].r);
        if (n !== undefined) this.mapName.set(i.id, n);
      }
    }
    // 複合図形は、中で使う複合図形より後に並べる（読み込み側の都合ではなく、SFC に書き直すとき用）
    const order = this.sortReps(reps);
    for (const r of order) this.d.sfigs.push({ name: r.name, flag: r.flag, items: this.items(r.items) });

    // 用紙
    let sheet: StepInstance | undefined;
    for (const i of data.values()) if (this.part(i, 'DRAWING_SHEET_REVISION')) sheet = i;
    if (!sheet) throw new Error($t`P21 ファイルに用紙（drawing_sheet_revision）がありません`);
    const sp = this.part(sheet, 'DRAWING_SHEET_REVISION')!;
    const sheetName = this.str(sp[0]).trim();
    const m = /^A([0-4])_(horizontal|vertical)$/i.exec(sheetName);
    if (m) this.d.sheet = { name: 'sheet', type: Number(m[1]), orient: m[2].toLowerCase() === 'vertical' ? 0 : 1, x: 0, y: 0 };
    else {
      this.d.sheet = { name: 'sheet', type: 9, orient: 1, x: 420, y: 297 };
      for (const r of this.list(sp[1])) {
        const b = this.part(this.get(r), 'PLANAR_BOX');
        if (b) {
          this.d.sheet.x = this.num(b[1]);
          this.d.sheet.y = this.num(b[2]);
          this.d.sheet.orient = this.d.sheet.x >= this.d.sheet.y ? 1 : 0;
        }
      }
    }
    this.d.items = this.items(this.list(sp[1]));
    this.attribute();

    if (this.step.broken) this.warnings.push($t`読めなかった行が ${this.step.broken} 個あります（読み飛ばしました）`);
    if (this.broken) this.warnings.push($t`形の正しくない図形が ${this.broken} 個あります（読み飛ばしました）`);
    const total = this.d.items.length + this.d.sfigs.reduce((a, s) => a + s.items.length, 0);
    if (total === 0) throw new Error($t`P21 ファイルに図形がありません`);
    return { drawing: this.d, unsupported: this.unsupported, warnings: this.warnings, encoding: 'ASCII' };
  }

  private sortReps<T extends { id: number; items: StepValue[] }>(reps: T[]): T[] {
    const byId = new Map(reps.map((r) => [r.id, r]));
    const mapToRep = new Map<number, number>();
    for (const i of this.step.data.values()) {
      const p = this.part(i, 'SYMBOL_REPRESENTATION_MAP');
      if (p && isRef(p[1])) mapToRep.set(i.id, p[1].r);
    }
    const deps = (r: T): number[] => {
      const out: number[] = [];
      for (const ref of r.items) {
        const occ = this.get(ref);
        const s = this.part(occ, 'STYLED_ITEM');
        const mi = this.part(this.get(s?.[1]), 'MAPPED_ITEM');
        if (mi && isRef(mi[0])) {
          const rep = mapToRep.get(mi[0].r);
          if (rep !== undefined) out.push(rep);
        }
      }
      return out;
    };
    const out: T[] = [];
    const state = new Map<number, number>();
    const visit = (r: T): void => {
      if (state.get(r.id)) return;
      state.set(r.id, 1);
      for (const d of deps(r)) {
        const dr = byId.get(d);
        if (dr) visit(dr);
      }
      out.push(r);
    };
    for (const r of reps) visit(r);
    return out;
  }

  private skip(name: string): void {
    this.unsupported[name] = (this.unsupported[name] ?? 0) + 1;
  }

  /** 表現の要素の一覧 → フィーチャ */
  private items(refs: StepValue[]): SxfFeature[] {
    const out: SxfFeature[] = [];
    for (const r of refs) {
      const i = this.get(r);
      if (!i) continue;
      try {
        out.push(...this.item(i));
      } catch {
        this.broken++;
      }
    }
    return out;
  }

  private layerCode(id: number, fallback = 0): number {
    return this.layerOf.get(id) ?? fallback;
  }

  private item(i: StepInstance): SxfFeature[] {
    if (i.parts.has('DRAUGHTING_CALLOUT')) return this.callout(i);
    const s = this.part(i, 'STYLED_ITEM');
    if (!s) return []; // 配置の原点（axis2_placement_2d）や用紙の枠（planar_box）など
    const layer = this.layerCode(i.id);
    if (i.parts.has('ANNOTATION_SUBFIGURE_OCCURRENCE')) return this.locate(i, s);
    if (i.parts.has('ANNOTATION_CURVE_OCCURRENCE')) {
      if (this.part(this.get(s[1]), 'COMPOSITE_CURVE')) return []; // ハッチングの外形（ハッチングの方で描く）
      const f = this.curve(this.get(s[1]), this.curveAttr(s[0], layer));
      if (!f) this.skip($t`線（${this.kind(this.get(s[1])) ?? $t`複合`}）`);
      return f ? [f] : [];
    }
    if (i.parts.has('ANNOTATION_TEXT_OCCURRENCE')) {
      const t = this.text(i);
      return t ? [{ k: 'text', layer, color: t.color, ...t.text }] : [];
    }
    if (i.parts.has('ANNOTATION_SYMBOL_OCCURRENCE')) return this.symbol(s, layer);
    if (i.parts.has('ANNOTATION_FILL_AREA_OCCURRENCE')) return this.hatch(i, s, layer);
    this.skip($t`その他の注記`);
    return [];
  }

  // ------------------------------------------------------------ 線

  /** 曲線のジオメトリ → 線のフィーチャ */
  private curve(g: StepInstance | undefined, a: CurveAttr): SxfFeature | null {
    const k = this.kind(g);
    if (!g || !k) return null;
    const p = g.parts.get(k)!;
    switch (k) {
      case 'POLYLINE': {
        const pts = this.list(p[1]).map((r) => this.point(r));
        if (pts.length < 2) return null;
        if (pts.length === 2) return { k: 'line', ...a, x1: pts[0].x, y1: pts[0].y, x2: pts[1].x, y2: pts[1].y };
        return { k: 'polyline', ...a, xs: pts.map((q) => q.x), ys: pts.map((q) => q.y) };
      }
      case 'CIRCLE': {
        const pl = this.placement(p[1]);
        return { k: 'circle', ...a, cx: pl.x, cy: pl.y, r: this.num(p[2]) };
      }
      case 'ELLIPSE': {
        const pl = this.placement(p[1]);
        return { k: 'ellipse', ...a, cx: pl.x, cy: pl.y, rx: this.num(p[2]), ry: this.num(p[3]), rot: pl.angle };
      }
      case 'BEZIER_CURVE':
      case 'B_SPLINE_CURVE': {
        const pts = this.list(p[2]).map((r) => this.point(r));
        if (pts.length < 2) return null;
        const closed = isEnum(p[4]) && p[4].e === 'T';
        return { k: 'spline', ...a, closed, xs: pts.map((q) => q.x), ys: pts.map((q) => q.y) };
      }
      case 'TRIMMED_CURVE':
        return this.trimmed(g, p, a);
      case 'LINE':
        return null;
      default:
        return null;
    }
  }

  private trimValue(v: StepValue | undefined): number | { x: number; y: number } | undefined {
    for (const t of this.list(v)) {
      if (isTyped(t) && t.t === 'PARAMETER_VALUE') return this.num(t.v[0]);
      if (typeof t === 'number') return t;
    }
    for (const t of this.list(v)) if (isRef(t)) return this.point(t);
    return undefined;
  }

  private trimmed(g: StepInstance, p: StepValue[], a: CurveAttr): SxfFeature | null {
    const basis = this.get(p[1]);
    const bk = this.kind(basis);
    const t1 = this.trimValue(p[2]);
    const t2 = this.trimValue(p[3]);
    const sense = !(isEnum(p[4]) && p[4].e === 'F');
    if (!basis || !bk || t1 === undefined || t2 === undefined) return null;
    const bp = basis.parts.get(bk)!;
    if (bk === 'LINE') {
      const base = this.point(bp[1]);
      const vec = this.part(this.get(bp[2]), 'VECTOR');
      const dir = this.list(this.part(this.get(vec?.[1]), 'DIRECTION')?.[1]);
      const mag = this.num(vec?.[2]);
      const at = (t: number | { x: number; y: number }): { x: number; y: number } =>
        typeof t === 'number' ? { x: base.x + this.num(dir[0]) * mag * t, y: base.y + this.num(dir[1]) * mag * t } : t;
      const q1 = at(t1);
      const q2 = at(t2);
      return { k: 'line', ...a, x1: q1.x, y1: q1.y, x2: q2.x, y2: q2.y };
    }
    if (typeof t1 !== 'number' || typeof t2 !== 'number') return null;
    if (bk === 'CIRCLE' || bk === 'ELLIPSE') {
      const pl = this.placement(bp[1]);
      const a0 = normDeg(t1 * RAD + (bk === 'CIRCLE' ? pl.angle : 0));
      const a1 = normDeg(t2 * RAD + (bk === 'CIRCLE' ? pl.angle : 0));
      const dir = sense ? 0 : 1;
      if (bk === 'CIRCLE') return { k: 'arc', ...a, cx: pl.x, cy: pl.y, r: this.num(bp[2]), dir, a0, a1 };
      return { k: 'ellipse_arc', ...a, cx: pl.x, cy: pl.y, rx: this.num(bp[2]), ry: this.num(bp[3]), rot: pl.angle, dir, a0, a1 };
    }
    if (bk === 'CLOTHOID') {
      const pl = this.placement(bp[1]);
      return {
        k: 'clothoid',
        ...a,
        x: pl.x,
        y: pl.y,
        param: this.num(bp[2]),
        dir: this.str(bp[0]).trim() === '1' ? 1 : 0,
        angle: pl.angle,
        l0: t1,
        l1: t2,
      };
    }
    void g;
    return null;
  }

  // ------------------------------------------------------------ 文字

  /** 文字の注記 → 文字（SFC の文字パラメータ）と色 */
  private text(occ: StepInstance): { text: SxfDimText; color: number } | null {
    const s = this.part(occ, 'STYLED_ITEM');
    const lit = this.part(this.get(s?.[1]), 'TEXT_LITERAL_WITH_EXTENT');
    if (!s || !lit) return null;
    const ts = this.style(s[0], 'TEXT_STYLE');
    const color = this.colorCode(this.part(this.get(this.part(ts, 'TEXT_STYLE')?.[1]), 'TEXT_STYLE_FOR_DEFINED_FONT')?.[0]);
    let h = 0;
    let slant = 0;
    for (const c of this.list(this.part(ts, 'TEXT_STYLE_WITH_BOX_CHARACTERISTICS')?.[0])) {
      if (!isTyped(c)) continue;
      if (c.t === 'BOX_HEIGHT') h = this.num(c.v[0]);
      else if (c.t === 'BOX_SLANT_ANGLE') slant = this.num(c.v[0]) * RAD;
    }
    const spc = this.num(this.part(ts, 'TEXT_STYLE_WITH_SPACING')?.[0]);
    const ext = this.part(this.get(lit[6]), 'PLANAR_EXTENT');
    const w = this.num(ext?.[1]);
    if (!(h > 0)) h = this.num(ext?.[2]);
    const pl = this.placement(lit[2]);
    const vertical = isEnum(lit[4]) && (lit[4].e === 'DOWN' || lit[4].e === 'UP');
    const name = this.str(lit[0]).toLowerCase();
    const row = /topline/.test(name) ? 2 : /middleline/.test(name) ? 1 : 0;
    const col = /centre|center/.test(name) ? 1 : /right/.test(name) ? 2 : 0;
    // 配置点は文字の下側の基準線の上にある。基点（下・中・上）の位置に直す
    const up = (pl.angle + 90) / RAD;
    const off = -P21_BASELINE * h + (row * h) / 2;
    return {
      text: {
        font: this.fontCode(lit[5]),
        str: this.str(lit[1]),
        x: pl.x + Math.cos(up) * off,
        y: pl.y + Math.sin(up) * off,
        h,
        w,
        spc,
        angle: pl.angle,
        slant,
        bpnt: row * 3 + col + 1,
        direct: vertical ? 2 : 1,
      },
      color,
    };
  }

  // ------------------------------------------------------------ 記号

  private symbolTarget(ref: StepValue | undefined): { x: number; y: number; angle: number; sx: number; sy: number } {
    const t = this.part(this.get(ref), 'SYMBOL_TARGET');
    const pl = this.placement(t?.[1]);
    return { x: pl.x, y: pl.y, angle: pl.angle, sx: this.num(t?.[2]) || 1, sy: this.num(t?.[3]) || 1 };
  }

  private symbolColor(styles: StepValue | undefined): number | undefined {
    const ss = this.part(this.style(styles, 'SYMBOL_STYLE'), 'SYMBOL_STYLE');
    const sc = this.part(this.get(ss?.[1]), 'SYMBOL_COLOUR');
    return sc ? this.colorCode(sc[0]) : undefined;
  }

  private locate(i: StepInstance, s: StepValue[]): SxfFeature[] {
    const mi = this.part(this.get(s[1]), 'MAPPED_ITEM');
    const name = isRef(mi?.[0]) ? this.mapName.get(mi[0].r) : undefined;
    if (!mi || name === undefined) {
      this.skip($t`定義のない複合図形配置`);
      return [];
    }
    const t = this.symbolTarget(mi[1]);
    return [{ k: 'sfig_locate', layer: this.layerCode(i.id), name, x: t.x, y: t.y, angle: t.angle, rx: t.sx, ry: t.sy }];
  }

  private symbol(s: StepValue[], layer: number): SxfFeature[] {
    const ds = this.part(this.get(s[1]), 'DEFINED_SYMBOL');
    if (!ds) {
      this.skip($t`その他の記号`);
      return [];
    }
    const sym = this.get(ds[1]);
    const t = this.symbolTarget(ds[2]);
    const color = this.symbolColor(s[0]);
    const marker = this.part(sym, 'PRE_DEFINED_POINT_MARKER_SYMBOL');
    if (marker) {
      const n = SXF_MARKERS.indexOf(this.str(marker[0]).trim().toLowerCase());
      return [{ k: 'point_marker', layer, color: color ?? 1, x: t.x, y: t.y, marker: n >= 0 ? n + 1 : 1, angle: t.angle, scale: t.sx }];
    }
    const ext = this.part(sym, 'EXTERNALLY_DEFINED_SYMBOL');
    if (ext) {
      return [
        {
          k: 'symbol',
          layer,
          colorFlag: color === undefined ? 0 : 1,
          color: color ?? 1,
          name: this.str(ext[0]),
          x: t.x,
          y: t.y,
          angle: t.angle,
          scale: t.sx,
        },
      ];
    }
    this.skip($t`その他の記号`);
    return [];
  }

  // ------------------------------------------------------------ ハッチング

  /** 複合曲線 → 中間データの複合曲線 */
  private composite(ref: StepValue | undefined): SxfCurve | null {
    const cc = this.part(this.get(ref), 'COMPOSITE_CURVE');
    if (!cc || !isRef(ref)) return null;
    const st = this.curveStyle.get(ref.r);
    let attr: CurveAttr = { layer: 0, color: 1, type: 1, width: 1 };
    let visible = false;
    if (st) {
      const occ = this.step.data.get(st.occ)!;
      attr = this.curveAttr(this.part(occ, 'STYLED_ITEM')?.[0], 0);
      visible = !this.invisible.has(st.occ);
    }
    const segs: SxfFeature[] = [];
    for (const r of this.list(cc[1])) {
      const seg = this.part(this.get(r), 'COMPOSITE_CURVE_SEGMENT');
      const f = this.curve(this.get(seg?.[2]), attr);
      if (!f) continue;
      if (f.k === 'line') segs.push({ ...attr, k: 'polyline', xs: [f.x1, f.x2], ys: [f.y1, f.y2] });
      else if (f.k === 'circle') segs.push({ ...attr, k: 'arc', cx: f.cx, cy: f.cy, r: f.r, dir: 0, a0: 0, a1: 360 });
      else if (f.k === 'ellipse') segs.push({ ...attr, k: 'ellipse_arc', cx: f.cx, cy: f.cy, rx: f.rx, ry: f.ry, rot: f.rot, dir: 0, a0: 0, a1: 360 });
      else segs.push(f);
    }
    if (!segs.length) return null;
    return { color: attr.color, type: attr.type, width: attr.width, visible, segs };
  }

  private hatch(i: StepInstance, s: StepValue[], layer: number): SxfFeature[] {
    const area = this.part(this.get(s[1]), 'ANNOTATION_FILL_AREA');
    const curves = this.list(area?.[1])
      .map((r) => this.composite(r))
      .filter((c): c is SxfCurve => !!c);
    if (!curves.length) {
      this.skip($t`ハッチング（外形の読めないもの）`);
      return [];
    }
    const [out, ...holes] = curves;
    const fas = this.part(this.style(s[0], 'FILL_AREA_STYLE'), 'FILL_AREA_STYLE');
    const styles = this.list(fas?.[1]).map((r) => this.get(r));
    const first = styles[0];
    if (this.part(first, 'FILL_AREA_STYLE_COLOUR')) {
      return [{ k: 'hatch_fill', layer, color: this.colorCode(this.part(first, 'FILL_AREA_STYLE_COLOUR')![1]), out, holes }];
    }
    if (this.part(first, 'EXTERNALLY_DEFINED_HATCH_STYLE')) {
      return [{ k: 'hatch_ext', layer, name: this.str(this.part(first, 'EXTERNALLY_DEFINED_HATCH_STYLE')![0]), out, holes }];
    }
    if (this.part(first, 'FILL_AREA_STYLE_HATCHING')) {
      const lines: SxfHatchLine[] = [];
      for (const st of styles) {
        const h = this.part(st, 'FILL_AREA_STYLE_HATCHING');
        if (!h) continue;
        const cs = this.part(this.get(h[1]), 'CURVE_STYLE');
        const rf = this.part(this.get(h[2]), 'ONE_DIRECTION_REPEAT_FACTOR');
        const vec = this.part(this.get(rf?.[1]), 'VECTOR');
        const start = this.point(h[3]);
        lines.push({
          color: this.colorCode(cs?.[3]),
          type: this.typeCode(cs?.[1]),
          width: this.widthCode(cs?.[2]),
          x: start.x,
          y: start.y,
          spacing: Math.abs(this.num(vec?.[2])),
          angle: normDeg(this.num(h[5]) * RAD),
        });
      }
      return [{ k: 'hatch_user', layer, lines, out, holes }];
    }
    const tiles = this.part(first, 'FILL_AREA_STYLE_TILES');
    if (tiles) {
      const rf = this.part(this.get(tiles[1]), 'TWO_DIRECTION_REPEAT_FACTOR');
      const v2 = this.part(this.get(rf?.[1]), 'VECTOR');
      const v1 = this.part(this.get(rf?.[2]), 'VECTOR');
      const tileSym = this.part(this.get(this.list(tiles[2])[0]), 'FILL_AREA_STYLE_TILE_SYMBOL_WITH_STYLE');
      const occ = this.get(tileSym?.[1]);
      const so = this.part(occ, 'STYLED_ITEM');
      const ds = this.part(this.get(so?.[1]), 'DEFINED_SYMBOL');
      const t = this.symbolTarget(ds?.[2]);
      const ext = this.part(this.get(ds?.[1]), 'EXTERNALLY_DEFINED_SYMBOL');
      return [
        {
          k: 'hatch_tiles',
          layer,
          name: this.str(ext?.[0]),
          color: this.symbolColor(so?.[0]) ?? 1,
          x: t.x,
          y: t.y,
          v1: this.num(v1?.[2]),
          a1: this.direction(v1?.[1]) ?? 0,
          v2: this.num(v2?.[2]),
          a2: this.direction(v2?.[1]) ?? 90,
          sx: t.sx,
          sy: t.sy,
          angle: t.angle,
          out,
          holes,
        },
      ];
    }
    this.skip($t`ハッチング（種類のわからないもの）`);
    void i;
    return [];
  }

  // ------------------------------------------------------------ 寸法・引出し線

  private callout(i: StepInstance): SxfFeature[] {
    if (i.parts.has('STRUCTURED_DIMENSION_CALLOUT')) return []; // 寸法値だけの組（本体の寸法に同じ文字がある）
    const members = this.list(this.part(i, 'DRAUGHTING_CALLOUT')?.[0])
      .map((r) => this.get(r))
      .filter((m): m is StepInstance => !!m);
    const nameOf = (m: StepInstance): string => this.str(this.part(m, 'REPRESENTATION_ITEM')?.[0]).trim();
    const has = (m: StepInstance, p: string): boolean => m.parts.has(p);
    const textOcc = members.find((m) => has(m, 'ANNOTATION_TEXT_OCCURRENCE'));
    const tx = textOcc ? this.text(textOcc) : null;
    const text = tx?.text ?? null;

    if (i.parts.has('LEADER_DIRECTED_CALLOUT')) {
      const lc = members.find((m) => has(m, 'LEADER_CURVE'));
      if (!lc) return [];
      const ls = this.part(lc, 'STYLED_ITEM')!;
      const layer = this.layerCode(lc.id, tx ? this.layerCode(textOcc!.id) : 0);
      const attr = this.curveAttr(ls[0], layer);
      const pl = this.curve(this.get(ls[1]), attr);
      const xs = pl?.k === 'polyline' ? pl.xs : pl?.k === 'line' ? [pl.x1, pl.x2] : [];
      const ys = pl?.k === 'polyline' ? pl.ys : pl?.k === 'line' ? [pl.y1, pl.y2] : [];
      const term = members.find((m) => has(m, 'LEADER_TERMINATOR'));
      const arr = term ? this.arrow(term) : null;
      const circleOcc = members.find((m) => has(m, 'ANNOTATION_CURVE_OCCURRENCE') && !has(m, 'LEADER_CURVE'));
      const circle = circleOcc ? this.curve(this.get(this.part(circleOcc, 'STYLED_ITEM')![1]), attr) : null;
      const common = { ...attr, xs, ys, arrCode: arr?.code ?? 0, arrR: arr?.r ?? 1, text };
      if (circle?.k === 'circle') return [{ k: 'balloon', ...common, cx: circle.cx, cy: circle.cy, r: circle.r }];
      return [{ k: 'label', ...common }];
    }

    const dc = members.find((m) => has(m, 'DIMENSION_CURVE'));
    if (!dc) {
      this.skip($t`寸法（寸法線のないもの）`);
      return [];
    }
    const ds = this.part(dc, 'STYLED_ITEM')!;
    const layer = this.layerCode(dc.id, tx ? this.layerCode(textOcc!.id) : 0);
    const attr = this.curveAttr(ds[0], layer);
    const geom = this.curve(this.get(ds[1]), attr);
    const prj = (n: string): SxfExtLine | null => {
      const m = members.find((x) => has(x, 'PROJECTION_CURVE') && nameOf(x).toLowerCase() === n);
      if (!m) return null;
      const g = this.get(this.part(m, 'STYLED_ITEM')![1]);
      const f = this.curve(g, attr);
      if (f?.k !== 'line') return null;
      // trimmed_curve の元の直線の点が基点
      const tp = this.part(g, 'TRIMMED_CURVE');
      const base = this.point(this.part(this.get(tp?.[1]), 'LINE')?.[1]);
      return { x0: base.x, y0: base.y, x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2 };
    };
    const arw = (n: string, end: 'ORIGIN' | 'TARGET'): SxfArrow => {
      const m =
        members.find((x) => has(x, 'DIMENSION_CURVE_TERMINATOR') && nameOf(x).toLowerCase() === n) ??
        members.find((x) => {
          const t = this.part(x, 'DIMENSION_CURVE_TERMINATOR');
          return !!t && isEnum(t[0]) && t[0].e === end;
        });
      return (m && this.arrow(m)) || { code: 0, inout: 0, x: 0, y: 0, r: 1 };
    };
    const ho1 = prj('$$sxf_prj_1');
    const ho2 = prj('$$sxf_prj_2');
    const arr1 = arw('$$sxf_arw_1', 'ORIGIN');
    const arr2 = arw('$$sxf_arw_2', 'TARGET');
    if (i.parts.has('LINEAR_DIMENSION') && geom?.k === 'line') {
      fixInout(arr1, geom.x1, geom.y1, geom.x2, geom.y2);
      fixInout(arr2, geom.x2, geom.y2, geom.x1, geom.y1);
      return [{ k: 'linear_dim', ...attr, x1: geom.x1, y1: geom.y1, x2: geom.x2, y2: geom.y2, ho1, ho2, arr1, arr2, text }];
    }
    if (i.parts.has('DIAMETER_DIMENSION') && geom?.k === 'line') {
      fixInout(arr1, geom.x1, geom.y1, geom.x2, geom.y2);
      fixInout(arr2, geom.x2, geom.y2, geom.x1, geom.y1);
      return [{ k: 'diameter_dim', ...attr, x1: geom.x1, y1: geom.y1, x2: geom.x2, y2: geom.y2, arr1, arr2, text }];
    }
    if (i.parts.has('RADIUS_DIMENSION') && geom?.k === 'line') {
      const a = arr1.code ? arr1 : arr2;
      fixInout(a, geom.x2, geom.y2, geom.x1, geom.y1);
      return [{ k: 'radius_dim', ...attr, x1: geom.x1, y1: geom.y1, x2: geom.x2, y2: geom.y2, arr: a, text }];
    }
    if ((i.parts.has('ANGULAR_DIMENSION') || i.parts.has('CURVE_DIMENSION')) && geom?.k === 'arc') {
      const { a0, a1 } = geom;
      for (const a of [arr1, arr2]) if (a.code && a.dir !== undefined) a.inout = a.inout || 1;
      return [
        {
          k: i.parts.has('ANGULAR_DIMENSION') ? 'angular_dim' : 'curve_dim',
          ...attr,
          cx: geom.cx,
          cy: geom.cy,
          r: geom.r,
          a0,
          a1,
          ho1,
          ho2,
          arr1,
          arr2,
          text,
        },
      ];
    }
    this.skip($t`寸法（種類のわからないもの）`);
    return [];
  }

  /** 端末記号（矢印）→ 矢印コード・位置・向き */
  private arrow(m: StepInstance): SxfArrow | null {
    const s = this.part(m, 'STYLED_ITEM');
    const ds = this.part(this.get(s?.[1]), 'DEFINED_SYMBOL');
    if (!ds) return null;
    const pre = this.part(this.get(ds[1]), 'PRE_DEFINED_TERMINATOR_SYMBOL');
    const n = pre ? SXF_ARROWS.indexOf(this.str(pre[0]).trim().toLowerCase()) : -1;
    const t = this.symbolTarget(ds[2]);
    return { code: n >= 0 ? n + 1 : 6, inout: 1, x: t.x, y: t.y, r: t.sx, dir: t.angle };
  }

  // ------------------------------------------------------------ 表題欄

  private attribute(): void {
    const { data } = this.step;
    let dd: StepValue[] | undefined;
    let rev: StepValue[] | undefined;
    let title: StepValue[] | undefined;
    let contract: StepValue[] | undefined;
    let contractType: StepValue[] | undefined;
    let date: StepValue[] | undefined;
    const orgs = new Map<string, string>();
    for (const i of data.values()) {
      dd ??= this.part(i, 'DRAWING_DEFINITION');
      rev ??= this.part(i, 'DRAUGHTING_DRAWING_REVISION');
      title ??= this.part(i, 'DRAUGHTING_TITLE');
      contract ??= this.part(i, 'CONTRACT');
      date ??= this.part(i, 'CALENDAR_DATE');
      const oa = this.part(i, 'DRAUGHTING_ORGANIZATION_ASSIGNMENT');
      if (oa) {
        const org = this.part(this.get(oa[0]), 'ORGANIZATION');
        const role = this.part(this.get(oa[1]), 'ORGANIZATION_ROLE');
        if (org && role) orgs.set(this.str(role[0]).trim().toLowerCase(), this.str(org[1]));
      }
    }
    if (contract) contractType = this.part(this.get(contract[2]), 'CONTRACT_TYPE');
    const a = {
      project: this.str(contract?.[1]),
      construction: this.str(contract?.[0]),
      contractType: this.str(contractType?.[0]),
      title: this.str(title?.[2]),
      number: this.str(dd?.[0]),
      kind: this.str(dd?.[1]),
      scale: this.str(rev?.[2]),
      year: this.num(date?.[0]),
      // calendar_date は（年、日、月）の順
      month: this.num(date?.[2]),
      day: this.num(date?.[1]),
      contractor: orgs.get('creator') ?? '',
      owner: orgs.get('owner') ?? '',
    };
    for (const k of Object.keys(a) as (keyof typeof a)[]) if (typeof a[k] === 'string') (a as Record<string, unknown>)[k] = (a[k] as string).trim();
    // 中身のない表題欄（書き出すソフトが決まりで書くもの）は、ないものとする
    if (Object.values(a).some((v) => (typeof v === 'string' ? v !== '' : v > 0))) this.d.attribute = a;
  }
}

/** 矢印の向き（P21 の向き）から、外向き（1）・内向き（2）を決める。tip が寸法線の端、other が反対の端 */
function fixInout(a: SxfArrow, tx: number, ty: number, ox: number, oy: number): void {
  if (!a.code || a.dir === undefined) return;
  const out = Math.atan2(ty - oy, tx - ox);
  const d = (a.dir * Math.PI) / 180;
  a.inout = Math.cos(d - out) >= 0 ? 1 : 2;
}

function normDeg(a: number): number {
  let v = a % 360;
  if (v < 0) v += 360;
  if (Math.abs(v - 360) < 1e-9) v = 0;
  return v;
}
