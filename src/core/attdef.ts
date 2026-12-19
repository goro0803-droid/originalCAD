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
