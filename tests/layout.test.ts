import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, type Entity, type ViewportEntity } from '../src/core/entities.ts';
import { History } from '../src/core/history.ts';
import { apply } from '../src/core/geometry.ts';
import {
  ensureLayouts,
  fitViewport,
  inSpace,
  newLayout,
  parseScale,
  scaleText,
  viewportMatrix,
  viewportScaleDenom,
  withScale,
} from '../src/core/layout.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { dxfR12LayoutNotes, writeDxfR12 } from '../src/io/dxf/writer.ts';
import { defaultPlotSettings, layoutPlot, MONO_METRICS, recordDrawing } from '../src/plot/plot.ts';

const line = (x1: number, y1: number, x2: number, y2: number, extra: Partial<Entity> = {}): Entity =>
  ({ ...baseProps(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra }) as Entity;

const vp = (layout: string, c: { x: number; y: number }, w: number, h: number, denom: number, viewCenter = { x: 0, y: 0 }): ViewportEntity => ({
  ...baseProps(),
  paperSpace: true,
  layout,
  type: 'viewport',
  c,
  w,
  h,
  viewCenter,
  viewHeight: h * denom,
  twist: 0,
  on: true,
});

/** モデルに 10000 × 5000 の四角、レイアウト1（A3）に 1:100 のビューポートと図枠の線 */
function sample(): CadDocument {
  const d = new CadDocument();
  d.entities.push(line(0, 0, 10000, 0), line(10000, 0, 10000, 5000), line(0, 5000, 10000, 5000));
  d.layouts.push(newLayout('レイアウト1'));
  d.entities.push(line(10, 10, 410, 10, { paperSpace: true, layout: 'レイアウト1' }));
  d.entities.push(vp('レイアウト1', { x: 210, y: 148.5 }, 200, 100, 100, { x: 5000, y: 2500 }));
  return d;
}

describe('レイアウトの計算', () => {
  it('縮尺の入力と表示', () => {
    expect(parseScale('100')).toBe(100);
    expect(parseScale('1/50')).toBe(50);
    expect(parseScale('1:200')).toBe(200);
    expect(parseScale('２:１')).toBe(0.5);
    expect(parseScale('abc')).toBeNull();
    expect(scaleText(100)).toBe('1:100');
    expect(scaleText(0.5)).toBe('2:1');
  });

  it('ビューポートの変換: 見せる中心が枠の中心に、縮尺どおりに写る', () => {
    const v = vp('L', { x: 210, y: 148.5 }, 200, 100, 100, { x: 5000, y: 2500 });
    const m = viewportMatrix(v);
    const c = apply(m, { x: 5000, y: 2500 });
    expect(c.x).toBeCloseTo(210);
    expect(c.y).toBeCloseTo(148.5);
    const p = apply(m, { x: 6000, y: 2500 });
    expect(p.x).toBeCloseTo(220);
    expect(viewportScaleDenom(withScale(v, 50))).toBeCloseTo(50);
  });

  it('モデル全体に合わせると、収まる標準の縮尺になる', () => {
    const v = fitViewport(vp('L', { x: 0, y: 0 }, 200, 100, 1), { minX: 0, minY: 0, maxX: 10000, maxY: 5000 });
    expect(viewportScaleDenom(v)).toBe(100);
    expect(v.viewCenter).toEqual({ x: 5000, y: 2500 });
  });

  it('レイアウトがない図面には既定のものを作り、空間で分ける', () => {
    const d = new CadDocument();
    d.entities.push(line(0, 0, 1, 1), line(0, 0, 1, 1, { paperSpace: true }));
    ensureLayouts(d);
    expect(d.layouts.map((l) => l.name)).toEqual(['レイアウト1']);
    expect(d.entities.filter((e) => inSpace(e, null)).length).toBe(1);
    expect(d.entities.filter((e) => inSpace(e, 'レイアウト1')).length).toBe(1);
  });

  it('レイアウトの一覧の変更を元に戻せる', () => {
    const d = sample();
    const h = new History(d);
    h.run('追加', (ed) => ed.setLayouts([...d.layouts, newLayout('レイアウト2', 'A4', false)]));
    expect(d.layouts.length).toBe(2);
    expect(d.layouts[1].paperW).toBe(210);
    h.undo();
    expect(d.layouts.length).toBe(1);
    h.redo();
    expect(d.layouts.length).toBe(2);
  });
});

describe('DXF のレイアウト', () => {
  it('R12 に書いて読み直すと、用紙・ビューポート・ペーパー空間の図形が戻る', () => {
    const bytes = writeDxfR12(sample(), { encoding: 'shift_jis' });
    const { doc, report } = readDxf(bytes);
    expect(report.warnings.join()).not.toContain('非表示');
    expect(doc.layouts.length).toBe(1);
    const L = doc.layouts[0];
    expect(L.paperW).toBeCloseTo(420);
    expect(L.paperH).toBeCloseTo(297);
    const paper = doc.entities.filter((e) => e.paperSpace);
    // 用紙全体のビューポート（番号 1）は読み込まない
    const vps = paper.filter((e): e is ViewportEntity => e.type === 'viewport');
    expect(vps.length).toBe(1);
    expect(vps[0].w).toBeCloseTo(200);
    expect(viewportScaleDenom(vps[0])).toBeCloseTo(100);
    expect(vps[0].viewCenter.x).toBeCloseTo(5000);
    expect(paper.filter((e) => e.type === 'line').length).toBe(1);
    expect(paper.every((e) => e.layout === L.name)).toBe(true);
    expect(doc.entities.filter((e) => !e.paperSpace).length).toBe(3);
  });

  it('2 つ目以降のレイアウトは R12 に入らないことを知らせる', () => {
    const d = sample();
    d.layouts.push(newLayout('レイアウト2'));
    expect(dxfR12LayoutNotes(d)).toEqual([]);
    d.entities.push(line(0, 0, 5, 5, { paperSpace: true, layout: 'レイアウト2' }));
    expect(dxfR12LayoutNotes(d)[0]).toContain('レイアウト2');
  });

  it('R2000 以降の形（LAYOUT・ブロックの記録・*Paper_Space0）を読む', () => {
    const pairs: [number, string | number][] = [
      [0, 'SECTION'], [2, 'TABLES'],
      [0, 'TABLE'], [2, 'LAYER'],
      [0, 'LAYER'], [5, '10'], [2, '0'], [70, 0], [62, 7], [6, 'CONTINUOUS'],
      [0, 'LAYER'], [5, '11'], [2, '寸法'], [70, 0], [62, 1], [6, 'CONTINUOUS'],
      [0, 'ENDTAB'],
      [0, 'TABLE'], [2, 'BLOCK_RECORD'],
      [0, 'BLOCK_RECORD'], [5, '1F'], [2, '*Model_Space'],
      [0, 'BLOCK_RECORD'], [5, '1B'], [2, '*Paper_Space'],
      [0, 'BLOCK_RECORD'], [5, '20'], [2, '*Paper_Space0'],
      [0, 'ENDTAB'],
      [0, 'ENDSEC'],
      [0, 'SECTION'], [2, 'BLOCKS'],
      [0, 'BLOCK'], [5, '30'], [330, '20'], [8, '0'], [2, '*Paper_Space0'], [70, 0], [10, 0], [20, 0], [30, 0],
      [0, 'LINE'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 100], [21, 0], [31, 0],
      [0, 'VIEWPORT'], [8, '0'], [10, 148.5], [20, 105], [30, 0], [40, 400], [41, 300], [68, 1], [69, 1], [12, 0], [22, 0], [45, 300], [90, 0],
      [0, 'VIEWPORT'], [8, '0'], [10, 100], [20, 100], [30, 0], [40, 100], [41, 80], [68, 2], [69, 2], [12, 500], [22, 400], [45, 4000], [90, 16384], [331, '11'],
      [0, 'ENDBLK'], [8, '0'],
      [0, 'ENDSEC'],
      [0, 'SECTION'], [2, 'ENTITIES'],
      [0, 'LINE'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 1000], [21, 1000], [31, 0],
      [0, 'CIRCLE'], [8, '0'], [67, 1], [10, 50], [20, 50], [30, 0], [40, 5],
      [0, 'ENDSEC'],
      [0, 'SECTION'], [2, 'OBJECTS'],
      [0, 'LAYOUT'], [5, '40'], [330, '1A'], [100, 'AcDbPlotSettings'], [1, ''], [40, 0], [41, 0], [42, 0], [43, 0], [44, 420], [45, 297], [73, 0],
      [100, 'AcDbLayout'], [1, '平面図'], [70, 1], [71, 1], [10, 0], [20, 0], [11, 420], [21, 297], [330, '1B'],
      [0, 'LAYOUT'], [5, '41'], [330, '1A'], [100, 'AcDbPlotSettings'], [1, ''], [40, 5], [41, 5], [42, 5], [43, 5], [44, 210], [45, 297], [73, 1],
      [100, 'AcDbLayout'], [1, '詳細図'], [70, 1], [71, 2], [10, 0], [20, 0], [11, 12], [21, 9], [330, '20'],
      [0, 'LAYOUT'], [5, '42'], [330, '1A'], [100, 'AcDbPlotSettings'], [1, ''], [44, 0], [45, 0],
      [100, 'AcDbLayout'], [1, 'Model'], [70, 1], [71, 0], [330, '1F'],
      [0, 'ENDSEC'],
      [0, 'EOF'],
    ];
    const text = pairs.map(([c, v]) => `${c}\n${v}`).join('\n');
    const { doc } = readDxf(text);
    expect(doc.layouts.map((l) => l.name)).toEqual(['平面図', '詳細図']);
    // 73=1（90 度回転）なので、幅と高さを入れ替える
    expect(doc.layouts[1].paperW).toBeCloseTo(297);
    expect(doc.layouts[1].paperH).toBeCloseTo(210);
    expect(doc.layouts[1].paperX).toBeCloseTo(-5);
    const a = doc.entities.filter((e) => inSpace(e, '平面図'));
    expect(a.map((e) => e.type)).toEqual(['circle']);
    const b = doc.entities.filter((e) => inSpace(e, '詳細図'));
    expect(b.map((e) => e.type).sort()).toEqual(['line', 'viewport']);
    const v = b.find((e): e is ViewportEntity => e.type === 'viewport')!;
    expect(v.locked).toBe(true);
    expect(v.frozenLayers).toEqual(['寸法']);
    expect(viewportScaleDenom(v)).toBeCloseTo(50);
    expect(doc.entities.filter((e) => inSpace(e, null)).length).toBe(1);
  });
});

describe('レイアウトの印刷', () => {
  it('用紙に 1:1 で、ビューポートの中身は枠で切り取って置く', () => {
    const d = sample();
    const rec = recordDrawing(d, undefined, 'レイアウト1');
    expect(rec.layout?.name).toBe('レイアウト1');
    expect(rec.parts?.length).toBe(1);
    const s = defaultPlotSettings(rec);
    expect(s).toMatchObject({ paper: 'A3', landscape: true, area: 'layout', scale: 1 });
    const page = layoutPlot(rec, s, MONO_METRICS)!;
    expect(page.width).toBe(420);
    expect(page.strokes.length).toBeGreaterThan(0);
    // モデル空間の印刷には、ペーパー空間の図形が入らない
    const m = recordDrawing(d);
    expect(m.extents.maxX).toBeCloseTo(10000);
    expect(m.layout).toBeUndefined();
  });
});
