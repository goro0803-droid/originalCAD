import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LibreDwg, type LibreDwgEx } from '@mlightcad/libredwg-web';
import { beforeAll, describe, expect, it } from 'vitest';
import { boxValid } from '../src/core/bbox.ts';
import type { CadDocument } from '../src/core/document.ts';
import type { Entity, HatchEntity, InsertEntity, MTextEntity, TextEntity } from '../src/core/entities.ts';
import { entitiesBBox } from '../src/core/prims.ts';
import { redecodeWide } from '../src/io/dwg/convert.ts';
import { readDwg } from '../src/io/dwg/reader.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';
import { detectFormat } from '../src/io/formats.ts';

const load = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/dwg/${name}`, import.meta.url)));

const FILES: [string, string][] = [
  ['sample_2000.dwg', 'AC1015'],
  ['sample_2018.dwg', 'AC1032'],
  ['entities-2d_2000.dwg', 'AC1015'],
  ['example_2000.dwg', 'AC1015'],
  ['example_2004.dwg', 'AC1018'],
  ['example_2007.dwg', 'AC1021'],
  ['example_2018.dwg', 'AC1032'],
];

let lib: LibreDwgEx;

beforeAll(async () => {
  const wasmDir = fileURLToPath(new URL('../node_modules/@mlightcad/libredwg-web/wasm', import.meta.url));
  lib = await LibreDwg.create(wasmDir);
}, 60_000);

const open = (name: string) => readDwg(lib, load(name), name);

/** 図形の中に NaN や無限大の数値が混じっていないか */
function allFinite(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(allFinite);
  if (v && typeof v === 'object') return Object.values(v).every(allFinite);
  return true;
}

const model = (doc: CadDocument) => doc.entities.filter((e) => !e.paperSpace);
const ofType = <T extends Entity['type']>(list: Entity[], t: T) => list.filter((e): e is Extract<Entity, { type: T }> => e.type === t);

describe('DWG 読み込み', () => {
  it.each(FILES)('%s（%s）を読める', (name, ver) => {
    const bytes = load(name);
    expect(detectFormat(name, bytes)).toBe('dwg');
    const { doc, report } = readDwg(lib, bytes, name);
    expect(report.format).toBe('DWG');
    expect(doc.header.acadVer).toBe(ver);
    expect(report.version.startsWith(ver)).toBe(true);
    expect(doc.entities.length).toBeGreaterThan(0);
    expect(boxValid(entitiesBBox(model(doc), doc))).toBe(true);
    for (const e of doc.entities) expect(allFinite(e), `${e.type} に不正な数値`).toBe(true);
    for (const b of doc.blocks.values()) for (const e of b.entities) expect(allFinite(e)).toBe(true);
  });

  it('2000 形式と 2018 形式で同じ内容になる', () => {
    const a = open('sample_2000.dwg');
    const b = open('sample_2018.dwg');
    expect(a.report.counts).toEqual(b.report.counts);
    expect(a.report.unsupported).toEqual({});
    expect(b.report.encoding).toBe('utf-16');
    const text = ofType(a.doc.entities, 'text')[0];
    expect(text.value).toBe('Jen teksto simpla, cxu ne?');
    expect(ofType(b.doc.entities, 'text')[0].value).toBe(text.value);
    expect(a.doc.getLayer('Tavolo 1')?.color).toBe(2);
    const ba = entitiesBBox(a.doc.entities, a.doc);
    const bb = entitiesBBox(b.doc.entities, b.doc);
    expect(bb.minX).toBeCloseTo(ba.minX, 6);
    expect(bb.maxY).toBeCloseTo(ba.maxY, 6);
  });

  it('LibreDWG の DXF 変換を経由した場合と、範囲・文字が一致する', () => {
    for (const name of ['sample_2000.dwg', 'entities-2d_2000.dwg', 'example_2018.dwg']) {
      const bytes = load(name);
      const direct = readDwg(lib, bytes, name).doc;
      const dxf = lib.dwg_write_dxf(bytes.slice().buffer);
      expect(dxf).not.toBeNull();
      const viaDxf = readDxf(dxf!, name).doc;
      const a = entitiesBBox(model(direct), direct);
      const b = entitiesBBox(model(viaDxf), viaDxf);
      expect(a.minX).toBeCloseTo(b.minX, 3);
      expect(a.minY).toBeCloseTo(b.minY, 3);
      expect(a.maxX).toBeCloseTo(b.maxX, 3);
      expect(a.maxY).toBeCloseTo(b.maxY, 3);
      const texts = (doc: CadDocument) => ofType(model(doc), 'text').map((t) => t.value).sort();
      expect(texts(direct)).toEqual(texts(viaDxf));
      const dims = (doc: CadDocument) => ofType(model(doc), 'dimension').map((d) => d.block).sort();
      expect(dims(direct)).toEqual(dims(viaDxf));
    }
  });

  it('例題図面のブロック・属性・ハッチング・寸法・表を読める', () => {
    const { doc, report } = open('example_2018.dwg');
    const ms = model(doc);

    // ブロックと属性
    expect(doc.getBlock('bloko')?.entities.length).toBeGreaterThan(0);
    const ins = ofType(ms, 'insert').find((i) => i.block === 'bloko' && i.sx === 1)!;
    expect(ins.p.x).toBeCloseTo(3642.137, 2);
    expect(ins.attribs[0].tag).toBe('ETIKEDO');
    expect(ins.attribs[0].value).toBe('valoro de la teksto en bloko');

    // 複数行文字
    const mt = ofType(ms, 'mtext').find((m) => m.value.startsWith('Teksto granda'))!;
    expect(mt.value).toBe('Teksto granda nur por testi.\\PAlia linio.\\PAlia pli.');
    expect(mt.height).toBe(50);

    // ハッチング（模様 ANGLE、2本の模様線、6辺の境界）
    const h = ofType(ms, 'hatch')[0] as HatchEntity;
    expect(h.pattern).toBe('ANGLE');
    expect(h.solid).toBe(false);
    expect(h.patternLines.length).toBe(2);
    expect(h.patternLines[1].angle).toBeCloseTo(Math.PI / 2, 6);
    expect(h.loops.length).toBe(1);
    expect(h.loops[0].length).toBe(6);

    // 寸法（弧長寸法 *D4 も含めて 10 個）
    const dims = ofType(ms, 'dimension');
    expect(dims.length).toBe(10);
    expect(dims.map((d) => d.block)).toContain('*D4');
    for (const d of dims) expect(doc.getBlock(d.block), d.block).toBeDefined();

    // 表は、見た目のブロック（*T…）の参照として読む
    const table = ofType(ms, 'insert').find((i) => i.block.startsWith('*T')) as InsertEntity;
    expect(table).toBeDefined();
    expect(doc.getBlock(table.block)!.entities.length).toBeGreaterThan(10);

    // マルチ引出線（折れ線 + 文字）、マルチライン（要素線2本）
    expect(report.counts.MULTILEADER).toBe(1);
    expect(ofType(ms, 'mtext').map((m: MTextEntity) => m.value)).toContain('xx\\P\\pxt1;xx');
    expect(report.counts.MLINE).toBe(1);

    // 無限線・3D ソリッドなどは未対応として報告される
    expect(Object.keys(report.unsupported).sort()).toEqual(['3DSOLID', 'RAY', 'TOLERANCE', 'WIPEOUT', 'XLINE']);
  });

  it('2004 以前の図面でも、マルチ引出線の文字が化けない', () => {
    for (const name of ['example_2000.dwg', 'example_2004.dwg']) {
      const { doc } = open(name);
      expect(ofType(model(doc), 'mtext').map((m) => m.value)).toContain('xx\\P\\pxt1;xx');
    }
  });

  it('DWG を DXF R12 に変換して保存し、読み直せる', () => {
    const { doc } = open('example_2018.dwg');
    const back = readDxf(writeDxfR12(doc), 'back.dxf');
    expect(back.report.unsupported).toEqual({});
    expect(model(back.doc).length).toBeGreaterThanOrEqual(model(doc).length);
    const a = entitiesBBox(model(doc), doc);
    const b = entitiesBBox(model(back.doc), back.doc);
    expect(b.minX).toBeCloseTo(a.minX, 2);
    expect(b.maxY).toBeCloseTo(a.maxY, 2);
    const attr = ofType(model(back.doc), 'insert').flatMap((i) => i.attribs.map((t: TextEntity) => t.value));
    expect(attr).toContain('valoro de la teksto en bloko');
  });

  it('印刷スタイル: 色従属の図面と分かり、レイヤーの印刷スタイル名（Normal）を読める', () => {
    for (const name of ['sample_2000.dwg', 'example_2018.dwg']) {
      const { doc } = open(name);
      expect(doc.header.namedPlotStyles).toBe(false);
      const layers = [...doc.layers.values()];
      expect(layers.length).toBeGreaterThan(1);
      for (const l of layers) expect(l.plotStyle?.toUpperCase()).toBe('NORMAL');
      // 図形はすべて ByLayer
      expect(doc.entities.every((e) => e.plotStyle === undefined)).toBe(true);
    }
  });

  it('線の太さ: ByLayer の図形は省き、ByBlock は -2 で残す。レイヤーは既定', () => {
    const { doc } = open('example_2000.dwg');
    const all = [...doc.entities, ...[...doc.blocks.values()].flatMap((b) => b.entities)];
    const lws = new Set(all.map((e) => e.lineWeight));
    // 試験用の図面の図形は ByLayer（省略）と ByBlock（-2）だけ
    expect(lws).toEqual(new Set([undefined, -2]));
    for (const l of doc.layers.values()) expect(l.lineWeight === undefined || l.lineWeight === -3).toBe(true);
  });

  it('壊れたファイルは、分かりやすいエラーになる', () => {
    const bad = load('sample_2000.dwg').slice(0, 200);
    expect(() => readDwg(lib, bad, 'bad.dwg')).toThrow(/DWG/);
  });
});

describe('文字の読み直し', () => {
  it('1バイト文字の列を UTF-16 として読んだ文字列を元に戻す', () => {
    expect(redecodeWide('硸停灜瑸㬱硸', 'windows-1252')).toBe('xx\\P\\pxt1;xx');
  });
  it('普通の文字列はそのまま', () => {
    expect(redecodeWide('abc 123', 'shift_jis')).toBe('abc 123');
  });
});
