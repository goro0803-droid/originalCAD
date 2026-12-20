/**
 * ツール（コマンド）の基本形。
 * 画面クリックやコマンドライン入力を受け取り、図形を作ったり変更したりする。
 */
import type { AttDefDialogResult, AttDefForm, AttribRow } from '../core/attdef.ts';
import type { BattmanDialogApi } from '../ui/battmanDialog.ts';
import type { CadDocument } from '../core/document.ts';
import type { Entity, EntityBase, HatchEntity } from '../core/entities.ts';
import type { Vec2 } from '../core/geometry.ts';
import type { Editor } from '../core/history.ts';
import type { DimStyle } from '../core/dimension.ts';
import type { HatchSettings } from '../core/hatchmake.ts';

export interface Settings {
  snap: boolean;
  ortho: boolean;
  grid: boolean;
  dark: boolean;
  /** 画面に線の太さを表示する（AutoCAD の LWDISPLAY） */
  lwDisplay: boolean;
  textHeight: number;
  offsetDist: number;
  /** 寸法の設定 */
  dim: DimStyle;
  /** ハッチングの設定 */
  hatch: HatchSettings;
}

/** ツールから使えるアプリの機能 */
export interface Host {
  doc: CadDocument;
  selection: Set<number>;
  settings: Settings;
  lastPoint: Vec2 | null;
  /** 現在のレイヤー・色で図形の共通部分を作る */
  newBase(): EntityBase;
  commit(label: string, fn: (ed: Editor) => void): void;
  selectedEntities(): Entity[];
  setSelection(ids: Iterable<number>): void;
  pick(p: Vec2): Entity | null;
  /** トリム・延長の境界にする図形（表示しているもの） */
  edgeEntities(): Entity[];
  /** ハッチングの境界を探す図形（表示している範囲にあるもの） */
  boundaryEntities(): Entity[];
  /** ハッチングの模様・尺度・角度を変える画面を開く */
  editHatches(list: HatchEntity[]): Promise<void>;
  /** 選べる図形すべて（表示していて、ロックしていないレイヤーのもの） */
  selectableEntities(): Entity[];
  /** クリックした図形（ロックしたレイヤーの図形も含む） */
  pickVisible(p: Vec2): Entity | null;
  /** 現在のレイヤーを変える */
  setCurrentLayer(name: string): void;
  setPrompt(text: string): void;
  log(text: string): void;
  endTool(): void;
  undo(): void;
  /** 属性定義の画面（画面のない試験などでは無い） */
  attDefDialog?(init: AttDefForm, opts: { editing: boolean; canAlign: boolean }): Promise<AttDefDialogResult | null>;
  /** 属性の値を入れる画面（画面のない試験などでは無い。そのときは既定値を使う） */
  attribDialog?(title: string, rows: AttribRow[]): Promise<string[] | null>;
  /** ブロック属性管理の画面（画面のない試験などでは無い。ブロックの編集中は開かずに false） */
  battmanDialog?(api: BattmanDialogApi): Promise<boolean>;
}

export abstract class Tool {
  abstract readonly label: string;
  /** 図形を選んでいる段階か（クリックが選択として扱われる） */
  selecting = false;
  /** 空白を文字として受け付けるか（文字入力中など） */
  acceptsSpace = false;
  protected host: Host;

  constructor(host: Host) {
    this.host = host;
  }

  start(): void {
    this.refresh();
  }

  abstract prompt(): string;

  refresh(): void {
    this.host.setPrompt(`${this.label}: ${this.prompt()}`);
  }

  /** 点が指定された（クリックまたは座標入力） */
  point(_p: Vec2): void {}

  /** コマンドラインの入力。処理したら true（false なら座標として解釈される） */
  input(_text: string): boolean {
    return false;
  }

  /** Enter・右クリック */
  enter(): void {
    this.host.endTool();
  }

  /** Esc */
  cancel(): void {
    this.host.endTool();
  }

  /** 別のコマンドを始めた・別の図面を開いたなどで、終わる前に打ち切られた */
  abandon(): void {}

  /** 選択段階で Enter が押された */
  selectionDone(): void {}

  /** カーソル位置での仮表示 */
  preview(_p: Vec2): Entity[] {
    return [];
  }

  /** 相対座標・直交モードの基準点 */
  base(): Vec2 | null {
    return null;
  }

  /** 点の指定を待っているか（false なら図形を1つクリックで選ぶ段階） */
  wantsPoint(): boolean {
    return !this.selecting;
  }
}
