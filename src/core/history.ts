/**
 * 元に戻す（Undo）／やり直し（Redo）。
 * 図形の追加・削除・置き換えとレイヤー変更を「操作」として記録する。
 */
import type { BlockDef, CadDocument, Layer, LineTypeDef } from './document.ts';
import { key } from './document.ts';
import type { Entity } from './entities.ts';
import type { LayoutDef } from './layout.ts';

type Op =
  | { t: 'add'; items: Entity[] }
  | { t: 'remove'; items: { e: Entity; index: number }[] }
  | { t: 'replace'; pairs: [Entity, Entity][] }
  | { t: 'layer'; name: string; before: Layer | null; after: Layer | null }
  | { t: 'ltype'; name: string; before: LineTypeDef | null; after: LineTypeDef | null }
  | { t: 'block'; name: string; before: BlockDef | null; after: BlockDef | null }
  | { t: 'layouts'; before: LayoutDef[]; after: LayoutDef[] }
  | { t: 'ltscale'; before: number; after: number };

const cloneLayouts = (l: LayoutDef[]): LayoutDef[] => l.map((x) => ({ ...x }));

/** 1回の操作の中で図面を変更するための窓口 */
export class Editor {
  ops: Op[] = [];
  private doc: CadDocument;
  constructor(doc: CadDocument) {
    this.doc = doc;
  }

  add(...items: Entity[]): void {
    if (!items.length) return;
    this.doc.entities.push(...items);
    this.ops.push({ t: 'add', items });
  }

  remove(...items: Entity[]): void {
    const set = new Set(items);
    const removed: { e: Entity; index: number }[] = [];
    const keep: Entity[] = [];
    this.doc.entities.forEach((e, index) => {
      if (set.has(e)) removed.push({ e, index });
      else keep.push(e);
    });
    if (!removed.length) return;
    this.doc.entities = keep;
    this.ops.push({ t: 'remove', items: removed });
  }

  replace(pairs: [before: Entity, after: Entity][]): void {
    if (!pairs.length) return;
    applyReplace(this.doc, new Map(pairs));
    this.ops.push({ t: 'replace', pairs });
  }

  /** レイヤーの追加・変更（after=null で削除） */
  setLayer(name: string, after: Layer | null): void {
    const cur = this.doc.layers.get(key(name));
    const before = cur ? { ...cur } : null;
    if (after) this.doc.layers.set(key(after.name), { ...after });
    else this.doc.layers.delete(key(name));
    this.ops.push({ t: 'layer', name, before, after: after ? { ...after } : null });
  }

  /** 線種の追加・変更（after=null で削除）。標準の線種を図面に読み込むときに使う */
  setLineType(name: string, after: LineTypeDef | null): void {
    const cur = this.doc.lineTypes.get(key(name));
    const before = cur ? { ...cur, pattern: [...cur.pattern] } : null;
    if (after) this.doc.lineTypes.set(key(after.name), { ...after, pattern: [...after.pattern] });
    else this.doc.lineTypes.delete(key(name));
    this.ops.push({ t: 'ltype', name, before, after: after ? { ...after, pattern: [...after.pattern] } : null });
  }

  /** ブロック定義の追加・変更（after=null で削除）。外部参照の読み込み・バインドなどで使う */
  setBlock(name: string, after: BlockDef | null): void {
    const before = this.doc.blocks.get(key(name)) ?? null;
    this.doc.blocks.delete(key(name));
    if (after) this.doc.blocks.set(key(after.name), after);
    this.ops.push({ t: 'block', name, before, after });
  }

  /** 線種の尺度（LTSCALE）を変える */
  setLtScale(after: number): void {
    const before = this.doc.header.ltScale;
    this.doc.header.ltScale = after;
    this.ops.push({ t: 'ltscale', before, after });
  }

  /** レイアウトの一覧（名前・用紙・順）を変える */
  setLayouts(after: LayoutDef[]): void {
    const before = cloneLayouts(this.doc.layouts);
    this.doc.layouts = cloneLayouts(after);
    this.ops.push({ t: 'layouts', before, after: cloneLayouts(after) });
  }
}

function applyReplace(doc: CadDocument, map: Map<Entity, Entity>): void {
  const arr = doc.entities;
  for (let i = 0; i < arr.length; i++) {
    const r = map.get(arr[i]);
    if (r) arr[i] = r;
  }
}

function revert(doc: CadDocument, op: Op): void {
  switch (op.t) {
    case 'add': {
      const set = new Set(op.items);
      doc.entities = doc.entities.filter((e) => !set.has(e));
      break;
    }
    case 'remove':
      for (const { e, index } of op.items) doc.entities.splice(index, 0, e);
      break;
    case 'replace':
      applyReplace(doc, new Map(op.pairs.map(([b, a]) => [a, b])));
      break;
    case 'layer':
      if (op.after) doc.layers.delete(key(op.after.name));
      if (op.before) doc.layers.set(key(op.before.name), { ...op.before });
      break;
    case 'ltype':
      if (op.after) doc.lineTypes.delete(key(op.after.name));
      if (op.before) doc.lineTypes.set(key(op.before.name), { ...op.before });
      break;
    case 'block':
      if (op.after) doc.blocks.delete(key(op.after.name));
      if (op.before) doc.blocks.set(key(op.before.name), op.before);
      break;
    case 'layouts':
      doc.layouts = cloneLayouts(op.before);
      break;
    case 'ltscale':
      doc.header.ltScale = op.before;
      break;
  }
}

function reapply(doc: CadDocument, op: Op): void {
  switch (op.t) {
    case 'add':
      doc.entities.push(...op.items);
      break;
    case 'remove': {
      const set = new Set(op.items.map((i) => i.e));
      doc.entities = doc.entities.filter((e) => !set.has(e));
      break;
    }
    case 'replace':
      applyReplace(doc, new Map(op.pairs));
      break;
    case 'layer':
      if (op.before) doc.layers.delete(key(op.before.name));
      if (op.after) doc.layers.set(key(op.after.name), { ...op.after });
      break;
    case 'ltype':
      if (op.before) doc.lineTypes.delete(key(op.before.name));
      if (op.after) doc.lineTypes.set(key(op.after.name), { ...op.after });
      break;
    case 'block':
      if (op.before) doc.blocks.delete(key(op.before.name));
      if (op.after) doc.blocks.set(key(op.after.name), op.after);
      break;
    case 'layouts':
      doc.layouts = cloneLayouts(op.after);
      break;
    case 'ltscale':
      doc.header.ltScale = op.after;
      break;
  }
}

interface Change {
  label: string;
  ops: Op[];
}

export class History {
  private undoStack: Change[] = [];
  private redoStack: Change[] = [];
  /** 変更があったときに呼ばれる */
  onChange: () => void = () => {};
  doc: CadDocument;

  constructor(doc: CadDocument) {
    this.doc = doc;
  }

  /** fn の中で行った変更を、1回の「元に戻す」単位としてまとめる */
  run(label: string, fn: (ed: Editor) => void): void {
    const ed = this.begin();
    fn(ed);
    this.record(label, ed);
  }

  /** 時間のかかる変更（ファイルの読み込みを待つものなど）用: 窓口を作り、変更が終わったら record で記録する */
  begin(): Editor {
    return new Editor(this.doc);
  }

  /** begin で作った窓口で行った変更を、1回の「元に戻す」単位として記録する */
  record(label: string, ed: Editor): void {
    if (!ed.ops.length) return;
    this.undoStack.push({ label, ops: ed.ops });
    if (this.undoStack.length > 500) this.undoStack.shift();
    this.redoStack = [];
    this.doc.touch();
    this.onChange();
  }

  undo(): string | null {
    const ch = this.undoStack.pop();
    if (!ch) return null;
    for (let i = ch.ops.length - 1; i >= 0; i--) revert(this.doc, ch.ops[i]);
    this.redoStack.push(ch);
    this.doc.touch();
    this.onChange();
    return ch.label;
  }

  redo(): string | null {
    const ch = this.redoStack.pop();
    if (!ch) return null;
    for (const op of ch.ops) reapply(this.doc, op);
    this.undoStack.push(ch);
    this.doc.touch();
    this.onChange();
    return ch.label;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
}
