import { describe, expect, it } from 'vitest';
import { CadDocument, key } from '../src/core/document.ts';
import { baseProps, type Entity, type TextEntity } from '../src/core/entities.ts';
import { convertDrawing } from '../src/io/batch.ts';
import { encodeShiftJis } from '../src/io/encoding.ts';
import { detectFormat, openCadFile } from '../src/io/formats.ts';
import { HpglSource, readHpgl } from '../src/io/hpgl/reader.ts';
import { suggestJwwLayout } from '../src/io/jww/writer.ts';
import { writeHpgl } from '../src/plot/hpgl.ts';
import { defaultPlotSettings, jwwPaperFrame, layoutPlot, MONO_METRICS, recordDrawing } from '../src/plot/plot.ts';

const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol;
const of = <T extends Entity['type']>(es: Entity[], type: T): Extract<Entity, { type: T }>[] =>
  es.filter((e) => e.type === type) as Extract<Entity, { type: T }>[];
const texts = (es: Entity[]): TextEntity[] => of(es, 'text');

/** A4 横（297 × 210 mm）の HPGL。1 mm = 40 単位 */
const plt = (body: string): Uint8Array => enc(`IN;PS11880,8400;${body}PU;SP0;`);
const read = (b: Uint8Array, scale = 1) => readHpgl(b, 'test.plt', { scale });

/** PE の数（64 進・8 ビット） */
const pe = (v: number): string => {
  let u = v < 0 ? -2 * v + 1 : 2 * v;
  let s = '';
  while (u >= 64) {
    s += String.fromCharCode(63 + (u % 64));
    u = Math.floor(u / 64);
  }
  return s + String.fromCharCode(191 + u);
};

describe('HPGL の読み込み', () => {
  it('形式を見分ける（PJL・PCL の前置きがあっても）', () => {
    expect(detectFormat('a.dat', plt('SP1;PU0,0;PD100,0;'))).toBe('hpgl');
    const pjl = enc('\x1b%-12345X@PJL JOB\r\n@PJL ENTER LANGUAGE=HPGL2\r\n\x1bE\x1b%0BIN;SP1;PD100,100;\x1b%0A\x1bE\x1b%-12345X');
    expect(detectFormat('b.prn', pjl)).toBe('hpgl');
    expect(of(readHpgl(pjl, 'b.prn', { scale: 1 }).doc.entities, 'line')).toHaveLength(1);
    expect(detectFormat('c.plt', enc(';;SP1;'))).toBe('hpgl');
    expect(detectFormat('d.dxf', enc('  0\nSECTION\n'))).toBe('dxf');
  });

  it('線・用紙・ペンの色と太さ・縮尺', () => {
    const b = plt('SP1;PU400,400;PD4400,400;PD4400,2400;PU;SP2;PW0.5,2;PA400,4000;PD4400,4000;');
    const src = new HpglSource(b);
    expect(src.info()).toMatchObject({ paper: 'A4', landscape: true });
    expect(near(src.info().widthMm, 297) && near(src.info().heightMm, 210)).toBe(true);
    const { doc, report } = read(b, 100);
    const ls = of(doc.entities, 'line');
    const black = of(doc.entities, 'polyline').find((p) => p.color === 7)!;
    // 100 mm × 1/100 = 10000、左下 10 mm の点 = 1000
    const [v0, v1, v2] = black.vertices;
    expect(near(v0.x, 1000, 1e-6) && near(v1.x, 11000, 1e-6) && near(v0.y, 1000, 1e-6) && near(v2.y, 6000, 1e-6)).toBe(true);
    const red = ls.find((l) => l.color === 1)!;
    expect(red.lineWeight).toBe(50);
    expect(near(red.p1.y, 10000, 1e-6)).toBe(true);
    expect(report.format).toBe('HPGL');
    expect(report.warnings[0]).toContain('A4 横');
  });

  it('円・円弧（中心と角度・3 点）・四角・扇形・ベジェ', () => {
    const { doc } = read(
      plt(
        'SP1;PU2000,2000;CI400;' + // 半径 10 mm の円
          'PU1000,6000;PD;AA1000,5000,90;PU;' + // 中心 (25,125)mm 半径 25 mm の 1/4
          'PU6000,1000;PD;AT7000,2000,8000,1000;PU;' + // 3 点を通る半円（中心 (175,25) 半径 25）
          'PU9000,1000;EA10000,2000;' +
          'PU9000,5000;EW400,0,90;' +
          'PU5000,6000;PD;BZ5400,6400,5800,6400,6200,6000;PU;',
      ),
    );
    const cs = of(doc.entities, 'circle');
    expect(cs).toHaveLength(1);
    expect(near(cs[0].r, 10, 1e-6) && near(cs[0].c.x, 50, 1e-6) && near(cs[0].c.y, 50, 1e-6)).toBe(true);
    const arcs = of(doc.entities, 'arc');
    expect(arcs.some((a) => near(a.r, 25, 1e-6) && near(a.c.x, 25, 1e-6) && near(a.c.y, 125, 1e-6))).toBe(true);
    expect(arcs.some((a) => near(a.r, 25, 1e-6) && near(a.c.x, 175, 1e-6) && near(a.c.y, 25, 1e-6))).toBe(true);
    // 四角は閉じたポリライン
    const polys = of(doc.entities, 'polyline');
    expect(polys.some((p) => p.closed && p.vertices.length === 4)).toBe(true);
  });

  it('利用者単位（IP・SC）と相対の座標・PE（詰めた座標）', () => {
    const { doc } = read(plt('IP0,0,4000,4000;SC0,100,0,100;SP1;PA0,0;PD100,0;PR0,50;PU;' + 'SC;PU0,0;PE' + `<=${pe(0)}${pe(6000)}${pe(4000)}${pe(0)}<${pe(0)}${pe(400)}${pe(400)}${pe(0)};`));
    const ls = of(doc.entities, 'line').map((l) => [l.p1.x, l.p1.y, l.p2.x, l.p2.y].map((v) => Math.round(v * 1000) / 1000));
    const ps = of(doc.entities, 'polyline').map((p) => p.vertices.map((v) => [Math.round(v.x * 1000) / 1000, Math.round(v.y * 1000) / 1000]));
    // SC で 100 単位 = 4000（100 mm）。PR で上に 50 単位
    expect(ps.some((p) => JSON.stringify(p) === JSON.stringify([[0, 0], [100, 0], [100, 50]])) || ls.some((l) => l.join() === '0,0,100,0')).toBe(true);
    // PE: (0,150)mm へ移り、(100,0)mm 引き、ペンを上げて (0,10)mm 動き、(10,0)mm 引く
    expect(ls).toContainEqual([0, 150, 100, 150]);
    expect(ls).toContainEqual([100, 160, 110, 160]);
  });

  it('文字: 大きさ・向き・揃え・改行・日本語（Shift_JIS）', () => {
    const sj = String.fromCharCode(...encodeShiftJis('平面図 S=1/200'));
    const { doc } = read(
      plt(
        `SP1;SI0.25,0.5;PU400,400;LB${sj}\x03` +
          'DI0,1;PU8000,400;LBUP\x03' +
          'DI1,0;LO5;PU6000,6000;LBMID\x03' +
          'LO1;DT#;PU400,7000;LBL1\r\nL2#',
      ),
    );
    const ts = texts(doc.entities);
    const by = (v: string): TextEntity => ts.find((t) => t.value === v)!;
    const plan = by('平面図 S=1/200');
    expect(near(plan.height, 5) && near(plan.p.x, 10) && near(plan.p.y, 10)).toBe(true);
    // SI の字の幅 0.25 cm → 字の間隔 3.75 mm = 半角 1 字（高さ 5 × 0.5 × 幅の倍率）
    expect(near(plan.widthFactor, 1.5, 1e-3)).toBe(true);
    expect(near(by('UP').rotation, Math.PI / 2)).toBe(true);
    const mid = by('MID');
    expect(mid.hAlign).toBe(1);
    expect(near(mid.p2!.y, 150 - 2.5, 1e-6)).toBe(true);
    expect(near(by('L2').p.y, by('L1').p.y - 10, 1e-6)).toBe(true);
    // 縮尺の表記から縮尺を選ぶ
    expect(new HpglSource(plt(`SP1;PU400,400;LB${sj}\x03PD800,400;`)).guessScale()).toMatchObject({ scale: 200 });
  });

  it('線種（LT・UL）・塗りつぶし（RA・多角形）', () => {
    const { doc } = read(plt('SP1;LT2,10,1;PU0,0;PD4000,0;LT;UL5,60,40;LT5,5,1;PU0,400;PD4000,400;LT;PU0,1000;RA400,1400;PU1000,1000;PM0;PD1400,1000,1400,1400;PM2;FP;'));
    const ls = of(doc.entities, 'line').sort((a, b) => a.p1.y - b.p1.y);
    expect(doc.lineTypes.get(key(ls[0].lineType))?.pattern).toEqual([5, -5]);
    expect(doc.lineTypes.get(key(ls[1].lineType))?.pattern).toEqual([3, -2]);
    expect(of(doc.entities, 'solid').length).toBe(2);
  });

  it('このソフトで書いた HPGL を読み戻すと、元の位置・大きさ・文字に戻る', async () => {
    const doc = new CadDocument();
    doc.entities.push(
      { ...baseProps(), type: 'line', p1: { x: 1000, y: 2000 }, p2: { x: 6000, y: 2000 } },
      { ...baseProps(), color: 1, type: 'circle', c: { x: 3000, y: 4000 }, r: 500 },
      { ...baseProps(), type: 'arc', c: { x: 8000, y: 4000 }, r: 800, a0: 0, a1: Math.PI / 2 },
      {
        ...baseProps(),
        type: 'text',
        p: { x: 1000, y: 6000 },
        height: 250,
        rotation: 0,
        value: '平面図 A-1',
        widthFactor: 1,
        oblique: 0,
        hAlign: 0,
        vAlign: 0,
        style: 'STANDARD',
      },
    );
    const rec = recordDrawing(doc);
    const settings = { ...defaultPlotSettings(rec), paper: 'A3', landscape: true, scale: 50 as const, mono: false };
    const page = layoutPlot(rec, settings, MONO_METRICS)!;
    const bytes = writeHpgl(page);
    expect(detectFormat('x.plt', bytes)).toBe('hpgl');
    const src = new HpglSource(bytes);
    expect(src.guessScale()).toMatchObject({ scale: 50, fromFile: true });
    expect(src.info()).toMatchObject({ paper: 'A3', landscape: true });
    const { doc: back, report } = await openCadFile('back.plt', bytes, { hpgl: { source: src } });
    expect(report.warnings[0]).toContain('書き出したときの縮尺・位置に戻しました');
    // 座標は 0.025 mm 刻み → 1/50 で 1.25 の刻み（この 1 刻みまでのずれは許す）
    const tol = 1.3;
    const [l] = of(back.entities, 'line');
    expect(near(l.p1.x, 1000, tol) && near(l.p1.y, 2000, tol) && near(l.p2.x, 6000, tol)).toBe(true);
    const [c] = of(back.entities, 'circle');
    expect(near(c.c.x, 3000, tol) && near(c.c.y, 4000, tol) && near(c.r, 500, tol)).toBe(true);
    expect(c.color).toBe(1);
    const [a] = of(back.entities, 'arc');
    expect(near(a.r, 800, tol)).toBe(true);
    const [t] = texts(back.entities);
    expect(t.value).toBe('平面図 A-1');
    expect(near(t.height, 250, 1) && near(t.p.x, 1000, 1) && near(t.p.y, 6000, 1) && near(t.widthFactor, 1, 0.01)).toBe(true);
    // 保存・印刷で元の用紙・縮尺を引き継ぐ
    expect(suggestJwwLayout(back)).toMatchObject({ scale: 50, paperSize: 3 });
    expect(jwwPaperFrame(back)).toMatchObject({ paper: 'A3', scale: 50, source: 'hpgl' });
  });

  it('まとめて変換: HPGL に書き出し、HPGL を読んで DXF にする', async () => {
    const doc = new CadDocument();
    doc.entities.push({ ...baseProps(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } });
    const dxf = (await import('../src/io/dxf/writer.ts')).writeDxfR12(doc, { encoding: 'shift_jis' });
    const opts = { targets: ['hpgl' as const], jwwPaper: 3, pdf: { paper: 'A4', mono: true, lineWidth: 0.18 } };
    const [out] = await convertDrawing('a.dxf', dxf, opts, { font: null });
    expect(out.ext).toBe('plt');
    expect(String.fromCharCode(...out.bytes.subarray(0, 4))).toBe('IN;C');
    const [back] = await convertDrawing('a.plt', out.bytes, { ...opts, targets: ['dxf'] }, { font: null });
    const { doc: d2 } = await openCadFile('b.dxf', back.bytes);
    const [l] = of(d2.entities, 'line');
    expect(near(l.p2.x - l.p1.x, 100, 0.1)).toBe(true);
  });

  it('図形のない HPGL は読まない', () => {
    expect(() => read(plt('SP1;PU100,100;'))).toThrow(/図形にできる/);
  });
});
