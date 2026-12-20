/**
 * 楕円・スプラインの、ほかの図形との交点（トリム・延長・フィレットで使う）。
 *
 * 曲線を細かく区切った点（媒介変数 ts と位置 pts）を持ち、
 * 「直線のどちら側か」「円の中か外か」の符号が変わる所を見つけて二分法で詰める。
 * 曲線どうしは、区切った折れ線どうしの交点から、ニュートン法で詰める。
 * 接するだけ（符号が変わらない）の所は交点にしない。
 */
import type { EllipseEntity, Entity, SplineEntity } from './entities.ts';
import { ellipsePoint, ellipseSweep, fitSplineControl, splinePointAt } from './curves.ts';
import { angleInSweep, angleOf, cross, dist, dot, segSegIntersect, sub, TAU, type Vec2 } from './geometry.ts';

export interface CurveEdge {
  k: 'curve';
  /** 媒介変数 t の点 */
  at: (t: number) => Vec2;
  /** 区切りの媒介変数と点（同じ数。ts は増える順） */
  ts: number[];
  pts: Vec2[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 媒介変数 t0〜t1 の曲線を n 個に区切る */
export function makeCurveEdge(at: (t: number) => Vec2, t0: number, t1: number, n: number): CurveEdge {
  const ts: number[] = [];
  const pts: Vec2[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i <= n; i++) {
    const t = t0 + ((t1 - t0) * i) / n;
    const p = at(t);
    ts.push(t);
    pts.push(p);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  // 区切りの間のふくらみの分だけ、少し広げる
  const pad = 1e-6 * (1 + maxX - minX + maxY - minY);
  return { k: 'curve', at, ts, pts, minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

/** スプラインの制御点・ノット（通る点だけのものは、制御点を求める）。描けないときは null */
export interface SplineData {
  p: number;
  P: Vec2[];
  W: number[];
  U: number[];
}

export function splineData(e: SplineEntity): SplineData | null {
  let p = e.degree;
  let P = e.controlPoints;
  let U = e.knots;
  let W = e.weights.length === P.length ? e.weights : [];
  if (P.length < 2 || p < 1 || U.length !== P.length + p + 1) {
    const fit = fitSplineControl(e.fitPoints, p || 3, e.closed);
    if (!fit) return null;
    p = fit.degree;
    P = fit.controlPoints;
    U = fit.knots;
    W = [];
  }
  return { p, P, U, W: W.length ? W : P.map(() => 1) };
}

/** 楕円・スプラインの曲線（ほかは null）。楕円は弧の範囲、スプラインは定義の範囲 */
export function curveEdgeOf(e: Entity): CurveEdge | null {
  if (e.type === 'ellipse') return ellipseEdge(e, e.t0, e.t0 + ellipseSweep(e));
  if (e.type === 'spline') {
    const d = splineData(e);
    if (!d) return null;
    return makeCurveEdge((u) => splinePointAt(d, u), d.U[d.p], d.U[d.P.length], Math.min(8000, Math.max(256, d.P.length * 32)));
  }
  return null;
}

/** 楕円の媒介変数 t0〜t1 の部分 */
export function ellipseEdge(e: EllipseEntity, t0: number, t1: number): CurveEdge {
  const n = Math.max(32, Math.ceil((Math.abs(t1 - t0) / TAU) * 720));
  return makeCurveEdge((t) => ellipsePoint(e.c, e.major, e.ratio, t), t0, t1, n);
}

/** f の符号が変わる所の媒介変数（二分法で詰める） */
function roots(c: CurveEdge, f: (p: Vec2) => number): number[] {
  const out: number[] = [];
  const vals = c.pts.map(f);
  for (let i = 0; i < vals.length - 1; i++) {
    const fa = vals[i];
    const fb = vals[i + 1];
    if (fa === 0) {
      if (!out.length || out[out.length - 1] !== c.ts[i]) out.push(c.ts[i]);
      continue;
    }
    if (fa * fb >= 0) {
      if (fb === 0 && i === vals.length - 2) out.push(c.ts[i + 1]);
      continue;
    }
    let a = c.ts[i];
    let b = c.ts[i + 1];
    let va = fa;
    for (let k = 0; k < 60; k++) {
      const m = (a + b) / 2;
      const vm = f(c.at(m));
      if (vm === 0) {
        a = b = m;
        break;
      }
      if (va * vm < 0) b = m;
      else {
        a = m;
        va = vm;
      }
    }
    out.push((a + b) / 2);
  }
  return out;
}

const boxHit = (c: CurveEdge, minX: number, minY: number, maxX: number, maxY: number): boolean =>
  !(maxX < c.minX || minX > c.maxX || maxY < c.minY || minY > c.maxY);

/** 曲線と直線 a→b の交点の媒介変数。bounded なら線分の範囲だけ */
export function curveLineParams(c: CurveEdge, a: Vec2, b: Vec2, bounded: boolean): number[] {
  if (bounded && !boxHit(c, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y))) return [];
  const d = sub(b, a);
  const L = Math.hypot(d.x, d.y);
  if (L < 1e-12) return [];
  const ts = roots(c, (p) => cross(d, sub(p, a)) / L);
  if (!bounded) return ts;
  const dd = L * L;
  const tol = 1e-9;
  return ts.filter((t) => {
    const u = dot(sub(c.at(t), a), d) / dd;
    return u >= -tol && u <= 1 + tol;
  });
}

/** 曲線と円（中心 center・半径 r）の交点の媒介変数。sweep があれば、その円弧（a0 から sw）の上だけ */
export function curveCircleParams(c: CurveEdge, center: Vec2, r: number, arc?: { a0: number; sw: number }): number[] {
  if (!boxHit(c, center.x - r, center.y - r, center.x + r, center.y + r)) return [];
  const ts = roots(c, (p) => dist(p, center) - r);
  if (!arc || Math.abs(arc.sw) >= TAU - 1e-12) return ts;
  return ts.filter((t) => {
    const a = angleOf(center, c.at(t));
    return arc.sw > 0 ? angleInSweep(a, arc.a0, arc.a0 + arc.sw) : angleInSweep(a, arc.a0 + arc.sw, arc.a0);
  });
}

/** 曲線どうしの交点（c1 の媒介変数）。折れ線どうしの交点から、ニュートン法で詰める */
export function curveCurveParams(c1: CurveEdge, c2: CurveEdge): number[] {
  return curveCurvePairs(c1, c2).map(([t]) => t);
}

/** 曲線どうしの交点の、両方の媒介変数 [c1 の t, c2 の s] */
export function curveCurvePairs(c1: CurveEdge, c2: CurveEdge): [number, number][] {
  if (!boxHit(c1, c2.minX, c2.minY, c2.maxX, c2.maxY)) return [];
  const out: [number, number][] = [];
  for (let i = 0; i < c1.pts.length - 1; i++) {
    const a = c1.pts[i];
    const b = c1.pts[i + 1];
    for (let j = 0; j < c2.pts.length - 1; j++) {
      const p = c2.pts[j];
      const q = c2.pts[j + 1];
      if (Math.max(a.x, b.x) < Math.min(p.x, q.x) || Math.min(a.x, b.x) > Math.max(p.x, q.x)) continue;
      if (Math.max(a.y, b.y) < Math.min(p.y, q.y) || Math.min(a.y, b.y) > Math.max(p.y, q.y)) continue;
      const x = segSegIntersect(a, b, p, q);
      if (!x) continue;
      const la = dist(a, b) || 1;
      const lp = dist(p, q) || 1;
      let t = c1.ts[i] + (c1.ts[i + 1] - c1.ts[i]) * (dist(a, x) / la);
      let s = c2.ts[j] + (c2.ts[j + 1] - c2.ts[j]) * (dist(p, x) / lp);
      // C1(t) = C2(s) をニュートン法で（微分は差分で）
      const ht = (c1.ts[i + 1] - c1.ts[i]) * 1e-4;
      const hs = (c2.ts[j + 1] - c2.ts[j]) * 1e-4;
      for (let k = 0; k < 20; k++) {
        const P1 = c1.at(t);
        const P2 = c2.at(s);
        const F = sub(P1, P2);
        if (Math.hypot(F.x, F.y) < 1e-12) break;
        const dt = sub(c1.at(t + ht), P1);
        const ds = sub(c2.at(s + hs), P2);
        // [dt/ht, -ds/hs] [Δt, Δs]^T = -F
        const a11 = dt.x / ht, a21 = dt.y / ht, a12 = -ds.x / hs, a22 = -ds.y / hs;
        const det = a11 * a22 - a12 * a21;
        if (Math.abs(det) < 1e-18) break;
        t += (-F.x * a22 + F.y * a12) / det;
        s += (-a11 * F.y + a21 * F.x) / det;
      }
      t = Math.min(Math.max(t, c1.ts[0]), c1.ts[c1.ts.length - 1]);
      s = Math.min(Math.max(s, c2.ts[0]), c2.ts[c2.ts.length - 1]);
      if (!out.some(([o]) => Math.abs(o - t) < 1e-9 * (1 + Math.abs(t)))) out.push([t, s]);
    }
  }
  return out;
}

/** 曲線の、点 q にいちばん近い区切りの媒介変数 */
export function nearestParam(c: CurveEdge, q: Vec2): number {
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < c.pts.length; i++) {
    const d = dist(c.pts[i], q);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return c.ts[best];
}
