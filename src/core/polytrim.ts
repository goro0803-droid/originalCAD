/**
 * ポリラインのトリム・延長（AutoCAD のクイックモードと同じく、ほかの図形すべてを境界にする）。
 * 線・円弧・円は edit.ts の trimEntity・extendEntity で扱い、ここではポリラインを足す。
 *
 * - トリム: クリックした所を含む部分を、両隣の境界との交点まで切り取る（円弧の区間・幅も保つ）。
 *   開いたポリラインは 2 つに分かれることがあり、閉じたポリラインは 2 か所以上の交点の間を切って開いたポリラインになる
 * - 延長: 開いたポリラインの、クリックに近い端の区間（直線なら真っすぐ、円弧ならその円に沿って）を次の境界まで伸ばす
 */
import { curvePointsOnCarrier, curvePointsOnPiece, curvesOf, extendEllipse, extendSpline, trimEllipse, trimSpline } from './curvetrim.ts';
import { extendEntity, trimEntity } from './edit.ts';
import type { Entity, PolyVertex, PolylineEntity } from './entities.ts';
import {
  angleOf,
  circleCircleIntersect,
  dist,
  dot,
  lineLineIntersect,
  normAngle,
  polar,
  segCircleIntersect,
  segSegIntersect,
  sub,
  TAU,
  type Vec2,
} from './geometry.ts';
import { lengthAt, pathOf, shapeFrom, subVerts, type Piece } from './modify2.ts';
import { $t } from '../i18n/index.ts';

const TOL = 1e-9;

type ArcPiece = Extract<Piece, { k: 'arc' }>;

/** 円弧の区間の上の点か（始めの角度からの進み具合で調べる） */
function arcRel(p: ArcPiece, q: Vec2): number {
  const a = angleOf(p.c, q);
  return p.sw > 0 ? normAngle(a - p.a0) : normAngle(p.a0 - a);
}

function onArc(p: ArcPiece, q: Vec2): boolean {
  const rel = arcRel(p, q);
  const S = Math.abs(p.sw);
  return S >= TAU - TOL || rel <= S + TOL || rel >= TAU - TOL;
}

/** 区間の始めから点 q までの長さ（q は区間の上の点） */
function along(p: Piece, q: Vec2): number {
  if (p.k === 'seg') return p.L < TOL ? 0 : Math.max(0, Math.min(p.L, dot(sub(q, p.a), sub(p.b, p.a)) / p.L));
  const rel = arcRel(p, q);
  return rel >= TAU - TOL ? 0 : Math.min(p.L, rel * p.r);
}

/** 2 つの区間の交点 */
function hits(p: Piece, q: Piece): Vec2[] {
  if (p.k === 'seg' && q.k === 'seg') {
    const x = segSegIntersect(p.a, p.b, q.a, q.b);
    return x ? [x] : [];
  }
  if (p.k === 'seg' && q.k === 'arc') return segCircleIntersect(p.a, p.b, q.c, q.r, true).filter((x) => onArc(q, x));
  if (p.k === 'arc' && q.k === 'seg') return segCircleIntersect(q.a, q.b, p.c, p.r, true).filter((x) => onArc(p, x));
  const a = p as ArcPiece;
  const b = q as ArcPiece;
  return circleCircleIntersect(a.c, a.r, b.c, b.r).filter((x) => onArc(a, x) && onArc(b, x));
}

/** 境界にする図形（自分以外）の区間。楕円・スプラインは curvesOf で別に扱う */
function edgePieces(edges: Iterable<Entity>, self: Entity): Piece[] {
  const out: Piece[] = [];
  for (const e of edges) {
    if (e.id === self.id) continue;
    const path = pathOf(e);
    if (path) out.push(...path.pieces);
  }
  return out;
}

/** ポリラインのトリム。結果は残る図形（1 つ目は元の ID）。文字列はできない理由 */
export function trimPolyline(e: PolylineEntity, pick: Vec2, edges: Iterable<Entity>): Entity[] | string {
  const path = pathOf(e);
  if (!path) return $t`長さのないポリラインはトリムできません`;
  const L = path.length;
  const others = edgePieces(edges, e);
  const curves = curvesOf(edges, e);
  const cuts: number[] = [];
  let acc = 0;
  for (const p of path.pieces) {
    for (const q of others) for (const x of hits(p, q)) cuts.push(acc + along(p, x));
    for (const x of curvePointsOnPiece(curves, p)) cuts.push(acc + along(p, x));
    acc += p.L;
  }
  const sp = lengthAt(path, pick);

  if (!path.closed) {
    const inner = cuts.filter((s) => s > TOL && s < L - TOL);
    const lo = Math.max(-Infinity, ...inner.filter((s) => s < sp));
    const hi = Math.min(Infinity, ...inner.filter((s) => s > sp));
    if (lo === -Infinity && hi === Infinity) return $t`切り取りの境界になる図形と交わっていません`;
    const out: Entity[] = [];
    if (lo > -Infinity) {
      const r = shapeFrom(e, subVerts(path, 0, lo), e.id);
      if (r) out.push(r);
    }
    if (hi < Infinity) {
      const r = shapeFrom(e, subVerts(path, hi, L), out.length ? undefined : e.id);
      if (r) out.push(r);
    }
    return out;
  }

  // 閉じたポリライン: クリックした所の両隣の交点の間を切り、残りを開いたポリラインにする
  const ring = cuts.map((s) => (s >= L - TOL ? 0 : s)).sort((a, b) => a - b);
  const uniq = ring.filter((s, i) => i === 0 || s - ring[i - 1] > TOL);
  if (uniq.length < 2) return $t`閉じたポリラインを切り取るには、2 か所以上で交わる図形が必要です`;
  const before = uniq.filter((s) => s < sp);
  const after = uniq.filter((s) => s > sp);
  const lo = before.length ? before[before.length - 1] : uniq[uniq.length - 1];
  const hi = after.length ? after[0] : uniq[0];
  const r = shapeFrom(e, subVerts(path, hi, lo), e.id);
  return r ? [r] : $t`トリムできませんでした`;
}

/** ポリラインの区間 i（頂点 i → i+1）の道のりの区間 */
function segmentPiece(e: PolylineEntity, i: number): Piece | null {
  const a = e.vertices[i];
  const b = e.vertices[i + 1];
  if (!a || !b || dist(a, b) < 1e-12) return null;
  return pathOf({ ...e, vertices: [a, { ...b, bulge: 0 }], closed: false })?.pieces[0] ?? null;
}

/** 開いたポリラインの、pick に近い方の端を、いちばん近い境界まで伸ばす */
export function extendPolyline(e: PolylineEntity, pick: Vec2, edges: Iterable<Entity>): Entity | string {
  const v = e.vertices;
  const n = v.length;
  if (e.closed) return $t`閉じたポリラインは延長できません`;
  if (n < 2) return $t`延長先の境界になる図形がありません`;
  const atEnd = dist(pick, v[n - 1]) <= dist(pick, v[0]);
  const idx = atEnd ? n - 2 : 0;
  const p = segmentPiece(e, idx);
  if (!p) return $t`端の区間の長さが 0 なので延長できません`;
  const others = edgePieces(edges, e);
  const curves = curvesOf(edges, e);
  const setVertex = (i: number, q: Vec2, bulge?: number): PolylineEntity => ({
    ...e,
    vertices: v.map((w, j): PolyVertex => {
      if (j === i) return { ...w, x: q.x, y: q.y, ...(bulge !== undefined && i === idx ? { bulge } : {}) };
      if (bulge !== undefined && j === idx) return { ...w, bulge };
      return w;
    }),
  });

  if (p.k === 'seg') {
    // 直線の区間: 伸ばす端の向きへ真っすぐ
    const P0 = atEnd ? p.a : p.b;
    const P1 = atEnd ? p.b : p.a;
    const d = sub(P1, P0);
    const dd = dot(d, d);
    let best = Infinity;
    for (const q of others) {
      const xs: Vec2[] = [];
      if (q.k === 'seg') {
        const x = lineLineIntersect(P0, P1, q.a, q.b);
        if (x) {
          const s = sub(q.b, q.a);
          const u = dot(sub(x, q.a), s) / dot(s, s);
          if (u >= -TOL && u <= 1 + TOL) xs.push(x);
        }
      } else xs.push(...segCircleIntersect(P0, P1, q.c, q.r, false).filter((x) => onArc(q, x)));
      for (const x of xs) {
        const t = dot(sub(x, P0), d) / dd;
        if (t > 1 + TOL && t < best) best = t;
      }
    }
    for (const x of curvePointsOnPiece(curves, p, true)) {
      const t = dot(sub(x, P0), d) / dd;
      if (t > 1 + TOL && t < best) best = t;
    }
    if (best === Infinity) return $t`延長先の境界になる図形がありません`;
    const q = { x: P0.x + d.x * best, y: P0.y + d.y * best };
    return setVertex(atEnd ? n - 1 : 0, q);
  }

  // 円弧の区間: その円に沿って、回る向きのまま伸ばす
  const S = Math.abs(p.sw);
  const dir = Math.sign(p.sw);
  const endAng = atEnd ? p.a0 + p.sw : p.a0;
  let best = Infinity;
  const curveXs = curvePointsOnPiece(curves, p, true);
  for (const q of [...others, null]) {
    const xs = !q ? curveXs : q.k === 'seg' ? segCircleIntersect(q.a, q.b, p.c, p.r, true) : circleCircleIntersect(p.c, p.r, q.c, q.r).filter((x) => onArc(q, x));
    for (const x of xs) {
      const a = angleOf(p.c, x);
      // 端から先へ（終わりの端は回る向き、始めの端は逆向き）どれだけ回るか
      const rel = (atEnd ? dir : -dir) > 0 ? normAngle(a - endAng) : normAngle(endAng - a);
      if (rel > TOL && rel < TAU - S - TOL && rel < best) best = rel;
    }
  }
  if (best === Infinity) return $t`延長先の境界になる図形がありません`;
  const newAng = endAng + (atEnd ? dir : -dir) * best;
  const bulge = dir * Math.tan((S + best) / 4);
  return setVertex(atEnd ? n - 1 : 0, polar(p.c, p.r, newAng), bulge);
}

/** トリム（線・円弧・円・ポリライン・楕円・スプライン） */
export function trimAny(e: Entity, pick: Vec2, edges: Iterable<Entity>): Entity[] | string {
  const list = [...edges];
  if (e.type === 'polyline') return trimPolyline(e, pick, list);
  if (e.type === 'ellipse') return trimEllipse(e, pick, list);
  if (e.type === 'spline') return trimSpline(e, pick, list);
  return trimEntity(e, pick, list, curvePointsOnCarrier(e, list));
}

/** 延長（線・円弧・開いたポリライン・楕円弧・開いたスプライン） */
export function extendAny(e: Entity, pick: Vec2, edges: Iterable<Entity>): Entity | string {
  const list = [...edges];
  if (e.type === 'polyline') return extendPolyline(e, pick, list);
  if (e.type === 'ellipse') return extendEllipse(e, pick, list);
  if (e.type === 'spline') return extendSpline(e, pick, list);
  return extendEntity(e, pick, list, curvePointsOnCarrier(e, list));
}
