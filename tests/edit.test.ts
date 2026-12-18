import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import {
  chamferLines,
  entityArea,
  entityLength,
  explodeEntity,
  extendEntity,
  filletLines,
  polyAreaLength,
  polygonVertices,
  trimEntity,
} from '../src/core/edit.ts';
import { baseProps, type ArcEntity, type Entity, type LineEntity } from '../src/core/entities.ts';
import { readDxf } from '../src/io/dxf/reader.ts';

const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({
  ...baseProps(),
  type: 'line',
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const close = (a: { x: number; y: number }, x: number, y: number) => {
  expect(a.x).toBeCloseTo(x, 9);
  expect(a.y).toBeCloseTo(y, 9);
};

describe('トリム', () => {
  it('線: クリックした部分を、両隣の交点まで切り取る', () => {
    const target = line(0, 0, 100, 0);
    const edges = [target, line(30, -10, 30, 10), line(70, -10, 70, 10)];
    // 真ん中をクリック → 2本に分かれる
    const r = trimEntity(target, { x: 50, y: 0 }, edges) as LineEntity[];
    expect(r).toHaveLength(2);
    expect(r[0].id).toBe(target.id);
    close(r[0].p1, 0, 0);
    close(r[0].p2, 30, 0);
    close(r[1].p1, 70, 0);
    close(r[1].p2, 100, 0);
    expect(r[1].id).not.toBe(target.id);
    // 端をクリック → 端が交点まで短くなる
    const r2 = trimEntity(target, { x: 90, y: 0 }, edges) as LineEntity[];
    expect(r2).toHaveLength(1);
    close(r2[0].p1, 0, 0);
    close(r2[0].p2, 70, 0);
  });

  it('交わる図形がなければ、理由を返す', () => {
    const target = line(0, 0, 100, 0);
    expect(typeof trimEntity(target, { x: 50, y: 0 }, [target, line(0, 10, 100, 10)])).toBe('string');
  });

  it('円: 2つの交点の間（クリックした側）を切り取り、円弧にする', () => {
    const c: Entity = { ...baseProps(), type: 'circle', c: { x: 0, y: 0 }, r: 10 };
    const r = trimEntity(c, { x: 10, y: 0 }, [c, line(0, -20, 0, 20)]) as ArcEntity[];
    expect(r).toHaveLength(1);
    expect(r[0].type).toBe('arc');
    // 右半分を切ったので、左半分（90°→270°）が残る
    expect(Math.cos(r[0].a0)).toBeCloseTo(0, 9);
    expect(Math.sin(r[0].a0)).toBeCloseTo(1, 9);
    expect(Math.sin(r[0].a1)).toBeCloseTo(-1, 9);
  });

  it('円弧: ポリラインの辺でも切れる', () => {
    const a: ArcEntity = { ...baseProps(), type: 'arc', c: { x: 0, y: 0 }, r: 10, a0: 0, a1: Math.PI };
    const pl: Entity = {
      ...baseProps(),
      type: 'polyline',
      vertices: [
        { x: -20, y: 5, bulge: 0 },
        { x: 20, y: 5, bulge: 0 },
      ],
      closed: false,
      width: 0,
    };
    const r = trimEntity(a, { x: 0, y: 10 }, [a, pl]) as ArcEntity[];
    expect(r).toHaveLength(2);
    expect(r[0].a1).toBeCloseTo(Math.asin(0.5), 9);
    expect(r[1].a0).toBeCloseTo(Math.PI - Math.asin(0.5), 9);
  });
});

describe('延長', () => {
  it('線のクリックした側の端を、いちばん近い境界まで伸ばす', () => {
    const target = line(0, 0, 50, 0);
    const edges = [target, line(80, -10, 80, 10), line(120, -10, 120, 10), line(-30, -10, -30, 10)];
    const r = extendEntity(target, { x: 45, y: 0 }, edges) as LineEntity;
    close(r.p1, 0, 0);
    close(r.p2, 80, 0);
    const r2 = extendEntity(target, { x: 5, y: 0 }, edges) as LineEntity;
    close(r2.p1, -30, 0);
    expect(typeof extendEntity(target, { x: 45, y: 0 }, [target])).toBe('string');
  });

  it('円弧も伸ばせる', () => {
    const a: ArcEntity = { ...baseProps(), type: 'arc', c: { x: 0, y: 0 }, r: 10, a0: 0, a1: Math.PI / 4 };
    const r = extendEntity(a, { x: 7, y: 7 }, [a, line(0, 0, 0, 20)]) as ArcEntity;
    expect(r.a1).toBeCloseTo(Math.PI / 2, 9);
    expect(r.a0).toBe(0);
  });
});

describe('フィレット・面取り', () => {
  const h = line(0, 0, 100, 0);
  const v = line(120, 20, 120, 100);

  it('半径 0 なら角にする（はみ出し・足りない部分も直す）', () => {
    const r = filletLines(h, { x: 50, y: 0 }, v, { x: 120, y: 60 }, 0);
    if (typeof r === 'string') throw new Error(r);
    close(r.a!.p1, 0, 0);
    close(r.a!.p2, 120, 0);
    close(r.b!.p1, 120, 100);
    close(r.b!.p2, 120, 0);
    expect(r.extra).toBeNull();
  });

  it('半径を付けると、接する円弧でつなぐ', () => {
    const r = filletLines(h, { x: 50, y: 0 }, v, { x: 120, y: 60 }, 10);
    if (typeof r === 'string') throw new Error(r);
    close(r.a!.p2, 110, 0);
    close(r.b!.p2, 120, 10);
    const arc = r.extra as ArcEntity;
    close(arc.c, 110, 10);
    expect(arc.r).toBeCloseTo(10, 9);
    // 270°→360° の 90° の円弧
    expect(((arc.a1 - arc.a0 + 4 * Math.PI) % (2 * Math.PI))).toBeCloseTo(Math.PI / 2, 9);
    expect(typeof filletLines(h, { x: 50, y: 0 }, v, { x: 120, y: 60 }, 500)).toBe('string');
    expect(typeof filletLines(h, { x: 50, y: 0 }, line(0, 10, 100, 10), { x: 50, y: 10 }, 5)).toBe('string');
  });

  it('面取りは、交点からの距離の所を線で結ぶ', () => {
    const r = chamferLines(h, { x: 50, y: 0 }, v, { x: 120, y: 60 }, 5, 8);
    if (typeof r === 'string') throw new Error(r);
    close(r.a!.p2, 115, 0);
    close(r.b!.p2, 120, 8);
    const e = r.extra as LineEntity;
    close(e.p1, 115, 0);
    close(e.p2, 120, 8);
  });
});

describe('分解', () => {
  it('ポリラインは線と円弧に分ける', () => {
    const doc = new CadDocument();
    const pl: Entity = {
      ...baseProps('A'),
      type: 'polyline',
      vertices: [
        { x: 0, y: 0, bulge: 0 },
        { x: 10, y: 0, bulge: 1 },
        { x: 10, y: 10, bulge: 0 },
      ],
      closed: true,
      width: 0,
      lineWeight: 50,
    };
    const r = explodeEntity(pl, doc) as Entity[];
    expect(r.map((e) => e.type)).toEqual(['line', 'arc', 'line']);
    expect(r.every((e) => e.layer === 'A' && e.lineWeight === 50)).toBe(true);
    const arc = r[1] as ArcEntity;
    close(arc.c, 10, 5);
    expect(arc.r).toBeCloseTo(5, 9);
  });

  it('ブロック参照は、中身を置いた位置に出す。ByBlock とレイヤー 0 は参照のものになる', () => {
    const dxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'B1', '70', '0', '10', '0', '20', '0',
      '0', 'LINE', '8', '0', '62', '0', '370', '-2', '10', '0', '20', '0', '11', '10', '21', '0',
      '0', 'LINE', '8', 'KEEP', '62', '3', '10', '0', '20', '0', '11', '0', '21', '10',
      '0', 'ENDBLK', '8', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', 'L1', '62', '1', '370', '35', '2', 'B1', '10', '100', '20', '50', '41', '2', '42', '2', '50', '90',
      '0', 'INSERT', '8', 'L1', '2', 'B1', '10', '0', '20', '0', '41', '1', '42', '3',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const { doc } = readDxf(dxf);
    const r = explodeEntity(doc.entities[0], doc) as LineEntity[];
    expect(r).toHaveLength(2);
    close(r[0].p1, 100, 50);
    close(r[0].p2, 100, 70);
    expect(r[0].layer).toBe('L1');
    expect(r[0].color).toBe(1);
    expect(r[0].lineWeight).toBe(35);
    close(r[1].p2, 80, 50);
    expect(r[1].layer).toBe('KEEP');
    expect(r[1].color).toBe(3);
    // 縦横の尺度が違うものは分解しない
    expect(typeof explodeEntity(doc.entities[1], doc)).toBe('string');
    // 線は分解しない
    expect(typeof explodeEntity(r[0], doc)).toBe('string');
  });
});

describe('長さ・面積・正多角形', () => {
  it('ふくらみのあるポリラインの面積と長さ', () => {
    // 10×10 の正方形の上の辺を、外向きの半円にしたもの
    const r = polyAreaLength(
      [
        { x: 0, y: 0, bulge: 0 },
        { x: 10, y: 0, bulge: 0 },
        { x: 10, y: 10, bulge: 1 },
        { x: 0, y: 10, bulge: 0 },
      ],
      true,
    );
    expect(r.area).toBeCloseTo(100 + (Math.PI * 25) / 2, 9);
    expect(r.length).toBeCloseTo(30 + Math.PI * 5, 9);
  });

  it('円・楕円・線の面積と長さ', () => {
    expect(entityArea({ ...baseProps(), type: 'circle', c: { x: 0, y: 0 }, r: 2 })!.area).toBeCloseTo(Math.PI * 4, 9);
    const el = entityArea({ ...baseProps(), type: 'ellipse', c: { x: 0, y: 0 }, major: { x: 3, y: 0 }, ratio: 0.5, t0: 0, t1: Math.PI * 2 })!;
    expect(el.area).toBeCloseTo(Math.PI * 3 * 1.5, 9);
    expect(entityArea(line(0, 0, 1, 1))).toBeNull();
    expect(entityLength(line(0, 0, 3, 4))).toBeCloseTo(5, 9);
  });

  it('正多角形: 内接は頂点まで、外接は辺の中点までが半径', () => {
    const ins = polygonVertices({ x: 0, y: 0 }, 4, 10, true, 0);
    close(ins[0], 10, 0);
    close(ins[1], 0, 10);
    const cir = polygonVertices({ x: 0, y: 0 }, 4, 10, false, 0);
    close(cir[0], 10, 10);
    expect(polyAreaLength(cir, true).area).toBeCloseTo(400, 9);
  });
});
