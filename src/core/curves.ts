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
