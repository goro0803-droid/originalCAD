/**
 * 0.8.0 で足したコマンド。
 * 作図: 点・正多角形・楕円 / 測定: 座標・距離・面積・図形の情報 /
 * 編集: トリム・延長・フィレット・面取り・分解・配列・プロパティコピー
 */
import { ACI_NAMES } from '../core/aci.ts';
import {
  entityArea,
  entityLength,
  explodeEntity,
  polyAreaLength,
  polygonVertices,
} from '../core/edit.ts';
import { BYBLOCK, BYLAYER, cloneEntity, TYPE_LABELS, LW_BYBLOCK, LW_DEFAULT, type Entity, type LineEntity } from '../core/entities.ts';
import { angleOf, DEG, dist, normalize, perp, mul, rotateAbout, TAU, translate, type Vec2 } from '../core/geometry.ts';
import { entitiesBBox } from '../core/prims.ts';
import { transformEntity } from '../core/transform.ts';
import { cornerAny, cornerPolylineAll, type CornerSpec } from '../core/polyfillet.ts';
import { extendAny, trimAny } from '../core/polytrim.ts';
import { expandEdges } from '../core/curvetrim.ts';
import { parseNumber } from './input.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

/** 数値の表示（小数 4 桁まで、余分な 0 は付けない） */
export const num = (v: number): string => {
  const s = (Math.round(v * 10000) / 10000).toFixed(4).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};
const deg = (rad: number): string => num((((rad / DEG) % 360) + 360) % 360);
const pt = (p: Vec2): string => `X = ${num(p.x)}  Y = ${num(p.y)}`;

const rubber = (h: Host, a: Vec2, b: Vec2): LineEntity => ({ ...h.newBase(), type: 'line', p1: a, p2: b });

// ===========================================================================
// 作図
// ===========================================================================

/** 点（Enter まで続けて置ける） */
export class PointTool extends Tool {
  readonly label = $t`点`;
  prompt(): string {
    return $t`点の位置を指定 <終了=Enter>:`;
  }
  point(p: Vec2): void {
    this.host.commit($t`点`, (ed) => ed.add({ ...this.host.newBase(), type: 'point', p }));
    this.host.lastPoint = p;
  }
}

/** 正多角形（AutoCAD の POLYGON） */
export class PolygonTool extends Tool {
  readonly label = $t`正多角形`;
  private static sides = 4;
  private static inscribed = true;
  private phase: 'sides' | 'center' | 'mode' | 'radius' = 'sides';
  private c: Vec2 | null = null;

  prompt(): string {
    const n = PolygonTool.sides;
    if (this.phase === 'sides') return $t`辺の数を指定（3〜1024） <${n}>:`;
    if (this.phase === 'center') return $t`中心を指定:`;
    if (this.phase === 'mode') return $t`[内接(I)/外接(C)] <${PolygonTool.inscribed ? 'I' : 'C'}>:`;
    return PolygonTool.inscribed ? $t`頂点までの半径を指定（数値または点）:` : $t`辺の中点までの半径を指定（数値または点）:`;
  }

  input(text: string): boolean {
    const u = text.trim().toUpperCase();
    if (this.phase === 'mode' && (u === 'I' || u === 'C')) {
      PolygonTool.inscribed = u === 'I';
      this.phase = 'radius';
      this.refresh();
      return true;
    }
    const v = parseNumber(text);
    if (v === null) return false;
    if (this.phase === 'sides') {
      if (!Number.isInteger(v) || v < 3 || v > 1024) {
        this.host.log($t`辺の数は 3〜1024 の整数で指定してください`);
        return true;
      }
      PolygonTool.sides = v;
      this.phase = 'center';
      this.refresh();
      return true;
    }
    if (this.phase === 'radius' && v > 0) {
      // 数値で指定したときは、下の辺が水平になる向き
      const n = PolygonTool.sides;
      this.make(v, PolygonTool.inscribed ? -Math.PI / 2 + Math.PI / n : -Math.PI / 2);
      return true;
    }
    return false;
  }

  enter(): void {
    if (this.phase === 'sides') this.phase = 'center';
    else if (this.phase === 'mode') this.phase = 'radius';
    else {
      this.host.endTool();
      return;
    }
    this.refresh();
  }

  point(p: Vec2): void {
    if (this.phase === 'sides') this.phase = 'center';
    if (this.phase === 'center') {
      this.c = p;
      this.host.lastPoint = p;
      this.phase = 'mode';
      this.refresh();
    } else if (this.phase === 'radius' && this.c) {
      const r = dist(this.c, p);
      if (r > 0) this.make(r, angleOf(this.c, p));
    }
  }

  private shape(r: number, ang: number): Entity {
    const v = polygonVertices(this.c!, PolygonTool.sides, r, PolygonTool.inscribed, ang);
    return { ...this.host.newBase(), type: 'polyline', vertices: v.map((q) => ({ x: q.x, y: q.y, bulge: 0 })), closed: true, width: 0 };
  }

  private make(r: number, ang: number): void {
    if (!this.c) return;
    const e = this.shape(r, ang);
    this.host.commit($t`正多角形`, (ed) => ed.add(e));
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (this.phase !== 'radius' || !this.c) return [];
    const r = dist(this.c, p);
    return r > 0 ? [this.shape(r, angleOf(this.c, p)), rubber(this.host, this.c, p)] : [];
  }

  base(): Vec2 | null {
    return this.c;
  }

  wantsPoint(): boolean {
    return this.phase !== 'mode';
  }
}

/** 楕円（中心・軸の端点・もう一方の軸の長さ） */
export class EllipseTool extends Tool {
  readonly label = $t`楕円`;
  private c: Vec2 | null = null;
  private a: Vec2 | null = null;

  prompt(): string {
    if (!this.c) return $t`中心を指定:`;
    if (!this.a) return $t`軸の端点を指定:`;
    return $t`もう一方の軸の長さ（中心から）を指定（数値または点）:`;
  }

  point(p: Vec2): void {
    if (!this.c) this.c = p;
    else if (!this.a) {
      if (dist(this.c, p) < 1e-12) return;
      this.a = p;
    } else {
      const ax = normalize(perp({ x: this.a.x - this.c.x, y: this.a.y - this.c.y }));
      const v = { x: p.x - this.c.x, y: p.y - this.c.y };
      this.make(Math.abs(v.x * ax.x + v.y * ax.y));
      return;
    }
    this.host.lastPoint = p;
    this.refresh();
  }

  input(text: string): boolean {
    if (!this.a) return false;
    const v = parseNumber(text);
    if (v === null || v <= 0) return false;
    this.make(v);
    return true;
  }

  private shape(b: number): Entity | null {
    if (!this.c || !this.a || b <= 1e-12) return null;
    let major = { x: this.a.x - this.c.x, y: this.a.y - this.c.y };
    const la = Math.hypot(major.x, major.y);
    let ratio = b / la;
    if (ratio > 1) {
      // 長い方を長軸にする
      major = mul(normalize(perp(major)), b);
      ratio = la / b;
    }
    return { ...this.host.newBase(), type: 'ellipse', c: this.c, major, ratio, t0: 0, t1: TAU };
  }

  private make(b: number): void {
    const e = this.shape(b);
    if (!e) return;
    this.host.commit($t`楕円`, (ed) => ed.add(e));
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (!this.c) return [];
    if (!this.a) return [rubber(this.host, this.c, p)];
    const ax = normalize(perp({ x: this.a.x - this.c.x, y: this.a.y - this.c.y }));
    const e = this.shape(Math.abs((p.x - this.c.x) * ax.x + (p.y - this.c.y) * ax.y));
    return e ? [e, rubber(this.host, this.c, p)] : [];
  }

  base(): Vec2 | null {
    return this.c;
  }
}

// ===========================================================================
// 測定
// ===========================================================================

/** 座標（ID） */
export class IdTool extends Tool {
  readonly label = $t`座標`;
  prompt(): string {
    return $t`点を指定:`;
  }
  point(p: Vec2): void {
    this.host.log($t`座標: ${pt(p)}`);
    this.host.lastPoint = p;
    this.host.endTool();
  }
}

/** 距離（DIST） */
export class DistTool extends Tool {
  readonly label = $t`距離`;
  private a: Vec2 | null = null;
  prompt(): string {
    return this.a ? $t`2点目を指定:` : $t`1点目を指定:`;
  }
  point(p: Vec2): void {
    if (!this.a) {
      this.a = p;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    const a = this.a;
    this.host.log($t`距離 = ${num(dist(a, p))}、角度 = ${deg(angleOf(a, p))}°、X 増分 = ${num(p.x - a.x)}、Y 増分 = ${num(p.y - a.y)}`);
    this.host.lastPoint = p;
    this.host.endTool();
  }
  preview(p: Vec2): Entity[] {
    return this.a ? [rubber(this.host, this.a, p)] : [];
  }
  base(): Vec2 | null {
    return this.a;
  }
}

/** 面積（点を順に指定、または図形を選ぶ） */
export class AreaTool extends Tool {
  readonly label = $t`面積`;
  private pts: Vec2[] = [];
  private object = false;

  prompt(): string {
    if (this.object) return $t`図形を選択（円・ポリライン・楕円） <終了=Enter>:`;
    if (!this.pts.length) return $t`1点目を指定 [図形(O)]:`;
    return $t`次の点を指定 [元に戻す(U)] <計算=Enter>:`;
  }

  input(text: string): boolean {
    const u = text.trim().toUpperCase();
    if (u === 'O' && !this.pts.length) {
      this.object = true;
      this.refresh();
      return true;
    }
    if (u === 'U' && this.pts.length) {
      this.pts.pop();
      this.refresh();
      return true;
    }
    return false;
  }

  point(p: Vec2): void {
    if (this.object) {
      const e = this.host.pick(p);
      if (!e) return;
      const r = entityArea(e);
      if (!r) {
        this.host.log($t`この図形は面積を持ちません（円・3点以上のポリライン・閉じた楕円に対応）`);
        return;
      }
      this.host.setSelection([e.id]);
      this.host.log($t`面積 = ${num(r.area)}、周長 = ${num(r.perimeter)}（${TYPE_LABELS[e.type]}）`);
      return;
    }
    this.pts.push(p);
    this.host.lastPoint = p;
    this.refresh();
  }

  enter(): void {
    if (!this.object && this.pts.length >= 3) {
      const r = polyAreaLength(this.pts, true);
      this.host.log($t`面積 = ${num(r.area)}、周長 = ${num(r.length)}（${this.pts.length} 点）`);
    } else if (!this.object && this.pts.length) this.host.log($t`面積を測るには 3 点以上を指定してください`);
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (this.object || !this.pts.length) return [];
    const v = [...this.pts, p].map((q) => ({ x: q.x, y: q.y, bulge: 0 }));
    return [{ ...this.host.newBase(), type: 'polyline', vertices: v, closed: v.length >= 3, width: 0 }];
  }

  base(): Vec2 | null {
    return this.pts[this.pts.length - 1] ?? null;
  }

  wantsPoint(): boolean {
    return !this.object;
  }
}

const colorText = (c: number): string => (c === BYLAYER ? 'ByLayer' : c === BYBLOCK ? 'ByBlock' : `${c}${ACI_NAMES[c] ? $t`（${ACI_NAMES[c]}）` : ''}`);
const lwText = (lw: number | undefined): string =>
  lw === undefined || lw === -1 ? 'ByLayer' : lw === LW_BYBLOCK ? 'ByBlock' : lw === LW_DEFAULT ? $t`既定` : `${(lw / 100).toFixed(2)} mm`;

/** 図形の情報（LIST） */
export function describeEntity(e: Entity): string[] {
  const lines = [$t`【${TYPE_LABELS[e.type]}】 レイヤー: ${e.layer}  色: ${e.trueColor !== undefined ? '#' + e.trueColor.toString(16).padStart(6, '0') : colorText(e.color)}  線種: ${e.lineType}  線の太さ: ${lwText(e.lineWeight)}${e.plotStyle ? $t`  印刷スタイル: ${e.plotStyle}` : ''}`];
  const add = (s: string) => lines.push('  ' + s);
  switch (e.type) {
    case 'line':
      add($t`始点: ${pt(e.p1)} / 終点: ${pt(e.p2)}`);
      add($t`長さ = ${num(dist(e.p1, e.p2))}、角度 = ${deg(angleOf(e.p1, e.p2))}°`);
      break;
    case 'circle':
      add($t`中心: ${pt(e.c)}  半径 = ${num(e.r)}  直径 = ${num(e.r * 2)}`);
      break;
    case 'arc':
      add($t`中心: ${pt(e.c)}  半径 = ${num(e.r)}  開始角度 = ${deg(e.a0)}°  終了角度 = ${deg(e.a1)}°`);
      break;
    case 'polyline':
      add($t`頂点 ${e.vertices.length} 個、${e.closed ? $t`閉じている` : $t`開いている`}、幅 = ${num(e.width)}`);
      break;
    case 'ellipse':
      add($t`中心: ${pt(e.c)}  長軸の半径 = ${num(Math.hypot(e.major.x, e.major.y))}  短軸の半径 = ${num(Math.hypot(e.major.x, e.major.y) * e.ratio)}`);
      break;
    case 'text':
      add($t`位置: ${pt(e.p)}  高さ = ${num(e.height)}  角度 = ${deg(e.rotation)}°  文字: ${e.value}`);
      break;
    case 'mtext':
      add($t`位置: ${pt(e.p)}  高さ = ${num(e.height)}`);
      break;
    case 'point':
      add($t`位置: ${pt(e.p)}`);
      break;
    case 'insert':
      add($t`ブロック名: ${e.block}  挿入点: ${pt(e.p)}  尺度 X = ${num(e.sx)} Y = ${num(e.sy)}  回転 = ${deg(e.rotation)}°`);
      for (const a of e.attribs) add($t`属性: ${a.value}`);
      break;
    case 'dimension':
      add($t`計測値 = ${num(e.measurement)}${e.text ? $t`  文字: ${e.text}` : ''}`);
      break;
    default:
      break;
  }
  const ar = entityArea(e);
  const len = e.type === 'circle' || e.type === 'line' || (ar && e.type === 'polyline' && e.closed) ? null : entityLength(e);
  if (len !== null) add($t`長さ = ${num(len)}`);
  if (ar) add($t`面積 = ${num(ar.area)}  周長 = ${num(ar.perimeter)}`);
  return lines;
}

// ===========================================================================
// 編集
// ===========================================================================

/** 先に図形を選ぶ（選んであればそれを使う） */
export abstract class SelectFirstTool extends Tool {
  start(): void {
    if (this.host.selection.size === 0) {
      this.selecting = true;
      this.host.setPrompt($t`${this.label}: 図形を選択（Enter で確定）:`);
    } else this.begin();
  }
  selectionDone(): void {
    if (this.host.selection.size === 0) {
      this.host.log($t`図形が選択されていません`);
      this.host.endTool();
      return;
    }
    this.selecting = false;
    this.begin();
  }
  enter(): void {
    if (this.selecting) this.selectionDone();
    else this.host.endTool();
  }
  protected begin(): void {
    this.refresh();
  }
}

export class ListTool extends SelectFirstTool {
  readonly label = $t`図形の情報`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const sel = this.host.selectedEntities();
    for (const e of sel.slice(0, 50)) for (const l of describeEntity(e)) this.host.log(l);
    if (sel.length > 50) this.host.log($t`ほか ${sel.length - 50} 個の図形は省きました`);
    this.host.endTool();
  }
}

export class ExplodeTool extends SelectFirstTool {
  readonly label = $t`分解`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const sel = this.host.selectedEntities();
    const done: Entity[] = [];
    const made: Entity[] = [];
    const why = new Map<string, number>();
    for (const e of sel) {
      const r = explodeEntity(e, this.host.doc);
      if (typeof r === 'string') why.set(r, (why.get(r) ?? 0) + 1);
      else {
        done.push(e);
        made.push(...r);
      }
    }
    if (done.length) {
      this.host.commit($t`分解`, (ed) => {
        ed.remove(...done);
        ed.add(...made);
      });
      this.host.setSelection(made.map((e) => e.id));
      this.host.log($t`${done.length} 個の図形を分解し、${made.length} 個の図形にしました`);
    }
    for (const [w, n] of why) this.host.log($t`${n} 個は分解しませんでした: ${w}`);
    this.host.endTool();
  }
}

/** 配列複写（矩形・円形） */
export class ArrayTool extends SelectFirstTool {
  readonly label = $t`配列複写`;
  private static rows = 2;
  private static cols = 2;
  private static rowDist = 0;
  private static colDist = 0;
  private static count = 6;
  private static fill = 360;
  private phase: 'kind' | 'rows' | 'cols' | 'rowDist' | 'colDist' | 'center' | 'count' | 'fill' = 'kind';
  private center: Vec2 | null = null;

  protected begin(): void {
    // 間隔の初めの値は、選んだ図形の大きさの 1.5 倍
    const b = entitiesBBox(this.host.selectedEntities(), this.host.doc);
    const def = (v: number): number => (Number.isFinite(v) && v > 1e-9 ? Number(num(v * 1.5)) : 10);
    if (!ArrayTool.colDist) ArrayTool.colDist = def(b.maxX - b.minX);
    if (!ArrayTool.rowDist) ArrayTool.rowDist = def(b.maxY - b.minY);
    this.refresh();
  }

  prompt(): string {
    const A = ArrayTool;
    switch (this.phase) {
      case 'kind':
        return $t`配列の種類 [矩形(R)/円形(PO)] <R>:`;
      case 'rows':
        return $t`行の数（縦の個数） <${A.rows}>:`;
      case 'cols':
        return $t`列の数（横の個数） <${A.cols}>:`;
      case 'rowDist':
        return $t`行の間隔（上向きが正） <${A.rowDist}>:`;
      case 'colDist':
        return $t`列の間隔（右向きが正） <${A.colDist}>:`;
      case 'center':
        return $t`円形配列の中心を指定:`;
      case 'count':
        return $t`個数（元の図形を含む） <${A.count}>:`;
      default:
        return $t`並べる角度（360 で一周、負で時計回り） <${A.fill}>:`;
    }
  }

  private next(v: number | null): boolean {
    const A = ArrayTool;
    switch (this.phase) {
      case 'rows':
      case 'cols':
      case 'count': {
        if (v !== null) {
          if (!Number.isInteger(v) || v < 1 || v > 1000) {
            this.host.log($t`個数は 1〜1000 の整数で指定してください`);
            return true;
          }
          if (this.phase === 'rows') A.rows = v;
          else if (this.phase === 'cols') A.cols = v;
          else A.count = Math.max(2, v);
        }
        this.phase = this.phase === 'rows' ? 'cols' : this.phase === 'cols' ? 'rowDist' : 'fill';
        if (this.phase === 'rowDist' && A.rows === 1) this.phase = 'colDist';
        if (this.phase === 'colDist' && A.cols === 1) return this.finish();
        break;
      }
      case 'rowDist':
        if (v !== null) A.rowDist = v;
        if (A.cols === 1) return this.finish();
        this.phase = 'colDist';
        break;
      case 'colDist':
        if (v !== null) A.colDist = v;
        return this.finish();
      case 'fill':
        if (v !== null && v !== 0) A.fill = Math.max(-360, Math.min(360, v));
        return this.finish();
      default:
        return false;
    }
    this.refresh();
    return true;
  }

  input(text: string): boolean {
    if (this.selecting) return false;
    const u = text.trim().toUpperCase();
    if (this.phase === 'kind' && (u === 'R' || u === 'PO' || u === 'P')) {
      this.phase = u === 'R' ? 'rows' : 'center';
      this.refresh();
      return true;
    }
    const v = parseNumber(text);
    if (v === null) return false;
    return this.next(v);
  }

  enter(): void {
    if (this.selecting) return this.selectionDone();
    if (this.phase === 'kind') {
      this.phase = 'rows';
      this.refresh();
    } else if (this.phase === 'center') this.host.endTool();
    else this.next(null);
  }

  point(p: Vec2): void {
    if (this.phase === 'center') {
      this.center = p;
      this.host.lastPoint = p;
      this.phase = 'count';
      this.refresh();
    }
  }

  private finish(): boolean {
    const A = ArrayTool;
    const sel = this.host.selectedEntities();
    const made: Entity[] = [];
    if (this.center) {
      const full = Math.abs(A.fill) >= 360 - 1e-9;
      const step = (A.fill * DEG) / (full ? A.count : A.count - 1);
      for (let i = 1; i < A.count; i++) {
        const m = rotateAbout(this.center, step * i);
        for (const e of sel) made.push(cloneEntity(transformEntity(e, m), false));
      }
    } else {
      for (let r = 0; r < A.rows; r++)
        for (let c = 0; c < A.cols; c++) {
          if (!r && !c) continue;
          const m = translate(c * A.colDist, r * A.rowDist);
          for (const e of sel) made.push(cloneEntity(transformEntity(e, m), false));
        }
    }
    if (made.length) {
      this.host.commit($t`配列複写`, (ed) => ed.add(...made));
      this.host.log($t`${made.length} 個の図形を複写しました`);
    }
    this.host.endTool();
    return true;
  }

  wantsPoint(): boolean {
    return !this.selecting && this.phase === 'center';
  }
}

/** プロパティコピー（MATCHPROP）: レイヤー・色・線種・線種の尺度・線の太さ・印刷スタイル */
export class MatchPropTool extends Tool {
  readonly label = $t`プロパティコピー`;
  private src: Entity | null = null;

  prompt(): string {
    return this.src ? $t`コピー先の図形を選択 <終了=Enter>:` : $t`コピー元の図形を選択:`;
  }

  point(p: Vec2): void {
    const e = this.host.pick(p);
    if (!e) return;
    if (!this.src) {
      this.src = e;
      this.host.setSelection([e.id]);
      this.refresh();
      return;
    }
    if (e.id === this.src.id) return;
    const s = this.src;
    const t = { ...e, layer: s.layer, color: s.color, lineType: s.lineType, lineTypeScale: s.lineTypeScale } as Entity;
    for (const k of ['trueColor', 'lineWeight', 'plotStyle'] as const) {
      if (s[k] === undefined) delete t[k];
      else (t as unknown as Record<string, unknown>)[k] = s[k];
    }
    this.host.commit($t`プロパティコピー`, (ed) => ed.replace([[e, t]]));
  }

  enter(): void {
    this.host.setSelection([]);
    this.host.endTool();
  }

  cancel(): void {
    this.host.setSelection([]);
    this.host.endTool();
  }

  wantsPoint(): boolean {
    return false;
  }
}

/**
 * トリム・延長（クリックした所を切る・伸ばす）。
 * 境界は、はじめは表示中の図形すべて（AutoCAD のクイックモード）。T で境界にする図形を選べる（Enter だけならすべて）。
 * コマンドの前に図形を選んであれば、それを境界にする。ブロック参照・寸法は中身が境界になる
 */
export class TrimTool extends Tool {
  readonly label: string;
  private extend: boolean;
  /** 境界にする図形の ID（null = 表示中のすべて） */
  private edgeIds: Set<number> | null = null;

  constructor(host: Host, extend: boolean) {
    super(host);
    this.extend = extend;
    this.label = extend ? $t`延長` : $t`トリム`;
  }

  start(): void {
    if (this.host.selection.size) {
      this.edgeIds = new Set(this.host.selection);
      this.host.log($t`選んであった ${this.edgeIds.size} 個の図形を境界にします`);
      this.host.setSelection([]);
    }
    this.refresh();
  }

  prompt(): string {
    if (this.selecting) return $t`境界にする図形を選択（何も選ばずに Enter で、表示中のすべて）:`;
    const n = this.edgeIds?.size;
    const mode = n === undefined ? $t`境界 = すべて` : $t`境界 = 選んだ ${n} 個`;
    return this.extend
      ? $t`延長する図形の、伸ばす側の端の近くをクリック [境界(T)] <${mode}> <終了=Enter>:`
      : $t`切り取る部分をクリック [境界(T)] <${mode}> <終了=Enter>:`;
  }

  input(text: string): boolean {
    if (this.selecting || text.trim().toUpperCase() !== 'T') return false;
    this.selecting = true;
    this.host.setSelection([]);
    this.refresh();
    return true;
  }

  selectionDone(): void {
    this.edgeIds = this.host.selection.size ? new Set(this.host.selection) : null;
    this.host.setSelection([]);
    this.selecting = false;
    this.refresh();
  }

  enter(): void {
    if (this.selecting) this.selectionDone();
    else this.host.endTool();
  }

  cancel(): void {
    if (this.selecting) this.host.setSelection([]);
    this.host.endTool();
  }

  /** 境界の図形（ブロック参照・寸法は中身に） */
  private edges(): Entity[] {
    const ids = this.edgeIds;
    const list = this.host.edgeEntities().filter((e) => !ids || ids.has(e.id));
    return expandEdges(list, this.host.doc);
  }

  point(p: Vec2): void {
    const e = this.host.pick(p);
    if (!e) return;
    const edges = this.edges();
    if (this.extend) {
      const r = extendAny(e, p, edges);
      if (typeof r === 'string') this.host.log(r);
      else this.host.commit($t`延長`, (ed) => ed.replace([[e, r]]));
      return;
    }
    const r = trimAny(e, p, edges);
    if (typeof r === 'string') {
      this.host.log(r);
      return;
    }
    this.host.commit($t`トリム`, (ed) => {
      if (r.length) ed.replace([[e, r[0]]]);
      else ed.remove(e);
      if (r.length > 1) ed.add(...r.slice(1));
    });
  }

  wantsPoint(): boolean {
    return false;
  }
}

/**
 * フィレット・面取り（線・円弧・円・楕円・スプライン・ポリライン）。
 * T でトリムする・しないを切り替える（AutoCAD の TRIMMODE と同じく、フィレットと面取りで共通・次のコマンドにも残る）。
 * M で複数の角を続けて処理する
 */
export class CornerTool extends Tool {
  readonly label: string;
  private chamfer: boolean;
  private static radius = 0;
  private static d1 = 5;
  private static d2 = 5;
  private static trim = true;
  private multiple = false;
  private phase: 'first' | 'second' | 'radius' | 'd1' | 'd2' | 'poly' | 'trim' = 'first';
  private first: { e: Entity; p: Vec2 } | null = null;

  constructor(host: Host, chamfer: boolean) {
    super(host);
    this.chamfer = chamfer;
    this.label = chamfer ? $t`面取り` : $t`フィレット`;
  }

  private get spec(): CornerSpec {
    const C = CornerTool;
    return this.chamfer ? { k: 'chamfer', d1: C.d1, d2: C.d2 } : { k: 'fillet', r: C.radius };
  }

  prompt(): string {
    const C = CornerTool;
    switch (this.phase) {
      case 'radius':
        return $t`フィレットの半径を指定 <${C.radius}>:`;
      case 'd1':
        return $t`1本目の面取りの距離を指定 <${C.d1}>:`;
      case 'd2':
        return $t`2本目の面取りの距離を指定 <${C.d2}>:`;
      case 'second':
        return this.chamfer ? $t`2本目の線・ポリラインの区間を選択:` : $t`2本目の図形（線・円弧・円・楕円・スプライン・ポリラインの区間）を選択:`;
      case 'poly':
        return this.chamfer ? $t`角をまとめて面取りするポリラインを選択:` : $t`角をまとめて丸めるポリラインを選択:`;
      case 'trim':
        return $t`トリムモードを指定 [トリムする(T)/トリムしない(N)] <${C.trim ? $t`トリムする` : $t`トリムしない`}>:`;
      default: {
        const mode = C.trim ? $t`トリムする` : $t`トリムしない`;
        return this.chamfer
          ? $t`1本目の線・ポリラインの区間を選択 [ポリライン(P)/距離(D)/トリム(T)/複数(M)] <距離 = ${C.d1}, ${C.d2}、${mode}>:`
          : $t`1本目の図形（線・円弧・円・楕円・スプライン・ポリラインの区間）を選択 [ポリライン(P)/半径(R)/トリム(T)/複数(M)] <半径 = ${C.radius}、${mode}>:`;
      }
    }
  }

  input(text: string): boolean {
    const u = text.trim().toUpperCase();
    if (this.phase === 'first' && ((u === 'R' && !this.chamfer) || (u === 'D' && this.chamfer))) {
      this.phase = this.chamfer ? 'd1' : 'radius';
      this.refresh();
      return true;
    }
    if (this.phase === 'first' && u === 'P') {
      this.phase = 'poly';
      this.refresh();
      return true;
    }
    if (this.phase === 'first' && u === 'T') {
      this.phase = 'trim';
      this.refresh();
      return true;
    }
    if (this.phase === 'first' && u === 'M') {
      this.multiple = true;
      this.host.log($t`続けて角を選べます（終わるときは Enter）`);
      this.refresh();
      return true;
    }
    if (this.phase === 'trim' && (u === 'T' || u === 'N')) {
      CornerTool.trim = u === 'T';
      this.phase = 'first';
      this.refresh();
      return true;
    }
    const v = parseNumber(text);
    if (v === null || v < 0) return false;
    if (this.phase === 'radius') {
      CornerTool.radius = v;
      this.phase = 'first';
    } else if (this.phase === 'd1') {
      CornerTool.d1 = v;
      CornerTool.d2 = v;
      this.phase = 'd2';
    } else if (this.phase === 'd2') {
      CornerTool.d2 = v;
      this.phase = 'first';
    } else return false;
    this.refresh();
    return true;
  }

  enter(): void {
    if (this.phase === 'radius' || this.phase === 'd2' || this.phase === 'poly' || this.phase === 'trim') this.phase = 'first';
    else if (this.phase === 'second' && this.multiple) {
      // 複数のとき、2 つ目を選ばずに Enter なら選び直し
      this.first = null;
      this.host.setSelection([]);
      this.phase = 'first';
    }
    else if (this.phase === 'd1') this.phase = 'd2';
    else {
      this.host.setSelection([]);
      this.host.endTool();
      return;
    }
    this.refresh();
  }

  /** 1 つ終わった。複数なら次の角へ、でなければ終わる */
  private finish(): void {
    this.host.setSelection([]);
    if (this.multiple) {
      this.first = null;
      this.phase = 'first';
      this.refresh();
      return;
    }
    this.host.endTool();
  }

  point(p: Vec2): void {
    if (this.phase !== 'first' && this.phase !== 'second' && this.phase !== 'poly') return;
    const e = this.host.pick(p);
    if (!e) return;
    if (this.phase === 'poly') {
      if (e.type !== 'polyline') {
        this.host.log($t`ポリラインを選んでください`);
        return;
      }
      const r = cornerPolylineAll(e, this.spec);
      if (typeof r === 'string') {
        this.host.log(r);
        return;
      }
      if (CornerTool.trim) this.host.commit(this.label, (ed) => ed.replace([[e, r.result]]));
      else if (r.pieces.length) this.host.commit(this.label, (ed) => ed.add(...r.pieces));
      this.host.log(
        this.chamfer
          ? $t`${r.done} か所の角を面取りしました` + (r.short ? $t`（${r.short} か所は区間が短くてできませんでした）` : '')
          : $t`${r.done} か所の角を丸めました` + (r.short ? $t`（${r.short} か所は区間が短くてできませんでした）` : ''),
      );
      this.finish();
      return;
    }
    if (this.chamfer && e.type !== 'line' && e.type !== 'polyline') {
      this.host.log($t`${this.label}できるのは線・ポリラインです`);
      return;
    }
    if (!this.chamfer && !['line', 'polyline', 'arc', 'circle', 'ellipse', 'spline'].includes(e.type)) {
      this.host.log($t`フィレットできるのは線・円弧・円・楕円・スプライン・ポリラインです`);
      return;
    }
    if (this.phase === 'first') {
      this.first = { e, p };
      this.host.setSelection([e.id]);
      this.phase = 'second';
      this.refresh();
      return;
    }
    if (!this.first) return;
    // 同じ図形を 2 回選べるのはポリラインだけ（隣り合う区間の角）
    if (e.id === this.first.e.id && e.type !== 'polyline') return;
    const r = cornerAny(this.first.e, this.first.p, e, p, this.spec, !CornerTool.trim);
    if (typeof r === 'string') {
      this.host.log(r);
      return;
    }
    this.host.commit(this.label, (ed) => {
      if (r.replace.length) ed.replace(r.replace);
      if (r.remove.length) ed.remove(...r.remove);
      if (r.add.length) ed.add(...r.add);
    });
    this.finish();
  }

  wantsPoint(): boolean {
    return false;
  }
}
