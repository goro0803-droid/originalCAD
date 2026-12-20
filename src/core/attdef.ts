/**
 * ブロックの属性（AutoCAD の ATTDEF・ATTRIB）。
 *
 * - 属性定義は、attdef の付いた文字（TextEntity）。tag がタグ、value が既定値。そのままではタグを表示する
 * - ブロックの中の属性定義は、ブロック参照を描くときには描かない。代わりにブロック参照の attribs（値の文字）を描く。
 *   ただし「一定」の属性定義は attribs を作らず、ブロックの一部として既定値を描く（AutoCAD と同じ）
 */
import type { BlockDef, CadDocument } from './document.ts';
import { ATT_CONSTANT, ATT_INVISIBLE, ATT_PRESET, newId, type Entity, type InsertEntity, type TextEntity } from './entities.ts';
import { insertMatrix } from './geometry.ts';
import { inheritFromInsert } from './edit.ts';
import { transformEntity } from './transform.ts';
import { $t } from '../i18n/index.ts';

export type AttDefEntity = TextEntity & { attdef: NonNullable<TextEntity['attdef']> };

/** 属性定義の画面で決めるもの */
export interface AttDefForm {
  tag: string;
  prompt: string;
  /** 既定値 */
  value: string;
  flags: number;
  height: number;
}

export interface AttDefDialogResult extends AttDefForm {
  /** 前の属性定義の下に並べる（挿入点を聞かない） */
  alignBelow: boolean;
}

/** 属性の値を入れる画面の 1 行 */
export interface AttribRow {
  tag: string;
  /** 聞くときの文（プロンプト。なければタグ） */
  prompt: string;
  value: string;
}

export const isAttDef = (e: Entity): e is AttDefEntity => e.type === 'text' && !!e.attdef;

/** 一定（値を聞かず、ブロックの一部として描く）の属性定義か */
export const isConstantAttDef = (e: Entity): boolean => isAttDef(e) && (e.attdef.flags & ATT_CONSTANT) !== 0;

/** 一定の属性定義を、ふつうの文字（既定値）にする */
function constantText(e: AttDefEntity): TextEntity {
  const { attdef, tag: _tag, ...rest } = e;
  const t: TextEntity = { ...rest };
  if (attdef.flags & ATT_INVISIBLE) t.invisible = true;
  return t;
}

/**
 * ブロック参照として描く・書き出すときの、ブロックの中の図形。
 * 一定でない属性定義は除き（値はブロック参照の attribs にある）、一定の属性定義は既定値の文字にする
 */
export function blockEntities(blk: BlockDef): Entity[] {
  if (!blk.entities.some(isAttDef)) return blk.entities;
  const out: Entity[] = [];
  for (const e of blk.entities) {
    if (!isAttDef(e)) out.push(e);
    else if (e.attdef.flags & ATT_CONSTANT) out.push(constantText(e));
  }
  return out;
}

/** ブロックの、値を持つ（一定でない）属性定義（ブロックの中の順） */
export function attDefsIn(blk: BlockDef | undefined): AttDefEntity[] {
  if (!blk) return [];
  return blk.entities.filter((e): e is AttDefEntity => isAttDef(e) && !(e.attdef.flags & ATT_CONSTANT));
}

export const attDefsOf = (doc: CadDocument, block: string): AttDefEntity[] => attDefsIn(doc.getBlock(block));

/** 挿入のときに値を聞く属性定義（プリセットは聞かずに既定値を使う） */
export const askedAttDefs = (defs: AttDefEntity[]): AttDefEntity[] => defs.filter((d) => !(d.attdef.flags & ATT_PRESET));

/** 属性定義の、値を聞くときの文（プロンプトが空ならタグ） */
export const promptOf = (d: AttDefEntity): string => d.attdef.prompt || d.tag || '';

/** 属性の値の決め方: タグ → 値の地図か、属性定義ごとに値を返す関数（undefined なら既定値） */
export type AttribValues = ReadonlyMap<string, string> | ((d: AttDefEntity) => string | undefined);

/**
 * ブロック参照の属性（attribs）を作る。values で決まらない属性は既定値。
 * 位置・向き・大きさはブロック参照に合わせ、レイヤー 0・ByBlock はブロック参照のものにする（配列複写は最初の 1 つの所だけ）
 */
export function makeAttribs(
  doc: CadDocument,
  ins: InsertEntity,
  values: AttribValues = new Map(),
  blk: BlockDef | undefined = doc.getBlock(ins.block),
): TextEntity[] {
  if (!blk) return [];
  const m = insertMatrix(ins.p, ins.sx, ins.sy, ins.rotation, blk.base);
  return attDefsIn(blk).map((d) => {
    const t = inheritFromInsert(transformEntity(d, m), ins) as TextEntity;
    delete t.attdef;
    t.id = newId();
    t.tag = d.tag ?? '';
    t.value = (typeof values === 'function' ? values(d) : values.get(d.tag ?? '')) ?? d.value;
    if (d.attdef.flags & ATT_INVISIBLE) t.invisible = true;
    else delete t.invisible;
    return t;
  });
}

/** 属性の値を変えたブロック参照（values は attribs と同じ順の新しい値） */
export function setAttribValues(ins: InsertEntity, values: string[]): InsertEntity {
  return { ...ins, attribs: ins.attribs.map((a, i) => (i < values.length ? { ...a, value: values[i] } : a)) };
}

/**
 * ATTSYNC: ブロック参照の属性を、今のブロックの属性定義に合わせて作り直す。
 * 値は同じタグの属性のものを残し（同じタグが 2 つあれば前から順に）、新しい属性定義は既定値、
 * 属性定義のなくなった属性は消す。位置・高さ・向き・見えるかどうかは属性定義に合わせる（AutoCAD と同じ）
 */
export function syncAttribs(doc: CadDocument, ins: InsertEntity, blk: BlockDef | undefined = doc.getBlock(ins.block)): TextEntity[] {
  if (!blk) return ins.attribs;
  const left = [...ins.attribs];
  const take = (tag: string): TextEntity | undefined => {
    const i = left.findIndex((a) => (a.tag ?? '') === tag);
    return i < 0 ? undefined : left.splice(i, 1)[0];
  };
  const old = new Map<AttDefEntity, TextEntity | undefined>();
  for (const d of attDefsIn(blk)) old.set(d, take(d.tag ?? ''));
  const made = makeAttribs(doc, ins, (d) => old.get(d)?.value, blk);
  // 残した属性は、もとの番号のまま（選択や元に戻すで追いやすいように）
  const defs = attDefsIn(blk);
  return made.map((a, i) => {
    const prev = old.get(defs[i]);
    return prev ? { ...a, id: prev.id } : a;
  });
}

/** ATTSYNC で変わるもの */
export interface AttSyncChange {
  /** 図面（モデル・レイアウト）のブロック参照の、前と後 */
  pairs: [Entity, Entity][];
  /** ブロック参照を中に持つほかのブロックの、新しい定義 */
  blocks: BlockDef[];
  /** 合わせたブロック参照の数 */
  count: number;
}

/**
 * 名前のブロックのブロック参照を、すべて属性定義に合わせる（外部参照の中のブロックは対象外）。
 * renames があれば、合わせる前に属性のタグを付け替える（BATTMAN でタグを変えたとき、値を引き継ぐため）
 */
export function attSyncChanges(doc: CadDocument, name: string, renames?: ReadonlyMap<string, string>): AttSyncChange {
  const blk = doc.getBlock(name);
  const out: AttSyncChange = { pairs: [], blocks: [], count: 0 };
  if (!blk) return out;
  const target = blk.name.toUpperCase();
  const isTarget = (e: Entity): e is InsertEntity => e.type === 'insert' && e.block.toUpperCase() === target;
  const rename = (e: InsertEntity): InsertEntity =>
    renames?.size ? { ...e, attribs: e.attribs.map((a) => (renames.has(a.tag ?? '') ? { ...a, tag: renames.get(a.tag ?? '') } : a)) } : e;
  const sync = (e: InsertEntity): InsertEntity => {
    out.count++;
    return { ...e, attribs: syncAttribs(doc, rename(e), blk) };
  };
  for (const e of doc.entities) if (isTarget(e)) out.pairs.push([e, sync(e)]);
  for (const b of doc.blocks.values()) {
    // 外部参照のブロック（とその中の名前「参照名|…」）は、参照先のファイルのものなので変えない
    if (b.flags & 4 || b.name.includes('|') || !b.entities.some(isTarget)) continue;
    out.blocks.push({ ...b, entities: b.entities.map((e) => (isTarget(e) ? sync(e) : e)) });
  }
  return out;
}

/** 属性定義のあるブロック、または属性付きのブロック参照があるブロックの名前（ATTSYNC で選べるもの） */
export function attSyncBlockNames(doc: CadDocument): string[] {
  const names = new Set<string>();
  for (const b of doc.blocks.values()) if (!(b.flags & 4) && !b.name.includes('|') && !b.name.startsWith('*') && attDefsIn(b).length) names.add(b.name);
  const withAttribs = (list: Entity[]): void => {
    for (const e of list) if (e.type === 'insert' && e.attribs.length) {
      const b = doc.getBlock(e.block);
      if (b && !(b.flags & 4) && !b.name.includes('|')) names.add(b.name);
    }
  };
  withAttribs(doc.entities);
  for (const b of doc.blocks.values()) withAttribs(b.entities);
  return [...names].sort((a, b) => a.localeCompare(b, 'ja'));
}

// ---------------------------------------------------------------------------
// ブロック属性管理（AutoCAD の BATTMAN）
// ---------------------------------------------------------------------------

/** BATTMAN の 1 行（属性定義 1 つ。id はブロックの中の属性定義の ID） */
export interface BattmanRow {
  id: number;
  tag: string;
  prompt: string;
  /** 既定値 */
  value: string;
  flags: number;
}

/** 属性定義のあるブロックの名前（一定のものだけのブロックも含む。外部参照・名前のないブロックは除く） */
export function battmanBlockNames(doc: CadDocument): string[] {
  const out: string[] = [];
  for (const b of doc.blocks.values())
    if (!(b.flags & 4) && !b.name.includes('|') && !b.name.startsWith('*') && b.entities.some(isAttDef)) out.push(b.name);
  return out.sort((a, b) => a.localeCompare(b, 'ja'));
}

/** ブロックの属性定義すべて（一定のものも。ブロックの中の順） */
export function battmanRows(blk: BlockDef): BattmanRow[] {
  return blk.entities
    .filter(isAttDef)
    .map((d) => ({ id: d.id, tag: d.tag ?? '', prompt: d.attdef.prompt, value: d.value, flags: d.attdef.flags }));
}

/** 行の内容のまちがい（なければ null）: タグが空・空白を含む・同じタグ（大文字小文字は区別しない） */
export function battmanCheck(rows: BattmanRow[]): string | null {
  const seen = new Set<string>();
  for (const r of rows) {
    const t = r.tag.trim();
    if (!t) return $t`タグが空の属性定義があります`;
    if (/\s/.test(t)) return $t`タグ「${t}」に空白があります（タグには空白を使えません）`;
    const k = t.toUpperCase();
    if (seen.has(k)) return $t`タグ「${t}」が 2 つあります`;
    seen.add(k);
  }
  return null;
}

/**
 * 行の並び・内容で、新しいブロック定義を作る。属性定義の場所（ブロックの中の順番の枠）に、行の順で入れ直し、
 * 行にない属性定義は消す。renames は、値を持つ属性定義のタグの付け替え（古い → 新しい）
 */
export function battmanApply(blk: BlockDef, rows: BattmanRow[]): { blk: BlockDef; renames: Map<string, string> } {
  const byId = new Map(blk.entities.filter(isAttDef).map((d) => [d.id, d]));
  const renames = new Map<string, string>();
  const next: AttDefEntity[] = [];
  for (const r of rows) {
    const d = byId.get(r.id);
    if (!d) continue;
    const tag = r.tag.trim();
    const valued = (f: number): boolean => !(f & ATT_CONSTANT);
    if (valued(d.attdef.flags) && valued(r.flags) && (d.tag ?? '') !== tag) renames.set(d.tag ?? '', tag);
    next.push({ ...d, tag, value: r.value, attdef: { ...d.attdef, prompt: r.prompt, flags: r.flags } });
  }
  const entities: Entity[] = [];
  let k = 0;
  for (const e of blk.entities) {
    if (!isAttDef(e)) entities.push(e);
    else if (k < next.length) entities.push(next[k++]);
  }
  return { blk: { ...blk, entities }, renames };
}
