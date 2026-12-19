import { describe, expect, it } from 'vitest';
import { CadDocument, key } from '../src/core/document.ts';
import { baseProps, type Entity } from '../src/core/entities.ts';
import { convertDrawing } from '../src/io/batch.ts';
import { i32, putI32, putU16, putVax, vax } from '../src/io/dgn/common.ts';
import { looksLikeDgn, readDgn } from '../src/io/dgn/reader.ts';
import { writeDgn } from '../src/io/dgn/writer.ts';
import { detectFormat, openCadFile, SAVE_FORMATS } from '../src/io/formats.ts';

const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol;
const of = <T extends Entity['type']>(es: Entity[], type: T): Extract<Entity, { type: T }>[] =>
  es.filter((e) => e.type === type) as Extract<Entity, { type: T }>[];

/** 設計ファイルの頭（2D、1 主単位 = 10 副単位 × 100 UOR） */
function tcb(opts: { d3?: boolean; sub?: number; uor?: number; ox?: number } = {}): Uint8Array {
  const b = new Uint8Array(1536);
  b[0] = opts.d3 ? 0xc8 : 0x08;
  b[1] = 0x09;
  putU16(b, 2, 766);
  putI32(b, 1112, opts.sub ?? 10);
  putI32(b, 1116, opts.uor ?? 100);
  b[1120] = 0x6d; // m
  b[1121] = 0x20;
  if (opts.d3) b[1214] = 0x40;
  if (opts.ox) putVax(b, 1240, opts.ox);
  return b;
}

/** 要素（data は 36 バイト目から） */
function elem(type: number, level: number, sym: number, data: number[] | Uint8Array, complex = false): Uint8Array {
  const n = 36 + data.length + (data.length & 1);
  const b = new Uint8Array(n);
  b[0] = level | (complex ? 0x80 : 0);
  b[1] = type;
  putU16(b, 2, n / 2 - 2);
  putU16(b, 30, (n - 32) / 2);
  putU16(b, 34, sym);
  b.set(data, 36);
  return b;
}

const ints = (...v: number[]): Uint8Array => {
  const b = new Uint8Array(v.length * 4);
  v.forEach((x, i) => putI32(b, i * 4, x));
  return b;
};
const vaxes = (...v: number[]): Uint8Array => {
  const b = new Uint8Array(v.length * 8);
  v.forEach((x, i) => putVax(b, i * 8, x));
  return b;
};
const cat = (...parts: (Uint8Array | number[])[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const file = (...els: Uint8Array[]): Uint8Array => cat(tcb(), ...els, [0xff, 0xff]);

describe('DGN の数の形', () => {
  it('VAX の小数と 32 ビットの整数を、書いて読むと元に戻る', () => {
    const b = new Uint8Array(8);
    for (const v of [1, -1, 0.5, 1000, 123456.789, -0.001, 2 ** 40 + 0.25, 1e-20]) {
      putVax(b, 0, v);
      expect(vax(b, 0) / v).toBeCloseTo(1, 14);
    }
    putVax(b, 0, 0);
    expect(vax(b, 0)).toBe(0);
    // VAX の 1.0 は 40 80 00 00 …（語の中はリトルエンディアン、指数 129）
    putVax(b, 0, 1);
    expect([...b.subarray(0, 2)]).toEqual([0x80, 0x40]);
    for (const v of [0, 1, -1, 123456789, -2000000000, 0x7fffffff]) {
      putI32(b, 0, v);
      expect(i32(b, 0)).toBe(v);
    }
    // 上位の語が先
    putI32(b, 0, 0x12345678);
    expect([...b.subarray(0, 4)]).toEqual([0x34, 0x12, 0x78, 0x56]);
  });

  it('DGN V7 を見分け、V8（OLE）は読めないことを知らせる', async () => {
    const f = file(elem(3, 1, 0, ints(0, 0, 1000, 0)));
    expect(looksLikeDgn(f)).toBe(true);
    expect(detectFormat('a.dat', f)).toBe('dgn');
    const ole = new Uint8Array(512);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(detectFormat('b.dgn', ole)).toBe('dgn');
    await expect(openCadFile('b.dgn', ole)).rejects.toThrow(/V8/);
  });
});

describe('DGN の読み込み', () => {
  it('線・折れ線・多角形・円・円弧・楕円・文字を、主単位の座標で読む', () => {
    // 1 主単位 = 1000 UOR
    const sym = (color: number, weight: number, style: number): number => (color << 8) | (weight << 3) | style;
    const k = 1000;
    const lineString = (type: number, pts: number[][]): Uint8Array => {
      const d = new Uint8Array(2 + pts.length * 8);
      putU16(d, 0, pts.length);
      pts.forEach((p, i) => d.set(ints(p[0] * k, p[1] * k), 2 + i * 8));
      return elem(type, 2, sym(3, 2, 2), d);
    };
    const text = new TextEncoder().encode('ABC');
    const f = file(
      elem(3, 1, sym(0, 0, 0), ints(1 * k, 2 * k, 11 * k, 2 * k)),
      lineString(4, [
        [0, 0],
        [5, 0],
        [5, 5],
      ]),
      lineString(6, [
        [10, 10],
        [20, 10],
        [20, 20],
        [10, 10],
      ]),
      // 円（楕円の要素で 2 つの軸が同じ）
      elem(15, 3, 0, cat(vaxes(4 * k, 4 * k), ints(0), vaxes(50 * k, 50 * k))),
      // 円弧: 0° から 90°
      elem(16, 3, 0, cat(ints(0, 90 * 360000), vaxes(2 * k, 2 * k), ints(0), vaxes(30 * k, 30 * k))),
      // 時計回りの円弧（掃引角が負）: 90° から 0°
      elem(16, 3, 0, cat(ints(90 * 360000, (90 * 360000) | 0x80000000), vaxes(2 * k, 2 * k), ints(0), vaxes(40 * k, 30 * k))),
      // 楕円: 長軸 6・短軸 3、30° 傾ける
      elem(15, 3, 0, cat(vaxes(6 * k, 3 * k), ints(30 * 360000), vaxes(70 * k, 70 * k))),
      // 文字: 高さ 2.5、幅 2.5、45°
      elem(17, 4, 0, cat([1, 2], ints((2.5 * k * 1000) / 6, (2.5 * k * 1000) / 6, 45 * 360000, 100 * k, 0), [text.length, 0], text)),
    );
    // この試験の頭は 1 主単位 = 10 × 100 = 1000 UOR
    const { doc, report } = readDgn(f, 'a.dgn');
    expect(report.format).toBe('DGN');
    const es = doc.entities;
    const [ln] = of(es, 'line');
    expect([ln.p1.x, ln.p1.y, ln.p2.x, ln.p2.y]).toEqual([1, 2, 11, 2]);
    expect(ln.layer).toBe('1');
    const pls = of(es, 'polyline');
    expect(pls.map((p) => [p.closed, p.vertices.length])).toEqual([
      [false, 3],
      [true, 3],
    ]);
    expect(pls[0].layer).toBe('2');
    expect(pls[0].lineType).toBe('DGN_2');
    expect(doc.lineTypes.get(key('DGN_2'))?.pattern).toEqual([3, -1.5]);
    expect(pls[0].lineWeight).toBe(35); // 太さ 2 = 0.37 mm → 0.35
    expect(pls[0].color).toBe(1); // 既定の色表の 3 番は赤
    const [c] = of(es, 'circle');
    expect([c.c.x, c.c.y, c.r]).toEqual([50, 50, 4]);
    const arcs = of(es, 'arc');
    expect(near(arcs[0].a0, 0) && near(arcs[0].a1, Math.PI / 2)).toBe(true);
    expect(near(arcs[1].a0, 0) && near(arcs[1].a1, Math.PI / 2)).toBe(true);
    const [el] = of(es, 'ellipse');
    expect(near(Math.hypot(el.major.x, el.major.y), 6)).toBe(true);
    expect(near(Math.atan2(el.major.y, el.major.x), Math.PI / 6)).toBe(true);
    expect(el.ratio).toBeCloseTo(0.5, 9);
    const [t] = of(es, 'text');
    expect(t.value).toBe('ABC');
    expect(t.height).toBeCloseTo(2.5, 4);
    expect(t.widthFactor).toBe(1);
    expect(t.rotation).toBeCloseTo(Math.PI / 4, 9);
    expect([t.p.x, t.p.y]).toEqual([100, 0]);
    expect(report.warnings[0]).toContain('2D');
  });

  it('色表・塗りつぶし・セル・削除した要素・3D', () => {
    // 色表: 0 番を緑に
    const ct = new Uint8Array(806 - 36);
    ct[41 - 36] = 0;
    ct[42 - 36] = 255;
    ct[43 - 36] = 0;
    const table = elem(5, 1, 0, ct);
    // 塗りつぶした多角形（属性の 0x0041、塗りの色 0）
    const d = new Uint8Array(2 + 4 * 8);
    putU16(d, 0, 4);
    [
      [0, 0],
      [1000, 0],
      [1000, 1000],
      [0, 0],
    ].forEach((p, i) => d.set(ints(p[0], p[1]), 2 + i * 8));
    const shape = elem(6, 1, 0, cat(d, [0x07, 0x10, 0x41, 0x00, 0x02, 0x08, 0x01, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]));
    putU16(shape, 30, (36 + d.length - 32) / 2);
    shape[33] |= 0x08; // 属性あり
    // セルの中の線、削除した線
    const cellHdr = elem(2, 1, 0, new Uint8Array(56));
    const inCell = elem(3, 1, 0, ints(0, 5000, 1000, 5000), true);
    const deleted = elem(3, 1, 0, ints(0, 0, 9, 9));
    deleted[1] |= 0x80;
    const f = file(table, shape, cellHdr, inCell, deleted);
    const { doc } = readDgn(f, 'b.dgn');
    const [h] = of(doc.entities, 'hatch');
    expect(h.solid).toBe(true);
    expect(h.loops[0].length).toBe(3);
    expect(h.color).toBe(3); // 緑
    // 塗りと同じ色の輪郭は書かない
    expect(of(doc.entities, 'polyline').length).toBe(0);
    expect(of(doc.entities, 'line').map((l) => l.p1.y)).toEqual([5]);

    // 3D: 線（x, y, z）と、四元数で 90° 回した円弧
    const q = Math.SQRT1_2 * 2 ** 31;
    const f3 = cat(
      tcb({ d3: true, sub: 1, uor: 1 }),
      elem(3, 7, 0, ints(1, 2, 3, 4, 5, 6)),
      elem(16, 7, 0, cat(ints(0, 90 * 360000), vaxes(10, 10), ints(Math.round(q), 0, 0, Math.round(q)), vaxes(0, 0, 0))),
      [0xff, 0xff],
    );
    const r3 = readDgn(f3, 'c.dgn');
    const [l3] = of(r3.doc.entities, 'line');
    expect([l3.p1.x, l3.p1.y, l3.p2.x, l3.p2.y]).toEqual([1, 2, 4, 5]);
    const [a3] = of(r3.doc.entities, 'arc');
    expect(a3.a0).toBeCloseTo(Math.PI / 2, 6);
    expect(a3.a1).toBeCloseTo(Math.PI, 6);
    expect(r3.report.version).toBe('V7 3D');
  });
});

describe('DGN の書き出し', () => {
  const sample = (): CadDocument => {
    const doc = new CadDocument();
    doc.fileName = 'sample.dxf';
    doc.ensureLayer('壁', 1);
    doc.ensureLayer('5', 7);
    doc.lineTypes.set(key('DASHED'), {
      name: 'DASHED',
      description: '',
      pattern: [6, -1.5],
    });
    const b = (layer = '壁'): ReturnType<typeof baseProps> => baseProps(layer);
    doc.blocks.set('MARK', {
      name: 'MARK',
      base: { x: 0, y: 0 },
      flags: 0,
      entities: [{ ...b('0'), type: 'circle', c: { x: 0, y: 0 }, r: 100 }],
    });
    const es: Entity[] = [
      {
        ...b(),
        type: 'line',
        p1: { x: 0, y: 0 },
        p2: { x: 3000, y: 1500.5 },
        lineType: 'DASHED',
        lineWeight: 50,
      },
      {
        ...b('5'),
        type: 'circle',
        c: { x: 1000, y: 1000 },
        r: 250.25,
        color: 5,
      },
      {
        ...b('5'),
        type: 'arc',
        c: { x: -500, y: 200 },
        r: 300,
        a0: Math.PI / 6,
        a1: Math.PI * 1.25,
        trueColor: 0x123456,
      },
      {
        ...b(),
        type: 'ellipse',
        c: { x: 2000, y: -800 },
        major: { x: 0, y: 400 },
        ratio: 0.25,
        t0: 0.5,
        t1: 2.5,
      },
      {
        ...b(),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0, bulge: 0 },
          { x: 100, y: 0, bulge: 1 },
          { x: 100, y: 100, bulge: 0 },
          { x: 0, y: 100, bulge: 0 },
        ],
        closed: true,
        width: 0,
      },
      {
        ...b(),
        type: 'polyline',
        vertices: Array.from({ length: 250 }, (_, i) => ({
          x: i * 10,
          y: (i % 7) * 3,
          bulge: 0,
        })),
        closed: false,
        width: 0,
      },
      {
        ...b(),
        type: 'text',
        p: { x: 10, y: 20 },
        height: 350,
        rotation: Math.PI / 2,
        value: '図面 A-1',
        widthFactor: 0.8,
        oblique: 0,
        hAlign: 0,
        vAlign: 0,
        style: 'STANDARD',
      },
      {
        ...b(),
        type: 'text',
        p: { x: 0, y: 0 },
        p2: { x: 5000, y: 5000 },
        height: 200,
        rotation: 0,
        value: 'CENTER',
        widthFactor: 1,
        oblique: 0,
        hAlign: 1,
        vAlign: 2,
        style: 'STANDARD',
      },
      {
        ...b(),
        type: 'hatch',
        pattern: 'SOLID',
        solid: true,
        loops: [
          [
            { x: 0, y: 0 },
            { x: 50, y: 0 },
            { x: 50, y: 50 },
          ],
        ],
        patternLines: [],
        patternAngle: 0,
        patternScale: 1,
        color: 2,
      },
      { ...b(), type: 'point', p: { x: 7, y: 8 } },
      {
        ...b(),
        type: 'insert',
        block: 'MARK',
        p: { x: 4000, y: 4000 },
        sx: 2,
        sy: 2,
        rotation: 0,
        cols: 1,
        rows: 1,
        colSpacing: 0,
        rowSpacing: 0,
        attribs: [],
      },
    ];
    doc.entities.push(...es);
    return doc;
  };

  it('書いて読むと、同じ図形になる', () => {
    const doc = sample();
    const { bytes, warnings } = writeDgn(doc);
    expect(looksLikeDgn(bytes)).toBe(true);
    expect([...bytes.subarray(bytes.length - 2)]).toEqual([0xff, 0xff]);
    expect(warnings[0]).toContain('mm');
    expect(warnings.join()).toMatch(/0 → 1、壁 → 2/);
    expect(warnings.join()).toMatch(/5 → 5/);
    const { doc: r } = readDgn(bytes, 'sample.dgn');
    const es = r.entities;

    const [ln] = of(es, 'line');
    expect([ln.p1.x, ln.p1.y, ln.p2.x, ln.p2.y]).toEqual([0, 0, 3000, 1500.5]);
    expect(ln.layer).toBe('2');
    expect(ln.lineWeight).toBe(50);
    expect(r.lineTypes.get(key(ln.lineType))?.pattern).toEqual([6, -1.5]);
    expect(ln.color).toBe(1); // 赤（レイヤーの色）

    const circles = of(es, 'circle');
    expect(circles.map((c) => [c.c.x, c.c.y, c.r, c.layer])).toEqual([
      [1000, 1000, 250.25, '5'],
      [4000, 4000, 200, '2'],
    ]);
    expect(circles[0].color).toBe(5);

    const arcs = of(es, 'arc');
    const a = arcs.find((x) => x.r === 300)!;
    expect(a.a0).toBeCloseTo(Math.PI / 6, 6);
    expect(a.a1).toBeCloseTo(Math.PI * 1.25, 6);
    expect(a.trueColor).toBe(0x123456);
    // ポリラインのふくらみは円弧に（半径 50）
    expect(arcs.some((x) => near(x.r, 50, 1e-6) && near(x.c.x, 100) && near(x.c.y, 50))).toBe(true);

    const [el] = of(es, 'ellipse');
    expect([el.c.x, el.c.y]).toEqual([2000, -800]);
    expect(el.major.x).toBeCloseTo(0, 6);
    expect(el.major.y).toBeCloseTo(400, 6);
    expect(el.ratio).toBeCloseTo(0.25, 9);
    expect(el.t0).toBeCloseTo(0.5, 6);
    expect(el.t1).toBeCloseTo(2.5, 6);

    // 250 点の折れ線は、つないだ折れ線（複合の線）に書き、読むと 1 本に戻る
    const long = of(es, 'polyline').filter((p) => p.vertices.length > 100);
    expect(long.length).toBe(1);
    expect(long[0].vertices.length).toBe(250);
    expect(long[0].vertices[249]).toMatchObject({ x: 2490, y: (249 % 7) * 3 });

    const ts = of(es, 'text');
    const jp = ts.find((t) => t.value === '図面 A-1')!;
    expect(jp.height).toBeCloseTo(350, 3);
    expect(jp.widthFactor).toBe(0.8);
    expect(jp.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect([jp.p.x, jp.p.y]).toEqual([10, 20]);
    // 中央・中の配置は、左下の基準点に直る（幅 = 6 字 × 高さの半分）
    const ce = ts.find((t) => t.value === 'CENTER')!;
    expect(ce.p.x).toBeCloseTo(5000 - 300, 3);
    expect(ce.p.y).toBeCloseTo(5000 - 100, 3);

    const [h] = of(es, 'hatch');
    expect(h.loops[0].map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [50, 0],
      [50, 50],
    ]);
    expect(h.color).toBe(2);
    expect(of(es, 'point').map((p) => [p.p.x, p.p.y])).toEqual([[7, 8]]);
  });

  it('点の多い塗りつぶしは複合の形に書き、読むと 1 つの塗りつぶしに戻る', () => {
    const doc = new CadDocument();
    const loop = Array.from({ length: 150 }, (_, i) => ({
      x: 100 * Math.cos((i / 150) * 2 * Math.PI),
      y: 100 * Math.sin((i / 150) * 2 * Math.PI),
    }));
    doc.entities.push({
      ...baseProps('0'),
      type: 'hatch',
      pattern: 'SOLID',
      solid: true,
      loops: [loop],
      patternLines: [],
      patternAngle: 0,
      patternScale: 1,
      color: 4,
    });
    const { doc: r } = readDgn(writeDgn(doc).bytes, 'h.dgn');
    expect(r.entities.map((e) => e.type)).toEqual(['hatch']);
    const [h] = of(r.entities, 'hatch');
    expect(h.loops[0].length).toBe(150);
    expect(h.loops[0][75].x).toBeCloseTo(-100, 3);
    expect(h.color).toBe(4);
  });

  it('遠い座標・保存の形式・まとめて変換', async () => {
    const doc = new CadDocument();
    doc.entities.push({
      ...baseProps('0'),
      type: 'line',
      p1: { x: 3.5e8, y: 1.2e8 },
      p2: { x: 3.5e8 + 1234.5, y: 1.2e8 },
    });
    const { bytes, warnings } = writeDgn(doc);
    expect(warnings[0]).toMatch(/1000|100 単位/);
    const [ln] = of(readDgn(bytes, 'x.dgn').doc.entities, 'line');
    expect(ln.p1.x).toBeCloseTo(3.5e8, 2);
    expect(ln.p2.x - ln.p1.x).toBeCloseTo(1234.5, 2);

    const fmt = SAVE_FORMATS.find((f) => f.id === 'dgn')!;
    expect(fmt.ext).toBe('dgn');
    const saved = await fmt.write(doc);
    expect(looksLikeDgn(saved.bytes)).toBe(true);
    const opened = await openCadFile('x.dgn', saved.bytes);
    expect(opened.report.format).toBe('DGN');

    const out = await convertDrawing(
      'x.dgn',
      saved.bytes,
      {
        targets: ['dxf', 'dgn'],
        jwwPaper: 3,
        pdf: { paper: 'A4', mono: true, lineWidth: 0.18 },
      },
      { font: null },
    );
    expect(out.map((o) => o.ext)).toEqual(['dxf', 'dgn']);
    expect(() => writeDgn(new CadDocument())).toThrow(/図形がありません/);
  });
});
