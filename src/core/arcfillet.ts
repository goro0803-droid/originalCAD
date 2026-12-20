/**
 * 円弧・円のフィレット（AutoCAD の FILLET の、線と円弧・円弧どうし・円を含む場合）。
 *
 * - フィレットの円の中心は、2 つの図形をそれぞれ半径ぶんずらした線・円の交点。
 *   ずらす向きは、もう一方をクリックした点がある側（線の左右・円の内外）
 * - 候補が 2 つあるときは、接する点がクリックした点に近いほう（クリックした点は、どの角を丸めるかを決める）
 * - つなぐ円弧は 2 つの接する点の間の短いほう（角に収まるほう）。線・円弧は、その円弧へなめらかにつながる側を残して
 *   接する点まで切り取る・延ばす。円はそのまま（AutoCAD と同じ）
 * - 半径 0 なら、2 つの図形の交点（クリックした点に近いほう）まで切り取る・延ばす
 *
 * 線どうしは edit.ts の filletLines。ポリラインは polyfillet.ts。
 */
import { baseOf } from './edit.ts';
import type { ArcEntity, CircleEntity, Entity, LineEntity } from './entities.ts';
import {
  add,
  angleOf,
  circleCircleIntersect,
  cross,
  dist,
  dot,
  lineLineIntersect,
  mul,
  normAngle,
  normalize,
  perp,
  segCircleIntersect,
  sub,
  sweepAngle,
  TAU,
  type Vec2,
} from './geometry.ts';
import type { CornerEdit } from './polyfillet.ts';
import { $t } from '../i18n/index.ts';

const EPS = 1e-9;

export type FilletCurve = LineEntity | ArcEntity | CircleEntity;

export const isFilletCurve = (e: Entity): e is FilletCurve => e.type === 'line' || e.type === 'arc' || e.type === 'circle';

/** 半径ぶんずらした線・円。sgn は円で、接する点が中心から見て外向き（1）か内向き（-1）か */
type Offset = { k: 'line'; a: Vec2; b: Vec2 } | { k: 'circle'; c: Vec2; r: number; sgn: number };

/** 線は左（1）・右（-1）、円は外（1）・内（-1） */
function sideOf(e: FilletCurve, p: Vec2): number {
  if (e.type === 'line') return cross(sub(e.p2, e.p1), sub(p, e.p1)) >= 0 ? 1 : -1;
  return dist(p, e.c) >= e.r ? 1 : -1;
}

/** 図形を半径 r ずらしたもの。first にクリックした側のものを置き、ほかの側も続けて返す */
function offsets(e: FilletCurve, side: number, r: number): Offset[][] {
  if (e.type === 'line') {
    const n = normalize(perp(sub(e.p2, e.p1)));
    const at = (s: number): Offset => ({ k: 'line', a: add(e.p1, mul(n, s * r)), b: add(e.p2, mul(n, s * r)) });
    return [[at(side)], [at(-side)]];
  }
  const out: Offset = { k: 'circle', c: e.c, r: e.r + r, sgn: 1 };
  const ins: Offset[] = [];
  if (e.r - r > EPS) ins.push({ k: 'circle', c: e.c, r: e.r - r, sgn: 1 });
  // 円がフィレットの円の中に入る（円より大きい半径で内側から包む）
  if (r - e.r > EPS) ins.push({ k: 'circle', c: e.c, r: r - e.r, sgn: -1 });
  return side > 0 ? [[out], ins] : [ins, [out]];
}

function intersect(a: Offset, b: Offset): Vec2[] {
  if (a.k === 'line' && b.k === 'line') {
    const p = lineLineIntersect(a.a, a.b, b.a, b.b);
    return p ? [p] : [];
  }
  if (a.k === 'line' && b.k === 'circle') return segCircleIntersect(a.a, a.b, b.c, b.r, false);
  if (a.k === 'circle' && b.k === 'line') return segCircleIntersect(b.a, b.b, a.c, a.r, false);
  if (a.k === 'circle' && b.k === 'circle') return circleCircleIntersect(a.c, a.r, b.c, b.r);
  return [];
}

/** 中心 C のフィレットの円が図形 e に接する点 */
function tangentPoint(e: FilletCurve, o: Offset, C: Vec2): Vec2 | null {
  if (e.type === 'line') {
    const d = sub(e.p2, e.p1);
    return add(e.p1, mul(d, dot(sub(C, e.p1), d) / dot(d, d)));
  }
  const L = dist(C, e.c);
  if (L < EPS) return null;
  const sgn = o.k === 'circle' ? o.sgn : 1;
  return add(e.c, mul(sub(C, e.c), (sgn * e.r) / L));
}

/** 切り取った・延ばした形と、接する点から先へ進む向き（残す部分から離れる向き。円は null） */
interface Trimmed {
  e: FilletCurve | null;
  out: Vec2 | null;
}

/** 0 に近い角度の差を 0 に、一周に近いものも 0 にそろえる */
const angOff = (a: number, from: number): number => {
  const s = normAngle(a - from);
  return TAU - s < 1e-9 ? 0 : s;
};

/** クリックした側を残して、点 T まで切り取る・延ばす */
function trimTo(e: FilletCurve, T: Vec2, pick: Vec2): Trimmed {
  if (e.type === 'circle') return { e, out: null };
  if (e.type === 'line') {
    const d = sub(e.p2, e.p1);
    const tT = dot(sub(T, e.p1), d);
    const tP = dot(sub(pick, e.p1), d);
    let keepEnd = tP >= tT;
    const k = keepEnd ? e.p2 : e.p1;
    // 残す端がちょうど T なら、もう一方の端を残す
    if (dist(k, T) < EPS) keepEnd = !keepEnd;
    const kept = keepEnd ? e.p2 : e.p1;
    const out = normalize(sub(T, kept));
    if (dist(kept, T) < EPS) return { e: null, out };
    return { e: keepEnd ? { ...e, p1: T, p2: e.p2 } : { ...e, p1: e.p1, p2: T }, out };
  }
  // 円弧（a0 から a1 へ反時計回り）
  const aT = angleOf(e.c, T);
  const S = sweepAngle(e.a0, e.a1);
  const s = angOff(aT, e.a0);
  const ccw = normalize(perp(sub(T, e.c)));
  const cw = mul(ccw, -1);
  let endAtT: boolean;
  if (s <= S + 1e-9) {
    // T が円弧の上: クリックした側を残す
    endAtT = angOff(angleOf(e.c, pick), e.a0) <= s;
  } else {
    // T が円弧の外: 近いほうの端を延ばす
    endAtT = normAngle(aT - e.a1) <= normAngle(e.a0 - aT);
  }
  if (endAtT) {
    // a0 → T を残す（T で終わる。先へは反時計回り）
    const sw = s <= S + 1e-9 ? s : S + normAngle(aT - e.a1);
    return { e: sw < 1e-9 ? null : { ...e, a1: aT }, out: ccw };
  }
  // T → a1 を残す（T で始まる。先へは時計回り）
  const sw = s <= S + 1e-9 ? S - s : S + normAngle(e.a0 - aT);
  return { e: sw < 1e-9 ? null : { ...e, a0: aT }, out: cw };
}

/**
 * 点 T まで切り取る・延ばす。out は T から先へ進む向き（残す部分はその逆側）。
 * 線がそっくり T の先にあって残す部分がないときは null
 */
function trimToward(e: FilletCurve, T: Vec2, out: Vec2): Trimmed | null {
  if (e.type === 'circle') return { e, out: null };
  if (e.type === 'line') {
    const keepP1 = dot(sub(e.p2, e.p1), out) > 0;
    const kept = keepP1 ? e.p1 : e.p2;
    if (dist(kept, T) < EPS) return { e: null, out };
    if (dot(sub(kept, T), out) > EPS) return null;
    return { e: keepP1 ? { ...e, p1: e.p1, p2: T } : { ...e, p1: T, p2: e.p2 }, out };
  }
  const aT = angleOf(e.c, T);
  // 先へ進む向きが反時計回りなら、T で終わる（a0 → T を残す）
  if (dot(perp(sub(T, e.c)), out) > 0) return { e: angOff(aT, e.a0) < 1e-9 ? null : { ...e, a1: aT }, out };
  return { e: angOff(e.a1, aT) < 1e-9 ? null : { ...e, a0: aT }, out };
}

function toEdit(e1: FilletCurve, t1: Trimmed, e2: FilletCurve, t2: Trimmed, extra: Entity | null): CornerEdit {
  const out: CornerEdit = { replace: [], remove: [], add: [] };
  for (const [e, t] of [
    [e1, t1],
    [e2, t2],
  ] as const) {
    if (!t.e) out.remove.push(e);
    else if (t.e !== e) out.replace.push([e, t.e]);
  }
  if (extra) out.add.push(extra);
  return out;
}

/** 半径 0: 2 つの図形の交点まで切り取る・延ばす */
function joinAtIntersection(e1: FilletCurve, p1: Vec2, e2: FilletCurve, p2: Vec2): CornerEdit | string {
  if (e1.type === 'circle' && e2.type === 'circle') return $t`円どうしは半径 0 ではつなげません`;
  const asOffset = (e: FilletCurve): Offset => (e.type === 'line' ? { k: 'line', a: e.p1, b: e.p2 } : { k: 'circle', c: e.c, r: e.r, sgn: 1 });
  const xs = intersect(asOffset(e1), asOffset(e2));
  if (!xs.length) return $t`交わらないため、半径 0 ではつなげません`;
  const T = xs.reduce((a, b) => (dist(a, p1) + dist(a, p2) <= dist(b, p1) + dist(b, p2) ? a : b));
  return toEdit(e1, trimTo(e1, T, p1), e2, trimTo(e2, T, p2), null);
}

/**
 * 線・円弧・円の 2 つを半径 r の円弧でつなぐ（どちらかは円弧か円）。
 * p1・p2 はクリックした点（残す側と、フィレットの向きを決める）
 */
export function filletCurves(e1: FilletCurve, p1: Vec2, e2: FilletCurve, p2: Vec2, r: number): CornerEdit | string {
  if (e1.id === e2.id) return $t`同じ図形です。別の図形を選んでください`;
  if (r <= 0) return joinAtIntersection(e1, p1, e2, p2);
  // まずクリックした側どうし、なければほかの組み合わせ
  const o1 = offsets(e1, sideOf(e1, p2), r);
  const o2 = offsets(e2, sideOf(e2, p1), r);
  const tries: [Offset[], Offset[]][] = [
    [o1[0], o2[0]],
    [o1[0], o2[1]],
    [o1[1], o2[0]],
    [o1[1], o2[1]],
  ];
  for (const [a, b] of tries) {
    // クリックした点に近い順に試し、切り取りの向きが合うもの（線が角の向こう側にないもの）を使う
    const cands: { C: Vec2; T1: Vec2; T2: Vec2; score: number }[] = [];
    for (const oa of a)
      for (const ob of b)
        for (const C of intersect(oa, ob)) {
          const T1 = tangentPoint(e1, oa, C);
          const T2 = tangentPoint(e2, ob, C);
          if (T1 && T2) cands.push({ C, T1, T2, score: dist(T1, p1) + dist(T2, p2) });
        }
    cands.sort((x, y) => x.score - y.score);
    for (const { C, T1, T2 } of cands) {
      if (dist(T1, T2) < EPS) {
        // もう接している: 接する点まで切り取るだけ
        return toEdit(e1, trimTo(e1, T1, p1), e2, trimTo(e2, T2, p2), null);
      }
      // つなぐ円弧は、2 つの接する点の間の短いほう（角に収まるほう）。
      // 図形は、その円弧へなめらかにつながる側を残す
      const g1 = angleOf(C, T1);
      const g2 = angleOf(C, T2);
      const ccw = sweepAngle(g1, g2) <= Math.PI;
      const tan = (T: Vec2): Vec2 => mul(normalize(perp(sub(T, C))), ccw ? 1 : -1);
      // 1 つ目は接する点を過ぎて円弧へ進む。2 つ目は円弧から来て接する点を過ぎて進むので、その逆が「先」
      const t1 = trimToward(e1, T1, tan(T1));
      const t2 = trimToward(e2, T2, mul(tan(T2), -1));
      if (!t1 || !t2) continue;
      const arc: ArcEntity = { ...baseOf(e1), type: 'arc', c: C, r, a0: ccw ? g1 : g2, a1: ccw ? g2 : g1 };
      return toEdit(e1, t1, e2, t2, arc);
    }
  }
  return $t`この半径では、円弧でつなげません`;
}
