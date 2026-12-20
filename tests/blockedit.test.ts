import { describe, expect, it } from 'vitest';
import { blockEditError, blockEditResult, editableBlockNames, openBlockDoc, refersToBlock } from '../src/core/blockedit.ts';
import { CadDocument } from '../src/core/document.ts';
import { newId, type EntityBase, type InsertEntity, type LineEntity, type TextEntity } from '../src/core/entities.ts';
import { BEditTool } from '../src/tools/blockedit.ts';
import { COMMANDS, type CommandHost } from '../src/tools/commands.ts';

const base = (layer = '0'): EntityBase => ({ id: newId(), layer, color: 256, lineType: 'BYLAYER', lineTypeScale: 1 });
const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({ ...base(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const insert = (block: string, x = 0, y = 0): InsertEntity => ({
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
const attdef = (tag: string): TextEntity => ({
  ...base(),
  type: 'text',
  p: { x: 0, y: 0 },
  height: 2.5,
  rotation: 0,
  value: '',
  widthFactor: 1,
  oblique: 0,
  hAlign: 0,
  vAlign: 0,
  style: 'STANDARD',
  tag,
  attdef: { prompt: '', flags: 0 },
});

/** 基点 (100,50) のブロック「窓」と、それを 2 か所に置いた図面 */
function makeDoc(): CadDocument {
  const doc = new CadDocument();
  doc.blocks.set('窓', { name: '窓', base: { x: 100, y: 50 }, flags: 0, entities: [line(100, 50, 110, 50), line(110, 50, 110, 60)] });
  doc.blocks.set('*D1', { name: '*D1', base: { x: 0, y: 0 }, flags: 1, entities: [] });
  doc.blocks.set('REF', { name: 'REF', base: { x: 0, y: 0 }, flags: 4, entities: [] });
  doc.entities.push(insert('窓', 0, 0), insert('窓', 50, 0));
  return doc;
}

describe('ブロックの編集（BEDIT）', () => {
  it('編集できないブロック: ないもの・外部参照・* で始まるもの', () => {
    const doc = makeDoc();
    expect(blockEditError(doc, '窓')).toBeNull();
    expect(blockEditError(doc, 'ない')).toContain('ありません');
    expect(blockEditError(doc, 'REF')).toContain('外部参照');
    expect(blockEditError(doc, '*D1')).toContain('*');
    expect(editableBlockNames(doc)).toEqual(['窓']);
  });

  it('開くと、基点が原点に来るように動かした中身の図面になる。元の図面は変えない', () => {
    const doc = makeDoc();
    const inner = openBlockDoc(doc, '窓');
    expect(inner.entities.map((e) => (e as LineEntity).p1)).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]);
    expect(inner.getLayer('0')).not.toBe(doc.getLayer('0'));
    inner.entities.length = 0;
    expect(doc.getBlock('窓')!.entities).toHaveLength(2);
  });

  it('閉じるとき: 元の位置に戻した新しい定義と、足したレイヤー・ブロックを返す。変えていないものは返さない', () => {
    const doc = makeDoc();
    const inner = openBlockDoc(doc, '窓');
    inner.entities.push(line(0, 0, 0, 20));
    inner.ensureLayer('窓枠', 3);
    inner.blocks.set('取っ手', { name: '取っ手', base: { x: 0, y: 0 }, flags: 0, entities: [line(0, 0, 1, 0)] });
    inner.entities.push(insert('取っ手', 5, 5));
    const r = blockEditResult(doc, inner, '窓');
    expect(r.block.base).toEqual({ x: 100, y: 50 });
    expect(r.block.entities.map((e) => e.type)).toEqual(['line', 'line', 'line', 'insert']);
    expect((r.block.entities[2] as LineEntity).p2).toEqual({ x: 100, y: 70 });
    expect((r.block.entities[3] as InsertEntity).p).toEqual({ x: 105, y: 55 });
    expect(r.layers.map((l) => l.name)).toEqual(['窓枠']);
    expect(r.lineTypes).toEqual([]);
    expect(r.blocks.map((b) => b.name)).toEqual(['取っ手']);
    expect(r.attDefsChanged).toBe(false);
  });

  it('ブロックの中にそのブロック自身（ほかのブロックを通しても）は入れられない', () => {
    const doc = makeDoc();
    doc.blocks.set('外', { name: '外', base: { x: 0, y: 0 }, flags: 0, entities: [insert('窓')] });
    const inner = openBlockDoc(doc, '窓');
    inner.entities.push(insert('外'));
    expect(() => blockEditResult(doc, inner, '窓')).toThrow('自身');
    expect(refersToBlock([insert('外')], '窓', (n) => doc.getBlock(n))).toBe(true);
    expect(refersToBlock([insert('窓')], '外', (n) => doc.getBlock(n))).toBe(false);
  });

  it('属性定義を足すと、属性定義が変わったと分かる。ペーパー空間の図形は入れない', () => {
    const doc = makeDoc();
    const inner = openBlockDoc(doc, '窓');
    inner.entities.push(attdef('番号'), { ...line(0, 0, 1, 1), paperSpace: true, layout: 'L1' });
    const r = blockEditResult(doc, inner, '窓');
    expect(r.attDefsChanged).toBe(true);
    expect(r.block.entities).toHaveLength(3);
  });

  const hostFor = (doc: CadDocument, extra: Partial<CommandHost> = {}) => {
    const logs: string[] = [];
    const opened: string[] = [];
    let ended = 0;
    const host = {
      doc,
      selectedEntities: () => [],
      setPrompt: () => {},
      pick: () => null,
      log: (t: string) => logs.push(t),
      endTool: () => ended++,
      blockEditName: () => null,
      beditStart: (n: string) => opened.push(n),
      ...extra,
    } as unknown as CommandHost;
    return { host, logs, opened, ended: () => ended };
  };

  it('コマンド: クリック・N で名前・? で一覧。編集できないものは知らせて選び直せる', () => {
    const doc = makeDoc();
    const a = hostFor(doc, { pick: () => doc.entities[0] });
    const t = new BEditTool(a.host);
    t.start();
    t.point({ x: 0, y: 0 });
    expect(a.opened).toEqual(['窓']);

    const b = hostFor(doc);
    const t2 = new BEditTool(b.host);
    t2.start();
    t2.input('?');
    expect(b.logs.at(-1)).toContain('窓');
    t2.input('N');
    t2.input('REF');
    expect(b.logs.at(-1)).toContain('外部参照');
    expect(b.opened).toEqual([]);
    t2.input('窓');
    expect(b.opened).toEqual(['窓']);
  });

  it('コマンド: 選んでおいたブロック参照ならすぐ開く。編集中は始められない。コマンド名', () => {
    const doc = makeDoc();
    const a = hostFor(doc, { selectedEntities: () => [doc.entities[1]] });
    new BEditTool(a.host).start();
    expect(a.opened).toEqual(['窓']);
    const b = hostFor(doc, { blockEditName: () => '窓' });
    new BEditTool(b.host).start();
    expect(b.opened).toEqual([]);
    expect(b.logs.at(-1)).toContain('BCLOSE');
    for (const n of ['BEDIT', 'BE', 'BSAVE', 'BCLOSE']) expect(COMMANDS.some((c) => c.names.includes(n))).toBe(true);
  });
});
