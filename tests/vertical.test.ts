import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, type TextEntity } from '../src/core/entities.ts';
import { glyphRuns } from '../src/core/textlayout.ts';
import { setVertical, verticalOfStyle } from '../src/core/textstyle.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { dxfR12LayoutNotes, writeDxfR12 } from '../src/io/dxf/writer.ts';
import { readJww } from '../src/io/jww/reader.ts';
import { writeJww } from '../src/io/jww/writer.ts';

const text = (value: string, extra: Partial<TextEntity> = {}): TextEntity => ({
  ...baseProps(),
  type: 'text',
  p: { x: 0, y: 0 },
  height: 10,
  rotation: 0,
  value,
  widthFactor: 1,
  oblique: 0,
  hAlign: 0,
  vAlign: 0,
  style: 'STANDARD',
  ...extra,
});
const close = (a: number, b: number): void => expect(a).toBeCloseTo(b, 6);

describe('縦書きの配置', () => {
  it('@ フォントの形: 下向きの列に並び、全角の字は起こし、半角の字は寝かせる', () => {
    const runs = glyphRuns(text('日本A', { rotation: -Math.PI / 2, vertical: 'font' }));
    expect(runs.map((r) => r.value)).toEqual(['日', '本', 'A']);
    // 1 文字目の中心は、始点から右へ 0.45 字・下へ 0.5 字
    close(runs[0].p.x, 4.5);
    close(runs[0].p.y, -5);
    close(runs[1].p.y, -15);
    // 全角は向きが 0°（起きている）、半角は -90°（寝ている）
    close(runs[0].rot, 0);
    close(runs[2].rot, -Math.PI / 2);
    // 長音は起こさない（列の向きの線になる）
    expect(glyphRuns(text('ー', { rotation: -Math.PI / 2, vertical: 'font' }))[0].rot).toBeCloseTo(-Math.PI / 2, 6);
  });
  it('文字スタイルの縦書き: 挿入点を列の中心に、どの字も起こして 1 字分ずつ下へ積む', () => {
    const runs = glyphRuns(text('AB', { vertical: 'style' }));
    close(runs[0].p.x, 0);
    close(runs[0].p.y, -5);
    close(runs[1].p.y, -15);
    close(runs[1].rot, 0);
  });
  it('横書き・縦書きの切り替えで、角度が 90° 変わる', () => {
    const t = text('縦');
    const v = setVertical(t, true);
    expect(v.vertical).toBe('font');
    close(v.rotation, -Math.PI / 2);
    const h = setVertical(v, false);
    expect(h.vertical).toBeUndefined();
    close(h.rotation, 0);
  });
});

describe('縦書きの読み書き', () => {
  it('DXF の文字スタイル（@ 付きの書体・縦書きのフラグ）から縦書きを読む', () => {
    const dxf = [
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'STYLE', '70', '3',
      '0', 'STYLE', '2', 'TATE', '70', '0', '40', '0', '41', '1', '3', 'msgothic.ttc', '4', '', '1001', 'ACAD', '1000', '@ＭＳ ゴシック', '1071', '0',
      '0', 'STYLE', '2', 'SHXV', '70', '4', '40', '0', '41', '1', '3', 'txt.shx', '4', 'bigfont.shx',
      '0', 'STYLE', '2', 'YOKO', '70', '0', '40', '0', '41', '1', '3', 'msgothic.ttc', '4', '',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'TEXT', '8', '0', '10', '0', '20', '0', '40', '5', '50', '270', '1', 'たて', '7', 'TATE',
      '0', 'TEXT', '8', '0', '10', '0', '20', '0', '40', '5', '1', 'SHX', '7', 'SHXV',
      '0', 'TEXT', '8', '0', '10', '0', '20', '0', '40', '5', '1', 'よこ', '7', 'YOKO',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const { doc } = readDxf(dxf);
    const kinds = doc.entities.map((e) => (e.type === 'text' ? e.vertical : 'x'));
    expect(kinds).toEqual(['font', 'style', undefined]);
    expect(verticalOfStyle(0, '@MS Mincho')).toBe('font');
  });

  it('JWW の縦字を保存して読み直しても縦字のまま', () => {
    const doc = new CadDocument();
    doc.entities.push(text('縦書き', { rotation: -Math.PI / 2, vertical: 'font' }), text('横書き', { p: { x: 100, y: 0 } }));
    const back = readJww(writeJww(doc, { time: 0 }).bytes, 'a.jww').doc;
    const t = back.entities.filter((e): e is TextEntity => e.type === 'text');
    const v = t.find((e) => e.value === '縦書き')!;
    expect(v.vertical).toBe('font');
    close(Math.sin(v.rotation), -1);
    expect(t.find((e) => e.value === '横書き')!.vertical).toBeUndefined();
  });

  it('DXF R12 には 1 文字ずつの文字にして保存し、そのことを知らせる', () => {
    const doc = new CadDocument();
    doc.entities.push(text('縦書き', { rotation: -Math.PI / 2, vertical: 'font' }));
    expect(dxfR12LayoutNotes(doc).join()).toContain('縦書きの文字 1 個');
    const back = readDxf(writeDxfR12(doc, { encoding: 'shift_jis' })).doc;
    const t = back.entities.filter((e): e is TextEntity => e.type === 'text');
    expect(t.map((e) => e.value)).toEqual(['縦', '書', 'き']);
    // 字は起きていて（角度 0）、上から下へ並ぶ
    for (const e of t) close(Math.sin(e.rotation), 0);
    expect(t[0].p2!.y).toBeGreaterThan(t[2].p2!.y);
  });
});
