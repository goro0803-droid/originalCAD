/**
 * 図形を「線分」と「円弧」の基本要素（プリミティブ）に分解する。
 * 選択判定・外接矩形・交点スナップはすべてこの基本要素で計算する。
 * ブロック参照は中身を展開し、変換行列を掛けた位置で返す。
 */
import { boxAddPoint, emptyBox, boxValid, type BBox } from './bbox.ts';
import { blockEntities } from './attdef.ts';
import { ellipsePoints, splinePoints } from './curves.ts';
import type { CadDocument } from './document.ts';
import type { Entity } from './entities.ts';
import {
  angleInSweep,
  angleOf,
  apply,
  arcPoints,
  bulgeToArc,
  circleCircleIntersect,
  compose,
  det,
  distToArc,
  distToSegment,
  IDENTITY,
  insertMatrix,
  isUniform,
  polar,
  scaleOf,
  segCircleIntersect,
  segSegIntersect,
  sweepAngle,
  TAU,
  type Mat,
  type Vec2,
} from './geometry.ts';
import { glyphRuns, runOutline } from './textlayout.ts';

export type Prim =
  /** soft=true は文字の外形やハッチング境界など、実際には描かれない補助線 */
  | { k: 'seg'; a: Vec2; b: Vec2; soft?: boolean }
  /** a0→a1 反時計回り（a0==a1 は一周＝円） */
  | { k: 'arc'; c: Vec2; r: number; a0: number; a1: number };

export const MAX_DEPTH = 16;

export function entityPrims(e: Entity, doc: CadDocument, m: Mat = IDENTITY, depth = 0, out: Prim[] = []): Prim[] {
  const seg = (a: Vec2, b: Vec2, soft?: boolean) => out.push({ k: 'seg', a: apply(m, a), b: apply(m, b), soft });
  const poly = (pts: Vec2[], closed = false, soft?: boolean) => {
    for (let i = 0; i + 1 < pts.length; i++) seg(pts[i], pts[i + 1], soft);
    if (closed && pts.length > 2) seg(pts[pts.length - 1], pts[0], soft);
  };
  const arc = (c: Vec2, r: number, a0: number, a1: number) => {
    const full = sweepAngle(a0, a1) >= TAU - 1e-12;
    if (isUniform(m)) {
      const C = apply(m, c);
      const R = r * scaleOf(m);
      if (full) {
        out.push({ k: 'arc', c: C, r: R, a0: 0, a1: 0 });
        return;
      }
      const s = angleOf(C, apply(m, polar(c, r, a0)));
      const t = angleOf(C, apply(m, polar(c, r, a1)));
      out.push(det(m) < 0 ? { k: 'arc', c: C, r: R, a0: t, a1: s } : { k: 'arc', c: C, r: R, a0: s, a1: t });
    } else {
      poly(arcPoints(c, r, a0, sweepAngle(a0, a1), 96));
    }
  };

  switch (e.type) {
    case 'line':
      seg(e.p1, e.p2);
      break;
    case 'circle':
      arc(e.c, e.r, 0, 0);
      break;
    case 'arc':
      arc(e.c, e.r, e.a0, e.a1);
      break;
    case 'polyline': {
      const v = e.vertices;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (Math.abs(a.bulge) < 1e-12) seg(a, b);
        else {
          const { arc: ad } = bulgeToArc(a, b, a.bulge);
          arc(ad.c, ad.r, ad.a0, ad.a1);
        }
      }
      if (v.length === 1) seg(v[0], v[0]);
      break;
    }
    case 'ellipse':
      poly(ellipsePoints(e));
      break;
    case 'spline':
      poly(splinePoints(e), e.closed);
      break;
    case 'text':
    case 'mtext':
      if (e.type === 'text' && e.invisible) break;
      for (const run of glyphRuns(e)) poly(runOutline(run), true, true);
      break;
    case 'point':
      seg(e.p, e.p);
      break;
    case 'solid': {
      const q = e.pts;
      poly(q.length >= 4 ? [q[0], q[1], q[3], q[2]] : q, true);
      break;
    }
    case 'insert': {
      if (depth >= MAX_DEPTH) break;
      const blk = doc.getBlock(e.block);
      if (blk) {
        for (let r = 0; r < Math.max(1, e.rows); r++) {
          for (let c = 0; c < Math.max(1, e.cols); c++) {
            const mm = compose(m, insertMatrix(e.p, e.sx, e.sy, e.rotation, blk.base, c * e.colSpacing, r * e.rowSpacing));
            for (const be of blockEntities(blk)) entityPrims(be, doc, mm, depth + 1, out);
          }
        }
      }
      for (const a of e.attribs) entityPrims(a, doc, m, depth + 1, out);
      break;
    }
    case 'dimension': {
      const blk = doc.getBlock(e.block);
      if (blk && depth < MAX_DEPTH) {
        const mm = compose(m, e.blockTransform ?? IDENTITY);
        for (const be of blk.entities) entityPrims(be, doc, mm, depth + 1, out);
      } else {
        seg(e.p13, e.p14);
        seg(e.defPoint, e.textPoint, true);
      }
      break;
    }
    case 'hatch':
      for (const loop of e.loops) poly(loop, true, true);
      break;
    case 'viewport':
      // 枠だけ（中のモデル空間の図形は選んだりスナップしたりしない）
      poly([
        { x: e.c.x - e.w / 2, y: e.c.y - e.h / 2 },
        { x: e.c.x + e.w / 2, y: e.c.y - e.h / 2 },
        { x: e.c.x + e.w / 2, y: e.c.y + e.h / 2 },
        { x: e.c.x - e.w / 2, y: e.c.y + e.h / 2 },
      ], true);
      break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 外接矩形・キャッシュ
// ---------------------------------------------------------------------------

export function primBox(p: Prim, b: BBox): void {
  if (p.k === 'seg') {
    boxAddPoint(b, p.a);
    boxAddPoint(b, p.b);
    return;
  }
  boxAddPoint(b, polar(p.c, p.r, p.a0));
  boxAddPoint(b, polar(p.c, p.r, p.a1));
  for (let q = 0; q < 4; q++) {
    const ang = (q * Math.PI) / 2;
    if (angleInSweep(ang, p.a0, p.a1)) boxAddPoint(b, polar(p.c, p.r, ang));
  }
}

export interface Geom {
  prims: Prim[];
  bbox: BBox;
}

const geomCache = new WeakMap<Entity, Geom>();

/** 図形の基本要素と外接矩形（図形オブジェクトごとにキャッシュ） */
export function entityGeom(e: Entity, doc: CadDocument): Geom {
  let g = geomCache.get(e);
  if (!g) {
    const prims = entityPrims(e, doc);
    const bbox = emptyBox();
    for (const p of prims) primBox(p, bbox);
    g = { prims, bbox };
    geomCache.set(e, g);
  }
  return g;
}

export function entitiesBBox(list: Iterable<Entity>, doc: CadDocument): BBox {
  const b = emptyBox();
  for (const e of list) {
    const g = entityGeom(e, doc).bbox;
    if (boxValid(g)) {
      boxAddPoint(b, { x: g.minX, y: g.minY });
      boxAddPoint(b, { x: g.maxX, y: g.maxY });
    }
  }
  return b;
}

// ---------------------------------------------------------------------------
// 距離・交点・矩形との交差
// ---------------------------------------------------------------------------

export function primDist(pr: Prim, p: Vec2): number {
  return pr.k === 'seg' ? distToSegment(p, pr.a, pr.b) : distToArc(p, pr);
}

const onArc = (pr: Extract<Prim, { k: 'arc' }>, q: Vec2) => angleInSweep(angleOf(pr.c, q), pr.a0, pr.a1);

export function primIntersections(p1: Prim, p2: Prim): Vec2[] {
  if (p1.k === 'seg' && p2.k === 'seg') {
    const q = segSegIntersect(p1.a, p1.b, p2.a, p2.b);
    return q ? [q] : [];
  }
  if (p1.k === 'seg' && p2.k === 'arc') return segCircleIntersect(p1.a, p1.b, p2.c, p2.r).filter((q) => onArc(p2, q));
  if (p1.k === 'arc' && p2.k === 'seg') return primIntersections(p2, p1);
  if (p1.k === 'arc' && p2.k === 'arc')
    return circleCircleIntersect(p1.c, p1.r, p2.c, p2.r).filter((q) => onArc(p1, q) && onArc(p2, q));
  return [];
}

/** 線分が矩形と交わる（または内部にある）か: Liang–Barsky 法 */
function segInRect(a: Vec2, b: Vec2, r: BBox): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ps = [-dx, dx, -dy, dy];
  const qs = [a.x - r.minX, r.maxX - a.x, a.y - r.minY, r.maxY - a.y];
  for (let i = 0; i < 4; i++) {
    if (ps[i] === 0) {
      if (qs[i] < 0) return false;
    } else {
      const t = qs[i] / ps[i];
      if (ps[i] < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

export function primIntersectsRect(pr: Prim, r: BBox): boolean {
  if (pr.k === 'seg') return segInRect(pr.a, pr.b, r);
  const pts = arcPoints(pr.c, pr.r, pr.a0, sweepAngle(pr.a0, pr.a1), 64);
  for (let i = 0; i + 1 < pts.length; i++) if (segInRect(pts[i], pts[i + 1], r)) return true;
  return false;
}
