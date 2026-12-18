/**
 * ハッチング模様の線分を生成する。
 * 境界（多角形の集まり）に平行線を引き、偶奇規則で内側だけを残し、破線パターンを適用する。
 */
import type { HatchPatternLine } from './entities.ts';
import { cross, dot, sub, type Vec2 } from './geometry.ts';

export type Segment = [Vec2, Vec2];

/**
 * @returns 線分の配列。線が多すぎる（細かすぎる）ときは null
 */
export function hatchSegments(loops: Vec2[][], lines: HatchPatternLine[], maxSegments = 300000): Segment[] | null {
  const edges: Segment[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      edges.push([a, b]);
      if (a.x < minX) minX = a.x;
      if (a.y < minY) minY = a.y;
      if (a.x > maxX) maxX = a.x;
      if (a.y > maxY) maxY = a.y;
    }
  }
  if (!edges.length) return [];
  const corners = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
  const size = Math.max(maxX - minX, maxY - minY);
  const out: Segment[] = [];

  for (const pl of lines) {
    const d = { x: Math.cos(pl.angle), y: Math.sin(pl.angle) };
    const n = { x: -d.y, y: d.x };
    const spacing = cross(d, pl.offset); // 線と線の間隔（符号付き）
    if (Math.abs(spacing) < size * 1e-7 || Math.abs(spacing) < 1e-12) continue;
    let kMin = Infinity;
    let kMax = -Infinity;
    for (const c of corners) {
      const k = dot(sub(c, pl.base), n) / spacing;
      kMin = Math.min(kMin, k);
      kMax = Math.max(kMax, k);
    }
    kMin = Math.floor(kMin) - 1;
    kMax = Math.ceil(kMax) + 1;
    if (kMax - kMin > 20000) return null;

    const dashes = pl.dashes;
    const period = dashes.reduce((s, v) => s + Math.abs(v), 0);
    const dotLen = period > 0 ? period * 0.01 : 0;

    for (let k = kMin; k <= kMax; k++) {
      const o = { x: pl.base.x + pl.offset.x * k, y: pl.base.y + pl.offset.y * k };
      const ts: number[] = [];
      for (const [a, b] of edges) {
        const e = sub(b, a);
        const den = cross(d, e);
        if (Math.abs(den) < 1e-300) continue;
        const w = sub(a, o);
        const u = cross(w, d) / den;
        if (u >= 0 && u < 1) ts.push(cross(w, e) / den);
      }
      if (ts.length < 2) continue;
      ts.sort((x, y) => x - y);
      for (let j = 0; j + 1 < ts.length; j += 2) {
        const t0 = ts[j];
        const t1 = ts[j + 1];
        if (!dashes.length || period <= 0) {
          out.push([at(o, d, t0), at(o, d, t1)]);
        } else {
          let pos = Math.floor(t0 / period) * period;
          let guard = 0;
          while (pos < t1 && guard++ < 100000) {
            for (const dl of dashes) {
              const L = Math.abs(dl);
              if (dl >= 0) {
                const s = Math.max(pos, t0);
                const e2 = Math.min(pos + (dl === 0 ? dotLen : L), t1);
                if (e2 > s) out.push([at(o, d, s), at(o, d, e2)]);
              }
              pos += L;
              if (pos >= t1) break;
            }
          }
        }
        if (out.length > maxSegments) return null;
      }
    }
  }
  return out;
}

const at = (o: Vec2, d: Vec2, t: number): Vec2 => ({ x: o.x + d.x * t, y: o.y + d.y * t });

/** よく使うハッチング模様（ANSI31 = 45度の斜線、mm 単位の標準尺度） */
export function ansi31(scale = 1, angle = 0): HatchPatternLine[] {
  const a = Math.PI / 4 + angle;
  const s = 3.175 * scale;
  return [{ angle: a, base: { x: 0, y: 0 }, offset: { x: -Math.sin(a) * s, y: Math.cos(a) * s }, dashes: [] }];
}

/** 単純な多角形を三角形に分割（耳刈り法）。塗りつぶしハッチを R12 で書き出すときに使う */
export function triangulate(poly: Vec2[]): [Vec2, Vec2, Vec2][] {
  const pts = poly.slice();
  if (pts.length > 2 && pts[0].x === pts[pts.length - 1].x && pts[0].y === pts[pts.length - 1].y) pts.pop();
  if (pts.length < 3) return [];
  let area = 0;
  for (let i = 0; i < pts.length; i++) area += cross(pts[i], pts[(i + 1) % pts.length]);
  if (area < 0) pts.reverse();
  const tris: [Vec2, Vec2, Vec2][] = [];
  const idx = pts.map((_, i) => i);
  let guard = 0;
  while (idx.length > 3 && guard++ < 100000) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = pts[idx[(i + idx.length - 1) % idx.length]];
      const b = pts[idx[i]];
      const c = pts[idx[(i + 1) % idx.length]];
      if (cross(sub(b, a), sub(c, b)) <= 0) continue;
      let inside = false;
      for (const j of idx) {
        const p = pts[j];
        if (p === a || p === b || p === c) continue;
        if (cross(sub(b, a), sub(p, a)) >= 0 && cross(sub(c, b), sub(p, b)) >= 0 && cross(sub(a, c), sub(p, c)) >= 0) {
          inside = true;
          break;
        }
      }
      if (inside) continue;
      tris.push([a, b, c]);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (idx.length === 3) tris.push([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
  return tris;
}

/**
 * 塗りつぶし範囲（多角形の集まり、偶奇規則）を横帯の台形に分ける。
 * 穴のある形も正しく分けられる。四角形しか描けない形式（Jw_cad のソリッドなど）への書き出しに使う。
 * @returns 台形の4隅（下辺の左→右、上辺の右→左の順で、そのまま囲める並び）
 */
export function fillTrapezoids(loops: Vec2[][]): [Vec2, Vec2, Vec2, Vec2][] {
  interface Edge {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  }
  const edges: Edge[] = [];
  const ys = new Set<number>();
  for (const loop of loops) {
    const n = loop.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      ys.add(a.y);
      if (a.y === b.y) continue;
      edges.push(a.y < b.y ? { x0: a.x, y0: a.y, x1: b.x, y1: b.y } : { x0: b.x, y0: b.y, x1: a.x, y1: a.y });
    }
  }
  const levels = [...ys].sort((p, q) => p - q);
  const xAt = (e: Edge, y: number) => e.x0 + ((e.x1 - e.x0) * (y - e.y0)) / (e.y1 - e.y0);
  const out: [Vec2, Vec2, Vec2, Vec2][] = [];
  for (let k = 0; k + 1 < levels.length; k++) {
    const ya = levels[k];
    const yb = levels[k + 1];
    const ym = (ya + yb) / 2;
    const active = edges.filter((e) => e.y0 < ym && e.y1 > ym).sort((p, q) => xAt(p, ym) - xAt(q, ym));
    for (let i = 0; i + 1 < active.length; i += 2) {
      const l = active[i];
      const r = active[i + 1];
      const quad: [Vec2, Vec2, Vec2, Vec2] = [
        { x: xAt(l, ya), y: ya },
        { x: xAt(r, ya), y: ya },
        { x: xAt(r, yb), y: yb },
        { x: xAt(l, yb), y: yb },
      ];
      if (quad[1].x - quad[0].x + (quad[2].x - quad[3].x) > 1e-12) out.push(quad);
    }
  }
  return out;
}
