import { describe, expect, it } from 'vitest';
import { baseProps, type ArcEntity, type Entity, type LineEntity, type PolylineEntity } from '../src/core/entities.ts';
import { cornerAny, cornerPolylineAll, segmentIndexAt, type CornerEdit } from '../src/core/polyfillet.ts';

const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({ ...baseProps(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const poly = (pts: [number, number, number?][], closed = false): PolylineEntity => ({
  ...baseProps(),
  type: 'polyline',
  closed,
  width: 0,
  vertices: pts.map(([x, y, b]) => ({ x, y, bulge: b ?? 0 })),
});
const r3 = (n: number) => Math.round(n * 1000) / 1000 + 0;
const xy = (e: Entity) => (e as PolylineEntity).vertices.map((v) => [r3(v.x), r3(v.y)]);
const bulges = (e: Entity) => (e as PolylineEntity).vertices.map((v) => r3(v.bulge));
const Q = r3(Math.tan(Math.PI / 8)); // 4 分の 1 円のふくらみ
const fil = (r: number) => ({ k: 'fillet' as const, r });
const cha = (d1: number, d2: number) => ({ k: 'chamfer' as const, d1, d2 });
const only = (r: CornerEdit | string): Entity => {
  expect(typeof r).not.toBe('string');
  const ed = r as CornerEdit;
  expect(ed.replace).toHaveLength(1);
  return ed.replace[0][1];
};

describe('同じポリラインの角', () => {
  const L = () => poly([[0, 0], [100, 0], [100, 100]]);

  it('区間を選ぶ: 点にいちばん近い区間の番号', () => {
    const pl = poly([[0, 0], [100, 0, 1], [100, 100], [0, 100]], true);
    expect(segmentIndexAt(pl, { x: 50, y: 1 })).toBe(0);
    expect(segmentIndexAt(pl, { x: 149, y: 50 })).toBe(1); // 円弧の区間（右へふくらむ）
    expect(segmentIndexAt(pl, { x: 1, y: 50 })).toBe(3);
  });

  it('隣り合う 2 つの直線の区間の角を丸める（ID はそのまま）', () => {
    const pl = L();
    const r = only(cornerAny(pl, { x: 50, y: 0 }, pl, { x: 100, y: 50 }, fil(10)));
    expect(r.id).toBe(pl.id);
    expect(xy(r)).toEqual([[0, 0], [90, 0], [100, 10], [100, 100]]);
    expect(bulges(r)).toEqual([0, Q, 0, 0]);
    // 右へ曲がる角は、ふくらみが負
    const pr = poly([[0, 0], [100, 0], [100, -100]]);
    expect(bulges(only(cornerAny(pr, { x: 50, y: 0 }, pr, { x: 100, y: -50 }, fil(10))))).toEqual([0, -Q, 0, 0]);
  });

  it('面取りは、先に選んだ区間の側が 1 本目の距離', () => {
    const pl = L();
    expect(xy(only(cornerAny(pl, { x: 50, y: 0 }, pl, { x: 100, y: 50 }, cha(5, 8))))).toEqual([[0, 0], [95, 0], [100, 8], [100, 100]]);
    expect(xy(only(cornerAny(pl, { x: 100, y: 50 }, pl, { x: 50, y: 0 }, cha(5, 8))))).toEqual([[0, 0], [92, 0], [100, 5], [100, 100]]);
  });

  it('閉じたポリラインの、最後と最初の区間の角', () => {
    const sq = poly([[0, 0], [100, 0], [100, 100], [0, 100]], true);
    const r = only(cornerAny(sq, { x: 0, y: 50 }, sq, { x: 50, y: 0 }, fil(10)));
    expect(xy(r)).toEqual([[0, 10], [10, 0], [100, 0], [100, 100], [0, 100]]);
    expect(bulges(r)).toEqual([Q, 0, 0, 0, 0]);
    expect((r as PolylineEntity).closed).toBe(true);
  });

  it('間の円弧の区間を置き換える。半径 0 なら角に戻す', () => {
    const pl = poly([[0, 0], [90, 0, Math.tan(Math.PI / 8)], [100, 10], [100, 100]]);
    const r = only(cornerAny(pl, { x: 50, y: 0 }, pl, { x: 100, y: 50 }, fil(20)));
    expect(xy(r)).toEqual([[0, 0], [80, 0], [100, 20], [100, 100]]);
    expect(bulges(r)).toEqual([0, Q, 0, 0]);
    expect(xy(only(cornerAny(pl, { x: 50, y: 0 }, pl, { x: 100, y: 50 }, fil(0))))).toEqual([[0, 0], [100, 0], [100, 100]]);
  });

  it('開いたポリラインの最初と最後の区間 → 角を作って閉じる', () => {
    const pl = poly([[0, 80], [0, 0], [100, 0], [20, 100]]);
    const r = only(cornerAny(pl, { x: 0, y: 40 }, pl, { x: 60, y: 50 }, fil(0))) as PolylineEntity;
    expect(r.closed).toBe(true);
    expect(xy(r)).toEqual([[0, 125], [0, 0], [100, 0]]);
  });

  it('できないとき: 同じ区間・離れた区間・円弧の区間（隣り合わない）・面取り・半径が大きすぎる', () => {
    const pl = poly([[0, 0], [100, 0], [100, 100], [0, 100], [0, 200, 1], [50, 200]]);
    expect(typeof cornerAny(pl, { x: 50, y: 0 }, pl, { x: 60, y: 0 }, fil(5))).toBe('string');
    expect(typeof cornerAny(pl, { x: 50, y: 0 }, pl, { x: 50, y: 100 }, fil(5))).toBe('string');
    expect(typeof cornerAny(pl, { x: 25, y: 176 }, pl, { x: 100, y: 50 }, fil(5))).toBe('string');
    expect(typeof cornerAny(pl, { x: 25, y: 176 }, pl, { x: 0, y: 150 }, { k: 'chamfer', d1: 5, d2: 5 })).toBe('string');
    // 隣り合う直線と円弧の区間は 0.42.0 から丸められる
    expect(typeof cornerAny(pl, { x: 25, y: 176 }, pl, { x: 0, y: 150 }, fil(5))).toBe('object');
    expect(typeof cornerAny(pl, { x: 50, y: 0 }, pl, { x: 100, y: 50 }, fil(500))).toBe('string');
  });
});

describe('別の図形どうし → 1 本のポリラインにつなぐ', () => {
  it('ポリラインの端の区間と線を、角でつないで 1 本に（線は消える）', () => {
    const pl = poly([[0, -50], [0, 0], [100, 0]]);
    const ln = line(120, 20, 120, 100);
    const r = cornerAny(pl, { x: 50, y: 0 }, ln, { x: 120, y: 60 }, fil(0)) as CornerEdit;
    expect(r.remove).toEqual([ln]);
    expect(r.add).toEqual([]);
    expect(r.replace[0][0]).toBe(pl);
    expect(r.replace[0][1].id).toBe(pl.id);
    expect(xy(r.replace[0][1])).toEqual([[0, -50], [0, 0], [120, 0], [120, 100]]);
    const r10 = only(cornerAny(pl, { x: 50, y: 0 }, ln, { x: 120, y: 60 }, fil(10)));
    expect(xy(r10)).toEqual([[0, -50], [0, 0], [110, 0], [120, 10], [120, 100]]);
    expect(bulges(r10)).toEqual([0, 0, Q, 0, 0]);
  });

  it('線を先に選ぶと、線の側から始まるポリラインになる。最初の区間も使える', () => {
    const pl = poly([[100, 0], [0, 0], [0, -50]]);
    const ln = line(120, 20, 120, 100);
    const r = cornerAny(ln, { x: 120, y: 60 }, pl, { x: 50, y: 0 }, cha(5, 10)) as CornerEdit;
    expect(r.replace[0][1].id).toBe(pl.id);
    expect(r.remove).toEqual([ln]);
    expect(xy(r.replace[0][1])).toEqual([[120, 100], [120, 5], [110, 0], [0, 0], [0, -50]]);
  });

  it('ポリラインどうしもつなげる。真ん中の区間・閉じたポリラインはできない', () => {
    const a = poly([[0, 0], [100, 0]]);
    const b = poly([[150, 50], [150, 200], [300, 200]]);
    const r = cornerAny(a, { x: 50, y: 0 }, b, { x: 150, y: 100 }, fil(0)) as CornerEdit;
    expect(r.remove).toEqual([b]);
    expect(xy(r.replace[0][1])).toEqual([[0, 0], [150, 0], [150, 200], [300, 200]]);
    const mid = poly([[0, 50], [0, 0], [100, 0], [100, 50]]);
    expect(typeof cornerAny(mid, { x: 50, y: 0 }, line(200, -10, 200, 10), { x: 200, y: 5 }, fil(0))).toBe('string');
    const sq = poly([[0, 0], [10, 0], [10, 10]], true);
    expect(typeof cornerAny(sq, { x: 5, y: 0 }, line(20, -10, 20, 10), { x: 20, y: 5 }, fil(0))).toBe('string');
  });

  it('線どうしは今までどおり（円弧を別の図形として足す）', () => {
    const h = line(0, 0, 100, 0);
    const v = line(120, 20, 120, 100);
    const r = cornerAny(h, { x: 50, y: 0 }, v, { x: 120, y: 60 }, fil(10)) as CornerEdit;
    expect(r.replace.map(([, e]) => e.type)).toEqual(['line', 'line']);
    expect(r.add[0].type).toBe('arc');
    expect((r.add[0] as ArcEntity).r).toBe(10);
    // 線と円は 0.37.0 からつなげる（円はそのまま、円弧を足す。くわしくは arcfillet.test.ts）
    const withCircle = cornerAny(h, { x: 50, y: 0 }, { ...baseProps(), type: 'circle', c: { x: 0, y: 0 }, r: 5 }, { x: 5, y: 0 }, fil(1)) as CornerEdit;
    expect(withCircle.add.map((e) => e.type)).toEqual(['arc']);
    expect(withCircle.replace.map(([, e]) => e.type)).toEqual(['line']);
  });
});

describe('ポリライン(P): すべての角をまとめて', () => {
  const rect = () => poly([[0, 0], [100, 0], [100, 50], [0, 50]], true);

  it('長方形の 4 つの角を丸める', () => {
    const r = cornerPolylineAll(rect(), fil(10));
    if (typeof r === 'string') throw new Error(r);
    expect(r.done).toBe(4);
    expect(r.short).toBe(0);
    expect(xy(r.result)).toEqual([[0, 10], [10, 0], [90, 0], [100, 10], [100, 40], [90, 50], [10, 50], [0, 40]]);
    expect(bulges(r.result)).toEqual([Q, 0, Q, 0, Q, 0, Q, 0]);
    expect(r.result.closed).toBe(true);
  });

  it('区間が短くてできない角は数えて残す', () => {
    const r = cornerPolylineAll(rect(), fil(30));
    if (typeof r === 'string') throw new Error(r);
    expect(r.done).toBe(2);
    expect(r.short).toBe(2);
    expect(typeof cornerPolylineAll(rect(), fil(80))).toBe('string');
  });

  it('面取り・開いたポリライン', () => {
    const r = cornerPolylineAll(poly([[0, 0], [100, 0], [100, 100], [200, 100]]), cha(5, 5));
    if (typeof r === 'string') throw new Error(r);
    expect(r.done).toBe(2);
    expect(xy(r.result)).toEqual([[0, 0], [95, 0], [100, 5], [100, 95], [105, 100], [200, 100]]);
  });

  it('角の円弧を置き換える。半径 0 なら角に戻す（円弧だけの区間はそのまま）', () => {
    const rounded = cornerPolylineAll(rect(), fil(10));
    if (typeof rounded === 'string') throw new Error(rounded);
    const again = cornerPolylineAll(rounded.result, fil(20));
    if (typeof again === 'string') throw new Error(again);
    expect(again.done).toBe(4);
    expect(xy(again.result)).toEqual([[0, 20], [20, 0], [80, 0], [100, 20], [100, 30], [80, 50], [20, 50], [0, 30]]);
    const sharp = cornerPolylineAll(rounded.result, fil(0));
    if (typeof sharp === 'string') throw new Error(sharp);
    expect(xy(sharp.result)).toEqual([[0, 0], [100, 0], [100, 50], [0, 50]]);
    expect(typeof cornerPolylineAll(rect(), fil(0))).toBe('string');
    // ドーナツ形（円弧 2 つ）は角がない
    expect(typeof cornerPolylineAll(poly([[0, 0, 1], [10, 0, 1]], true), fil(1))).toBe('string');
  });
});
