import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LibreDwg, type LibreDwgEx } from '@mlightcad/libredwg-web';
import { beforeAll, describe, expect, it } from 'vitest';
import { boxValid } from '../src/core/bbox.ts';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, type Entity, type TextEntity } from '../src/core/entities.ts';
import { fillTrapezoids } from '../src/core/hatch.ts';
import { translate, type Vec2 } from '../src/core/geometry.ts';
import { entitiesBBox } from '../src/core/prims.ts';
import { textSpecials } from '../src/core/textcodes.ts';
import { transformEntity } from '../src/core/transform.ts';
import { widePolylineQuads } from '../src/core/wideline.ts';
import { readDwg } from '../src/io/dwg/reader.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';
import { detectFormat, openCadFile, SAVE_FORMATS } from '../src/io/formats.ts';
import { bitsToPattern, jwTextSpan } from '../src/io/jww/common.ts';
import { defaultJwwHeader } from '../src/io/jww/defaults.ts';
import { parseJww, serializeJww, type JwwEntity, type JwwFile } from '../src/io/jww/format.ts';
import { readJww } from '../src/io/jww/reader.ts';
import { suggestJwwLayout, writeJww } from '../src/io/jww/writer.ts';

/**
 * Jw_cad に付属のサンプル図面（Test1.jww など）がある場所。
 * 図面そのものはリポジトリに含めない（Jw_cad の配布物のため）。無ければその試験は飛ばす。
 */
const SAMPLE_DIR = [
  process.env.JWW_SAMPLE_DIR,
  join(homedir(), 'OneDrive/Documents/Tool/jwwPortable/App/jww'),
  'C:/jww',
  'C:/Program Files/jww',
  'C:/Program Files (x86)/jww',
].find((d): d is string => !!d && existsSync(join(d, 'Test1.jww')));
const SAMPLES = SAMPLE_DIR ? readdirSync(SAMPLE_DIR).filter((n) => n.toLowerCase().endsWith('.jww')) : [];
const loadSample = (name: string) => new Uint8Array(readFileSync(join(SAMPLE_DIR!, name)));
const withSamples = SAMPLE_DIR ? describe : describe.skip;

function allFinite(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(allFinite);
  if (v && typeof v === 'object') return Object.values(v).every(allFinite);
  return true;
}

const ofType = <T extends Entity['type']>(list: Entity[], t: T) => list.filter((e): e is Extract<Entity, { type: T }> => e.type === t);
const kinds = (list: JwwEntity[]) => {
  const c: Record<string, number> = {};
  for (const e of list) c[e.kind] = (c[e.kind] ?? 0) + 1;
  return c;
};

withSamples('Jw_cad 付属の図面', () => {
  it.each(SAMPLES)('%s を読み、書き戻すとバイト単位で元と同じになる', (name) => {
    const bytes = loadSample(name);
    expect(detectFormat(name, bytes)).toBe('jww');
    const file = parseJww(bytes);
    expect(file.warnings).toEqual([]);
    expect(serializeJww(file).bytes).toEqual(bytes);
  });

  it.each(SAMPLES)('%s を共通の図形データに変換できる', (name) => {
    const { doc, report } = readJww(loadSample(name), name);
    expect(report.format).toBe('JWW');
    expect(doc.entities.length).toBeGreaterThan(0);
    expect(boxValid(entitiesBBox(doc.entities, doc))).toBe(true);
    for (const e of doc.entities) expect(allFinite(e), `${e.type} に不正な数値`).toBe(true);
    for (const e of doc.entities) expect(doc.getLayer(e.layer), e.layer).toBeDefined();
    expect(doc.getLayer(doc.currentLayer)).toBeDefined();
  });

  it('縮尺を掛けて実寸にし、レイヤ名・文字・円弧・ソリッドを読める', () => {
    const name = 'Ａマンション平面例.jww';
    if (!SAMPLES.includes(name)) return;
    const file = parseJww(loadSample(name));
    const { doc, report } = readJww(loadSample(name), name);
    expect(file.header.groups[0].scale).toBe(100);
    expect(doc.header.ltScale).toBe(100);
    expect(report.warnings.join()).toContain('1/100');

    // 線: 用紙上の座標 × 100
    const sen = file.entities.find((e) => e.kind === 'sen')!;
    const line = ofType(doc.entities, 'line')[0];
    if (sen.kind !== 'sen') throw new Error();
    expect(line.p1.x).toBeCloseTo(sen.x1 * 100, 9);
    expect(line.p2.y).toBeCloseTo(sen.y2 * 100, 9);

    // レイヤ名（Jw_cad の名前「　躯体」→「0-1_躯体」）
    expect(doc.getLayer('0-1_躯体')).toBeDefined();
    expect(doc.currentLayer).toBe('0-9_図名');

    // 文字「洋室」: 高さ 3mm × 100、文字間隔を含めた長さ 6.5mm に合う幅
    const t = ofType(doc.entities, 'text').find((x) => x.value === '洋室')!;
    expect(t.height).toBeCloseTo(300, 9);
    expect(t.widthFactor).toBeCloseTo(6.5 / 6, 9);
    expect(t.style).toBe('ＭＳ ゴシック');

    // 時計回りの円弧（円弧角が負）
    const arcs = ofType(doc.entities, 'arc');
    const a = arcs.find((x) => Math.abs(x.c.x - -9454.830508474578) < 1e-6 && Math.abs(x.c.y - 3077.2881355932192) < 1e-6)!;
    expect(a.r).toBeCloseTo(600, 9);
    expect(a.a0).toBeCloseTo((3 * Math.PI) / 2, 9);
    expect(a.a1).toBeCloseTo(0, 9);

    // ソリッド（任意色の灰色）
    const solids = ofType(doc.entities, 'solid');
    expect(solids.length).toBe(79);
    expect(solids[0].trueColor).toBe(0xc0c0c0);
  });

  it('JWW → 保存 → 読み直しで、図形・レイヤー・設定が変わらない', () => {
    for (const name of SAMPLES) {
      const orig = parseJww(loadSample(name));
      const { doc } = readJww(loadSample(name), name);
      const { bytes, warnings } = writeJww(doc, { time: 0 });
      expect(warnings, name).toEqual([]);
      const back = parseJww(bytes);
      expect(back.header.version).toBe(600);
      expect(kinds(back.entities), name).toEqual(kinds(orig.entities));
      // 縮尺・用紙・レイヤ名・グループ名・メモは元のまま
      expect(back.header.paperSize).toBe(orig.header.paperSize);
      expect(back.header.memo).toBe(orig.header.memo);
      expect(back.header.writeGroup).toBe(orig.header.writeGroup);
      for (let g = 0; g < 16; g++) {
        expect(back.header.groups[g].scale).toBe(orig.header.groups[g].scale);
        expect(back.header.groups[g].name).toBe(orig.header.groups[g].name);
        for (let l = 0; l < 16; l++) {
          expect(back.header.groups[g].layers[l].name).toBe(orig.header.groups[g].layers[l].name);
          expect(back.header.groups[g].layers[l].state, `${name} ${g}-${l}`).toBe(orig.header.groups[g].layers[l].state);
        }
      }
      // 図形の座標・線色・線種・レイヤ
      for (let i = 0; i < orig.entities.length; i++) {
        const a = orig.entities[i];
        const b = back.entities[i];
        expect(b.kind).toBe(a.kind);
        expect([b.base.layer, b.base.gLayer, b.base.penColor], `${name} #${i}`).toEqual([a.base.layer, a.base.gLayer, a.base.penColor]);
        if (a.kind === 'sen' && b.kind === 'sen') {
          expect(b.base.penStyle).toBe(a.base.penStyle);
          for (const k of ['x1', 'y1', 'x2', 'y2'] as const) expect(b[k]).toBeCloseTo(a[k], 9);
        }
        if (a.kind === 'moji' && b.kind === 'moji') {
          expect(b.text).toBe(a.text);
          expect(b.font).toBe(a.font);
          for (const k of ['x1', 'y1', 'x2', 'y2', 'sizeY'] as const) expect(b[k], `${name} ${a.text} ${k}`).toBeCloseTo(a[k], 6);
          // 角度は 360° 違っても同じ向き
          expect(((((b.angle - a.angle) % 360) + 540) % 360) - 180).toBeCloseTo(0, 6);
          // 文字種 1〜10 は、元の文字幅が文字種の大きさ・間隔どおりなら文字種も残る
          // （天空率表の「面積(mm^u2)」のように特殊記号を含み、幅が合わない文字は任意サイズになる）
          const fits = Math.abs(Math.hypot(a.x2 - a.x1, a.y2 - a.y1) - jwTextSpan(a.text, a.sizeX, a.spacing)) < 1e-6;
          if (a.type >= 1 && a.type <= 10 && fits) {
            expect(b.type % 10000, `${name} ${a.text}`).toBe(a.type % 10000);
            expect(b.sizeX).toBeCloseTo(a.sizeX, 9);
            expect(b.spacing).toBeCloseTo(a.spacing, 9);
          }
        }
        if (a.kind === 'solid' && b.kind === 'solid') {
          for (const k of ['x1', 'y1', 'x2', 'y2', 'x3', 'y3', 'x4', 'y4'] as const) expect(b[k]).toBeCloseTo(a[k], 9);
          expect(b.color).toBe(a.color);
        }
      }
    }
  });

  it('JWW から読んだ図面をそのまま保存すると、元のファイルと 1 バイトも違わない', () => {
    for (const name of SAMPLES) {
      const orig = loadSample(name);
      const out = writeJww(readJww(orig, name).doc, { time: 0 }).bytes;
      let first = -1;
      for (let i = 0; i < Math.max(orig.length, out.length); i++) {
        if (orig[i] !== out[i]) {
          first = i;
          break;
        }
      }
      expect(first, `${name} の最初に違うバイト`).toBe(-1);
    }
  });

  it('動かした図形も、仮点・属性フラグ・文字種など Jw_cad だけが使う情報を引き継ぐ', () => {
    const dx = 1000;
    const dy = 500;
    for (const name of SAMPLES) {
      const orig = parseJww(loadSample(name));
      const { doc } = readJww(loadSample(name), name);
      doc.entities = doc.entities.map((e) => transformEntity(e, translate(dx, dy)));
      const back = parseJww(writeJww(doc, { time: 0 }).bytes);
      expect(back.entities.length, name).toBe(orig.entities.length);
      for (let i = 0; i < orig.entities.length; i++) {
        const a = orig.entities[i];
        const b = back.entities[i];
        const at = `${name} #${i}`;
        expect(b.kind, at).toBe(a.kind);
        expect([b.base.group, b.base.flag, b.base.penWidth], at).toEqual([a.base.group, a.base.flag, a.base.penWidth]);
        const s = orig.header.groups[a.base.gLayer].scale;
        if (a.kind === 'ten' && b.kind === 'ten') {
          expect([b.temporary, b.code, b.base.penStyle], at).toEqual([a.temporary, a.code, a.base.penStyle]);
          expect(b.x).toBeCloseTo(a.x + dx / s, 6);
          expect(b.y).toBeCloseTo(a.y + dy / s, 6);
        }
        if (a.kind === 'moji' && b.kind === 'moji') {
          expect([b.type, b.sizeX, b.spacing, b.base.penStyle], `${at} ${a.text}`).toEqual([a.type, a.sizeX, a.spacing, a.base.penStyle]);
          for (const [k, d] of [['x1', dx], ['y1', dy], ['x2', dx], ['y2', dy]] as const) {
            expect(b[k], `${at} ${a.text} ${k}`).toBeCloseTo(a[k] + d / s, 6);
          }
        }
      }
    }
  });

  it('新しい図面用の既定の設定が、Jw_cad の初期設定と同じ', () => {
    const t = parseJww(loadSample('Test1.jww')).header;
    const d = defaultJwwHeader();
    for (const k of ['pens', 'prtPens', 'lineTypes', 'randomLines', 'doubleLines', 'sxfPens', 'sxfPrtPens', 'sxfLineTypes', 'sxfLineParams', 'textTypes', 'sunpou', 'eyeH', 'eye'] as const) {
      expect(d[k], k).toEqual(t[k]);
    }
  });
});

// ---------------------------------------------------------------- 自作の図面での試験

function sampleDoc(): CadDocument {
  const doc = new CadDocument();
  doc.ensureLayer('壁', 1);
  doc.ensureLayer('文字', 3);
  const P = (layer = '壁') => baseProps(layer);
  const ents: Entity[] = [
    { ...P(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10000, y: 0 } },
    { ...P(), color: 5, type: 'circle', c: { x: 5000, y: 3000 }, r: 1000 },
    { ...P(), type: 'arc', c: { x: 2000, y: 3000 }, r: 500, a0: 0.3, a1: 2.0 },
    {
      ...P(),
      type: 'polyline',
      vertices: [
        { x: 0, y: 6000, bulge: 0 },
        { x: 3000, y: 6000, bulge: 1 },
        { x: 3000, y: 8000, bulge: 0 },
      ],
      closed: false,
      width: 0,
    },
    { ...P(), type: 'ellipse', c: { x: 8000, y: 6000 }, major: { x: 1000, y: 500 }, ratio: 0.4, t0: 0, t1: Math.PI * 2 },
    {
      ...P('文字'),
      type: 'text',
      p: { x: 100, y: 100 },
      height: 350,
      rotation: 0,
      value: '日本語ABC',
      widthFactor: 1,
      oblique: 0,
      hAlign: 0,
      vAlign: 0,
      style: 'STANDARD',
    },
    {
      ...P('文字'),
      type: 'mtext',
      p: { x: 0, y: 9000 },
      height: 250,
      rotation: 0,
      width: 0,
      value: '1行目\\P2行目',
      attachment: 1,
      lineSpacing: 1,
      style: 'STANDARD',
    },
    { ...P(), type: 'point', p: { x: 9000, y: 9000 } },
    { ...P(), color: 4, type: 'solid', pts: [{ x: 6000, y: 0 }, { x: 7000, y: 0 }, { x: 6000, y: 1000 }, { x: 7000, y: 1000 }] },
    {
      ...P(),
      type: 'hatch',
      pattern: 'SOLID',
      solid: true,
      loops: [
        [{ x: 0, y: 10000 }, { x: 2000, y: 10000 }, { x: 2000, y: 12000 }, { x: 0, y: 12000 }],
        [{ x: 500, y: 10500 }, { x: 1500, y: 10500 }, { x: 1500, y: 11500 }, { x: 500, y: 11500 }],
      ],
      patternLines: [],
      patternAngle: 0,
      patternScale: 1,
    },
  ];
  doc.entities.push(...ents);
  doc.blocks.set('DOOR', {
    name: 'DOOR',
    base: { x: 100, y: 100 },
    flags: 0,
    entities: [
      { ...P('0'), type: 'line', p1: { x: 100, y: 100 }, p2: { x: 900, y: 100 } },
      { ...P('0'), type: 'arc', c: { x: 100, y: 100 }, r: 800, a0: 0, a1: Math.PI / 2 },
    ],
  });
  doc.entities.push({
    ...P(),
    type: 'insert',
    block: 'DOOR',
    p: { x: 4000, y: 1000 },
    sx: 1,
    sy: 1,
    rotation: Math.PI / 2,
    cols: 2,
    rows: 1,
    colSpacing: 1500,
    rowSpacing: 0,
    attribs: [],
  });
  doc.currentLayer = '壁';
  return doc;
}

describe('JWW 書き出し', () => {
  it('縮尺 1/100 で保存し、読み直すと実寸の座標に戻る', () => {
    const doc = sampleDoc();
    const { bytes, warnings, layout } = writeJww(doc, { scale: 100, paperSize: 3, center: false, time: 0 });
    expect(layout).toEqual({ fromJww: false, scale: 100, paperSize: 3, center: false });
    expect(warnings).toEqual([]);
    const file = parseJww(bytes);
    expect(file.header.groups.every((g) => g.scale === 100)).toBe(true);
    // レイヤー: 図形のあるレイヤーが 0-0 から順に入る。現在のレイヤーが書込レイヤ
    const names = file.header.groups[0].layers.map((l) => l.name);
    expect(names.slice(0, 3)).toEqual(['壁', '文字', '0']);
    expect(file.header.groups[0].writeLayer).toBe(0);
    // 線は 1/100 の用紙上の座標
    const sen = file.entities[0];
    expect(sen.kind === 'sen' && sen.x2).toBeCloseTo(100, 9);

    const back = readJww(bytes, 'back.jww').doc;
    const lines = ofType(back.entities, 'line');
    expect(lines[0].p2.x).toBeCloseTo(10000, 6);
    expect(back.getLayer('0-0_壁')).toBeDefined();
    expect(lines[0].layer).toBe('0-0_壁');
    expect(lines[0].color).toBe(1);
    const circle = ofType(back.entities, 'circle')[0];
    expect(circle.r).toBeCloseTo(1000, 6);
    expect(circle.color).toBe(5);
    const arc = ofType(back.entities, 'arc')[0];
    expect(arc.a0).toBeCloseTo(0.3, 9);
    expect(arc.a1).toBeCloseTo(2.0, 9);
    const el = ofType(back.entities, 'ellipse')[0];
    expect(el.major.x).toBeCloseTo(1000, 6);
    expect(el.major.y).toBeCloseTo(500, 6);
    expect(el.ratio).toBeCloseTo(0.4, 9);
    // ポリラインのふくらみ → 円弧
    expect(ofType(back.entities, 'arc').length).toBe(2);
    // 文字（複数行文字は1行ずつ）
    const texts = ofType(back.entities, 'text');
    expect(texts.map((t) => t.value)).toEqual(['日本語ABC', '1行目', '2行目']);
    expect(texts[0].height).toBeCloseTo(350, 6);
    expect(texts[0].p.x).toBeCloseTo(100, 6);
    // 塗りつぶし（穴あき）は台形のソリッドの集まり。面積 = 外側 − 穴
    const solids = ofType(back.entities, 'solid');
    const area = (q: { x: number; y: number }[]) => {
      const p = [q[0], q[1], q[3], q[2]];
      let s = 0;
      for (let i = 0; i < 4; i++) s += p[i].x * p[(i + 1) % 4].y - p[(i + 1) % 4].x * p[i].y;
      return Math.abs(s / 2);
    };
    expect(solids[0].trueColor).toBe(0x00ffff);
    const hatchArea = solids.slice(1).reduce((s, q) => s + area(q.pts), 0);
    expect(hatchArea).toBeCloseTo(2000 * 2000 - 1000 * 1000, 3);
    // ブロック（配列は 2 個の参照に）。中身は基点からの相対位置
    const ins = ofType(back.entities, 'insert');
    expect(ins.length).toBe(2);
    expect(ins[0].p.x).toBeCloseTo(4000, 6);
    expect(ins[1].p.y).toBeCloseTo(1000 + 1500, 6);
    expect(ins[0].sx).toBeCloseTo(1, 9);
    const blk = back.getBlock(ins[0].block)!;
    const bl = ofType(blk.entities, 'line')[0];
    expect(bl.p1.x).toBeCloseTo(0, 9);
    expect(bl.p2.x).toBeCloseTo(800, 9);
    // 全体の範囲が一致する
    const a = entitiesBBox(doc.entities, doc);
    const b = entitiesBBox(back.entities, back);
    for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(b[k]).toBeCloseTo(a[k], 3);
  });

  it('縮尺・用紙を省略すると図面の大きさから決め、用紙の中央に移動する', () => {
    const doc = sampleDoc();
    for (const e of doc.entities) if (e.type === 'line') e.p2 = { x: 30000, y: 0 };
    const lay = suggestJwwLayout(doc);
    expect(lay.fromJww).toBe(false);
    expect(lay.paperSize).toBe(3);
    // 横 30m を A3（420mm の 85%）に収める縮尺
    expect(lay.scale).toBe(100);
    const { bytes, warnings } = writeJww(doc, { time: 0 });
    expect(warnings.join()).toContain('用紙の中央に移動');
    const back = readJww(bytes, 'x.jww').doc;
    const b = entitiesBBox(back.entities, back);
    expect((b.minX + b.maxX) / 2).toBeCloseTo(0, 3);
    expect((b.minY + b.maxY) / 2).toBeCloseTo(0, 3);
  });

  it('Shift_JIS にない文字は UTF-16 の文字列として書き、読み戻せる', () => {
    const doc = new CadDocument();
    doc.entities.push({
      ...baseProps(),
      type: 'text',
      p: { x: 0, y: 0 },
      height: 3,
      rotation: Math.PI / 6,
      value: '𠮷野家 ①',
      widthFactor: 1,
      oblique: 0.2,
      hAlign: 0,
      vAlign: 0,
      style: 'STANDARD',
    });
    const { bytes, warnings } = writeJww(doc, { scale: 1, center: false, time: 0 });
    expect(warnings.join()).toContain('UTF-16');
    const t = ofType(readJww(bytes, 't.jww').doc.entities, 'text')[0] as TextEntity;
    expect(t.value).toBe('𠮷野家 ①');
    expect(t.rotation).toBeCloseTo(Math.PI / 6, 9);
    expect(t.oblique).toBeGreaterThan(0);
  });

  it('65535 個を超える図形も書き出し・読み戻しができる', () => {
    const doc = new CadDocument();
    for (let i = 0; i < 70000; i++) doc.entities.push({ ...baseProps(), type: 'line', p1: { x: i, y: 0 }, p2: { x: i, y: 1 } });
    const { bytes } = writeJww(doc, { scale: 1, center: false, time: 0 });
    const file = parseJww(bytes);
    expect(file.entities.length).toBe(70000);
    const last = file.entities[69999];
    expect(last.kind === 'sen' && last.x1).toBe(69999);
  });

  it('JWW から読んだ寸法は、JWW の寸法として書き戻す', () => {
    // 寸法の入った JWW を組み立てる（線と文字のメンバーを持つ CDataSunpou）
    const h = defaultJwwHeader();
    h.groups[0].scale = 50;
    const base = { group: 0, penStyle: 1, penColor: 1, penWidth: 0, layer: 2, gLayer: 0, flag: 0 };
    const file: JwwFile = {
      header: h,
      entities: [
        {
          kind: 'sunpou',
          base,
          sen: { kind: 'sen', base, x1: 0, y1: 0, x2: 60, y2: 0 },
          moji: { kind: 'moji', base: { ...base, penColor: 2 }, x1: 25, y1: 1, x2: 34, y2: 1, type: 0, sizeX: 2.25, sizeY: 2.5, spacing: 0, angle: 0, font: 'ＭＳ ゴシック', text: '3000' },
          sxfMode: 0,
        },
      ],
      blocks: [],
      images: [],
      warnings: [],
    };
    const bytes = serializeJww(file).bytes;
    const { doc, report } = readJww(bytes, 'dim.jww');
    expect(report.counts['寸法']).toBe(1);
    const dim = ofType(doc.entities, 'dimension')[0];
    expect(dim.measurement).toBeCloseTo(3000, 9);
    expect(doc.getBlock(dim.block)!.entities.map((e) => e.type)).toEqual(['line', 'text']);
    // DXF にも書ける
    const dxf = readDxf(writeDxfR12(doc), 'dim.dxf').doc;
    expect(ofType(dxf.entities, 'dimension').length).toBe(1);
    // JWW に書き戻すと寸法のまま
    const again = parseJww(writeJww(doc, { time: 0 }).bytes);
    expect(kinds(again.entities)).toEqual({ sunpou: 1 });
    const s = again.entities[0];
    if (s.kind !== 'sunpou') throw new Error();
    expect(s.sen.x2).toBeCloseTo(60, 9);
    expect(s.moji.text).toBe('3000');
    expect(s.moji.x1).toBeCloseTo(25, 9);
    expect(s.base.layer).toBe(2);
  });

  it('保存形式の一覧から JWW を選べ、開く窓口で JWW を開ける', async () => {
    const fmt = SAVE_FORMATS.find((f) => f.id === 'jww')!;
    expect(fmt.ext).toBe('jww');
    const { bytes } = await fmt.write(sampleDoc(), { jww: { scale: 50, center: false, time: 0 } });
    const { doc, report } = await openCadFile('a.jww', bytes);
    expect(report.format).toBe('JWW');
    expect(doc.entities.length).toBeGreaterThan(5);
  });

  it('壊れた JWW は分かりやすいエラーになる', () => {
    const bytes = writeJww(sampleDoc(), { time: 0 }).bytes;
    expect(() => readJww(bytes.slice(0, 3000), 'bad.jww')).toThrow(/JWW を読めませんでした/);
    expect(() => readJww(new TextEncoder().encode('JwwData.xxxx'), 'bad.jww')).toThrow(/JWW/);
  });
});

describe('DWG・DXF から JWW へ', () => {
  let lib: LibreDwgEx;
  beforeAll(async () => {
    const wasmDir = fileURLToPath(new URL('../node_modules/@mlightcad/libredwg-web/wasm', import.meta.url));
    lib = await LibreDwg.create(wasmDir);
  }, 60_000);

  it.each(['sample_2018.dwg', 'example_2018.dwg'])('%s を JWW に変換し、読み直すと範囲と文字が合う', (name) => {
    const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/dwg/${name}`, import.meta.url)));
    const { doc } = readDwg(lib, bytes, name);
    const res = writeJww(doc, { center: false, time: 0 });
    const back = readJww(res.bytes, 'x.jww');
    const model = doc.entities.filter((e) => !e.paperSpace);
    const a = entitiesBBox(model, doc);
    const b = entitiesBBox(back.doc.entities, back.doc);
    for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(b[k], k).toBeCloseTo(a[k], 0);
    const texts = ofType(back.doc.entities, 'text').map((t) => t.value);
    const orig = ofType(model, 'text')
      .filter((t) => !t.invisible)
      // 属性定義は、画面と同じくタグを書く
      .map((t) => textSpecials(t.attdef ? (t.tag ?? '') : t.value));
    expect(orig.length).toBeGreaterThan(0);
    expect(texts).toEqual(expect.arrayContaining(orig));
    expect(ofType(back.doc.entities, 'insert').length).toBe(ofType(model, 'insert').length);
  });

  it('付属の DXF サンプル図面を JWW に変換できる', () => {
    const dir = fileURLToPath(new URL('../public/samples/', import.meta.url));
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.dxf'))) {
      const { doc } = readDxf(new Uint8Array(readFileSync(join(dir, f))), f);
      const { bytes } = writeJww(doc, { time: 0 });
      const back = readJww(bytes, f).doc;
      expect(back.entities.length, f).toBeGreaterThan(0);
      for (const e of back.entities) expect(allFinite(e), `${f} ${e.type}`).toBe(true);
    }
  });
});

describe('JWW の部品', () => {
  it('線種パターンを破線にする（1 ビット = プリンタ出力ピッチ ÷ 32 mm）', () => {
    expect(bitsToPattern({ pattern: 0x99999999, unitDot: 4, pitch: 1, prtPitch: 10 })).toEqual([0.625, -0.625]);
    // 一点鎖: 線 10・空白 2・点 2・空白 2
    expect(bitsToPattern({ pattern: 0xf99ff99f, unitDot: 16, pitch: 1, prtPitch: 32 })).toEqual([10, -2, 2, -2]);
    expect(bitsToPattern({ pattern: 0xffffffff, unitDot: 32, pitch: 1, prtPitch: 10 })).toEqual([]);
  });

  it('文字列の長さは、半角を全角の半分として文字間隔を足す', () => {
    expect(jwTextSpan('洋室', 3, 0.5)).toBeCloseTo(6.5, 12);
    expect(jwTextSpan('ｸﾛｰｾﾞｯﾄ', 3, 0.5)).toBeCloseTo(12, 12);
  });

  it('穴のある塗りつぶしを台形に分ける', () => {
    const q = fillTrapezoids([
      [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }],
      [{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 2, y: 3 }],
    ]);
    let area = 0;
    for (const t of q) area += ((t[1].x - t[0].x + (t[2].x - t[3].x)) / 2) * (t[3].y - t[0].y);
    expect(area).toBeCloseTo(16 - 2, 9);
  });

  it('線幅のあるポリラインを、帯と角の留め継ぎの四角形に分ける', () => {
    const quadArea = (q: Vec2[]): number => {
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i].x * q[(i + 1) % q.length].y - q[(i + 1) % q.length].x * q[i].y;
      return Math.abs(s) / 2;
    };
    // 100 × 100 の閉じた四角形、線幅 10: 辺の帯 4 つ + 角 4 つ
    const sq = widePolylineQuads(
      [
        { x: 0, y: 0, bulge: 0 },
        { x: 100, y: 0, bulge: 0 },
        { x: 100, y: 100, bulge: 0 },
        { x: 0, y: 100, bulge: 0 },
      ],
      true,
      10,
    );
    expect(sq.length).toBe(8);
    // 帯は内側の角で 5×5 ずつ重なるので、面積の合計は (110² − 90²) + 4 × 25
    expect(sq.reduce((s, q) => s + quadArea(q), 0)).toBeCloseTo(110 * 110 - 90 * 90 + 100, 9);
    // 外側の角まで埋まっている
    const pts = sq.flat();
    for (const c of [{ x: -5, y: -5 }, { x: 105, y: -5 }, { x: 105, y: 105 }, { x: -5, y: 105 }]) {
      expect(pts.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < 1e-9), `${c.x},${c.y}`).toBe(true);
    }
    // 半円（ふくらみ 1）、線幅 2: 面積は π(11² − 9²)/2 に近い
    const arc = widePolylineQuads(
      [
        { x: -10, y: 0, bulge: 1 },
        { x: 10, y: 0, bulge: 0 },
      ],
      false,
      2,
    );
    expect(arc.reduce((s, q) => s + quadArea(q), 0)).toBeCloseTo((Math.PI * (121 - 81)) / 2, 0);
    expect(widePolylineQuads([{ x: 0, y: 0, bulge: 0 }, { x: 1, y: 0, bulge: 0 }], false, 0)).toEqual([]);
  });

  it('線幅のあるポリラインは、用紙上で 0.1 mm 以上の太さならソリッドで書き出す', () => {
    const doc = new CadDocument();
    const wall: Entity = {
      ...baseProps(),
      type: 'polyline',
      vertices: [
        { x: 0, y: 0, bulge: 0 },
        { x: 3000, y: 0, bulge: 0 },
        { x: 3000, y: 2000, bulge: 0 },
      ],
      closed: false,
      width: 150,
    };
    const thin: Entity = { ...wall, width: 5 };
    doc.entities.push(wall, thin);
    const { bytes, warnings } = writeJww(doc, { scale: 100, center: false, time: 0 });
    const back = parseJww(bytes);
    // 太い壁: 帯 2 つ + 角 1 つのソリッド。細い線（用紙上 0.05 mm）: 線 2 本
    expect(kinds(back.entities)).toEqual({ solid: 3, sen: 2 });
    expect(warnings.join('\n')).toContain('線幅のあるポリライン 1 個');
  });
});
