import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { DEFAULT_DIM_STYLE } from '../src/core/dimension.ts';
import { baseProps, type ArcEntity, type CircleEntity, type Entity, type LineEntity, type PolylineEntity } from '../src/core/entities.ts';
import {
  breakEntity,
  dividePoints,
  donutVertices,
  joinEntities,
  lengthenEntity,
  measurePoints,
  overkill,
  pathOf,
  stretchEntities,
} from '../src/core/modify2.ts';

const line = (x1: number, y1: number, x2: number, y2: number, extra: Partial<LineEntity> = {}): LineEntity => ({
  ...baseProps(),
  type: 'line',
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
  ...extra,
});
const arc = (cx: number, cy: number, r: number, a0deg: number, a1deg: number): ArcEntity => ({
  ...baseProps(),
  type: 'arc',
  c: { x: cx, y: cy },
  r,
  a0: (a0deg * Math.PI) / 180,
  a1: (a1deg * Math.PI) / 180,
});
const circle = (cx: number, cy: number, r: number): CircleEntity => ({ ...baseProps(), type: 'circle', c: { x: cx, y: cy }, r });
const close = (a: number, b: number): void => expect(a).toBeCloseTo(b, 6);

describe('部分削除', () => {
  it('線の 2 点の間を消すと 2 本に分かれる', () => {
    const l = line(0, 0, 100, 0);
    const r = breakEntity(l, { x: 30, y: 1 }, { x: 60, y: -1 }) as LineEntity[];
    expect(r).toHaveLength(2);
    expect(r[0].id).toBe(l.id);
    close(r[0].p2.x, 30);
    close(r[1].p1.x, 60);
    close(r[1].p2.x, 100);
  });
  it('端の外まで指定すると片側だけ残る', () => {
    const r = breakEntity(line(0, 0, 100, 0), { x: 70, y: 0 }, { x: 150, y: 0 }) as LineEntity[];
    expect(r).toHaveLength(1);
    close(r[0].p2.x, 70);
  });
  it('点で分割すると 2 本になり、端では分けられない', () => {
    const r = breakEntity(line(0, 0, 100, 0), { x: 40, y: 0 }, { x: 40, y: 0 }) as LineEntity[];
    expect(r).toHaveLength(2);
    close(r[0].p2.x, 40);
    close(r[1].p1.x, 40);
    expect(typeof breakEntity(line(0, 0, 100, 0), { x: 0, y: 0 }, { x: 0, y: 0 })).toBe('string');
  });
  it('円は 1 点目から 2 点目へ反時計回りの部分を消して円弧にする', () => {
    const c = circle(0, 0, 10);
    const r = breakEntity(c, { x: 10, y: 0 }, { x: 0, y: 10 }) as ArcEntity[];
    expect(r).toHaveLength(1);
    expect(r[0].type).toBe('arc');
    // 残るのは 90° → 360°
    close(Math.cos(r[0].a0), 0);
    close(Math.sin(r[0].a0), 1);
    close(Math.cos(r[0].a1), 1);
    expect(typeof breakEntity(c, { x: 10, y: 0 }, { x: 10, y: 0 })).toBe('string');
  });
  it('円弧の途中を消す', () => {
    const r = breakEntity(arc(0, 0, 10, 0, 180), { x: 10 * Math.cos(Math.PI / 4), y: 10 * Math.sin(Math.PI / 4) }, { x: 0, y: 10 }) as ArcEntity[];
    expect(r).toHaveLength(2);
    close(r[0].a1, Math.PI / 4);
    close(r[1].a0, Math.PI / 2);
    close(r[1].a1, Math.PI);
  });
  it('ふくらみのあるポリラインを分けても形が変わらない', () => {
    const pl: PolylineEntity = {
      ...baseProps(),
      type: 'polyline',
      vertices: [
        { x: 0, y: 0, bulge: 0 },
        { x: 10, y: 0, bulge: 1 },
        { x: 10, y: 10, bulge: 0 },
      ],
      closed: false,
      width: 0,
    };
    const before = pathOf(pl)!.length;
    const r = breakEntity(pl, { x: 15, y: 5 }, { x: 15, y: 5 }) as PolylineEntity[];
    expect(r).toHaveLength(2);
    const after = r.reduce((s, e) => s + pathOf(e)!.length, 0);
    close(after, before);
    close(r[0].vertices[r[0].vertices.length - 1].x, 15);
    close(r[0].vertices[r[0].vertices.length - 1].y, 5);
  });
});

describe('長さ変更', () => {
  it('線を増分・全体・パーセントで変える（クリックに近い端）', () => {
    const l = line(0, 0, 100, 0);
    close((lengthenEntity(l, { x: 90, y: 0 }, { k: 'delta', v: 20 }) as LineEntity).p2.x, 120);
    close((lengthenEntity(l, { x: 10, y: 0 }, { k: 'delta', v: 20 }) as LineEntity).p1.x, -20);
    close((lengthenEntity(l, { x: 90, y: 0 }, { k: 'total', v: 50 }) as LineEntity).p2.x, 50);
    close((lengthenEntity(l, { x: 90, y: 0 }, { k: 'percent', v: 150 }) as LineEntity).p2.x, 150);
    expect(typeof lengthenEntity(l, { x: 90, y: 0 }, { k: 'delta', v: -100 })).toBe('string');
  });
  it('円弧の端を伸ばす', () => {
    const a = arc(0, 0, 10, 0, 90);
    const r = lengthenEntity(a, { x: 0, y: 10 }, { k: 'delta', v: (10 * Math.PI) / 2 }) as ArcEntity;
    close(r.a1, Math.PI);
  });
});

describe('等分割・計測', () => {
  it('線を 4 等分すると点は 3 個、円は 4 個', () => {
    const d = dividePoints(pathOf(line(0, 0, 100, 0))!, 4);
    expect(d.map((m) => Math.round(m.p.x))).toEqual([25, 50, 75]);
    expect(dividePoints(pathOf(circle(0, 0, 10))!, 4)).toHaveLength(4);
  });
  it('計測は端から決めた間隔で点を置く（終点の側からも）', () => {
    const path = pathOf(line(0, 0, 100, 0))!;
    expect(measurePoints(path, 30, false).map((m) => Math.round(m.p.x))).toEqual([30, 60, 90]);
    expect(measurePoints(path, 30, true).map((m) => Math.round(m.p.x))).toEqual([70, 40, 10]);
  });
});

describe('結合', () => {
  it('同じ直線上の線は 1 本になる（すき間があっても）', () => {
    const r = joinEntities([line(0, 0, 10, 0), line(20, 0, 30, 0), line(5, 0, 12, 0)]);
    expect(typeof r).not.toBe('string');
    if (typeof r === 'string') return;
    expect(r.add).toHaveLength(1);
    const l = r.add[0] as LineEntity;
    close(Math.min(l.p1.x, l.p2.x), 0);
    close(Math.max(l.p1.x, l.p2.x), 30);
  });
  it('端がつながる線と円弧はポリラインになり、閉じれば閉じたポリライン', () => {
    const list: Entity[] = [line(0, 0, 10, 0), line(10, 10, 10, 0), arc(5, 10, 5, 0, 180), line(0, 10, 0, 0)];
    const r = joinEntities(list);
    if (typeof r === 'string') throw new Error(r);
    expect(r.add).toHaveLength(1);
    const pl = r.add[0] as PolylineEntity;
    expect(pl.type).toBe('polyline');
    expect(pl.closed).toBe(true);
    expect(pl.vertices).toHaveLength(4);
    // 周の長さ = 10 + 10 + π·5 + 10
    close(pathOf(pl)!.length, 30 + Math.PI * 5);
  });
  it('同じ円の上の円弧がすき間なくつながれば円', () => {
    const r = joinEntities([arc(0, 0, 5, 0, 180), arc(0, 0, 5, 180, 360)]);
    if (typeof r === 'string') throw new Error(r);
    expect(r.add[0].type).toBe('circle');
  });
});

describe('ストレッチ', () => {
  it('窓の中の端点・頂点だけが動き、全部入った図形は移動する', () => {
    const doc = new CadDocument();
    const l = line(0, 0, 100, 0);
    const inside = line(95, 5, 98, 5);
    const pl: PolylineEntity = {
      ...baseProps(),
      type: 'polyline',
      vertices: [
        { x: 0, y: 20, bulge: 0 },
        { x: 100, y: 20, bulge: 0 },
      ],
      closed: false,
      width: 0,
    };
    const outside = line(0, 50, 10, 50);
    const box = { minX: 90, minY: -10, maxX: 110, maxY: 30 };
    const pairs = stretchEntities([l, inside, pl, outside], box, { x: 10, y: 0 }, doc, DEFAULT_DIM_STYLE);
    expect(pairs).toHaveLength(3);
    const m = new Map(pairs.map(([a, b]) => [a.id, b]));
    const nl = m.get(l.id) as LineEntity;
    close(nl.p1.x, 0);
    close(nl.p2.x, 110);
    const ni = m.get(inside.id) as LineEntity;
    close(ni.p1.x, 105);
    const np = m.get(pl.id) as PolylineEntity;
    close(np.vertices[0].x, 0);
    close(np.vertices[1].x, 110);
  });
});

describe('重複の削除', () => {
  it('同じ図形は 1 つにし、重なる線はまとめる', () => {
    const a = line(0, 0, 10, 0);
    const b = line(10, 0, 0, 0); // 向きが逆でも同じ
    const c = line(5, 0, 20, 0);
    const d = line(5, 0, 20, 0, { layer: 'OTHER' }); // レイヤーが違うのでそのまま
    const r = overkill([a, b, c, d]);
    expect(r.dup).toBe(1);
    expect(r.merged).toBe(1);
    expect(r.replace).toHaveLength(1);
    const merged = r.replace[0][1] as LineEntity;
    close(Math.min(merged.p1.x, merged.p2.x), 0);
    close(Math.max(merged.p1.x, merged.p2.x), 20);
    expect(r.remove.map((e) => e.id).sort()).toEqual([b.id, c.id].sort());
  });
});

describe('ドーナツ', () => {
  it('内径 10・外径 20 は、半径 7.5・幅 5 の閉じたポリライン', () => {
    const d = donutVertices({ x: 0, y: 0 }, 10, 20);
    expect(d.width).toBe(5);
    close(d.vertices[1].x - d.vertices[0].x, 15);
    expect(d.vertices.every((v) => v.bulge === 1)).toBe(true);
  });
});

describe('ブロック作成の保存', () => {
  it('作ったブロックと結合したポリラインを DXF R12 に保存して読み直せる', async () => {
    const { writeDxfR12 } = await import('../src/io/dxf/writer.ts');
    const { readDxf } = await import('../src/io/dxf/reader.ts');
    const doc = new CadDocument();
    doc.blocks.set('部品A', { name: '部品A', base: { x: 5, y: 5 }, flags: 0, entities: [circle(5, 5, 3), line(0, 0, 10, 10)] });
    const j = joinEntities([line(0, 0, 10, 0), arc(10, 5, 5, -90, 90)]);
    if (typeof j === 'string') throw new Error(j);
    doc.entities.push(...j.add, {
      ...baseProps(),
      type: 'insert',
      block: '部品A',
      p: { x: 100, y: 0 },
      sx: 2,
      sy: 2,
      rotation: 0,
      cols: 1,
      rows: 1,
      colSpacing: 0,
      rowSpacing: 0,
      attribs: [],
    });
    const back = readDxf(writeDxfR12(doc, { encoding: 'shift_jis' })).doc;
    const b = back.getBlock('部品A')!;
    expect(b.entities.map((e) => e.type).sort()).toEqual(['circle', 'line']);
    const ins = back.entities.find((e) => e.type === 'insert');
    expect(ins && ins.type === 'insert' && ins.block).toBe('部品A');
    const pl = back.entities.find((e) => e.type === 'polyline') as PolylineEntity;
    close(pathOf(pl)!.length, 10 + Math.PI * 5);
  });
});
