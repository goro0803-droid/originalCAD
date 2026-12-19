import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { History } from '../src/core/history.ts';
import { decodeLin, parseLin } from '../src/io/lin.ts';
import { encodeShiftJis } from '../src/io/encoding.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';
import { writeDxf2000 } from '../src/io/dxf/writer2000.ts';
import { isFixedLineType, lineTypeUsage } from '../src/ui/linetypeDialog.ts';

// 試験用に作った線種ファイル（AutoCAD の .lin と同じ書き方）
const SAMPLE = [
  ';;',
  ';; 試験用の線種ファイル',
  ';;',
  '*BORDER2,境界線 (.5x) __.__.__.__',
  'A,6.35,-3.175,0,-3.175',
  '',
  '*DIVIDE,Divide ____..____..',
  'A,12.7,-6.35,0,-6.35,',
  '0,-6.35',
  '*GAS_LINE,Gas line ----GAS----GAS----',
  'A,12.7,-5.08,["GAS",STANDARD,S=2.54,R=0.0,X=-2.54,Y=-1.27],-6.35',
  '*TRACKS,Tracks -|-|-|-',
  'A,0.15,[TRACK1,ltypeshp.shx,S=0.25],0.15',
  '*SOLIDLINE',
  'A,10',
  '*BORDER2,重複（使われない）',
  'A,1,-1',
  '*BROKEN',
  '*BADALIGN,説明',
  'B,1,-1',
  '*BADVALUE,説明',
  'A,1,-x',
  '*,名前なし',
  'A,1,-1',
].join('\r\n');

describe('線種ファイル（.lin）の読み込み', () => {
  it('名前・説明・線の並びを読み、行の終わりの「,」で次の行に続く', () => {
    const { lineTypes } = parseLin(SAMPLE);
    expect(lineTypes.map((l) => l.name)).toEqual(['BORDER2', 'DIVIDE', 'GAS_LINE', 'TRACKS', 'SOLIDLINE']);
    expect(lineTypes[0]).toEqual({ name: 'BORDER2', description: '境界線 (.5x) __.__.__.__', pattern: [6.35, -3.175, 0, -3.175], skipped: 0 });
    expect(lineTypes[1].pattern).toEqual([12.7, -6.35, 0, -6.35, 0, -6.35]);
  });

  it('文字・図形の入った線種は、文字・図形を省いて線と空白だけ読む（[ ] と " " の中の「,」で区切らない）', () => {
    const { lineTypes } = parseLin(SAMPLE);
    const gas = lineTypes.find((l) => l.name === 'GAS_LINE')!;
    expect(gas.pattern).toEqual([12.7, -5.08, -6.35]);
    expect(gas.skipped).toBe(1);
    // 空白のない線種（図形だけで区切る線路など）は実線として読む
    const tracks = lineTypes.find((l) => l.name === 'TRACKS')!;
    expect(tracks.pattern).toEqual([]);
    expect(tracks.skipped).toBe(1);
    expect(lineTypes.find((l) => l.name === 'SOLIDLINE')!.pattern).toEqual([]);
  });

  it('読めない定義は行番号と理由を返し、同じ名前は最初のものを使う', () => {
    const { lineTypes, problems } = parseLin(SAMPLE);
    expect(lineTypes.find((l) => l.name === 'BORDER2')!.pattern).toHaveLength(4);
    expect(problems.map((p) => [p.name, p.kind])).toEqual([
      ['BROKEN', 'noPattern'],
      ['BADALIGN', 'noAlign'],
      ['BADVALUE', 'badValue'],
      ['', 'noName'],
    ]);
    expect(problems[0].line).toBe(18);
    expect(problems[2].value).toBe('-x');
  });

  it('文字コード: UTF-8（BOM つきも）と Shift_JIS を読み分ける', () => {
    const text = '*破線,日本語の説明\r\nA,5,-2\r\n';
    const utf8 = new TextEncoder().encode(text);
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
    const sjis = encodeShiftJis(text);
    for (const b of [utf8, bom, sjis]) {
      const lt = parseLin(decodeLin(b)).lineTypes[0];
      expect(lt.name).toBe('破線');
      expect(lt.description).toBe('日本語の説明');
      expect(lt.pattern).toEqual([5, -2]);
    }
  });
});

describe('線種の管理（LINETYPE）', () => {
  it('使っている線種: レイヤー・図形・ブロックの中の図形を見る。実線・ByLayer・外部参照の線種は消せない', () => {
    const doc = new CadDocument();
    doc.ensureLayer('A').lineType = 'HIDDEN';
    doc.entities.push({ id: 1, type: 'line', layer: '0', color: 256, lineType: 'dashed', lineTypeScale: 1, p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as never);
    doc.blocks.set('B', { name: 'B', base: { x: 0, y: 0 }, flags: 0, entities: [{ id: 2, type: 'line', layer: '0', color: 256, lineType: 'PHANTOM', lineTypeScale: 1, p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as never] });
    const used = lineTypeUsage(doc);
    expect(used.has('HIDDEN') && used.has('DASHED') && used.has('PHANTOM')).toBe(true);
    expect(used.has('CENTER')).toBe(false);
    expect(isFixedLineType('Continuous')).toBe(true);
    expect(isFixedLineType('ByLayer')).toBe(true);
    expect(isFixedLineType('XREF1|CENTER')).toBe(true);
    expect(isFixedLineType('CENTER')).toBe(false);
  });

  it('読み込み（置き換え）・削除・尺度の変更は、1 回の元に戻すでそろって戻る', () => {
    const doc = new CadDocument();
    const h = new History(doc);
    const oldDashed = [...doc.getLineType('DASHED')!.pattern];
    const border = parseLin(SAMPLE).lineTypes[0];
    h.run('線種の管理', (ed) => {
      ed.setLineType('CENTER', null);
      ed.setLineType('DASHED', { name: 'DASHED', description: '置き換え', pattern: [3, -1] });
      ed.setLineType(border.name, border);
      ed.setLtScale(50);
    });
    expect(doc.getLineType('CENTER')).toBeUndefined();
    expect(doc.getLineType('DASHED')?.pattern).toEqual([3, -1]);
    expect(doc.getLineType('BORDER2')).toBeDefined();
    h.undo();
    expect(doc.getLineType('CENTER')).toBeDefined();
    expect(doc.getLineType('DASHED')?.pattern).toEqual(oldDashed);
    expect(doc.getLineType('BORDER2')).toBeUndefined();
    expect(doc.header.ltScale).toBe(1);
  });

  it('読み込んだ線種は DXF（R12・2000）に残る', () => {
    const doc = new CadDocument();
    for (const lt of parseLin(SAMPLE).lineTypes) doc.lineTypes.set(lt.name.toUpperCase(), { name: lt.name, description: lt.description, pattern: lt.pattern });
    doc.ensureLayer('区切り').lineType = 'DIVIDE';
    for (const write of [writeDxfR12, writeDxf2000]) {
      const back = readDxf(write(doc)).doc;
      expect(back.getLineType('DIVIDE')?.pattern).toEqual([12.7, -6.35, 0, -6.35, 0, -6.35]);
      expect(back.getLineType('BORDER2')?.description).toBe('境界線 (.5x) __.__.__.__');
      expect(back.getLayer('区切り')?.lineType.toUpperCase()).toBe('DIVIDE');
    }
  });
});
