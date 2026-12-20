import { describe, expect, it } from 'vitest';
import { baseProps, type ArcEntity, type EllipseEntity, type Entity, type LineEntity, type PolylineEntity, type SplineEntity } from '../src/core/entities.ts';
import { ellipsePoint, ellipseSweep, splinePoints } from '../src/core/curves.ts';
import { dist, polar, TAU, type Vec2 } from '../src/core/geometry.ts';
import { cornerAny, cornerPolylineAll, type CornerEdit } from '../src/core/polyfillet.ts';

const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({ ...baseProps(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ArcEntity => ({ ...baseProps(), type: 'arc', c: { x: cx, y: cy }, r, a0, a1 });
const ellipse = (t0 = 0, t1 = TAU): EllipseEntity => ({ ...baseProps(), type: 'ellipse', c: { x: 0, y: 0 }, major: { x: 20, y: 0 }, ratio: 0.5, t0, t1 });
const poly = (pts: [number, number, number?][], closed = false): PolylineEntity => ({
  ...baseProps(),
  type: 'polyline',
  closed,
  width: 0,
  vertices: pts.map(([x, y, b]) => ({ x, y, bulge: b ?? 0 })),
});
const fillet = (r: number) => ({ k: 'fillet' as const, r });
const ok = (x: CornerEdit | string): CornerEdit => {
  if (typeof x === 'string') throw new Error(x);
  return x;
};
const near = (a: Vec2, b: Vec2, tol = 1e-6) => expect(dist(a, b)).toBeLessThan(tol);
const replaced = (r: CornerEdit, e: Entity): Entity => r.replace.find(([o]) => o === e)![1];
const arcEnds = (a: ArcEntity): [Vec2, Vec2] => [polar(a.c, a.r, a.a0), polar(a.c, a.r, a.a1)];

describe('楕円・スプラインのフィレット', () => {
  it('線と楕円弧を丸める（中心は両方から半径の距離、楕円弧は接する点から）', () => {
    const el = ellipse(0, Math.PI);
    const l = line(0, 0, 40, 0);
    const pe = ellipsePoint(el.c, el.major, el.ratio, 0.5);
    const r = ok(cornerAny(l, { x: 30, y: 0 }, el, pe, fillet(2)));
    const a = r.add[0] as ArcEntity;
    expect(a.type).toBe('arc');
    expect(a.r).toBeCloseTo(2, 9);
    expect(a.c.y).toBeCloseTo(2, 6);
    const l2 = replaced(r, l) as LineEntity;
    const e2 = replaced(r, el) as EllipseEntity;
    // 線は接する点から右へ、楕円弧は接する点から始まる
    expect(l2.p2.x).toBe(40);
    const [A, B] = arcEnds(a);
    const T1 = l2.p1;
    const T2 = ellipsePoint(e2.c, e2.major, e2.ratio, e2.t0);
    expect(Math.min(dist(A, T1), dist(B, T1))).toBeLessThan(1e-6);
    expect(Math.min(dist(A, T2), dist(B, T2))).toBeLessThan(1e-6);
    expect(e2.t0).toBeGreaterThan(0);
    expect(e2.t0 + ellipseSweep(e2)).toBeCloseTo(Math.PI, 9);
  });

  it('楕円全体は切らない（円と同じ）・半径 0 は交点まで', () => {
    const el = ellipse();
    const l = line(0, 0, 40, 0);
    const r = ok(cornerAny(l, { x: 30, y: 0 }, el, ellipsePoint(el.c, el.major, el.ratio, 0.5), fillet(2)));
    expect(r.replace.map(([o]) => o)).toEqual([l]);
    // 楕円の上にある縦の線を、楕円弧まで延ばす。楕円弧はクリックした右側を残す
    const l0 = line(10, 20, 10, 15);
    const e0 = ellipse(0, Math.PI);
    const r0 = ok(cornerAny(l0, { x: 10, y: 18 }, e0, ellipsePoint(e0.c, e0.major, e0.ratio, 0.3), fillet(0)));
    expect(r0.add).toHaveLength(0);
    const y = 10 * Math.sqrt(0.75);
    near((replaced(r0, l0) as LineEntity).p2, { x: 10, y });
    const ee = replaced(r0, e0) as EllipseEntity;
    expect(ee.t0).toBe(0);
    expect(ellipseSweep(ee)).toBeCloseTo(Math.PI / 3, 9);
  });

  it('スプラインと線を丸める', () => {
    const s: SplineEntity = {
      ...baseProps(),
      type: 'spline',
      degree: 3,
      controlPoints: [],
      knots: [],
      weights: [],
      fitPoints: [{ x: 0, y: 10 }, { x: 5, y: 4 }, { x: 10, y: 1 }, { x: 20, y: 0.5 }].map((p) => ({ x: p.x - 10, y: p.y })),
      closed: false,
    };
    const l = line(-20, 0, 0, 0);
    const r = ok(cornerAny(s, { x: -8, y: 8 }, l, { x: -15, y: 0 }, fillet(1)));
    const a = r.add[0] as ArcEntity;
    expect(a.r).toBeCloseTo(1, 9);
    expect(a.c.y).toBeCloseTo(1, 6);
    const s2 = replaced(r, s) as SplineEntity;
    const pts = splinePoints(s2);
    const [A, B] = arcEnds(a);
    // スプラインは始め（上）〜接する点が残る
    near(pts[0], { x: -10, y: 10 }, 1e-6);
    expect(Math.min(dist(pts[pts.length - 1], A), dist(pts[pts.length - 1], B))).toBeLessThan(1e-6);
  });
});

describe('ポリラインと円弧、円弧の区間を含むポリライン', () => {
  it('ポリラインの端の区間と円弧を丸めて、1 本のポリラインにつなぐ', () => {
    const pl = poly([[-20, 0], [-10, 0], [0, 0]]);
    const ar = arc(10, 0, 5, 0, Math.PI);
    const pick2 = polar(ar.c, 5, (143 * Math.PI) / 180);
    const r = ok(cornerAny(pl, { x: -5, y: 0 }, ar, pick2, fillet(1)));
    expect(r.remove).toEqual([ar]);
    const res = replaced(r, pl) as PolylineEntity;
    expect(res.id).toBe(pl.id);
    const v = res.vertices;
    expect(v).toHaveLength(5);
    const cx = 10 - Math.sqrt(35);
    near(v[2], { x: cx, y: 0 });
    expect(v[2].bulge).toBeGreaterThan(0); // 左へ曲がる（反時計回り）
    near(v[3], { x: 10 + (5 * (cx - 10)) / 6, y: 5 / 6 });
    expect(v[3].bulge).toBeLessThan(0); // 円の上を時計回りに (15,0) へ
    near(v[4], { x: 15, y: 0 });
  });

  it('線と、端が円弧の区間のポリラインもつなげる', () => {
    // (0,0) から (10,0) へ下側を回る半円（ふくらみ 1）。その端 (10,0) の先に線
    const pl = poly([[-10, 0], [0, 0, 1], [10, 0]]);
    const l = line(10, -10, 10, -20);
    const r = ok(cornerAny(pl, { x: 5, y: -5 }, l, { x: 10, y: -15 }, fillet(1)));
    const res = replaced(r, pl) as PolylineEntity;
    expect(r.remove).toEqual([l]);
    const last = res.vertices[res.vertices.length - 1];
    near(last, { x: 10, y: -20 });
  });

  it('同じポリラインの、直線と円弧の区間の角を丸める', () => {
    const pl = poly([[0, 0], [10, 0, 1], [20, 0]]);
    const r = ok(cornerAny(pl, { x: 5, y: 0 }, pl, { x: 15, y: -5 }, fillet(1)));
    const v = (replaced(r, pl) as PolylineEntity).vertices;
    expect(v).toHaveLength(4);
    const cx = 15 - Math.sqrt(35);
    near(v[1], { x: cx, y: 0 });
    expect(v[1].bulge).toBeLessThan(0);
    near(v[2], { x: 15 + (5 * (cx - 15)) / 6, y: -5 / 6 });
    expect(v[2].bulge).toBeGreaterThan(0);
    near(v[3], { x: 20, y: 0 });
    // 逆の順に選んでも同じ
    const r2 = ok(cornerAny(pl, { x: 15, y: -5 }, pl, { x: 5, y: 0 }, fillet(1)));
    expect((replaced(r2, pl) as PolylineEntity).vertices.map((w) => [w.x, w.y])).toEqual(v.map((w) => [w.x, w.y]));
    // 半径が大きすぎるとできない
    expect(typeof cornerAny(pl, { x: 5, y: 0 }, pl, { x: 15, y: -5 }, fillet(50))).toBe('string');
  });
});

describe('トリムしないモード', () => {
  it('元の図形は変えず、つなぐ円弧・面取りの線だけを足す', () => {
    const a = line(0, 0, 10, 0);
    const b = line(10, 0, 10, 10);
    const r = ok(cornerAny(a, { x: 5, y: 0 }, b, { x: 10, y: 5 }, fillet(2), true));
    expect(r.replace).toHaveLength(0);
    expect(r.remove).toHaveLength(0);
    expect(r.add).toHaveLength(1);
    expect((r.add[0] as ArcEntity).r).toBe(2);
    const c = ok(cornerAny(a, { x: 5, y: 0 }, b, { x: 10, y: 5 }, { k: 'chamfer', d1: 2, d2: 3 }, true));
    const cl = c.add[0] as LineEntity;
    expect(cl.type).toBe('line');
    expect(c.replace).toHaveLength(0);
    // ポリラインの区間も
    const pl = poly([[0, 0], [10, 0], [10, 10]]);
    const p = ok(cornerAny(pl, { x: 5, y: 0 }, pl, { x: 10, y: 5 }, fillet(2), true));
    expect(p.replace).toHaveLength(0);
    expect((p.add[0] as ArcEntity).r).toBe(2);
    expect(p.add[0].layer).toBe(pl.layer);
    // 半径 0 は何も変わらない
    expect(typeof cornerAny(a, { x: 5, y: 0 }, b, { x: 10, y: 5 }, fillet(0), true)).toBe('string');
  });

  it('ポリライン(P) は、角ごとのつなぐ円弧を返す', () => {
    const pl = poly([[0, 0], [10, 0], [10, 10], [0, 10]], true);
    const r = cornerPolylineAll(pl, fillet(1));
    if (typeof r === 'string') throw new Error(r);
    expect(r.pieces).toHaveLength(4);
    expect(r.pieces.every((e) => e.type === 'arc' && (e as ArcEntity).r - 1 < 1e-9)).toBe(true);
  });
});
