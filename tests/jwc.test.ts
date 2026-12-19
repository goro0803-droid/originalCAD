import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeShiftJis } from '../src/io/encoding.ts';
import { detectFormat, openCadFile } from '../src/io/formats.ts';
import { parseJwc } from '../src/io/jww/jwc.ts';

/**
 * 試験用の小さな JWC を組み立てる（縮尺が f32 の 2421 バイトの前置き）。
 * 用紙 A3（420 × 297）、幅の座標値 518。図形: 仮点 1・線 1・円弧 1・文字 1・点 1
 */
function buildJwc(): Uint8Array {
  const text = encodeShiftJis('和室');
  const pool = new Uint8Array(text.length + 1 + 3); // 文字列 + NUL + 余りの NUL
  pool.set(text, 0);
  const head = 2421;
  const size = head + 22 + 32 + 24 + pool.length + 12 + 2304;
  const b = new Uint8Array(size);
  const dv = new DataView(b.buffer);
  const put = (at: number, s: string): void => b.set(new TextEncoder().encode(s), at);
  put(0, 'jw_cad(c)data.......a.f.m...............');
  b[199] = b[399] = b[599] = b[799] = 10;
  const c0 = ['1', '1', '1', '1', '1', '0', '0', '0', '0', '50', String(0x12), '3'];
  while (c0.length < 30) c0.push('0');
  c0.push('518', '0');
  put(200, c0.join(','));
  put(400, '0');
  put(600, `4000:0000,4000:${pool.length.toString(16).padStart(4, '0')}`);
  // 仮点 1 番
  dv.setFloat32(800 + 4, 259, true);
  dv.setFloat32(1204 + 4, 100, true);
  b[1608 + 1] = 0x12;
  // 文字種 3: 線色 2、幅 4.0、高さ 4.0、間隔 0.5
  dv.setUint16(1709 + 6, 2, true);
  dv.setUint16(1731 + 6, 40, true);
  dv.setUint16(1753 + 6, 40, true);
  dv.setUint16(1775 + 6, 5, true);
  for (let g = 0; g < 16; g++) dv.setFloat32(1797 + 4 * g, g === 1 ? 50 : 100, true);
  for (let i = 0; i < 272; i++) {
    b[1861 + i] = 1; // 編集できる
    b[2133 + i] = 1; // 表示
  }
  b[2133 + 16 + 16 * 1 + 5] = 0; // 1-5 は非表示
  for (let g = 0; g < 16; g++) b[2405 + g] = (g << 4) | 0;
  let p = head;
  // 線: (0,0)〜(518,0)（用紙の下の端から端）、線種 2・線色 3・レイヤ 1-2
  dv.setFloat32(p, 0, true);
  dv.setFloat32(p + 4, 0, true);
  dv.setFloat32(p + 8, 518, true);
  dv.setFloat32(p + 12, 0, true);
  b[p + 16] = 2;
  b[p + 17] = 3;
  b[p + 18] = 0x12;
  p += 22;
  // 円弧: 中心 (259,183.143)（用紙の中心）、半径 10、0〜90 度
  dv.setFloat32(p, 259, true);
  dv.setFloat32(p + 4, 297 / (420 / 518) / 2, true);
  dv.setFloat32(p + 8, 10, true);
  dv.setUint16(p + 12, 10000, true);
  dv.setInt32(p + 14, 0, true);
  dv.setInt32(p + 18, 90 * 65536, true);
  b[p + 26] = 1;
  b[p + 27] = 1;
  b[p + 28] = 0x15;
  p += 32;
  // 文字: (10,10)〜(20,10)、文字種 3、参照は置き場の先頭（番地 0x40000000）
  dv.setFloat32(p, 10, true);
  dv.setFloat32(p + 4, 10, true);
  dv.setFloat32(p + 8, 20, true);
  dv.setFloat32(p + 12, 10, true);
  dv.setUint32(p + 16, 0x40000000, true);
  b[p + 20] = 3;
  b[p + 21] = 0x12;
  p += 24;
  b.set(pool, p);
  p += pool.length;
  // 点
  dv.setFloat32(p, 100, true);
  dv.setFloat32(p + 4, 50, true);
  b[p + 8] = 0x12;
  b[p + 9] = 5;
  p += 12;
  // 名前: レイヤ 1-2 は「壁」、グループ 1 は「平面図」
  b.set(encodeShiftJis('壁'), p + 8 * (16 * 1 + 2));
  b.set(encodeShiftJis('平面図'), p + 2048 + 16 * 1);
  return b;
}

describe('JWC（Jw_cad の DOS 版）', () => {
  it('先頭の目印で JWC と判定する', () => {
    expect(detectFormat('a.bin', buildJwc())).toBe('jwc');
  });

  it('図形・座標・縮尺・レイヤを読める', () => {
    const f = parseJwc(buildJwc());
    expect(f.warnings).toEqual([]);
    expect(f.header.paperSize).toBe(3);
    expect(f.header.groups[1].scale).toBe(50);
    expect(f.header.groups[0].scale).toBe(100);
    expect(f.header.writeGroup).toBe(1);
    expect(f.header.groups[1].writeLayer).toBe(2);
    expect(f.header.groups[1].name).toBe('平面図');
    expect(f.header.groups[1].layers[2].name).toBe('壁');
    expect(f.header.groups[1].layers[5].state).toBe(0);
    expect(f.entities.map((e) => e.kind)).toEqual(['ten', 'sen', 'enko', 'moji', 'ten']);
    const [tmp, sen, enko, moji, ten] = f.entities;
    // 用紙の左下 (0,0) → 図寸 (-210, -148.5)、右下 (518,0) → (210, -148.5)
    expect(sen.kind === 'sen' && [sen.x1, sen.y1, sen.x2, sen.y2]).toEqual([-210, -148.5, 210, -148.5]);
    expect(sen.base).toMatchObject({ penStyle: 2, penColor: 3, gLayer: 1, layer: 2 });
    expect(tmp.kind === 'ten' && tmp.temporary).toBe(1);
    if (enko.kind !== 'enko') throw new Error();
    expect(enko.cx).toBeCloseTo(0, 3);
    expect(enko.cy).toBeCloseTo(0, 3);
    expect(enko.r).toBeCloseTo(10 * (420 / 518), 6);
    expect(enko.start).toBe(0);
    expect(enko.sweep).toBeCloseTo(Math.PI / 2, 9);
    expect(enko.full).toBe(0);
    if (moji.kind !== 'moji') throw new Error();
    expect(moji.text).toBe('和室');
    expect(moji).toMatchObject({ type: 3, sizeX: 4, sizeY: 4, spacing: 0.5, angle: 0 });
    expect(moji.base.penColor).toBe(2);
    expect(ten.kind === 'ten' && ten.base.penColor).toBe(5);
  });

  it('開くと実寸の図面になる（グループ 1 は 1/50）', async () => {
    const { doc, report } = await openCadFile('a.jwc', buildJwc());
    expect(report.format).toContain('JWC');
    const line = doc.entities.find((e) => e.type === 'line');
    expect(line && line.type === 'line' && line.p2.x - line.p1.x).toBeCloseTo(420 * 50, 6);
    expect(doc.layers.has('1-2_壁'.toLowerCase()) || [...doc.layers.values()].some((l) => l.name === '1-2_壁')).toBe(true);
    expect(doc.entities.some((e) => e.type === 'text' && e.value === '和室')).toBe(true);
  });

  it('長さの合わないファイルや違う版は、わかりやすい言葉で失敗する', async () => {
    const b = buildJwc();
    await expect(openCadFile('a.jwc', b.subarray(0, b.length - 10))).rejects.toThrow(/途中で終わって/);
    const c = b.slice();
    c[22] = 0x78;
    await expect(openCadFile('a.jwc', c)).rejects.toThrow(/対応していません/);
  });
});

/** 手元にある JWC の見本（リポジトリには含めない）。無ければ飛ばす */
const SAMPLE = [process.env.JWC_SAMPLE, join(homedir(), 'Downloads/JWC_Sample/JWC_Sample.jwc')].find(
  (p): p is string => !!p && existsSync(p),
);
(SAMPLE ? describe : describe.skip)('JWC の見本', () => {
  it('全部の図形を読め、用紙の中に収まる', async () => {
    const b = new Uint8Array(readFileSync(SAMPLE!));
    const f = parseJwc(b);
    expect(f.warnings).toEqual([]);
    expect(f.entities.length).toBeGreaterThan(0);
    for (const e of f.entities) {
      if (e.kind !== 'sen') continue;
      for (const v of [e.x1, e.x2]) expect(Math.abs(v)).toBeLessThanOrEqual(1189 / 2);
    }
    const { doc } = await openCadFile('sample.jwc', b);
    expect(doc.entities.length).toBe(f.entities.length);
  });
});
