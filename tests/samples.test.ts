import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { InsertEntity, TextEntity } from '../src/core/entities.ts';
import { boxValid } from '../src/core/bbox.ts';
import { entitiesBBox } from '../src/core/prims.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';
import { parsePointInput } from '../src/tools/input.ts';

const load = (name: string) => new Uint8Array(readFileSync(new URL(`../public/samples/${name}`, import.meta.url)));

describe('サンプル図面', () => {
  it('部品図（R12・Shift_JIS）をすべて読める', () => {
    const { doc, report } = readDxf(load('sample-r12.dxf'));
    expect(report.encoding).toBe('shift_jis');
    expect(report.unsupported).toEqual({});
    expect(doc.getLayer('中心線')?.lineType).toBe('CENTER');
    expect(doc.getBlock('穴')?.entities.length).toBe(3);
    const texts = doc.entities.filter((e): e is TextEntity => e.type === 'text').map((t) => t.value);
    expect(texts).toContain('取付プレート（サンプル）');
    expect(texts).toContain('2. 指示なき角部は R10 とする');
    expect(boxValid(entitiesBBox(doc.entities, doc))).toBe(true);
  });

  it('平面図（2007・UTF-8）をすべて読める', () => {
    const { doc, report } = readDxf(load('sample-2007.dxf'));
    expect(report.encoding).toBe('utf-8');
    expect(report.unsupported).toEqual({});
    expect(report.counts.HATCH).toBe(5);
    const ins = doc.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    expect(ins.attribs[0].value).toBe('サンプル平面図 S=1:100');
  });

  it('平面図を R12 に変換しても図形が失われない', () => {
    const { doc } = readDxf(load('sample-2007.dxf'));
    const back = readDxf(writeDxfR12(doc)).doc;
    expect(back.entities.length).toBeGreaterThanOrEqual(doc.entities.length);
    const a = entitiesBBox(doc.entities, doc);
    const b = entitiesBBox(back.entities, back);
    expect(b.minX).toBeCloseTo(a.minX, 3);
    expect(b.maxY).toBeCloseTo(a.maxY, 3);
  });
});

describe('座標入力', () => {
  const base = { x: 10, y: 20 };
  it('絶対・相対・極座標', () => {
    expect(parsePointInput('100,50', base, null)).toEqual({ x: 100, y: 50 });
    expect(parsePointInput('@5,-5', base, null)).toEqual({ x: 15, y: 15 });
    const p = parsePointInput('@10<90', base, null)!;
    expect(p.x).toBeCloseTo(10);
    expect(p.y).toBeCloseTo(30);
  });
  it('全角で入力しても読める', () => {
    expect(parsePointInput('＠１００，０', base, null)).toEqual({ x: 110, y: 20 });
  });
  it('数値だけならカーソルの方向へその距離', () => {
    const p = parsePointInput('50', base, { x: 10, y: 1000 }, false)!;
    expect(p.x).toBeCloseTo(10);
    expect(p.y).toBeCloseTo(70);
    const q = parsePointInput('50', base, { x: 200, y: 25 }, true)!;
    expect(q).toEqual({ x: 60, y: 20 });
  });
});
