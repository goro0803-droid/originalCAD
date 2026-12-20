/**
 * 楕円・スプラインのトリム・延長（境界は、線・円弧・円・ポリライン・楕円・スプライン）。
 *
 * - 楕円: クリックした所を含む部分を、両隣の交点まで切る（楕円全体は 2 か所以上の交点で楕円弧に）。
 *   延長は楕円弧の端を、楕円に沿って次の境界まで伸ばす
 * - スプライン: 交点の媒介変数で、ノットを入れて分ける（形は変わらない）。閉じたスプラインは 2 か所以上の交点で開いたものに。
 *   延長は端の区間（多項式）をそのまま先へ伸ばして、次の境界までにする。
 *   切ったり伸ばしたりしたスプラインは、通る点（フィット点）を持たない形（制御点）にする（AutoCAD と同じ）
 */
import { blockEntities } from './attdef.ts';
import type { CadDocument } from './document.ts';
import { newId, type EllipseEntity, type Entity, type SplineEntity } from './entities.ts';
import { ellipseSweep } from './curves.ts';
import {
  curveCircleParams,
  curveCurveParams,
  curveEdgeOf,
  curveLineParams,
  ellipseEdge,
  makeCurveEdge,
  nearestParam,
  splineData,
  type CurveEdge,
  type SplineData,
} from './curveedge.ts';
import { dist, insertMatrix, isUniform, IDENTITY, normAngle, TAU, type Mat, type Vec2 } from './geometry.ts';
import { transformEntity } from './transform.ts';
import { pathOf, type Piece } from './modify2.ts';
import { $t } from '../i18n/index.ts';

/** 境界（区間か曲線） */
export type Edge = Piece | CurveEdge;

/** 境界にする図形（自分以外）。線・円弧・円・ポリラインは区間に、楕円・スプラインは曲線にする */
export function edgesOf(edges: Iterable<Entity>, self: Entity): Edge[] {
  const out: Edge[] = [];
  for (const e of edges) {
    if (e.id === self.id) continue;
    if (e.type === 'ellipse' || e.type === 'spline') {
      const c = curveEdgeOf(e);
      if (c) out.push(c);
      continue;
    }
    const path = pathOf(e);
    if (path) out.push(...path.pieces);
  }
  return out;
}

/** 境界にする楕円・スプライン（自分以外） */
export function curvesOf(edges: Iterable<Entity>, self: Entity): CurveEdge[] {
  const out: CurveEdge[] = [];
  for (const e of edges) {
    if (e.id === self.id || (e.type !== 'ellipse' && e.type !== 'spline')) continue;
    const c = curveEdgeOf(e);
    if (c) out.push(c);
  }
  return out;
}

/**
 * 区間（線分・円弧）と楕円・スプラインの交点。
 * carrier なら、線分は両側に無限の直線、円弧は円全体として（延長で使う）
 */
export function curvePointsOnPiece(curves: CurveEdge[], p: Piece, carrier = false): Vec2[] {
  const out: Vec2[] = [];
  for (const c of curves) {
    const ts =
      p.k === 'seg'
        ? curveLineParams(c, p.a, p.b, !carrier)
        : curveCircleParams(c, p.c, p.r, carrier ? undefined : { a0: p.a0, sw: p.sw });
    for (const t of ts) out.push(c.at(t));
  }
  return out;
}

/** 線・円弧・円（トリム・延長する図形）と楕円・スプラインの交点。線は無限の直線、円弧は円全体として */
export function curvePointsOnCarrier(e: Entity, edges: Iterable<Entity>): Vec2[] {
  const curves = curvesOf(edges, e);
  if (!curves.length) return [];
  if (e.type === 'line') return curvePointsOnPiece(curves, { k: 'seg', a: e.p1, b: e.p2, L: dist(e.p1, e.p2) }, true);
  if (e.type === 'arc' || e.type === 'circle') return curvePointsOnPiece(curves, { k: 'arc', c: e.c, r: e.r, a0: 0, sw: TAU, L: TAU * e.r }, true);
  return [];
}

/**
 * 境界の図形のうち、ブロック参照・寸法をその中身（図面の座標に直したもの）に置き換える（入れ子も）。
 * 縦と横の尺度が違うブロック参照・外部参照は、境界にしない
 */
export function expandEdges(edges: Iterable<Entity>, doc: CadDocument): Entity[] {
  const out: Entity[] = [];
  const walk = (e: Entity, depth: number): void => {
    if (e.type !== 'insert' && e.type !== 'dimension') {
      out.push(e);
      return;
    }
    if (depth > 8) return;
    const blk = doc.getBlock(e.block);
    if (!blk || blk.flags & 4) return;
    const mats: Mat[] = [];
    if (e.type === 'dimension') mats.push(e.blockTransform ?? IDENTITY);
    else
      for (let r = 0; r < Math.max(1, e.rows); r++)
        for (let c = 0; c < Math.max(1, e.cols); c++)
          mats.push(insertMatrix(e.p, e.sx, e.sy, e.rotation, blk.base, c * e.colSpacing, r * e.rowSpacing));
    for (const m of mats) {
      if (!isUniform(m)) continue;
      for (const be of blockEntities(blk)) walk(transformEntity(be, m), depth + 1);
    }
  };
  for (const e of edges) walk(e, 0);
  return out;
}

/** 曲線 c と境界の交点の媒介変数 */
export function paramsOn(c: CurveEdge, edges: Edge[]): number[] {
  const out: number[] = [];
  for (const g of edges) {
    if (g.k === 'seg') out.push(...curveLineParams(c, g.a, g.b, true));
    else if (g.k === 'arc') out.push(...curveCircleParams(c, g.c, g.r, { a0: g.a0, sw: g.sw }));
    else out.push(...curveCurveParams(c, g));
  }
  return out;
}

const NOT_CROSSING = (): string => $t`切り取りの境界になる図形と交わっていません`;
const NO_EDGE = (): string => $t`延長先の境界になる図形がありません`;

// ---------------------------------------------------------------------------
// 楕円
// ---------------------------------------------------------------------------

/** 楕円弧（媒介変数は 0〜2π にそろえる） */
const ell = (e: EllipseEntity, t0: number, t1: number): EllipseEntity => ({ ...e, t0: normAngle(t0), t1: normAngle(t1) });

export function trimEllipse(e: EllipseEntity, pick: Vec2, edges: Iterable<Entity>): Entity[] | string {
  const sw = ellipseSweep(e);
  const c = ellipseEdge(e, e.t0, e.t0 + sw);
  const tol = 1e-9;
  const rel = paramsOn(c, edgesOf(edges, e)).map((t) => t - e.t0);
  const sp = nearestParam(c, pick) - e.t0;
  if (sw >= TAU - 1e-12) {
    // 楕円全体: クリックした所の両隣の交点の間を切り、残りを楕円弧に
    const ss = rel.map((s) => normAngle(s - sp));
    const uniq = ss.filter((s, i) => ss.findIndex((o) => Math.abs(o - s) < tol) === i);
    if (uniq.length < 2) return $t`楕円を切り取るには、2 か所以上で交わる図形が必要です`;
    const hi = Math.min(...uniq);
    const lo = Math.max(...uniq);
    const t0 = e.t0 + sp + hi;
    return [ell(e, t0, t0 + (lo - hi))];
  }
  const inner = rel.filter((s) => s > tol && s < sw - tol);
  const lo = Math.max(-Infinity, ...inner.filter((s) => s < sp));
  const hi = Math.min(Infinity, ...inner.filter((s) => s > sp));
  if (lo === -Infinity && hi === Infinity) return NOT_CROSSING();
  const out: EllipseEntity[] = [];
  if (lo > -Infinity) out.push(ell(e, e.t0, e.t0 + lo));
  if (hi < Infinity) out.push({ ...ell(e, e.t0 + hi, e.t0 + sw), ...(out.length ? { id: newId() } : {}) });
  return out;
}

export function extendEllipse(e: EllipseEntity, pick: Vec2, edges: Iterable<Entity>): Entity | string {
  const sw = ellipseSweep(e);
  if (sw >= TAU - 1e-12) return $t`閉じた楕円は延長できません`;
  const t1 = e.t0 + sw;
  const c = ellipseEdge(e, e.t0, t1);
  const atEnd = dist(pick, c.pts[c.pts.length - 1]) <= dist(pick, c.pts[0]);
  const rest = TAU - sw;
  const tol = 1e-9;
  const g = edgesOf(edges, e);
  if (atEnd) {
    const ext = ellipseEdge(e, t1, t1 + rest);
    const xs = paramsOn(ext, g).map((t) => t - t1).filter((s) => s > tol && s < rest - tol);
    return xs.length ? ell(e, e.t0, t1 + Math.min(...xs)) : NO_EDGE();
  }
  const ext = ellipseEdge(e, e.t0 - rest, e.t0);
  const xs = paramsOn(ext, g).map((t) => e.t0 - t).filter((s) => s > tol && s < rest - tol);
  return xs.length ? ell(e, e.t0 - Math.min(...xs), t1) : NO_EDGE();
}

// ---------------------------------------------------------------------------
// スプライン（制御点は同次座標 [x·w, y·w, w] で扱う）
// ---------------------------------------------------------------------------

type H = [number, number, number];

interface Spl {
  p: number;
  Pw: H[];
  U: number[];
}

/** 端をそろえた（両端のノットが p+1 個重なった）形にする */
const toSpl = (d: SplineData): Spl => clampSpl({ p: d.p, U: d.U.slice(), Pw: d.P.map((q, i) => [q.x * d.W[i], q.y * d.W[i], d.W[i]] as H) });

const lerpH = (a: H, b: H, t: number): H => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function toEntity(e: SplineEntity, s: Spl, id?: number): SplineEntity {
  const W = s.Pw.map((h) => h[2]);
  const rational = W.some((w) => Math.abs(w - W[0]) > 1e-12) || Math.abs(W[0] - 1) > 1e-12;
  return {
    ...e,
    ...(id !== undefined ? { id } : {}),
    degree: s.p,
    controlPoints: s.Pw.map((h) => ({ x: h[0] / h[2], y: h[1] / h[2] })),
    knots: s.U,
    weights: rational ? W : [],
    fitPoints: [],
    closed: false,
  };
}

/** ノット u を 1 つ入れる（形は変わらない） */
function insertKnot(s: Spl, u: number): Spl {
  const { p, U, Pw } = s;
  const n = Pw.length;
  let k = p;
  while (k < n - 1 && U[k + 1] <= u) k++;
  const Q: H[] = [];
  for (let i = 0; i <= n; i++) {
    if (i <= k - p) Q.push(Pw[i]);
    else if (i <= k) {
      const den = U[i + p] - U[i];
      const a = den === 0 ? 0 : (u - U[i]) / den;
      Q.push(lerpH(Pw[i - 1], Pw[i], a));
    } else Q.push(Pw[i - 1]);
  }
  return { p, Pw: Q, U: [...U.slice(0, k + 1), u, ...U.slice(k + 1)] };
}

/** u のノットを p 個以上に重ね、u の点の制御点の番号を返す */
function raise(s: Spl, u: number): { s: Spl; k: number } {
  let cur = s;
  let mult = cur.U.filter((x) => x === u).length;
  while (mult < cur.p) {
    cur = insertKnot(cur, u);
    mult++;
  }
  // u の点は、最後の u のノットの番号 - p の制御点
  return { s: cur, k: cur.U.lastIndexOf(u) - cur.p };
}

/** 始めの端をそろえる */
function clampStart(s: Spl): Spl {
  const u = s.U[s.p];
  const f = s.U.indexOf(u);
  const mult = s.U.filter((x) => x === u).length;
  if (f === 0 && mult === s.p + 1) return s;
  const { s: cur, k } = raise(s, u);
  return { p: cur.p, Pw: cur.Pw.slice(k), U: [u, ...cur.U.slice(k + 1)] };
}

function clampSpl(s: Spl): Spl {
  return reverseSpl(clampStart(reverseSpl(clampStart(s))));
}

/** u で 2 つに分ける（u が端なら片方は null。s は端をそろえたもの） */
function splitSpl(s: Spl, u: number): [Spl | null, Spl | null] {
  const { p } = s;
  const lo = s.U[p];
  const hi = s.U[s.Pw.length];
  const eps = 1e-12 * (1 + Math.abs(hi - lo));
  if (u <= lo + eps) return [null, s];
  if (u >= hi - eps) return [s, null];
  // 近いノットにそろえる
  const near = s.U.find((k) => Math.abs(k - u) <= eps);
  if (near !== undefined) u = near;
  const { s: cur, k: j } = raise(s, u);
  const k = j + p;
  const left: Spl = { p, Pw: cur.Pw.slice(0, j + 1), U: [...cur.U.slice(0, k + 1), u] };
  const right: Spl = { p, Pw: cur.Pw.slice(j), U: [u, ...cur.U.slice(k - p + 1)] };
  return [left, right];
}

/** u0〜u1 の部分 */
function subSpl(s: Spl, u0: number, u1: number): Spl | null {
  const [, r] = splitSpl(s, u0);
  if (!r) return null;
  const [l] = splitSpl(r, u1);
  return l;
}

/** a の終わりと b の始めがつながった 2 つを 1 つにする */
function joinSpl(a: Spl, b: Spl): Spl {
  const p = a.p;
  const k = a.Pw[a.Pw.length - 1][2] / b.Pw[0][2];
  const bw = b.Pw.map((h) => [h[0] * k, h[1] * k, h[2] * k] as H);
  const aEnd = a.U[a.U.length - 1];
  const shift = aEnd - b.U[0];
  return { p, Pw: [...a.Pw, ...bw.slice(1)], U: [...a.U.slice(0, -1), ...b.U.slice(p + 1).map((x) => x + shift)] };
}

/** 向きを逆にする */
function reverseSpl(s: Spl): Spl {
  const a = s.U[0];
  const b = s.U[s.U.length - 1];
  return { p: s.p, Pw: s.Pw.slice().reverse(), U: s.U.map((x) => a + b - x).reverse() };
}

export function trimSpline(e: SplineEntity, pick: Vec2, edges: Iterable<Entity>): Entity[] | string {
  const d = splineData(e);
  const c = curveEdgeOf(e);
  if (!d || !c) return $t`形の分からないスプラインはトリムできません`;
  const s = toSpl(d);
  const u0 = d.U[d.p];
  const u1 = d.U[d.P.length];
  const tol = 1e-9 * (1 + Math.abs(u1 - u0));
  const cuts = paramsOn(c, edgesOf(edges, e));
  const sp = nearestParam(c, pick);
  const ring = e.closed || dist(c.pts[0], c.pts[c.pts.length - 1]) < 1e-9 * (1 + c.maxX - c.minX + c.maxY - c.minY);
  if (ring) {
    const all = cuts.map((t) => (t >= u1 - tol ? u0 : t)).sort((a, b) => a - b);
    const uniq = all.filter((t, i) => i === 0 || t - all[i - 1] > tol);
    if (uniq.length < 2) return $t`閉じたスプラインを切り取るには、2 か所以上で交わる図形が必要です`;
    const before = uniq.filter((t) => t < sp);
    const after = uniq.filter((t) => t > sp);
    const lo = before.length ? before[before.length - 1] : uniq[uniq.length - 1];
    const hi = after.length ? after[0] : uniq[0];
    let kept: Spl | null;
    if (hi < lo) kept = subSpl(s, hi, lo);
    else {
      const a = subSpl(s, hi, u1);
      const b = subSpl(s, u0, lo);
      kept = a && b ? joinSpl(a, b) : (a ?? b);
    }
    return kept ? [toEntity(e, kept)] : $t`トリムできませんでした`;
  }
  const inner = cuts.filter((t) => t > u0 + tol && t < u1 - tol);
  const lo = Math.max(-Infinity, ...inner.filter((t) => t < sp));
  const hi = Math.min(Infinity, ...inner.filter((t) => t > sp));
  if (lo === -Infinity && hi === Infinity) return NOT_CROSSING();
  const out: Entity[] = [];
  if (lo > -Infinity) {
    const [l] = splitSpl(s, lo);
    if (l) out.push(toEntity(e, l));
  }
  if (hi < Infinity) {
    const [, r] = splitSpl(s, hi);
    if (r) out.push(toEntity(e, r, out.length ? newId() : undefined));
  }
  return out;
}

/** 同次座標の de Casteljau。t の点と、0〜t の部分の制御点 */
function casteljau(B: H[], t: number): { pt: H; left: H[] } {
  let lv = B.slice();
  const left: H[] = [lv[0]];
  while (lv.length > 1) {
    const nx: H[] = [];
    for (let i = 0; i < lv.length - 1; i++) nx.push(lerpH(lv[i], lv[i + 1], t));
    lv = nx;
    left.push(lv[0]);
  }
  return { pt: lv[0], left };
}

export function extendSpline(e: SplineEntity, pick: Vec2, edges: Iterable<Entity>): Entity | string {
  const d = splineData(e);
  const c = curveEdgeOf(e);
  if (!d || !c) return $t`形の分からないスプラインは延長できません`;
  if (e.closed || dist(c.pts[0], c.pts[c.pts.length - 1]) < 1e-9) return $t`閉じたスプラインは延長できません`;
  const atEnd = dist(pick, c.pts[c.pts.length - 1]) <= dist(pick, c.pts[0]);
  let s = toSpl(d);
  if (!atEnd) s = reverseSpl(s);
  const p = s.p;
  const um = s.U[s.Pw.length];
  // 最後の区間の始まり（um より前の、最後のノット）
  let ua = s.U[p];
  for (let i = p; i < s.Pw.length; i++) if (s.U[i] < um) ua = s.U[i];
  const [left, last] = ua > s.U[p] ? splitSpl(s, ua) : [null, s];
  if (!last) return NO_EDGE();
  // 最後の区間は 1 つのベジェ曲線（制御点 p+1 個）
  if (last.Pw.length !== p + 1) return $t`このスプラインは延長できません`;
  const B = last.Pw;
  const at = (t: number): Vec2 => {
    const h = casteljau(B, t).pt;
    return { x: h[0] / h[2], y: h[1] / h[2] };
  };
  // 端（t=1）から先を探す（伸ばしすぎで形が崩れないよう、区間の長さの 50 倍まで）
  const ext = makeCurveEdge(at, 1, 51, 2000);
  const ts = paramsOn(ext, edgesOf(edges, e)).filter((t) => t > 1 + 1e-9);
  if (!ts.length) return NO_EDGE();
  const tStar = Math.min(...ts);
  const Q = casteljau(B, tStar).left;
  const ue = ua + (um - ua) * tStar;
  let out: Spl;
  if (left) out = { p, Pw: [...left.Pw, ...Q.slice(1)], U: [...left.U.slice(0, -1), ...new Array(p + 1).fill(ue)] };
  else out = { p, Pw: Q, U: [...new Array(p + 1).fill(ua), ...new Array(p + 1).fill(ue)] };
  if (!atEnd) out = reverseSpl(out);
  return toEntity(e, out);
}

/** スプラインの媒介変数 lo〜hi の部分（制御点の形）。取り出せないときは null */
export function splinePart(e: SplineEntity, lo: number, hi: number): SplineEntity | null {
  const d = splineData(e);
  if (!d || !(hi > lo)) return null;
  const s = subSpl(toSpl(d), lo, hi);
  return s ? toEntity(e, s) : null;
}

/** 楕円の媒介変数 t0〜t1 の楕円弧 */
export const ellipsePart = (e: EllipseEntity, t0: number, t1: number): EllipseEntity => ell(e, t0, t1);
