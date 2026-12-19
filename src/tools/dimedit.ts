/**
 * 寸法・文字・ハッチングの編集のコマンド:
 * 文字・寸法値の編集（ED）・寸法線の移動（DIMTEDIT）・寸法の更新（DIMUPDATE）・ハッチングの編集（HE）
 */
import {
  canRebuild,
  inferDimStyle,
  measuredTextOf,
  rebuildDimension,
  rebuildShape,
  setDimText,
} from '../core/dimension.ts';
import type { DimensionEntity, Entity, HatchEntity } from '../core/entities.ts';
import type { Vec2 } from '../core/geometry.ts';
import { isAttDef } from '../core/attdef.ts';
import { editAttDef } from './attdef.ts';
import { previewOf } from './dimension.ts';
import { SelectFirstTool } from './more.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

type Editable = Extract<Entity, { type: 'text' | 'mtext' | 'dimension' }>;

const isEditable = (e: Entity | null): e is Editable => !!e && (e.type === 'text' || e.type === 'mtext' || e.type === 'dimension');

/** 長い文字は途中まで見せる */
const short = (s: string): string => (s.length > 40 ? s.slice(0, 40) + '…' : s);

/** 文字・寸法値の編集（AutoCAD の DDEDIT / TEXTEDIT） */
export class TextEditTool extends Tool {
  readonly label = $t`文字・寸法値の編集`;
  private target: Editable | null;
  /** ダブルクリックで始めたときは、1つ直したら終わる */
  private once: boolean;

  constructor(host: Host, target: Editable | null = null, once = false) {
    super(host);
    this.target = target;
    this.once = once;
    this.acceptsSpace = !!target;
  }

  prompt(): string {
    const t = this.target;
    if (!t) return $t`編集する文字・寸法を選択:`;
    if (t.type === 'dimension') {
      const measured = measuredTextOf(this.host.doc, t, this.host.settings.dim);
      const over = !!t.text && t.text !== '<>';
      return $t`新しい寸法値（<> = 測った値${over ? ' ' + measured : ''}、空のまま Enter で変えない） <${short(over ? t.text : measured)}>:`;
    }
    return $t`新しい文字（空のまま Enter で変えない） <${short(t.value)}>:`;
  }

  wantsPoint(): boolean {
    return false;
  }

  private setTarget(t: Editable | null): void {
    this.target = t;
    this.acceptsSpace = !!t;
    if (t) this.host.setSelection([t.id]);
    this.refresh();
  }

  point(p: Vec2): void {
    if (this.target) return;
    const e = this.host.pick(p);
    if (!e) return;
    if (!isEditable(e)) {
      this.host.log($t`文字・複数行文字・寸法を選んでください`);
      return;
    }
    if (isAttDef(e)) {
      // 属性定義は画面で直す（タグ・プロンプト・既定値・モード）
      this.host.setSelection([e.id]);
      void editAttDef(this.host, e);
      this.next();
      return;
    }
    this.setTarget(e);
  }

  input(text: string): boolean {
    const t = this.target;
    if (!t) return false;
    let next: Entity | string;
    if (t.type === 'dimension') next = setDimText(this.host.doc, t, text, this.host.settings.dim);
    else next = { ...t, value: text };
    if (typeof next === 'string') this.host.log(next);
    else {
      const n = next;
      this.host.commit(t.type === 'dimension' ? $t`寸法値の編集` : $t`文字の編集`, (ed) => ed.replace([[t, n]]));
    }
    this.next();
    return true;
  }

  private next(): void {
    if (this.once) this.host.endTool();
    else this.setTarget(null);
  }

  enter(): void {
    if (this.target) this.next();
    else this.host.endTool();
  }
}

/** 寸法線（寸法値）の位置を動かす。補助線の長さも合わせて作り直す（AutoCAD の DIMTEDIT・寸法の位置の変更） */
export class DimMoveTool extends Tool {
  readonly label = $t`寸法線の移動`;
  private target: DimensionEntity | null = null;

  prompt(): string {
    return this.target ? $t`寸法線（寸法値）の新しい位置を指定:` : $t`寸法を選択:`;
  }

  wantsPoint(): boolean {
    return !!this.target;
  }

  private style(e: DimensionEntity) {
    return inferDimStyle(this.host.doc, e, this.host.settings.dim);
  }

  point(p: Vec2): void {
    const t = this.target;
    if (!t) {
      const e = this.host.pick(p);
      if (!e) return;
      if (e.type !== 'dimension') return this.host.log($t`寸法を選んでください`);
      if (!canRebuild(e)) return this.host.log($t`この種類の寸法（座標寸法など）は動かせません`);
      this.target = e;
      this.host.setSelection([e.id]);
      this.refresh();
      return;
    }
    const r = rebuildDimension(this.host.doc, t, this.style(t), p);
    if (typeof r === 'string') {
      this.host.log(r);
      return;
    }
    this.host.commit($t`寸法線の移動`, (ed) => ed.replace([[t, r]]));
    this.host.setSelection([]);
    this.target = null;
    this.refresh();
  }

  preview(p: Vec2): Entity[] {
    if (!this.target) return [];
    return previewOf(this.host, rebuildShape(this.target, this.style(this.target), p));
  }
}

/** 選んだ寸法を今の寸法の設定で作り直す（AutoCAD の DIMUPDATE・寸法の更新） */
export class DimUpdateTool extends SelectFirstTool {
  readonly label = $t`寸法の更新`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const dims = this.host.selectedEntities().filter((e): e is DimensionEntity => e.type === 'dimension');
    const pairs: [Entity, Entity][] = [];
    let ng = 0;
    for (const d of dims) {
      const r = rebuildDimension(this.host.doc, d, this.host.settings.dim);
      if (typeof r === 'string') ng++;
      else pairs.push([d, r]);
    }
    if (pairs.length) this.host.commit($t`寸法の更新`, (ed) => ed.replace(pairs));
    if (!dims.length) this.host.log($t`選んだ中に寸法がありません`);
    else this.host.log($t`${pairs.length} 個の寸法を今の寸法の設定で作り直しました${ng ? $t`（作り直せない寸法 ${ng} 個はそのまま）` : ''}`);
    this.host.endTool();
  }
}

/** ハッチングの模様・尺度・角度を変える（AutoCAD の HATCHEDIT） */
export class HatchEditTool extends Tool {
  readonly label = $t`ハッチングの編集`;

  start(): void {
    const sel = this.host.selectedEntities().filter((e): e is HatchEntity => e.type === 'hatch');
    if (sel.length) {
      this.host.endTool();
      void this.host.editHatches(sel);
      return;
    }
    this.refresh();
  }

  prompt(): string {
    return $t`ハッチングを選択:`;
  }

  wantsPoint(): boolean {
    return false;
  }

  point(p: Vec2): void {
    const e = this.host.pick(p);
    if (!e) return;
    if (e.type !== 'hatch') return this.host.log($t`ハッチングを選んでください`);
    this.host.setSelection([e.id]);
    this.host.endTool();
    void this.host.editHatches([e]);
  }
}
