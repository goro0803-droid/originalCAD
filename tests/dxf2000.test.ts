import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Dwg_File_Type, LibreDwg, type LibreDwgEx } from '@mlightcad/libredwg-web';
import { beforeAll, describe, expect, it } from 'vitest';
import { fitSplineControl, splinePoints } from '../src/core/curves.ts';
import { CadDocument } from '../src/core/document.ts';
import { newId, type Entity, type EntityBase, type MTextEntity, type SplineEntity, type TextEntity, type ViewportEntity } from '../src/core/entities.ts';
import { readDwg } from '../src/io/dwg/reader.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { dxf2000Notes, dxfVersionFor, writeDxf2000, type DxfVersion } from '../src/io/dxf/writer2000.ts';
import { SAVE_FORMATS } from '../src/io/formats.ts';

let lib: LibreDwgEx;

beforeAll(async () => {
  lib = await LibreDwg.create(fileURLToPath(new URL('../node_modules/@mlightcad/libredwg-web/wasm', import.meta.url)));
}, 60_000);

const base = (layer = '0'): EntityBase => ({ id: newId(), layer, color: 256, lineType: 'BYLAYER', lineTypeScale: 1 });
const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) < eps;
const LONG = 'あいうえお'.repeat(70) + 'END';

/** 2000 以降の形式で残したいものを一通り持つ図面 */
function makeDoc(): CadDocument {
  const doc = new CadDocument();
  doc.header.namedPlotStyles = true;
  doc.layers.set('壁', { name: '壁', color: 1, trueColor: 0x336699, lineType: 'DASHED', visible: true, frozen: false, locked: true, lineWeight: 50, plotStyle: '太線' });
  doc.layers.set('隠す', { name: '隠す', color: 3, lineType: 'CONTINUOUS', visible: false, frozen: false, locked: false });
  doc.blocks.set('扉', {
    name: '扉',
    base: { x: 0, y: 0 },
    flags: 2,
    entities: [
      { ...base(), color: 0, type: 'arc', c: { x: 0, y: 0 }, r: 900, a0: 0, a1: Math.PI / 2 },
      { ...base(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 900, y: 0 } },
    ],
  });
  doc.blocks.set('*D1', { name: '*D1', base: { x: 0, y: 0 }, flags: 1, entities: [{ ...base(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 } }] });
  const attrib: TextEntity = { ...base(), type: 'text', p: { x: 0, y: -300 }, height: 200, rotation: 0, value: '片開き', widthFactor: 1, oblique: 0, hAlign: 0, vAlign: 0, style: 'STANDARD', tag: '種類' };
  const mtext: MTextEntity = { ...base('壁'), type: 'mtext', p: { x: 0, y: 5000 }, height: 250, rotation: Math.PI / 6, width: 3000, value: LONG, attachment: 7, lineSpacing: 1.2, style: 'STANDARD' };
  const spline: SplineEntity = {
    ...base(),
    type: 'spline',
    degree: 3,
    controlPoints: [],
    knots: [],
    weights: [],
    fitPoints: [
      { x: 0, y: 0 },
      { x: 1000, y: 800 },
      { x: 2000, y: -300 },
      { x: 3500, y: 500 },
    ],
    closed: false,
  };
  const ents: Entity[] = [
    { ...base('壁'), lineWeight: 35, plotStyle: '細線', trueColor: 0xff8000, color: 30, type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10000, y: 0 } },
    { ...base('壁'), lineTypeScale: 2, type: 'polyline', vertices: [{ x: 0, y: 0, bulge: 0 }, { x: 1000, y: 0, bulge: 0.5 }, { x: 1000, y: 1000, bulge: 0 }], closed: true, width: 20 },
    { ...base(), type: 'circle', c: { x: 500, y: 500 }, r: 250 },
    { ...base(), type: 'ellipse', c: { x: 3000, y: 0 }, major: { x: 0, y: 500 }, ratio: 2, t0: 0, t1: Math.PI * 2 },
    spline,
    { ...base(), type: 'text', p: { x: 0, y: 2000 }, height: 300, rotation: 0, value: '平面図 1/100', widthFactor: 0.8, oblique: 0, hAlign: 1, vAlign: 2, p2: { x: 0, y: 2000 }, style: 'STANDARD' },
    { ...base(), type: 'text', p: { x: 0, y: 3000 }, height: 300, rotation: 0, value: '縦', widthFactor: 1, oblique: 0, hAlign: 0, vAlign: 0, style: 'STANDARD', vertical: 'font' },
    mtext,
    { ...base(), type: 'insert', block: '扉', p: { x: 2000, y: 2000 }, sx: 1, sy: -1, rotation: Math.PI / 2, cols: 1, rows: 1, colSpacing: 0, rowSpacing: 0, attribs: [attrib] },
    {
      ...base(),
      type: 'dimension',
      block: '*D1',
      dimType: 32,
      defPoint: { x: 0, y: 500 },
      textPoint: { x: 500, y: 600 },
      p13: { x: 0, y: 0 },
      p14: { x: 1000, y: 0 },
      p15: { x: 0, y: 0 },
      angle: 0,
      text: '',
      measurement: 1000,
      style: 'ISO-25',
      blockTransform: { a: 1, b: 0, c: 0, d: 1, e: 5000, f: 0 },
    },
    {
      ...base(),
      type: 'hatch',
      pattern: 'SOLID',
      solid: true,
      loops: [
        [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
      ],
      patternLines: [],
      patternAngle: 0,
      patternScale: 1,
    },
    {
      ...base(),
      type: 'hatch',
      pattern: 'ANSI31',
      solid: false,
      loops: [
        [{ x: 200, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 200 }, { x: 200, y: 200 }],
        [{ x: 250, y: 50 }, { x: 350, y: 50 }, { x: 350, y: 150 }, { x: 250, y: 150 }],
      ],
      patternLines: [{ angle: Math.PI / 4, base: { x: 0, y: 0 }, offset: { x: -2.2, y: 2.2 }, dashes: [] }],
      patternAngle: 0,
      patternScale: 1,
    },
    { ...base(), type: 'point', p: { x: 7, y: 8 } },
    { ...base(), type: 'solid', pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }] },
  ];
  doc.entities.push(...ents);
  doc.layouts = [
    { name: '平面図', paperW: 420, paperH: 297, paperX: 0, paperY: 0, paperName: 'A3' },
    { name: '詳細', paperW: 297, paperH: 210, paperX: 0, paperY: 0, paperName: 'A4' },
  ];
  const vp = (layout: string, extra: Partial<ViewportEntity> = {}): ViewportEntity => ({
    ...base(),
    paperSpace: true,
    layout,
    type: 'viewport',
    c: { x: 200, y: 150 },
    w: 300,
    h: 200,
    viewCenter: { x: 5000, y: 2500 },
    viewHeight: 20000,
    twist: 0,
    on: true,
    ...extra,
  });
  doc.entities.push(
    vp('平面図', { frozenLayers: ['隠す'], locked: true }),
    { ...base(), paperSpace: true, layout: '平面図', type: 'line', p1: { x: 10, y: 10 }, p2: { x: 410, y: 10 } },
    vp('詳細', { viewHeight: 1000, twist: Math.PI / 2 }),
    { ...base(), paperSpace: true, layout: '詳細', type: 'circle', c: { x: 20, y: 20 }, r: 5 },
  );
  return doc;
}

/** DXF のコードと値の組 */
function pairsOf(bytes: Uint8Array, enc: string): [number, string][] {
  const L = new TextDecoder(enc).decode(bytes).split('\r\n');
  const out: [number, string][] = [];
  for (let i = 0; i + 1 < L.length; i += 2) out.push([Number(L[i]), L[i + 1]]);
  return out;
}

const VERSIONS: DxfVersion[] = ['AC1015', 'AC1018', 'AC1021', 'AC1032'];

describe('DXF 2000 以降の形式で保存', () => {
  it.each(VERSIONS)('%s: ハンドルがすべて違い、指している先がある', (ver) => {
    const P = pairsOf(writeDxf2000(makeDoc(), { version: ver }), ver >= 'AC1021' ? 'utf-8' : 'shift_jis');
    expect(P.find(([c, v]) => c === 1 && /^AC10/.test(v))?.[1]).toBe(ver);
    // DIMSTYLE の項目は 105 番、それ以外は 5 番がハンドル（ヘッダーの $HANDSEED は除く）
    const seedAt = P.findIndex(([c, v]) => c === 9 && v === '$HANDSEED');
    const handles = P.filter(([c], i) => (c === 5 || c === 105) && i !== seedAt + 1).map(([, v]) => v);
    expect(new Set(handles).size).toBe(handles.length);
    const known = new Set(handles);
    const refs = P.filter(([c]) => c === 330 || c === 340 || c === 350 || c === 360 || c === 390 || c === 331).map(([, v]) => v);
    expect(refs.filter((h) => h !== '0' && !known.has(h))).toEqual([]);
    const seed = parseInt(P[seedAt + 1][1], 16);
    expect(Math.max(...handles.map((h) => parseInt(h, 16)))).toBeLessThan(seed);
  });

  it.each(VERSIONS)('%s: 読み直すと、図形・線の太さ・印刷スタイル・レイアウトが元のまま', (ver) => {
    const src = makeDoc();
    const { doc, report } = readDxf(writeDxf2000(src, { version: ver }));
    expect(report.encoding).toBe(ver >= 'AC1021' ? 'utf-8' : 'shift_jis');
    const model = doc.entities.filter((e) => !e.paperSpace);
    // 縦書きの文字は 1 文字ずつの文字になる（「縦」は 1 文字）
    expect(model.map((e) => e.type)).toEqual(src.entities.filter((e) => !e.paperSpace).map((e) => e.type));

    const line = model[0];
    expect(line.lineWeight).toBe(35);
    expect(line.plotStyle).toBe('細線');
    expect(line.trueColor).toBe(ver >= 'AC1018' ? 0xff8000 : undefined);
    expect(doc.header.namedPlotStyles).toBe(true);

    const wall = doc.getLayer('壁')!;
    expect(wall.lineWeight).toBe(50);
    expect(wall.plotStyle).toBe('太線');
    expect(wall.locked).toBe(true);
    expect(wall.lineType).toBe('DASHED');
    expect(wall.trueColor).toBe(ver >= 'AC1018' ? 0x336699 : undefined);
    expect(doc.getLayer('隠す')!.visible).toBe(false);
    // すべてのレイヤーに書く既定の「Normal」は、読み直しても名前として残らない
    expect(doc.getLayer('0')!.plotStyle).toBeUndefined();

    const pl = model[1];
    expect(pl.type === 'polyline' && pl.closed && pl.width === 20 && pl.vertices[1].bulge === 0.5).toBe(true);
    expect(pl.lineTypeScale).toBe(2);

    // 比が 1 を超える楕円は、長径を回して比 ≤ 1 にする（形は同じ）
    const el = model[3];
    expect(el.type).toBe('ellipse');
    if (el.type === 'ellipse') {
      expect(el.ratio).toBeCloseTo(0.5);
      expect(Math.hypot(el.major.x, el.major.y)).toBeCloseTo(1000);
    }

    // 通る点だけのスプラインは、制御点を求めて書く
    const sp = model[4];
    expect(sp.type).toBe('spline');
    if (sp.type === 'spline') {
      expect(sp.controlPoints.length).toBe(4);
      expect(sp.fitPoints.length).toBe(4);
    }

    const mt = model[7];
    expect(mt.type === 'mtext' && mt.value).toBe(LONG);
    if (mt.type === 'mtext') {
      expect(mt.rotation).toBeCloseTo(Math.PI / 6);
      expect(mt.attachment).toBe(7);
    }

    const ins = model[8];
    expect(ins.type).toBe('insert');
    if (ins.type === 'insert') {
      expect(ins.block).toBe('扉');
      expect(ins.sy).toBe(-1);
      expect(ins.attribs.map((a) => [a.tag, a.value])).toEqual([['種類', '片開き']]);
    }
    expect(doc.getBlock('扉')!.entities.length).toBe(2);

    // 移動した寸法は、動かした見た目の無名ブロックを指す
    const dim = model[9];
    expect(dim.type).toBe('dimension');
    if (dim.type === 'dimension') {
      const blk = doc.getBlock(dim.block)!;
      expect(blk.name).not.toBe('*D1');
      const l = blk.entities[0];
      expect(l.type === 'line' && l.p1.x).toBe(5000);
    }

    const [solid, ansi] = [model[10], model[11]];
    expect(solid.type === 'hatch' && solid.solid).toBe(true);
    expect(ansi.type === 'hatch' && !ansi.solid && ansi.loops.length === 2 && ansi.patternLines.length === 1).toBe(true);

    // レイアウトと、その中の図形・ビューポート
    expect(doc.layouts.map((L) => [L.name, L.paperW, L.paperH])).toEqual([
      ['平面図', 420, 297],
      ['詳細', 297, 210],
    ]);
    const inLayout = (n: string) => doc.entities.filter((e) => e.paperSpace && e.layout === n).map((e) => e.type);
    expect(inLayout('平面図')).toEqual(['viewport', 'line']);
    expect(inLayout('詳細')).toEqual(['viewport', 'circle']);
    const [v1, v2] = doc.entities.filter((e): e is ViewportEntity => e.type === 'viewport');
    expect(v1.frozenLayers).toEqual(['隠す']);
    expect(v1.locked).toBe(true);
    expect(v1.viewCenter).toEqual({ x: 5000, y: 2500 });
    expect(v1.viewHeight).toBe(20000);
    expect(v2.twist).toBeCloseTo(Math.PI / 2);
  });

  it('縦書きの文字は 1 文字ずつにしたことを知らせる', () => {
    expect(dxf2000Notes(makeDoc()).length).toBe(1);
  });

  it.each(VERSIONS)('%s: LibreDWG（別の DXF の読み手）でも読める', (ver) => {
    const bytes = writeDxf2000(makeDoc(), { version: ver });
    const ptr = lib.dwg_read_data(bytes.slice().buffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    const db = lib.convert(ptr!);
    const count: Record<string, number> = {};
    for (const e of db.entities) count[e.type] = (count[e.type] ?? 0) + 1;
    lib.dwg_free(ptr!);
    // LINE・CIRCLE は、モデル空間のものと、レイアウトの中のもの
    expect(count).toMatchObject({ LINE: 2, LWPOLYLINE: 1, CIRCLE: 2, ELLIPSE: 1, SPLINE: 1, TEXT: 2, MTEXT: 1, INSERT: 1, DIMENSION: 1, HATCH: 2, POINT: 1, SOLID: 1 });
    // 用紙全体のビューポート（レイアウト 1 つ目）と、レイアウトの中のビューポート
    expect(count.VIEWPORT).toBeGreaterThanOrEqual(2);
  });

  it('DWG を 2000 以降の形式で保存し直しても、図形の数が変わらない', () => {
    for (const f of ['example_2000.dwg', 'example_2018.dwg', 'sample_2000.dwg']) {
      const { doc } = readDwg(lib, new Uint8Array(readFileSync(new URL(`./fixtures/dwg/${f}`, import.meta.url))), f);
      const back = readDxf(writeDxf2000(doc, { version: 'AC1021' })).doc;
      const count = (d: CadDocument) => {
        const m: Record<string, number> = {};
        for (const e of d.entities) m[e.type] = (m[e.type] ?? 0) + 1;
        return m;
      };
      expect(count(back), f).toEqual(count(doc));
      expect(back.layouts.map((L) => L.name), f).toEqual(doc.layouts.map((L) => L.name));
    }
  });

  it('読み込んだ図面の版から、書き出しの版を選ぶ', () => {
    expect(dxfVersionFor('AC1009')).toBeNull();
    expect(dxfVersionFor('AC1014')).toBeNull();
    expect(dxfVersionFor('AC1015')).toBe('AC1015');
    expect(dxfVersionFor('AC1024')).toBe('AC1024');
    expect(dxfVersionFor('AC1032')).toBe('AC1032');
    expect(dxfVersionFor('AC1040')).toBe('AC1032');
  });

  it('保存の形式に「DXF 2000 以降」があり、選んだ版で書く', async () => {
    const f = SAVE_FORMATS.find((s) => s.id === 'dxf-new')!;
    const r = await f.write(makeDoc(), { dxfVersion: 'AC1027' });
    expect(readDxf(r.bytes).doc.header.acadVer).toBe('AC1027');
  });
});

describe('通る点からのスプライン', () => {
  it('求めた曲線が、すべての通る点を通る', () => {
    const fit = [
      { x: 0, y: 0 },
      { x: 10, y: 8 },
      { x: 25, y: -3 },
      { x: 40, y: 5 },
      { x: 52, y: 0 },
    ];
    const r = fitSplineControl(fit)!;
    expect(r.degree).toBe(3);
    expect(r.knots.length).toBe(r.controlPoints.length + 4);
    const pts = splinePoints({ ...base(), type: 'spline', degree: 3, controlPoints: r.controlPoints, knots: r.knots, weights: [], fitPoints: [], closed: false });
    for (const q of fit) expect(Math.min(...pts.map((p) => Math.hypot(p.x - q.x, p.y - q.y)))).toBeLessThan(0.5);
    expect(near(pts[0].x, 0) && near(pts[pts.length - 1].x, 52)).toBe(true);
  });

  it('点が 2 つ以下なら求めない', () => {
    expect(fitSplineControl([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBeNull();
  });
});
