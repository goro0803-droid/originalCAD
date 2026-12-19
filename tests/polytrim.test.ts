import { describe, expect, it } from 'vitest';
import { baseProps, type LineEntity, type PolylineEntity, type Entity } from '../src/core/entities.ts';
import { bulgeToArc, dist } from '../src/core/geometry.ts';
import { extendAny, extendPolyline, trimAny, trimPolyline } from '../src/core/polytrim.ts';

const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({ ...baseProps(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const poly = (pts: [number, number, number?][], closed = false, width = 0): PolylineEntity => ({
  ...baseProps(),
  type: 'polyline',
  closed,
  width,
  vertices: pts.map(([x, y, b]) => ({ x, y, bulge: b ?? 0 })),
});
const r3 = (n: number) => Math.round(n * 1000) / 1000 + 0;
const xy = (e: Entity) => (e as PolylineEntity).vertices.map((v) => [r3(v.x), r3(v.y)]);

describe('ポリラインのトリム', () => {
  it('開いたポリライン: クリックした所の両隣の交点の間を切り、2 つに分かれる（1 つ目は元の ID）', () => {
    const pl = poly([[0, 0], [100, 0], [100, 100]]);
    const edges = [pl, line(50, -10, 50, 10), line(90, 50, 110, 50)];
    const r = trimPolyline(pl, { x: 75, y: 0 }, edges) as PolylineEntity[];
    expect(r).toHaveLength(2);
    expect(xy(r[0])).toEqual([[0, 0], [50, 0]]);
    expect(xy(r[1])).toEqual([[100, 50], [100, 100]]);
    expect(r[0].id).toBe(pl.id);
    expect(r[1].id).not.toBe(pl.id);
    expect(r[1].type).toBe('polyline');
  });

  it('端の側をクリックすると、端から交点までを切り取る', () => {
    const pl = poly([[0, 0], [100, 0], [100, 100]]);
    const r = trimPolyline(pl, { x: 20, y: 0 }, [pl, line(50, -10, 50, 10)]) as PolylineEntity[];
    expect(r).toHaveLength(1);
    expect(xy(r[0])).toEqual([[50, 0], [100, 0], [100, 100]]);
    expect(r[0].id).toBe(pl.id);
    expect(typeof trimPolyline(pl, { x: 20, y: 0 }, [pl, line(0, 50, 50, 50)])).toBe('string');
  });

  it('円弧の区間は円弧のまま切られ、幅も残る', () => {
    // (0,0)→(20,0) の半円（下側）と、(20,0)→(40,0) の直線
    const pl = poly([[0, 0, 1], [20, 0], [40, 0]], false, 0.5);
    const r = trimPolyline(pl, { x: 25, y: 0 }, [line(10, -20, 10, 20), line(30, -5, 30, 5)]) as PolylineEntity[];
    expect(r).toHaveLength(2);
    expect(xy(r[0])).toEqual([[0, 0], [10, -10]]);
    // 4 分の 1 円 = tan(90°/4)
    expect(r[0].vertices[0].bulge).toBeCloseTo(Math.tan(Math.PI / 8), 9);
    expect(r[0].width).toBe(0.5);
    expect(xy(r[1])).toEqual([[30, 0], [40, 0]]);
  });

  it('閉じたポリライン: 2 か所の交点の間を切って、開いたポリラインになる', () => {
    const sq = poly([[0, 0], [100, 0], [100, 100], [0, 100]], true);
    const cut = line(50, -10, 50, 110);
    const r = trimPolyline(sq, { x: 100, y: 50 }, [sq, cut]) as PolylineEntity[];
    expect(r).toHaveLength(1);
    expect(r[0].closed).toBe(false);
    expect(r[0].id).toBe(sq.id);
    expect(xy(r[0])).toEqual([[50, 100], [0, 100], [0, 0], [50, 0]]);
    // 始点（0,0）をまたぐ側をクリック
    const r2 = trimPolyline(sq, { x: 0, y: 50 }, [cut]) as PolylineEntity[];
    expect(xy(r2[0])).toEqual([[50, 0], [100, 0], [100, 100], [50, 100]]);
    // 交点が 1 つだけなら切れない
    expect(typeof trimPolyline(sq, { x: 100, y: 50 }, [line(50, -10, 50, 50)])).toBe('string');
  });

  it('楕円・スプラインも境界になる。線・円弧・円は今までどおり', () => {
    const pl = poly([[0, 0], [100, 0]]);
    const el = { ...baseProps(), type: 'ellipse' as const, c: { x: 50, y: 0 }, major: { x: 20, y: 0 }, ratio: 0.5, t0: 0, t1: Math.PI * 2 };
    const r = trimAny(pl, { x: 50, y: 0 }, [pl, el]) as PolylineEntity[];
    expect(r).toHaveLength(2);
    expect(r[0].vertices[1].x).toBeCloseTo(30, 3);
    expect(r[1].vertices[0].x).toBeCloseTo(70, 3);
    const l = line(0, 0, 100, 0);
    const rl = trimAny(l, { x: 50, y: 0 }, [l, line(30, -5, 30, 5), line(70, -5, 70, 5)]) as LineEntity[];
    expect(rl.map((x) => [x.p1.x, x.p2.x])).toEqual([
      [0, 30],
      [70, 100],
    ]);
  });
});

describe('ポリラインの延長', () => {
  it('直線の端の区間を、伸ばす側の境界まで真っすぐ伸ばす', () => {
    const pl = poly([[0, 0], [10, 0], [10, 10]]);
    const edges = [pl, line(-50, 30, 50, 30), line(-20, -50, -20, 50)];
    const end = extendPolyline(pl, { x: 10, y: 9 }, edges) as PolylineEntity;
    expect(xy(end)).toEqual([[0, 0], [10, 0], [10, 30]]);
    const start = extendPolyline(pl, { x: 1, y: 0 }, edges) as PolylineEntity;
    expect(xy(start)).toEqual([[-20, 0], [10, 0], [10, 10]]);
    expect(start.id).toBe(pl.id);
  });

  it('円弧の端の区間は、同じ円に沿って伸ばす', () => {
    // (10,0)→(20,10) の 4 分の 1 円（中心 (10,10)、反時計回り）
    const pl = poly([[0, 0], [10, 0, Math.tan(Math.PI / 8)], [20, 10]]);
    const { arc } = bulgeToArc(pl.vertices[1], pl.vertices[2], pl.vertices[1].bulge);
    const r = extendPolyline(pl, { x: 20, y: 9 }, [line(15, 10, 15, 30)]) as PolylineEntity;
    const last = r.vertices[2];
    expect(last.x).toBeCloseTo(15, 9);
    expect(dist(last, arc.c)).toBeCloseTo(arc.r, 9);
    // 90° + 60° = 150°
    expect(r.vertices[1].bulge).toBeCloseTo(Math.tan((150 * Math.PI) / 180 / 4), 9);
    expect(r.vertices[0]).toEqual(pl.vertices[0]);
  });

  it('閉じたポリライン・境界のないときは理由を返す。線・円弧は今までどおり', () => {
    expect(typeof extendPolyline(poly([[0, 0], [10, 0], [10, 10]], true), { x: 10, y: 9 }, [line(-50, 30, 50, 30)])).toBe('string');
    expect(typeof extendPolyline(poly([[0, 0], [10, 0]]), { x: 10, y: 0 }, [line(-50, 30, 50, 30)])).toBe('string');
    const l = line(0, 0, 10, 0);
    expect((extendAny(l, { x: 9, y: 0 }, [line(20, -5, 20, 5)]) as LineEntity).p2).toEqual({ x: 20, y: 0 });
  });
});
