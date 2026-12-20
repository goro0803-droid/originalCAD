/**
 * ブロックの編集（AutoCAD の BEDIT）。
 *
 * ブロックの中の図形を、一時的な図面（ブロック編集の図面）に写して、ふつうのコマンドで直す。
 * 基点が原点（0,0）に来るように動かして開き、閉じるときに元の位置に戻してブロックの定義を置き換える。
 * レイヤー・線種・ほかのブロックは写しを持ち、編集中に足したものは閉じるときに元の図面へ足す。
 */
import { attDefsIn } from './attdef.ts';
import { CadDocument, key, type BlockDef, type Layer, type LineTypeDef } from './document.ts';
import type { Entity } from './entities.ts';
import { translate, type Vec2 } from './geometry.ts';
import { transformEntity } from './transform.ts';
import { $t } from '../i18n/index.ts';

/** 編集できないブロックなら、その理由。できるなら null */
export function blockEditError(doc: CadDocument, name: string): string | null {
  const blk = doc.getBlock(name);
  if (!blk) return $t`「${name}」という名前のブロックはありません`;
  if (blk.flags & 4 || blk.name.includes('|')) return $t`外部参照のブロックは編集できません（参照先の図面で直してください）`;
  if (blk.name.startsWith('*')) return $t`名前が * で始まるブロック（寸法・表などの見た目のブロック）は編集できません`;
  return null;
}

/** 編集できるブロックの名前（外部参照・* で始まるものを除く） */
export function editableBlockNames(doc: CadDocument): string[] {
  return [...doc.blocks.values()]
    .filter((b) => !blockEditError(doc, b.name))
    .map((b) => b.name)
    .sort((a, b) => a.localeCompare(b, 'ja'));
}

const isZero = (p: Vec2): boolean => p.x === 0 && p.y === 0;

/** ブロックの中の図形を、基点が原点に来るように写した一時的な図面を作る */
export function openBlockDoc(doc: CadDocument, name: string): CadDocument {
  const blk = doc.getBlock(name);
  if (!blk) throw new Error($t`「${name}」という名前のブロックはありません`);
  const d = new CadDocument(false);
  d.layers = new Map([...doc.layers].map(([k, v]) => [k, { ...v }]));
  d.lineTypes = new Map([...doc.lineTypes].map(([k, v]) => [k, { ...v, pattern: [...v.pattern] }]));
  // ほかのブロックの定義は、編集では置き換えるだけで書き換えないので、同じものを指してよい
  d.blocks = new Map(doc.blocks);
  d.header = { ...doc.header };
  d.currentLayer = doc.currentLayer;
  d.fileName = doc.fileName;
  d.sourceExtras = doc.sourceExtras;
  const m = translate(-blk.base.x, -blk.base.y);
  d.entities = blk.entities.map((e) => (isZero(blk.base) ? structuredClone(e) : transformEntity(e, m)));
  return d;
}

/** 図形の中に、target のブロック参照があるか（ほかのブロックの中もたどる） */
export function refersToBlock(entities: Entity[], target: string, getBlock: (name: string) => BlockDef | undefined): boolean {
  const T = key(target);
  const seen = new Set<string>();
  const walk = (list: Entity[]): boolean => {
    for (const e of list) {
      if (e.type !== 'insert') continue;
      const k = key(e.block);
      if (k === T) return true;
      if (seen.has(k)) continue;
      seen.add(k);
      const b = getBlock(e.block);
      if (b && walk(b.entities)) return true;
    }
    return false;
  };
  return walk(entities);
}

/** ブロックの編集を閉じて保存するときに、元の図面へ入れるもの */
export interface BlockEditResult {
  /** 新しいブロックの定義 */
  block: BlockDef;
  /** 編集中に足した・変えたレイヤー・線種・ほかのブロック */
  layers: Layer[];
  lineTypes: LineTypeDef[];
  blocks: BlockDef[];
  /** 属性定義が変わったか（ATTSYNC でブロック参照の属性を合わせるか聞くため） */
  attDefsChanged: boolean;
}

/** 比べるための属性定義（番号は除く） */
const attDefsKey = (b: BlockDef | undefined): string => JSON.stringify(attDefsIn(b).map(({ id: _id, ...rest }) => rest));

/**
 * ブロック編集の図面から、元の図面へ入れるものを作る。
 * ブロックの中にそのブロック自身が入っているときは、作れないのでエラーにする
 */
export function blockEditResult(outer: CadDocument, inner: CadDocument, name: string): BlockEditResult {
  const old = outer.getBlock(name);
  if (!old) throw new Error($t`「${name}」という名前のブロックはありません`);
  const m = translate(old.base.x, old.base.y);
  const entities = inner.entities
    .filter((e) => !e.paperSpace && e.type !== 'viewport')
    .map((e) => {
      const c = isZero(old.base) ? structuredClone(e) : transformEntity(e, m);
      delete c.paperSpace;
      delete c.layout;
      return c;
    });
  if (refersToBlock(entities, name, (n) => inner.getBlock(n)))
    throw new Error($t`ブロック「${old.name}」の中に、そのブロック自身は入れられません（中のブロック参照を消してください）`);
  const block: BlockDef = { ...old, entities };
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const layers = [...inner.layers.values()].filter((l) => !same(outer.getLayer(l.name), l));
  const lineTypes = [...inner.lineTypes.values()].filter((l) => !same(outer.getLineType(l.name), l));
  // ほかのブロックは、編集中に作った（B）・置き換えたものだけ（同じ定義なら同じものを指している）
  const blocks = [...inner.blocks.values()].filter((b) => key(b.name) !== key(name) && outer.getBlock(b.name) !== b);
  return { block, layers, lineTypes, blocks, attDefsChanged: attDefsKey(old) !== attDefsKey(block) };
}
