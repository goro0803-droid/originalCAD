/**
 * 図形（エンティティ）の型定義。
 * DXF・DWG・JWW・SXF はすべて、いったんこの共通の形に変換してから扱う。
 * 角度はラジアン、座標は図面単位（通常 mm）。
 */
import type { Mat, Vec2 } from './geometry.ts';
import { $t } from '../i18n/index.ts';

/** 色番号: レイヤー色に従う */
export const BYLAYER = 256;
/** 色番号: ブロック参照の色に従う */
export const BYBLOCK = 0;

/** 線の太さ: レイヤーの線の太さに従う */
export const LW_BYLAYER = -1;
/** 線の太さ: ブロック参照の線の太さに従う */
export const LW_BYBLOCK = -2;
/** 線の太さ: 既定（印刷画面の「線の太さ」） */
export const LW_DEFAULT = -3;

/** AutoCAD で選べる線の太さ（1/100 mm） */
export const LINEWEIGHTS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

/** 線の太さの値（1/100 mm、または -1・-2・-3）として正しいか */
export const isLineweight = (v: number): boolean => Number.isInteger(v) && v >= -3 && v <= 211;

let nextId = 1;
export const newId = (): number => nextId++;

export interface EntityBase {
  id: number;
  layer: string;
  /** AutoCAD 色番号（256=ByLayer, 0=ByBlock, 1〜255） */
  color: number;
  /** 0xRRGGBB の直接指定色（指定されていれば color より優先） */
  trueColor?: number;
  /** 線種名（'BYLAYER' / 'BYBLOCK' / 'CONTINUOUS' / 'DASHED' など） */
  lineType: string;
  lineTypeScale: number;
  /**
   * 線の太さ（1/100 mm。DXF の 370 と同じ）。省略時と -1 は ByLayer、-2 は ByBlock、-3 は既定
   */
  lineWeight?: number;
  /**
   * 印刷スタイル名（名前の印刷スタイル表 STB で使う）。
   * 省略時は ByLayer（レイヤーの印刷スタイル）、'BYBLOCK' はブロック参照の印刷スタイルに従う
   */
  plotStyle?: string;
  /** ペーパー空間（レイアウト）の図形か */
  paperSpace?: boolean;
  /** ペーパー空間の図形のとき、どのレイアウトのものか（レイアウト名） */
  layout?: string;
  /**
   * JWW から読んだ図形の元の記録。JWW に保存し直すとき、図形が変わっていなければ元の記録をそのまま書き戻し、
   * 変わっていても Jw_cad だけが使う情報（仮点・属性フラグ・文字種など）を引き継ぐ。
   * key は読んだ時点の図形の指紋（jwwEntityKey）
   */
  jwwSource?: { record: unknown; key: number };
}

export interface LineEntity extends EntityBase {
  type: 'line';
  p1: Vec2;
  p2: Vec2;
}

export interface CircleEntity extends EntityBase {
  type: 'circle';
  c: Vec2;
  r: number;
}

/** 円弧（a0 から a1 へ反時計回り） */
export interface ArcEntity extends EntityBase {
  type: 'arc';
  c: Vec2;
  r: number;
  a0: number;
  a1: number;
}

/** bulge: 次の頂点までの区間のふくらみ（0=直線, 正=反時計回りの円弧） */
export interface PolyVertex {
  x: number;
  y: number;
  bulge: number;
}

export interface PolylineEntity extends EntityBase {
  type: 'polyline';
  vertices: PolyVertex[];
  closed: boolean;
  /** 線幅（図面単位、0=細線） */
  width: number;
}

/** 楕円（弧）。major は中心から長軸端点へのベクトル、t0/t1 は媒介変数角 */
export interface EllipseEntity extends EntityBase {
  type: 'ellipse';
  c: Vec2;
  major: Vec2;
  ratio: number;
  t0: number;
  t1: number;
}

export interface SplineEntity extends EntityBase {
  type: 'spline';
  degree: number;
  controlPoints: Vec2[];
  knots: number[];
  weights: number[];
  fitPoints: Vec2[];
  closed: boolean;
}

/**
 * 1行文字。hAlign: 0=左 1=中央 2=右 3=両端揃え 4=中心 5=フィット
 * vAlign: 0=ベースライン 1=下 2=中 3=上。0/0 以外の配置では p2 が基準点。
 */
export interface TextEntity extends EntityBase {
  type: 'text';
  p: Vec2;
  p2?: Vec2;
  height: number;
  rotation: number;
  /** DXF の生の文字列（%%c などの特殊コードを含む） */
  value: string;
  widthFactor: number;
  oblique: number;
  hAlign: number;
  vAlign: number;
  style: string;
  /** ブロック属性のタグ名 */
  tag?: string;
  /**
   * 縦書き。'font' = 「@ＭＳ ゴシック」のような @ 付きフォント・Jw_cad の縦字と同じ形
   * （文字列の向きは rotation のまま（下向きなら 270°）で、全角の字だけを 90° 起こす）。
   * 'style' = 文字スタイルの「縦書き」（SHX フォント。rotation の向きを上にして、すべての字を縦に積む）
   */
  vertical?: VerticalKind;
  invisible?: boolean;
  /**
   * 属性定義（ATTDEF）のとき。tag がタグ、value が既定値。
   * そのままの図形としてはタグを表示し、ブロックの中ではブロック参照の属性（attribs）として値を表示する
   */
  attdef?: AttDefInfo;
}

/** 属性のモード（DXF の 70 番と同じ） */
export const ATT_INVISIBLE = 1;
export const ATT_CONSTANT = 2;
export const ATT_VERIFY = 4;
export const ATT_PRESET = 8;

export interface AttDefInfo {
  /** 挿入のときに値を聞く文（空ならタグを使う） */
  prompt: string;
  /** モード（ATT_INVISIBLE など） */
  flags: number;
}

/** 複数行文字。attachment: 1=左上 2=中上 3=右上 4=左中 … 9=右下 */
export interface MTextEntity extends EntityBase {
  type: 'mtext';
  p: Vec2;
  height: number;
  rotation: number;
  /** 折り返し幅（0=折り返しなし） */
  width: number;
  /** 書式コードを含む生の文字列 */
  value: string;
  attachment: number;
  lineSpacing: number;
  style: string;
}

/** 縦書きの種類（TextEntity.vertical） */
export type VerticalKind = 'font' | 'style';

export interface PointEntity extends EntityBase {
  type: 'point';
  p: Vec2;
}

/** 塗りつぶし三角形・四角形（DXF の SOLID と同じ頂点順 1-2-3-4 で、描画は 1-2-4-3） */
export interface SolidEntity extends EntityBase {
  type: 'solid';
  pts: Vec2[];
}

export interface InsertEntity extends EntityBase {
  type: 'insert';
  block: string;
  p: Vec2;
  sx: number;
  sy: number;
  rotation: number;
  cols: number;
  rows: number;
  colSpacing: number;
  rowSpacing: number;
  attribs: TextEntity[];
}

export interface DimensionEntity extends EntityBase {
  type: 'dimension';
  /** 寸法の見た目を持つブロック名（*D1 など） */
  block: string;
  /** DXF の 70 番フラグそのまま（下位3ビットが寸法の種類） */
  dimType: number;
  defPoint: Vec2;
  textPoint: Vec2;
  p13: Vec2;
  p14: Vec2;
  p15: Vec2;
  angle: number;
  text: string;
  measurement: number;
  style: string;
  /** 寸法値を書き換えたときの、元の（測った）寸法値の文字 */
  measuredText?: string;
  /** 移動・回転などで寸法ブロックに追加で掛ける変換 */
  blockTransform?: Mat;
}

export interface HatchPatternLine {
  /** 線の角度（ラジアン） */
  angle: number;
  base: Vec2;
  /** 隣の線へのずれ（ワールド座標のベクトル） */
  offset: Vec2;
  /** 破線パターン（正=線, 負=空白, 0=点） */
  dashes: number[];
}

/**
 * ビューポート（レイアウトの上の窓）。用紙の上の四角に、モデル空間を縮尺を付けて表示する
 */
export interface ViewportEntity extends EntityBase {
  type: 'viewport';
  /** 枠の中心（用紙の上） */
  c: Vec2;
  /** 枠の幅・高さ（用紙の上の mm） */
  w: number;
  h: number;
  /** 見せるモデル空間の中心 */
  viewCenter: Vec2;
  /** 枠の高さに入るモデル空間の高さ（縮尺の分母 = viewHeight / h） */
  viewHeight: number;
  /** 表示の回転（ラジアン） */
  twist: number;
  /** 中身を表示するか（オフのときは枠だけ） */
  on: boolean;
  /** 表示をロックする（縮尺・表示範囲を変えられないようにする） */
  locked?: boolean;
  /** このビューポートだけで非表示にするレイヤー（AutoCAD の VP フリーズ） */
  frozenLayers?: string[];
}

export interface HatchEntity extends EntityBase {
  type: 'hatch';
  pattern: string;
  solid: boolean;
  /** 境界（曲線は折れ線に変換済み） */
  loops: Vec2[][];
  patternLines: HatchPatternLine[];
  patternAngle: number;
  patternScale: number;
}

export type Entity =
  | LineEntity
  | CircleEntity
  | ArcEntity
  | PolylineEntity
  | EllipseEntity
  | SplineEntity
  | TextEntity
  | MTextEntity
  | PointEntity
  | SolidEntity
  | InsertEntity
  | DimensionEntity
  | HatchEntity
  | ViewportEntity;

export type EntityType = Entity['type'];

export const TYPE_LABELS: Record<EntityType, string> = {
  line: $t`線`,
  circle: $t`円`,
  arc: $t`円弧`,
  polyline: $t`ポリライン`,
  ellipse: $t`楕円`,
  spline: $t`スプライン`,
  text: $t`文字`,
  mtext: $t`複数行文字`,
  point: $t`点`,
  solid: $t`ソリッド`,
  insert: $t`ブロック参照`,
  dimension: $t`寸法`,
  hatch: $t`ハッチング`,
  viewport: $t`ビューポート`,
};

export function baseProps(layer = '0'): EntityBase {
  return { id: newId(), layer, color: BYLAYER, lineType: 'BYLAYER', lineTypeScale: 1 };
}

/** 図形の複製。keepId=false なら新しい ID を振る */
export function cloneEntity<T extends Entity>(e: T, keepId = true): T {
  const c = structuredClone(e);
  if (!keepId) {
    c.id = newId();
    if (c.type === 'insert') for (const a of c.attribs) a.id = newId();
  }
  return c;
}
