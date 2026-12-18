/** クリックでの選択判定と、窓選択（矩形）の判定 */
import { boxContains, boxInside, boxIntersects, type BBox } from './bbox.ts';
import type { CadDocument } from './document.ts';
import type { Entity } from './entities.ts';
import { pointInPolygon, type Vec2 } from './geometry.ts';
import { entityGeom, primDist, primIntersectsRect } from './prims.ts';
import { glyphRuns, runOutline } from './textlayout.ts';

export function hitEntity(e: Entity, p: Vec2, tol: number, doc: CadDocument): boolean {
  const g = entityGeom(e, doc);
  if (!boxContains(g.bbox, p, tol)) return false;
  switch (e.type) {
    case 'text':
    case 'mtext':
      if (glyphRuns(e).some((run) => pointInPolygon(p, runOutline(run)))) return true;
      break;
    case 'solid': {
      const q = e.pts;
      if (pointInPolygon(p, q.length >= 4 ? [q[0], q[1], q[3], q[2]] : q)) return true;
      break;
    }
    case 'hatch': {
      let inside = false;
      for (const loop of e.loops) if (pointInPolygon(p, loop)) inside = !inside;
      if (inside) return true;
      break;
    }
  }
  return g.prims.some((pr) => primDist(pr, p) <= tol);
}

/**
 * 窓選択。crossing=false（左→右）は完全に囲まれた図形だけ、
 * crossing=true（右→左）は一部でもかかった図形を選ぶ（AutoCAD と同じ）。
 */
export function entityInRect(e: Entity, rect: BBox, crossing: boolean, doc: CadDocument): boolean {
  const g = entityGeom(e, doc);
  if (!crossing) return boxInside(g.bbox, rect);
  if (!boxIntersects(g.bbox, rect)) return false;
  if (boxInside(g.bbox, rect)) return true;
  return g.prims.some((pr) => primIntersectsRect(pr, rect));
}
