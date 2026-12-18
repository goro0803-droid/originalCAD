import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, type Entity } from '../src/core/entities.ts';
import { hatchSegments } from '../src/core/hatch.ts';
import {
  DEFAULT_HATCH,
  findBoundary,
  loopOfEntity,
  makeHatch,
  mergeLoops,
  patternLinesOf,
  sanitizeHatch,
  type BoundaryResult,
} from '../src/core/hatchmake.ts';
import { polyAreaLength } from '../src/core/edit.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';

const doc = new CadDocument();
const line = (x1: number, y1: number, x2: number, y2: number): Entity => ({ ...baseProps(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const rect = (x1: number, y1: number, x2: number, y2: number): Entity => ({
  ...baseProps(),
  type: 'polyline',
  vertices: [
    { x: x1, y: y1, bulge: 0 },
    { x: x2, y: y1, bulge: 0 },
    { x: x2, y: y2, bulge: 0 },
    { x: x1, y: y2, bulge: 0 },
  ],
  closed: true,
  width: 0,
});
const circle = (x: number, y: number, r: number): Entity => ({ ...baseProps(), type: 'circle', c: { x, y }, r });
const area = (l: { x: number; y: number }[]) => polyAreaLength(l, true).area;

describe('内側の点から境界を探す', () => {
  it('4本の線で囲まれた所（はみ出した線は切る）', () => {
    const ents = [line(-10, 0, 110, 0), line(100, -10, 100, 60), line(110, 50, -10, 50), line(0, 60, 0, -10)];
    const r = findBoundary({ x: 50, y: 25 }, ents, doc) as BoundaryResult;
    expect(r.loops).toHaveLength(1);
    expect(area(r.loops[0])).toBeCloseTo(5000, 6);
  });

  it('中の円は島になり、円の中をクリックすると円だけ', () => {
    const ents = [rect(0, 0, 100, 100), circle(50, 50, 10)];
    const r = findBoundary({ x: 10, y: 10 }, ents, doc) as BoundaryResult;
    expect(r.loops).toHaveLength(2);
    expect(r.islands).toBe(1);
    expect(area(r.loops[0])).toBeCloseTo(10000, 6);
    expect(area(r.loops[1])).toBeCloseTo(Math.PI * 100, 0);
    const c = findBoundary({ x: 50, y: 50 }, ents, doc) as BoundaryResult;
    expect(c.loops).toHaveLength(1);
    expect(area(c.loops[0])).toBeCloseTo(Math.PI * 100, 0);
  });

  it('重なった 2 つの矩形の、重なった部分だけ', () => {
    const r = findBoundary({ x: 75, y: 75 }, [rect(0, 0, 100, 100), rect(50, 50, 150, 150)], doc) as BoundaryResult;
    expect(r.loops).toHaveLength(1);
    expect(area(r.loops[0])).toBeCloseTo(2500, 6);
  });

  it('囲まれていない・外側の点は見つからない', () => {
    expect(typeof findBoundary({ x: 50, y: 25 }, [line(0, 0, 100, 0), line(100, 0, 100, 50), line(100, 50, 0, 50)], doc)).toBe('string');
    expect(typeof findBoundary({ x: 500, y: 25 }, [rect(0, 0, 100, 100)], doc)).toBe('string');
  });

  it('島の中をあとから足すと、島の境界が打ち消されて全部塗る', () => {
    const ents = [rect(0, 0, 100, 100), circle(50, 50, 10)];
    const a = findBoundary({ x: 10, y: 10 }, ents, doc) as BoundaryResult;
    const b = findBoundary({ x: 50, y: 50 }, ents, doc) as BoundaryResult;
    const m = mergeLoops([...a.loops, ...b.loops]);
    expect(m).toHaveLength(1);
    expect(area(m[0])).toBeCloseTo(10000, 6);
  });

  it('中に飛び出した線があっても、領域は同じ', () => {
    const r = findBoundary({ x: 20, y: 80 }, [rect(0, 0, 100, 100), line(50, 0, 50, 40)], doc) as BoundaryResult;
    expect(area(r.loops[0])).toBeCloseTo(10000, 6);
  });
});

describe('図形から境界・模様', () => {
  it('閉じた図形は境界になり、開いた線はならない', () => {
    expect(loopOfEntity(rect(0, 0, 10, 10))).toHaveLength(4);
    expect(area(loopOfEntity(circle(0, 0, 10))!)).toBeCloseTo(Math.PI * 100, 0);
    expect(loopOfEntity(line(0, 0, 1, 1))).toBeNull();
  });

  it('模様の線: ANSI31 は 45° で間隔 3.175 × 尺度、ユーザー定義の交差は 2 方向', () => {
    const l = patternLinesOf({ ...DEFAULT_HATCH, pattern: 'ANSI31', scale: 2 });
    expect(l).toHaveLength(1);
    expect(l[0].angle).toBeCloseTo(Math.PI / 4, 9);
    expect(Math.hypot(l[0].offset.x, l[0].offset.y)).toBeCloseTo(6.35, 9);
    const u = patternLinesOf({ ...DEFAULT_HATCH, pattern: 'USER', spacing: 10, angle: 30, cross: true });
    expect(u.map((x) => (x.angle * 180) / Math.PI)).toEqual([30, 120].map((v) => expect.closeTo(v, 9)));
    // 10×10 の正方形に間隔 1 の横線 → 9〜11 本
    const segs = hatchSegments([[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]], patternLinesOf({ ...DEFAULT_HATCH, pattern: 'USER', spacing: 1 }))!;
    expect(segs.length).toBeGreaterThanOrEqual(9);
    expect(segs.length).toBeLessThanOrEqual(11);
    expect(sanitizeHatch({ pattern: 'XXX', scale: -3 }, 50)).toMatchObject({ pattern: 'ANSI31', scale: 50 });
  });

  it('作ったハッチングは DXF に保存して読み直せる', () => {
    const d = new CadDocument();
    d.entities.push(makeHatch(baseProps(), [loopOfEntity(rect(0, 0, 10, 10))!], { ...DEFAULT_HATCH, pattern: 'SOLID' }));
    d.entities.push(makeHatch(baseProps(), [loopOfEntity(rect(20, 0, 30, 10))!], DEFAULT_HATCH));
    const back = readDxf(new TextDecoder('shift_jis').decode(writeDxfR12(d))).doc;
    const all = [...back.entities, ...[...back.blocks.values()].flatMap((b) => b.entities)];
    expect(all.some((e) => e.type === 'solid')).toBe(true);
    expect(all.filter((e) => e.type === 'line').length).toBeGreaterThan(3);
  });
});
