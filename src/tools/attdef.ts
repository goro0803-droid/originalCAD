/**
 * ブロックの属性のコマンド:
 * 属性定義（ATTDEF）・属性の編集（ATTEDIT / EATTEDIT）・属性の同期（ATTSYNC）と、ダブルクリック・ED で使う編集
 */
import {
  attDefsOf,
  attSyncBlockNames,
  attSyncChanges,
  battmanApply,
  battmanBlockNames,
  battmanCheck,
  battmanRows,
  isAttDef,
  promptOf,
  setAttribValues,
  type AttDefDialogResult,
  type AttDefEntity,
  type BattmanRow,
} from '../core/attdef.ts';
import type { Entity, InsertEntity, TextEntity } from '../core/entities.ts';
import { add, applyVec, rotation, type Vec2 } from '../core/geometry.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

/** 属性定義を作る（画面で決めてから、挿入点を指定する） */
export class AttDefTool extends Tool {
  readonly label = $t`属性定義`;
  private form: AttDefDialogResult | null = null;
  /** 前に置いた属性定義（「前の属性定義の下に並べる」で使う） */
  private static last: { p: Vec2; height: number; rotation: number } | null = null;
  private static flags = 0;
  /** 打ち切られた（Esc・別のコマンド）。画面を閉じたあとの続きはしない */
  private gone = false;

  start(): void {
    super.start();
    void this.ask();
  }

  abandon(): void {
    this.gone = true;
  }

  cancel(): void {
    this.gone = true;
    super.cancel();
  }

  private async ask(): Promise<void> {
    if (!this.host.attDefDialog) {
      this.host.log($t`属性定義の画面を開けません`);
      this.host.endTool();
      return;
    }
    const L = AttDefTool.last;
    const r = await this.host.attDefDialog(
      { tag: '', prompt: '', value: '', flags: AttDefTool.flags, height: L?.height ?? this.host.settings.textHeight },
      { editing: false, canAlign: !!L },
    );
    if (this.gone) return;
    if (!r) {
      this.host.endTool();
      return;
    }
    AttDefTool.flags = r.flags;
    this.form = r;
    if (r.alignBelow && L) {
      // 前の属性定義の高さ・向きのまま、1 行下へ
      this.form = { ...r, height: L.height };
      this.place(add(L.p, applyVec(rotation(L.rotation), { x: 0, y: -L.height * 1.6 })), L.rotation);
      return;
    }
    this.refresh();
  }

  prompt(): string {
    return this.form ? $t`属性定義「${this.form.tag}」の挿入点を指定:` : $t`属性定義の画面で、タグなどを決めてください`;
  }

  wantsPoint(): boolean {
    return !!this.form;
  }

  private entity(p: Vec2, rot = 0): TextEntity {
    const f = this.form!;
    return {
      ...this.host.newBase(),
      type: 'text',
      p,
      height: f.height,
      rotation: rot,
      value: f.value,
      widthFactor: 1,
      oblique: 0,
      hAlign: 0,
      vAlign: 0,
      style: 'STANDARD',
      tag: f.tag,
      attdef: { prompt: f.prompt, flags: f.flags },
    };
  }

  private place(p: Vec2, rot = 0): void {
    const e = this.entity(p, rot);
    this.host.commit($t`属性定義`, (ed) => ed.add(e));
    AttDefTool.last = { p, height: e.height, rotation: rot };
    this.host.settings.textHeight = e.height;
    this.host.lastPoint = p;
    this.host.log($t`属性定義「${e.tag ?? ''}」を置きました。図形と一緒に B（ブロック作成）でブロックにすると、挿入のときに値を入れられます`);
    this.host.endTool();
  }

  point(p: Vec2): void {
    if (this.form) this.place(p);
  }

  preview(p: Vec2): Entity[] {
    return this.form ? [this.entity(p)] : [];
  }
}

/** 属性定義を画面で直す（タグ・プロンプト・既定値・モード） */
export async function editAttDef(h: Host, e: AttDefEntity): Promise<void> {
  if (!h.attDefDialog) return;
  const r = await h.attDefDialog(
    { tag: e.tag ?? '', prompt: e.attdef.prompt, value: e.value, flags: e.attdef.flags, height: e.height },
    { editing: true, canAlign: false },
  );
  if (!r) return;
  // 画面を開いている間に消された・変わったものは使わない
  const now = h.doc.entities.find((x) => x.id === e.id);
  if (!now || !isAttDef(now)) return;
  const next: AttDefEntity = { ...now, tag: r.tag, value: r.value, attdef: { prompt: r.prompt, flags: r.flags } };
  h.commit($t`属性定義の編集`, (ed) => ed.replace([[now, next]]));
}

/** ブロック参照の属性の値を画面で直す。直したら true */
export async function editInsertAttribs(h: Host, ins: InsertEntity): Promise<boolean> {
  if (!ins.attribs.length) {
    h.log($t`このブロック参照には属性がありません`);
    return false;
  }
  if (!h.attribDialog) return false;
  const defs = attDefsOf(h.doc, ins.block);
  // 同じタグが 2 つ以上あるときは、前から順に同じタグの属性定義に当てる
  const used = new Map<string, number>();
  const rows = ins.attribs.map((a) => {
    const tag = a.tag ?? '';
    const n = used.get(tag) ?? 0;
    used.set(tag, n + 1);
    const d = defs.filter((x) => (x.tag ?? '') === tag)[n];
    return { tag, prompt: d ? promptOf(d) : a.tag || $t`（タグなし）`, value: a.value };
  });
  const r = await h.attribDialog($t`属性の編集（ブロック「${ins.block}」）`, rows);
  if (!r) return false;
  const now = h.doc.entities.find((x) => x.id === ins.id);
  if (!now || now.type !== 'insert') return false;
  const next = setAttribValues(now, r);
  h.commit($t`属性の編集`, (ed) => ed.replace([[now, next]]));
  return true;
}

/** 属性の編集（AutoCAD の ATTEDIT・EATTEDIT）: ブロック参照を選び、属性の値を画面で直す */
export class AttEditTool extends Tool {
  readonly label = $t`属性の編集`;
  private busy = false;
  private gone = false;

  abandon(): void {
    this.gone = true;
  }

  cancel(): void {
    this.gone = true;
    super.cancel();
  }

  start(): void {
    super.start();
    const sel = this.host.selectedEntities();
    if (sel.length === 1 && sel[0].type === 'insert' && sel[0].attribs.length) this.edit(sel[0]);
  }

  prompt(): string {
    return $t`属性を編集するブロック参照を選択:`;
  }

  wantsPoint(): boolean {
    return false;
  }

  private edit(ins: InsertEntity): void {
    this.busy = true;
    this.host.setSelection([ins.id]);
    void editInsertAttribs(this.host, ins).finally(() => {
      this.busy = false;
      if (!this.gone) this.host.endTool();
    });
  }

  point(p: Vec2): void {
    if (this.busy) return;
    const e = this.host.pick(p);
    if (!e) return;
    if (e.type !== 'insert' || !e.attribs.length) {
      this.host.log($t`属性のあるブロック参照を選んでください`);
      return;
    }
    this.edit(e);
  }
}

/**
 * 属性の同期（AutoCAD の ATTSYNC）: ブロックの属性定義を変えたあと、そのブロックのブロック参照の属性を
 * 今の属性定義に合わせる（値は同じタグのものを残す）。ブロック参照をクリックするか、N で名前を入れる（* ですべて）
 */
export class AttSyncTool extends Tool {
  readonly label = $t`属性の同期`;
  private byName = false;

  start(): void {
    super.start();
    const sel = this.host.selectedEntities();
    if (sel.length === 1 && sel[0].type === 'insert') this.run([sel[0].block]);
  }

  prompt(): string {
    return this.byName
      ? $t`同期するブロックの名前を入力（* ですべて）[?=一覧]:`
      : $t`同期するブロック参照を選択 [名前(N)/?=一覧]:`;
  }

  wantsPoint(): boolean {
    return false;
  }

  input(text: string): boolean {
    const t = text.normalize('NFKC').trim();
    if (!t) return false;
    if (t === '?') {
      const names = attSyncBlockNames(this.host.doc);
      this.host.log(names.length ? $t`属性のあるブロック: ${names.join('、')}` : $t`属性のあるブロックはありません`);
      return true;
    }
    if (!this.byName && /^n$/i.test(t)) {
      this.byName = true;
      this.refresh();
      return true;
    }
    if (t === '*') {
      const names = attSyncBlockNames(this.host.doc);
      if (!names.length) {
        this.host.log($t`属性のあるブロックはありません`);
        this.host.endTool();
        return true;
      }
      this.run(names, true);
      return true;
    }
    // 名前（選択の段階でも、そのまま名前を入れてよい）
    const blk = this.host.doc.getBlock(t);
    if (!blk) {
      this.host.log($t`「${t}」という名前のブロックはありません（? で一覧）`);
      return true;
    }
    this.run([blk.name]);
    return true;
  }

  point(p: Vec2): void {
    const e = this.host.pick(p);
    if (!e) return;
    if (e.type !== 'insert') {
      this.host.log($t`ブロック参照を選んでください`);
      return;
    }
    this.run([e.block]);
  }

  /** all: * ですべてを選んだ（1 つずつの確かめはしない） */
  private run(names: string[], all = false): void {
    const doc = this.host.doc;
    const blk = all ? undefined : doc.getBlock(names[0]);
    if (!all) {
      if (!blk) {
        this.host.log($t`ブロック「${names[0]}」が見つかりません`);
        this.host.endTool();
        return;
      }
      if (blk.flags & 4 || blk.name.includes('|')) {
        this.host.log($t`外部参照のブロックは同期できません（参照先の図面で直してください）`);
        this.host.endTool();
        return;
      }
      if (!attSyncBlockNames(doc).some((n) => n.toUpperCase() === blk.name.toUpperCase())) {
        this.host.log($t`ブロック「${blk.name}」には属性定義がありません`);
        this.host.endTool();
        return;
      }
    }
    // 先に数えて、ブロック参照がなければ何もしない
    const total = names.reduce((n, name) => n + attSyncChanges(doc, name).count, 0);
    if (!total) {
      this.host.log(blk ? $t`ブロック「${blk.name}」のブロック参照はありません` : $t`属性のあるブロックのブロック参照はありません`);
      this.host.endTool();
      return;
    }
    // 1 つずつ順に合わせる（あるブロックの中のブロック参照を合わせたあとの定義を、次で使うため）
    this.host.commit($t`属性の同期`, (ed) => {
      for (const name of names) {
        const c = attSyncChanges(doc, name);
        ed.replace(c.pairs);
        for (const b of c.blocks) ed.setBlock(b.name, b);
      }
    });
    this.host.log(
      blk
        ? $t`ブロック「${blk.name}」のブロック参照 ${total} 個の属性を、属性定義に合わせました`
        : $t`${names.length} 個のブロックの、ブロック参照 ${total} 個の属性を、属性定義に合わせました`,
    );
    this.host.endTool();
  }
}

/** 図面（モデル・レイアウト・ほかのブロックの中）に置いてある、名前のブロックのブロック参照の数 */
function insertCount(h: Host, name: string): number {
  const k = name.toUpperCase();
  const count = (list: Entity[]): number => list.filter((e) => e.type === 'insert' && e.block.toUpperCase() === k).length;
  let n = count(h.doc.entities);
  for (const b of h.doc.blocks.values()) if (!(b.flags & 4)) n += count(b.entities);
  return n;
}

/** 行が今のブロック定義と同じか */
const sameRows = (a: BattmanRow[], b: BattmanRow[]): boolean =>
  a.length === b.length && a.every((r, i) => r.id === b[i].id && r.tag.trim() === b[i].tag && r.prompt === b[i].prompt && r.value === b[i].value && r.flags === b[i].flags);

/**
 * ブロック属性管理（AutoCAD の BATTMAN）: 画面でブロックの属性定義のタグ・プロンプト・既定値・モード・並び順を直し、
 * 選べば置いてあるブロック参照の属性も合わせる。選んであるブロック参照があれば、そのブロックから開く
 */
export class BattmanTool extends Tool {
  readonly label = $t`ブロック属性管理`;
  private gone = false;

  abandon(): void {
    this.gone = true;
  }

  prompt(): string {
    return '';
  }

  start(): void {
    const h = this.host;
    const names = battmanBlockNames(h.doc);
    if (!names.length) {
      h.log($t`属性定義のあるブロックはありません（ATT で属性定義を作り、B でブロックにします）`);
      h.endTool();
      return;
    }
    if (!h.battmanDialog) {
      h.endTool();
      return;
    }
    const sel = h.selectedEntities();
    const fromSel = sel.length === 1 && sel[0].type === 'insert' ? names.find((n) => n.toUpperCase() === (sel[0] as InsertEntity).block.toUpperCase()) : undefined;
    this.refresh();
    void h
      .battmanDialog({
        blocks: names,
        initial: fromSel ?? names[0],
        rows: (name) => {
          const blk = h.doc.getBlock(name);
          return blk ? battmanRows(blk) : [];
        },
        refCount: (name) => insertCount(h, name),
        apply: (name, rows, sync) => this.apply(name, rows, sync),
      })
      .finally(() => {
        if (!this.gone) h.endTool();
      });
  }

  private apply(name: string, rows: BattmanRow[], sync: boolean): string | null {
    const h = this.host;
    const err = battmanCheck(rows);
    if (err) return err;
    const blk = h.doc.getBlock(name);
    if (!blk) return $t`ブロック「${name}」が見つかりません`;
    if (sameRows(rows, battmanRows(blk))) return null;
    const { blk: next, renames } = battmanApply(blk, rows);
    let count = 0;
    h.commit($t`ブロック属性管理`, (ed) => {
      ed.setBlock(blk.name, next);
      if (!sync) return;
      const c = attSyncChanges(h.doc, next.name, renames);
      count = c.count;
      ed.replace(c.pairs);
      for (const b of c.blocks) ed.setBlock(b.name, b);
    });
    h.log(
      sync && count
        ? $t`ブロック「${blk.name}」の属性定義を変え、ブロック参照 ${count} 個の属性を合わせました`
        : $t`ブロック「${blk.name}」の属性定義を変えました`,
    );
    return null;
  }
}
