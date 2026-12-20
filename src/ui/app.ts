/**
 * アプリ本体。マウス・キーボード・コマンドライン・ツール・描画・パネルをつなぐ。
 */
import { boxFromPoints, boxValid, type BBox } from '../core/bbox.ts';
import { CadDocument, type Layer, type LineTypeDef } from '../core/document.ts';
import { baseProps, type Entity, type EntityBase, type HatchEntity, type ViewportEntity } from '../core/entities.ts';
import {
  ensureLayouts,
  findLayout,
  fitViewport,
  inSpace,
  newLayout,
  newLayoutName,
  paperBox,
  viewportBox,
  viewportMatrix,
  type LayoutDef,
} from '../core/layout.ts';
import { ViewportTool } from '../tools/layout.ts';
import { openLayoutDialog } from './layoutDialog.ts';
import { el } from './dom.ts';
import { key as layerKey } from '../core/document.ts';
import { boxAddPoint, boxContains } from '../core/bbox.ts';
import { dist, orthoConstrain, type Vec2 } from '../core/geometry.ts';
import { History, type Editor } from '../core/history.ts';
import { entityInRect, hitEntity } from '../core/pick.ts';
import { entitiesBBox } from '../core/prims.ts';
import { findSnap, SNAP_LABELS, type SnapPoint } from '../core/snap.ts';
import type { Measure } from '../core/textlayout.ts';
import type { ImportReport } from '../io/dxf/reader.ts';
import { detectFormat, OPEN_ACCEPT, openCadFile, SAVE_FORMATS, type OpenOptions } from '../io/formats.ts';
import { cancelDwgRead, DwgReadCancelled } from '../io/dwg/client.ts';
import { PdfSource } from '../io/pdf/index.ts';
import { SvgSource } from '../io/svg/reader.ts';
import { HpglSource } from '../io/hpgl/reader.ts';
import { writeHpgl } from '../plot/hpgl.ts';
import { openPdfImportDialog } from './pdfImportDialog.ts';
import { COMMANDS, commandById, findCommand, type CommandDef, type CommandHost } from '../tools/commands.ts';
import { parsePointInput } from '../tools/input.ts';
import { Tool, type Settings } from '../tools/tool.ts';
import { loadPdfFont } from '../plot/fonts.ts';
import { writePdf } from '../plot/pdf.ts';
import {
  defaultPlotSettings,
  layoutPlot,
  MONO_METRICS,
  paperDef,
  recordDrawing,
  type GlyphMetrics,
  type PlotSettings,
  type RecordedDrawing,
} from '../plot/plot.ts';
import { selectedTable } from '../plot/ctb.ts';
import { canvasGlyphMetrics, writeSvg } from '../plot/svg.ts';
import { PickWindowTool } from '../tools/pickWindow.ts';
import { buildDisplayList, canvasMeasure, drawDisplayList, type DisplayList } from '../view/renderer.ts';
import { Viewport } from '../view/viewport.ts';
import { confirmAsk, dwgConverter, isDesktop, openFileDialog, readFilePath, saveFileDialog, readFileIfExists } from './files.ts';
import { LayersPanel } from './layers.ts';
import { PropertiesPanel } from './properties.ts';
import { openBatchDialog } from './batchDialog.ts';
import { printPage, printPageTo } from './print.ts';
import { openPrintDialog } from './printDialog.ts';
import { chooseSaveFormat } from './saveDialog.ts';
import { loadDimStyle, openDimDialog, saveDimStyle } from './dimDialog.ts';
import { loadHatch, openHatchDialog, saveHatch } from './hatchDialog.ts';
import { HatchTool } from '../tools/hatch.ts';
import { TextEditTool } from '../tools/dimedit.ts';
import { XrefInsertTool } from '../tools/xref.ts';
import { GripTool } from '../tools/grip.ts';
import { entityGrips, GRIP_OBJECT_LIMIT, sameGrip } from '../core/grips.ts';
import {
  bindXref,
  clearXref,
  countReferences,
  isXrefDependent,
  detachXref,
  newXrefBlock,
  setXrefPath,
  XREF_STATUS_LABEL,
  xrefBlocks,
  xrefInfoOf,
  xrefNameFor,
} from '../core/xref.ts';
import { loadXref, loadXrefBytes, resolveXrefs, type XrefLoadResult } from '../io/xref.ts';
import { openXrefDialog, type XrefAction } from './xrefDialog.ts';
import { editHatch, hatchSettingsOf } from '../core/hatchmake.ts';
import { boxIntersects } from '../core/bbox.ts';
import { suggestJwwLayout } from '../io/jww/writer.ts';
import { $t, currentLang, rememberReopen, saveLang } from '../i18n/index.ts';
import { openOptionsDialog } from './optionsDialog.ts';
import { openLinetypeManager } from './linetypeDialog.ts';
import { openAttDefDialog, openAttribDialog } from './attDialog.ts';
import { openBattmanDialog, type BattmanDialogApi } from './battmanDialog.ts';
import { attSyncChanges, isAttDef, type AttDefDialogResult, type AttDefForm, type AttribRow } from '../core/attdef.ts';
import { blockEditError, blockEditResult, openBlockDoc } from '../core/blockedit.ts';
import { editAttDef, editInsertAttribs } from '../tools/attdef.ts';

export interface AppElements {
  canvas: HTMLCanvasElement;
  cmdInput: HTMLInputElement;
  cmdPrompt: HTMLElement;
  cmdLog: HTMLElement;
  coords: HTMLElement;
  info: HTMLElement;
  title: HTMLElement;
  toggles: Record<'snap' | 'ortho' | 'grid' | 'lw' | 'bg', HTMLElement>;
  layers: HTMLElement;
  props: HTMLElement;
}

const HIGHLIGHT = '#4da3ff';
const PREVIEW = '#ffd54a';
const SNAP_COLOR = '#3ddc84';
/** グリップの色（AutoCAD と同じく、ふだんは青・カーソルを重ねると緑・つかんだものは赤） */
const GRIP_COLOR = '#2f6bff';
const GRIP_HOVER = '#22c55e';
const GRIP_HOT = '#ff3b30';
/** グリップの四角の半分の大きさ（ピクセル） */
const GRIP_HALF = 4;
const A3: { minX: number; minY: number; maxX: number; maxY: number } = { minX: 0, minY: 0, maxX: 420, maxY: 297 };

/** 線の太さを表示するとき、モデルで線の太さ 1 mm を何ピクセルで描くか（96 dpi の画面の実寸。0.25 mm が 1 ピクセル、0.5 mm が 2 ピクセル） */
const MODEL_LW_PX_PER_MM = 96 / 25.4;
const LW_DISPLAY_KEY = 'originalcad.lwdisplay';
function loadLwDisplay(): boolean {
  try {
    return localStorage.getItem(LW_DISPLAY_KEY) === '1';
  } catch {
    return false;
  }
}
function saveLwDisplay(on: boolean): void {
  try {
    localStorage.setItem(LW_DISPLAY_KEY, on ? '1' : '0');
  } catch {
    // 覚えられなくても表示は切り替わる
  }
}

export class App implements CommandHost {
  doc = new CadDocument();
  history = new History(this.doc);
  view = new Viewport();
  selection = new Set<number>();
  settings: Settings = { snap: true, ortho: false, grid: false, dark: true, lwDisplay: loadLwDisplay(), textHeight: 3.5, offsetDist: 10, dim: loadDimStyle(), hatch: loadHatch(1) };
  tool: Tool | null = null;
  lastPoint: Vec2 | null = null;

  private lastCommand: CommandDef | null = null;
  private els: AppElements;
  private g: CanvasRenderingContext2D;
  private dpr = 1;
  private cursorScreen: Vec2 | null = null;
  private cursorWorld: Vec2 = { x: 0, y: 0 };
  private snapped: SnapPoint | null = null;
  private dl: DisplayList | null = null;
  private dlKey = '';
  private selDl: DisplayList | null = null;
  private origin: Vec2 = { x: 0, y: 0 };
  private drag: { sx: number; sy: number; button: number; moved: boolean; shift: boolean; vp?: boolean; grip?: boolean } | null = null;
  /** 選んだ図形のグリップの位置（図面・選択が変わったら作り直す） */
  private gripCache: { key: string; pts: Vec2[] } | null = null;
  /** Shift を押しながらクリックして赤（ホット）にしたグリップ。key は選択・図面が変わったら捨てるための印 */
  private hotGrips: { key: string; pts: Vec2[] } = { key: '', pts: [] };
  private frameRequested = false;
  private measure: Measure;
  private layersPanel: LayersPanel;
  private propsPanel: PropertiesPanel;
  private sized = false;
  /** 今の空間（null = モデル、文字列 = レイアウト名） */
  space: string | null = null;
  /** 空間ごとの表示範囲（タブを切り替えて戻ったときに戻す） */
  private spaceViews = new Map<string, { cx: number; cy: number; scale: number }>();
  private tabsEl: HTMLElement;
  /** ビューポートの中を動かしている（モデル空間に入っている）とき。cur は動かしている途中の形 */
  private vpEdit: { orig: ViewportEntity; cur: ViewportEntity } | null = null;
  /** ビューポートの中身（白い用紙用の色）。回転・レイヤーの非表示があるビューポートは別に作る */
  private paperModelDl: DisplayList | null = null;
  private vpDls = new Map<ViewportEntity, DisplayList>();
  private vpDlVersion = -1;
  /** ブロックの編集中（BEDIT）のとき、元の図面とその表示の状態を預かっておく */
  private blockEdit: {
    name: string;
    outer: CadDocument;
    history: History;
    savedVersion: number;
    space: string | null;
    spaceViews: Map<string, { cx: number; cy: number; scale: number }>;
    view: { cx: number; cy: number; scale: number };
    origin: Vec2;
  } | null = null;
  /** ブロックの編集中に、作図領域の上に出す帯（名前と閉じるボタン） */
  private beditBar: HTMLElement;
  /** 時間のかかる読み込みの間、作図領域の上に出す帯（経過時間とやめるボタン） */
  private busyBar: HTMLElement;

  constructor(els: AppElements) {
    this.els = els;
    this.g = els.canvas.getContext('2d')!;
    this.measure = canvasMeasure();
    this.layersPanel = new LayersPanel(els.layers, this);
    this.propsPanel = new PropertiesPanel(els.props, this);
    ensureLayouts(this.doc);
    this.tabsEl = el('div', 'layout-tabs');
    els.canvas.parentElement!.appendChild(this.tabsEl);
    this.beditBar = el('div', 'bedit-bar');
    this.beditBar.hidden = true;
    els.canvas.parentElement!.appendChild(this.beditBar);
    this.busyBar = el('div', 'busy-bar');
    this.busyBar.hidden = true;
    els.canvas.parentElement!.appendChild(this.busyBar);
    this.history.onChange = () => this.onDocChanged();
    this.setupCanvas();
    this.setupKeyboard();
    this.updateToggles();
    this.resetPrompt();
    this.refreshPanels();
    this.log($t`ようこそ。コマンド名（L=線, C=円, M=移動 など）を入力するか、左のボタンを押してください。HELP で一覧を表示します。`);
  }

  // ===========================================================================
  // ツール・コマンド
  // ===========================================================================

  runCommand(cmd: CommandDef): void {
    this.exitViewport();
    if (this.tool) {
      this.tool.abandon();
      this.endTool();
    }
    const t = cmd.run(this);
    // 開く・保存・印刷などは非同期（Promise を返す）なので、道具（Tool）のときだけ道具として扱う
    if (t instanceof Tool) {
      this.tool = t;
      this.lastCommand = cmd;
      t.start();
    }
    this.updateSnap();
    this.requestRender();
  }

  /** コマンドの途中でも、別の画面（ダイアログ）を開いてもいない（お知らせを出してよいか） */
  isIdle(): boolean {
    return !this.tool && !document.querySelector('dialog[open]');
  }

  runCommandById(id: string): void {
    const c = commandById(id);
    if (c) this.runCommand(c);
    this.focusCommand();
  }

  endTool(): void {
    this.tool = null;
    this.snapped = null;
    this.resetPrompt();
    this.requestRender();
  }

  private cancelTool(): void {
    if (!this.tool) return;
    const t = this.tool;
    t.cancel();
    if (this.tool === t) this.endTool();
    this.log($t`*キャンセル*`);
  }

  /** コマンドラインで Enter が押された */
  submit(raw: string): void {
    const text = raw.trim();
    this.els.cmdInput.value = '';
    const t = this.tool;
    if (t) {
      if (text === '') {
        if (t.selecting) t.selectionDone();
        else t.enter();
        this.afterInput();
        return;
      }
      this.log(`${this.els.cmdPrompt.textContent} ${text}`);
      if (t.selecting) {
        const cmd = findCommand(text);
        if (cmd?.id === 'all') this.selectAll();
        else this.log($t`図形をクリックするか窓で囲んで選び、Enter で確定してください`);
        return;
      }
      if (t.input(text)) {
        this.afterInput();
        return;
      }
      const p = parsePointInput(text, t.base() ?? this.lastPoint, this.cursorScreen ? this.cursorWorld : null, this.settings.ortho);
      if (p) {
        t.point(p);
        this.afterInput();
        return;
      }
      const cmd = findCommand(text);
      if (cmd) {
        this.runCommand(cmd);
        return;
      }
      this.log($t`入力が正しくありません`);
      return;
    }
    if (text === '') {
      if (this.lastCommand) this.runCommand(this.lastCommand);
      return;
    }
    const cmd = findCommand(text);
    if (cmd) {
      this.log($t`コマンド: ${text}`);
      this.runCommand(cmd);
    } else this.log($t`不明なコマンドです: ${text}（HELP で一覧を表示）`);
  }

  private afterInput(): void {
    this.updateSnap();
    this.requestRender();
  }

  // ===========================================================================
  // Host（ツールから使う機能）
  // ===========================================================================

  newBase(): EntityBase {
    const b = baseProps(this.doc.currentLayer);
    if (this.space !== null) {
      b.paperSpace = true;
      b.layout = this.space;
    }
    return b;
  }

  commit(label: string, fn: (ed: Editor) => void): void {
    this.history.run(label, fn);
  }

  selectedEntities(): Entity[] {
    if (!this.selection.size) return [];
    return this.doc.entities.filter((e) => this.selection.has(e.id));
  }

  setSelection(ids: Iterable<number>): void {
    this.selection = new Set(ids);
    this.selDl = null;
    this.propsPanel.render();
    this.updateInfo();
    this.requestRender();
  }

  selectAll(): void {
    this.setSelection([...this.selectable()].map((e) => e.id));
    this.log($t`${this.selection.size} 個の図形を選択しました`);
  }

  pick(p: Vec2): Entity | null {
    const tol = 6 / this.view.scale;
    const list = this.doc.entities;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (!this.isSelectable(e)) continue;
      if (hitEntity(e, p, tol, this.doc)) return e;
    }
    return null;
  }

  setPrompt(text: string): void {
    this.els.cmdPrompt.textContent = text;
  }

  log(text: string, kind: 'info' | 'error' = 'info'): void {
    const div = document.createElement('div');
    div.textContent = text;
    if (kind === 'error') div.className = 'error';
    const el = this.els.cmdLog;
    el.appendChild(div);
    while (el.childNodes.length > 300) el.removeChild(el.firstChild!);
    el.scrollTop = el.scrollHeight;
  }

  undo(): void {
    const l = this.history.undo();
    this.log(l ? $t`元に戻しました: ${l}` : $t`元に戻す操作がありません`);
  }

  redo(): void {
    const l = this.history.redo();
    this.log(l ? $t`やり直しました: ${l}` : $t`やり直す操作がありません`);
  }

  /** 前の表示（ZP）のための、表示の記録 */
  private viewStack: { cx: number; cy: number; scale: number; space: string | null }[] = [];
  private lastWheelPush = 0;

  private pushView(): void {
    const v = this.view;
    const last = this.viewStack[this.viewStack.length - 1];
    if (last && last.cx === v.cx && last.cy === v.cy && last.scale === v.scale && last.space === this.space) return;
    this.viewStack.push({ cx: v.cx, cy: v.cy, scale: v.scale, space: this.space });
    if (this.viewStack.length > 30) this.viewStack.shift();
  }

  zoomPrevious(): void {
    while (this.viewStack.length) {
      const s = this.viewStack.pop()!;
      if (s.space !== this.space) continue;
      this.view.cx = s.cx;
      this.view.cy = s.cy;
      this.view.scale = s.scale;
      this.requestRender();
      return;
    }
    this.log($t`前の表示がありません`);
  }

  async zoomWindow(): Promise<void> {
    const box = await this.pickWindow($t`窓で拡大`);
    if (!box || box === 'abandon') return;
    this.pushView();
    this.view.fit(box, 0.02);
    this.requestRender();
  }

  selectableEntities(): Entity[] {
    return [...this.selectable()];
  }

  pickVisible(p: Vec2): Entity | null {
    const tol = 6 / this.view.scale;
    const list = this.doc.entities;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (this.isVisible(e) && hitEntity(e, p, tol, this.doc)) return e;
    }
    return null;
  }

  zoomExtents(): void {
    if (this.sized) this.pushView();
    const b = entitiesBBox(this.visibleEntities(), this.doc);
    const L = this.currentLayout();
    if (L) {
      const pb = paperBox(L);
      boxAddPoint(b, { x: pb.minX, y: pb.minY });
      boxAddPoint(b, { x: pb.maxX, y: pb.maxY });
    }
    this.view.fit(boxValid(b) ? b : A3);
    this.requestRender();
  }

  async hatch(): Promise<void> {
    const r = await openHatchDialog(this.settings.hatch, this.settings.dim.scale);
    this.focusCommand();
    if (!r || this.tool) return;
    this.settings.hatch = r;
    saveHatch(r);
    const t = new HatchTool(this);
    this.tool = t;
    t.start();
    this.updateSnap();
    this.requestRender();
  }

  async editHatches(list: HatchEntity[]): Promise<void> {
    if (!list.length) return;
    const r = await openHatchDialog(hatchSettingsOf(list[0]), this.settings.dim.scale, {
      title: list.length > 1 ? $t`ハッチングの編集（${list.length} 個）` : $t`ハッチングの編集`,
      editing: list[0],
    });
    this.focusCommand();
    if (!r) return;
    // 画面を開いている間に消された・変わったものは除く
    const now = list.map((h) => this.doc.entities.find((e) => e.id === h.id)).filter((e): e is HatchEntity => e?.type === 'hatch');
    if (!now.length) return;
    this.commit($t`ハッチングの編集`, (ed) => ed.replace(now.map((h) => [h, editHatch(h, r)])));
    this.log($t`${now.length} 個のハッチングを変えました`);
  }

  async attDefDialog(init: AttDefForm, opts: { editing: boolean; canAlign: boolean }): Promise<AttDefDialogResult | null> {
    const r = await openAttDefDialog(init, opts);
    this.focusCommand();
    return r;
  }

  async attribDialog(title: string, rows: AttribRow[]): Promise<string[] | null> {
    const r = await openAttribDialog(title, rows);
    this.focusCommand();
    return r;
  }

  async battmanDialog(api: BattmanDialogApi): Promise<boolean> {
    // ブロックの編集中は、ブロック定義が編集中の図形と食い違うので開かない
    if (this.inBlockEditor()) return false;
    await openBattmanDialog(api);
    this.focusCommand();
    return true;
  }

  /** 図形をダブルクリックしたときの編集（文字・寸法値・ハッチング・属性定義・ブロック参照の属性） */
  private editByDoubleClick(p: Vec2): void {
    if (this.tool) return;
    const e = this.pick(p);
    if (!e) return;
    if (isAttDef(e)) {
      this.setSelection([e.id]);
      void editAttDef(this, e).then(() => this.requestRender());
      return;
    }
    if (e.type === 'insert' && e.attribs.length) {
      this.setSelection([e.id]);
      void editInsertAttribs(this, e).then(() => this.requestRender());
      return;
    }
    // 属性のないブロック参照は、ブロックの編集（AutoCAD と同じ）
    if (e.type === 'insert' && !this.blockEdit && !blockEditError(this.doc, e.block)) {
      this.beditStart(e.block);
      return;
    }
    if (e.type === 'text' || e.type === 'mtext' || e.type === 'dimension') {
      const t = new TextEditTool(this, e, true);
      this.tool = t;
      this.setSelection([e.id]);
      t.start();
      this.updateSnap();
      this.requestRender();
      this.focusCommand();
    } else if (e.type === 'hatch') {
      this.setSelection([e.id]);
      void this.editHatches([e]);
    }
  }

  boundaryEntities(): Entity[] {
    const vb = this.viewBox();
    return [...this.visibleEntities()].filter((e) => boxIntersects(entitiesBBox([e], this.doc), vb));
  }

  async dimSettings(): Promise<void> {
    const suggest = this.doc.sourceExtras.jwwHeader !== undefined ? suggestJwwLayout(this.doc).scale : null;
    const r = await openDimDialog(this.settings.dim, suggest);
    if (r) {
      this.settings.dim = r;
      saveDimStyle(r);
      this.log($t`寸法の設定を変えました（全体の尺度 ${r.scale}、寸法値の高さ ${r.textHeight} mm）`);
    }
    this.focusCommand();
  }

  showHelp(): void {
    this.log($t`―― コマンド一覧 ――`);
    // 英語のときは、日本語のコマンド名（線・円など）を一覧に出さない（入力すれば使える）
    const ascii = (n: string): boolean => currentLang() === 'ja' || /^[\x20-\x7e]+$/.test(n);
    for (const c of COMMANDS) this.log(`  ${c.label}: ${c.names.filter(ascii).join(' / ')}`);
    this.log($t`―― 操作 ――`);
    this.log($t`  ホイール: 拡大縮小 / 中ボタンドラッグ: 画面移動 / 中ボタンダブルクリック: 全体表示`);
    this.log($t`  左→右の窓: 囲んだ図形を選択 / 右→左の窓: かかった図形も選択 / Shift+クリック: 選択から外す`);
    this.log($t`  座標入力: 100,50（絶対） @100,0（相対） @100<45（距離<角度） 数値のみ（カーソル方向へその距離）`);
    this.log($t`  F3: スナップ / F8: 直交 / F7: グリッド / Esc: 中止・選択解除 / Delete: 削除 / Ctrl+Z, Ctrl+Y: 元に戻す・やり直し / Ctrl+C, Ctrl+V: コピー・貼り付け`);
  }

  /** オプション（OP）。言語を切り替えたら、画面を読み込み直す */
  async options(): Promise<void> {
    if (this.inBlockEditor()) return;
    const r = await openOptionsDialog(currentLang());
    if (!r || r.lang === currentLang()) {
      this.focusCommand();
      return;
    }
    if (!(await this.confirmDiscard($t`言語を切り替えます`))) return;
    saveLang(r.lang);
    // アプリ版では、読み込み直したあとに今のファイルを開き直す
    if (isDesktop) rememberReopen(this.filePath ?? '');
    location.reload();
  }

  // ===========================================================================
  // ファイル
  // ===========================================================================

  /** 今の図面のファイルの場所（アプリ版で開いた・保存したときだけ分かる） */
  private filePath: string | null = null;
  /** 最後に開いた・保存したときの図面の変更回数（doc.version）。違えば保存していない変更がある */
  private savedVersion = 0;

  /** 保存していない変更があるか */
  isDirty(): boolean {
    // ブロックの編集中は、元の図面か、編集中のブロックに変更があれば
    const b = this.blockEdit;
    if (b && b.outer.version !== b.savedVersion) return true;
    return this.doc.version !== this.savedVersion;
  }

  /** 保存していない変更があれば、捨ててよいか確かめる */
  private async confirmDiscard(what: string): Promise<boolean> {
    if (this.inBlockEditor()) return false;
    return !this.isDirty() || confirmAsk($t`保存していない変更があります。変更を捨てて${what}か？`);
  }

  async openFile(): Promise<void> {
    if (this.inBlockEditor()) return;
    try {
      const f = await openFileDialog(OPEN_ACCEPT);
      if (f && (await this.confirmDiscard($t`開きます`))) await this.openBytes(f.name, f.bytes, f.path);
    } catch (err) {
      this.log($t`開けませんでした: ${(err as Error).message}`, 'error');
    } finally {
      this.focusCommand();
    }
  }

  async loadFile(file: File): Promise<void> {
    try {
      if (!(await this.confirmDiscard($t`開きます`))) return;
      await this.openBytes(file.name, new Uint8Array(await file.arrayBuffer()), null);
    } catch (err) {
      this.log($t`開けませんでした: ${file.name} — ${(err as Error).message}`, 'error');
    }
  }

  /** 場所の分かっているファイルを開く（アプリ版: ダブルクリックやドロップで開いたとき） */
  async loadPath(path: string): Promise<void> {
    try {
      if (!(await this.confirmDiscard($t`開きます`))) return;
      const f = await readFilePath(path);
      await this.openBytes(f.name, f.bytes, f.path);
    } catch (err) {
      this.log($t`開けませんでした: ${path} — ${(err as Error).message}`, 'error');
    }
  }

  async loadUrl(url: string, name: string): Promise<void> {
    try {
      if (!(await this.confirmDiscard($t`開きます`))) return;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await this.openBytes(name, new Uint8Array(await res.arrayBuffer()), null);
    } catch (err) {
      this.log($t`開けませんでした: ${name} — ${(err as Error).message}`, 'error');
    }
  }

  /** DWG 読み込み部品（WebAssembly）を一度でも使ったか */
  private dwgUsed = false;
  /** ファイルを読み込んでいる最中か（大きな DWG は裏で読むので、その間も画面を使える） */
  private opening = false;

  private async openBytes(name: string, bytes: Uint8Array, path: string | null): Promise<void> {
    if (this.opening) {
      this.log($t`別のファイルを読み込んでいます。終わってから開いてください`, 'error');
      return;
    }
    const fmt = detectFormat(name, bytes);
    if (fmt === 'dwg' && !this.dwgUsed) {
      this.dwgUsed = true;
      this.log($t`DWG を読み込んでいます: ${name}（初回は、読み込み部品の準備に数秒かかります）`);
    }
    let opts: OpenOptions = {};
    if (fmt === 'pdf') {
      // PDF は、ページ・縮尺を選んでから読む
      const src = new PdfSource(bytes);
      const choice = await openPdfImportDialog(src, name);
      this.focusCommand();
      if (!choice) {
        this.log($t`PDF の読み込みをやめました`);
        return;
      }
      opts = { pdf: { ...choice, source: src } };
    } else if (fmt === 'svg') {
      // SVG も、縮尺を選んでから読む
      const src = new SvgSource(bytes);
      const choice = await openPdfImportDialog(src, name, 'svg');
      this.focusCommand();
      if (!choice) {
        this.log($t`SVG の読み込みをやめました`);
        return;
      }
      opts = { svg: { scale: choice.scale, text: choice.text, source: src } };
    } else if (fmt === 'hpgl') {
      // HPGL も、縮尺を選んでから読む
      const src = new HpglSource(bytes);
      const choice = await openPdfImportDialog(src, name, 'hpgl');
      this.focusCommand();
      if (!choice) {
        this.log($t`HPGL の読み込みをやめました`);
        return;
      }
      opts = { hpgl: { scale: choice.scale, text: choice.text, source: src } };
    }
    const t0 = performance.now();
    const before = this.doc;
    const v0 = before.version;
    this.opening = true;
    try {
      // DWG は裏（Web Worker）で読む。読んでいる間は帯に経過時間を出し、やめられるようにする
      const hide = fmt === 'dwg' ? this.showBusy($t`DWG を読み込んでいます: ${name}`, () => cancelDwgRead()) : null;
      let res;
      try {
        res = await openCadFile(name, bytes, opts);
      } catch (err) {
        if (err instanceof DwgReadCancelled) {
          this.log(err.message);
          return;
        }
        throw err;
      } finally {
        hide?.();
      }
      const { doc, report } = res;
      // 読み込んでいる間に、ブロックの編集を始めたり、図面を変えたりしていたら
      if (this.inBlockEditor()) return;
      if ((this.doc !== before || this.doc.version !== v0) && this.isDirty()) {
        if (!(await confirmAsk($t`読み込んでいる間に図面が変わりました。変更を捨てて ${name} を開きますか？`))) {
          this.log($t`${name} を開くのをやめました`);
          return;
        }
      }
      const xr = await this.resolveOnOpen(doc, path);
      this.filePath = path;
      this.setDocument(doc);
      this.logReport(doc, report, performance.now() - t0);
      for (const r of xr) this.log(r.message, r.ok ? undefined : 'error');
    } finally {
      this.opening = false;
    }
  }

  /**
   * 作図領域の上に「〜しています（○ 秒）［やめる］」の帯を出す。すぐ終わるときにちらつかないよう、少し待ってから出す。
   * 返す関数で帯を消す
   */
  private showBusy(text: string, cancel: (() => void) | null): () => void {
    const bar = this.busyBar;
    const start = performance.now();
    const label = el('span', 'busy-text');
    const tick = () => {
      label.textContent = $t`${text}（${Math.floor((performance.now() - start) / 1000)} 秒）`;
    };
    tick();
    bar.replaceChildren(label);
    if (cancel) {
      const b = el('button', 'busy-cancel');
      b.type = 'button';
      b.textContent = $t`やめる`;
      b.title = $t`読み込みをやめて、今の図面に戻る`;
      b.onclick = () => cancel();
      bar.append(b);
    }
    const timer = setInterval(tick, 1000);
    const show = setTimeout(() => (bar.hidden = false), 300);
    return () => {
      clearInterval(timer);
      clearTimeout(show);
      bar.hidden = true;
      bar.replaceChildren();
    };
  }

  // ===========================================================================
  // 外部参照
  // ===========================================================================

  /** 外部参照の参照先を、場所から読む（アプリ版だけ） */
  private readXref = (p: string): Promise<Uint8Array | null> => readFileIfExists(p);

  /** 開いた図面の外部参照を読み込む。Web 版ではファイルの場所が分からないので、知らせるだけ */
  private async resolveOnOpen(doc: CadDocument, path: string | null): Promise<XrefLoadResult[]> {
    const n = xrefBlocks(doc).length;
    if (!n) return [];
    if (isDesktop && path) return resolveXrefs(doc, path, this.readXref, { chain: [path.toLowerCase()] });
    return [
      {
        name: '',
        ok: false,
        message: $t`外部参照が ${n} 個あります。XR（外部参照）で選んで「再読み込み」を押し、参照先のファイルを選ぶと表示されます`,
      },
    ];
  }

  private startTool(t: Tool): void {
    if (this.tool) {
      this.tool.abandon();
      this.endTool();
    }
    this.tool = t;
    t.start();
    this.updateSnap();
    this.requestRender();
  }

  /** 自分自身と、参照先をたどる元にする図面の場所 */
  private xrefChain(): string[] {
    return this.filePath ? [this.filePath.toLowerCase()] : [];
  }

  /** 別の図面ファイルを外部参照として付け、置く場所を指定する（XA） */
  async attachXref(): Promise<void> {
    if (this.inBlockEditor()) return;
    try {
      const f = await openFileDialog(OPEN_ACCEPT);
      this.focusCommand();
      if (!f) return;
      const where = f.path ?? f.name;
      if (this.filePath && f.path && f.path.toLowerCase() === this.filePath.toLowerCase()) {
        this.log($t`今の図面そのものは外部参照にできません`, 'error');
        return;
      }
      // 同じファイルをすでに読み込んでいれば、それを使う
      let name = xrefBlocks(this.doc).find((b) => {
        const i = xrefInfoOf(b);
        return i.status === 'loaded' && (i.foundAt ?? i.path).toLowerCase() === where.toLowerCase();
      })?.name;
      if (!name) {
        name = xrefNameFor(this.doc, f.name);
        const ed = this.history.begin();
        const blk = newXrefBlock(name, where);
        ed.setBlock(name, blk);
        const r = await loadXrefBytes(this.doc, ed, blk, f.name, f.bytes, where, isDesktop ? this.readXref : null, this.xrefChain());
        this.history.record($t`外部参照のアタッチ`, ed);
        this.log(r.message, r.ok ? undefined : 'error');
        if (!r.ok) return;
      }
      this.startTool(new XrefInsertTool(this, name));
    } catch (err) {
      this.log($t`外部参照を付けられませんでした: ${(err as Error).message}`, 'error');
    }
  }

  /** 外部参照の管理画面（XR） */
  async xrefManager(): Promise<void> {
    if (this.inBlockEditor()) return;
    await openXrefDialog({
      rows: () =>
        xrefBlocks(this.doc).map((b) => {
          const i = xrefInfoOf(b);
          return {
            name: b.name,
            status: XREF_STATUS_LABEL[i.status],
            ok: i.status === 'loaded',
            refs: countReferences(this.doc, b.name),
            overlay: i.overlay,
            path: i.path,
            detail: i.message ?? (i.foundAt ? $t`読み込んだ場所: ${i.foundAt}` : isDesktop ? '' : $t`Web 版では、「再読み込み」で参照先のファイルを選びます`),
          };
        }),
      act: (a, name) => this.xrefAction(a, name),
      attach: () => void this.attachXref(),
    });
    this.focusCommand();
  }

  private async xrefAction(a: XrefAction, name: string): Promise<void> {
    const blk = this.doc.getBlock(name);
    if (!blk) return;
    // Web 版で参照先を選ぶときは、ボタンを押した直後にファイル選択を開く（待ちを挟むと開けない）
    const picking = a === 'path' || (a === 'reload' && !isDesktop) ? openFileDialog(OPEN_ACCEPT) : null;
    if (a === 'detach') {
      const n = countReferences(this.doc, name);
      if (!(await confirmAsk($t`外部参照「${name}」を解除しますか？参照している図形 ${n} 個も消えます（元に戻すで戻せます）。`))) return;
    }
    const ed = this.history.begin();
    let label = '';
    try {
      switch (a) {
        case 'reload': {
          label = $t`外部参照の再読み込み`;
          let r: XrefLoadResult;
          if (picking) {
            const f = await picking;
            if (!f) return;
            r = await loadXrefBytes(this.doc, ed, blk, f.name, f.bytes, f.path ?? f.name, null, this.xrefChain());
          } else r = await loadXref(this.doc, ed, blk, this.filePath, this.readXref, this.xrefChain());
          this.log(r.message, r.ok ? undefined : 'error');
          break;
        }
        case 'unload':
          label = $t`外部参照のアンロード`;
          clearXref(this.doc, ed, blk, 'unloaded');
          this.log($t`外部参照「${name}」をアンロードしました（再読み込みで戻ります）`);
          break;
        case 'path': {
          const f = await picking;
          if (!f) return;
          label = $t`外部参照の参照先の変更`;
          const nb = setXrefPath(ed, blk, f.path ?? f.name);
          const r = await loadXrefBytes(this.doc, ed, nb, f.name, f.bytes, f.path ?? f.name, isDesktop ? this.readXref : null, this.xrefChain());
          this.log(r.message, r.ok ? undefined : 'error');
          break;
        }
        case 'type': {
          label = $t`外部参照の種類の変更`;
          const i = xrefInfoOf(blk);
          ed.setBlock(name, { ...blk, flags: i.overlay ? blk.flags & ~8 : blk.flags | 8, xref: { ...i, overlay: !i.overlay } });
          this.log($t`外部参照「${name}」を${i.overlay ? $t`アタッチ` : $t`オーバーレイ`}にしました`);
          break;
        }
        case 'bind':
          label = $t`外部参照のバインド`;
          bindXref(this.doc, ed, blk);
          this.log($t`外部参照「${name}」をバインドしました（ふつうのブロックになりました。レイヤー名は「${name}$0$…」です）`);
          break;
        case 'detach': {
          label = $t`外部参照の解除`;
          const n = detachXref(this.doc, ed, blk);
          this.log($t`外部参照「${name}」を解除しました（参照していた図形 ${n} 個を消しました）`);
          break;
        }
      }
    } catch (err) {
      this.log($t`外部参照の操作に失敗しました: ${(err as Error).message}`, 'error');
    } finally {
      this.history.record(label || $t`外部参照`, ed);
    }
  }

  /** 保存ダイアログを開いているか（Ctrl+S の二重押しを防ぐ） */
  private saving = false;

  async saveFile(): Promise<void> {
    if (this.inBlockEditor()) return;
    if (this.saving) return;
    this.saving = true;
    try {
      const toDwg = dwgConverter();
      // DWG は ODA File Converter を呼べるアプリ版だけ
      const formats = toDwg ? SAVE_FORMATS : SAVE_FORMATS.filter((f) => f.id !== 'dwg');
      const choice = await chooseSaveFormat(this.doc, formats);
      if (!choice) return;
      const fmt = choice.format;
      if (fmt.id === 'dwg') {
        choice.options.toDwg = toDwg ?? undefined;
        this.log($t`ODA File Converter で DWG に変換しています…`);
      }
      const { bytes, warnings } = await fmt.write(this.doc, choice.options);
      const name = (this.doc.fileName.replace(/\.[^.]*$/, '') || $t`無題`) + '.' + fmt.ext;
      const saved = await saveFileDialog(bytes, name, fmt.label, fmt.ext, this.filePath);
      if (saved) {
        this.doc.fileName = saved.name;
        if (saved.path) this.filePath = saved.path;
        this.savedVersion = this.doc.version;
        this.updateTitle();
        this.log($t`保存しました: ${saved.path ?? saved.name}（${fmt.label}、${(bytes.length / 1024).toFixed(1)} KB）`);
        for (const w of warnings) this.log($t`  注意: ${w}`);
      }
    } catch (err) {
      this.log($t`保存できませんでした: ${(err as Error).message}`, 'error');
    } finally {
      this.saving = false;
      this.focusCommand();
    }
  }

  async newDocument(): Promise<void> {
    if (!(await this.confirmDiscard($t`新しい図面を作ります`))) return;
    this.filePath = null;
    this.setDocument(new CadDocument());
    this.log($t`新しい図面を作りました`);
    this.focusCommand();
  }

  setDocument(doc: CadDocument): void {
    this.blockEdit = null;
    this.updateBeditBar();
    this.activate(doc, new History(doc), doc.version);
    const b = entitiesBBox(doc.entities.filter((e) => !e.paperSpace), doc);
    this.origin = boxValid(b) ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 };
    this.zoomExtents();
    this.refreshPanels();
  }

  /** 図面を切り替える（表示・選択・元に戻すの記録を、その図面のものにする） */
  private activate(doc: CadDocument, history: History, savedVersion: number): void {
    this.tool?.abandon();
    this.tool = null;
    this.doc = doc;
    ensureLayouts(doc);
    // 線の太さの表示は、図面が持っていればそれに従い（AutoCAD と同じく図面ごと）、なければ今の設定を図面に覚えさせる
    if (doc.header.lwDisplay !== undefined && doc.header.lwDisplay !== this.settings.lwDisplay) {
      this.settings.lwDisplay = doc.header.lwDisplay;
      this.updateToggles();
    } else doc.header.lwDisplay = this.settings.lwDisplay;
    this.space = null;
    this.spaceViews.clear();
    this.vpEdit = null;
    this.paperModelDl = null;
    this.vpDls.clear();
    this.savedVersion = savedVersion;
    this.history = history;
    this.history.onChange = () => this.onDocChanged();
    this.selection = new Set();
    this.lastPoint = null;
    this.viewStack = [];
    this.snapped = null;
    this.gripCache = null;
    this.dl = null;
    this.selDl = null;
    this.resetPrompt();
  }

  // ===========================================================================
  // ブロックの編集（BEDIT・BSAVE・BCLOSE）
  // ===========================================================================

  /** 編集中のブロックの名前（編集中でなければ null） */
  blockEditName(): string | null {
    return this.blockEdit?.name ?? null;
  }

  /** ブロックの編集中ならできないことを知らせて true */
  private inBlockEditor(): boolean {
    if (!this.blockEdit) return false;
    this.log($t`ブロックの編集中はできません。先に BCLOSE（または上の「保存して閉じる」）でブロックの編集を閉じてください`, 'error');
    return true;
  }

  /** ブロックの編集を始める。中の図形を、基点が原点（0,0）に来るように開く */
  beditStart(name: string): void {
    if (this.blockEdit) {
      this.log($t`もうブロック「${this.blockEdit.name}」を編集しています。先に BCLOSE で閉じてください`, 'error');
      return;
    }
    const err = blockEditError(this.doc, name);
    if (err) {
      this.log(err, 'error');
      return;
    }
    this.exitViewport();
    const outer = this.doc;
    const blk = outer.getBlock(name)!;
    this.blockEdit = {
      name: blk.name,
      outer,
      history: this.history,
      savedVersion: this.savedVersion,
      space: this.space,
      spaceViews: new Map(this.spaceViews),
      view: { cx: this.view.cx, cy: this.view.cy, scale: this.view.scale },
      origin: this.origin,
    };
    const inner = openBlockDoc(outer, blk.name);
    this.activate(inner, new History(inner), inner.version);
    this.origin = { x: 0, y: 0 };
    this.zoomExtents();
    this.updateBeditBar();
    this.updateToggles();
    this.refreshPanels();
    this.requestRender();
    this.log($t`ブロック「${blk.name}」の編集を始めました（基点が原点 0,0 です）。ふつうのコマンドで直して、BCLOSE か上の「保存して閉じる」で終わります`);
    this.focusCommand();
  }

  /** 編集した中身を元の図面のブロックに入れる（元の図面の、1 回の元に戻す）。できなければ false */
  private async applyBlockEdit(): Promise<boolean> {
    const b = this.blockEdit!;
    let r;
    try {
      r = blockEditResult(b.outer, this.doc, b.name);
    } catch (err) {
      this.log((err as Error).message, 'error');
      return false;
    }
    let sync = false;
    if (r.attDefsChanged && attSyncChanges(b.outer, b.name).count > 0)
      sync = await confirmAsk($t`ブロック「${b.name}」の属性定義が変わりました。置いてあるブロック参照の属性も、新しい属性定義に合わせますか？（ATTSYNC と同じ。値は同じタグのものを残します）`);
    b.history.run($t`ブロックの編集`, (ed) => {
      for (const l of r.layers) ed.setLayer(l.name, l);
      for (const l of r.lineTypes) ed.setLineType(l.name, l);
      for (const x of r.blocks) ed.setBlock(x.name, x);
      ed.setBlock(b.name, r.block);
      if (sync) {
        const c = attSyncChanges(b.outer, b.name);
        ed.replace(c.pairs);
        for (const x of c.blocks) ed.setBlock(x.name, x);
      }
    });
    return true;
  }

  /** ブロックの編集を保存する（閉じない。BSAVE） */
  async beditSave(): Promise<void> {
    const b = this.blockEdit;
    if (!b) {
      this.log($t`ブロックの編集中ではありません（BEDIT で始めます）`, 'error');
      return;
    }
    if (this.doc.version === this.savedVersion) {
      this.log($t`ブロック「${b.name}」に変更はありません`);
      return;
    }
    if (!(await this.applyBlockEdit())) return;
    this.savedVersion = this.doc.version;
    this.updateTitle();
    this.log($t`ブロック「${b.name}」を保存しました（図面のブロック参照に反映しました）`);
    this.focusCommand();
  }

  /**
   * ブロックの編集を閉じる（BCLOSE）。save: true = 保存して閉じる、false = 保存せずに閉じる、null = 変更があれば聞く
   */
  async beditClose(save: boolean | null = null): Promise<void> {
    const b = this.blockEdit;
    if (!b) {
      this.log($t`ブロックの編集中ではありません（BEDIT で始めます）`, 'error');
      return;
    }
    if (this.tool) {
      this.tool.abandon();
      this.endTool();
    }
    const changed = this.doc.version !== this.savedVersion;
    if (changed && save === null) {
      save = await confirmAsk($t`ブロック「${b.name}」の変更を保存して閉じますか？`);
      if (!save && !(await confirmAsk($t`ブロック「${b.name}」の変更を捨てて閉じますか？`))) return;
    } else if (changed && save === false && !(await confirmAsk($t`ブロック「${b.name}」の変更を捨てて閉じますか？`))) return;
    if (changed && save && !(await this.applyBlockEdit())) return;
    if (this.blockEdit !== b) return;
    this.blockEdit = null;
    this.activate(b.outer, b.history, b.savedVersion);
    this.space = b.space;
    this.spaceViews = b.spaceViews;
    Object.assign(this.view, b.view);
    this.origin = b.origin;
    this.updateBeditBar();
    this.updateToggles();
    this.refreshPanels();
    this.requestRender();
    this.log(changed && save ? $t`ブロック「${b.name}」を保存して、ブロックの編集を閉じました` : $t`ブロック「${b.name}」の編集を閉じました`);
    this.focusCommand();
  }

  /** ブロックの編集中の帯（名前と、保存・閉じるボタン） */
  private updateBeditBar(): void {
    const bar = this.beditBar;
    const b = this.blockEdit;
    bar.hidden = !b;
    this.els.canvas.parentElement!.classList.toggle('bedit', !!b);
    bar.replaceChildren();
    if (!b) return;
    bar.appendChild(el('span', 'bedit-name', $t`ブロックの編集: ${b.name}`));
    const btn = (label: string, title: string, fn: () => void): void => {
      const x = el('button', undefined, label);
      x.type = 'button';
      x.title = title;
      x.addEventListener('click', fn);
      bar.appendChild(x);
    };
    btn($t`保存`, $t`ブロックを保存して、編集を続ける（BSAVE）`, () => void this.beditSave());
    btn($t`保存して閉じる`, $t`ブロックを保存して、元の図面に戻る（BCLOSE）`, () => void this.beditClose(true));
    btn($t`保存せずに閉じる`, $t`変更を捨てて、元の図面に戻る`, () => void this.beditClose(false));
  }

  private logReport(doc: CadDocument, r: ImportReport, ms: number): void {
    const total = doc.entities.length;
    this.log($t`読み込み完了: ${doc.fileName}（${r.format} ${r.version}、文字コード ${r.encoding}）図形 ${total} 個、レイヤー ${doc.layers.size} 個、ブロック ${doc.blocks.size} 個、${(ms / 1000).toFixed(2)} 秒`);
    const un = Object.entries(r.unsupported);
    if (un.length) this.log($t`未対応のため読み飛ばした図形: ${un.map(([k, v]) => $t`${k} ${v}個`).join('、')}`, 'error');
    for (const w of r.warnings) this.log(w);
  }

  // ===========================================================================
  // 印刷・PDF
  // ===========================================================================

  /** 前回の印刷の設定（同じ図面のあいだは、範囲なども引き継ぐ） */
  private plotSettings: { doc: CadDocument; space: string | null; settings: PlotSettings } | null = null;
  /** 印刷画面を開いているか（Ctrl+P の二重押しを防ぐ） */
  private printing = false;

  async printDrawing(primary: 'print' | 'pdf' | 'svg' | 'hpgl' = 'print'): Promise<void> {
    if (this.inBlockEditor()) return;
    if (this.printing) return;
    this.printing = true;
    try {
      const rec = recordDrawing(this.doc, this.measure, this.space);
      if (!boxValid(rec.extents)) {
        this.log($t`印刷する図形がありません`, 'error');
        return;
      }
      const prev = this.plotSettings;
      let settings: PlotSettings;
      if (prev?.doc === this.doc && prev.space === this.space) settings = prev.settings;
      else {
        const def = defaultPlotSettings(rec);
        // 別の図面でも、色・線の太さ・余白・印刷スタイル表（CTB）は前回の選択を引き継ぐ。初めてなら前回起動時の CTB
        settings = prev
          ? { ...def, mono: prev.settings.mono, lineWidth: prev.settings.lineWidth, margin: prev.settings.margin, ctb: prev.settings.ctb, objectLineweights: prev.settings.objectLineweights }
          : { ...def, ctb: selectedTable() };
      }
      const metrics = canvasGlyphMetrics();
      for (;;) {
        // アプリ版は、プリンターと用紙を指定して直接印刷できる（一覧は画面を出しながら読む）
        const printers = isDesktop && primary === 'print' ? import('./desktop.ts').then((d) => d.listPrinters()).catch(() => null) : null;
        const choice = await openPrintDialog(rec, settings, { primary, viewBox: this.viewBox(), metrics, printers });
        if (!choice) return;
        settings = choice.settings;
        this.plotSettings = { doc: this.doc, space: this.space, settings };
        if (choice.action === 'pickWindow') {
          const box = await this.pickWindow($t`印刷範囲`);
          if (box === 'abandon') return;
          if (box) settings = { ...settings, area: 'window', window: box };
          else if (!settings.window) settings = { ...settings, area: 'extents' };
          this.plotSettings = { doc: this.doc, space: this.space, settings };
          continue;
        }
        if (choice.action === 'print') {
          const page = layoutPlot(rec, settings, metrics);
          if (!page) return;
          const paper = `${paperDef(settings.paper).label} ${settings.landscape ? $t`横` : $t`縦`}`;
          if (choice.printer) {
            const copies = choice.copies ?? 1;
            this.log($t`${choice.printer} へ送っています…`);
            await printPageTo(page, choice.printer, copies, !settings.ctb && settings.mono);
            this.log($t`${choice.printer} へ送りました（${paper}・${copies} 部）`);
          } else {
            await printPage(page);
            this.log($t`印刷画面を開きました（${paper}）`);
          }
        } else if (choice.action === 'svg') await this.saveSvg(rec, settings, metrics);
        else if (choice.action === 'hpgl') await this.saveHpgl(rec, settings);
        else await this.savePdf(rec, settings);
        return;
      }
    } catch (err) {
      this.log($t`印刷できませんでした: ${(err as Error).message}`, 'error');
    } finally {
      this.printing = false;
      this.focusCommand();
    }
  }

  private async savePdf(rec: RecordedDrawing, settings: PlotSettings): Promise<void> {
    const font = await loadPdfFont();
    const page = layoutPlot(rec, settings, font ? font.metrics() : MONO_METRICS);
    if (!page) return;
    const bytes = await writePdf([page], font);
    const name = (this.doc.fileName.replace(/\.[^.]*$/, '') || $t`無題`) + '.pdf';
    const saved = await saveFileDialog(bytes, name, 'PDF', 'pdf', this.filePath);
    if (!saved) return;
    this.log($t`PDF を保存しました: ${saved.path ?? saved.name}（${(bytes.length / 1024).toFixed(1)} KB）`);
    if (!font) this.log($t`  注意: 日本語フォントを埋め込めなかったため、PDF を開くパソコンの MS ゴシックで表示されます`);
  }

  private async saveSvg(rec: RecordedDrawing, settings: PlotSettings, metrics: GlyphMetrics): Promise<void> {
    // SVG の文字は、開くパソコンのフォントで表示される。画面と同じフォントの寸法で置く
    const page = layoutPlot(rec, settings, metrics);
    if (!page) return;
    const bytes = writeSvg(page);
    const name = (this.doc.fileName.replace(/\.[^.]*$/, '') || $t`無題`) + '.svg';
    const saved = await saveFileDialog(bytes, name, 'SVG', 'svg', this.filePath);
    if (!saved) return;
    this.log($t`SVG を保存しました: ${saved.path ?? saved.name}（${(bytes.length / 1024).toFixed(1)} KB）`);
  }

  private async saveHpgl(rec: RecordedDrawing, settings: PlotSettings): Promise<void> {
    // HPGL の文字はプロッターの字で描かれる。字の幅は半角 = 高さの半分として置く
    const page = layoutPlot(rec, settings, MONO_METRICS);
    if (!page) return;
    const bytes = writeHpgl(page);
    const name = (this.doc.fileName.replace(/\.[^.]*$/, '') || $t`無題`) + '.plt';
    const saved = await saveFileDialog(bytes, name, 'HPGL', 'plt', this.filePath);
    if (!saved) return;
    this.log($t`HPGL を保存しました: ${saved.path ?? saved.name}（${(bytes.length / 1024).toFixed(1)} KB）`);
  }

  /** 範囲を窓で指定してもらう（Esc なら null、別のコマンドに切り替わったら 'abandon'） */
  private pickWindow(label: string): Promise<BBox | null | 'abandon'> {
    return new Promise((resolve) => {
      if (this.tool) {
        this.tool.abandon();
        this.endTool();
      }
      const t = new PickWindowTool(this, label, resolve);
      this.tool = t;
      t.start();
      this.updateSnap();
      this.requestRender();
      this.focusCommand();
    });
  }

  // ===========================================================================
  // まとめて変換
  // ===========================================================================

  private batchOpen = false;
  /** まとめて変換の画面を開いている間の、ドロップされたファイルの受け口 */
  private dropSink: ((paths: string[]) => void) | null = null;

  async batchConvert(): Promise<void> {
    if (this.batchOpen) return;
    this.batchOpen = true;
    try {
      await openBatchDialog({
        measure: this.measure,
        setDropSink: (fn) => {
          this.dropSink = fn;
        },
        log: (text, kind) => this.log(text, kind),
      });
    } finally {
      this.batchOpen = false;
      this.focusCommand();
    }
  }

  /** アプリ版でファイルがドロップされた */
  dropPaths(paths: string[]): void {
    if (this.dropSink) this.dropSink(paths);
    else if (paths[0]) void this.loadPath(paths[0]);
  }

  /** 今の画面に見えている範囲（図面の座標） */
  private viewBox(): BBox {
    return boxFromPoints(this.view.toWorld(0, 0), this.view.toWorld(this.view.width, this.view.height));
  }

  // ===========================================================================
  // レイヤー操作（パネルから呼ばれる）
  // ===========================================================================

  setCurrentLayer(name: string): void {
    if (isXrefDependent(this.doc, name)) {
      this.log($t`外部参照のレイヤー「${name}」は、現在のレイヤーにできません`, 'error');
      this.refreshPanels();
      return;
    }
    this.doc.currentLayer = name;
    this.refreshPanels();
  }

  updateLayer(name: string, change: Partial<Layer>): void {
    const L = this.doc.getLayer(name);
    if (!L) return;
    this.commit($t`レイヤー変更`, (ed) => ed.setLayer(name, { ...L, ...change }));
  }

  /**
   * レイヤーの設定画面の結果をまとめて反映する（1 回の「元に戻す」）。
   * loadLineTypes = 図面に読み込む線種（同じ名前があれば置き換える）
   */
  applyLayerSettings(name: string, change: Partial<Layer>, loadLineTypes: LineTypeDef[] = []): void {
    const L = this.doc.getLayer(name);
    if (!L) return;
    this.commit($t`レイヤー変更`, (ed) => {
      for (const lt of loadLineTypes) ed.setLineType(lt.name, lt);
      if (Object.keys(change).length) ed.setLayer(name, { ...L, ...change });
    });
    if (loadLineTypes.length) this.log($t`線種を ${loadLineTypes.length} 個読み込みました: ${loadLineTypes.map((l) => l.name).join(', ')}`);
  }

  /** 線種の管理（LINETYPE・LT）。読み込み・削除・線種の尺度をまとめて反映する（1 回の「元に戻す」） */
  async linetypeManager(): Promise<void> {
    const r = await openLinetypeManager(this.doc, (msg) => this.log(msg, 'error'));
    if (r) {
      this.commit($t`線種の管理`, (ed) => {
        for (const n of r.remove) ed.setLineType(n, null);
        for (const lt of r.load) ed.setLineType(lt.name, lt);
        if (r.ltScale !== this.doc.header.ltScale) ed.setLtScale(r.ltScale);
      });
      if (r.load.length) this.log($t`線種を ${r.load.length} 個読み込みました: ${r.load.map((l) => l.name).join(', ')}`);
      if (r.remove.length) this.log($t`線種を ${r.remove.length} 個削除しました: ${r.remove.join(', ')}`);
    }
    this.focusCommand();
  }

  addLayer(name: string): void {
    if (this.doc.getLayer(name)) {
      this.log($t`レイヤー「${name}」はすでにあります`, 'error');
      return;
    }
    this.commit($t`レイヤー作成`, (ed) =>
      ed.setLayer(name, { name, color: 7, lineType: 'CONTINUOUS', visible: true, frozen: false, locked: false }),
    );
    this.setCurrentLayer(name);
  }

  // ===========================================================================
  // 表示の切り替え
  // ===========================================================================

  toggle(name: 'snap' | 'ortho' | 'grid' | 'lw' | 'bg'): void {
    if (name === 'lw') {
      this.toggleLineweights();
      return;
    }
    if (name === 'bg') this.settings.dark = !this.settings.dark;
    else this.settings[name] = !this.settings[name];
    const labels = { snap: $t`スナップ`, ortho: $t`直交モード`, grid: $t`グリッド` } as const;
    if (name !== 'bg') this.log(`${labels[name]}: ${this.settings[name] ? $t`オン` : $t`オフ`}`);
    this.updateToggles();
    this.updateSnap();
    this.selDl = null;
    this.requestRender();
  }

  /** 線の太さを画面に表示する・しない（LWDISPLAY）。図面にも覚えさせ（DXF 2000 以降の保存で $LWDISPLAY に書く）、次に起動したときも使う */
  toggleLineweights(): void {
    this.setLwDisplay(!this.settings.lwDisplay);
    this.log($t`線の太さの表示: ${this.settings.lwDisplay ? $t`オン` : $t`オフ`}`);
  }

  private setLwDisplay(on: boolean): void {
    this.settings.lwDisplay = on;
    this.doc.header.lwDisplay = on;
    saveLwDisplay(on);
    this.updateToggles();
    this.requestRender();
  }

  /** 線の太さを表示するときの、描く関数への指定（モデルは画面の拡大に関係なく一定、レイアウトは用紙の 1 mm に合わせる） */
  private lwOpts(): { lwPxPerMm?: number; lwRound?: boolean } {
    if (!this.settings.lwDisplay) return {};
    return this.space !== null ? { lwPxPerMm: this.view.scale } : { lwPxPerMm: MODEL_LW_PX_PER_MM, lwRound: true };
  }

  private updateToggles(): void {
    const t = this.els.toggles;
    t.lw.classList.toggle('on', this.settings.lwDisplay);
    t.snap.classList.toggle('on', this.settings.snap);
    t.ortho.classList.toggle('on', this.settings.ortho);
    t.grid.classList.toggle('on', this.settings.grid);
    t.bg.textContent = this.settings.dark ? $t`背景: 黒` : $t`背景: 白`;
    document.documentElement.dataset.canvas = this.settings.dark ? 'dark' : 'light';
  }

  // ===========================================================================
  // 内部処理
  // ===========================================================================

  private onDocChanged(): void {
    // 元に戻すなどでレイアウトがなくなった・ビューポートが変わったとき
    if (this.vpEdit && !this.doc.entities.includes(this.vpEdit.orig)) this.vpEdit = null;
    if (this.space !== null && !findLayout(this.doc, this.space)) {
      this.space = null;
      this.dl = null;
      this.zoomExtents();
    }
    const ids = new Set(this.doc.entities.map((e) => e.id));
    for (const id of [...this.selection]) if (!ids.has(id)) this.selection.delete(id);
    this.selDl = null;
    this.refreshPanels();
    this.requestRender();
  }

  refreshPanels(): void {
    this.renderTabs();
    this.layersPanel.render();
    this.propsPanel.render();
    this.updateInfo();
    this.updateTitle();
  }

  private updateInfo(): void {
    const n = this.doc.entities.length;
    this.els.info.textContent = $t`図形 ${n.toLocaleString()} 個${this.selection.size ? $t` ／ 選択 ${this.selection.size} 個` : ''}`;
  }

  private updateTitle(): void {
    // 保存していない変更があれば「*」を付ける
    const name = (this.blockEdit ? $t`ブロックの編集: ${this.blockEdit.name} — ` : '') + this.doc.fileName + (this.isDirty() ? ' *' : '');
    this.els.title.textContent = name;
    document.title = `${name} - originalCAD`;
    if (isDesktop) void import('./desktop.ts').then((d) => d.setWindowTitle(document.title));
  }

  /** ファイルを画面の上に持ってきているときの表示 */
  setDropping(on: boolean): void {
    this.els.canvas.parentElement!.classList.toggle('dragging', on);
  }

  private resetPrompt(): void {
    this.setPrompt($t`コマンド:`);
  }

  focusCommand(): void {
    this.els.cmdInput.focus({ preventScroll: true });
  }

  private isVisible(e: Entity): boolean {
    if (!inSpace(e, this.space)) return false;
    const L = this.doc.getLayer(e.layer);
    return !L || (L.visible && !L.frozen);
  }

  private isSelectable(e: Entity): boolean {
    if (!this.isVisible(e)) return false;
    return !this.doc.getLayer(e.layer)?.locked;
  }

  edgeEntities(): Entity[] {
    return [...this.visibleEntities()];
  }

  private *visibleEntities(): Iterable<Entity> {
    for (const e of this.doc.entities) if (this.isVisible(e)) yield e;
  }

  private *selectable(): Iterable<Entity> {
    for (const e of this.doc.entities) if (this.isSelectable(e)) yield e;
  }

  private effectivePoint(): Vec2 {
    if (this.snapped) return this.snapped.p;
    const b = this.tool?.base();
    if (this.settings.ortho && b) return orthoConstrain(b, this.cursorWorld);
    return this.cursorWorld;
  }

  private updateSnap(): void {
    if (this.tool && this.tool.wantsPoint() && this.settings.snap && this.cursorScreen) {
      this.snapped = findSnap(this.doc, this.visibleEntities(), this.cursorWorld, 10 / this.view.scale);
    } else this.snapped = null;
  }

  private screenPos(e: MouseEvent): Vec2 {
    const r = this.els.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private setupCanvas(): void {
    const cv = this.els.canvas;
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(cv.parentElement!);
    this.resize();

    cv.addEventListener('pointerdown', (e) => {
      const sp = this.screenPos(e);
      cv.setPointerCapture(e.pointerId);
      // マウスを動かさずにクリックした場合にも、クリックした位置を使う
      if (!this.cursorScreen || this.cursorScreen.x !== sp.x || this.cursorScreen.y !== sp.y) {
        this.cursorScreen = sp;
        this.cursorWorld = this.view.toWorld(sp.x, sp.y);
        this.updateSnap();
      }
      if (e.button === 1) {
        e.preventDefault();
        const inVp = !!this.vpEdit && boxContains(viewportBox(this.vpEdit.cur), this.cursorWorld);
        if (e.detail === 2) {
          if (inVp) this.fitActiveViewport();
          else this.zoomExtents();
          return;
        }
        this.drag = { sx: sp.x, sy: sp.y, button: 1, moved: false, shift: false, vp: inVp };
        cv.style.cursor = 'grabbing';
        return;
      }
      if (e.button !== 0) return;
      if (this.vpEdit && !this.tool) {
        // ビューポートの中を動かしている間は、図形を選ばない
        return;
      }
      // 選んだ図形のグリップをクリックしたら、グリップ編集を始める（そのままドラッグして離してもよい）。
      // Shift を押しながらクリックしたグリップは赤（ホット）にしておき、ストレッチで一緒に動かす
      if (!this.tool) {
        const gp = this.gripAt(sp);
        if (gp) {
          const tol = 1e-9 * (1 + Math.abs(gp.x) + Math.abs(gp.y));
          const hots = this.currentHotGrips();
          if (e.shiftKey) {
            const i = hots.findIndex((h) => sameGrip(h, gp, tol));
            const pts = i >= 0 ? hots.filter((_, j) => j !== i) : [...hots, gp];
            this.hotGrips = { key: this.gripKey(), pts };
            this.requestRender();
            return;
          }
          this.hotGrips = { key: '', pts: [] };
          this.startTool(new GripTool(this, gp, tol, hots));
          this.drag = { sx: sp.x, sy: sp.y, button: 0, moved: false, shift: false, grip: true };
          return;
        }
      }
      const t = this.tool;
      if (t && !t.selecting) {
        t.point(t.wantsPoint() ? this.effectivePoint() : this.cursorWorld);
        this.afterInput();
        return;
      }
      this.drag = { sx: sp.x, sy: sp.y, button: 0, moved: false, shift: e.shiftKey };
    });

    cv.addEventListener('pointermove', (e) => {
      const sp = this.screenPos(e);
      if (this.drag?.button === 1) {
        if (this.drag.vp) this.panActiveViewport(sp.x - this.drag.sx, sp.y - this.drag.sy);
        else this.view.pan(sp.x - this.drag.sx, sp.y - this.drag.sy);
        this.drag.sx = sp.x;
        this.drag.sy = sp.y;
      } else if (this.drag?.button === 0 && !this.drag.moved) {
        if (Math.hypot(sp.x - this.drag.sx, sp.y - this.drag.sy) > 4) this.drag.moved = true;
      }
      this.cursorScreen = sp;
      this.cursorWorld = this.view.toWorld(sp.x, sp.y);
      this.updateSnap();
      const p = this.effectivePoint();
      this.els.coords.textContent = `X ${fmtCoord(p.x)}   Y ${fmtCoord(p.y)}`;
      this.requestRender();
    });

    cv.addEventListener('pointerup', (e) => {
      const sp = this.screenPos(e);
      const d = this.drag;
      this.drag = null;
      cv.style.cursor = '';
      if (e.button === 2) {
        // 右クリック = Enter
        this.submit('');
        this.focusCommand();
        return;
      }
      if (d?.grip) {
        // グリップをドラッグして離したら、そこへ動かす
        if (d.moved && this.tool instanceof GripTool) {
          this.tool.point(this.effectivePoint());
          this.afterInput();
        }
      } else if (d?.button === 0) {
        const shift = d.shift || e.shiftKey;
        if (d.moved) {
          const a = this.view.toWorld(d.sx, d.sy);
          const b = this.view.toWorld(sp.x, sp.y);
          this.windowSelect(a, b, sp.x < d.sx, shift);
        } else this.clickSelect(this.view.toWorld(sp.x, sp.y), shift);
      }
      this.focusCommand();
      this.requestRender();
    });

    cv.addEventListener('dblclick', (e) => {
      const sp = this.screenPos(e);
      const p = this.view.toWorld(sp.x, sp.y);
      if (this.space !== null && !this.tool) {
        if (this.vpEdit) {
          if (!boxContains(viewportBox(this.vpEdit.cur), p)) this.exitViewport();
          return;
        }
        const hit = this.pick(p);
        const v = !hit || hit.type === 'viewport' ? this.viewportAt(p) : null;
        if (v) {
          this.enterViewport(v);
          return;
        }
      }
      this.editByDoubleClick(p);
    });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerleave', () => {
      if (this.drag) return;
      this.cursorScreen = null;
      this.snapped = null;
      this.requestRender();
    });
    cv.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const sp = this.screenPos(e);
        const wp = this.view.toWorld(sp.x, sp.y);
        if (this.vpEdit && boxContains(viewportBox(this.vpEdit.cur), wp)) this.zoomActiveViewport(wp, e.deltaY < 0 ? 1.25 : 0.8);
        else {
          // 続けて回したホイールは 1 回の表示の変更として覚える
          if (performance.now() - this.lastWheelPush > 800) this.pushView();
          this.lastWheelPush = performance.now();
          this.view.zoomAt(sp.x, sp.y, e.deltaY < 0 ? 1.25 : 0.8);
        }
        this.cursorWorld = this.view.toWorld(sp.x, sp.y);
        this.updateSnap();
        this.requestRender();
      },
      { passive: false },
    );

    const wrap = cv.parentElement!;
    wrap.addEventListener('dragover', (e) => {
      e.preventDefault();
      wrap.classList.add('dragging');
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('dragging'));
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      wrap.classList.remove('dragging');
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.loadFile(f);
    });
  }

  private clickSelect(p: Vec2, remove: boolean): void {
    const e = this.pick(p);
    if (!e) return;
    const s = new Set(this.selection);
    if (remove) s.delete(e.id);
    else s.add(e.id);
    this.setSelection(s);
  }

  private windowSelect(a: Vec2, b: Vec2, crossing: boolean, remove: boolean): void {
    const rect = boxFromPoints(a, b);
    const s = new Set(this.selection);
    for (const e of this.selectable()) {
      if (entityInRect(e, rect, crossing, this.doc)) {
        if (remove) s.delete(e.id);
        else s.add(e.id);
      }
    }
    this.setSelection(s);
  }

  private setupKeyboard(): void {
    const input = this.els.cmdInput;
    window.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement;
      // ダイアログを開いている間は、ダイアログ自身のキー操作（Esc で閉じるなど）に任せる
      if (target.closest?.('dialog') || document.querySelector('dialog[open]')) return;
      const inCmd = target === input;
      const inOther = !inCmd && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName);
      if (inOther) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === 'F3' || e.key === 'F7' || e.key === 'F8') {
        e.preventDefault();
        this.toggle(e.key === 'F3' ? 'snap' : e.key === 'F7' ? 'grid' : 'ortho');
        return;
      }
      if (ctrl && !input.value) {
        const k = e.key.toLowerCase();
        const actions: Record<string, () => void> = {
          z: () => this.undo(),
          y: () => this.redo(),
          o: () => void this.openFile(),
          s: () => void this.saveFile(),
          p: () => void this.printDrawing('print'),
          a: () => this.selectAll(),
          c: () => this.runCommandById('copyclip'),
          v: () => this.runCommandById('pasteclip'),
        };
        if (actions[k]) {
          e.preventDefault();
          actions[k]();
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        input.value = '';
        if (this.vpEdit && !this.tool) this.exitViewport();
        else if (this.tool) this.cancelTool();
        else if (this.selection.size) this.setSelection([]);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !input.value && !this.tool) {
        if (e.key === 'Delete' && this.selection.size) {
          e.preventDefault();
          this.runCommandById('erase');
        }
        return;
      }
      if (inCmd) {
        if (e.key === 'Enter' || (e.key === ' ' && !this.tool?.acceptsSpace && !e.isComposing)) {
          if (e.isComposing) return; // 日本語変換中の Enter は確定に使う
          e.preventDefault();
          this.submit(input.value);
        }
        return;
      }
      // どこにいても、文字を打てばコマンドラインに入力される
      if (e.key.length === 1 && !ctrl && !e.altKey) input.focus({ preventScroll: true });
    });
  }

  private resize(): void {
    const wrap = this.els.canvas.parentElement!;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w <= 0 || h <= 0) return;
    this.dpr = window.devicePixelRatio || 1;
    this.els.canvas.width = Math.round(w * this.dpr);
    this.els.canvas.height = Math.round(h * this.dpr);
    this.els.canvas.style.width = `${w}px`;
    this.els.canvas.style.height = `${h}px`;
    this.view.width = w;
    this.view.height = h;
    if (!this.sized) {
      this.sized = true;
      this.zoomExtents();
    }
    this.render();
  }

  requestRender(): void {
    if (this.frameRequested) return;
    this.frameRequested = true;
    requestAnimationFrame(() => {
      this.frameRequested = false;
      this.render();
    });
  }

  // ===========================================================================
  // 描画
  // ===========================================================================

  private render(): void {
    const g = this.g;
    const { view, dpr } = this;
    const dark = this.isDark();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = this.space !== null ? (this.settings.dark ? '#3b4048' : '#c4c8ce') : dark ? '#1b1f24' : '#ffffff';
    g.fillRect(0, 0, view.width, view.height);
    if (this.space !== null) this.drawPaper();
    if (this.settings.grid) this.drawGrid();

    const key = `${this.doc.version}|${dark}|${this.space}`;
    if (!this.dl || this.dlKey !== key) {
      const list = this.doc.entities.filter((e) => inSpace(e, this.space));
      this.dl = buildDisplayList(this.doc, list, { dark, origin: this.space !== null ? { x: 0, y: 0 } : this.origin, measure: this.measure });
      this.dlKey = key;
    }
    const lwo = this.lwOpts();
    drawDisplayList(g, view, this.dl, { dpr, ...lwo });
    if (this.vpEdit) this.drawActiveViewportFrame();
    if (this.blockEdit) this.drawBlockBase();

    if (this.selection.size) {
      if (!this.selDl)
        this.selDl = buildDisplayList(this.doc, this.selectedEntities(), {
          dark,
          origin: this.origin,
          override: HIGHLIGHT,
          measure: this.measure,
        });
      drawDisplayList(g, view, this.selDl, { dpr, lineWidthPx: 2.5, ...lwo });
    }

    if (this.tool && this.cursorScreen && !this.tool.selecting) {
      const ents = this.tool.preview(this.effectivePoint());
      if (ents.length) {
        const pdl = buildDisplayList(this.doc, ents, { dark, origin: this.origin, override: PREVIEW, measure: this.measure });
        drawDisplayList(g, view, pdl, { dpr, ...lwo });
      }
    }

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawSelectionWindow();
    this.drawGrips();
    this.drawSnapMarker();
    this.drawCursor();
  }

  // ===========================================================================
  // レイアウト（ペーパー空間）
  // ===========================================================================

  /** ブロックの編集中の基点（原点）の印 */
  private drawBlockBase(): void {
    const g = this.g;
    const s = this.view.toScreen({ x: 0, y: 0 });
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.strokeStyle = '#ff9f1a';
    g.fillStyle = '#ff9f1a';
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(s.x, s.y, 6, 0, Math.PI * 2);
    g.moveTo(s.x - 12, s.y);
    g.lineTo(s.x + 12, s.y);
    g.moveTo(s.x, s.y - 12);
    g.lineTo(s.x, s.y + 12);
    g.stroke();
    g.font = '12px sans-serif';
    g.fillText($t`基点`, s.x + 9, s.y - 9);
  }

  /** 黒い背景で描くか（レイアウトは白い用紙なので、いつも白地の色で描く） */
  private isDark(): boolean {
    return this.settings.dark && this.space === null;
  }

  currentLayout(): LayoutDef | undefined {
    return this.space === null ? undefined : findLayout(this.doc, this.space);
  }

  /** モデル空間の図形（表示しているレイヤーのもの）の範囲 */
  modelExtents(): BBox | null {
    const list = this.doc.entities.filter((e) => {
      if (e.paperSpace) return false;
      const L = this.doc.getLayer(e.layer);
      return !L || (L.visible && !L.frozen);
    });
    const b = entitiesBBox(list, this.doc);
    return boxValid(b) ? b : null;
  }

  private spaceKey(space: string | null): string {
    return space === null ? '\u0000model' : layerKey(space);
  }

  /** タブの切り替え（null = モデル） */
  switchSpace(space: string | null): void {
    if (this.inBlockEditor()) return;
    if (this.spaceKey(space) === this.spaceKey(this.space)) return;
    this.exitViewport();
    if (this.tool) {
      this.tool.abandon();
      this.endTool();
    }
    this.spaceViews.set(this.spaceKey(this.space), { cx: this.view.cx, cy: this.view.cy, scale: this.view.scale });
    this.space = space;
    this.selection = new Set();
    this.selDl = null;
    this.dl = null;
    this.snapped = null;
    const v = this.spaceViews.get(this.spaceKey(space));
    if (v) Object.assign(this.view, v);
    else this.zoomExtents();
    this.refreshPanels();
    this.updateToggles();
    this.requestRender();
    if (space !== null && !this.doc.entities.some((e) => e.type === 'viewport' && inSpace(e, space)))
      this.log($t`このレイアウトにはビューポートがありません。MV（ビューポート作成）で用紙の上に四角を描くと、モデルを表示できます`);
    this.focusCommand();
  }

  private renderTabs(): void {
    const t = this.tabsEl;
    t.replaceChildren();
    // ブロックの編集中は、モデル・レイアウトの切り替えはしない
    if (this.blockEdit) return;
    const tab = (label: string, space: string | null): void => {
      const b = el('button', 'layout-tab', label);
      b.type = 'button';
      if (this.spaceKey(space) === this.spaceKey(this.space)) b.classList.add('on');
      b.addEventListener('click', () => this.switchSpace(space));
      if (space !== null) {
        b.title = $t`${label}（ダブルクリック・右クリックで用紙の設定・名前の変更・削除）`;
        const open = (e: Event): void => {
          e.preventDefault();
          void this.layoutSettings(space);
        };
        b.addEventListener('dblclick', open);
        b.addEventListener('contextmenu', open);
      } else b.title = $t`モデル空間（実寸で描く所）`;
      t.appendChild(b);
    };
    tab($t`モデル`, null);
    for (const L of this.doc.layouts) tab(L.name, L.name);
    const add = el('button', 'layout-tab add', $t`＋`);
    add.type = 'button';
    add.title = $t`レイアウトを追加`;
    add.addEventListener('click', () => this.addLayout());
    t.appendChild(add);
  }

  /** レイアウトを追加する（A3 横。用紙いっぱいのビューポートを 1 つ置き、モデル全体を表示する） */
  addLayout(): void {
    if (this.inBlockEditor()) return;
    const name = newLayoutName(this.doc);
    const L = newLayout(name);
    const m = this.modelExtents();
    const vp: ViewportEntity = {
      ...baseProps(this.doc.currentLayer),
      paperSpace: true,
      layout: name,
      type: 'viewport',
      c: { x: L.paperX + L.paperW / 2, y: L.paperY + L.paperH / 2 },
      w: L.paperW - 20,
      h: L.paperH - 20,
      viewCenter: { x: 0, y: 0 },
      viewHeight: L.paperH - 20,
      twist: 0,
      on: true,
    };
    this.commit($t`レイアウトの追加`, (ed) => {
      ed.setLayouts([...this.doc.layouts, L]);
      ed.add(m ? fitViewport(vp, m) : vp);
    });
    this.log($t`レイアウト「${name}」を追加しました（A3 横）。タブのダブルクリックで用紙を変えられます`);
    this.switchSpace(name);
  }

  /** レイアウトの設定（名前・用紙・削除） */
  async layoutSettings(name?: string): Promise<void> {
    if (this.inBlockEditor()) return;
    const target = name ?? this.space;
    const L = target === null || target === undefined ? undefined : findLayout(this.doc, target);
    if (!L) {
      this.log($t`下のタブでレイアウトを選んでから使ってください（タブのダブルクリックでも開けます）`, 'error');
      return;
    }
    this.exitViewport();
    const others = this.doc.layouts.filter((x) => x !== L).map((x) => x.name);
    const r = await openLayoutDialog(L, others, { title: $t`レイアウトの設定（${L.name}）`, canDelete: this.doc.layouts.length > 1 });
    this.focusCommand();
    if (!r || !this.doc.layouts.includes(L)) return;
    const ents = this.doc.entities.filter((e) => inSpace(e, L.name));
    if (r.action === 'delete') {
      if (this.spaceKey(this.space) === this.spaceKey(L.name)) this.switchSpace(null);
      this.commit($t`レイアウトの削除`, (ed) => {
        ed.remove(...ents);
        ed.setLayouts(this.doc.layouts.filter((x) => x !== L));
      });
      this.log($t`レイアウト「${L.name}」を削除しました（元に戻すで戻せます）`);
      return;
    }
    const renamed = r.name !== L.name;
    const wasCurrent = this.spaceKey(this.space) === this.spaceKey(L.name);
    this.commit($t`レイアウトの設定`, (ed) => {
      if (renamed) ed.replace(ents.map((e) => [e, { ...e, layout: r.name }]));
      ed.setLayouts(this.doc.layouts.map((x) => (x === L ? { ...x, name: r.name, paperW: r.paperW, paperH: r.paperH, paperName: r.paperName } : x)));
    });
    if (renamed && wasCurrent) {
      this.space = r.name;
      this.dl = null;
      this.refreshPanels();
    }
    this.requestRender();
  }

  /** ビューポートを作る（MV） */
  viewportTool(): ViewportTool | void {
    if (this.space === null) {
      this.log($t`ビューポートはレイアウトで作ります。下のタブでレイアウトを選んでください`, 'error');
      return;
    }
    return new ViewportTool(this);
  }

  /** その点を含むビューポート（いちばん上のもの） */
  private viewportAt(p: Vec2): ViewportEntity | null {
    const list = this.doc.entities;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (e.type === 'viewport' && this.isVisible(e) && e.on && boxContains(viewportBox(e), p)) return e;
    }
    return null;
  }

  /** ビューポートの中に入る（MS）。v を省くと、選んでいるもの・1 つだけのもの */
  enterViewport(v?: ViewportEntity): void {
    if (this.space === null) {
      this.log($t`レイアウトで使ってください`, 'error');
      return;
    }
    if (!v) {
      const sel = this.selectedEntities().filter((e): e is ViewportEntity => e.type === 'viewport');
      const all = this.doc.entities.filter((e): e is ViewportEntity => e.type === 'viewport' && this.isVisible(e));
      v = sel.length === 1 ? sel[0] : all.length === 1 ? all[0] : undefined;
      if (!v) {
        this.log(all.length ? $t`中に入るビューポートをダブルクリックしてください` : $t`このレイアウトにはビューポートがありません`, 'error');
        return;
      }
    }
    if (v.locked) {
      this.log($t`このビューポートは表示がロックされています（プロパティの「表示のロック」で解除できます）`, 'error');
      return;
    }
    if (this.tool) {
      this.tool.abandon();
      this.endTool();
    }
    this.vpEdit = { orig: v, cur: v };
    this.setSelection([]);
    this.log($t`ビューポートの中: ホイールで拡大縮小、中ボタンのドラッグで移動、中ボタンのダブルクリックでモデル全体。Esc か、外をダブルクリックで戻ります`);
    this.setPrompt($t`ビューポートの中（Esc で戻る）:`);
    this.requestRender();
  }

  /** ビューポートから出る（PS）。動かした表示は、ここで 1 回の操作として記録する */
  exitViewport(): void {
    const ve = this.vpEdit;
    if (!ve) return;
    this.vpEdit = null;
    this.vpDls.delete(ve.cur);
    if (ve.cur !== ve.orig && this.doc.entities.includes(ve.orig)) this.commit($t`ビューポートの表示`, (ed) => ed.replace([[ve.orig, ve.cur]]));
    if (!this.tool) this.resetPrompt();
    this.requestRender();
  }

  private updateActiveViewport(next: ViewportEntity): void {
    const ve = this.vpEdit;
    if (!ve) return;
    if (ve.cur !== ve.orig) this.vpDls.delete(ve.cur);
    ve.cur = next;
    this.requestRender();
  }

  /** 用紙の上の向き → ビューポートの中（モデル）の向き（回転を戻す） */
  private unTwist(v: ViewportEntity, d: Vec2): Vec2 {
    const t = -(v.twist || 0);
    if (!t) return d;
    const c = Math.cos(t);
    const s = Math.sin(t);
    return { x: d.x * c - d.y * s, y: d.x * s + d.y * c };
  }

  private zoomActiveViewport(paperPt: Vec2, factor: number): void {
    const v = this.vpEdit?.cur;
    if (!v) return;
    const k = v.viewHeight > 0 ? v.h / v.viewHeight : 1;
    const d = this.unTwist(v, { x: paperPt.x - v.c.x, y: paperPt.y - v.c.y });
    const m = { x: v.viewCenter.x + d.x / k, y: v.viewCenter.y + d.y / k };
    const k2 = k * factor;
    this.updateActiveViewport({ ...v, viewHeight: v.h / k2, viewCenter: { x: m.x - d.x / k2, y: m.y - d.y / k2 } });
  }

  private panActiveViewport(dx: number, dy: number): void {
    const v = this.vpEdit?.cur;
    if (!v) return;
    const k = v.viewHeight > 0 ? v.h / v.viewHeight : 1;
    const d = this.unTwist(v, { x: dx / this.view.scale, y: -dy / this.view.scale });
    this.updateActiveViewport({ ...v, viewCenter: { x: v.viewCenter.x - d.x / k, y: v.viewCenter.y - d.y / k } });
  }

  private fitActiveViewport(): void {
    const v = this.vpEdit?.cur;
    const m = this.modelExtents();
    if (v && m) this.updateActiveViewport(fitViewport(v, m, false));
  }

  /** 用紙（白い紙と影）と、ビューポートの中身を描く */
  private drawPaper(): void {
    const L = this.currentLayout();
    if (!L) return;
    const g = this.g;
    const v = this.view;
    const a = v.toScreen({ x: L.paperX, y: L.paperY + L.paperH });
    const b = v.toScreen({ x: L.paperX + L.paperW, y: L.paperY });
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(a.x + 5, a.y + 5, b.x - a.x, b.y - a.y);
    g.fillStyle = '#ffffff';
    g.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    for (const e of this.doc.entities) {
      if (e.type !== 'viewport' || !this.isVisible(e)) continue;
      const vp = this.vpEdit?.orig === e ? this.vpEdit.cur : e;
      if (vp.on) this.drawViewportContents(vp);
    }
  }

  private drawViewportContents(vp: ViewportEntity): void {
    const g = this.g;
    const view = this.view;
    const box = viewportBox(vp);
    const p = view.toScreen({ x: box.minX, y: box.maxY });
    const q = view.toScreen({ x: box.maxX, y: box.minY });
    if (q.x < 0 || p.x > view.width || q.y < 0 || p.y > view.height || q.x - p.x < 1 || q.y - p.y < 1) return;
    if (this.vpDlVersion !== this.doc.version) {
      this.vpDlVersion = this.doc.version;
      this.paperModelDl = null;
      this.vpDls.clear();
    }
    const model = (): Entity[] => this.doc.entities.filter((e) => !e.paperSpace);
    g.save();
    g.beginPath();
    g.rect(p.x, p.y, q.x - p.x, q.y - p.y);
    g.clip();
    if (!vp.twist && !vp.frozenLayers?.length) {
      // 回転なし: モデルの表示リストを、ビューポートの縮尺で描く
      if (!this.paperModelDl) this.paperModelDl = buildDisplayList(this.doc, model(), { dark: false, origin: this.origin, measure: this.measure });
      const k = vp.viewHeight > 0 ? vp.h / vp.viewHeight : 1;
      const fv = new Viewport();
      fv.width = view.width;
      fv.height = view.height;
      fv.scale = view.scale * k;
      const S = view.toScreen(vp.c);
      fv.cx = vp.viewCenter.x - (S.x - view.width / 2) / fv.scale;
      fv.cy = vp.viewCenter.y + (S.y - view.height / 2) / fv.scale;
      drawDisplayList(g, fv, this.paperModelDl, { dpr: this.dpr, ...this.lwOpts() });
    } else {
      let dl = this.vpDls.get(vp);
      if (!dl) {
        dl = buildDisplayList(this.doc, model(), {
          dark: false,
          origin: vp.c,
          measure: this.measure,
          matrix: viewportMatrix(vp),
          hiddenLayers: new Set((vp.frozenLayers ?? []).map((n) => layerKey(n))),
        });
        this.vpDls.set(vp, dl);
      }
      drawDisplayList(g, view, dl, { dpr: this.dpr, ...this.lwOpts() });
    }
    g.restore();
  }

  private drawActiveViewportFrame(): void {
    const vp = this.vpEdit?.cur;
    if (!vp) return;
    const g = this.g;
    const box = viewportBox(vp);
    const p = this.view.toScreen({ x: box.minX, y: box.maxY });
    const q = this.view.toScreen({ x: box.maxX, y: box.minY });
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.strokeStyle = '#2f80ed';
    g.lineWidth = 3;
    g.strokeRect(p.x, p.y, q.x - p.x, q.y - p.y);
  }

  private drawGrid(): void {
    const g = this.g;
    const v = this.view;
    let step = Math.pow(10, Math.ceil(Math.log10(12 / v.scale)));
    if (step * v.scale > 60) step /= 2;
    const vb = v.visibleBox();
    const dark = this.isDark();
    g.lineWidth = 1;
    const x0 = Math.floor(vb.minX / step);
    const y0 = Math.floor(vb.minY / step);
    for (let i = x0; i * step <= vb.maxX; i++) {
      const sx = Math.round(v.toScreen({ x: i * step, y: 0 }).x) + 0.5;
      g.strokeStyle = gridColor(dark, i % 10 === 0);
      g.beginPath();
      g.moveTo(sx, 0);
      g.lineTo(sx, v.height);
      g.stroke();
    }
    for (let j = y0; j * step <= vb.maxY; j++) {
      const sy = Math.round(v.toScreen({ x: 0, y: j * step }).y) + 0.5;
      g.strokeStyle = gridColor(dark, j % 10 === 0);
      g.beginPath();
      g.moveTo(0, sy);
      g.lineTo(v.width, sy);
      g.stroke();
    }
  }

  private drawSelectionWindow(): void {
    const d = this.drag;
    if (!d || d.button !== 0 || !d.moved || !this.cursorScreen) return;
    const g = this.g;
    const c = this.cursorScreen;
    const crossing = c.x < d.sx;
    const x = Math.min(d.sx, c.x);
    const y = Math.min(d.sy, c.y);
    const w = Math.abs(c.x - d.sx);
    const h = Math.abs(c.y - d.sy);
    g.fillStyle = crossing ? 'rgba(60, 200, 110, 0.12)' : 'rgba(70, 140, 255, 0.12)';
    g.fillRect(x, y, w, h);
    g.strokeStyle = crossing ? '#3cc86e' : '#468cff';
    g.setLineDash(crossing ? [6, 4] : []);
    g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, w, h);
    g.setLineDash([]);
  }

  /** 選んだ図形のグリップの位置（多すぎるとき・ビューポートの中を動かしているときは出さない） */
  private gripPoints(): Vec2[] {
    if (!this.selection.size || this.selection.size > GRIP_OBJECT_LIMIT || this.vpEdit) return [];
    if (this.tool && !(this.tool instanceof GripTool)) return [];
    const key = this.gripKey();
    if (this.gripCache?.key === key) return this.gripCache.pts;
    const pts: Vec2[] = [];
    for (const e of this.selectedEntities()) {
      if (!inSpace(e, this.space)) continue;
      for (const g of entityGrips(e, this.doc, this.settings.dim)) pts.push(g.p);
    }
    this.gripCache = { key, pts };
    return pts;
  }

  /** グリップの覚えの印（図面・空間・選択が変われば変わる） */
  private gripKey(): string {
    return `${this.doc.version}|${this.space}|${[...this.selection].join(',')}`;
  }

  /** Shift で赤くしたグリップ（選択・図面が変わったら捨てる） */
  private currentHotGrips(): Vec2[] {
    if (this.hotGrips.pts.length && this.hotGrips.key !== this.gripKey()) this.hotGrips = { key: '', pts: [] };
    return this.hotGrips.pts;
  }

  /** 画面の点 sp に重なるグリップ（いちばん近いもの） */
  private gripAt(sp: Vec2): Vec2 | null {
    let best: Vec2 | null = null;
    let bd = GRIP_HALF + 2;
    for (const p of this.gripPoints()) {
      const q = this.view.toScreen(p);
      const d = Math.max(Math.abs(q.x - sp.x), Math.abs(q.y - sp.y));
      if (d <= bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  }

  private drawGrips(): void {
    const pts = this.gripPoints();
    if (!pts.length) return;
    const g = this.g;
    const hots = this.tool instanceof GripTool ? this.tool.hotPoints : this.tool ? [] : this.currentHotGrips();
    const hover = !this.tool && this.cursorScreen && !this.drag ? this.gripAt(this.cursorScreen) : null;
    const isHot = (p: Vec2) => hots.some((h) => sameGrip(p, h, 1e-9 * (1 + Math.abs(h.x) + Math.abs(h.y))));
    const w = this.view.width;
    const h = this.view.height;
    g.lineWidth = 1;
    g.strokeStyle = this.isDark() ? '#0b0e12' : '#ffffff';
    for (const p of pts) {
      const q = this.view.toScreen(p);
      if (q.x < -GRIP_HALF || q.y < -GRIP_HALF || q.x > w + GRIP_HALF || q.y > h + GRIP_HALF) continue;
      g.fillStyle = isHot(p) ? GRIP_HOT : hover && p === hover ? GRIP_HOVER : GRIP_COLOR;
      const x = Math.round(q.x) - GRIP_HALF;
      const y = Math.round(q.y) - GRIP_HALF;
      g.fillRect(x, y, GRIP_HALF * 2, GRIP_HALF * 2);
      g.strokeRect(x + 0.5, y + 0.5, GRIP_HALF * 2 - 1, GRIP_HALF * 2 - 1);
    }
  }

  private drawSnapMarker(): void {
    const sp = this.snapped;
    if (!sp) return;
    const g = this.g;
    const p = this.view.toScreen(sp.p);
    const r = 6;
    g.strokeStyle = SNAP_COLOR;
    g.lineWidth = 2;
    g.beginPath();
    switch (sp.kind) {
      case 'end':
        g.rect(p.x - r, p.y - r, r * 2, r * 2);
        break;
      case 'mid':
        g.moveTo(p.x, p.y - r);
        g.lineTo(p.x + r, p.y + r * 0.8);
        g.lineTo(p.x - r, p.y + r * 0.8);
        g.closePath();
        break;
      case 'center':
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        break;
      case 'quad':
        g.moveTo(p.x, p.y - r);
        g.lineTo(p.x + r, p.y);
        g.lineTo(p.x, p.y + r);
        g.lineTo(p.x - r, p.y);
        g.closePath();
        break;
      case 'int':
        g.moveTo(p.x - r, p.y - r);
        g.lineTo(p.x + r, p.y + r);
        g.moveTo(p.x + r, p.y - r);
        g.lineTo(p.x - r, p.y + r);
        break;
      case 'node':
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.moveTo(p.x - r * 0.7, p.y - r * 0.7);
        g.lineTo(p.x + r * 0.7, p.y + r * 0.7);
        g.moveTo(p.x + r * 0.7, p.y - r * 0.7);
        g.lineTo(p.x - r * 0.7, p.y + r * 0.7);
        break;
      case 'ins':
        g.rect(p.x - r, p.y - r, r, r);
        g.rect(p.x, p.y, r, r);
        break;
    }
    g.stroke();
    g.font = '12px "Yu Gothic UI", "Meiryo", sans-serif';
    g.fillStyle = SNAP_COLOR;
    g.textBaseline = 'top';
    g.textAlign = 'left';
    g.fillText(SNAP_LABELS[sp.kind], p.x + 10, p.y + 8);
  }

  private drawCursor(): void {
    const c = this.cursorScreen;
    if (!c || this.drag?.button === 1) return;
    const g = this.g;
    const x = Math.round(c.x) + 0.5;
    const y = Math.round(c.y) + 0.5;
    g.strokeStyle = this.isDark() ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.85)';
    g.lineWidth = 1;
    g.beginPath();
    const L = 28;
    g.moveTo(x - L, y);
    g.lineTo(x + L, y);
    g.moveTo(x, y - L);
    g.lineTo(x, y + L);
    g.stroke();
    if (!this.tool || this.tool.selecting || !this.tool.wantsPoint()) g.strokeRect(x - 4, y - 4, 8, 8);
    // 直交モードの仮線の向きを示す
    const b = this.tool?.base();
    if (this.settings.ortho && b && this.tool?.wantsPoint() && !this.snapped) {
      const q = this.view.toScreen(this.effectivePoint());
      if (dist(q, c) > 1) {
        g.setLineDash([2, 3]);
        g.beginPath();
        g.moveTo(q.x, q.y);
        g.lineTo(c.x, c.y);
        g.stroke();
        g.setLineDash([]);
      }
    }
  }
}

function fmtCoord(v: number): string {
  return (Math.round(v * 1000) / 1000).toFixed(3);
}

function gridColor(dark: boolean, major: boolean): string {
  if (dark) return major ? 'rgba(255,255,255,0.13)' : 'rgba(255,255,255,0.05)';
  return major ? 'rgba(0,0,0,0.14)' : 'rgba(0,0,0,0.05)';
}
