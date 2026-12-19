import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { DEFAULT_DIM_STYLE, linearDim, makeDimension, radialDim } from '../src/core/dimension.ts';
import { baseProps, type Entity, type EntityBase } from '../src/core/entities.ts';
import { encodeShiftJis } from '../src/io/encoding.ts';
import { detectFormat, openCadFile, SAVE_FORMATS } from '../src/io/formats.ts';
import { parseP21 } from '../src/io/sxf/p21.ts';
import { writeP21 } from '../src/io/sxf/p21write.ts';
import { parseSfc, tokenizeSfcParams, writeSfc } from '../src/io/sxf/sfc.ts';
import { decodeStepString, encodeStepString, parseStep } from '../src/io/sxf/step.ts';
import { readP21, readSfc, writeSxf } from '../src/io/sxf/index.ts';
import { documentToSxf, toPitch } from '../src/io/sxf/writer.ts';

// ---------------------------------------------------------------- 試験用の SXF を組み立てる

const HEAD = (mode: string) =>
  [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('SCADEC level2 ${mode}'),'2;1');`,
    "FILE_NAME('t','2026-12-17T00:00:00',(''),(''),'SCADEC_API_Ver3.10$$3.1','test','');",
    "FILE_SCHEMA(('ASSOCIATIVE_DRAUGHTING'));",
    'ENDSEC;',
    'DATA;',
  ].join('\r\n');

/** SFC のレコードを並べた文字列（" は \' に置き換える） */
function sfc(records: string[]): string {
  let id = 0;
  const body = records.map((r) => `/*SXF\r\n#${(id += 10)} = ${r.replace(/"/g, "\\'")}\r\nSXF*/`).join('\r\n');
  return `${HEAD('feature_mode')}\r\n${body}\r\nENDSEC;\r\nEND-ISO-10303-21;\r\n`;
}

const SAMPLE = sfc([
  `pre_defined_colour_feature("red")`,
  `user_defined_colour_feature('10','20','30')`,
  `user_defined_font_feature("mydash",'2','(3.000000,1.000000)')`,
  `width_feature('0.350000')`,
  `width_feature('0.330000')`,
  `text_font_feature("ＭＳ ゴシック")`,
  `layer_feature("壁",'1')`,
  `layer_feature("寸法",'0')`,
  // 部分図（実寸）
  `line_feature('1','2','2','4','0.000000','0.000000','5000.000000','0.000000')`,
  `arc_feature('1','17','1','11','0.000000','0.000000','1000.000000','1','0.000000','90.0000000000000')`,
  `text_string_feature('1','1','1',"部屋 A",'2500.000000','500.000000','300.000000','1500.000000','0.000000','0.00000000000000','0.00000000000000','5','1')`,
  `linear_dim_feature('2','1','1','1','0.000000','-500.000000','5000.000000','-500.000000','1','0.000000','0.000000','0.000000','-100.000000','0.000000','-600.000000','1','5000.000000','0.000000','5000.000000','-100.000000','5000.000000','-600.000000','6','1','0.000000','-500.000000','1.000000','6','1','5000.000000','-500.000000','1.000000','1','1',"5000",'2500.000000','-450.000000','250.000000','1000.000000','0.000000','0.00000000000000','0.00000000000000','2','1')`,
  `sfig_org_feature("平面図",'1')`,
  // 作図部品
  `circle_feature('1','4','1','1','0.000000','0.000000','5.000000')`,
  `sfig_org_feature("マーク",'4')`,
  // ハッチング
  `polyline_feature('1','1','1','1','5','(10.000000,30.000000,30.000000,10.000000,10.000000)','(10.000000,10.000000,30.000000,30.000000,10.000000)')`,
  `composite_curve_org_feature('1','1','1','1')`,
  `fill_area_style_colour_feature('1','5','1','0','()')`,
  `fill_area_style_hatching_feature('1','1','(2,1,1,10.000000,10.000000,2.000000,45.0000000000000)','1','0','()')`,
  `sfig_locate_feature('1',"平面図",'100.000000','100.000000','0.00000000000000','0.0100000000000000','0.0100000000000000')`,
  `sfig_locate_feature('1',"マーク",'200.000000','50.000000','30.0000000000000','2.00000000000000','2.00000000000000')`,
  `text_string_feature('1','1','1',"縦書き",'300.000000','200.000000','5.000000','15.000000','0.000000','0.00000000000000','0.00000000000000','7','2')`,
  `drawing_sheet_feature("sheet",'3','1','0','0')`,
]);

const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

function b(o: Partial<EntityBase> = {}): EntityBase {
  return { ...baseProps('壁'), color: 256, lineType: 'BYLAYER', ...o };
}

/** 試験用の図面（実寸 mm） */
function sampleDoc(): CadDocument {
  const doc = new CadDocument(true);
  doc.fileName = 'sample.dxf';
  doc.ensureLayer('壁', 1);
  const es: Entity[] = [
    { ...b(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10000, y: 0 } },
    { ...b({ color: 3 }), type: 'circle', c: { x: 5000, y: 3000 }, r: 1000 },
    { ...b({ trueColor: 0x123456 }), type: 'arc', c: { x: 0, y: 0 }, r: 2000, a0: 0, a1: Math.PI / 2 },
    {
      ...b({ lineType: 'DASHED' }),
      type: 'polyline',
      vertices: [
        { x: 0, y: 5000, bulge: 0 },
        { x: 2000, y: 5000, bulge: 1 },
        { x: 4000, y: 5000, bulge: 0 },
        { x: 4000, y: 7000, bulge: 0 },
      ],
      closed: false,
      width: 0,
    },
    { ...b(), type: 'ellipse', c: { x: 8000, y: 6000 }, major: { x: 1000, y: 0 }, ratio: 0.5, t0: 0, t1: Math.PI },
    {
      ...b(),
      type: 'text',
      p: { x: 1000, y: 1000 },
      p2: { x: 1000, y: 1000 },
      height: 350,
      rotation: 0,
      value: '部屋Ａ %%c20',
      widthFactor: 1,
      oblique: 0,
      hAlign: 1,
      vAlign: 2,
      style: 'ＭＳ ゴシック',
    },
    {
      ...b({ color: 5 }),
      type: 'hatch',
      pattern: 'SOLID',
      solid: true,
      loops: [
        [
          { x: 0, y: 0 },
          { x: 1000, y: 0 },
          { x: 1000, y: 1000 },
          { x: 0, y: 1000 },
        ],
      ],
      patternLines: [],
      patternAngle: 0,
      patternScale: 1,
    },
    {
      ...b(),
      type: 'insert',
      block: 'MARK',
      p: { x: 7000, y: 1000 },
      sx: 2,
      sy: 2,
      rotation: 0.5,
      cols: 1,
      rows: 1,
      colSpacing: 0,
      rowSpacing: 0,
      attribs: [],
    },
  ];
  doc.blocks.set('MARK', { name: 'MARK', base: { x: 0, y: 0 }, flags: 0, entities: [{ ...b({ color: 0 }), layer: '0', type: 'circle', c: { x: 0, y: 0 }, r: 100 }] });
  doc.entities.push(...es);
  const st = { ...DEFAULT_DIM_STYLE, textHeight: 250, arrowSize: 250 };
  doc.entities.push(makeDimension(doc, b(), linearDim({ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 5000, y: -1000 }, 0, st)!));
  doc.entities.push(makeDimension(doc, b(), radialDim({ x: 5000, y: 3000 }, 1000, { x: 6000, y: 4000 }, false, st)!));
  return doc;
}

// ---------------------------------------------------------------- 読み込み

describe('SFC の読み込み', () => {
  it('パラメータの文字列・数・リストを分ける', () => {
    const t = tokenizeSfcParams(`\\'a\\\\b\\',' 1.5 ','(1,2)',$`);
    expect(t).toHaveLength(4);
  });

  it('レイヤ・色・線種・線幅・フォント・複合図形・用紙を読む', () => {
    const r = parseSfc(SAMPLE);
    const d = r.drawing;
    expect(d.layers).toEqual([
      { name: '壁', visible: true },
      { name: '寸法', visible: false },
    ]);
    expect(d.userColors).toEqual([[10, 20, 30]]);
    expect(d.userLineTypes).toEqual([{ name: 'mydash', pitch: [3, 1] }]);
    // 既定義の線幅（0.35）は表に足さない
    expect(d.userWidths).toEqual([0.33]);
    expect(d.sfigs.map((s) => [s.name, s.flag, s.items.length])).toEqual([
      ['平面図', 1, 4],
      ['マーク', 4, 1],
    ]);
    expect(d.items.map((i) => i.k)).toEqual(['hatch_fill', 'hatch_user', 'sfig_locate', 'sfig_locate', 'text']);
    expect(d.sheet).toMatchObject({ type: 3, orient: 1 });
  });

  it('部分図の縮尺で実寸に換算し、作図部品はブロックにする', () => {
    const { doc, report } = readSfc(encodeShiftJis(SAMPLE), 't.sfc');
    expect(report.format).toBe('SXF・SFC');
    expect(report.encoding).toBe('shift_jis');
    expect(doc.header.ltScale).toBe(100);
    const line = doc.entities.find((e) => e.type === 'line')!;
    // 用紙の (100,100) に 1/100 で置いた部分図 → 実寸では (10000,10000) から 5000 mm
    expect(line).toMatchObject({ p1: { x: 10000, y: 10000 }, p2: { x: 15000, y: 10000 }, lineWeight: 35, lineType: 'SXF_DASHED' });
    const ins = doc.entities.find((e) => e.type === 'insert')!;
    expect(ins).toMatchObject({ block: 'マーク', p: { x: 20000, y: 5000 } });
    if (ins.type === 'insert') near(ins.sx, 200);
    expect(doc.getBlock('マーク')!.entities[0]).toMatchObject({ type: 'circle', r: 5 });
    const dim = doc.entities.find((e) => e.type === 'dimension')!;
    expect(dim).toMatchObject({ layer: '寸法', dimType: 0, measurement: 5000 });
    expect(doc.getLayer('寸法')!.visible).toBe(false);
    // 文字の高さは部分図の座標（実寸）のまま
    const text = doc.entities.find((e) => e.type === 'text' && e.value === '部屋 A')!;
    expect(text).toMatchObject({ height: 300, hAlign: 1, vAlign: 2 });
    // 用紙の文字は縮尺倍
    const vt = doc.entities.find((e) => e.type === 'text' && e.value === '縦書き')!;
    expect(vt).toMatchObject({ height: 500, vertical: 'font' });
    expect(report.warnings.some((w) => w.includes('1/100'))).toBe(true);
  });

  it('円弧は向きフラグに関係なく始角から終角へ反時計回り', () => {
    const t = (dir: number) =>
      sfc([
        `layer_feature("a",'1')`,
        `arc_feature('1','1','1','1','0.000000','0.000000','10.000000','${dir}','0.000000','90.0000000000000')`,
        `drawing_sheet_feature("sheet",'3','1','0','0')`,
      ]);
    for (const dir of [0, 1]) {
      const { doc } = readSfc(new TextEncoder().encode(t(dir)), 'a.sfc');
      const a = doc.entities[0];
      expect(a.type).toBe('arc');
      if (a.type === 'arc') {
        near(a.a0, 0);
        near(a.a1, Math.PI / 2);
      }
    }
  });

  it('測地座標系の部分図は X と Y を入れ替える', () => {
    const t = sfc([
      `layer_feature("a",'1')`,
      `line_feature('1','1','1','1','0.000000','0.000000','100.000000','0.000000')`,
      `sfig_org_feature("測量",'2')`,
      `sfig_locate_feature('1',"測量",'10.000000','10.000000','0.00000000000000','1.00000000000000','1.00000000000000')`,
      `drawing_sheet_feature("sheet",'3','1','0','0')`,
    ]);
    const { doc } = readSfc(new TextEncoder().encode(t), 'a.sfc');
    // X（北）方向の 100 → 図面の上方向
    expect(doc.entities[0]).toMatchObject({ p1: { x: 10, y: 10 }, p2: { x: 10, y: 110 } });
  });

  it('SXF のレコードがない SFC はエラーにする', () => {
    expect(() => parseSfc(sfc([]))).toThrow();
  });
});

describe('P21 の読み込み', () => {
  it('STEP の文字列の \\X2\\ を読む・書く', () => {
    expect(decodeStepString("\\X2\\58C1\\X0\\ it''s \\\\")).toBe("壁 it's \\");
    expect(encodeStepString("壁 it's")).toBe("\\X2\\58C1\\X0\\ it''s");
    expect(decodeStepString(encodeStepString('𠮷野家 ①'))).toBe('𠮷野家 ①');
  });

  it('複合インスタンスと参照を読む', () => {
    const f = parseStep(`${HEAD('AP202_mode')}\n#1=(A()B(1.5,'x',.T.,$));\n#2=C((#1,#1),D(2));\nENDSEC;\nEND-ISO-10303-21;`);
    expect([...f.data.get(1)!.parts.keys()]).toEqual(['A', 'B']);
    expect(f.data.get(1)!.parts.get('B')).toEqual([1.5, { s: 'x' }, { e: 'T' }, null]);
    expect(f.data.get(2)!.parts.get('C')).toEqual([[{ r: 1 }, { r: 1 }], { t: 'D', v: [2] }]);
    expect(f.broken).toBe(0);
  });

  it('自分で書いた P21 を読んで、SFC と同じ中身になる', () => {
    const d = parseSfc(SAMPLE).drawing;
    const p = parseP21(writeP21(d, { fileName: 't.p21' }).text).drawing;
    expect(p.layers).toEqual(d.layers);
    expect(p.sfigs.map((s) => [s.name, s.flag, s.items.map((i) => i.k)])).toEqual(d.sfigs.map((s) => [s.name, s.flag, s.items.map((i) => i.k)]));
    expect(p.items.map((i) => i.k)).toEqual(d.items.map((i) => i.k));
    const tp = p.sfigs[0].items.find((i) => i.k === 'text')!;
    const td = d.sfigs[0].items.find((i) => i.k === 'text')!;
    if (tp.k === 'text' && td.k === 'text') {
      expect(tp.str).toBe(td.str);
      near(tp.x, td.x);
      near(tp.y, td.y);
      expect(tp.bpnt).toBe(td.bpnt);
    }
    const lp = p.sfigs[0].items.find((i) => i.k === 'linear_dim')!;
    expect(lp).toMatchObject({ x1: 0, y1: -500, x2: 5000, y2: -500, ho1: { x0: 0, y0: 0 }, arr1: { code: 6, inout: 1 } });
  });

  it('SFC と P21 を中身で見分ける', () => {
    expect(detectFormat('a.dat', new TextEncoder().encode(SAMPLE))).toBe('sfc');
    const p21 = writeP21(parseSfc(SAMPLE).drawing, { fileName: 'a' }).bytes;
    expect(detectFormat('a.dat', p21)).toBe('p21');
  });
});

// ---------------------------------------------------------------- 書き出し

describe('SXF の書き出し', () => {
  it('縮尺のある図面は部分図に入れて用紙の中央に置く', () => {
    const { drawing, layout } = documentToSxf(sampleDoc());
    expect(layout).toMatchObject({ fromSxf: false, scale: 40, paperSize: 3, center: true });
    expect(drawing.sfigs.map((s) => [s.name, s.flag])).toEqual([
      ['MARK', 4],
      ['図面', 1],
    ]);
    const loc = drawing.items.find((i) => i.k === 'sfig_locate')!;
    expect(loc).toMatchObject({ name: '図面', rx: 1 / 40, ry: 1 / 40 });
    // レイヤー「壁」の色（赤）・既定の線幅 0.25 mm
    const line = drawing.sfigs[1].items.find((i) => i.k === 'line')!;
    expect(line).toMatchObject({ color: 2, width: 3 });
    // 直径記号は φ
    expect(drawing.sfigs[1].items.some((i) => i.k === 'text' && i.str.includes('φ20'))).toBe(true);
  });

  it('線種のパターンを SXF のピッチにする', () => {
    expect(toPitch([6, -1.5], 1)).toEqual([6, 1.5]);
    // 空白から始まるものは線から始まるように回し、点（0）は 0.25 mm の線にする
    expect(toPitch([-1, 5, -1, 0], 2)).toEqual([10, 2, 0.25, 2]);
    expect(toPitch([], 1)).toEqual([]);
  });

  for (const kind of ['sfc', 'p21'] as const) {
    it(`${kind.toUpperCase()} に書いて読み直すと、同じ図形に戻る`, () => {
      const doc = sampleDoc();
      const r = writeSxf(doc, kind);
      const back = kind === 'sfc' ? readSfc(r.bytes, `a.${kind}`) : readP21(r.bytes, `a.${kind}`);
      const types = (es: Entity[]) => es.map((e) => e.type).sort();
      // ポリラインは線分と円弧に分かれる
      expect(types(back.doc.entities)).toEqual(
        types([...doc.entities.filter((e) => e.type !== 'polyline'), { type: 'line' }, { type: 'arc' }, { type: 'line' }] as Entity[]),
      );
      // 用紙の中央に寄せた分だけずれる。それ以外は同じ
      const l0 = doc.entities[0];
      const l1 = back.doc.entities.find((e) => e.type === 'line')!;
      if (l0.type !== 'line' || l1.type !== 'line') throw new Error('line');
      const dx = l1.p1.x - l0.p1.x;
      const dy = l1.p1.y - l0.p1.y;
      near(l1.p2.x - dx, 10000, 1e-3);
      near(l1.p2.y - dy, 0, 1e-3);
      const c = back.doc.entities.find((e) => e.type === 'circle')!;
      if (c.type === 'circle') {
        near(c.c.x - dx, 5000, 1e-3);
        near(c.r, 1000, 1e-6);
        expect(c.trueColor).toBe(0x00ff00);
      }
      const arc = back.doc.entities.find((e) => e.type === 'arc' && e.trueColor === 0x123456)!;
      if (arc.type === 'arc') near(arc.a1, Math.PI / 2, 1e-9);
      const ins = back.doc.entities.find((e) => e.type === 'insert')!;
      if (ins.type === 'insert') {
        expect(ins.block).toBe('MARK');
        near(ins.sx, 2);
        near(ins.rotation, 0.5, 1e-9);
      }
      const t = back.doc.entities.find((e) => e.type === 'text')!;
      if (t.type === 'text') {
        expect(t.value).toBe('部屋Ａ φ20');
        near(t.height, 350, 1e-6);
        expect([t.hAlign, t.vAlign]).toEqual([1, 2]);
        near(t.p2!.x - dx, 1000, 1e-3);
        near(t.p2!.y - dy, 1000, 1e-3);
      }
      const dims = back.doc.entities.filter((e) => e.type === 'dimension');
      expect(dims.map((e) => e.type === 'dimension' && e.dimType)).toEqual([0, 4]);
      expect(back.doc.header.ltScale).toBe(40);
      // 二度目は元の縮尺・用紙のまま、位置も変えない
      const r2 = writeSxf(back.doc, kind);
      expect(r2.layout).toMatchObject({ fromSxf: true, scale: 40, center: false });
      const back2 = kind === 'sfc' ? readSfc(r2.bytes, 'b') : readP21(r2.bytes, 'b');
      const l2 = back2.doc.entities.find((e) => e.type === 'line')!;
      if (l2.type === 'line') {
        near(l2.p1.x, l1.p1.x, 1e-6);
        near(l2.p1.y, l1.p1.y, 1e-6);
      }
    });
  }

  it('保存形式の一覧に SFC・P21 がある', async () => {
    expect(SAVE_FORMATS.map((f) => f.id)).toEqual(expect.arrayContaining(['sfc', 'p21']));
    const sfcFmt = SAVE_FORMATS.find((f) => f.id === 'sfc')!;
    const r = await sfcFmt.write(sampleDoc(), { sxf: { scale: 100, paperSize: 2, center: false } });
    const d = parseSfc(new TextDecoder('shift_jis').decode(r.bytes)).drawing;
    expect(d.sheet).toMatchObject({ type: 2 });
    expect(d.items.find((i) => i.k === 'sfig_locate')).toMatchObject({ x: 0, y: 0, rx: 0.01 });
  });

  it('A0 より大きい用紙は自由用紙にする', () => {
    const { drawing } = documentToSxf(sampleDoc(), { paperSize: 8, scale: 10 });
    expect(drawing.sheet).toMatchObject({ type: 9, x: 1682, y: 1189 });
  });

  it('SFC で開ける（openCadFile）', async () => {
    const bytes = writeSxf(sampleDoc(), 'sfc').bytes;
    const { doc, report } = await openCadFile('a.sfc', bytes);
    expect(report.format).toBe('SXF・SFC');
    expect(doc.entities.length).toBeGreaterThan(5);
    const p = writeSfc(parseSfc(new TextDecoder('shift_jis').decode(bytes)).drawing, { fileName: 'x' });
    expect(p.lossyChars).toBe(0);
  });
});
