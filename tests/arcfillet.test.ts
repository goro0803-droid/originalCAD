import { describe, expect, it } from 'vitest';
import { baseProps, type ArcEntity, type CircleEntity, type Entity, type LineEntity, type PolylineEntity } from '../src/core/entities.ts';
import { cornerAny, type CornerEdit } from '../src/core/polyfillet.ts';
import { dist, normAngle, polar, sweepAngle, type Vec2 } from '../src/core/geometry.ts';

const D = Math.PI / 180;
const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({ ...baseProps(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ArcEntity => ({ ...baseProps(), type: 'arc', c: { x: cx, y: cy }, r, a0: a0 * D, a1: a1 * D });
const circle = (cx: number, cy: number, r: number): CircleEntity => ({ ...baseProps(), type: 'circle', c: { x: cx, y: cy }, r });
const fil = (r: number) => ({ k: 'fillet' as const, r });
const P = (x: number, y: number): Vec2 => ({ x, y });

const ok = (r: CornerEdit | string): CornerEdit => {
  if (typeof r === 'string') throw new Error(r);
  return r;
};
/** 置き換えた後の形（置き換えがなければ元のまま） */
const after = <T extends Entity>(ed: CornerEdit, e: T): T => (ed.replace.find(([a]) => a.id === e.id)?.[1] as T) ?? e;
const ends = (a: ArcEntity): [Vec2, Vec2] => [polar(a.c, a.r, a.a0), polar(a.c, a.r, a.a1)];
const near = (p: Vec2, q: Vec2) => expect(dist(p, q)).toBeLessThan(1e-6);
/** フィレットの円弧の端の一方が p にある */
const touches = (f: ArcEntity, p: Vec2) => expect(Math.min(...ends(f).map((q) => dist(q, p)))).toBeLessThan(1e-6);

describe('円弧・円のフィレット', () => {
  it('線と円弧: 接する円弧でつなぎ、クリックした側を残して切り取る', () => {
    const l = line(-20, 0, 20, 0);
    const a = arc(0, 0, 10, 0, 180);
    const ed = ok(cornerAny(l, P(15, 0), a, P(0, 10), fil(2)));
    expect(ed.add).toHaveLength(1);
    const f = ed.add[0] as ArcEntity;
    expect(f.type).toBe('arc');
    expect(f.r).toBe(2);
    // 中心は線から 2、円弧の中心から 10 + 2
    expect(f.c.y).toBeCloseTo(2, 9);
    expect(dist(f.c, a.c)).toBeCloseTo(12, 9);
    expect(f.c.x).toBeCloseTo(Math.sqrt(140), 9);
    // 線は右側が残り、接する点まで
    const l2 = after(ed, l);
    near(l2.p1, P(Math.sqrt(140), 0));
    near(l2.p2, P(20, 0));
    // 円弧は上側が残る（始まりが接する点）
    const a2 = after(ed, a);
    expect(a2.a1).toBeCloseTo(Math.PI, 9);
    const T2 = polar(a.c, 10, a2.a0);
    expect(dist(T2, f.c)).toBeCloseTo(2, 9);
    touches(f, l2.p1);
    touches(f, T2);
    // フィレットの円弧は角の内側の短いほう
    expect(sweepAngle(f.a0, f.a1)).toBeLessThan(Math.PI);
    expect(ed.remove).toHaveLength(0);
  });

  it('円弧どうし（離れている）: 外側から接する円弧でつなぐ', () => {
    const A = arc(0, 0, 10, -90, 90);
    const B = arc(25, 0, 10, 90, 270);
    const ed = ok(cornerAny(A, polar(A.c, 10, 60 * D), B, polar(B.c, 10, 120 * D), fil(5)));
    const f = ed.add[0] as ArcEntity;
    near(f.c, P(12.5, Math.sqrt(15 * 15 - 12.5 * 12.5)));
    const A2 = after(ed, A);
    const B2 = after(ed, B);
    // A は接する点から上、B は上から接する点まで
    expect(A2.a1).toBeCloseTo(90 * D, 9);
    expect(B2.a0).toBeCloseTo(90 * D, 9);
    touches(f, polar(A.c, 10, A2.a0));
    touches(f, polar(B.c, 10, B2.a1));
    // 円弧は 2 つの円の間のくぼみを通る（下側の短いほう）
    expect(sweepAngle(f.a0, f.a1)).toBeLessThan(Math.PI);
    const midAng = f.a0 + sweepAngle(f.a0, f.a1) / 2;
    expect(polar(f.c, f.r, midAng).y).toBeLessThan(f.c.y);
  });

  it('円弧どうし（交わっている）: 内側に丸める', () => {
    // 2 つの円弧はおよそ (6, ±8) で交わる。重なった所（レンズの形）の中の円弧をクリック → 下の角を内側から丸める
    const A = arc(0, 0, 10, -90, 90);
    const B = arc(12, 0, 10, 90, 270);
    const ed = ok(cornerAny(A, polar(A.c, 10, -30 * D), B, polar(B.c, 10, 210 * D), fil(1)));
    const f = ed.add[0] as ArcEntity;
    // B の上でクリックした点は A の内側、A の上の点は B の内側 → どちらにも内側から接する
    expect(dist(f.c, A.c)).toBeCloseTo(9, 9);
    expect(dist(f.c, B.c)).toBeCloseTo(9, 9);
    near(f.c, P(6, -Math.sqrt(45)));
    // A は接する点から上、B は上から接する点まで（どちらもレンズの側）
    expect(after(ed, A).a1).toBeCloseTo(90 * D, 9);
    expect(after(ed, B).a0).toBeCloseTo(90 * D, 9);
    touches(f, polar(A.c, 10, after(ed, A).a0));
    touches(f, polar(B.c, 10, after(ed, B).a1));
    expect(sweepAngle(f.a0, f.a1)).toBeLessThan(Math.PI);
  });

  it('線と円: 円はそのまま残し、線だけを切り取る', () => {
    const l = line(-20, 0, 20, 0);
    const c = circle(0, 10, 5);
    const ed = ok(cornerAny(l, P(10, 0), c, P(5, 10), fil(3)));
    expect(ed.replace.map(([a]) => a.id)).toEqual([l.id]);
    const f = ed.add[0] as ArcEntity;
    expect(f.c.y).toBeCloseTo(3, 9);
    expect(dist(f.c, c.c)).toBeCloseTo(8, 9);
    expect(f.c.x).toBeGreaterThan(0);
    const l2 = after(ed, l);
    near(l2.p1, P(f.c.x, 0));
    near(l2.p2, P(20, 0));
    touches(f, l2.p1);
    touches(f, polar(c.c, 5, Math.atan2(f.c.y - 10, f.c.x)));
  });

  it('円どうし: 円は切らずに、つなぐ円弧だけを足す', () => {
    const c1 = circle(0, 0, 10);
    const c2 = circle(30, 0, 10);
    const ed = ok(cornerAny(c1, P(8, 6), c2, P(22, 6), fil(10)));
    expect(ed.replace).toHaveLength(0);
    expect(ed.remove).toHaveLength(0);
    const f = ed.add[0] as ArcEntity;
    near(f.c, P(15, Math.sqrt(400 - 225)));
    expect(sweepAngle(f.a0, f.a1)).toBeLessThan(Math.PI);
  });

  it('円と円弧: 接する点より角から離れた所をクリックしても、角に収まる短い円弧で丸める（輪にならない）', () => {
    const c = circle(-15, 8, 3);
    const a = arc(0, 0, 10, 0, 180);
    const ed = ok(cornerAny(c, P(-12, 8), a, polar(a.c, 10, 150 * D), fil(3)));
    const f = ed.add[0] as ArcEntity;
    expect(dist(f.c, c.c)).toBeCloseTo(6, 9);
    expect(dist(f.c, a.c)).toBeCloseTo(13, 9);
    expect(f.c.y).toBeGreaterThan(8);
    expect(sweepAngle(f.a0, f.a1)).toBeLessThan(Math.PI);
    // 円弧は、つなぐ円弧へなめらかにつながる上側（0° → 接する点）が残る
    const a2 = after(ed, a);
    expect(a2.a0).toBeCloseTo(0, 9);
    touches(f, polar(a.c, 10, a2.a1));
    expect(ed.replace.map(([x]) => x.id)).toEqual([a.id]);
  });

  it('半径 0: 交点まで切り取る・延ばす', () => {
    const l = line(12, 0, 20, 0);
    const a = arc(0, 0, 10, 45, 135);
    const ed = ok(cornerAny(l, P(15, 0), a, P(0, 10), fil(0)));
    expect(ed.add).toHaveLength(0);
    near(after(ed, l).p1, P(10, 0));
    near(after(ed, l).p2, P(20, 0));
    // 円弧は近いほうの端（始まり）を 0° まで延ばす
    expect(normAngle(after(ed, a).a0)).toBeCloseTo(0, 9);
    expect(after(ed, a).a1).toBeCloseTo(135 * D, 9);
  });

  it('つなげないもの: 円どうしの半径 0、交わらない半径 0、大きすぎる半径、同じ図形、ポリライン、面取り', () => {
    const c1 = circle(0, 0, 10);
    const c2 = circle(30, 0, 10);
    expect(cornerAny(c1, P(10, 0), c2, P(20, 0), fil(0))).toBe('円どうしは半径 0 ではつなげません');
    expect(cornerAny(line(0, 20, 10, 20), P(5, 20), arc(0, 0, 10, 0, 180), P(0, 10), fil(0))).toBe('交わらないため、半径 0 ではつなげません');
    expect(cornerAny(c1, P(10, 0), c2, P(20, 0), fil(1))).toBe('この半径では、円弧でつなげません');
    const a = arc(0, 0, 10, 0, 180);
    expect(cornerAny(a, P(0, 10), a, P(10, 0), fil(1))).toBe('同じ図形です。別の図形を選んでください');
    const pl: PolylineEntity = { ...baseProps(), type: 'polyline', closed: false, width: 0, vertices: [{ x: 0, y: 0, bulge: 0 }, { x: 10, y: 0, bulge: 0 }] };
    // ポリラインと円弧は 0.42.0 から 1 本につなげる（polycurvefillet）。楕円・スプラインとポリラインはつなげない
    expect(typeof cornerAny(pl, P(5, 0), a, P(0, 10), fil(1))).toBe('object');
    expect(cornerAny(line(-20, 0, 20, 0), P(15, 0), a, P(0, 10), { k: 'chamfer', d1: 1, d2: 1 })).toBe('面取りできるのは線・ポリラインです');
  });
});
