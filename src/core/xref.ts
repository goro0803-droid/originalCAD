/**
 * 外部参照（XREF）。別の図面ファイルを、ブロックのように図面の中に表示する。
 *
 * AutoCAD と同じく、外部参照はブロック定義（flags に 4。オーバーレイは 8 も）で、
 * 参照先の図面の中身（モデル空間の図形）を読み込んでブロックの中に入れる。
 * 参照先のレイヤー・ブロックは「参照名|元の名前」という名前で図面に足す（参照に依存するもの）。
 * ここではファイルを読まない（読み込みは io/xref.ts）。
 */
import { key, type BlockDef, type CadDocument, type Layer } from './document.ts';
import type { Entity } from './entities.ts';
import { $t } from '../i18n/index.ts';

/** 外部参照の状態 */
export type XrefStatus = 'pending' | 'loaded' | 'unloaded' | 'notfound' | 'error';

export interface XrefInfo {
  /** 保存されている参照先の場所（フルパス・相対パス・ファイル名） */
  path: string;
  /** オーバーレイ（この図面を参照した先では表示しない） */
  overlay: boolean;
  status: XrefStatus;
  /** 実際に読み込んだ場所 */
  foundAt?: string;
  /** 読めなかった理由など */
  message?: string;
}

export const XREF_STATUS_LABEL: Record<XrefStatus, string> = {
  pending: $t`未読み込み`,
  loaded: $t`読み込み済み`,
  unloaded: $t`アンロード`,
  notfound: $t`見つからない`,
  error: $t`読めない`,
};

/** 図面を変える窓口（履歴の Editor か、図面を直接変えるもの） */
export interface DocChanger {
  setBlock(name: string, after: BlockDef | null): void;
  setLayer(name: string, after: Layer | null): void;
  replace(pairs: [Entity, Entity][]): void;
}

/** 図面を直接変える（開いたときの読み込みなど、元に戻す必要のないとき） */
export function directChanger(doc: CadDocument): DocChanger {
  return {
    setBlock: (name, after) => {
      doc.blocks.delete(key(name));
      if (after) doc.blocks.set(key(after.name), after);
    },
    setLayer: (name, after) => {
      doc.layers.delete(key(name));
      if (after) doc.layers.set(key(after.name), after);
    },
    replace: (pairs) => {
      const m = new Map(pairs);
      doc.entities = doc.entities.map((e) => m.get(e) ?? e);
    },
  };
}

export const isXrefBlock = (b: BlockDef | undefined): boolean => !!b && (b.flags & 4) !== 0;

/** 外部参照に依存する名前か（「参照名|名前」） */
export const isDependentName = (name: string): boolean => name.includes('|');

/** 図面の外部参照に依存するレイヤー・ブロックか（「参照名|名前」で、参照名が外部参照） */
export function isXrefDependent(doc: CadDocument, name: string): boolean {
  const i = name.indexOf('|');
  return i > 0 && isXrefBlock(doc.getBlock(name.slice(0, i)));
}

/** 図面の外部参照（入れ子で読み込んだものは除く） */
export function xrefBlocks(doc: CadDocument): BlockDef[] {
  return [...doc.blocks.values()].filter((b) => isXrefBlock(b) && !isDependentName(b.name));
}

/** 外部参照の情報（ファイルから読んだのに情報がないときは、場所の分からない参照として作る） */
export function xrefInfoOf(b: BlockDef): XrefInfo {
  return b.xref ?? { path: '', overlay: (b.flags & 8) !== 0, status: 'pending' };
}

/** 図面の中で、そのブロックを参照している図形（モデル空間・ほかのブロックの中） */
export function countReferences(doc: CadDocument, name: string): number {
  const k = key(name);
  let n = 0;
  const visit = (list: Entity[]) => {
    for (const e of list) if (e.type === 'insert' && key(e.block) === k) n++;
  };
  visit(doc.entities);
  for (const b of doc.blocks.values()) if (!isDependentName(b.name)) visit(b.entities);
  return n;
}

/** ファイル名から、外部参照の名前（ブロック名）を作る。同じ名前があれば番号を付ける */
export function xrefNameFor(doc: CadDocument, fileName: string): string {
  const base =
    fileName
      .split(/[\\/]/)
      .pop()!
      .replace(/\.[^.]*$/, '')
      .replace(/[|<>/\\":;?*=`,]/g, '_')
      .trim() || 'XREF';
  let name = base;
  for (let i = 2; doc.getBlock(name); i++) name = `${base}_${i}`;
  return name;
}

/** 外部参照のブロック定義を作る（中身は空） */
export function newXrefBlock(name: string, path: string, overlay = false): BlockDef {
  return { name, base: { x: 0, y: 0 }, flags: overlay ? 12 : 4, entities: [], xref: { path, overlay, status: 'pending' } };
}

const prefixed = (prefix: string, name: string): string => `${prefix}|${name}`;

/** 参照に依存するレイヤー・ブロックの名前の一覧 */
function dependents(doc: CadDocument, prefix: string): { layers: string[]; blocks: string[] } {
  const p = key(prefix) + '|';
  return {
    layers: [...doc.layers.values()].filter((l) => key(l.name).startsWith(p)).map((l) => l.name),
    blocks: [...doc.blocks.values()].filter((b) => key(b.name).startsWith(p)).map((b) => b.name),
  };
}

/** 参照先の図形の名前（レイヤー・ブロック）を付け替える */
function renameEntity(e: Entity, layer: (n: string) => string, block: (n: string) => string): Entity {
  const c = { ...e, layer: layer(e.layer) } as Entity;
  if (c.type === 'insert') {
    c.block = block(c.block);
    c.attribs = c.attribs.map((a) => ({ ...a, layer: layer(a.layer) }));
  } else if (c.type === 'dimension') c.block = block(c.block);
  return c;
}

/**
 * 読み込んだ参照先の図面を、外部参照のブロックの中身にする。
 * すでにある依存のレイヤーは、この図面での設定（表示・色など）を残す（AutoCAD の VISRETAIN と同じ）
 */
export function mergeXref(doc: CadDocument, ch: DocChanger, blk: BlockDef, src: CadDocument, foundAt: string): BlockDef {
  const prefix = blk.name;
  const layerName = (n: string): string => (key(n) === '0' || !n ? n || '0' : prefixed(prefix, n));
  const blockName = (n: string): string => prefixed(prefix, n);
  // 古い中身のブロックは消す（レイヤーは残す）
  for (const b of dependents(doc, prefix).blocks) ch.setBlock(b, null);
  for (const l of src.layers.values()) {
    if (key(l.name) === '0') continue;
    const name = prefixed(prefix, l.name);
    if (!doc.getLayer(name)) ch.setLayer(name, { ...l, name });
  }
  for (const lt of src.lineTypes.values()) if (!doc.getLineType(lt.name)) doc.lineTypes.set(key(lt.name), { ...lt });
  for (const b of src.blocks.values()) {
    const name = blockName(b.name);
    // 入れ子の外部参照（読み込み済みならその中身）は、ふつうのブロックとして持つ
    const { xref: _x, ...rest } = b;
    ch.setBlock(name, {
      ...rest,
      name,
      flags: b.flags & ~(4 | 8),
      entities: b.entities.map((e) => renameEntity(e, layerName, blockName)),
    });
  }
  const info = xrefInfoOf(blk);
  const out: BlockDef = {
    ...blk,
    entities: src.entities.filter((e) => !e.paperSpace).map((e) => renameEntity(e, layerName, blockName)),
    xref: { ...info, status: 'loaded', foundAt, message: undefined },
  };
  ch.setBlock(blk.name, out);
  return out;
}

/** 外部参照の中身を外し、状態だけ変える（アンロード・見つからないとき） */
export function clearXref(doc: CadDocument, ch: DocChanger, blk: BlockDef, status: XrefStatus, message?: string): BlockDef {
  for (const b of dependents(doc, blk.name).blocks) ch.setBlock(b, null);
  const out: BlockDef = { ...blk, entities: [], xref: { ...xrefInfoOf(blk), status, message, foundAt: status === 'unloaded' ? xrefInfoOf(blk).foundAt : undefined } };
  ch.setBlock(blk.name, out);
  return out;
}

/** 参照先の場所を変える */
export function setXrefPath(ch: DocChanger, blk: BlockDef, path: string): BlockDef {
  const out: BlockDef = { ...blk, xref: { ...xrefInfoOf(blk), path } };
  ch.setBlock(blk.name, out);
  return out;
}

/**
 * 外部参照を解除する: 参照している図形・ブロック定義・依存のレイヤーとブロックを消す
 * （依存のレイヤーは、ほかの図形が使っていなければ消す）
 */
export function detachXref(doc: CadDocument, ch: DocChanger & { remove(...e: Entity[]): void }, blk: BlockDef): number {
  const k = key(blk.name);
  const refs = doc.entities.filter((e) => e.type === 'insert' && key(e.block) === k);
  ch.remove(...refs);
  const dep = dependents(doc, blk.name);
  for (const b of dep.blocks) ch.setBlock(b, null);
  const used = new Set(doc.entities.map((e) => key(e.layer)));
  for (const l of dep.layers) if (!used.has(key(l))) ch.setLayer(l, null);
  ch.setBlock(blk.name, null);
  return refs.length;
}

/**
 * 外部参照をバインドする（図面に取り込んで、ふつうのブロックにする）。
 * 依存のレイヤー・ブロックの名前は「参照名$0$名前」に変える（AutoCAD のバインドと同じ）
 */
export function bindXref(doc: CadDocument, ch: DocChanger, blk: BlockDef): BlockDef {
  const prefix = blk.name;
  const p = key(prefix) + '|';
  const bound = (n: string): string => {
    if (!key(n).startsWith(p)) return n;
    const rest = n.slice(prefix.length + 1);
    let name = `${prefix}$0$${rest}`;
    for (let i = 1; doc.getLayer(name) || doc.getBlock(name); i++) name = `${prefix}$${i}$${rest}`;
    return name;
  };
  const layerMap = new Map<string, string>();
  const blockMap = new Map<string, string>();
  const dep = dependents(doc, prefix);
  for (const l of dep.layers) layerMap.set(key(l), bound(l));
  for (const b of dep.blocks) blockMap.set(key(b), bound(b));
  const L = (n: string) => layerMap.get(key(n)) ?? n;
  const B = (n: string) => blockMap.get(key(n)) ?? n;
  for (const l of dep.layers) {
    const cur = doc.getLayer(l)!;
    ch.setLayer(l, null);
    ch.setLayer(L(l), { ...cur, name: L(l) });
  }
  for (const b of dep.blocks) {
    const cur = doc.getBlock(b)!;
    ch.setBlock(b, null);
    ch.setBlock(B(b), { ...cur, name: B(b), entities: cur.entities.map((e) => renameEntity(e, L, B)) });
  }
  // モデル空間の図形が依存のレイヤーにあれば、それも付け替える
  const pairs: [Entity, Entity][] = [];
  for (const e of doc.entities) if (layerMap.has(key(e.layer))) pairs.push([e, renameEntity(e, L, B)]);
  ch.replace(pairs);
  const { xref: _x, ...rest } = blk;
  const out: BlockDef = { ...rest, flags: blk.flags & ~(4 | 8), entities: blk.entities.map((e) => renameEntity(e, L, B)) };
  ch.setBlock(blk.name, out);
  return out;
}

/**
 * 保存用に、すべての外部参照をバインドした図面を作る（元の図面は変えない）。
 * 読み込めていない外部参照は、中身のないブロックになる
 */
export function bindAllForSave(doc: CadDocument): CadDocument {
  const xs = xrefBlocks(doc);
  if (!xs.length) return doc;
  const copy = Object.assign(Object.create(Object.getPrototypeOf(doc)) as CadDocument, doc);
  copy.layers = new Map(doc.layers);
  copy.blocks = new Map(doc.blocks);
  copy.entities = [...doc.entities];
  const ch = directChanger(copy);
  for (const b of xs) bindXref(copy, ch, copy.getBlock(b.name)!);
  return copy;
}
