import { describe, expect, it } from 'vitest';
import { battmanApply, battmanBlockNames, battmanCheck, battmanRows, makeAttribs, type AttDefEntity, type BattmanRow } from '../src/core/attdef.ts';
import { CadDocument } from '../src/core/document.ts';
import { ATT_CONSTANT, ATT_INVISIBLE, ATT_VERIFY, newId, type EntityBase, type InsertEntity, type TextEntity } from '../src/core/entities.ts';
import { History } from '../src/core/history.ts';
import { BattmanTool, editInsertAttribs } from '../src/tools/attdef.ts';
import { COMMANDS } from '../src/tools/commands.ts';
import { InsertTool } from '../src/tools/more2.ts';
import type { Host } from '../src/tools/tool.ts';
import type { BattmanDialogApi } from '../src/ui/battmanDialog.ts';

const base = (layer = '0'): EntityBase => ({ id: newId(), layer, color: 256, lineType: 'BYLAYER', lineTypeScale: 1 });
const attdef = (tag: string, value: string, prompt: string, flags: number, y: number): AttDefEntity => ({
  ...base(),
  type: 'text',
  p: { x: 10, y },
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
const insert = (block: string, x: number): InsertEntity => ({
  ...base(),
  type: 'insert',
  block,
  p: { x, y: 0 },
  sx: 1,
  sy: 1,
  rotation: 0,
  cols: 1,
  rows: 1,
  colSpacing: 0,
  rowSpacing: 0,
  attribs: [],
});

/** 図枠（図面名・日付・会社（一定））のブロック参照 2 つ */
function makeDoc(): { doc: CadDocument; a: InsertEntity; b: InsertEntity } {
  const doc = new CadDocument();
  doc.blocks.set('図枠', {
    name: '図枠',
    base: { x: 0, y: 0 },
    flags: 0,
    entities: [
      { ...base(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      attdef('図面名', '平面図', '図面名を入力', 0, 0),
      attdef('日付', '', '日付', 0, -5),
      attdef('会社', '自社', '', ATT_CONSTANT, -10),
    ],
  });
  doc.blocks.set('ただの図形', { name: 'ただの図形', base: { x: 0, y: 0 }, flags: 0, entities: [] });
  const a = insert('図枠', 100);
  a.attribs = makeAttribs(doc, a, new Map([['図面名', '配置図'], ['日付', '12/20']]));
  const b = insert('図枠', 300);
  b.attribs = makeAttribs(doc, b, new Map([['図面名', '立面図']]));
  doc.entities.push(a, b);
  return { doc, a, b };
}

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
const values = (doc: CadDocument) =>
  doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => e.attribs.map((t: TextEntity) => `${t.tag}=${t.value}`));
const ticks = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('ブロック属性管理（BATTMAN）の計算', () => {
  it('属性定義のあるブロックと、その属性定義（一定も含む）', () => {
    const { doc } = makeDoc();
    expect(battmanBlockNames(doc)).toEqual(['図枠']);
    expect(battmanRows(doc.getBlock('図枠')!).map((r) => [r.tag, r.prompt, r.value, r.flags])).toEqual([
      ['図面名', '図面名を入力', '平面図', 0],
      ['日付', '日付', '', 0],
      ['会社', '', '自社', ATT_CONSTANT],
    ]);
  });

  it('まちがい: 空のタグ・空白のあるタグ・同じタグ', () => {
    const row = (tag: string): BattmanRow => ({ id: 1, tag, prompt: '', value: '', flags: 0 });
    expect(battmanCheck([row('A'), row('B')])).toBeNull();
    expect(battmanCheck([row(' ')])).toContain('空');
    expect(battmanCheck([row('A B')])).toContain('空白');
    expect(battmanCheck([row('a'), row('A')])).toContain('2 つ');
  });

  it('並べ替え・削除・内容の変更で新しいブロック定義を作り、タグの付け替えを返す', () => {
    const { doc } = makeDoc();
    const blk = doc.getBlock('図枠')!;
    const rows = battmanRows(blk);
    // 日付を消し、会社を先頭に、図面名のタグを「名前」にして確認モードに
    const next = [rows[2], { ...rows[0], tag: '名前', flags: ATT_VERIFY, value: '断面図' }];
    const { blk: nb, renames } = battmanApply(blk, next);
    expect(nb.entities[0].type).toBe('line');
    const defs = nb.entities.filter((e): e is AttDefEntity => e.type === 'text' && !!e.attdef);
    expect(defs.map((d) => [d.tag, d.value, d.attdef.flags])).toEqual([
      ['会社', '自社', ATT_CONSTANT],
      ['名前', '断面図', ATT_VERIFY],
    ]);
    expect([...renames]).toEqual([['図面名', '名前']]);
    // ID は元の属性定義のまま
    expect(defs[1].id).toBe(rows[0].id);
    // 元のブロック定義は変えない
    expect(battmanRows(blk)).toHaveLength(3);
  });
});

describe('ブロック属性管理（BATTMAN）のコマンド', () => {
  /** 画面の代わりに、渡された api で操作する */
  const withDialog = (doc: CadDocument, act: (api: BattmanDialogApi) => void, extra: Partial<Host> = {}) => {
    let seen: BattmanDialogApi | null = null;
    const r = hostFor(doc, {
      battmanDialog: async (api: BattmanDialogApi) => {
        seen = api;
        act(api);
        return true;
      },
      ...extra,
    });
    return { ...r, api: () => seen! };
  };

  it('タグの変更・並べ替え・非表示を、置いてあるブロック参照に合わせる（値はタグを変えても残る）。元に戻せる', async () => {
    const { doc } = makeDoc();
    const { host, h, logs, ended, api } = withDialog(doc, (api) => {
      expect(api.blocks).toEqual(['図枠']);
      expect(api.refCount('図枠')).toBe(2);
      const rows = api.rows('図枠');
      const err = api.apply('図枠', [{ ...rows[1], flags: ATT_INVISIBLE }, { ...rows[0], tag: '名前' }, rows[2]], true);
      expect(err).toBeNull();
    });
    new BattmanTool(host).start();
    await ticks();
    expect(api().initial).toBe('図枠');
    expect(values(doc)).toEqual([
      ['日付=12/20', '名前=配置図'],
      ['日付=', '名前=立面図'],
    ]);
    const a = doc.entities[0] as InsertEntity;
    expect(a.attribs[0].invisible).toBe(true);
    expect(logs.at(-1)).toContain('2 個');
    expect(ended()).toBe(1);
    h.undo();
    expect(values(doc)).toEqual([
      ['図面名=配置図', '日付=12/20'],
      ['図面名=立面図', '日付='],
    ]);
    expect(battmanRows(doc.getBlock('図枠')!).map((r) => r.tag)).toEqual(['図面名', '日付', '会社']);
  });

  it('合わせないこともできる・まちがいは理由を返して変えない・変わらなければ何もしない', async () => {
    const { doc } = makeDoc();
    const { host, h } = withDialog(doc, (api) => {
      const rows = api.rows('図枠');
      expect(api.apply('図枠', [{ ...rows[0], tag: '日付' }, rows[1]], true)).toContain('2 つ');
      expect(api.apply('図枠', rows, true)).toBeNull();
      expect(api.apply('図枠', [rows[0], rows[2]], false)).toBeNull();
    });
    new BattmanTool(host).start();
    await ticks();
    expect(battmanRows(doc.getBlock('図枠')!).map((r) => r.tag)).toEqual(['図面名', '会社']);
    // ブロック参照は合わせていない
    expect(values(doc)[0]).toEqual(['図面名=配置図', '日付=12/20']);
    expect(h.canUndo).toBe(true);
    h.undo();
    expect(h.canUndo).toBe(false);
  });

  it('属性定義のあるブロックがなければ知らせる。選んであるブロック参照のブロックから開く。コマンド名は BATTMAN', async () => {
    const empty = new CadDocument();
    const r1 = hostFor(empty);
    new BattmanTool(r1.host).start();
    expect(r1.logs.at(-1)).toContain('ありません');
    expect(r1.ended()).toBe(1);

    const { doc, b } = makeDoc();
    doc.blocks.set('あ', { name: 'あ', base: { x: 0, y: 0 }, flags: 0, entities: [attdef('X', '', '', 0, 0)] });
    const { host, api } = withDialog(doc, () => {}, { selectedEntities: () => [b] });
    new BattmanTool(host).start();
    await ticks();
    expect(api().blocks).toEqual(['あ', '図枠']);
    expect(api().initial).toBe('図枠');
    expect(COMMANDS.find((c) => c.names.includes('BATTMAN'))?.id).toBe('battman');
  });
});

describe('確認（VERIFY）と同じタグの属性', () => {
  it('挿入: 確認モードの属性は、入れた値をもう一度確かめる。取り消すと挿入しない', async () => {
    const doc = new CadDocument();
    doc.blocks.set('札', {
      name: '札',
      base: { x: 0, y: 0 },
      flags: 0,
      entities: [attdef('番号', '1', '番号', ATT_VERIFY, 0), attdef('名前', '', '名前', 0, -5)],
    });
    const calls: { title: string; rows: string[] }[] = [];
    let second: string[] | null = ['12'];
    const { host } = hostFor(doc, {
      attribDialog: async (title: string, rows: { prompt: string; value: string }[]) => {
        calls.push({ title, rows: rows.map((r) => `${r.prompt}=${r.value}`) });
        return calls.length % 2 === 1 ? ['11', '山田'] : second;
      },
    });
    const t = new InsertTool(host);
    t.start();
    t.point({ x: 0, y: 0 });
    await ticks();
    expect(calls).toEqual([
      { title: '属性の値（ブロック「札」）', rows: ['番号=1', '名前='] },
      { title: '属性の値の確認（ブロック「札」）', rows: ['番号（確認）=11'] },
    ]);
    expect(values(doc)).toEqual([['番号=12', '名前=山田']]);
    second = null;
    t.point({ x: 50, y: 0 });
    await ticks();
    expect(doc.entities).toHaveLength(1);
  });

  it('属性の編集: 同じタグの属性が 2 つあれば、それぞれの属性定義のプロンプトを出す', async () => {
    const doc = new CadDocument();
    doc.blocks.set('二', { name: '二', base: { x: 0, y: 0 }, flags: 0, entities: [attdef('X', '', '上の X', 0, 0), attdef('X', '', '下の X', 0, -5)] });
    const ins = insert('二', 0);
    ins.attribs = makeAttribs(doc, ins);
    doc.entities.push(ins);
    let prompts: string[] = [];
    const { host } = hostFor(doc, {
      attribDialog: async (_t: string, rows: { prompt: string }[]) => {
        prompts = rows.map((r) => r.prompt);
        return null;
      },
    });
    await editInsertAttribs(host, ins);
    expect(prompts).toEqual(['上の X', '下の X']);
  });
});
