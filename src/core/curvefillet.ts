/**
 * 楕円・スプラインを含むフィレット（相手は線・円弧・円・楕円・スプライン）。
 *
 * - フィレットの円の中心は、2 つの図形をそれぞれ半径ぶんずらした曲線の交点（折れ線で探して、ニュートン法で詰める）。
 *   ずらす向きは、もう一方をクリックした点がある側から試す。候補は、接する点がクリックした点に近い順
 * - つなぐ円弧は 2 つの接する点の間の短いほう。図形は、その円弧へなめらかにつながる側を残して接する点まで切る・延ばす
 *   （線・円弧・楕円弧は延ばせる。スプラインは自分の範囲の中だけ。円・楕円全体はそのまま）
 * - 半径 0 なら、2 つの図形の交点（クリックした点に近いもの）まで、クリックした側を残して切る・延ばす
 */
import { baseOf } from './edit.ts';
import type { ArcEntity, Entity } from './entities.ts';
import { ellipsePoint, ellipseSweep, splinePointAt } from './curves.ts';
import { curveCurvePairs, makeCurveEdge, splineData, type CurveEdge } from './curveedge.ts';
import { ellipsePart, splinePart } from './curvetrim.ts';
import { add, angleOf, cross, dist, dot, mul, normAngle, normalize, perp, sub, sweepAngle, TAU, type Vec2 } from './geometry.ts';
import type { CornerEdit } from './polyfillet.ts';
import { $t } from '../i18n/index.ts';

const EPS = 1e-9;

/** 媒介変数で表した図形。own は図形そのものの範囲、search は延ばして探す範囲。whole は切らない（円・楕円全体） */
interface Param {
  e: Entity;
  at: (t: number) => Vec2;
  own: [number, number];
  search: [number, number];
  n: number;
  whole: boolean;
  periodic: boolean;
}

export const isCurveFilletable = (e: Entity): boolean =>
  e.type === 'line' || e.type === 'arc' || e.type === 'circle' || e.type === 'ellipse' || e.type === 'spline';

function paramOf(e: Entity, reach: number): Param | null {
  switch (e.type) {
    case 'line': {
      const L = dist(e.p1, e.p2);
      if (L < EPS) return null;
      const k = reach / L;
      const d = sub(e.p2, e.p1);
      return { e, at: (t) => add(e.p1, mul(d, t)), own: [0, 1], search: [-k, 1 + k], n: 2, whole: false, periodic: false };
    }
    case 'arc': {
      const sw = sweepAngle(e.a0, e.a1);
      return { e, at: (t) => add(e.c, { x: e.r * Math.cos(t), y: e.r * Math.sin(t) }), own: [e.a0, e.a0 + sw], search: [e.a0, e.a0 + TAU], n: 720, whole: false, periodic: true };
    }
    case 'circle':
      return { e, at: (t) => add(e.c, { x: e.r * Math.cos(t), y: e.r * Math.sin(t) }), own: [0, TAU], search: [0, TAU], n: 720, whole: true, periodic: true };
    case 'ellipse': {
      const sw = ellipseSweep(e);
      const whole = sw >= TAU - 1e-12;
      return { e, at: (t) => ellipsePoint(e.c, e.major, e.ratio, t), own: [e.t0, e.t0 + sw], search: [e.t0, e.t0 + TAU], n: 1440, whole, periodic: true };
    }
    case 'spline': {
      const d = splineData(e);
      if (!d) return null;
      const u0 = d.U[d.p];
      const u1 = d.U[d.P.length];
      return { e, at: (u) => splinePointAt(d, u), own: [u0, u1], search: [u0, u1], n: Math.min(8000, Math.max(512, d.P.length * 48)), whole: false, periodic: false };
    }
    default:
      return null;
  }
}

/** 進む向き（差分で） */
function deriv(p: Param, t: number): Vec2 {
  const h = (p.search[1] - p.search[0]) * 1e-7;
  return sub(p.at(t + h), p.at(t - h));
}

function sample(p: Param, f: (t: number) => Vec2): CurveEdge {
  return makeCurveEdge(f, p.search[0], p.search[1], p.n);
}

/** 曲線の、点 q にいちばん近い図形そのものの範囲の媒介変数 */
function nearestOwn(p: Param, q: Vec2): number {
  let best = p.own[0];
  let bd = Infinity;
  const m = Math.max(64, Math.min(4000, p.n));
  for (let i = 0; i <= m; i++) {
    const t = p.own[0] + ((p.own[1] - p.own[0]) * i) / m;
    const d = dist(p.at(t), q);
    if (d < bd) {
      bd = d;
      best = t;
    }
  }
  return best;
}

/** 点 q が曲線の左（1）か右（-1）か（いちばん近い所の進む向きで） */
function sideOf(p: Param, q: Vec2): number {
  const t = nearestOwn(p, q);
  return cross(deriv(p, t), sub(q, p.at(t))) >= 0 ? 1 : -1;
}

/** 範囲 lo〜hi の図形を作る。作れないときは null（長さ 0 は 'empty'） */
function part(p: Param, lo: number, hi: number): Entity | null | 'empty' {
  if (p.whole) return p.e;
  if (hi - lo < EPS * (1 + Math.abs(hi) + Math.abs(lo))) return 'empty';
  const e = p.e;
  switch (e.type) {
    case 'line':
      return { ...e, p1: p.at(lo), p2: p.at(hi) };
    case 'arc':
      if (hi - lo >= TAU - 1e-9) return null;
      return { ...e, a0: normAngle(lo), a1: normAngle(hi) };
    case 'ellipse':
      if (hi - lo >= TAU - 1e-9) return null;
      return ellipsePart(e, lo, hi);
    case 'spline':
      return splinePart(e, Math.max(lo, p.own[0]), Math.min(hi, p.own[1]));
    default:
      return null;
  }
}

/**
 * 媒介変数 t の点で切る。before なら始め〜t を、でなければ t〜終わりを残す。
 * 円弧・楕円弧は一周の中で延ばせる。残す部分がそっくり t の向こうにあるときは null
 */
function keep(p: Param, t: number, before: boolean): Entity | null | 'empty' {
  if (p.whole) return p.e;
  const [o0, o1] = p.own;
  if (p.periodic) {
    // t は search（o0〜o0+2π）の中
    if (before) return part(p, o0, t);
    return part(p, t <= o1 + EPS ? t : t - TAU, o1);
  }
  if (before) return t < o0 - EPS ? null : part(p, o0, t);
  return t > o1 + EPS ? null : part(p, t, o1);
}

function toEdit(pairs: [Entity, Entity | 'empty'][], extra: Entity | null): CornerEdit {
  const out: CornerEdit = { replace: [], remove: [], add: [] };
  for (const [e, r] of pairs) {
    if (r === 'empty') out.remove.push(e);
    else if (r !== e) out.replace.push([e, r]);
  }
  if (extra) out.add.push(extra);
  return out;
}

/**
 * 楕円・スプラインを含む 2 つの図形を、半径 r の円弧でつなぐ。p1・p2 はクリックした点
 */
export function filletGeneral(e1: Entity, p1: Vec2, e2: Entity, p2: Vec2, r: number): CornerEdit | string {
  if (e1.id === e2.id) return $t`同じ図形です。別の図形を選んでください`;
  // 線を延ばして探す長さ（2 つの図形とクリックした点が収まる大きさの数倍）
  const reach = (dist(p1, p2) + Math.max(r, 0)) * 8 + 1;
  const P1 = paramOf(e1, reach);
  const P2 = paramOf(e2, reach);
  if (!P1 || !P2) return $t`形の分からない図形はつなげません`;

  if (r <= 0) {
    // 2 つの図形の交点まで、クリックした側を残して切る・延ばす
    const xs = curveCurvePairs(sample(P1, P1.at), sample(P2, P2.at));
    if (!xs.length) return $t`交わらないため、半径 0 ではつなげません`;
    const s1 = nearestOwn(P1, p1);
    const s2 = nearestOwn(P2, p2);
    const best = xs.reduce((a, b) => {
      const da = dist(P1.at(a[0]), p1) + dist(P2.at(a[1]), p2);
      const db = dist(P1.at(b[0]), p1) + dist(P2.at(b[1]), p2);
      return da <= db ? a : b;
    });
    const k1 = keep(P1, best[0], s1 < best[0]);
    const k2 = keep(P2, best[1], s2 < best[1]);
    if (!k1 || !k2) return $t`交わる所まで切れません`;
    return toEdit([[e1, k1], [e2, k2]], null);
  }

  // 図形そのもの（延ばした所は除く）を区切った点。中心から図形までのいちばん近い距離を調べる
  const base1 = makeCurveEdge(P1.at, P1.own[0], P1.own[1], P1.n).pts;
  const base2 = makeCurveEdge(P2.at, P2.own[0], P2.own[1], P2.n).pts;
  const clear = (C: Vec2): boolean => {
    const lim = r * (1 - 1e-7) - 1e-9;
    return base1.every((q) => dist(q, C) >= lim) && base2.every((q) => dist(q, C) >= lim);
  };
  const side1 = sideOf(P1, p2);
  const side2 = sideOf(P2, p1);
  const offset = (p: Param, s: number) => (t: number): Vec2 => {
    const d = deriv(p, t);
    const L = Math.hypot(d.x, d.y);
    const n = L < 1e-300 ? { x: 0, y: 0 } : { x: -d.y / L, y: d.x / L };
    return add(p.at(t), mul(n, s * r));
  };
  const tries: [number, number][] = [
    [side1, side2],
    [side1, -side2],
    [-side1, side2],
    [-side1, -side2],
  ];
  for (const [s1, s2] of tries) {
    const o1 = offset(P1, s1);
    const o2 = offset(P2, s2);
    const cands = curveCurvePairs(sample(P1, o1), sample(P2, o2))
      .map(([t, u]) => ({ t, u, C: o1(t), T1: P1.at(t), T2: P2.at(u) }))
      // ずらした曲線の輪（曲がりが半径より急な所）からの偽の交点を除く: 中心から図形までがちょうど r
      .filter(({ C }) => clear(C))
      .map((c) => ({ ...c, score: dist(c.T1, p1) + dist(c.T2, p2) }))
      .sort((a, b) => a.score - b.score);
    for (const { t, u, C, T1, T2 } of cands) {
      if (dist(T1, T2) < EPS) {
        const k1 = keep(P1, t, dot(deriv(P1, t), sub(p1, T1)) < 0);
        const k2 = keep(P2, u, dot(deriv(P2, u), sub(p2, T2)) < 0);
        if (k1 && k2) return toEdit([[e1, k1], [e2, k2]], null);
        continue;
      }
      const g1 = angleOf(C, T1);
      const g2 = angleOf(C, T2);
      const ccw = sweepAngle(g1, g2) <= Math.PI;
      const tan = (T: Vec2): Vec2 => mul(normalize(perp(sub(T, C))), ccw ? 1 : -1);
      // 1 つ目は、接する点で円弧へ入る向きに進む側（媒介変数が増える向きなら始め〜t）を残す
      const k1 = keep(P1, t, dot(deriv(P1, t), tan(T1)) > 0);
      // 2 つ目は、円弧から出て接する点を過ぎて進む側を残す
      const k2 = keep(P2, u, dot(deriv(P2, u), tan(T2)) < 0);
      if (!k1 || !k2) continue;
      const arc: ArcEntity = { ...baseOf(e1), type: 'arc', c: C, r, a0: ccw ? g1 : g2, a1: ccw ? g2 : g1 };
      return toEdit([[e1, k1], [e2, k2]], arc);
    }
  }
  return $t`この半径では、円弧でつなげません`;
}
