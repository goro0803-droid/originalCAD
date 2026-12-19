import { fileURLToPath } from 'node:url';
import { Dwg_File_Type, LibreDwg, type LibreDwgEx } from '@mlightcad/libredwg-web';
import { beforeAll, describe, expect, it } from 'vitest';
import { attDefsOf, askedAttDefs, blockEntities, isAttDef, makeAttribs, promptOf, setAttribValues, type AttDefEntity } from '../src/core/attdef.ts';
import { CadDocument } from '../src/core/document.ts';
import { explodeEntity } from '../src/core/edit.ts';
import { ATT_CONSTANT, ATT_INVISIBLE, ATT_PRESET, newId, type EntityBase, type InsertEntity, type TextEntity } from '../src/core/entities.ts';
import { textRuns } from '../src/core/textlayout.ts';
import { convertDwgDatabase } from '../src/io/dwg/convert.ts';
import { withAttdefDefaults } from '../src/io/dwg/reader.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';
import { writeDxf2000 } from '../src/io/dxf/writer2000.ts';
import { History } from '../src/core/history.ts';
import { AttDefTool, editAttDef, editInsertAttribs } from '../src/tools/attdef.ts';
import { InsertTool } from '../src/tools/more2.ts';
import type { Host } from '../src/tools/tool.ts';

let lib: LibreDwgEx;
beforeAll(async () => {
  lib = await LibreDwg.create(fileURLToPath(new URL('../node_modules/@mlightcad/libredwg-web/wasm', import.meta.url)));
}, 60_000);

const base = (layer = '0'): EntityBase => ({ id: newId(), layer, color: 256, lineType: 'BYLAYER', lineTypeScale: 1 });
const attdef = (tag: string, value: string, prompt: string, flags: number, x: number, y: number): AttDefEntity => ({
  ...base(),
  type: 'text',
  p: { x, y },
  height: 2.5,
  rotation: 0,
  value,
  widthFactor: 1,
  oblique: 0,
  hAlign: 0,
  vAlign: 0,
  style: 'STANDARD',
  tag,
  attdef: { prompt, flags },
});

/** 図枠のブロック（属性 3 つ: 図面名・日付（非表示）・会社名（一定））と、そのブロック参照 */
function makeDoc(): { doc: CadDocument; ins: InsertEntity } {
  const doc = new CadDocument();
  doc.layers.set('図枠', { name: '図枠', color: 2, lineType: 'CONTINUOUS', visible: true, frozen: false, locked: false });
  doc.blocks.set('図枠', {
    name: '図枠',
    base: { x: 0, y: 0 },
    flags: 2,
    entities: [
      { ...base(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      attdef('図面名', '平面図', '図面名を入力', 0, 10, 0),
      attdef('日付', '2026-12-20', '', ATT_INVISIBLE | ATT_PRESET, 10, -5),
      attdef('会社', '自社', '', ATT_CONSTANT, 10, -10),
    ],
  });
  const ins: InsertEntity = { ...base('図枠'), type: 'insert', block: '図枠', p: { x: 100, y: 100 }, sx: 2, sy: 2, rotation: Math.PI / 2, cols: 1, rows: 1, colSpacing: 0, rowSpacing: 0, attribs: [] };
  ins.attribs = makeAttribs(doc, ins, new Map([['図面名', '配置図']]));
  doc.entities.push(ins, attdef('単独', '既定', '単独の属性', 0, 500, 500));
  return { doc, ins };
}

describe('属性定義と属性', () => {
  it('ブロックとして描く図形: 一定でない属性定義は除き、一定のものは既定値の文字にする', () => {
    const { doc } = makeDoc();
    const out = blockEntities(doc.getBlock('図枠')!);
    expect(out.map((e) => e.type)).toEqual(['line', 'text']);
    const t = out[1] as TextEntity;
    expect(t.value).toBe('自社');
    expect(t.attdef).toBeUndefined();
    expect(t.tag).toBeUndefined();
    // 属性定義のないブロックは、そのままの配列
    const plain = { name: 'x', base: { x: 0, y: 0 }, flags: 0, entities: [] };
    expect(blockEntities(plain)).toBe(plain.entities);
  });

  it('属性定義はタグを表示する', () => {
    const a = attdef('TAG1', '値', '', 0, 0, 0);
    expect(textRuns(a)[0].value).toBe('TAG1');
    expect(textRuns({ ...a, attdef: undefined })[0].value).toBe('値');
  });

  it('値を聞く属性定義と、そのプロンプト', () => {
    const { doc } = makeDoc();
    const defs = attDefsOf(doc, '図枠');
    expect(defs.map((d) => d.tag)).toEqual(['図面名', '日付']);
    expect(askedAttDefs(defs).map(promptOf)).toEqual(['図面名を入力']);
    expect(promptOf(defs[1])).toBe('日付');
  });

  it('ブロック参照の属性は、ブロック参照の位置・向き・尺度・レイヤーに合わせて作る', () => {
    const { ins } = makeDoc();
    expect(ins.attribs.map((a) => [a.tag, a.value, !!a.invisible])).toEqual([
      ['図面名', '配置図', false],
      ['日付', '2026-12-20', true],
    ]);
    const a = ins.attribs[0];
    // (10, 0) を 2 倍して 90° 回し、(100, 100) へ
    expect(a.p.x).toBeCloseTo(100, 9);
    expect(a.p.y).toBeCloseTo(120, 9);
    expect(a.height).toBeCloseTo(5, 9);
    expect(a.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(a.layer).toBe('図枠');
    expect(a.attdef).toBeUndefined();
    const v = setAttribValues(ins, ['立面図']);
    expect(v.attribs.map((x) => x.value)).toEqual(['立面図', '2026-12-20']);
  });

  it('分解: 線・一定の属性の文字・見える属性の値の文字になる', () => {
    const { doc, ins } = makeDoc();
    const r = explodeEntity(ins, doc);
    if (typeof r === 'string') throw new Error(r);
    expect(r.map((e) => (e.type === 'text' ? e.value : e.type))).toEqual(['line', '自社', '配置図']);
    expect(r.some(isAttDef)).toBe(false);
  });
});

describe('DXF の読み書き', () => {
  const check = (back: CadDocument): void => {
    const blk = back.getBlock('図枠')!;
    const defs = blk.entities.filter(isAttDef);
    expect(defs.map((d) => [d.tag, d.value, d.attdef.prompt, d.attdef.flags])).toEqual([
      ['図面名', '平面図', '図面名を入力', 0],
      ['日付', '2026-12-20', '', ATT_INVISIBLE | ATT_PRESET],
      ['会社', '自社', '', ATT_CONSTANT],
    ]);
    expect(defs.every((d) => !d.invisible)).toBe(true);
    const ins = back.entities.find((e) => e.type === 'insert') as InsertEntity;
    expect(ins.attribs.map((a) => [a.tag, a.value, !!a.invisible])).toEqual([
      ['図面名', '配置図', false],
      ['日付', '2026-12-20', true],
    ]);
    const single = back.entities.find(isAttDef)!;
    expect([single.tag, single.value, single.attdef.prompt]).toEqual(['単独', '既定', '単独の属性']);
  };

  it('R12 で保存して読み直しても、属性定義と属性が残る', () => {
    check(readDxf(writeDxfR12(makeDoc().doc)).doc);
  });

  it('2000 以降の形式で保存して読み直しても、属性定義と属性が残る', () => {
    check(readDxf(writeDxf2000(makeDoc().doc, { version: 'AC1021' })).doc);
  });

  it('LibreDWG（別の DXF の読み手）でも属性定義が読め、DWG と同じ変換で取り込める', () => {
    const bytes = writeDxf2000(makeDoc().doc, { version: 'AC1018' });
    const ptr = lib.dwg_read_data(bytes.slice().buffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    const db = withAttdefDefaults(lib, () => lib.convert(ptr!));
    lib.dwg_free(ptr!);
    const { doc } = convertDwgDatabase(db, { fileName: 't.dxf', acadVer: 'AC1018', codePage: 'ANSI_932', encoding: 'utf-8', notes: [] } as never);
    const single = doc.entities.find(isAttDef);
    expect(single && [single.tag, single.value, single.attdef.prompt]).toEqual(['単独', '既定', '単独の属性']);
    const defs = doc.getBlock('図枠')?.entities.filter(isAttDef) ?? [];
    expect(defs.map((d) => [d.tag, d.attdef.flags])).toEqual([
      ['図面名', 0],
      ['日付', ATT_INVISIBLE | ATT_PRESET],
      ['会社', ATT_CONSTANT],
    ]);
  });
});

describe('属性の道具', () => {
  const hostFor = (doc: CadDocument, extra: Partial<Host> = {}) => {
    const h = new History(doc);
    const logs: string[] = [];
    let ended = 0;
    const host = {
      doc,
      selection: new Set<number>(),
      settings: { textHeight: 3.5 } as never,
      lastPoint: null,
      newBase: () => base(),
      commit: (label: string, fn: (ed: never) => void) => h.run(label, fn as never),
      selectedEntities: () => [],
      setSelection: () => {},
      setPrompt: () => {},
      pick: () => null,
      log: (t: string) => logs.push(t),
      endTool: () => ended++,
      undo: () => h.undo(),
      ...extra,
    } as unknown as Host;
    return { host, h, logs, ended: () => ended };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('挿入: 画面で入れた値の属性を付ける（プリセットは聞かずに既定値）。取り消すと挿入しない', async () => {
    const { doc } = makeDoc();
    doc.entities.length = 0;
    const asked: string[][] = [];
    let answer: string[] | null = ['断面図'];
    const { host } = hostFor(doc, {
      attribDialog: async (_t: string, rows: { prompt: string }[]) => {
        asked.push(rows.map((r) => r.prompt));
        return answer;
      },
    });
    const t = new InsertTool(host);
    t.start();
    expect((t.preview({ x: 0, y: 0 })[0] as InsertEntity).attribs.map((a) => a.value)).toEqual(['平面図', '2026-12-20']);
    t.point({ x: 0, y: 0 });
    await tick();
    expect(asked).toEqual([['図面名を入力']]);
    const ins = doc.entities[0] as InsertEntity;
    expect(ins.attribs.map((a) => [a.tag, a.value])).toEqual([
      ['図面名', '断面図'],
      ['日付', '2026-12-20'],
    ]);
    answer = null;
    t.point({ x: 50, y: 0 });
    await tick();
    expect(doc.entities.length).toBe(1);
  });

  it('挿入: 画面がないときは既定値', () => {
    const { doc } = makeDoc();
    doc.entities.length = 0;
    const t = new InsertTool(hostFor(doc).host);
    t.start();
    t.point({ x: 0, y: 0 });
    expect((doc.entities[0] as InsertEntity).attribs.map((a) => a.value)).toEqual(['平面図', '2026-12-20']);
  });

  it('属性定義の道具: 画面で決めて挿入点に置く。「前の下に並べる」なら 1 行下に自動で置く', async () => {
    const doc = new CadDocument();
    let align = false;
    const { host, ended } = hostFor(doc, {
      attDefDialog: async () => ({ tag: 'NO', prompt: '番号', value: '1', flags: ATT_PRESET, height: 5, alignBelow: align }),
    });
    const t = new AttDefTool(host);
    t.start();
    await tick();
    t.point({ x: 10, y: 20 });
    const a = doc.entities[0] as AttDefEntity;
    expect([a.tag, a.value, a.attdef.prompt, a.attdef.flags, a.height, a.p]).toEqual(['NO', '1', '番号', ATT_PRESET, 5, { x: 10, y: 20 }]);
    expect(ended()).toBe(1);
    align = true;
    new AttDefTool(host).start();
    await tick();
    expect((doc.entities[1] as AttDefEntity).p).toEqual({ x: 10, y: 12 });
    expect(ended()).toBe(2);
  });

  it('属性の編集・属性定義の編集（画面で直して、元に戻せる）', async () => {
    const { doc, ins } = makeDoc();
    const { host, h } = hostFor(doc, {
      attribDialog: async (_t: string, rows: { prompt: string; value: string }[]) => {
        expect(rows.map((r) => [r.prompt, r.value])).toEqual([
          ['図面名を入力', '配置図'],
          ['日付', '2026-12-20'],
        ]);
        return ['詳細図', '2027-01-01'];
      },
      attDefDialog: async () => ({ tag: 'X', prompt: 'P', value: 'V', flags: ATT_INVISIBLE, height: 1, alignBelow: false }),
    });
    expect(await editInsertAttribs(host, ins)).toBe(true);
    expect((doc.entities[0] as InsertEntity).attribs.map((a) => a.value)).toEqual(['詳細図', '2027-01-01']);
    h.undo();
    expect((doc.entities[0] as InsertEntity).attribs.map((a) => a.value)).toEqual(['配置図', '2026-12-20']);
    const single = doc.entities.find(isAttDef)!;
    await editAttDef(host, single);
    const now = doc.entities.find(isAttDef)!;
    expect([now.tag, now.value, now.attdef.prompt, now.attdef.flags, now.height]).toEqual(['X', 'V', 'P', ATT_INVISIBLE, 2.5]);
  });
});
