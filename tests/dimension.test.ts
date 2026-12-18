import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import {
  angularDim,
  autoLinearAngle,
  continueBase,
  DEFAULT_DIM_STYLE,
  formatDimValue,
  linearDim,
  makeDimension,
  radialDim,
  sanitizeDimStyle,
  type DimShape,
} from '../src/core/dimension.ts';
import { baseProps, type DimensionEntity, type Entity, type LineEntity, type TextEntity } from '../src/core/entities.ts';
import { translate } from '../src/core/geometry.ts';
import { transformEntity } from '../src/core/transform.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';
import { readJww } from '../src/io/jww/reader.ts';
import { writeJww } from '../src/io/jww/writer.ts';

const st = { ...DEFAULT_DIM_STYLE };
const textOf = (s: DimShape): TextEntity => s.parts.find((p) => p.type === 'text') as TextEntity;
const close = (a: { x: number; y: number }, x: number, y: number) => {
  expect(a.x).toBeCloseTo(x, 9);
  expect(a.y).toBeCloseTo(y, 9);
};

describe('寸法の形', () => {
  it('長さ寸法（水平）: 寸法線・補助線・矢印・寸法値', () => {
    const s = linearDim({ x: 0, y: 0 }, { x: 100, y: 20 }, { x: 50, y: -30 }, 0, st)!;
    expect(s.measurement).toBe(100);
    expect(textOf(s).value).toBe('100');
    const lines = s.parts.filter((p) => p.type === 'line') as LineEntity[];
    // 先頭は寸法線（y = -30）
    close(lines[0].p1, 0, -30);
    close(lines[0].p2, 100, -30);
    // 補助線は測る点から 1 離れ、寸法線の 2 先まで
    close(lines[1].p1, 0, -1);
    close(lines[1].p2, 0, -32);
    close(lines[2].p1, 100, 19);
    close(lines[2].p2, 100, -32);
    expect(s.parts.filter((p) => p.type === 'solid')).toHaveLength(2);
    // 寸法値は寸法線の上（間 1）、下端そろえ・中央
    close(textOf(s).p, 50, -29);
    expect(textOf(s).hAlign).toBe(1);
    expect(textOf(s).vAlign).toBe(1);
    expect(s.dimType & 7).toBe(0);
    close(s.defPoint, 100, -30);
  });

  it('垂直の寸法値は、下から上へ読む向き', () => {
    const s = linearDim({ x: 0, y: 0 }, { x: 0, y: 50 }, { x: -20, y: 25 }, Math.PI / 2, { ...st, decimals: 2 })!;
    expect(textOf(s).value).toBe('50.00');
    expect(textOf(s).rotation).toBeCloseTo(Math.PI / 2, 9);
    close(textOf(s).p, -21, 25);
  });

  it('水平・垂直は寸法線の位置で決まる', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 100, y: 50 };
    expect(autoLinearAngle(a, b, { x: 50, y: 80 })).toBe(0);
    expect(autoLinearAngle(a, b, { x: 130, y: 25 })).toBeCloseTo(Math.PI / 2, 9);
  });

  it('平行寸法は 2 点を結ぶ向きに測る', () => {
    const s = linearDim({ x: 0, y: 0 }, { x: 30, y: 40 }, { x: -10, y: 10 }, 0, st, true)!;
    expect(s.measurement).toBeCloseTo(50, 9);
    expect(s.dimType & 7).toBe(1);
    expect(textOf(s).rotation).toBeCloseTo(Math.atan2(40, 30), 9);
  });

  it('全体の尺度で大きさが変わり、狭いと矢印を外に出す', () => {
    const s = linearDim({ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 1, y: 10 }, 0, { ...st, scale: 10 })!;
    expect(textOf(s).height).toBe(25);
    const line = s.parts[0] as LineEntity;
    // 寸法線が両側に矢印 2 つ分（2.5 × 10 × 2）伸びる
    close(line.p1, -50, 10);
    close(line.p2, 53, 10);
  });

  it('半径・直径', () => {
    const r = radialDim({ x: 0, y: 0 }, 10, { x: 0, y: 5 }, false, st)!;
    expect(textOf(r).value).toBe('R10');
    close(r.p15, 0, 10);
    const d = radialDim({ x: 0, y: 0 }, 10, { x: 30, y: 0 }, true, st)!;
    expect(textOf(d).value).toBe('%%c20');
    expect(d.measurement).toBe(20);
    // 円の外を指定すると、そこまで引き出す
    close((d.parts[0] as LineEntity).p1, -10, 0);
    close((d.parts[0] as LineEntity).p2, 30, 0);
    expect(d.parts.filter((p) => p.type === 'solid')).toHaveLength(2);
  });

  it('角度: 指定した位置の側の角を測る', () => {
    const h: [{ x: number; y: number }, { x: number; y: number }] = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
    const v: [{ x: number; y: number }, { x: number; y: number }] = [{ x: 0, y: 0 }, { x: 50, y: 50 }];
    const a = angularDim(h, v, { x: 30, y: 10 }, st) as DimShape;
    expect(textOf(a).value).toBe('45%%d');
    expect(a.measurement).toBeCloseTo(Math.PI / 4, 9);
    // 反対側（外側）を指定すると 135°
    const b = angularDim(h, v, { x: -30, y: 10 }, st) as DimShape;
    expect(textOf(b).value).toBe('135%%d');
    expect(typeof angularDim(h, [{ x: 0, y: 5 }, { x: 10, y: 5 }], { x: 1, y: 1 }, st)).toBe('string');
  });

  it('寸法値の桁と、壊れた設定の読み直し', () => {
    expect(formatDimValue(12.345, 1)).toBe('12.3');
    expect(formatDimValue(-0.0001, 2)).toBe('0.00');
    const s = sanitizeDimStyle({ scale: -1, textHeight: 'x', arrow: 'zzz', decimals: 2.6 });
    expect(s.scale).toBe(1);
    expect(s.textHeight).toBe(2.5);
    expect(s.arrow).toBe('arrow');
    expect(s.decimals).toBe(3);
  });
});

describe('寸法の図形', () => {
  const make = () => {
    const doc = new CadDocument();
    const d = makeDimension(doc, baseProps(), linearDim({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 20 }, 0, st)!);
    doc.entities.push(d);
    return { doc, d };
  };

  it('見た目は無名ブロックに入り、中の図形は ByBlock', () => {
    const { doc, d } = make();
    const blk = doc.getBlock(d.block)!;
    expect(blk.name).toMatch(/^\*D\d+$/);
    expect(blk.entities.every((e) => e.color === 0 && e.layer === '0')).toBe(true);
    // 2 つ目は別の名前
    const d2 = makeDimension(doc, baseProps(), linearDim({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 }, 0, st)!);
    expect(d2.block).not.toBe(d.block);
  });

  it('直列寸法の続きの情報（移動したあとも）', () => {
    const { d } = make();
    const b = continueBase(d)!;
    close(b.p, 100, 0);
    close(b.loc, 100, 20);
    expect(Math.abs(Math.cos(b.ang))).toBeCloseTo(1, 9);
    const moved = transformEntity(d, translate(5, 5)) as DimensionEntity;
    close(continueBase(moved)!.p, 105, 5);
  });

  it('DXF に保存して読み直すと、寸法と中身が残る', () => {
    const { doc } = make();
    const back = readDxf(new TextDecoder('shift_jis').decode(writeDxfR12(doc))).doc;
    const dims = back.entities.filter((e) => e.type === 'dimension') as DimensionEntity[];
    expect(dims).toHaveLength(1);
    expect(dims[0].dimType & 7).toBe(0);
    const parts = back.getBlock(dims[0].block)!.entities;
    expect(parts.map((e: Entity) => e.type).sort()).toEqual(['line', 'line', 'line', 'solid', 'solid', 'text']);
    expect((parts.find((e) => e.type === 'text') as TextEntity).value).toBe('100');
  });

  it('JWW に保存して読み直せる', () => {
    const { doc } = make();
    const { bytes } = writeJww(doc, { time: 0 });
    const back = readJww(bytes, 'a.jww').doc;
    const all = [...back.entities, ...[...back.blocks.values()].flatMap((b) => b.entities)];
    expect(all.some((e) => e.type === 'text' && (e as TextEntity).value === '100')).toBe(true);
  });
});
