import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import {
  baseProps,
  type CircleEntity,
  type EllipseEntity,
  type Entity,
  type InsertEntity,
  type LineEntity,
  type PolylineEntity,
  type SplineEntity,
} from '../src/core/entities.ts';
import { ellipsePoint, ellipseSweep, splinePoints } from '../src/core/curves.ts';
import { curveEdgeOf, type CurveEdge } from '../src/core/curveedge.ts';
import { expandEdges } from '../src/core/curvetrim.ts';
import { dist, TAU, type Vec2 } from '../src/core/geometry.ts';
import { extendAny, trimAny } from '../src/core/polytrim.ts';

const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({ ...baseProps(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const ellipse = (t0 = 0, t1 = TAU): EllipseEntity => ({ ...baseProps(), type: 'ellipse', c: { x: 0, y: 0 }, major: { x: 20, y: 0 }, ratio: 0.5, t0, t1 });
const spline = (pts: [number, number][]): SplineEntity => ({
  ...baseProps(),
  type: 'spline',
  degree: 3,
  controlPoints: [],
  knots: [],
  weights: [],
  fitPoints: pts.map(([x, y]) => ({ x, y })),
  closed: false,
});
const near = (a: Vec2, b: Vec2, tol = 1e-6) => expect(dist(a, b)).toBeLessThan(tol);
const ends = (e: Entity): [Vec2, Vec2] => {
  if (e.type === 'ellipse') return [ellipsePoint(e.c, e.major, e.ratio, e.t0), ellipsePoint(e.c, e.major, e.ratio, e.t0 + ellipseSweep(e))];
  const pts = splinePoints(e as SplineEntity);
  return [pts[0], pts[pts.length - 1]];
};
/** 曲線 c までの距離（いちばん近い区切りの両隣の間を、黄金分割で詰める） */
const distTo = (c: CurveEdge, q: Vec2): number => {
  let i = 0;
  for (let k = 1; k < c.pts.length; k++) if (dist(c.pts[k], q) < dist(c.pts[i], q)) i = k;
  let a = c.ts[Math.max(0, i - 1)];
  let b = c.ts[Math.min(c.ts.length - 1, i + 1)];
  const g = (Math.sqrt(5) - 1) / 2;
  for (let k = 0; k < 80; k++) {
    const m1 = b - g * (b - a);
    const m2 = a + g * (b - a);
    if (dist(c.at(m1), q) < dist(c.at(m2), q)) b = m2;
    else a = m1;
  }
  return dist(c.at((a + b) / 2), q);
};
/** 楕円 (x/20)^2 + (y/10)^2 = 1 の、x の位置の上側の点 */
const ellY = (x: number) => 10 * Math.sqrt(1 - (x / 20) ** 2);

describe('楕円のトリム・延長', () => {
  it('楕円全体は、2 本の線の間を切って楕円弧になる', () => {
    const el = ellipse();
    const r = trimAny(el, { x: 0, y: 10 }, [el, line(-10, -20, -10, 20), line(10, -20, 10, 20)]) as EllipseEntity[];
    expect(r).toHaveLength(1);
    expect(r[0].id).toBe(el.id);
    const [a, b] = ends(r[0]);
    // 上側（x=-10〜10）が切られ、左上の交点から下を回って右上の交点まで
    near(a, { x: -10, y: ellY(10) });
    near(b, { x: 10, y: ellY(10) });
    expect(ellipseSweep(r[0])).toBeGreaterThan(Math.PI);
  });

  it('楕円弧は 2 つに分かれる・端の側は端から切る', () => {
    const arc = ellipse(0, Math.PI); // 上半分 (20,0) → (-20,0)
    const r = trimAny(arc, { x: 0, y: 10 }, [arc, line(-10, -20, -10, 20), line(10, -20, 10, 20)]) as EllipseEntity[];
    expect(r).toHaveLength(2);
    expect(r[0].id).toBe(arc.id);
    expect(r[1].id).not.toBe(arc.id);
    near(ends(r[0])[1], { x: 10, y: ellY(10) });
    near(ends(r[1])[0], { x: -10, y: ellY(10) });
    const r2 = trimAny(arc, { x: 19, y: 3 }, [arc, line(10, -20, 10, 20)]) as EllipseEntity[];
    expect(r2).toHaveLength(1);
    near(ends(r2[0])[0], { x: 10, y: ellY(10) });
    near(ends(r2[0])[1], { x: -20, y: 0 });
    expect(typeof trimAny(arc, { x: 0, y: 10 }, [arc])).toBe('string');
  });

  it('楕円弧の端を、楕円に沿って次の境界まで延長する', () => {
    const arc = ellipse(0, Math.PI / 2); // (20,0) → (0,10)
    const r = extendAny(arc, { x: 1, y: 10 }, [arc, line(-10, -20, -10, 20)]) as EllipseEntity;
    near(ends(r)[0], { x: 20, y: 0 });
    near(ends(r)[1], { x: -10, y: ellY(10) });
    const r2 = extendAny(arc, { x: 20, y: 1 }, [arc, line(0, -5, 30, -5)]) as EllipseEntity;
    near(ends(r2)[0], { x: 20 * Math.sqrt(1 - 0.25), y: -5 });
    expect(typeof extendAny(ellipse(), { x: 20, y: 0 }, [line(-10, -20, -10, 20)])).toBe('string');
  });
});

describe('スプラインのトリム・延長', () => {
  const sp = () => spline([[0, 0], [10, 5], [20, 0], [30, 5], [40, 0]]);

  it('交点で分け、形は変わらない（通る点の形から制御点の形に）', () => {
    const s = sp();
    const r = trimAny(s, { x: 20, y: 0 }, [s, line(15, -10, 15, 10), line(25, -10, 25, 10)]) as SplineEntity[];
    expect(r).toHaveLength(2);
    expect(r[0].id).toBe(s.id);
    expect(r[0].fitPoints).toHaveLength(0);
    expect(r[0].controlPoints.length).toBeGreaterThan(1);
    const c = curveEdgeOf(s)!;
    // 切った端は線の上、もう一方の端は元のまま
    expect(ends(r[0])[1].x).toBeCloseTo(15, 6);
    expect(ends(r[1])[0].x).toBeCloseTo(25, 6);
    near(ends(r[0])[0], { x: 0, y: 0 });
    near(ends(r[1])[1], { x: 40, y: 0 });
    // 分けたものの上の点は、元の曲線の上にある
    for (const q of splinePoints(r[0])) expect(distTo(c, q)).toBeLessThan(1e-6);
  });

  it('閉じたスプラインは、2 か所の交点の間を切って開いたものになる', () => {
    const s = { ...spline([[0, -10], [10, 0], [0, 10], [-10, 0]]), closed: true };
    const c = curveEdgeOf(s)!;
    const r = trimAny(s, { x: 0, y: 10 }, [s, line(-20, 5, 20, 5)]) as SplineEntity[];
    expect(r).toHaveLength(1);
    expect(r[0].closed).toBe(false);
    const [a, b] = ends(r[0]);
    expect(a.y).toBeCloseTo(5, 9);
    expect(b.y).toBeCloseTo(5, 9);
    expect(a.x).toBeLessThan(0);
    expect(b.x).toBeGreaterThan(0);
    for (const q of splinePoints(r[0])) {
      expect(distTo(c, q)).toBeLessThan(1e-6);
      expect(q.y).toBeLessThan(5 + 1e-6);
    }
  });

  it('重み付きのスプライン（円の 4 分の 1）も、形を保って切る・延ばす', () => {
    const w = Math.SQRT1_2;
    const s: SplineEntity = {
      ...spline([]),
      degree: 2,
      controlPoints: [{ x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      knots: [0, 0, 0, 1, 1, 1],
      weights: [1, w, 1],
    };
    const r = trimAny(s, { x: 10, y: 1 }, [s, line(5, -20, 5, 20)]) as SplineEntity[];
    expect(r).toHaveLength(1);
    for (const q of splinePoints(r[0])) expect(Math.hypot(q.x, q.y)).toBeCloseTo(10, 9);
    expect(ends(r[0])[0].x).toBeCloseTo(5, 9);
    const r2 = extendAny(s, { x: 1, y: 10 }, [s, line(-5, -20, -5, 20)]) as SplineEntity;
    expect(ends(r2)[1].x).toBeCloseTo(-5, 9);
    for (const q of splinePoints(r2)) expect(Math.hypot(q.x, q.y)).toBeCloseTo(10, 9);
  });

  it('端を、端の区間の形のまま先へ延長する', () => {
    const s = sp();
    const r = extendAny(s, { x: 39, y: 0 }, [s, line(45, -50, 45, 50)]) as SplineEntity;
    const [a, b] = ends(r);
    near(a, { x: 0, y: 0 });
    expect(b.x).toBeCloseTo(45, 6);
    // 元の部分は変わらない
    const c = curveEdgeOf(s)!;
    const pts = splinePoints(r).filter((q) => q.x < 39);
    for (const q of pts) expect(distTo(c, q)).toBeLessThan(1e-6);
    // 始めの側も
    const r2 = extendAny(s, { x: 1, y: 0 }, [s, line(-5, -50, -5, 50)]) as SplineEntity;
    expect(ends(r2)[0].x).toBeCloseTo(-5, 6);
    near(ends(r2)[1], { x: 40, y: 0 });
  });
});

describe('楕円・スプラインを境界にする', () => {
  it('線を楕円で切る・延ばす（交点は正確）', () => {
    const el = ellipse();
    const l = line(-30, 0, 0, 0);
    const r = trimAny(l, { x: -25, y: 0 }, [l, el]) as LineEntity[];
    expect(r[0].p1.x).toBeCloseTo(-20, 9);
    const l2 = line(0, 0, 5, 5);
    const r2 = extendAny(l2, { x: 5, y: 5 }, [l2, el]) as LineEntity;
    // 楕円と y=x の交点: x^2/400 + x^2/100 = 1
    const x = Math.sqrt(1 / (1 / 400 + 1 / 100));
    near(r2.p2, { x, y: x }, 1e-9);
  });

  it('ポリラインと円をスプラインで切る', () => {
    const s = spline([[-10, 5], [0, -5], [10, 5]]);
    const pl: PolylineEntity = { ...baseProps(), type: 'polyline', closed: false, width: 0, vertices: [{ x: -20, y: 0, bulge: 0 }, { x: 20, y: 0, bulge: 0 }] };
    const r = trimAny(pl, { x: 0, y: 0 }, [pl, s]) as PolylineEntity[];
    expect(r).toHaveLength(2);
    const c = curveEdgeOf(s)!;
    for (const v of [r[0].vertices[1], r[1].vertices[0]]) {
      expect(distTo(c, v)).toBeLessThan(1e-9);
      expect(v.y).toBeCloseTo(0, 12);
    }
    const ci: CircleEntity = { ...baseProps(), type: 'circle', c: { x: 0, y: 0 }, r: 6 };
    const r2 = trimAny(ci, { x: 0, y: -6 }, [ci, s]);
    expect(Array.isArray(r2)).toBe(true);
  });

  it('楕円をスプラインで、スプラインを楕円で切る（曲線どうし）', () => {
    const el = ellipse();
    const s = spline([[-30, 2], [0, 3], [30, 2]]);
    const r = trimAny(el, { x: 0, y: 10 }, [el, s]) as EllipseEntity[];
    expect(r).toHaveLength(1);
    const [a, b] = ends(r[0]);
    const c = curveEdgeOf(s)!;
    for (const q of [a, b]) expect(distTo(c, q)).toBeLessThan(1e-9);
    const r2 = trimAny(s, { x: 0, y: 3 }, [s, el]) as SplineEntity[];
    expect(r2).toHaveLength(2);
  });
});

describe('ブロックの中の図形を境界にする', () => {
  it('ブロック参照・入れ子のブロックの中身を、図面の座標で境界にする', () => {
    const doc = new CadDocument();
    doc.blocks.set('IN', { name: 'IN', base: { x: 0, y: 0 }, flags: 0, entities: [line(0, -10, 0, 10)] });
    const ins = (block: string, x: number): InsertEntity =>
      ({ ...baseProps(), type: 'insert', block, p: { x, y: 0 }, sx: 1, sy: 1, rotation: 0, rows: 1, cols: 1, rowSpacing: 0, colSpacing: 0, attribs: [] }) as InsertEntity;
    doc.blocks.set('OUT', { name: 'OUT', base: { x: 0, y: 0 }, flags: 0, entities: [ins('IN', 5)] });
    const edges = expandEdges([ins('IN', 10), ins('OUT', 30)], doc);
    expect(edges.map((e) => (e as LineEntity).p1.x)).toEqual([10, 35]);
    const l = line(0, 0, 50, 0);
    const r = trimAny(l, { x: 20, y: 0 }, [l, ...edges]) as LineEntity[];
    expect(r.map((e) => [e.p1.x, e.p2.x])).toEqual([
      [0, 10],
      [35, 50],
    ]);
  });
});
