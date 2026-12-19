import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { convertDrawing } from '../src/io/batch.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { describePen, findStyle, isStb, pickPen, readPlotStyleTable, styleOf } from '../src/plot/ctb.ts';
import { defaultPlotSettings, layoutPlot, MONO_METRICS, recordDrawing } from '../src/plot/plot.ts';

const OBJECT = -1006632961; // 0xC3FFFFFF: オブジェクトの色
const BLACK = -1023410176; // 0xC3000000: 黒
const RGB = (r: number, g: number, b: number) => (0xc2000000 | (r << 16) | (g << 8) | b) | 0;

/** STB の 1 スタイル分（AutoCAD が書き出すのと同じ並び） */
function styleText(i: number, name: string, local: string, color: number, lineweight: number, screen = 100): string {
  return [
    `${i}{`,
    ` name="${name}"`,
    ` localized_name="${local}"`,
    ` description=""`,
    ` color=${color}`,
    ` mode_color=${color}`,
    ` color_policy=1`,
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

/** Normal（オブジェクトのまま）・太線（黒 0.5 mm）・細線（青・濃さ 50%・0.09 mm） */
const STB_TEXT = [
  'description="試験用の名前の表"',
  'aci_table_available=FALSE',
  'scale_factor=1.0',
  'apply_factor=FALSE',
  'custom_lineweight_display_units=0',
  'plot_style{',
  styleText(0, 'Normal', '標準', OBJECT, 0),
  styleText(1, '太線', '太線', BLACK, 13),
  styleText(2, 'Thin', '細線', RGB(0, 0, 255), 2, 50),
  '}',
  'custom_lineweight_table{',
  ' 0=0.0',
  ' 2=0.09',
  ' 13=0.5',
  '}',
  '',
].join('\n');

function makeTable(text: string, kind: string): Uint8Array {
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

/**
 * 名前の印刷スタイルの図面（$PSTYLEMODE = 0）。
 * レイヤー 0 は Normal、レイヤー WALL（青）は太線。
 * 図形: レイヤー 0 の線（ByLayer）、WALL の線（ByLayer）、細線を指定した緑の線、
 *       太線を指定したブロック参照（中の線は ByBlock）、印刷スタイル表にない「未定義」を指定した赤の線
 */
const DXF = [
  '0', 'SECTION', '2', 'HEADER',
  '9', '$ACADVER', '1', 'AC1015',
  '9', '$PSTYLEMODE', '290', '0',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LAYER', '70', '2',
  '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS', '390', 'F',
  '0', 'LAYER', '2', 'WALL', '70', '0', '62', '5', '6', 'CONTINUOUS', '390', '10',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'BLOCKS',
  '0', 'BLOCK', '8', '0', '2', 'B1', '70', '0', '10', '0', '20', '0',
  '0', 'LINE', '8', '0', '62', '0', '380', '1', '10', '0', '20', '0', '11', '10', '21', '0',
  '0', 'ENDBLK', '8', '0',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '100', '21', '0',
  '0', 'LINE', '8', 'WALL', '10', '0', '20', '20', '11', '100', '21', '20',
  '0', 'LINE', '8', '0', '62', '3', '380', '3', '390', '11', '10', '0', '20', '40', '11', '100', '21', '40',
  '0', 'INSERT', '8', '0', '62', '7', '380', '3', '390', '10', '2', 'B1', '10', '0', '20', '60',
  '0', 'LINE', '8', '0', '62', '1', '380', '3', '390', '12', '10', '0', '20', '80', '11', '100', '21', '80',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'OBJECTS',
  '0', 'DICTIONARY', '5', 'C', '3', 'ACAD_GROUP', '350', 'D', '3', 'ACAD_PLOTSTYLENAME', '350', 'E',
  '0', 'DICTIONARY', '5', 'D',
  '0', 'ACDBDICTIONARYWDFLT', '5', 'E', '3', 'Normal', '350', 'F', '3', '太線', '350', '10', '3', 'Thin', '350', '11', '3', '未定義', '350', '12', '340', 'F',
  '0', 'ACDBPLACEHOLDER', '5', 'F',
  '0', 'ACDBPLACEHOLDER', '5', '10',
  '0', 'ACDBPLACEHOLDER', '5', '11',
  '0', 'ACDBPLACEHOLDER', '5', '12',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

describe('名前の印刷スタイル表（STB）', () => {
  it('STB ファイルを読み、印刷スタイル名ごとの設定を取り出す', async () => {
    const t = await readPlotStyleTable(makeTable(STB_TEXT, 'STBVER1'), 'test.stb');
    expect(isStb(t)).toBe(true);
    expect(t.description).toBe('試験用の名前の表');
    expect(t.styles!.map((s) => s.name)).toEqual(['Normal', '太線', 'Thin']);
    expect(findStyle(t, 'normal')!.localName).toBe('標準');
    expect(styleOf(t, '太線')).toEqual({ rgb: [0, 0, 0], grayscale: false, screen: 100, lineweight: 0.5 });
    expect(styleOf(t, 'Thin')).toEqual({ rgb: [0, 0, 255], grayscale: false, screen: 50, lineweight: 0.09 });
    // 表示名（日本語版の名前）でも探せる
    expect(styleOf(t, '細線').lineweight).toBe(0.09);
    // 表にない名前は Normal
    expect(styleOf(t, '未定義')).toEqual({ rgb: null, grayscale: false, screen: 100, lineweight: null });
    // STB は色番号ではなく名前で選ぶ
    expect(pickPen(t, 1, '太線').lineweight).toBe(0.5);
    expect(describePen(styleOf(t, '太線'))).toBe('黒・0.5 mm');
  });

  it('STB の見出しでも中身が壊れていれば、理由つきで断る', async () => {
    await expect(readPlotStyleTable(makeTable(STB_TEXT, 'STBVER1').slice(0, 70), 'b.stb')).rejects.toThrow('読めません');
  });

  it('DXF: 名前の印刷スタイルの図面と分かり、レイヤー・図形・ブロックの中の印刷スタイル名を読む', () => {
    const { doc } = readDxf(DXF);
    expect(doc.header.namedPlotStyles).toBe(true);
    // レイヤーの Normal は既定（指定なし）と同じなので、名前としては残さない
    expect(doc.getLayer('0')!.plotStyle).toBeUndefined();
    expect(doc.getLayer('WALL')!.plotStyle).toBe('太線');
    expect(doc.entities.map((e) => e.plotStyle)).toEqual([undefined, undefined, 'Thin', '太線', '未定義']);
    expect(doc.getBlock('B1')!.entities[0].plotStyle).toBe('BYBLOCK');
  });

  it('DXF: 色従属の図面（$PSTYLEMODE = 1、または指定なし）は、名前の印刷スタイルの図面ではない', () => {
    expect(readDxf(DXF.replace('$PSTYLEMODE\n290\n0', '$PSTYLEMODE\n290\n1')).doc.header.namedPlotStyles).toBe(false);
    expect(readDxf('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n').doc.header.namedPlotStyles).toBeUndefined();
  });

  it('印刷: 印刷スタイル名ごとに STB の色と線の太さで用紙に置く（ByLayer・ByBlock・表にない名前）', async () => {
    const stb = await readPlotStyleTable(makeTable(STB_TEXT, 'STBVER1'), 'test.stb');
    const rec = recordDrawing(readDxf(DXF).doc);
    const s = { ...defaultPlotSettings(rec), lineWidth: 0.18, mono: false, ctb: stb };
    const page = layoutPlot(rec, s, MONO_METRICS)!;
    const got = page.strokes
      .map((st) => ({ rgb: st.rgb, width: st.width }))
      .sort((a, b) => a.width - b.width || a.rgb.join().localeCompare(b.rgb.join()));
    expect(got).toEqual([
      // 細線: 青・濃さ 50%・0.09 mm
      { rgb: [128, 128, 255], width: 0.09 },
      // Normal（レイヤー 0 の線）と、表にない「未定義」（Normal 扱い）の赤い線: 元の色・上の線の太さ
      { rgb: [0, 0, 0], width: 0.18 },
      { rgb: [255, 0, 0], width: 0.18 },
      // 太線: レイヤー WALL の青い線と、ブロック参照の中の ByBlock の線
      { rgb: [0, 0, 0], width: 0.5 },
      { rgb: [0, 0, 0], width: 0.5 },
    ]);
  });

  it('色従属の図面に STB を使うと、すべて Normal で印刷する', async () => {
    const stb = await readPlotStyleTable(makeTable(STB_TEXT, 'STBVER1'), 'test.stb');
    const dxf = DXF.replace(/\n390\n[0-9A-F]+/g, '').replace(/\n380\n\d/g, '');
    const rec = recordDrawing(readDxf(dxf).doc);
    const page = layoutPlot(rec, { ...defaultPlotSettings(rec), lineWidth: 0.18, mono: false, ctb: stb }, MONO_METRICS)!;
    expect(new Set(page.strokes.map((st) => st.width))).toEqual(new Set([0.18]));
  });

  it('まとめて変換の PDF にも STB が使われる', async () => {
    const stb = await readPlotStyleTable(makeTable(STB_TEXT, 'STBVER1'), 'test.stb');
    const bytes = new TextEncoder().encode(DXF);
    const base = { targets: ['pdf' as const], jwwPaper: 3 };
    const [a] = await convertDrawing('a.dxf', bytes, { ...base, pdf: { paper: 'A4', mono: false, lineWidth: 0.18 } }, { font: null });
    const [b] = await convertDrawing('a.dxf', bytes, { ...base, pdf: { paper: 'A4', mono: false, lineWidth: 0.18, ctb: stb } }, { font: null });
    expect(a.bytes).not.toEqual(b.bytes);
  });
});
