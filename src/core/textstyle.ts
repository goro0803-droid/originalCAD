/**
 * 文字スタイルから縦書きを見分けて、文字に印を付ける（DXF・DWG の読み込みで使う）
 */
import type { CadDocument } from './document.ts';
import { key } from './document.ts';
import type { Entity, VerticalKind } from './entities.ts';

/**
 * 文字スタイルの設定から縦書きの種類を決める。
 * フォント名（ファイル名・書体名）が @ で始まれば 'font'（AutoCAD の TrueType の縦書き）、
 * スタイルの「縦書き」（フラグ 4）なら 'style'（SHX フォントの縦書き）
 */
export function verticalOfStyle(flags: number, ...fonts: (string | undefined)[]): VerticalKind | undefined {
  if (fonts.some((f) => !!f && f.trim().startsWith('@'))) return 'font';
  if (flags & 4) return 'style';
  return undefined;
}

/** スタイル名 → 縦書きの種類 の表で、図面の文字（ブロックの中・属性も）に印を付ける。印を付けた数を返す */
export function markVerticalTexts(doc: CadDocument, styles: Map<string, VerticalKind>): number {
  if (!styles.size) return 0;
  let n = 0;
  const mark = (e: Entity): void => {
    if (e.type === 'text') {
      const v = styles.get(key(e.style || 'STANDARD'));
      if (v && !e.vertical) {
        e.vertical = v;
        n++;
      }
    } else if (e.type === 'insert') for (const a of e.attribs) mark(a);
  };
  for (const e of doc.entities) mark(e);
  for (const b of doc.blocks.values()) for (const e of b.entities) mark(e);
  return n;
}

/**
 * 文字を縦書き・横書きに切り替える（プロパティ欄・文字の作図で使う）。
 * 縦書きは @ 付きフォントと同じ形（文字列の向きを 90° 右に回し、全角の字を起こす）。挿入点はそのまま
 */
export function setVertical<T extends Entity>(e: T, on: boolean): T {
  if (e.type !== 'text') return e;
  if (on) {
    if (e.vertical) return e;
    return { ...e, vertical: 'font', rotation: e.rotation - Math.PI / 2 };
  }
  if (!e.vertical) return e;
  const { vertical, ...rest } = e;
  return { ...rest, rotation: vertical === 'font' ? e.rotation + Math.PI / 2 : e.rotation } as T;
}
