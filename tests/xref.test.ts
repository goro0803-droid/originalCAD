import { describe, expect, it } from 'vitest';
import { CadDocument, key } from '../src/core/document.ts';
import { explodeEntity } from '../src/core/edit.ts';
import { baseProps, type Entity, type InsertEntity } from '../src/core/entities.ts';
import { History } from '../src/core/history.ts';
import { bindAllForSave, bindXref, countReferences, detachXref, newXrefBlock, xrefBlocks, xrefInfoOf } from '../src/core/xref.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';
import { resolveXrefs, xrefCandidates, type ReadBytes } from '../src/io/xref.ts';

const line = (x1: number, y1: number, x2: number, y2: number, layer = '0'): Entity => ({
  ...baseProps(),
  layer,
  type: 'line',
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const insert = (block: string, x = 0, y = 0): InsertEntity => ({
  ...baseProps(),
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
const dxf = (doc: CadDocument): Uint8Array => writeDxfR12(doc, { encoding: 'shift_jis' });
const read = (bytes: Uint8Array): CadDocument => readDxf(new TextDecoder('shift_jis').decode(bytes)).doc;

/** 参照先の図面: レイヤー「壁」の線と、ブロック「柱」の参照 */
function partDoc(): CadDocument {
  const d = new CadDocument();
  d.ensureLayer('壁', 3);
  d.entities.push(line(0, 0, 100, 0, '壁'));
  d.blocks.set('柱', { name: '柱', base: { x: 0, y: 0 }, flags: 0, entities: [line(0, 0, 5, 5, '壁')] });
  d.entities.push(insert('柱', 50, 0));
  return d;
}

/** 外部参照「PART」を 1 つ持つ図面 */
function hostDoc(path: string): CadDocument {
  const d = new CadDocument();
  d.blocks.set('PART', newXrefBlock('PART', path));
  d.entities.push(insert('PART', 10, 20));
  return d;
}

const files = (m: Record<string, Uint8Array>): ReadBytes => async (p) => m[p.toLowerCase()] ?? null;

describe('参照先を探す場所', () => {
  it('保存されている場所 → 相対 → 図面と同じフォルダー', () => {
    expect(xrefCandidates('C:\\a\\part.dxf', 'D:\\b\\host.dxf')).toEqual(['C:\\a\\part.dxf', 'D:\\b\\part.dxf']);
    expect(xrefCandidates('..\\x\\p.dxf', 'D:\\b\\c\\host.dxf')).toEqual(['D:\\b\\x\\p.dxf', 'D:\\b\\c\\p.dxf']);
    expect(xrefCandidates('p.dxf', null)).toEqual([]);
  });
});

describe('外部参照の読み込み', () => {
  it('見つかった参照先の図形・レイヤー・ブロックを「参照名|名前」で入れる', async () => {
    const host = hostDoc('C:\\a\\part.dxf');
    const r = await resolveXrefs(host, 'D:\\b\\host.dxf', files({ 'd:\\b\\part.dxf': dxf(partDoc()) }));
    expect(r[0].ok).toBe(true);
    const blk = host.getBlock('PART')!;
    expect(xrefInfoOf(blk)).toMatchObject({ status: 'loaded', foundAt: 'D:\\b\\part.dxf' });
    expect(blk.entities).toHaveLength(2);
    expect(host.getLayer('PART|壁')?.color).toBe(3);
    const ins = blk.entities.find((e) => e.type === 'insert') as InsertEntity;
    expect(ins.block).toBe('PART|柱');
    expect(host.getBlock('PART|柱')!.entities[0].layer).toBe('PART|壁');
  });

  it('見つからないときは「見つからない」、循環参照は読まない', async () => {
    const host = hostDoc('C:\\a\\none.dxf');
    const r = await resolveXrefs(host, 'D:\\b\\host.dxf', files({}));
    expect(r[0].ok).toBe(false);
    expect(xrefInfoOf(host.getBlock('PART')!).status).toBe('notfound');

    // A → B → A
    const a = hostDoc('D:\\b\\b.dxf');
    const b = hostDoc('D:\\b\\a.dxf');
    b.entities.push(line(0, 0, 1, 1));
    const ra = await resolveXrefs(a, 'D:\\b\\a.dxf', files({ 'd:\\b\\b.dxf': dxf(b) }), { chain: ['d:\\b\\a.dxf'] });
    expect(ra[0].ok).toBe(true);
    // B の中の A の参照は循環なので中身なし
    expect(a.getBlock('PART|PART')?.entities ?? []).toHaveLength(0);
  });

  it('入れ子の外部参照も読み、オーバーレイは入れ子では読まない', async () => {
    const mid = hostDoc('D:\\b\\part.dxf');
    mid.blocks.set('OV', newXrefBlock('OV', 'D:\\b\\part.dxf', true));
    const host = hostDoc('D:\\b\\mid.dxf');
    const fs = files({ 'd:\\b\\mid.dxf': dxf(mid), 'd:\\b\\part.dxf': dxf(partDoc()) });
    await resolveXrefs(host, 'D:\\b\\host.dxf', fs);
    expect(host.getBlock('PART|PART')!.entities).toHaveLength(2);
    expect(host.getBlock('PART|OV')!.entities).toHaveLength(0);
  });
});

describe('保存・バインド・解除', () => {
  it('DXF には参照先の場所だけを書き、読み直すと外部参照になる', async () => {
    const host = hostDoc('C:\\a\\part.dxf');
    await resolveXrefs(host, 'C:\\a\\host.dxf', files({ 'c:\\a\\part.dxf': dxf(partDoc()) }));
    const text = new TextDecoder('shift_jis').decode(dxf(host));
    expect(text).not.toContain('PART|');
    const back = read(dxf(host));
    const blk = back.getBlock('PART')!;
    expect(blk.flags & 4).toBe(4);
    expect(xrefInfoOf(blk)).toMatchObject({ path: 'C:\\a\\part.dxf', status: 'pending', overlay: false });
    expect(countReferences(back, 'PART')).toBe(1);
  });

  it('バインドすると「参照名$0$名前」のふつうのブロックになり、元に戻せる', async () => {
    const host = hostDoc('C:\\a\\part.dxf');
    await resolveXrefs(host, 'C:\\a\\host.dxf', files({ 'c:\\a\\part.dxf': dxf(partDoc()) }));
    const h = new History(host);
    h.run('bind', (ed) => bindXref(host, ed, host.getBlock('PART')!));
    const blk = host.getBlock('PART')!;
    expect(blk.flags & 4).toBe(0);
    expect(blk.xref).toBeUndefined();
    expect(host.getLayer('PART$0$壁')).toBeTruthy();
    expect(host.getLayer('PART|壁')).toBeUndefined();
    expect((blk.entities.find((e) => e.type === 'insert') as InsertEntity).block).toBe('PART$0$柱');
    h.undo();
    expect(host.getBlock('PART')!.flags & 4).toBe(4);
    expect(host.getLayer('PART|壁')).toBeTruthy();
    expect(host.getBlock('PART$0$柱')).toBeUndefined();
  });

  it('保存用のバインドは元の図面を変えない。外部参照は分解できない', async () => {
    const host = hostDoc('C:\\a\\part.dxf');
    await resolveXrefs(host, 'C:\\a\\host.dxf', files({ 'c:\\a\\part.dxf': dxf(partDoc()) }));
    const bound = bindAllForSave(host);
    expect(xrefBlocks(bound)).toHaveLength(0);
    expect(xrefBlocks(host)).toHaveLength(1);
    const back = read(dxf(bound));
    expect(back.getBlock('PART')!.entities).toHaveLength(2);
    expect(typeof explodeEntity(host.entities[0], host)).toBe('string');
  });

  it('解除すると参照・定義・依存のレイヤーが消え、元に戻すと戻る', async () => {
    const host = hostDoc('C:\\a\\part.dxf');
    await resolveXrefs(host, 'C:\\a\\host.dxf', files({ 'c:\\a\\part.dxf': dxf(partDoc()) }));
    const h = new History(host);
    h.run('detach', (ed) => detachXref(host, ed, host.getBlock('PART')!));
    expect(host.entities).toHaveLength(0);
    expect(host.getBlock('PART')).toBeUndefined();
    expect(host.blocks.has(key('PART|柱'))).toBe(false);
    expect(host.getLayer('PART|壁')).toBeUndefined();
    h.undo();
    expect(host.entities).toHaveLength(1);
    expect(host.getBlock('PART')!.entities).toHaveLength(2);
    expect(host.getLayer('PART|壁')).toBeTruthy();
  });
});
