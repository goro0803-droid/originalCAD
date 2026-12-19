import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxf2000 } from '../src/io/dxf/writer2000.ts';
import { lineweightPx } from '../src/view/renderer.ts';

const PX = 96 / 25.4;

describe('画面での線の太さの表示（LWDISPLAY）', () => {
  it('モデル: 0.25 mm 以下は 1 ピクセル、太い線ほど太く（整数に丸める）', () => {
    expect(lineweightPx(0, PX, true)).toBe(1);
    expect(lineweightPx(13, PX, true)).toBe(1);
    expect(lineweightPx(25, PX, true)).toBe(1);
    expect(lineweightPx(50, PX, true)).toBe(2);
    expect(lineweightPx(70, PX, true)).toBe(3);
    expect(lineweightPx(100, PX, true)).toBe(4);
    expect(lineweightPx(211, PX, true)).toBe(8);
  });
  it('既定（-3）は 0.25 mm として描く', () => {
    expect(lineweightPx(-3, PX, true)).toBe(1);
    expect(lineweightPx(-3, 10, false)).toBeCloseTo(2.5);
  });
  it('レイアウト: 用紙の 1 mm の大きさに合わせる（拡大すると太く、1 ピクセルより細くはしない）', () => {
    expect(lineweightPx(50, 10, false)).toBeCloseTo(5);
    expect(lineweightPx(50, 1, false)).toBe(1);
    expect(lineweightPx(0, 50, false)).toBe(1);
  });
  it('DXF の $LWDISPLAY を読み、DXF 2000 以降の保存で書く', () => {
    const doc = new CadDocument();
    expect(readDxf(writeDxf2000(doc)).doc.header.lwDisplay).toBe(false);
    doc.header.lwDisplay = true;
    expect(readDxf(writeDxf2000(doc)).doc.header.lwDisplay).toBe(true);
  });
});

describe('線の太さを選ぶ画面の部品', async () => {
  const { lineweightLabel, sampleHeightPx } = await import('../src/ui/lineweightDialog.ts');
  it('既定・負の値は「既定」、ほかは mm で 2 桁', () => {
    expect(lineweightLabel(undefined)).toBe('既定');
    expect(lineweightLabel(-3)).toBe('既定');
    expect(lineweightLabel(0)).toBe('0.00 mm');
    expect(lineweightLabel(53)).toBe('0.53 mm');
  });
  it('見本の線は 1 ピクセル以上で、太さに応じて高くなる', () => {
    expect(sampleHeightPx(0)).toBe(1);
    expect(sampleHeightPx(50)).toBe(2);
    expect(sampleHeightPx(211)).toBe(8);
  });
});
