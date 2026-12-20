/**
 * コマンド一覧。AutoCAD と同じ短縮名（L, C, M など）と日本語名で呼び出せる。
 */
import { ArcTool, CircleTool, LineTool, PolylineTool, RectTool, TextTool } from './draw.ts';
import { CopyTool, EraseTool, MirrorTool, MoveTool, OffsetTool, RotateTool, ScaleTool } from './modify.ts';
import {
  AreaTool,
  ArrayTool,
  CornerTool,
  DistTool,
  EllipseTool,
  ExplodeTool,
  IdTool,
  ListTool,
  MatchPropTool,
  PointTool,
  PolygonTool,
  TrimTool,
} from './more.ts';
import { DimAngularTool, DimBaselineTool, DimContinueTool, DimLinearTool, DimRadialTool } from './dimension.ts';
import { DimMoveTool, DimUpdateTool, HatchEditTool, TextEditTool } from './dimedit.ts';
import {
  allLayers,
  BlockTool,
  BreakTool,
  copyClip,
  DivideTool,
  DonutTool,
  InsertTool,
  JoinTool,
  LayerIsolateTool,
  LayerPickTool,
  LayerToCurrentTool,
  LengthenTool,
  OverkillTool,
  PasteTool,
  SelectSimilarTool,
  StretchTool,
} from './more2.ts';
import { LtScaleTool } from './ltscale.ts';
import { AttDefTool, AttEditTool, AttSyncTool, BattmanTool } from './attdef.ts';
import { BEditTool } from './blockedit.ts';
import type { Host, Tool } from './tool.ts';
import { $t } from '../i18n/index.ts';

/** コマンドから呼べるアプリの機能 */
export interface CommandHost extends Host {
  redo(): void;
  zoomExtents(): void;
  zoomWindow(): Promise<void>;
  zoomPrevious(): void;
  selectAll(): void;
  openFile(): void;
  saveFile(): void;
  newDocument(): void;
  showHelp(): void;
  dimSettings(): Promise<void>;
  hatch(): Promise<void>;
  attachXref(): Promise<void>;
  xrefManager(): Promise<void>;
  viewportTool(): Tool | void;
  layoutSettings(name?: string): Promise<void>;
  addLayout(): void;
  enterViewport(): void;
  exitViewport(): void;
  printDrawing(primary: 'print' | 'pdf' | 'svg' | 'hpgl'): void;
  batchConvert(): void;
  options(): Promise<void>;
  /** 線の太さの表示の切り替え（LWDISPLAY） */
  toggleLineweights(): void;
  /** 線種の管理（LINETYPE） */
  linetypeManager(): Promise<void>;
  /** ブロックの編集（BEDIT・BSAVE・BCLOSE） */
  beditStart(name: string): void;
  beditSave(): Promise<void>;
  beditClose(save?: boolean | null): Promise<void>;
  blockEditName(): string | null;
}

export interface CommandDef {
  id: string;
  names: string[];
  label: string;
  /** ツールを返すコマンドは対話的に進む。何も返さないものは即実行 */
  run: (h: CommandHost) => Tool | void | Promise<void>;
}

export const COMMANDS: CommandDef[] = [
  { id: 'line', names: ['L', 'LINE', '線'], label: $t`線`, run: (h) => new LineTool(h) },
  { id: 'pline', names: ['PL', 'PLINE', 'ポリライン'], label: $t`ポリライン`, run: (h) => new PolylineTool(h) },
  { id: 'rect', names: ['REC', 'RECT', 'RECTANG', '矩形'], label: $t`矩形`, run: (h) => new RectTool(h) },
  { id: 'circle', names: ['C', 'CIRCLE', '円'], label: $t`円`, run: (h) => new CircleTool(h) },
  { id: 'arc', names: ['A', 'ARC', '円弧'], label: $t`円弧（3点）`, run: (h) => new ArcTool(h) },
  { id: 'point', names: ['PO', 'POINT', '点'], label: $t`点`, run: (h) => new PointTool(h) },
  { id: 'polygon', names: ['POL', 'POLYGON', '正多角形', '多角形'], label: $t`正多角形`, run: (h) => new PolygonTool(h) },
  { id: 'ellipse', names: ['EL', 'ELLIPSE', '楕円'], label: $t`楕円`, run: (h) => new EllipseTool(h) },
  { id: 'donut', names: ['DO', 'DONUT', 'ドーナツ'], label: $t`ドーナツ`, run: (h) => new DonutTool(h) },
  { id: 'divide', names: ['DIV', 'DIVIDE', '等分割', 'ディバイダ'], label: $t`等分割`, run: (h) => new DivideTool(h, false) },
  { id: 'measure', names: ['ME', 'MEASURE', '計測', 'メジャー'], label: $t`計測（間隔で点を置く）`, run: (h) => new DivideTool(h, true) },
  { id: 'block', names: ['B', 'BLOCK', 'ブロック作成', 'ブロック登録'], label: $t`ブロック作成`, run: (h) => new BlockTool(h) },
  { id: 'insert', names: ['I', 'INSERT', 'DDINSERT', 'ブロック挿入', '挿入'], label: $t`ブロック挿入`, run: (h) => new InsertTool(h) },
  { id: 'attdef', names: ['ATT', 'ATTDEF', 'DDATTDEF', '属性定義', '属性の定義'], label: $t`属性定義`, run: (h) => new AttDefTool(h) },
  {
    id: 'attedit',
    names: ['ATE', 'ATTEDIT', 'EATTEDIT', 'DDATTE', '属性編集', '属性の編集'],
    label: $t`属性の編集`,
    run: (h) => new AttEditTool(h),
  },
  { id: 'attsync', names: ['ATTSYNC', '属性同期', '属性の同期'], label: $t`属性の同期`, run: (h) => new AttSyncTool(h) },
  { id: 'battman', names: ['BATTMAN', 'ブロック属性管理', '属性管理'], label: $t`ブロック属性管理`, run: (h) => new BattmanTool(h) },
  { id: 'bedit', names: ['BE', 'BEDIT', 'ブロック編集', 'ブロックの編集'], label: $t`ブロックの編集`, run: (h) => new BEditTool(h) },
  { id: 'bsave', names: ['BSAVE', 'ブロック保存'], label: $t`ブロックの編集を保存`, run: (h) => h.beditSave() },
  { id: 'bclose', names: ['BCLOSE', 'ブロック編集を閉じる'], label: $t`ブロックの編集を閉じる`, run: (h) => h.beditClose(null) },
  { id: 'hatch', names: ['H', 'BH', 'HATCH', 'BHATCH', 'ハッチング', 'ハッチ'], label: $t`ハッチング`, run: (h) => h.hatch() },
  { id: 'xattach', names: ['XA', 'XATTACH', '外部参照アタッチ', 'アタッチ'], label: $t`外部参照のアタッチ`, run: (h) => h.attachXref() },
  { id: 'xref', names: ['XR', 'XREF', 'IMAGE', '外部参照', '外部参照管理'], label: $t`外部参照`, run: (h) => h.xrefManager() },
  { id: 'mview', names: ['MV', 'MVIEW', 'ビューポート', 'ビューポート作成'], label: $t`ビューポート作成`, run: (h) => h.viewportTool() },
  { id: 'layout', names: ['LAYOUT', 'LO', 'PAGESETUP', 'レイアウト', 'ページ設定'], label: $t`レイアウトの設定`, run: (h) => h.layoutSettings() },
  { id: 'layoutnew', names: ['LAYOUTNEW', 'レイアウト追加'], label: $t`レイアウトの追加`, run: (h) => h.addLayout() },
  { id: 'mspace', names: ['MS', 'MSPACE'], label: $t`ビューポートの中に入る`, run: (h) => h.enterViewport() },
  { id: 'pspace', names: ['PS', 'PSPACE'], label: $t`ビューポートから出る`, run: (h) => h.exitViewport() },
  { id: 'hatchedit', names: ['HE', 'HATCHEDIT', 'ハッチング編集', 'ハッチングの編集'], label: $t`ハッチングの編集`, run: (h) => new HatchEditTool(h) },
  { id: 'text', names: ['T', 'DT', 'TEXT', 'DTEXT', '文字'], label: $t`文字`, run: (h) => new TextTool(h) },
  { id: 'move', names: ['M', 'MOVE', '移動'], label: $t`移動`, run: (h) => new MoveTool(h) },
  { id: 'copy', names: ['CO', 'CP', 'COPY', '複写'], label: $t`複写`, run: (h) => new CopyTool(h) },
  { id: 'rotate', names: ['RO', 'ROTATE', '回転'], label: $t`回転`, run: (h) => new RotateTool(h) },
  { id: 'mirror', names: ['MI', 'MIRROR', '鏡像'], label: $t`鏡像`, run: (h) => new MirrorTool(h) },
  { id: 'scale', names: ['SC', 'SCALE', '尺度'], label: $t`尺度変更`, run: (h) => new ScaleTool(h) },
  { id: 'offset', names: ['O', 'OFFSET', 'オフセット'], label: $t`オフセット`, run: (h) => new OffsetTool(h) },
  { id: 'trim', names: ['TR', 'TRIM', 'トリム'], label: $t`トリム`, run: (h) => new TrimTool(h, false) },
  { id: 'extend', names: ['EX', 'EXTEND', '延長'], label: $t`延長`, run: (h) => new TrimTool(h, true) },
  { id: 'fillet', names: ['F', 'FILLET', 'フィレット'], label: $t`フィレット`, run: (h) => new CornerTool(h, false) },
  { id: 'chamfer', names: ['CHA', 'CHAMFER', '面取り'], label: $t`面取り`, run: (h) => new CornerTool(h, true) },
  { id: 'break', names: ['BR', 'BREAK', '部分削除'], label: $t`部分削除`, run: (h) => new BreakTool(h, false) },
  { id: 'breakatpoint', names: ['BREAKATPOINT', 'BRP', '点で分割', '分割'], label: $t`点で分割`, run: (h) => new BreakTool(h, true) },
  { id: 'stretch', names: ['S', 'STRETCH', 'ストレッチ'], label: $t`ストレッチ`, run: (h) => new StretchTool(h) },
  { id: 'join', names: ['J', 'JOIN', '結合'], label: $t`結合`, run: (h) => new JoinTool(h) },
  { id: 'lengthen', names: ['LEN', 'LENGTHEN', '長さ変更'], label: $t`長さ変更`, run: (h) => new LengthenTool(h) },
  { id: 'overkill', names: ['OVERKILL', 'OV', '重複削除', '重複オブジェクト削除'], label: $t`重複オブジェクトを削除`, run: (h) => new OverkillTool(h) },
  { id: 'array', names: ['AR', 'ARRAY', '配列複写', '配列'], label: $t`配列複写`, run: (h) => new ArrayTool(h) },
  { id: 'explode', names: ['X', 'EXPLODE', '分解'], label: $t`分解`, run: (h) => new ExplodeTool(h) },
  { id: 'matchprop', names: ['MA', 'MATCHPROP', 'プロパティコピー'], label: $t`プロパティコピー`, run: (h) => new MatchPropTool(h) },
  { id: 'dimlinear', names: ['DLI', 'DIMLINEAR', '長さ寸法', '寸法'], label: $t`長さ寸法`, run: (h) => new DimLinearTool(h, false) },
  { id: 'dimaligned', names: ['DAL', 'DIMALIGNED', '平行寸法'], label: $t`平行寸法`, run: (h) => new DimLinearTool(h, true) },
  { id: 'dimbaseline', names: ['DBA', 'DIMBASELINE', '並列寸法'], label: $t`並列寸法`, run: (h) => new DimBaselineTool(h) },
  { id: 'dimcontinue', names: ['DCO', 'DIMCONTINUE', '直列寸法'], label: $t`直列寸法`, run: (h) => new DimContinueTool(h) },
  { id: 'dimradius', names: ['DRA', 'DIMRADIUS', '半径寸法'], label: $t`半径寸法`, run: (h) => new DimRadialTool(h, false) },
  { id: 'dimdiameter', names: ['DDI', 'DIMDIAMETER', '直径寸法'], label: $t`直径寸法`, run: (h) => new DimRadialTool(h, true) },
  { id: 'dimangular', names: ['DAN', 'DIMANGULAR', '角度寸法'], label: $t`角度寸法`, run: (h) => new DimAngularTool(h) },
  { id: 'textedit', names: ['ED', 'DDEDIT', 'TEDIT', 'TEXTEDIT', '文字編集', '寸法値編集', '寸法値の編集'], label: $t`文字・寸法値の編集`, run: (h) => new TextEditTool(h) },
  { id: 'dimmove', names: ['DIMTEDIT', 'DIMMOVE', 'DIMTED', '寸法線移動', '寸法線の移動'], label: $t`寸法線の移動`, run: (h) => new DimMoveTool(h) },
  { id: 'dimupdate', names: ['DIMUPDATE', '寸法更新', '寸法の更新'], label: $t`寸法の更新`, run: (h) => new DimUpdateTool(h) },
  { id: 'dimstyle', names: ['D', 'DST', 'DIMSTYLE', 'DDIM', 'DIMSCALE', '寸法設定', '寸法の設定'], label: $t`寸法の設定`, run: (h) => h.dimSettings() },
  { id: 'layoff', names: ['LAYOFF', 'レイヤー非表示'], label: $t`レイヤー非表示（図形を選ぶ）`, run: (h) => new LayerPickTool(h, 'off') },
  { id: 'layfrz', names: ['LAYFRZ', 'レイヤーフリーズ'], label: $t`レイヤーフリーズ（図形を選ぶ）`, run: (h) => new LayerPickTool(h, 'freeze') },
  { id: 'laylck', names: ['LAYLCK', 'レイヤーロック'], label: $t`レイヤーロック（図形を選ぶ）`, run: (h) => new LayerPickTool(h, 'lock') },
  { id: 'layulk', names: ['LAYULK', 'レイヤーロック解除'], label: $t`レイヤーロック解除（図形を選ぶ）`, run: (h) => new LayerPickTool(h, 'unlock') },
  { id: 'laymcur', names: ['LAYMCUR', '図形のレイヤーを現在に'], label: $t`図形のレイヤーを現在に`, run: (h) => new LayerPickTool(h, 'current') },
  { id: 'layiso', names: ['LAYISO', 'レイヤー選択表示'], label: $t`選んだ図形のレイヤーだけ表示`, run: (h) => new LayerIsolateTool(h) },
  { id: 'layon', names: ['LAYON', 'LAYUNISO', 'すべてのレイヤーを表示'], label: $t`すべてのレイヤーを表示`, run: (h) => allLayers(h, 'on') },
  { id: 'laythw', names: ['LAYTHW', 'すべてのレイヤーを解凍'], label: $t`すべてのレイヤーを解凍`, run: (h) => allLayers(h, 'thaw') },
  { id: 'laycur', names: ['LAYCUR', '現在のレイヤーへ'], label: $t`選んだ図形を現在のレイヤーへ`, run: (h) => new LayerToCurrentTool(h) },
  { id: 'selectsimilar', names: ['SELECTSIMILAR', 'SIMILAR', '類似選択', '類似オブジェクトを選択'], label: $t`類似オブジェクトを選択`, run: (h) => new SelectSimilarTool(h) },
  { id: 'copyclip', names: ['COPYCLIP', 'コピー'], label: $t`コピー（Ctrl+C）`, run: (h) => copyClip(h) },
  { id: 'pasteclip', names: ['PASTECLIP', '貼り付け'], label: $t`貼り付け（Ctrl+V）`, run: (h) => new PasteTool(h, false) },
  { id: 'pasteorig', names: ['PASTEORIG', '元の座標に貼り付け'], label: $t`元の座標に貼り付け`, run: (h) => new PasteTool(h, true) },
  { id: 'id', names: ['ID', '座標'], label: $t`座標`, run: (h) => new IdTool(h) },
  { id: 'dist', names: ['DI', 'DIST', '距離'], label: $t`距離`, run: (h) => new DistTool(h) },
  { id: 'area', names: ['AA', 'AREA', '面積'], label: $t`面積`, run: (h) => new AreaTool(h) },
  { id: 'list', names: ['LI', 'LS', 'LIST', '図形の情報', 'リスト'], label: $t`図形の情報`, run: (h) => new ListTool(h) },
  { id: 'erase', names: ['E', 'ERASE', 'DEL', '削除'], label: $t`削除`, run: (h) => new EraseTool(h) },
  { id: 'undo', names: ['U', 'UNDO', '元に戻す'], label: $t`元に戻す`, run: (h) => h.undo() },
  { id: 'redo', names: ['REDO', 'やり直し'], label: $t`やり直し`, run: (h) => h.redo() },
  { id: 'zoom', names: ['Z', 'ZE', 'ZA', 'ZOOM', '全体'], label: $t`全体表示`, run: (h) => h.zoomExtents() },
  { id: 'zoomwindow', names: ['ZW', 'ZOOMWINDOW', '窓ズーム', '拡大'], label: $t`窓で拡大`, run: (h) => h.zoomWindow() },
  { id: 'zoomprev', names: ['ZP', 'ZOOMPREVIOUS', '前画面', '前の表示'], label: $t`前の表示に戻す`, run: (h) => h.zoomPrevious() },
  { id: 'all', names: ['ALL', '全選択'], label: $t`すべて選択`, run: (h) => h.selectAll() },
  { id: 'open', names: ['OPEN', '開く'], label: $t`開く`, run: (h) => h.openFile() },
  { id: 'save', names: ['SAVE', 'SAVEAS', '保存'], label: $t`保存`, run: (h) => h.saveFile() },
  { id: 'new', names: ['NEW', '新規'], label: $t`新規`, run: (h) => h.newDocument() },
  { id: 'print', names: ['PLOT', 'PRINT', '印刷'], label: $t`印刷`, run: (h) => h.printDrawing('print') },
  { id: 'pdf', names: ['PDF', 'EXPORTPDF', 'PDF出力'], label: $t`PDF 出力`, run: (h) => h.printDrawing('pdf') },
  { id: 'svg', names: ['SVG', 'EXPORTSVG', 'SVG出力'], label: $t`SVG 出力`, run: (h) => h.printDrawing('svg') },
  { id: 'hpgl', names: ['HPGL', 'EXPORTHPGL', 'HPGL出力', 'PLT'], label: $t`HPGL 出力`, run: (h) => h.printDrawing('hpgl') },
  { id: 'batch', names: ['BATCH', 'CONVERT', 'まとめて変換', '一括変換'], label: $t`まとめて変換`, run: (h) => h.batchConvert() },
  { id: 'lwdisplay', names: ['LWDISPLAY', 'LWEIGHT', 'LWT', 'LW', '線の太さ', '線の太さの表示'], label: $t`線の太さの表示の切り替え`, run: (h) => h.toggleLineweights() },
  { id: 'linetype', names: ['LINETYPE', 'LT', 'LTYPE', '線種', '線種の管理', '線種管理'], label: $t`線種の管理`, run: (h) => h.linetypeManager() },
  { id: 'ltscale', names: ['LTSCALE', 'LTS', '線種の尺度', '線種尺度'], label: $t`線種の尺度`, run: (h) => new LtScaleTool(h) },
  { id: 'options', names: ['OPTIONS', 'OP', 'LANG', 'オプション', '言語'], label: $t`オプション（言語）`, run: (h) => h.options() },
  { id: 'help', names: ['HELP', '?', 'ヘルプ'], label: $t`ヘルプ`, run: (h) => h.showHelp() },
];

const byName = new Map<string, CommandDef>();
for (const c of COMMANDS) for (const n of c.names) byName.set(n.toUpperCase(), c);

export function findCommand(name: string): CommandDef | undefined {
  return byName.get(name.normalize('NFKC').trim().toUpperCase());
}

export function commandById(id: string): CommandDef | undefined {
  return COMMANDS.find((c) => c.id === id);
}
