import { describe, expect, it } from 'vitest';
import { attSyncBlockNames, attSyncChanges, makeAttribs, syncAttribs, type AttDefEntity } from '../src/core/attdef.ts';
import { CadDocument } from '../src/core/document.ts';
import { ATT_INVISIBLE, newId, type EntityBase, type InsertEntity, type TextEntity } from '../src/core/entities.ts';
import { History } from '../src/core/history.ts';
import { AttSyncTool } from '../src/tools/attdef.ts';
import { COMMANDS } from '../src/tools/commands.ts';
import type { Host } from '../src/tools/tool.ts';

const base = (layer = '0'): EntityBase => ({ id: newId(), layer, color: 256, lineType: 'BYLAYER', lineTypeScale: 1 });
const attdef = (tag: string, value: string, flags: number, x: number, y: number, height = 2.5): AttDefEntity => ({
  ...base(),
  type: 'text',
  p: { x, y },
  height,
  rotation: 0,
  value,
  widthFactor: 1,
  oblique: 0,
  hAlign: 0,
  vAlign: 0,
  style: 'STANDARD',
  tag,
  attdef: { prompt: '', flags },
});
const insert = (block: string, x: number, y: number): InsertEntity => ({
  ...base(),
  type: 'insert',
  block,
  p: { x, y },
  sx: 1,
  sy: 1,
  rotation: 0,
  cols: 1,
  rows: 1,
  colSpacing: 0,
  rowSpacing: 0,
  attribs: [],
});

/** 図枠（図面名・日付）のブロック参照 2 つを置いてから、ブロックの属性定義を変えた図面 */
function makeDoc(): { doc: CadDocument; a: InsertEntity; b: InsertEntity } {
  const doc = new CadDocument();
  doc.blocks.set('図枠', {
    name: '図枠',
    base: { x: 0, y: 0 },
    flags: 0,
    entities: [{ ...base(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }, attdef('図面名', '平面図', 0, 10, 0), attdef('日付', '', 0, 10, -5)],
  });
  const a = insert('図枠', 100, 0);
  a.attribs = makeAttribs(doc, a, new Map([['図面名', '配置図'], ['日付', '12/20']]));
  const b = insert('図枠', 300, 0);
  b.attribs = makeAttribs(doc, b, new Map([['図面名', '立面図']]));
  doc.entities.push(a, b);
  // ブロックを直す: 日付をなくし、尺度（非表示）を足し、図面名を大きくして動かす
  doc.blocks.set('図枠', {
    ...doc.getBlock('図枠')!,
    entities: [doc.getBlock('図枠')!.entities[0], attdef('図面名', '平面図', 0, 20, 5, 5), attdef('尺度', '1/100', ATT_INVISIBLE, 10, -10)],
  });
  return { doc, a, b };
}

describe('属性の同期（ATTSYNC）', () => {
  it('値は同じタグのものを残し、新しい属性は既定値、なくなった属性は消す。位置・高さ・表示は属性定義に合わせる', () => {
    const { doc, a } = makeDoc();
    const out = syncAttribs(doc, a);
    expect(out.map((t) => [t.tag, t.value])).toEqual([
      ['図面名', '配置図'],
      ['尺度', '1/100'],
    ]);
    expect(out[0].p).toEqual({ x: 120, y: 5 });
    expect(out[0].height).toBe(5);
    expect(out[0].id).toBe(a.attribs[0].id);
    expect(out[1].invisible).toBe(true);
    expect(out[1].attdef).toBeUndefined();
  });

  it('同じタグが 2 つあるときは、前から順に値を引き継ぐ', () => {
    const doc = new CadDocument();
    doc.blocks.set('B', { name: 'B', base: { x: 0, y: 0 }, flags: 0, entities: [attdef('行', '', 0, 0, 0), attdef('行', '', 0, 0, -5)] });
    const ins = insert('B', 0, 0);
    ins.attribs = makeAttribs(doc, ins, (d) => (d.p.y === 0 ? '1 行目' : '2 行目'));
    doc.blocks.set('B', { ...doc.getBlock('B')!, entities: [attdef('行', '', 0, 0, 0), attdef('行', '', 0, 0, -5), attdef('行', '', 0, 0, -10)] });
    expect(syncAttribs(doc, ins).map((t) => t.value)).toEqual(['1 行目', '2 行目', '']);
  });

  it('図面のブロック参照と、ほかのブロックの中のブロック参照を合わせる。外部参照のブロックは変えない', () => {
    const { doc } = makeDoc();
    const inner = insert('図枠', 0, 0);
    doc.blocks.set('組図', { name: '組図', base: { x: 0, y: 0 }, flags: 0, entities: [inner] });
    doc.blocks.set('REF|中', { name: 'REF|中', base: { x: 0, y: 0 }, flags: 0, entities: [insert('図枠', 0, 0)] });
    const c = attSyncChanges(doc, '図枠');
    expect(c.count).toBe(3);
    expect(c.pairs).toHaveLength(2);
    expect(c.blocks.map((b) => b.name)).toEqual(['組図']);
    expect((c.blocks[0].entities[0] as InsertEntity).attribs.map((t) => t.tag)).toEqual(['図面名', '尺度']);
    expect(attSyncChanges(doc, 'ない').count).toBe(0);
    expect(attSyncBlockNames(doc)).toEqual(['図枠']);
  });

  const hostFor = (doc: CadDocument, extra: Partial<Host> = {}) => {
    const h = new History(doc);
    const logs: string[] = [];
    let ended = 0;
    const host = {
      doc,
      selection: new Set<number>(),
      settings: {} as never,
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
  const values = (doc: CadDocument) =>
    doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => e.attribs.map((t: TextEntity) => `${t.tag}=${t.value}`));

  it('コマンド: ブロック参照をクリックすると、同じブロックのブロック参照をすべて合わせる。元に戻せる', () => {
    const { doc, a } = makeDoc();
    const { host, h, logs, ended } = hostFor(doc, { pick: () => a });
    const t = new AttSyncTool(host);
    t.start();
    t.point({ x: 100, y: 0 });
    expect(values(doc)).toEqual([
      ['図面名=配置図', '尺度=1/100'],
      ['図面名=立面図', '尺度=1/100'],
    ]);
    expect(logs.at(-1)).toContain('2 個');
    expect(ended()).toBe(1);
    h.undo();
    expect(values(doc)).toEqual([
      ['図面名=配置図', '日付=12/20'],
      ['図面名=立面図', '日付='],
    ]);
  });

  it('コマンド: N で名前、* ですべて、? で一覧。ないブロック・属性のないブロックは知らせる', () => {
    const { doc } = makeDoc();
    doc.blocks.set('ただの図形', { name: 'ただの図形', base: { x: 0, y: 0 }, flags: 0, entities: [] });
    const { host, logs } = hostFor(doc);
    const t = new AttSyncTool(host);
    t.start();
    expect(t.input('?')).toBe(true);
    expect(logs.at(-1)).toContain('図枠');
    expect(t.input('N')).toBe(true);
    t.input('ない');
    expect(logs.at(-1)).toContain('ありません');
    t.input('ただの図形');
    expect(logs.at(-1)).toContain('属性定義がありません');

    const t2 = new AttSyncTool(host);
    t2.start();
    t2.input('*');
    expect(values(doc)[0]).toEqual(['図面名=配置図', '尺度=1/100']);
    expect(logs.at(-1)).toContain('1 個のブロック');
  });

  it('選んでおいたブロック参照があれば、すぐに合わせる。コマンド名は ATTSYNC', () => {
    const { doc, b } = makeDoc();
    const { host } = hostFor(doc, { selectedEntities: () => [b] });
    new AttSyncTool(host).start();
    expect(values(doc)[1]).toEqual(['図面名=立面図', '尺度=1/100']);
    expect(COMMANDS.find((c) => c.names.includes('ATTSYNC'))?.id).toBe('attsync');
  });
});
