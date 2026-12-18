import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { newCtb, newStb, penOf, plotStyleText, readPlotStyleTable, styleOf, tableFileName, writePlotStyleTable } from '../src/plot/ctb.ts';

describe('印刷スタイル表の作成と書き出し', () => {
  it('新しい CTB は白黒（すべて黒・線の太さは図形のまま）', () => {
    const t = newCtb('a.ctb');
    expect(t.pens).toHaveLength(255);
    expect(penOf(t, 3)).toEqual({ rgb: [0, 0, 0], grayscale: false, screen: 100, lineweight: null });
    expect(penOf(newCtb('b.ctb', 'object'), 3).rgb).toBeNull();
  });

  it('直した CTB を AutoCAD と同じ形で書き出し、読み直すと同じ設定になる', async () => {
    const t = newCtb('現場用.ctb');
    t.description = '白黒・赤は太線';
    t.pens[0] = { rgb: [0, 0, 0], grayscale: false, screen: 100, lineweight: 0.5 }; // 色 1（赤）
    t.pens[2] = { rgb: [0, 0, 255], grayscale: false, screen: 40, lineweight: 0.13 }; // 色 3（緑）
    t.pens[4] = { rgb: null, grayscale: true, screen: 100, lineweight: null }; // 色 5（青）
    t.pens[6] = { rgb: [255, 255, 255], grayscale: false, screen: 100, lineweight: 0.25 }; // 白も「元の色」と混ざらない
    const bytes = await writePlotStyleTable(t);
    // ファイルの先頭と、12 バイトの大きさの欄
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 48));
    expect(head).toBe('PIAFILEVERSION_2.0,CTBVER1,compress\r\npmzlibcodec');
    const v = new DataView(bytes.buffer, bytes.byteOffset);
    const rawLen = v.getUint32(52, true);
    const compLen = v.getUint32(56, true);
    expect(compLen).toBe(bytes.length - 60);
    expect(inflateSync(bytes.subarray(60)).length).toBe(rawLen);

    const back = await readPlotStyleTable(bytes, '現場用.ctb');
    expect(back.description).toBe('白黒・赤は太線');
    expect(penOf(back, 1)).toEqual(t.pens[0]);
    expect(penOf(back, 3)).toEqual(t.pens[2]);
    expect(penOf(back, 5)).toEqual(t.pens[4]);
    expect(penOf(back, 7)).toEqual(t.pens[6]);
    expect(penOf(back, 100)).toEqual({ rgb: [0, 0, 0], grayscale: false, screen: 100, lineweight: null });
  });

  it('STB も書き出して読み直せる（日本語のスタイル名も）', async () => {
    const t = newStb('名前.stb');
    t.styles!.push({ name: '太線', localName: '太線', pen: { rgb: [0, 0, 0], grayscale: false, screen: 100, lineweight: 0.7 } });
    t.styles!.push({ name: '薄く', localName: '薄く', pen: { rgb: null, grayscale: true, screen: 30, lineweight: null } });
    const back = await readPlotStyleTable(await writePlotStyleTable(t), '名前.stb');
    expect(back.kind).toBe('stb');
    expect(back.styles!.map((s) => s.name)).toEqual(['Normal', '太線', '薄く']);
    expect(styleOf(back, '太線').lineweight).toBe(0.7);
    expect(styleOf(back, '薄く')).toEqual({ rgb: null, grayscale: true, screen: 30, lineweight: null });
    expect(styleOf(back, 'Normal').rgb).toBeNull();
  });

  it('表にない線の太さは、線の太さの表に足して残す', async () => {
    const t = newCtb('x.ctb');
    t.pens[0].lineweight = 0.33;
    expect(plotStyleText(t)).toContain('=0.3300');
    expect(penOf(await readPlotStyleTable(await writePlotStyleTable(t), 'x.ctb'), 1).lineweight).toBeCloseTo(0.33, 6);
  });

  it('ファイル名の拡張子を種類に合わせる', () => {
    expect(tableFileName('現場用', 'ctb')).toBe('現場用.ctb');
    expect(tableFileName('現場用.stb', 'ctb')).toBe('現場用.ctb');
  });
});
