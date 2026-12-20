/**
 * ポリラインのフィレット・面取り（AutoCAD の FILLET・CHAMFER のポリラインの扱い）。
 *
 * - 同じポリラインの隣り合う 2 つの直線の区間 → その角を丸める（面取りする）。間に円弧の区間が 1 つあれば、それを置き換える
 * - 開いたポリラインの最初と最後の区間 → 角を作って閉じたポリラインにする
 * - 線・ポリラインの端の区間どうし（別の図形） → 角を作り、1 本のポリラインにつなぐ（AutoCAD と同じ）
 * - ポリライン(P) → すべての角をまとめて丸める（面取りする）。直線の区間の間にある円弧は置き換える。半径 0 なら円弧を外して角に戻す
 *
 * 線どうしは edit.ts の filletLines・chamferLines（円弧・線を別の図形として足す）。円弧・円を含むフィレットは arcfillet.ts。
 */
import { filletCurves, isFilletCurve } from './arcfillet.ts';
import { filletGeneral, isCurveFilletable } from './curvefillet.ts';
import { baseOf, chamferLines, filletLines } from './edit.ts';
import type { Entity, LineEntity, PolyVertex, PolylineEntity } from './entities.ts';
import { add, bulgeToArc, cross, dist, dot, lineLineIntersect, mul, sub, type Vec2 } from './geometry.ts';
import { joinCurveCorner, sameCurveCorner, segmentEntity } from './polycurvefillet.ts';
import { $t } from '../i18n/index.ts';

const EPS = 1e-9;

/** 丸めるか面取りするか。d1 は 1 つ目（ポリラインでは前の区間）の側 */
export type CornerSpec = { k: 'fillet'; r: number } | { k: 'chamfer'; d1: number; d2: number };

/** 図形の置き換え・削除・追加 */
export interface CornerEdit {
  replace: [Entity, Entity][];
  remove: Entity[];
  add: Entity[];
}

interface Geom {
  T1: Vec2;
  T2: Vec2;
  /** T1 → T2 の区間のふくらみ（面取り・半径 0 なら 0） */
  bulge: number;
}

/** 角にできない理由（画面に出す文は reasonText で作る） */
type Reason = 'zeroLen' | 'straight' | 'short' | 'parallel' | 'diverge' | 'behind';

function reasonText(r: Reason, spec: CornerSpec): string {
  switch (r) {
    case 'zeroLen':
      return $t`角の区間の長さが 0 です`;
    case 'straight':
      return $t`線の向きがそろっているため、つなげません`;
    case 'short':
      return spec.k === 'fillet' ? $t`半径が大きすぎます（線が短すぎます）` : $t`面取りの距離が大きすぎます（線が短すぎます）`;
    case 'parallel':
      return $t`平行な線どうしはつなげません`;
    case 'diverge':
      return $t`円弧の両側の区間が近づく向きでないため、置き換えられません`;
    case 'behind':
      return $t`交点が区間の後ろ側にあるため、つなげません`;
  }
}

const isReason = (x: unknown): x is Reason => typeof x === 'string';

/** 交点 I で出会う 2 本の直線（残す側の点 k1・k2）の角の形。できないときは理由 */
function cornerGeom(I: Vec2, k1: Vec2, k2: Vec2, spec: CornerSpec): Geom | Reason {
  const L1 = dist(k1, I);
  const L2 = dist(k2, I);
  if (L1 < EPS || L2 < EPS) return 'zeroLen';
  const u1 = mul(sub(k1, I), 1 / L1);
  const u2 = mul(sub(k2, I), 1 / L2);
  const th = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))));
  if (th < 1e-9 || th > Math.PI - 1e-9) return 'straight';
  if (spec.k === 'fillet') {
    if (spec.r <= 0) return { T1: I, T2: I, bulge: 0 };
    const t = spec.r / Math.tan(th / 2);
    if (t > L1 + EPS || t > L2 + EPS) return 'short';
    // k1 から I へ進み、I から k2 へ向かう。左へ曲がるなら反時計回り（ふくらみが正）
    const dir = Math.sign(cross(mul(u1, -1), u2));
    return { T1: add(I, mul(u1, t)), T2: add(I, mul(u2, t)), bulge: dir * Math.tan((Math.PI - th) / 4) };
  }
  if (spec.d1 <= 0 && spec.d2 <= 0) return { T1: I, T2: I, bulge: 0 };
  if (spec.d1 > L1 + EPS || spec.d2 > L2 + EPS) return 'short';
  return { T1: add(I, mul(u1, spec.d1)), T2: add(I, mul(u2, spec.d2)), bulge: 0 };
}

const swapSpec = (s: CornerSpec): CornerSpec => (s.k === 'chamfer' ? { k: 'chamfer', d1: s.d2, d2: s.d1 } : s);
const vx = (p: Vec2, bulge: number): PolyVertex => ({ x: p.x, y: p.y, bulge });
const straight = (b: number): boolean => Math.abs(b) < 1e-12;

/** 長さ 0 の区間を消す（閉じたものは最後と最初が重なるときも） */
function tidy(v: PolyVertex[], closed: boolean): PolyVertex[] {
  const out: PolyVertex[] = [];
  for (const w of v) {
    if (out.length && dist(out[out.length - 1], w) < EPS) out[out.length - 1] = { ...w };
    else out.push({ ...w });
  }
  if (closed && out.length > 1 && dist(out[out.length - 1], out[0]) < EPS) out.pop();
  return out;
}

/** 頂点の並びを逆にする（ふくらみの向きも逆に） */
function reversed(v: PolyVertex[]): PolyVertex[] {
  const n = v.length;
  return v.map((_, j) => {
    const w = v[n - 1 - j];
    return { x: w.x, y: w.y, bulge: j < n - 1 ? -v[n - 2 - j].bulge : 0 };
  });
}

/** 点 p にいちばん近い区間の番号（区間 i は頂点 i → i+1） */
export function segmentIndexAt(e: PolylineEntity, p: Vec2): number {
  const v = e.vertices;
  const n = e.closed ? v.length : v.length - 1;
  let best = Infinity;
  let bi = 0;
  for (let i = 0; i < n; i++) {
    const a = v[i];
    const b = v[(i + 1) % v.length];
    let d: number;
    if (straight(a.bulge)) {
      const ab = sub(b, a);
      const dd = dot(ab, ab);
      const t = dd < EPS ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / dd));
      d = dist(p, add(a, mul(ab, t)));
    } else {
      // 円弧の区間は、弦の中点・両端・円弧の中点のいちばん近いもので測る（区間を選ぶだけなので十分）
      const m = add(mul(add(a, b), 0.5), mul({ x: -(b.y - a.y), y: b.x - a.x }, -a.bulge / 2));
      d = Math.min(dist(p, a), dist(p, b), dist(p, m));
    }
    if (d < best - 1e-12) {
      best = d;
      bi = i;
    }
  }
  return bi;
}

// ---------------------------------------------------------------------------
// 同じポリラインの中の角
// ---------------------------------------------------------------------------

interface Corner extends Geom {
  /** 前の直線の区間 i・後の直線の区間 k（k = i+1 か、間に円弧が 1 つで i+2） */
  i: number;
  k: number;
}

/** 区間 i（前）と区間 k（後）の角。gap=true なら間の円弧の区間を置き換える */
function innerCorner(v: PolyVertex[], i: number, k: number, gap: boolean, spec: CornerSpec): Corner | Reason {
  const n = v.length;
  const a0 = v[i];
  const a1 = v[(i + 1) % n];
  const b0 = v[k % n];
  const b1 = v[(k + 1) % n];
  let I: Vec2;
  if (!gap) I = a1;
  else {
    const x = lineLineIntersect(a0, a1, b0, b1);
    if (!x) return 'parallel';
    // 前の区間の先・後の区間の手前で交わる（円弧の方へ向かって近づく）ときだけ
    const da = sub(a1, a0);
    const db = sub(b1, b0);
    if (dot(sub(x, a0), da) / dot(da, da) < 1 - 1e-6 || dot(sub(x, b0), db) / dot(db, db) > 1e-6)
      return 'diverge';
    I = x;
  }
  const g = cornerGeom(I, a0, b1, spec);
  return isReason(g) ? g : { ...g, i, k };
}

/** 角を頂点の並びに入れる */
function applyCorners(v: PolyVertex[], corners: Corner[]): PolyVertex[] {
  const n = v.length;
  const repl = new Map<number, PolyVertex[]>();
  for (const c of corners) {
    const m = (c.i + 1) % n;
    if (c.k === c.i + 1) repl.set(m, [vx(c.T1, c.bulge), vx(c.T2, v[m].bulge)]);
    else {
      const m2 = (c.i + 2) % n;
      repl.set(m, [vx(c.T1, c.bulge)]);
      repl.set(m2, [vx(c.T2, v[m2].bulge)]);
    }
  }
  return v.flatMap((w, j) => repl.get(j) ?? [w]);
}

/** 同じポリラインの 2 つの区間（seg1 が先に選んだ方）の角 */
function samePolylineCorner(e: PolylineEntity, seg1: number, seg2: number, spec: CornerSpec): PolylineEntity | string {
  const v = e.vertices;
  const nV = v.length;
  const nS = e.closed ? nV : nV - 1;
  if (seg1 === seg2) return $t`同じ区間です。別の区間を選んでください`;
  if (!straight(v[seg1].bulge) || !straight(v[seg2].bulge)) return $t`円弧の区間は角にできません。直線の区間を選んでください`;
  const next = (s: number, d: number): number => (e.closed ? (s + d) % nS : s + d);
  // 後ろに続く区間を i、前の区間を k にそろえる
  for (const [i, k, sp] of [
    [seg1, seg2, spec],
    [seg2, seg1, swapSpec(spec)],
  ] as const) {
    if (next(i, 1) === k) {
      const c = innerCorner(v, i, i + 1, false, sp);
      return isReason(c) ? reasonText(c, spec) : { ...e, vertices: tidy(applyCorners(v, [c]), e.closed) };
    }
    if (next(i, 2) === k && !straight(v[next(i, 1)].bulge) && (e.closed || i + 2 < nS)) {
      const c = innerCorner(v, i, i + 2, true, sp);
      return isReason(c) ? reasonText(c, spec) : { ...e, vertices: tidy(applyCorners(v, [c]), e.closed) };
    }
  }
  // 開いたポリラインの最後と最初の区間 → 閉じる
  if (!e.closed && nS >= 2 && ((seg1 === nS - 1 && seg2 === 0) || (seg1 === 0 && seg2 === nS - 1))) {
    const sp = seg1 === nS - 1 ? spec : swapSpec(spec);
    const k1 = v[nV - 2];
    const F1 = v[nV - 1];
    const k2 = v[1];
    const F2 = v[0];
    const I = lineLineIntersect(k1, F1, k2, F2);
    if (!I) return reasonText('parallel', spec);
    if (dot(sub(I, k1), sub(F1, k1)) <= 0 || dot(sub(I, k2), sub(F2, k2)) <= 0) return reasonText('behind', spec);
    const g = cornerGeom(I, k1, k2, sp);
    if (isReason(g)) return reasonText(g, spec);
    const w = v.map((x) => ({ ...x }));
    w[nV - 1] = vx(g.T1, g.bulge);
    w[0] = vx(g.T2, v[0].bulge);
    return { ...e, closed: true, vertices: tidy(w, true) };
  }
  return $t`隣り合う区間（間に円弧の区間が 1 つまで）を選んでください`;
}

// ---------------------------------------------------------------------------
// 別の図形どうし（線・ポリラインの端の区間）→ 1 本のポリラインにつなぐ
// ---------------------------------------------------------------------------

/** 選んだ図形の、角にする直線（a → b）。ポリラインは端の区間だけ。inner は動かさない側の端（線は null） */
function endSegment(e: LineEntity | PolylineEntity, pick: Vec2): { a: Vec2; b: Vec2; poly: boolean; atStart: boolean } | string {
  if (e.type === 'line') return { a: e.p1, b: e.p2, poly: false, atStart: false };
  if (e.closed) return $t`閉じたポリラインは、ほかの図形とつなげません`;
  const v = e.vertices;
  const nS = v.length - 1;
  if (nS < 1) return $t`長さのないポリラインです`;
  const s = segmentIndexAt(e, pick);
  if (nS > 1 && s !== 0 && s !== nS - 1) return $t`ポリラインは端の区間を選んでください`;
  if (!straight(v[s].bulge)) return $t`円弧の区間は角にできません。直線の区間を選んでください`;
  return { a: v[s], b: v[s + 1], poly: nS > 1, atStart: s === 0 && nS > 1 };
}

/** 図形を、角にする端 F で終わる頂点の並びにする */
function chainTo(e: LineEntity | PolylineEntity, seg: { a: Vec2; b: Vec2; poly: boolean; atStart: boolean }, pick: Vec2, I: Vec2): PolyVertex[] | Reason {
  const verts: PolyVertex[] = e.type === 'line' ? [vx(e.p1, 0), vx(e.p2, 0)] : e.vertices.map((w) => ({ ...w }));
  if (seg.poly) {
    // 区間が 2 つ以上のポリライン: 内側の頂点は動かさず、外側の端を交点へ
    const chain = seg.atStart ? reversed(verts) : verts;
    const n = chain.length;
    if (dot(sub(I, chain[n - 2]), sub(chain[n - 1], chain[n - 2])) <= 0) return 'behind';
    return chain;
  }
  // 線・区間が 1 つのポリライン: クリックした側を残す
  const d = sub(seg.b, seg.a);
  const dd = dot(d, d);
  const tI = dot(sub(I, seg.a), d) / dd;
  const tP = dot(sub(pick, seg.a), d) / dd;
  let keepB = tP >= tI;
  if (dist(keepB ? seg.b : seg.a, I) < EPS) keepB = !keepB;
  const v2 = [vx(seg.a, 0), vx(seg.b, 0)];
  return keepB ? reversed(v2) : v2;
}

function joinCorner(e1: LineEntity | PolylineEntity, p1: Vec2, e2: LineEntity | PolylineEntity, p2: Vec2, spec: CornerSpec): CornerEdit | string {
  const s1 = endSegment(e1, p1);
  if (typeof s1 === 'string') return s1;
  const s2 = endSegment(e2, p2);
  if (typeof s2 === 'string') return s2;
  const I = lineLineIntersect(s1.a, s1.b, s2.a, s2.b);
  if (!I) return reasonText('parallel', spec);
  const A = chainTo(e1, s1, p1, I);
  if (isReason(A)) return reasonText(A, spec);
  const B = chainTo(e2, s2, p2, I);
  if (isReason(B)) return reasonText(B, spec);
  const g = cornerGeom(I, A[A.length - 2], B[B.length - 2], spec);
  if (isReason(g)) return reasonText(g, spec);
  const Bf = reversed(B);
  const verts = tidy([...A.slice(0, -1), vx(g.T1, g.bulge), vx(g.T2, Bf[0].bulge), ...Bf.slice(1)], false);
  // できるポリラインは、先に選んだポリライン（なければ後のポリライン）の ID・レイヤー・色などを引き継ぐ
  const keep = (e1.type === 'polyline' ? e1 : e2) as PolylineEntity;
  const other = keep === e1 ? e2 : e1;
  const result: PolylineEntity = { ...keep, vertices: verts, closed: false };
  return { replace: [[keep, result]], remove: [other], add: [] };
}

// ---------------------------------------------------------------------------
// 入り口
// ---------------------------------------------------------------------------

const curvy = (e: Entity): boolean => e.type === 'ellipse' || e.type === 'spline';
const round = (e: Entity): boolean => e.type === 'arc' || e.type === 'circle';

/**
 * トリムしないモード: 元の図形は変えず、つなぐ円弧（面取りの線）だけを足す。
 * ポリラインは選んだ区間を線・円弧として扱う
 */
function cornerNoTrim(e1: Entity, p1: Vec2, e2: Entity, p2: Vec2, spec: CornerSpec): CornerEdit | string {
  if (e1.id === e2.id && e1.type !== 'polyline') return $t`同じ図形です。別の図形を選んでください`;
  if (e1.type === 'polyline' && e1.id === e2.id && segmentIndexAt(e1, p1) === segmentIndexAt(e1, p2))
    return $t`同じ区間です。別の区間を選んでください`;
  const asCurve = (e: Entity, p: Vec2): Entity => (e.type === 'polyline' ? segmentEntity(e, segmentIndexAt(e, p)) : e);
  const a = asCurve(e1, p1);
  const b = asCurve(e2, p2);
  let extra: Entity[] = [];
  if (spec.k === 'chamfer') {
    if (a.type !== 'line' || b.type !== 'line')
      return round(a) || round(b) || curvy(a) || curvy(b) ? $t`面取りできるのは線・ポリラインです` : $t`円弧の区間は角にできません。直線の区間を選んでください`;
    const r = chamferLines(a, p1, b, p2, spec.d1, spec.d2);
    if (typeof r === 'string') return r;
    if (r.extra) extra = [r.extra];
  } else if (curvy(a) || curvy(b)) {
    if (!isCurveFilletable(a) || !isCurveFilletable(b)) return $t`フィレットできるのは線・円弧・円・楕円・スプライン・ポリラインです`;
    const r = filletGeneral(a, p1, b, p2, spec.r);
    if (typeof r === 'string') return r;
    extra = r.add;
  } else if (a.type === 'line' && b.type === 'line') {
    const r = filletLines(a, p1, b, p2, spec.r);
    if (typeof r === 'string') return r;
    if (r.extra) extra = [r.extra];
  } else {
    if (!isFilletCurve(a) || !isFilletCurve(b)) return $t`フィレットできるのは線・円弧・円・楕円・スプライン・ポリラインです`;
    const r = filletCurves(a, p1, b, p2, spec.r);
    if (typeof r === 'string') return r;
    extra = r.add;
  }
  if (!extra.length) return $t`トリムしないモードでは、半径 0 のフィレット・距離 0 の面取りは何も変わりません`;
  return { replace: [], remove: [], add: extra };
}

/** 2 つ選んだ図形の角。noTrim なら元の図形は変えず、つなぐ円弧（面取りの線）だけを足す */
export function cornerAny(e1: Entity, p1: Vec2, e2: Entity, p2: Vec2, spec: CornerSpec, noTrim = false): CornerEdit | string {
  if (noTrim) return cornerNoTrim(e1, p1, e2, p2, spec);
  if (curvy(e1) || curvy(e2)) {
    if (spec.k !== 'fillet') return $t`面取りできるのは線・ポリラインです`;
    if (e1.type === 'polyline' || e2.type === 'polyline') return $t`ポリラインと楕円・スプラインはつなげません`;
    if (!isCurveFilletable(e1) || !isCurveFilletable(e2)) return $t`フィレットできるのは線・円弧・円・楕円・スプライン・ポリラインです`;
    return filletGeneral(e1, p1, e2, p2, spec.r);
  }
  // ポリラインの円弧の区間を選んだか
  const arcSeg = (e: Entity, p: Vec2): boolean => e.type === 'polyline' && !straight(e.vertices[segmentIndexAt(e, p)]?.bulge ?? 0);
  if (round(e1) || round(e2) || arcSeg(e1, p1) || arcSeg(e2, p2)) {
    // 円弧・円は、フィレットだけ（AutoCAD と同じく面取りはできない）
    if (spec.k !== 'fillet')
      return round(e1) || round(e2) ? $t`面取りできるのは線・ポリラインです` : $t`円弧の区間は角にできません。直線の区間を選んでください`;
    if (e1.type === 'polyline' && e1.id === e2.id) {
      const s1 = segmentIndexAt(e1, p1);
      const s2 = segmentIndexAt(e1, p2);
      const nS = e1.closed ? e1.vertices.length : e1.vertices.length - 1;
      const next = (s: number): number => (e1.closed ? (s + 1) % nS : s + 1);
      if (s1 === s2) return $t`同じ区間です。別の区間を選んでください`;
      let r: PolylineEntity | string;
      if (next(s1) === s2) r = sameCurveCorner(e1, s1, p1, p2, spec.r);
      else if (next(s2) === s1) r = sameCurveCorner(e1, s2, p2, p1, spec.r);
      else return $t`円弧の区間を含む角は、隣り合う区間を選んでください`;
      return typeof r === 'string' ? r : { replace: [[e1, r]], remove: [], add: [] };
    }
    if (e1.type === 'polyline' || e2.type === 'polyline') return joinCurveCorner(e1, p1, e2, p2, spec.r, segmentIndexAt);
    if (!isFilletCurve(e1) || !isFilletCurve(e2)) return $t`フィレットできるのは線・円弧・円・楕円・スプライン・ポリラインです`;
    return filletCurves(e1, p1, e2, p2, spec.r);
  }
  const ok = (e: Entity): e is LineEntity | PolylineEntity => e.type === 'line' || e.type === 'polyline';
  if (!ok(e1) || !ok(e2)) return spec.k === 'fillet' ? $t`フィレットできるのは線・円弧・円・楕円・スプライン・ポリラインです` : $t`面取りできるのは線・ポリラインです`;
  if (e1.type === 'line' && e2.type === 'line') {
    if (e1.id === e2.id) return $t`同じ線です。別の線を選んでください`;
    const r = spec.k === 'fillet' ? filletLines(e1, p1, e2, p2, spec.r) : chamferLines(e1, p1, e2, p2, spec.d1, spec.d2);
    if (typeof r === 'string') return r;
    const out: CornerEdit = { replace: [], remove: [], add: [] };
    if (r.a) out.replace.push([e1, r.a]);
    else out.remove.push(e1);
    if (r.b) out.replace.push([e2, r.b]);
    else out.remove.push(e2);
    if (r.extra) out.add.push(r.extra);
    return out;
  }
  if (e1.type === 'polyline' && e1.id === e2.id) {
    const r = samePolylineCorner(e1, segmentIndexAt(e1, p1), segmentIndexAt(e1, p2), spec);
    return typeof r === 'string' ? r : { replace: [[e1, r]], remove: [], add: [] };
  }
  return joinCorner(e1, p1, e2, p2, spec);
}

export interface PolylineAllResult {
  result: PolylineEntity;
  /** 丸めた（面取りした）角の数 */
  done: number;
  /** 区間が短くてできなかった角の数 */
  short: number;
  /** 角ごとのつなぐ円弧・面取りの線（トリムしないモードで足すもの） */
  pieces: Entity[];
}

/** ポリライン(P): すべての角をまとめて丸める（面取りする） */
export function cornerPolylineAll(e: PolylineEntity, spec: CornerSpec): PolylineAllResult | string {
  const v = tidy(e.vertices, e.closed);
  const nV = v.length;
  const nS = e.closed ? nV : nV - 1;
  if (nS < 2) return $t`角のないポリラインです`;
  const zero = spec.k === 'fillet' ? spec.r <= 0 : spec.d1 <= 0 && spec.d2 <= 0;
  const corners: Corner[] = [];
  // 直線の区間ごとに、ほかの角で決まった新しい始まり（start）と終わり（end）。
  // 元の端までの長さは cornerGeom で調べるので、ここではほかの角と重ならないかだけを見る
  const start = new Map<number, Vec2>();
  const end = new Map<number, Vec2>();
  let short = 0;
  const dirOf = (s: number): Vec2 => sub(v[(s + 1) % nV], v[s]);
  const afterStart = (s: number, p: Vec2): boolean => !start.has(s) || dot(sub(p, start.get(s)!), dirOf(s)) >= -EPS;
  const beforeEnd = (s: number, p: Vec2): boolean => !end.has(s) || dot(sub(end.get(s)!, p), dirOf(s)) >= -EPS;
  for (let i = 0; i < nS; i++) {
    if (!straight(v[i].bulge)) continue;
    const j = e.closed ? (i + 1) % nS : i + 1;
    if (j >= nS || j === i) continue;
    let c: Corner | Reason;
    let k: number;
    if (straight(v[j].bulge)) {
      if (zero) continue; // 半径 0・距離 0 の角はそのまま
      k = j;
      c = innerCorner(v, i, i + 1, false, spec);
    } else {
      const j2 = e.closed ? (i + 2) % nS : i + 2;
      if (j2 >= nS || j2 === i || !straight(v[j2].bulge)) continue;
      k = j2;
      c = innerCorner(v, i, i + 2, true, spec);
    }
    if (isReason(c)) {
      // 区間が短いものだけ数える（向きがそろった区間・近づかない向きの円弧は、もともと角ではない）
      if (c === 'short') short++;
      continue;
    }
    // ほかの角ですでに使った所と重ならないか
    if (!afterStart(i, c.T1) || !beforeEnd(k, c.T2)) {
      short++;
      continue;
    }
    end.set(i, c.T1);
    start.set(k, c.T2);
    corners.push(c);
  }
  if (!corners.length) {
    if (short) return spec.k === 'fillet' ? $t`区間が短すぎて、丸められる角がありません` : $t`区間が短すぎて、面取りできる角がありません`;
    return spec.k === 'fillet' ? $t`丸められる角がありません` : $t`面取りできる角がありません`;
  }
  const pieces: Entity[] = [];
  for (const c of corners) {
    if (!straight(c.bulge)) {
      const { arc } = bulgeToArc(c.T1, c.T2, c.bulge);
      pieces.push({ ...baseOf(e), type: 'arc', c: arc.c, r: arc.r, a0: arc.a0, a1: arc.a1 });
    } else if (dist(c.T1, c.T2) > EPS) pieces.push({ ...baseOf(e), type: 'line', p1: { x: c.T1.x, y: c.T1.y }, p2: { x: c.T2.x, y: c.T2.y } });
  }
  return { result: { ...e, vertices: tidy(applyCorners(v, corners), e.closed) }, done: corners.length, short, pieces };
}
