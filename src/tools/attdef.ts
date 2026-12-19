/**
 * ブロックの属性のコマンド:
 * 属性定義（ATTDEF）・属性の編集（ATTEDIT / EATTEDIT）と、ダブルクリック・ED で使う編集
 */
import { attDefsOf, isAttDef, promptOf, setAttribValues, type AttDefDialogResult, type AttDefEntity } from '../core/attdef.ts';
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
  const rows = ins.attribs.map((a) => {
    const d = defs.find((x) => x.tag === a.tag);
    return { tag: a.tag ?? '', prompt: d ? promptOf(d) : a.tag || $t`（タグなし）`, value: a.value };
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
