import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import {
  angularDim,
  DEFAULT_DIM_STYLE,
  inferDimStyle,
  linearDim,
  makeDimension,
  radialDim,
  rebuildDimension,
  setDimText,
  type DimShape,
} from '../src/core/dimension.ts';
import { baseProps, type DimensionEntity, type HatchEntity, type TextEntity } from '../src/core/entities.ts';
import { rotateAbout, translate } from '../src/core/geometry.ts';
import { DEFAULT_HATCH, editHatch, hatchSettingsOf, makeHatch } from '../src/core/hatchmake.ts';
import { transformEntity } from '../src/core/transform.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';

const st = { ...DEFAULT_DIM_STYLE };
const textIn = (doc: CadDocument, d: DimensionEntity): TextEntity =>
  doc.getBlock(d.block)!.entities.find((x) => x.type === 'text') as TextEntity;
const dimOf = (doc: CadDocument, s: DimShape | string | null): DimensionEntity => makeDimension(doc, baseProps(), s as DimShape);
const close = (a: { x: number; y: number }, x: number, y: number) => {
  expect(a.x).toBeCloseTo(x, 6);
  expect(a.y).toBeCloseTo(y, 6);
};

describe('寸法値の書き換え', () => {
  it('文字に替え、<> で測った値を入れ、空で元に戻す', () => {
    const doc = new CadDocument();
    const d = dimOf(doc, linearDim({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 20 }, 0, st));
    const a = setDimText(doc, d, '幅 <> mm', st) as DimensionEntity;
    expect(textIn(doc, a).value).toBe('幅 100 mm');
    expect(a.text).toBe('幅 <> mm');
    const b = setDimText(doc, a, 'W=1000', st) as DimensionEntity;
    expect(textIn(doc, b).value).toBe('W=1000');
    const c = setDimText(doc, b, '', st) as DimensionEntity;
    expect(textIn(doc, c).value).toBe('100');
    expect(c.text).toBe('');
    // 元の寸法の見た目は変わらない（元に戻すため）
    expect(textIn(doc, d).value).toBe('100');
  });

  it('半径の寸法も、測った値（R 付き）に戻せる', () => {
    const doc = new CadDocument();
    const d = dimOf(doc, radialDim({ x: 0, y: 0 }, 10, { x: 3, y: 3 }, false, st));
    const a = setDimText(doc, d, '<>（参考）', st) as DimensionEntity;
    expect(textIn(doc, a).value).toBe('R10（参考）');
  });
});

describe('寸法の作り直し', () => {
  it('寸法線の位置を変えると、補助線も伸び、寸法値の書き換えは残る', () => {
    const doc = new CadDocument();
    const d0 = dimOf(doc, linearDim({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -10 }, 0, st));
    const d = setDimText(doc, d0, 'A', st) as DimensionEntity;
    const r = rebuildDimension(doc, d, st, { x: 30, y: -40 }) as DimensionEntity;
    close(r.defPoint, 100, -40);
    expect(textIn(doc, r).value).toBe('A');
    expect(r.measurement).toBe(100);
  });

  it('移動・回転したあとでも、今の位置のまま作り直せる（向きも回る）', () => {
    const doc = new CadDocument();
    const d = dimOf(doc, linearDim({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -10 }, 0, st));
    const moved = transformEntity(transformEntity(d, rotateAbout({ x: 0, y: 0 }, Math.PI / 2)), translate(5, 0)) as DimensionEntity;
    const r = rebuildDimension(doc, moved, st) as DimensionEntity;
    expect(r.blockTransform).toBeUndefined();
    expect(r.measurement).toBeCloseTo(100, 6);
    close(r.p14, 5, 100);
    close(r.defPoint, 15, 100);
  });

  it('尺度変更したあとに作り直すと、寸法値が新しい長さになる', () => {
    const doc = new CadDocument();
    const d = dimOf(doc, linearDim({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -10 }, 0, st));
    const scaled = transformEntity(d, { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }) as DimensionEntity;
    const r = rebuildDimension(doc, scaled, st) as DimensionEntity;
    expect(textIn(doc, r).value).toBe('200');
  });

  it('半径・直径・角度も今の位置のまま作り直せる', () => {
    const doc = new CadDocument();
    for (const s of [
      radialDim({ x: 0, y: 0 }, 10, { x: 30, y: 0 }, false, st),
      radialDim({ x: 0, y: 0 }, 10, { x: 3, y: 4 }, true, st),
      angularDim([{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 0, y: 0 }, { x: 50, y: 50 }], { x: 30, y: 10 }, st),
    ]) {
      const d = dimOf(doc, s);
      const r = rebuildDimension(doc, d, st) as DimensionEntity;
      expect(typeof r).toBe('object');
      expect(textIn(doc, r).value).toBe(textIn(doc, d).value);
      expect(r.textPoint.x).toBeCloseTo(d.textPoint.x, 3);
      expect(r.textPoint.y).toBeCloseTo(d.textPoint.y, 3);
    }
  });

  it('今の見た目から文字の大きさと桁を読み取る', () => {
    const doc = new CadDocument();
    const d = dimOf(doc, linearDim({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -10 }, 0, { ...st, scale: 50, decimals: 2 }));
    const s = inferDimStyle(doc, d, st);
    expect(s.scale).toBeCloseTo(50, 9);
    expect(s.decimals).toBe(2);
  });

  it('DXF から読んだ寸法も作り直せる', () => {
    const doc = new CadDocument();
    doc.entities.push(dimOf(doc, linearDim({ x: 0, y: 0 }, { x: 0, y: 80 }, { x: -20, y: 40 }, Math.PI / 2, st)));
    const back = readDxf(new TextDecoder('shift_jis').decode(writeDxfR12(doc))).doc;
    const d = back.entities[0] as DimensionEntity;
    const r = rebuildDimension(back, d, st, { x: -50, y: 0 }) as DimensionEntity;
    expect(textIn(back, r).value).toBe('80');
    close(r.defPoint, -50, 80);
  });
});

describe('ハッチングの編集', () => {
  const sq = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];

  it('今の設定を読み取り、模様・尺度を変える（境界と ID はそのまま）', () => {
    const h = makeHatch(baseProps(), [sq], { ...DEFAULT_HATCH, pattern: 'ANSI31', scale: 2, angle: 15 });
    expect(hatchSettingsOf(h)).toMatchObject({ pattern: 'ANSI31', scale: 2, angle: 15 });
    const e = editHatch(h, { ...DEFAULT_HATCH, pattern: 'NET', scale: 4, angle: 0 });
    expect(e.id).toBe(h.id);
    expect(e.loops).toBe(h.loops);
    expect(e.pattern).toBe('NET');
    expect(e.patternLines).toHaveLength(2);
    const s = editHatch(h, { ...DEFAULT_HATCH, pattern: 'SOLID' });
    expect(s.solid).toBe(true);
  });

  it('ユーザー定義の間隔・交差を読み取る', () => {
    const h = makeHatch(baseProps(), [sq], { ...DEFAULT_HATCH, pattern: 'USER', spacing: 7, angle: 30, cross: true });
    expect(hatchSettingsOf(h)).toMatchObject({ pattern: 'USER', cross: true, angle: 30 });
    expect(hatchSettingsOf(h).spacing).toBeCloseTo(7, 9);
  });

  it('一覧にない模様は、名前を残して尺度・角度だけ変える', () => {
    const h: HatchEntity = {
      ...makeHatch(baseProps(), [sq], { ...DEFAULT_HATCH, pattern: 'ANSI31' }),
      pattern: 'AR-CONC',
    };
    expect(hatchSettingsOf(h).pattern).toBe('AR-CONC');
    const e = editHatch(h, { ...DEFAULT_HATCH, pattern: 'AR-CONC', scale: 3, angle: 90 });
    expect(e.pattern).toBe('AR-CONC');
    expect(e.patternScale).toBe(3);
    const off = e.patternLines[0].offset;
    expect(Math.hypot(off.x, off.y)).toBeCloseTo(3.175 * 3, 9);
    expect(e.patternLines[0].angle).toBeCloseTo(Math.PI / 4 + Math.PI / 2, 9);
  });
});
