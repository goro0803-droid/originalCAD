import { describe, expect, it } from 'vitest';
import { dwgLineweight } from '../src/io/dwg/convert.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { parseCtbText } from '../src/plot/ctb.ts';
import { defaultPlotSettings, layoutPlot, MONO_METRICS, recordDrawing, type PlotSettings } from '../src/plot/plot.ts';

/**
 * 線の太さのある図面。
 * レイヤー 0 は既定、THICK は 0.50 mm。ブロック B1 の中の線は ByBlock。
 * 図形（上から y = 0, 10, 20 …）:
 *   0.35 mm の線 / THICK の ByLayer の線 / 既定の線 / 0.00 mm の線 / 0.70 mm のブロック参照（中は ByBlock） / 色 1 の ByLayer の線
 */
const DXF = [
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LAYER', '70', '2',
  '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS', '370', '-3',
  '0', 'LAYER', '2', 'THICK', '70', '0', '62', '7', '6', 'CONTINUOUS', '370', '50',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'BLOCKS',
  '0', 'BLOCK', '8', '0', '2', 'B1', '70', '0', '10', '0', '20', '0',
  '0', 'LINE', '8', '0', '370', '-2', '10', '0', '20', '0', '11', '10', '21', '0',
  '0', 'ENDBLK', '8', '0',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '370', '35', '10', '0', '20', '0', '11', '100', '21', '0',
  '0', 'LINE', '8', 'THICK', '10', '0', '20', '10', '11', '100', '21', '10',
  '0', 'LINE', '8', '0', '370', '-3', '10', '0', '20', '20', '11', '100', '21', '20',
  '0', 'LINE', '8', '0', '370', '0', '10', '0', '20', '30', '11', '100', '21', '30',
  '0', 'INSERT', '8', '0', '370', '70', '2', 'B1', '10', '0', '20', '40',
  '0', 'LINE', '8', '0', '62', '1', '10', '0', '20', '50', '11', '100', '21', '50',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

const widths = (s: Partial<PlotSettings> = {}) => {
  const rec = recordDrawing(readDxf(DXF).doc);
  const page = layoutPlot(rec, { ...defaultPlotSettings(rec), lineWidth: 0.18, mono: false, ...s }, MONO_METRICS)!;
  return page.strokes.map((st) => st.width).sort((a, b) => a - b);
};

describe('図形ごとの線の太さ', () => {
  it('DXF: 図形・レイヤーの線の太さ（370）を読む', () => {
    const { doc } = readDxf(DXF);
    expect(doc.getLayer('0')!.lineWeight).toBeUndefined();
    expect(doc.getLayer('THICK')!.lineWeight).toBe(50);
    expect(doc.entities.map((e) => e.lineWeight)).toEqual([35, undefined, -3, 0, 70, undefined]);
    expect(doc.getBlock('B1')!.entities[0].lineWeight).toBe(-2);
  });

  it('DWG の線の太さの番号を、DXF と同じ値にする', () => {
    expect(dwgLineweight(29)).toBe(-1);
    expect(dwgLineweight(30)).toBe(-2);
    expect(dwgLineweight(31)).toBe(-3);
    expect(dwgLineweight(0)).toBe(0);
    expect(dwgLineweight(9)).toBe(35);
    expect(dwgLineweight(23)).toBe(211);
    expect(dwgLineweight(25)).toBeNull();
    expect(dwgLineweight(undefined)).toBeNull();
  });

  it('印刷: 図形の線の太さで印刷する（ByLayer・ByBlock・既定・0.00 mm）', () => {
    // 0.00 mm → いちばん細い線（0.05 mm）、既定 → 既定の線の太さ、ByLayer → レイヤーの太さ、ByBlock → ブロック参照の太さ
    expect(widths()).toEqual([0.05, 0.18, 0.18, 0.35, 0.5, 0.7]);
  });

  it('印刷: 「図形の線の太さで印刷する」を外すと、すべて既定の線の太さ', () => {
    expect(widths({ objectLineweights: false })).toEqual([0.18, 0.18, 0.18, 0.18, 0.18, 0.18]);
  });

  it('印刷: CTB に線の太さがあればそちらが優先、「オブジェクト」なら図形の線の太さ', () => {
    // 色 1 だけ 1.00 mm、ほかは「オブジェクトの線の太さを使う」
    const pens = Array.from({ length: 255 }, (_, i) =>
      `${i}{\n color=-1006632961\n color_policy=1\n screen=100\n lineweight=${i === 0 ? 20 : 0}\n}`,
    ).join('\n');
    const ctb = parseCtbText(`aci_table{\n${pens}\n}\n`, 'a.ctb');
    expect(widths({ ctb })).toEqual([0.05, 0.18, 0.35, 0.5, 0.7, 1]);
  });
});
