import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { convertDrawing } from '../src/io/batch.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { applyPenColor, describePen, parseCtbText, penOf, readCtb, type PlotStyleTable } from '../src/plot/ctb.ts';
import { defaultPlotSettings, layoutPlot, MONO_METRICS, recordDrawing } from '../src/plot/plot.ts';

/** CTB の 1 色分の設定（AutoCAD が書き出すのと同じ並び） */
function penText(i: number, color: number, lineweight: number, screen = 100, policy = 1): string {
  return [
    `${i}{`,
    ` name="Color_${i + 1}"`,
    ` localized_name="Color_${i + 1}"`,
    ` description=""`,
    ` color=${color}`,
    ` mode_color=${color}`,
    ` color_policy=${policy}`,
    ` physical_pen_number=0`,
    ` virtual_pen_number=0`,
    ` screen=${screen}`,
    ` linepattern_size=0.5`,
    ` linetype=31`,
    ` adaptive_linetype=TRUE`,
    ` lineweight=${lineweight}`,
    ` fill_style=73`,
    ` end_style=4`,
    ` join_style=5`,
    `}`,
  ].join('\n');
}

const OBJECT = -1006632961; // 0xC3FFFFFF: オブジェクトの色
const BLACK = -1023410176; // 0xC3000000: 黒（色の種類の印 0xC3 ＋ RGB 0,0,0）
const RGB = (r: number, g: number, b: number) => (0xc2000000 | (r << 16) | (g << 8) | b) | 0;

/** 色 1 は黒・0.5 mm、色 3 は青・濃さ 50%、色 5 はグレースケール・0.35 mm、ほかはオブジェクトのまま */
function sampleText(): string {
  const pens: string[] = [];
  for (let i = 0; i < 255; i++) {
    if (i === 0) pens.push(penText(i, BLACK, 13));
    else if (i === 2) pens.push(penText(i, RGB(0, 0, 255), 0, 50));
    else if (i === 4) pens.push(penText(i, OBJECT, 10, 100, 3));
    else pens.push(penText(i, OBJECT, 0));
  }
  const lw = ['custom_lineweight_table{', ' 0=0.0', ' 10=0.35', ' 13=0.5', '}'];
  return [
    'description="試験用の表"',
    'aci_table_available=TRUE',
    'scale_factor=1.0',
    'apply_factor=FALSE',
    'custom_lineweight_display_units=0',
    'aci_table{',
    ...pens,
    '}',
    'end_style{', ' 0=4', '}',
    ...lw,
    '',
  ].join('\n');
}

/** CTB ファイルの形（見出し 48 バイト＋ 12 バイト＋ zlib） */
function makeCtb(text: string, kind = 'CTBVER1'): Uint8Array {
  const body = new TextEncoder().encode(text + '\0');
  const z = deflateSync(body);
  const head = new TextEncoder().encode(`PIAFILEVERSION_2.0,${kind},compress\r\npmzlibcodec`);
  const out = new Uint8Array(head.length + 12 + z.length);
  out.set(head, 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(head.length + 4, body.length, true);
  dv.setUint32(head.length + 8, z.length, true);
  out.set(z, head.length + 12);
  return out;
}

/** 色 1 の線、レイヤー WALL（色 5）の線、色 3 の文字、色 7 の線がある図面 */
const DXF = [
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LAYER', '70', '2',
  '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'WALL', '70', '0', '62', '5', '6', 'CONTINUOUS',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '62', '1', '10', '0', '20', '0', '11', '100', '21', '0',
  '0', 'LINE', '8', 'WALL', '10', '0', '20', '50', '11', '100', '21', '50',
  '0', 'LINE', '8', '0', '62', '7', '10', '0', '20', '100', '11', '100', '21', '100',
  '0', 'TEXT', '8', '0', '62', '3', '10', '10', '20', '20', '40', '5', '1', 'ABC',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

describe('印刷スタイル表（CTB）', () => {
  it('CTB ファイルを読み、色番号ごとの色・濃さ・線の太さを取り出す', async () => {
    const t = await readCtb(makeCtb(sampleText()), 'test.ctb');
    expect(t.name).toBe('test.ctb');
    expect(t.description).toBe('試験用の表');
    expect(t.pens).toHaveLength(255);
    expect(penOf(t, 1)).toEqual({ rgb: [0, 0, 0], grayscale: false, screen: 100, lineweight: 0.5 });
    expect(penOf(t, 3)).toEqual({ rgb: [0, 0, 255], grayscale: false, screen: 50, lineweight: null });
    expect(penOf(t, 5)).toEqual({ rgb: null, grayscale: true, screen: 100, lineweight: 0.35 });
    expect(penOf(t, 7)).toEqual({ rgb: null, grayscale: false, screen: 100, lineweight: null });
    // 範囲外の色番号はオブジェクトのまま
    expect(penOf(t, 0).rgb).toBeNull();
    expect(describePen(penOf(t, 1))).toBe('黒・0.5 mm');
    expect(describePen(penOf(t, 7))).toBe('元の色・線の太さは図形のまま');
  });

  it('線の太さの表がない CTB は、AutoCAD の既定の表で読む', () => {
    const text = sampleText().replace(/custom_lineweight_table\{[^}]*\}/, '');
    const t = parseCtbText(text, 'a.ctb');
    expect(penOf(t, 1).lineweight).toBe(0.5); // 13 番 = 0.50 mm
    expect(penOf(t, 5).lineweight).toBe(0.35); // 10 番 = 0.35 mm
  });

  it('CTB・STB ではないファイル・壊れたファイルは理由つきで断る', async () => {
    // STB の見出しなのに中身が CTB（plot_style がない）
    await expect(readCtb(makeCtb(sampleText(), 'STBVER1'), 'a.stb')).rejects.toThrow('読めません');
    await expect(readCtb(new TextEncoder().encode('hello'), 'x.ctb')).rejects.toThrow('CTB');
    const broken = makeCtb(sampleText()).slice(0, 80);
    await expect(readCtb(broken, 'b.ctb')).rejects.toThrow('読めません');
  });

  it('色の当てはめ: CTB の色・グレースケール・濃さ', () => {
    expect(applyPenColor({ rgb: null, grayscale: false, screen: 100, lineweight: null }, [255, 0, 0])).toEqual([255, 0, 0]);
    expect(applyPenColor({ rgb: null, grayscale: true, screen: 100, lineweight: null }, [255, 0, 0])).toEqual([76, 76, 76]);
    expect(applyPenColor({ rgb: [0, 0, 0], grayscale: false, screen: 50, lineweight: null }, [255, 0, 0])).toEqual([128, 128, 128]);
  });

  it('印刷: 色番号ごとに CTB の色と線の太さで用紙に置く（ByLayer はレイヤーの色番号）', async () => {
    const ctb = await readCtb(makeCtb(sampleText()), 'test.ctb');
    const rec = recordDrawing(readDxf(DXF).doc);
    const s = { ...defaultPlotSettings(rec), lineWidth: 0.18, mono: false };
    const plain = layoutPlot(rec, s, MONO_METRICS)!;
    const styled = layoutPlot(rec, { ...s, ctb }, MONO_METRICS)!;
    const pick = (p: typeof plain) => p.strokes.map((st) => ({ rgb: st.rgb, width: st.width })).sort((a, b) => a.width - b.width || a.rgb.join().localeCompare(b.rgb.join()));
    // CTB なし: 元の色・線の太さは 0.18 mm
    expect(pick(plain)).toEqual([
      { rgb: [0, 0, 0], width: 0.18 },
      { rgb: [0, 0, 255], width: 0.18 },
      { rgb: [255, 0, 0], width: 0.18 },
    ]);
    // CTB あり: 色 7 はそのまま、色 5（レイヤー WALL）はグレースケール 0.35 mm、色 1 は黒 0.5 mm
    expect(pick(styled)).toEqual([
      { rgb: [0, 0, 0], width: 0.18 },
      { rgb: [29, 29, 29], width: 0.35 },
      { rgb: [0, 0, 0], width: 0.5 },
    ]);
    // 色 3 の文字は青・濃さ 50%
    expect(styled.texts.map((t) => t.rgb)).toEqual([[128, 128, 255]]);
    // CTB があれば「白黒」の選択は使わない
    const monoStyled = layoutPlot(rec, { ...s, mono: true, ctb }, MONO_METRICS)!;
    expect(monoStyled.texts.map((t) => t.rgb)).toEqual([[128, 128, 255]]);
  });

  it('まとめて変換の PDF にも CTB が使われる', async () => {
    const ctb: PlotStyleTable = await readCtb(makeCtb(sampleText()), 'test.ctb');
    const bytes = new TextEncoder().encode(DXF);
    const base = { targets: ['pdf' as const], jwwPaper: 3 };
    const [a] = await convertDrawing('a.dxf', bytes, { ...base, pdf: { paper: 'A4', mono: false, lineWidth: 0.18 } }, { font: null });
    const [b] = await convertDrawing('a.dxf', bytes, { ...base, pdf: { paper: 'A4', mono: false, lineWidth: 0.18, ctb } }, { font: null });
    expect(a.bytes).not.toEqual(b.bytes);
  });
});
