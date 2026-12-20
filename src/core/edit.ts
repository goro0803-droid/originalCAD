/**
 * 0.8.0 で足した編集・測定の計算（画面に関係しない部分）。
 * トリム・延長・フィレット・面取り・分解・面積・長さ・正多角形。
 */
import type { CadDocument } from './document.ts';
import {
  BYBLOCK,
  cloneEntity,
  LW_BYBLOCK,
  newId,
  type ArcEntity,
  type Entity,
  type EntityBase,
  type LineEntity,
  type PolylineEntity,
} from './entities.ts';
import {
  add,
  angleInSweep,
  angleOf,
  bulgeToArc,
  circleCircleIntersect,
  cross,
  dist,
  dot,
  IDENTITY,
  insertMatrix,
  isUniform,
  lineLineIntersect,
  mul,
  normalize,
  normAngle,
  polar,
  segCircleIntersect,
  sub,
  sweepAngle,
  TAU,
  type Mat,
  type Vec2,
} from './geometry.ts';
import { blockEntities } from './attdef.ts';
import { transformEntity } from './transform.ts';
import { $t } from '../i18n/index.ts';

const TOL = 1e-9;

/** 図形の共通部分（種類ごとの形を除く）を、新しい ID で写す */
export function baseOf(e: Entity): EntityBase {
  const b: EntityBase = { id: newId(), layer: e.layer, color: e.color, lineType: e.lineType, lineTypeScale: e.lineTypeScale };
  if (e.trueColor !== undefined) b.trueColor = e.trueColor;
  if (e.lineWeight !== undefined) b.lineWeight = e.lineWeight;
  if (e.plotStyle !== undefined) b.plotStyle = e.plotStyle;
  if (e.paperSpace) b.paperSpace = true;
  if (e.layout !== undefined) b.layout = e.layout;
  return b;
}

// ---------------------------------------------------------------------------
// 境界（トリム・延長で使う線分と円弧）
// ---------------------------------------------------------------------------

type Prim = { k: 'seg'; a: Vec2; b: Vec2 } | { k: 'arc'; c: Vec2; r: number; a0?: number; a1?: number };

function polyPrims(e: PolylineEntity): Prim[] {
  const v = e.vertices;
  const out: Prim[] = [];
  const n = e.closed ? v.length : v.length - 1;
  for (let i = 0; i < n; i++) {
    const a = v[i];
    const b = v[(i + 1) % v.length];
    if (dist(a, b) < 1e-12) continue;
    if (Math.abs(a.bulge) < 1e-12) out.push({ k: 'seg', a, b });
    else {
      const { arc } = bulgeToArc(a, b, a.bulge);
      out.push({ k: 'arc', c: arc.c, r: arc.r, a0: arc.a0, a1: arc.a1 });
    }
  }
  return out;
}

function primsOf(e: Entity): Prim[] {
  switch (e.type) {
    case 'line':
      return [{ k: 'seg', a: e.p1, b: e.p2 }];
    case 'circle':
      return [{ k: 'arc', c: e.c, r: e.r }];
    case 'arc':
      return [{ k: 'arc', c: e.c, r: e.r, a0: e.a0, a1: e.a1 }];
    case 'polyline':
      return polyPrims(e);
    default:
      return [];
  }
}

const onPrimArc = (p: Extract<Prim, { k: 'arc' }>, q: Vec2): boolean =>
  p.a0 === undefined || angleInSweep(angleOf(p.c, q), p.a0, p.a1!);

/** 直線 p1→p2（両側に無限）と境界の交点の位置（p1 で 0、p2 で 1） */
function lineParams(p1: Vec2, p2: Vec2, pr: Prim): number[] {
  const d = sub(p2, p1);
  const dd = dot(d, d);
  if (pr.k === 'seg') {
    const s = sub(pr.b, pr.a);
    const den = cross(d, s);
    if (Math.abs(den) < 1e-12 * Math.sqrt(dd * dot(s, s))) return [];
    const w = sub(pr.a, p1);
    const t = cross(w, s) / den;
    const u = cross(w, d) / den;
    return u >= -TOL && u <= 1 + TOL ? [t] : [];
  }
  return segCircleIntersect(p1, p2, pr.c, pr.r, false)
    .filter((q) => onPrimArc(pr, q))
    .map((q) => dot(sub(q, p1), d) / dd);
}

/** 円（中心 c・半径 r）と境界の交点の角度 */
function circleAngles(c: Vec2, r: number, pr: Prim): number[] {
  const pts = pr.k === 'seg' ? segCircleIntersect(pr.a, pr.b, c, r, true) : circleCircleIntersect(c, r, pr.c, pr.r).filter((q) => onPrimArc(pr, q));
  return pts.map((q) => angleOf(c, q));
}

function edgePrims(edges: Iterable<Entity>, self: Entity): Prim[] {
  const out: Prim[] = [];
  for (const e of edges) if (e.id !== self.id) out.push(...primsOf(e));
  return out;
}

/**
 * トリム（AutoCAD のクイックモードと同じく、ほかの図形すべてを境界にする）。
 * pick を含む部分を、両隣の交点まで切り取る。結果は残る図形（1つ目は元の ID）。文字列はできない理由。
 * extra は、ほかに求めた交点（楕円・スプラインとの交点。線は直線の上、円弧は円の上の点）
 */
export function trimEntity(e: Entity, pick: Vec2, edges: Iterable<Entity>, extra: Vec2[] = []): Entity[] | string {
  const prims = edgePrims(edges, e);
  if (e.type === 'line') {
    const d = sub(e.p2, e.p1);
    const tp = dot(sub(pick, e.p1), d) / dot(d, d);
    const ts = [...prims.flatMap((p) => lineParams(e.p1, e.p2, p)), ...extra.map((q) => dot(sub(q, e.p1), d) / dot(d, d))].filter(
      (t) => t > TOL && t < 1 - TOL,
    );
    const lo = Math.max(-Infinity, ...ts.filter((t) => t < tp));
    const hi = Math.min(Infinity, ...ts.filter((t) => t > tp));
    if (lo === -Infinity && hi === Infinity) return $t`切り取りの境界になる図形と交わっていません`;
    const at = (t: number): Vec2 => add(e.p1, mul(d, t));
    const out: LineEntity[] = [];
    if (lo > -Infinity) out.push({ ...e, p2: at(lo) });
    if (hi < Infinity) out.push({ ...e, ...(out.length ? { id: newId() } : {}), p1: at(hi) });
    return out;
  }
  if (e.type === 'arc') {
    const S = sweepAngle(e.a0, e.a1);
    const sp = normAngle(angleOf(e.c, pick) - e.a0);
    const ss = [...prims.flatMap((p) => circleAngles(e.c, e.r, p)), ...extra.map((q) => angleOf(e.c, q))]
      .map((a) => normAngle(a - e.a0))
      .filter((s) => s > TOL && s < S - TOL);
    const lo = Math.max(-Infinity, ...ss.filter((s) => s < sp));
    const hi = Math.min(Infinity, ...ss.filter((s) => s > sp));
    if (lo === -Infinity && hi === Infinity) return $t`切り取りの境界になる図形と交わっていません`;
    const out: ArcEntity[] = [];
    if (lo > -Infinity) out.push({ ...e, a1: e.a0 + lo });
    if (hi < Infinity) out.push({ ...e, ...(out.length ? { id: newId() } : {}), a0: e.a0 + hi });
    return out;
  }
  if (e.type === 'circle') {
    const ap = angleOf(e.c, pick);
    const ss = [...prims.flatMap((p) => circleAngles(e.c, e.r, p)), ...extra.map((q) => angleOf(e.c, q))].map((a) => normAngle(a - ap));
    const uniq = ss.filter((s, i) => ss.findIndex((o) => Math.abs(o - s) < 1e-9) === i);
    if (uniq.length < 2) return $t`円を切り取るには、2か所以上で交わる図形が必要です`;
    const hi = Math.min(...uniq);
    const lo = Math.max(...uniq);
    const arc: ArcEntity = { ...baseOf(e), id: e.id, type: 'arc', c: e.c, r: e.r, a0: normAngle(ap + hi), a1: normAngle(ap + lo) };
    return [arc];
  }
  return $t`トリムできるのは線・円弧・円・ポリライン・楕円・スプラインです`;
}

/** 延長: 線の pick に近い方の端を、いちばん近い境界まで伸ばす */
export function extendEntity(e: Entity, pick: Vec2, edges: Iterable<Entity>, extra: Vec2[] = []): Entity | string {
  const prims = edgePrims(edges, e);
  if (e.type === 'line') {
    const atEnd = dist(pick, e.p2) <= dist(pick, e.p1);
    const d = sub(e.p2, e.p1);
    const ts = [...prims.flatMap((p) => lineParams(e.p1, e.p2, p)), ...extra.map((q) => dot(sub(q, e.p1), d) / dot(d, d))];
    const at = (t: number): Vec2 => add(e.p1, mul(d, t));
    if (atEnd) {
      const t = Math.min(Infinity, ...ts.filter((t) => t > 1 + TOL));
      return t < Infinity ? { ...e, p2: at(t) } : $t`延長先の境界になる図形がありません`;
    }
    const t = Math.max(-Infinity, ...ts.filter((t) => t < -TOL));
    return t > -Infinity ? { ...e, p1: at(t) } : $t`延長先の境界になる図形がありません`;
  }
  if (e.type === 'arc') {
    const S = sweepAngle(e.a0, e.a1);
    const atEnd = dist(pick, polar(e.c, e.r, e.a1)) <= dist(pick, polar(e.c, e.r, e.a0));
    const ss = [...prims.flatMap((p) => circleAngles(e.c, e.r, p)), ...extra.map((q) => angleOf(e.c, q))];
    if (atEnd) {
      const xs = ss.map((a) => normAngle(a - e.a1)).filter((s) => s > TOL && s < TAU - S - TOL);
      return xs.length ? { ...e, a1: e.a1 + Math.min(...xs) } : $t`延長先の境界になる図形がありません`;
    }
    const xs = ss.map((a) => normAngle(e.a0 - a)).filter((s) => s > TOL && s < TAU - S - TOL);
    return xs.length ? { ...e, a0: e.a0 - Math.min(...xs) } : $t`延長先の境界になる図形がありません`;
  }
  return $t`延長できるのは線・円弧・ポリライン・楕円・スプラインです`;
}

// ---------------------------------------------------------------------------
// フィレット・面取り（2本の線）
// ---------------------------------------------------------------------------

interface Corner {
  I: Vec2;
  k1: Vec2;
  k2: Vec2;
  u1: Vec2;
  u2: Vec2;
}

/** 2本の線の交点と、クリックした側に残す端 */
function corner(l1: LineEntity, pick1: Vec2, l2: LineEntity, pick2: Vec2): Corner | string {
  const I = lineLineIntersect(l1.p1, l1.p2, l2.p1, l2.p2);
  if (!I) return $t`平行な線どうしはつなげません`;
  const keep = (l: LineEntity, pick: Vec2): Vec2 => {
    const d = sub(l.p2, l.p1);
    const dd = dot(d, d);
    const tI = dot(sub(I, l.p1), d) / dd;
    const tP = dot(sub(pick, l.p1), d) / dd;
    const k = tP >= tI ? l.p2 : l.p1;
    // 残す端がちょうど交点なら、もう一方の端
    return dist(k, I) < 1e-9 ? (k === l.p2 ? l.p1 : l.p2) : k;
  };
  const k1 = keep(l1, pick1);
  const k2 = keep(l2, pick2);
  return { I, k1, k2, u1: normalize(sub(k1, I)), u2: normalize(sub(k2, I)) };
}

export interface CornerResult {
  /** 1本目・2本目の線の新しい形（null は長さが 0 になって消える） */
  a: LineEntity | null;
  b: LineEntity | null;
  /** 間に足す円弧・線 */
  extra: Entity | null;
}

const lineOrNull = (l: LineEntity, p1: Vec2, p2: Vec2): LineEntity | null => (dist(p1, p2) < 1e-9 ? null : { ...l, p1, p2 });

/** フィレット（半径 0 なら角にする） */
export function filletLines(l1: LineEntity, pick1: Vec2, l2: LineEntity, pick2: Vec2, r: number): CornerResult | string {
  const k = corner(l1, pick1, l2, pick2);
  if (typeof k === 'string') return k;
  if (r <= 0) return { a: lineOrNull(l1, k.k1, k.I), b: lineOrNull(l2, k.k2, k.I), extra: null };
  const th = Math.acos(Math.max(-1, Math.min(1, dot(k.u1, k.u2))));
  if (th < 1e-9 || th > Math.PI - 1e-9) return $t`線の向きがそろっているため、つなげません`;
  const t = r / Math.tan(th / 2);
  if (t > dist(k.k1, k.I) + 1e-9 || t > dist(k.k2, k.I) + 1e-9) return $t`半径が大きすぎます（線が短すぎます）`;
  const T1 = add(k.I, mul(k.u1, t));
  const T2 = add(k.I, mul(k.u2, t));
  const C = add(k.I, mul(normalize(add(k.u1, k.u2)), r / Math.sin(th / 2)));
  let a0 = angleOf(C, T1);
  let a1 = angleOf(C, T2);
  if (sweepAngle(a0, a1) > Math.PI) [a0, a1] = [a1, a0];
  const arc: ArcEntity = { ...baseOf(l1), type: 'arc', c: C, r, a0, a1 };
  return { a: lineOrNull(l1, k.k1, T1), b: lineOrNull(l2, k.k2, T2), extra: arc };
}

/** 面取り（交点から d1・d2 の位置を線で結ぶ） */
export function chamferLines(l1: LineEntity, pick1: Vec2, l2: LineEntity, pick2: Vec2, d1: number, d2: number): CornerResult | string {
  const k = corner(l1, pick1, l2, pick2);
  if (typeof k === 'string') return k;
  if (d1 <= 0 && d2 <= 0) return { a: lineOrNull(l1, k.k1, k.I), b: lineOrNull(l2, k.k2, k.I), extra: null };
  if (d1 > dist(k.k1, k.I) + 1e-9 || d2 > dist(k.k2, k.I) + 1e-9) return $t`面取りの距離が大きすぎます（線が短すぎます）`;
  const P1 = add(k.I, mul(k.u1, d1));
  const P2 = add(k.I, mul(k.u2, d2));
  const extra: LineEntity = { ...baseOf(l1), type: 'line', p1: P1, p2: P2 };
  return { a: lineOrNull(l1, k.k1, P1), b: lineOrNull(l2, k.k2, P2), extra };
}

// ---------------------------------------------------------------------------
// 分解
// ---------------------------------------------------------------------------

/** ブロックの中の ByBlock・レイヤー 0 を、ブロック参照のものに置き換える（見た目が変わらないように） */
export function inheritFromInsert(t: Entity, from: Entity): Entity {
  if (t.layer === '0') t.layer = from.layer;
  if (t.color === BYBLOCK) {
    t.color = from.color;
    if (from.trueColor !== undefined) t.trueColor = from.trueColor;
    else delete t.trueColor;
  }
  if (t.lineType.toUpperCase() === 'BYBLOCK') t.lineType = from.lineType;
  if (t.lineWeight === LW_BYBLOCK) {
    if (from.lineWeight === undefined) delete t.lineWeight;
    else t.lineWeight = from.lineWeight;
  }
  if (t.plotStyle?.toUpperCase() === 'BYBLOCK') {
    if (from.plotStyle === undefined) delete t.plotStyle;
    else t.plotStyle = from.plotStyle;
  }
  if (from.paperSpace) {
    t.paperSpace = true;
    if (from.layout !== undefined) t.layout = from.layout;
  } else {
    delete t.paperSpace;
    delete t.layout;
  }
  delete t.jwwSource;
  return t;
}

function explodeBlock(from: Entity, name: string, mats: Mat[], doc: CadDocument): Entity[] | string {
  const blk = doc.getBlock(name);
  if (!blk) return $t`ブロック定義「${name}」が見つかりません`;
  const out: Entity[] = [];
  for (const m of mats) {
    if (!isUniform(m)) return $t`縦と横の尺度が違うブロック参照は分解できません`;
    for (const be of blockEntities(blk)) out.push(inheritFromInsert(cloneEntity(transformEntity(be, m), false), from));
  }
  return out;
}

/** 分解: ブロック参照・寸法はブロックの中身に、ポリラインは線と円弧に。結果は置き換える図形 */
export function explodeEntity(e: Entity, doc: CadDocument): Entity[] | string {
  switch (e.type) {
    case 'polyline': {
      const out: Entity[] = [];
      for (const p of polyPrims(e)) {
        if (p.k === 'seg') out.push({ ...baseOf(e), type: 'line', p1: { x: p.a.x, y: p.a.y }, p2: { x: p.b.x, y: p.b.y } });
        else out.push({ ...baseOf(e), type: 'arc', c: p.c, r: p.r, a0: p.a0!, a1: p.a1! });
      }
      return out.length ? out : $t`長さのないポリラインです`;
    }
    case 'insert': {
      const blk = doc.getBlock(e.block);
      if (!blk) return $t`ブロック定義「${e.block}」が見つかりません`;
      if (blk.flags & 4) return $t`外部参照「${blk.name}」は分解できません（外部参照の管理でバインドしてから分解してください）`;
      const mats: Mat[] = [];
      for (let r = 0; r < Math.max(1, e.rows); r++)
        for (let c = 0; c < Math.max(1, e.cols); c++)
          mats.push(insertMatrix(e.p, e.sx, e.sy, e.rotation, blk.base, c * e.colSpacing, r * e.rowSpacing));
      const res = explodeBlock(e, e.block, mats, doc);
      if (typeof res === 'string') return res;
      // 属性は、その値の文字にする（見えない属性は除く）
      for (const a of e.attribs) {
        if (a.invisible) continue;
        const t = cloneEntity(a, false);
        delete t.tag;
        res.push(t);
      }
      return res;
    }
    case 'dimension':
      return explodeBlock(e, e.block, [e.blockTransform ?? IDENTITY], doc);
    default:
      return $t`分解できるのはブロック参照・寸法・ポリラインです`;
  }
}

// ---------------------------------------------------------------------------
// 長さ・面積
// ---------------------------------------------------------------------------

/** 多角形（ふくらみ付きの頂点も可）の面積と周長。closed=false でも面積は閉じたものとして計算する */
export function polyAreaLength(v: { x: number; y: number; bulge?: number }[], closed: boolean): { area: number; length: number } {
  let a2 = 0;
  let arcArea = 0;
  let length = 0;
  const n = v.length;
  for (let i = 0; i < n; i++) {
    const p = v[i];
    const q = v[(i + 1) % n];
    a2 += p.x * q.y - q.x * p.y;
    if (!closed && i === n - 1) continue;
    const c = dist(p, q);
    const b = p.bulge ?? 0;
    if (Math.abs(b) < 1e-12 || c < 1e-12) length += c;
    else {
      const th = 4 * Math.atan(Math.abs(b));
      const r = c / (2 * Math.sin(th / 2));
      length += r * th;
      arcArea += Math.sign(b) * (r * r * (th - Math.sin(th))) / 2;
    }
  }
  return { area: Math.abs(a2 / 2 + arcArea), length };
}

/** 図形の面積・周長（面積を持たない図形は null） */
export function entityArea(e: Entity): { area: number; perimeter: number } | null {
  switch (e.type) {
    case 'circle':
      return { area: Math.PI * e.r * e.r, perimeter: TAU * e.r };
    case 'polyline': {
      if (e.vertices.length < 3 && !(e.vertices.length === 2 && e.closed && e.vertices.some((q) => q.bulge))) return null;
      const r = polyAreaLength(e.vertices, e.closed);
      return { area: r.area, perimeter: r.length };
    }
    case 'ellipse': {
      if (sweepAngle(e.t0, e.t1) < TAU - 1e-9 && Math.abs(e.t1 - e.t0) < TAU - 1e-9) return null;
      const a = Math.hypot(e.major.x, e.major.y);
      const b = a * e.ratio;
      const h = ((a - b) / (a + b)) ** 2;
      return { area: Math.PI * a * b, perimeter: Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h))) };
    }
    default:
      return null;
  }
}

/** 図形の長さ（線・円弧・円・ポリライン） */
export function entityLength(e: Entity): number | null {
  switch (e.type) {
    case 'line':
      return dist(e.p1, e.p2);
    case 'arc':
      return e.r * sweepAngle(e.a0, e.a1);
    case 'circle':
      return TAU * e.r;
    case 'polyline':
      return polyAreaLength(e.vertices, e.closed).length;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 正多角形
// ---------------------------------------------------------------------------

/**
 * 正多角形の頂点。inscribed=true なら半径は頂点まで（内接）、false なら辺の中点まで（外接）。
 * ang は、内接なら最初の頂点の向き、外接なら最初の辺の中点の向き
 */
export function polygonVertices(c: Vec2, n: number, r: number, inscribed: boolean, ang: number): Vec2[] {
  const R = inscribed ? r : r / Math.cos(Math.PI / n);
  const a0 = inscribed ? ang : ang + Math.PI / n;
  return Array.from({ length: n }, (_, i) => polar(c, R, a0 + (TAU * i) / n));
}
