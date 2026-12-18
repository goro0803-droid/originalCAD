/** 外接矩形（バウンディングボックス） */
import type { Vec2 } from './geometry.ts';

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const emptyBox = (): BBox => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

export const boxValid = (b: BBox): boolean => b.minX <= b.maxX && b.minY <= b.maxY;

export function boxAddPoint(b: BBox, p: Vec2): void {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
}

export function boxUnion(b: BBox, o: BBox): void {
  if (!boxValid(o)) return;
  if (o.minX < b.minX) b.minX = o.minX;
  if (o.minY < b.minY) b.minY = o.minY;
  if (o.maxX > b.maxX) b.maxX = o.maxX;
  if (o.maxY > b.maxY) b.maxY = o.maxY;
}

export function boxFromPoints(a: Vec2, b: Vec2): BBox {
  return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
}

export function boxContains(b: BBox, p: Vec2, tol = 0): boolean {
  return p.x >= b.minX - tol && p.x <= b.maxX + tol && p.y >= b.minY - tol && p.y <= b.maxY + tol;
}

/** inner が outer に完全に含まれるか */
export function boxInside(inner: BBox, outer: BBox): boolean {
  return inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY;
}

export function boxIntersects(a: BBox, b: BBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function boxCorners(b: BBox): Vec2[] {
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
}
