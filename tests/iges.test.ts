import { describe, expect, it } from 'vitest';
import { CadDocument, key } from '../src/core/document.ts';
import { baseProps, type Entity } from '../src/core/entities.ts';
import { convertDrawing } from '../src/io/batch.ts';
import { fmtReal, parseParams } from '../src/io/iges/common.ts';
import { looksLikeIges, readIges } from '../src/io/iges/reader.ts';
import { writeIges } from '../src/io/iges/writer.ts';
import { detectFormat, openCadFile, SAVE_FORMATS } from '../src/io/formats.ts';

const near = (a: number, b: number, tol = 1e-9): boolean => Math.abs(a - b) <= tol;
const of = <T extends Entity['type']>(es: Entity[], type: T): Extract<Entity, { type: T }>[] =>
  es.filter((e) => e.type === type) as Extract<Entity, { type: T }>[];
const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

interface E {
  type: number;
  params: string;
  form?: number;
  level?: number;
  color?: number;
  font?: number;
  matrix?: number;
  status?: string;
  weight?: number;
}

/** IGES を組み立てる（目録の番号は 1, 3, 5, …） */
function iges(ents: E[], unit = 2): Uint8Array {
  const seq = (n: number): string => String(n).padStart(7, '0');
  const f8 = (v: string | number): string => String(v).padStart(8);
  const g = `1H,,1H;,4HTEST,6Ha.igs,4HTEST,3H1.0,32,38,6,308,15,4HTEST,1.,${unit},2HMM,10,1.,15H20260101.000000,0.001,1000.,,,11,0,15H20260101.000000;`;
  const lines: string[] = ['test'.padEnd(72) + 'S' + seq(1)];
  const gl: string[] = [];
  for (let i = 0; i < g.length; i += 72) gl.push(g.slice(i, i + 72));
  gl.forEach((t, k) => lines.push(t.padEnd(72) + 'G' + seq(k + 1)));
  const pl: string[] = [];
  const info: { start: number; count: number }[] = [];
  ents.forEach((e, k) => {
    const s = `${e.type},${e.params};`;
    const start = pl.length + 1;
    for (let i = 0; i < s.length; i += 64) pl.push(s.slice(i, i + 64).padEnd(64) + f8(k * 2 + 1) + 'P' + seq(pl.length + 1));
    info.push({ start, count: pl.length + 1 - start });
  });
  ents.forEach((e, k) => {
    lines.push([e.type, info[k].start, 0, e.font ?? 1, e.level ?? 0, 0, e.matrix ?? 0, 0].map(f8).join('') + (e.status ?? '00000000') + 'D' + seq(k * 2 + 1));
    lines.push([e.type, e.weight ?? 0, e.color ?? 0, info[k].count, e.form ?? 0, '', '', '', 0].map(f8).join('') + 'D' + seq(k * 2 + 2));
  });
  lines.push(...pl);
  lines.push(`S${seq(1)}G${seq(gl.length)}D${seq(ents.length * 2)}P${seq(pl.length)}`.padEnd(72) + 'T' + seq(1));
  return enc(lines.join('\n') + '\n');
}

describe('IGES の値の並び', () => {
  it('数・文字列（ホレリス）・空の値を読む', () => {
    expect(parseParams('110,1.,2.5D1,-3E-1,,5HA,B;C;')).toEqual([110, 1, 25, -0.3, null, 'A,B;C']);
    expect(parseParams('1H,,1H;,3HABC;')).toEqual([',', ';', 'ABC']);
    expect(fmtReal(1)).toBe('1.');
    expect(fmtReal(-0.25)).toBe('-0.25');
    expect(fmtReal(2.5e-7)).toBe('2.5D-7');
    expect(fmtReal(1e-20)).toBe('0.');
  });

  it('IGES を見分ける', () => {
    const f = iges([{ type: 110, params: '0.,0.,0.,1.,0.,0.' }]);
    expect(looksLikeIges(f)).toBe(true);
    expect(detectFormat('a.dat', f)).toBe('iges');
    expect(detectFormat('a.igs', enc('x'))).toBe('iges');
  });
});

describe('IGES の読み込み', () => {
  it('線・円弧・円・楕円・折れ線・B スプライン・文字・色・レベル・部品・複合曲線', () => {
    const f = iges([
      /* 1 */ { type: 110, params: '1.,2.,3.,11.,2.,3.', level: 5, color: 2, font: 2, weight: 5 },
      /* 3 */ { type: 124, params: '0.,-1.,0.,100.,1.,0.,0.,0.,0.,0.,1.,0.' },
      // 円弧: 中心 (10,0)・半径 5・0°→90°。行列で 90° 回して (100,0) へ
      /* 5 */ { type: 100, params: '0.,10.,0.,15.,0.,10.,5.', matrix: 3 },
      // 円: 始点 = 終点
      /* 7 */ { type: 100, params: '0.,50.,50.,54.,50.,54.,50.', color: -9 },
      /* 9 */ { type: 314, params: '0.,0.,100.,4HBLUE', status: '00000200' },
      // 楕円: x²/36 + y²/9 = 1（9x² + 36y² − 324 = 0）の全周
      /* 11 */ { type: 104, params: '9.,0.,36.,0.,0.,-324.,0.,6.,0.,6.,0.', form: 1 },
      // 3D の折れ線（106 の 12 番）
      /* 13 */ { type: 106, params: '2,3,0.,0.,9.,5.,0.,9.,5.,5.,9.', form: 12 },
      // B スプライン（2 次・3 点）
      /* 15 */ { type: 126, params: '2,2,1,0,1,0,0.,0.,0.,1.,1.,1.,1.,1.,1.,0.,0.,0.,5.,10.,0.,10.,0.,0.,0.,1.,0.,0.,1.' },
      // 注記: 高さ 2.5、幅 5（5 字 × 2.5 × 0.5 × 0.8 = 5）
      /* 17 */ { type: 212, params: '1,5,5.,2.5,1,1.5707963267949,0.,0,0,20.,30.,0.,5HHELLO', level: 7 },
      /* 19 */ { type: 406, params: '2,0,4H壁'.replace('4H壁', '2H\x95\xc7'), form: 3, level: 7 },
      // 部品（308）と配置（408）: 部品の中の線を 2 倍して (200,200) に
      /* 21 */ { type: 110, params: '0.,0.,0.,1.,0.,0.', status: '00010000' },
      /* 23 */ { type: 308, params: '0,4HPART,1,21' },
      /* 25 */ { type: 408, params: '23,200.,200.,0.,2.' },
      // 複合曲線: 中の線 2 本
      /* 27 */ { type: 110, params: '0.,100.,0.,10.,100.,0.', status: '00010000' },
      /* 29 */ { type: 110, params: '10.,100.,0.,10.,110.,0.', status: '00010000' },
      /* 31 */ { type: 102, params: '2,27,29' },
      // 見えない図形・面
      /* 33 */ { type: 110, params: '0.,0.,0.,9.,9.,0.', status: '01000000' },
      /* 35 */ { type: 128, params: '1,1,1,1,0,0,1,0,0' },
    ]);
    const { doc, report } = readIges(f, 'a.igs');
    expect(report.format).toBe('IGES');
    expect(report.version).toContain('TEST');
    const es = doc.entities;
    const lines = of(es, 'line');
    expect(lines.map((l) => [l.p1.x, l.p1.y, l.p2.x, l.p2.y])).toEqual([
      [1, 2, 11, 2],
      [200, 200, 202, 200],
      [0, 100, 10, 100],
      [10, 100, 10, 110],
    ]);
    expect(lines[0].layer).toBe('5');
    expect(lines[0].color).toBe(1);
    expect(lines[0].lineType).toBe('IGES_DASHED');
    expect(doc.lineTypes.get(key('IGES_DASHED'))?.pattern).toEqual([3, -1.5]);
    expect(lines[0].lineWeight).toBe(50); // 5 / 10 × 1 mm
    const [arc] = of(es, 'arc');
    expect(near(arc.c.x, 100) && near(arc.c.y, 10)).toBe(true);
    expect(arc.a0).toBeCloseTo(Math.PI / 2, 9);
    expect(arc.a1).toBeCloseTo(Math.PI, 9);
    const [c] = of(es, 'circle');
    expect([c.c.x, c.c.y, c.r]).toEqual([50, 50, 4]);
    expect(c.color).toBe(5); // 青
    const [el] = of(es, 'ellipse');
    expect([el.major.x, el.major.y, el.ratio]).toEqual([6, 0, 0.5]);
    const [pl] = of(es, 'polyline');
    expect(pl.vertices.map((v) => [v.x, v.y])).toEqual([
      [0, 0],
      [5, 0],
      [5, 5],
    ]);
    const [sp] = of(es, 'spline');
    expect(sp.degree).toBe(2);
    expect(sp.controlPoints[1]).toEqual({ x: 5, y: 10 });
    const [t] = of(es, 'text');
    expect(t.value).toBe('HELLO');
    expect(t.height).toBe(2.5);
    expect(t.widthFactor).toBe(0.8);
    expect([t.p.x, t.p.y]).toEqual([20, 30]);
    expect(t.layer).toBe('壁');
    expect(report.warnings.join()).toMatch(/面・立体 1 個/);
    expect(doc.header.insUnits).toBe(4);
  });

  it('時計回りの円弧（裏返す行列）・インチの単位', () => {
    const f = iges(
      [
        { type: 124, params: '1.,0.,0.,0.,0.,-1.,0.,0.,0.,0.,-1.,0.' },
        // 定義の空間で (0,0) 中心、(1,0) → (0,1)。y を裏返すと (1,0) → (0,-1) の時計回り
        { type: 100, params: '0.,0.,0.,1.,0.,0.,1.', matrix: 1 },
      ],
      1,
    );
    const { doc, report } = readIges(f, 'b.igs');
    const [a] = of(doc.entities, 'arc');
    expect(a.a0).toBeCloseTo((3 * Math.PI) / 2, 9);
    expect(a.a1).toBeCloseTo(0, 9);
    expect(doc.header.insUnits).toBe(1);
    expect(report.warnings[0]).toContain('IN');
  });
});

describe('IGES の書き出し', () => {
  const sample = (): CadDocument => {
    const doc = new CadDocument();
    doc.fileName = 'sample.dxf';
    doc.ensureLayer('壁', 1);
    doc.ensureLayer('5', 7);
    doc.lineTypes.set(key('CENTER'), { name: 'CENTER', description: '', pattern: [12, -3, 0, -3] });
    const b = (layer = '壁'): ReturnType<typeof baseProps> => baseProps(layer);
    doc.blocks.set('MARK', { name: 'MARK', base: { x: 0, y: 0 }, flags: 0, entities: [{ ...b('0'), type: 'circle', c: { x: 0, y: 0 }, r: 100 }] });
    doc.entities.push(
      { ...b(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 3000, y: 1500.5 }, lineType: 'CENTER', lineWeight: 50 },
      { ...b('5'), type: 'circle', c: { x: 1000, y: 1000 }, r: 250.25, color: 5 },
      { ...b('5'), type: 'arc', c: { x: -500, y: 200 }, r: 300, a0: Math.PI / 6, a1: Math.PI * 1.25, trueColor: 0x123456 },
      { ...b(), type: 'ellipse', c: { x: 2000, y: -800 }, major: { x: 0, y: 400 }, ratio: 0.25, t0: 0.5, t1: 2.5 },
      {
        ...b(),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0, bulge: 0 },
          { x: 100, y: 0, bulge: 1 },
          { x: 100, y: 100, bulge: -1 },
          { x: 100, y: 200, bulge: 0 },
        ],
        closed: false,
        width: 0,
      },
      {
        ...b(),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0, bulge: 0 },
          { x: 10, y: 0, bulge: 0 },
          { x: 10, y: 10, bulge: 0 },
        ],
        closed: true,
        width: 0,
      },
      {
        ...b(),
        type: 'spline',
        degree: 3,
        controlPoints: [
          { x: 0, y: 0 },
          { x: 10, y: 20 },
          { x: 30, y: 20 },
          { x: 40, y: 0 },
        ],
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        weights: [1, 1, 1, 1],
        fitPoints: [],
        closed: false,
      },
      { ...b(), type: 'text', p: { x: 10, y: 20 }, height: 350, rotation: Math.PI / 2, value: '図面 A-1', widthFactor: 0.8, oblique: 0, hAlign: 0, vAlign: 0, style: 'STANDARD' },
      { ...b(), type: 'point', p: { x: 7, y: 8 } },
      { ...b(), type: 'insert', block: 'MARK', p: { x: 4000, y: 4000 }, sx: 2, sy: 2, rotation: 0, cols: 1, rows: 1, colSpacing: 0, rowSpacing: 0, attribs: [] },
    );
    return doc;
  };

  it('書いて読むと、同じ図形になる', () => {
    const { bytes, warnings } = writeIges(sample());
    expect(looksLikeIges(bytes)).toBe(true);
    // すべての行が 80 文字
    const rows = new TextDecoder('latin1').decode(bytes).split('\r\n').filter(Boolean);
    expect(rows.every((l) => l.length === 80)).toBe(true);
    expect(rows[rows.length - 1].slice(72)).toBe('T0000001');
    expect(warnings[0]).toContain('MM');
    expect(warnings.join()).toMatch(/（壁 → 1）/);
    const { doc: r } = readIges(bytes, 'sample.igs');
    const es = r.entities;

    const lines = of(es, 'line');
    const ln = lines.find((l) => l.p2.x === 3000)!;
    expect([ln.p1.x, ln.p1.y, ln.p2.y]).toEqual([0, 0, 1500.5]);
    expect(ln.layer).toBe('壁');
    expect(ln.lineWeight).toBe(50);
    expect(ln.lineType).toBe('IGES_CENTER');
    expect(ln.color).toBe(1);

    const circles = of(es, 'circle');
    expect(circles.map((c) => [c.c.x, c.c.y, c.r, c.layer])).toEqual([
      [1000, 1000, 250.25, '5'],
      [4000, 4000, 200, '壁'],
    ]);
    expect(circles[0].color).toBe(5);

    const arcs = of(es, 'arc');
    const a = arcs.find((x) => near(x.r, 300))!;
    expect(a.a0).toBeCloseTo(Math.PI / 6, 9);
    expect(a.a1).toBeCloseTo(Math.PI * 1.25, 9);
    expect(a.trueColor).toBe(0x123456);
    // ポリラインのふくらみ: 反時計回り（中心 (100,50)）と時計回り（中心 (100,150)）
    const ccw = arcs.find((x) => near(x.c.y, 50, 1e-9))!;
    expect(ccw.a0).toBeCloseTo((3 * Math.PI) / 2, 9);
    expect(ccw.a1).toBeCloseTo(Math.PI / 2, 9);
    const cw = arcs.find((x) => near(x.c.y, 150, 1e-9))!;
    expect(cw.r).toBeCloseTo(50, 9);
    expect(cw.a0).toBeCloseTo(Math.PI / 2, 9);
    expect(cw.a1).toBeCloseTo((3 * Math.PI) / 2, 9);

    const [el] = of(es, 'ellipse');
    expect([el.c.x, el.c.y]).toEqual([2000, -800]);
    expect(el.major.x).toBeCloseTo(0, 9);
    expect(el.major.y).toBeCloseTo(400, 9);
    expect(el.ratio).toBeCloseTo(0.25, 12);
    expect(el.t0).toBeCloseTo(0.5, 9);
    expect(el.t1).toBeCloseTo(2.5, 9);

    const closed = of(es, 'polyline').find((p) => p.closed)!;
    expect(closed.vertices.length).toBe(3);

    const [sp] = of(es, 'spline');
    expect(sp.degree).toBe(3);
    expect(sp.knots).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(sp.controlPoints[2]).toEqual({ x: 30, y: 20 });

    const [t] = of(es, 'text');
    expect(t.value).toBe('図面 A-1');
    expect(t.height).toBe(350);
    expect(t.widthFactor).toBe(0.8);
    expect(t.rotation).toBeCloseTo(Math.PI / 2, 12);
    expect([t.p.x, t.p.y]).toEqual([10, 20]);
    expect(of(es, 'point').map((p) => [p.p.x, p.p.y])).toEqual([[7, 8]]);
  });

  it('保存の形式・開く・まとめて変換', async () => {
    const doc = new CadDocument();
    doc.entities.push({ ...baseProps('0'), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } });
    const fmt = SAVE_FORMATS.find((f) => f.id === 'iges')!;
    expect(fmt.ext).toBe('igs');
    const saved = await fmt.write(doc);
    const opened = await openCadFile('x.igs', saved.bytes);
    expect(opened.report.format).toBe('IGES');
    expect(of(opened.doc.entities, 'line').length).toBe(1);
    const out = await convertDrawing('x.igs', saved.bytes, { targets: ['dxf', 'iges'], jwwPaper: 3, pdf: { paper: 'A4', mono: true, lineWidth: 0.18 } }, { font: null });
    expect(out.map((o) => o.ext)).toEqual(['dxf', 'igs']);
    expect(() => writeIges(new CadDocument())).toThrow(/図形がありません/);
  });
});
