/** 楕円・スプラインを折れ線の点列にする */
import type { EllipseEntity, SplineEntity } from './entities.ts';
import { sweepAngle, TAU, type Vec2 } from './geometry.ts';

export function ellipsePoint(c: Vec2, major: Vec2, ratio: number, t: number): Vec2 {
  const co = Math.cos(t);
  const si = Math.sin(t) * ratio;
  return { x: c.x + major.x * co - major.y * si, y: c.y + major.y * co + major.x * si };
}

export function ellipseSweep(e: EllipseEntity): number {
  const s = e.t1 - e.t0;
  if (Math.abs(Math.abs(s) - TAU) < 1e-9) return TAU;
  return sweepAngle(e.t0, e.t1);
}

export function ellipsePoints(e: EllipseEntity, segPerCircle = 96): Vec2[] {
  const sw = ellipseSweep(e);
  const n = Math.max(8, Math.ceil((sw / TAU) * segPerCircle));
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) pts.push(ellipsePoint(e.c, e.major, e.ratio, e.t0 + (sw * i) / n));
  return pts;
}

const splineCache = new WeakMap<SplineEntity, Vec2[]>();

/** スプライン曲線上の点列（de Boor のアルゴリズム、有理スプライン対応） */
export function splinePoints(e: SplineEntity): Vec2[] {
  const cached = splineCache.get(e);
  if (cached) return cached;
  const pts = computeSpline(e);
  splineCache.set(e, pts);
  return pts;
}

function computeSpline(e: SplineEntity): Vec2[] {
  const p = e.degree;
  const P = e.controlPoints;
  const U = e.knots;
  if (P.length < 2 || p < 1 || U.length !== P.length + p + 1) {
    // 通る点（フィット点）だけのスプラインは、その点を通る曲線の制御点を求めて描く
    const fit = fitSplineControl(e.fitPoints, p || 3, e.closed);
    if (fit) return computeSpline({ ...e, degree: fit.degree, controlPoints: fit.controlPoints, knots: fit.knots, weights: [] });
    return e.fitPoints.length >= 2 ? e.fitPoints : P;
  }
  const W = e.weights.length === P.length ? e.weights : null;
  const u0 = U[p];
  const u1 = U[P.length];
  const n = Math.min(4000, Math.max(32, P.length * 16));
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) out.push(deBoor(u0 + ((u1 - u0) * i) / n, p, U, P, W));
  return out;
}

/** スプラインの媒介変数 u の点（次数 p・制御点 P・重み W・ノット U） */
export function splinePointAt(d: { p: number; P: Vec2[]; W: number[]; U: number[] }, u: number): Vec2 {
  return deBoor(u, d.p, d.U, d.P, d.W.length === d.P.length ? d.W : null);
}

function deBoor(u: number, p: number, U: number[], P: Vec2[], W: number[] | null): Vec2 {
  const nCtrl = P.length;
  let k = p;
  if (u >= U[nCtrl]) k = nCtrl - 1;
  else while (k < nCtrl - 1 && U[k + 1] <= u) k++;
  const d: [number, number, number][] = [];
  for (let j = 0; j <= p; j++) {
    const idx = j + k - p;
    const w = W ? W[idx] : 1;
    d.push([P[idx].x * w, P[idx].y * w, w]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = j + k - p;
      const den = U[i + p + 1 - r] - U[i];
      const a = den === 0 ? 0 : (u - U[i]) / den;
      d[j] = [
        (1 - a) * d[j - 1][0] + a * d[j][0],
        (1 - a) * d[j - 1][1] + a * d[j][1],
        (1 - a) * d[j - 1][2] + a * d[j][2],
      ];
    }
  }
  const w = d[p][2] || 1;
  return { x: d[p][0] / w, y: d[p][1] / w };
}

/**
 * 通る点（フィット点）から、その点をすべて通る B スプラインの制御点とノットを求める
 * （弦の長さで媒介変数を決め、ノットは平均で決める全体補間。Piegl・Tiller の方法）。
 * closed のときは、最初の点に戻って閉じる。点が 3 つ未満・多すぎる（1000 を超える）・求められないときは null
 */
export function fitSplineControl(fitPoints: Vec2[], degree = 3, closed = false): { degree: number; controlPoints: Vec2[]; knots: number[] } | null {
  // 続けて同じ点があると媒介変数が決まらないので除く
  const Q: Vec2[] = [];
  for (const q of fitPoints) {
    const last = Q[Q.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y) > 1e-12) Q.push(q);
  }
  if (closed && Q.length > 2 && Math.hypot(Q[0].x - Q[Q.length - 1].x, Q[0].y - Q[Q.length - 1].y) > 1e-12) Q.push(Q[0]);
  const n = Q.length - 1;
  if (n < 2 || n > 1000) return null;
  const p = Math.max(1, Math.min(degree, n));
  // 媒介変数（弦の長さの割合）
  const u: number[] = [0];
  let total = 0;
  for (let k = 1; k <= n; k++) total += Math.hypot(Q[k].x - Q[k - 1].x, Q[k].y - Q[k - 1].y);
  if (!(total > 0)) return null;
  for (let k = 1; k < n; k++) u.push(u[k - 1] + Math.hypot(Q[k].x - Q[k - 1].x, Q[k].y - Q[k - 1].y) / total);
  u.push(1);
  // ノット（両端は p + 1 個ずつ重ねる）
  const U: number[] = [];
  for (let i = 0; i <= p; i++) U.push(0);
  for (let j = 1; j <= n - p; j++) {
    let s = 0;
    for (let i = j; i < j + p; i++) s += u[i];
    U.push(s / p);
  }
  for (let i = 0; i <= p; i++) U.push(1);
  // 係数の行列（帯の形）を作って解く
  const N: number[][] = [];
  for (let k = 0; k <= n; k++) {
    const row = new Array<number>(n + 1).fill(0);
    const span = findSpan(n, p, u[k], U);
    const b = basisFuns(span, u[k], p, U);
    for (let j = 0; j <= p; j++) row[span - p + j] = b[j];
    N.push(row);
  }
  const bx = Q.map((q) => q.x);
  const by = Q.map((q) => q.y);
  const w = 2 * p;
  for (let c = 0; c <= n; c++) {
    const piv = N[c][c];
    if (Math.abs(piv) < 1e-14) return null;
    for (let r = c + 1; r <= Math.min(n, c + w); r++) {
      const f = N[r][c] / piv;
      if (f === 0) continue;
      for (let k = c; k <= Math.min(n, c + w); k++) N[r][k] -= f * N[c][k];
      bx[r] -= f * bx[c];
      by[r] -= f * by[c];
    }
  }
  const P: Vec2[] = new Array(n + 1);
  for (let r = n; r >= 0; r--) {
    let sx = bx[r];
    let sy = by[r];
    for (let k = r + 1; k <= Math.min(n, r + w); k++) {
      sx -= N[r][k] * P[k].x;
      sy -= N[r][k] * P[k].y;
    }
    P[r] = { x: sx / N[r][r], y: sy / N[r][r] };
  }
  if (!P.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))) return null;
  return { degree: p, controlPoints: P, knots: U };
}

function findSpan(n: number, p: number, u: number, U: number[]): number {
  if (u >= U[n + 1]) return n;
  let lo = p;
  let hi = n + 1;
  let mid = (lo + hi) >> 1;
  while (u < U[mid] || u >= U[mid + 1]) {
    if (u < U[mid]) hi = mid;
    else lo = mid;
    mid = (lo + hi) >> 1;
  }
  return mid;
}

function basisFuns(i: number, u: number, p: number, U: number[]): number[] {
  const N = [1];
  const left = [0];
  const right = [0];
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[i + 1 - j];
    right[j] = U[i + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const den = right[r + 1] + left[j - r];
      const t = den === 0 ? 0 : N[r] / den;
      N[r] = saved + right[r + 1] * t;
      saved = left[j - r] * t;
    }
    N[j] = saved;
  }
  return N;
}
