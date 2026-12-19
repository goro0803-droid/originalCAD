/**
 * オブジェクトスナップ（端点・中点・中心・四半円点・交点・挿入点・点）。
 */
import { boxContains } from './bbox.ts';
import { blockEntities } from './attdef.ts';
import { ellipsePoint } from './curves.ts';
import type { CadDocument } from './document.ts';
import type { Entity } from './entities.ts';
import {
  apply,
  bulgeToArc,
  compose,
  dist,
  IDENTITY,
  insertMatrix,
  mid,
  polar,
  sweepAngle,
  type Mat,
  type Vec2,
} from './geometry.ts';
import { entityGeom, MAX_DEPTH, primIntersections, type Prim } from './prims.ts';
import { splinePoints } from './curves.ts';
import { $t } from '../i18n/index.ts';

export type SnapKind = 'end' | 'mid' | 'center' | 'quad' | 'int' | 'node' | 'ins';

export interface SnapPoint {
  p: Vec2;
  kind: SnapKind;
}

export const SNAP_LABELS: Record<SnapKind, string> = {
  end: $t`端点`,
  mid: $t`中点`,
  center: $t`中心`,
  quad: $t`四半円点`,
  int: $t`交点`,
  node: $t`点`,
  ins: $t`挿入点`,
};

export function snapPoints(e: Entity, doc: CadDocument, m: Mat = IDENTITY, depth = 0, out: SnapPoint[] = []): SnapPoint[] {
  const add = (p: Vec2, kind: SnapKind) => out.push({ p: apply(m, p), kind });
  const arcSnaps = (c: Vec2, r: number, a0: number, a1: number, full: boolean) => {
    add(c, 'center');
    for (let q = 0; q < 4; q++) add(polar(c, r, (q * Math.PI) / 2), 'quad');
    if (!full) {
      add(polar(c, r, a0), 'end');
      add(polar(c, r, a1), 'end');
      add(polar(c, r, a0 + sweepAngle(a0, a1) / 2), 'mid');
    }
  };
  switch (e.type) {
    case 'line':
      add(e.p1, 'end');
      add(e.p2, 'end');
      add(mid(e.p1, e.p2), 'mid');
      break;
    case 'circle':
      arcSnaps(e.c, e.r, 0, 0, true);
      break;
    case 'arc':
      arcSnaps(e.c, e.r, e.a0, e.a1, false);
      break;
    case 'polyline': {
      const v = e.vertices;
      for (const p of v) add(p, 'end');
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (Math.abs(a.bulge) < 1e-12) add(mid(a, b), 'mid');
        else {
          const { arc } = bulgeToArc(a, b, a.bulge);
          const sw = sweepAngle(arc.a0, arc.a1);
          add(polar(arc.c, arc.r, arc.a0 + sw / 2), 'mid');
          add(arc.c, 'center');
        }
      }
      break;
    }
    case 'ellipse': {
      add(e.c, 'center');
      for (let q = 0; q < 4; q++) add(ellipsePoint(e.c, e.major, e.ratio, (q * Math.PI) / 2), 'quad');
      add(ellipsePoint(e.c, e.major, e.ratio, e.t0), 'end');
      add(ellipsePoint(e.c, e.major, e.ratio, e.t1), 'end');
      break;
    }
    case 'spline': {
      const pts = splinePoints(e);
      if (pts.length) {
        add(pts[0], 'end');
        add(pts[pts.length - 1], 'end');
      }
      break;
    }
    case 'text':
    case 'mtext':
      add(e.p, 'ins');
      break;
    case 'point':
      add(e.p, 'node');
      break;
    case 'solid':
      for (const p of e.pts) add(p, 'end');
      break;
    case 'insert': {
      add(e.p, 'ins');
      if (depth >= 4) break;
      const blk = doc.getBlock(e.block);
      if (!blk || blk.entities.length > 2000) break;
      const mm = compose(m, insertMatrix(e.p, e.sx, e.sy, e.rotation, blk.base));
      for (const be of blockEntities(blk)) snapPoints(be, doc, mm, depth + 1, out);
      break;
    }
    case 'dimension': {
      const blk = doc.getBlock(e.block);
      if (blk && depth < MAX_DEPTH) {
        const mm = compose(m, e.blockTransform ?? IDENTITY);
        for (const be of blk.entities) snapPoints(be, doc, mm, depth + 1, out);
      }
      break;
    }
    case 'hatch':
      break;
    case 'viewport': {
      const q = [
        { x: e.c.x - e.w / 2, y: e.c.y - e.h / 2 },
        { x: e.c.x + e.w / 2, y: e.c.y - e.h / 2 },
        { x: e.c.x + e.w / 2, y: e.c.y + e.h / 2 },
        { x: e.c.x - e.w / 2, y: e.c.y + e.h / 2 },
      ];
      for (let i = 0; i < 4; i++) {
        add(q[i], 'end');
        add(mid(q[i], q[(i + 1) % 4]), 'mid');
      }
      break;
    }
  }
  return out;
}

/**
 * カーソル付近のスナップ点を探す。
 * @param candidates 表示中・選択可能な図形
 * @param tol 許容距離（ワールド単位）
 */
export function findSnap(doc: CadDocument, candidates: Iterable<Entity>, p: Vec2, tol: number): SnapPoint | null {
  const near: Entity[] = [];
  for (const e of candidates) {
    if (boxContains(entityGeom(e, doc).bbox, p, tol)) {
      near.push(e);
      if (near.length > 300) break;
    }
  }
  let best: SnapPoint | null = null;
  let bestD = tol;
  const consider = (sp: SnapPoint) => {
    const d = dist(sp.p, p);
    // 同じ距離なら端点・交点を優先
    const bias = sp.kind === 'end' || sp.kind === 'int' ? 0.999 : 1;
    if (d * bias <= bestD) {
      bestD = d * bias;
      best = sp;
    }
  };
  for (const e of near) for (const sp of snapPoints(e, doc)) consider(sp);

  // 交点
  const prims: Prim[] = [];
  for (const e of near) {
    for (const pr of entityGeom(e, doc).prims) {
      if (pr.k === 'seg' && pr.soft) continue;
      if (nearPrim(pr, p, tol)) prims.push(pr);
      if (prims.length > 400) break;
    }
  }
  for (let i = 0; i < prims.length; i++) {
    for (let j = i + 1; j < prims.length; j++) {
      for (const q of primIntersections(prims[i], prims[j])) consider({ p: q, kind: 'int' });
    }
  }
  return best;
}

function nearPrim(pr: Prim, p: Vec2, tol: number): boolean {
  if (pr.k === 'seg') {
    return (
      p.x >= Math.min(pr.a.x, pr.b.x) - tol &&
      p.x <= Math.max(pr.a.x, pr.b.x) + tol &&
      p.y >= Math.min(pr.a.y, pr.b.y) - tol &&
      p.y <= Math.max(pr.a.y, pr.b.y) + tol
    );
  }
  return Math.abs(dist(p, pr.c) - pr.r) <= tol * 2;
}
