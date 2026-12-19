import { describe, expect, it } from 'vitest';
import { CadDocument, STANDARD_LINETYPES } from '../src/core/document.ts';
import { History } from '../src/core/history.ts';
import { plotStyleCandidates, sampleDash } from '../src/ui/layerDialog.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxf2000 } from '../src/io/dxf/writer2000.ts';

describe('レイヤーの設定（線種・印刷スタイル名）', () => {
  it('線種の見本: 実線は null、くり返しは 24〜100 ピクセル、点は 1 ピクセル', () => {
    expect(sampleDash([])).toBeNull();
    const dashed = sampleDash([12.7, -6.35])!;
    expect(dashed).toHaveLength(2);
    const sum = (a: number[]): number => a.reduce((s, v) => s + v, 0);
    expect(sum(dashed)).toBeGreaterThanOrEqual(24);
    expect(sum(dashed)).toBeLessThanOrEqual(100);
    const dot = sampleDash([0, -6.35])!;
    expect(dot[0]).toBe(1);
    // 空白から始まる線種は、長さ 0 の線を前に置く
    expect(sampleDash([-2, 5])![0]).toBe(0);
    // 小さすぎる単位（インチの図面など）でも 24 ピクセルまで広げる
    expect(sum(sampleDash([0.5, -0.25])!)).toBeCloseTo(24, 0);
  });

  it('印刷スタイル名の候補: Normal が先頭、同じ名前は 1 つ、ByLayer・ByBlock は入れない', () => {
    const doc = new CadDocument();
    doc.layers.set('A', { name: 'A', color: 1, lineType: 'CONTINUOUS', visible: true, frozen: false, locked: false, plotStyle: '太線' });
    doc.entities.push({ id: 1, type: 'line', layer: '0', color: 256, lineType: 'BYLAYER', plotStyle: 'BYLAYER', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as never);
    expect(plotStyleCandidates(doc, ['normal', 'Style 1', '太線'])).toEqual(['Normal', 'Style 1', '太線']);
  });

  it('標準の線種の読み込みとレイヤーの変更は、1 回の元に戻すで両方戻る', () => {
    const doc = new CadDocument(false);
    expect(doc.getLineType('CENTER')).toBeUndefined();
    const h = new History(doc);
    const center = STANDARD_LINETYPES.find((l) => l.name === 'CENTER')!;
    h.run('レイヤー変更', (ed) => {
      ed.setLineType(center.name, center);
      ed.setLayer('0', { ...doc.getLayer('0')!, lineType: 'CENTER', plotStyle: '細線' });
    });
    expect(doc.getLineType('CENTER')?.pattern).toEqual(center.pattern);
    expect(doc.getLayer('0')?.lineType).toBe('CENTER');
    h.undo();
    expect(doc.getLineType('CENTER')).toBeUndefined();
    expect(doc.getLayer('0')?.lineType).toBe('CONTINUOUS');
    h.redo();
    expect(doc.getLineType('CENTER')).toBeDefined();
    expect(doc.getLayer('0')?.plotStyle).toBe('細線');
  });

  it('DXF 2000 で保存すると、レイヤーの線種と印刷スタイル名が残る', () => {
    const doc = new CadDocument();
    doc.header.namedPlotStyles = true;
    doc.layers.set('壁', { name: '壁', color: 2, lineType: 'HIDDEN', visible: true, frozen: false, locked: false, plotStyle: '太線' });
    const back = readDxf(writeDxf2000(doc)).doc;
    expect(back.getLayer('壁')?.lineType.toUpperCase()).toBe('HIDDEN');
    expect(back.getLayer('壁')?.plotStyle).toBe('太線');
    expect(back.getLineType('HIDDEN')?.pattern.length).toBe(2);
  });
});

describe('線種の尺度（LTSCALE）', () => {
  it('変更は元に戻せて、DXF に残る', () => {
    const doc = new CadDocument();
    const h = new History(doc);
    h.run('線種の尺度', (ed) => ed.setLtScale(100));
    expect(doc.header.ltScale).toBe(100);
    expect(readDxf(writeDxf2000(doc)).doc.header.ltScale).toBe(100);
    h.undo();
    expect(doc.header.ltScale).toBe(1);
  });
});
