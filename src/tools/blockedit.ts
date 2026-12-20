/**
 * ブロックの編集（AutoCAD の BEDIT）を始めるコマンド: ブロック参照をクリックするか、N で名前を入れる
 */
import { blockEditError, editableBlockNames } from '../core/blockedit.ts';
import type { Vec2 } from '../core/geometry.ts';
import type { CommandHost } from './commands.ts';
import { Tool } from './tool.ts';
import { $t } from '../i18n/index.ts';

export class BEditTool extends Tool {
  readonly label = $t`ブロックの編集`;
  private h: CommandHost;
  private byName = false;

  constructor(h: CommandHost) {
    super(h);
    this.h = h;
  }

  start(): void {
    const cur = this.h.blockEditName();
    if (cur) {
      this.host.log($t`もうブロック「${cur}」を編集しています。先に BCLOSE で閉じてください`);
      this.host.endTool();
      return;
    }
    super.start();
    const sel = this.host.selectedEntities();
    if (sel.length === 1 && sel[0].type === 'insert') this.open(sel[0].block);
  }

  prompt(): string {
    return this.byName ? $t`編集するブロックの名前を入力 [?=一覧]:` : $t`編集するブロック参照を選択 [名前(N)/?=一覧]:`;
  }

  wantsPoint(): boolean {
    return false;
  }

  input(text: string): boolean {
    const t = text.normalize('NFKC').trim();
    if (!t) return false;
    if (t === '?') {
      const names = editableBlockNames(this.host.doc);
      this.host.log(names.length ? $t`編集できるブロック: ${names.join('、')}` : $t`編集できるブロックはありません`);
      return true;
    }
    if (!this.byName && /^n$/i.test(t)) {
      this.byName = true;
      this.refresh();
      return true;
    }
    this.open(t);
    return true;
  }

  point(p: Vec2): void {
    const e = this.host.pick(p);
    if (!e) return;
    if (e.type !== 'insert') {
      this.host.log($t`ブロック参照を選んでください`);
      return;
    }
    this.open(e.block);
  }

  private open(name: string): void {
    const err = blockEditError(this.host.doc, name);
    if (err) {
      // 名前の打ち間違いなどは、続けて選び直せる
      this.host.log(err);
      return;
    }
    this.host.endTool();
    this.h.beditStart(name);
  }
}
