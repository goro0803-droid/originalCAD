/**
 * SXF（SFC・P21）の中間データ。
 * SFC と P21 は書き方が違うだけで、中身（フィーチャ）は同じなので、どちらもいったんこの形に読み、この形から書く。
 * 項目名と並びは「SXF Ver.3.1 仕様書・同解説 附属書 SFC 編」のパラメータに合わせている。
 *
 *  - 座標・長さ: 用紙または複合図形（部分図など）の座標（mm）
 *  - 角度: 度（水平右が 0 度、反時計回りが正）
 *  - レイヤ・色・線種・線幅・文字フォントは番号（コード）で持ち、表は SxfDrawing にある
 */

/** 線を持つフィーチャの共通部分 */
export interface CurveAttr {
  layer: number;
  color: number;
  type: number;
  width: number;
}

/** 寸法・引出し線の文字（寸法値の有無フラグが 0 のときは null） */
export interface SxfDimText {
  font: number;
  str: string;
  x: number;
  y: number;
  h: number;
  w: number;
  spc: number;
  angle: number;
  slant: number;
  bpnt: number;
  direct: number;
}

/** 寸法の矢印。inout: 0=なし 1=外向き 2=内向き。dir は P21 から読んだときの矢印の向き（度） */
export interface SxfArrow {
  code: number;
  inout: number;
  x: number;
  y: number;
  r: number;
  dir?: number;
}

/** 寸法の補助線（基点・始点・終点）。補助線の有無フラグが 0 のときは null */
export interface SxfExtLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 複合曲線（ハッチングの外形・中抜き）。segs は円弧・楕円弧・折線・スプラインだけ */
export interface SxfCurve {
  color: number;
  type: number;
  width: number;
  visible: boolean;
  segs: SxfFeature[];
}

export interface SxfHatchLine {
  color: number;
  type: number;
  width: number;
  x: number;
  y: number;
  spacing: number;
  angle: number;
}

export type SxfFeature =
  | { k: 'point_marker'; layer: number; color: number; x: number; y: number; marker: number; angle: number; scale: number }
  | ({ k: 'line'; x1: number; y1: number; x2: number; y2: number } & CurveAttr)
  | ({ k: 'polyline'; xs: number[]; ys: number[] } & CurveAttr)
  | ({ k: 'circle'; cx: number; cy: number; r: number } & CurveAttr)
  | ({ k: 'arc'; cx: number; cy: number; r: number; dir: number; a0: number; a1: number } & CurveAttr)
  | ({ k: 'ellipse'; cx: number; cy: number; rx: number; ry: number; rot: number } & CurveAttr)
  | ({ k: 'ellipse_arc'; cx: number; cy: number; rx: number; ry: number; dir: number; rot: number; a0: number; a1: number } & CurveAttr)
  | ({ k: 'text'; layer: number; color: number } & SxfDimText)
  | ({ k: 'spline'; closed: boolean; xs: number[]; ys: number[] } & CurveAttr)
  | ({ k: 'clothoid'; x: number; y: number; param: number; dir: number; angle: number; l0: number; l1: number } & CurveAttr)
  | { k: 'sfig_locate'; layer: number; name: string; x: number; y: number; angle: number; rx: number; ry: number }
  | { k: 'symbol'; layer: number; colorFlag: number; color: number; name: string; x: number; y: number; angle: number; scale: number }
  | ({
      k: 'linear_dim';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      ho1: SxfExtLine | null;
      ho2: SxfExtLine | null;
      arr1: SxfArrow;
      arr2: SxfArrow;
      text: SxfDimText | null;
    } & CurveAttr)
  | ({
      k: 'curve_dim' | 'angular_dim';
      cx: number;
      cy: number;
      r: number;
      a0: number;
      a1: number;
      ho1: SxfExtLine | null;
      ho2: SxfExtLine | null;
      arr1: SxfArrow;
      arr2: SxfArrow;
      text: SxfDimText | null;
    } & CurveAttr)
  | ({ k: 'radius_dim'; x1: number; y1: number; x2: number; y2: number; arr: SxfArrow; text: SxfDimText | null } & CurveAttr)
  | ({
      k: 'diameter_dim';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      arr1: SxfArrow;
      arr2: SxfArrow;
      text: SxfDimText | null;
    } & CurveAttr)
  | ({ k: 'label'; xs: number[]; ys: number[]; arrCode: number; arrR: number; text: SxfDimText | null } & CurveAttr)
  | ({
      k: 'balloon';
      xs: number[];
      ys: number[];
      cx: number;
      cy: number;
      r: number;
      arrCode: number;
      arrR: number;
      text: SxfDimText | null;
    } & CurveAttr)
  | { k: 'hatch_ext'; layer: number; name: string; out: SxfCurve; holes: SxfCurve[] }
  | { k: 'hatch_fill'; layer: number; color: number; out: SxfCurve; holes: SxfCurve[] }
  | { k: 'hatch_user'; layer: number; lines: SxfHatchLine[]; out: SxfCurve; holes: SxfCurve[] }
  | {
      k: 'hatch_tiles';
      layer: number;
      name: string;
      color: number;
      x: number;
      y: number;
      v1: number;
      a1: number;
      v2: number;
      a2: number;
      sx: number;
      sy: number;
      angle: number;
      out: SxfCurve;
      holes: SxfCurve[];
    };

export type SxfFeatureKind = SxfFeature['k'];

/** 複合図形の種類: 1=部分図（数学座標系） 2=部分図（測地座標系） 3=作図グループ 4=作図部品 */
export interface SxfSfig {
  name: string;
  flag: number;
  items: SxfFeature[];
}

export interface SxfSheet {
  name: string;
  /** 用紙サイズ: 0〜4=A0〜A4、9=自由 */
  type: number;
  /** 0=縦 1=横 */
  orient: number;
  /** 自由用紙の横・縦（mm） */
  x: number;
  y: number;
}

/** 図面表題欄（SXF Ver.3.0 から） */
export interface SxfAttribute {
  project: string;
  construction: string;
  contractType: string;
  title: string;
  number: string;
  kind: string;
  scale: string;
  year: number;
  month: number;
  day: number;
  contractor: string;
  owner: string;
}

export interface SxfDrawing {
  sheet: SxfSheet;
  attribute?: SxfAttribute;
  /** レイヤ（コード = 添字 + 1） */
  layers: { name: string; visible: boolean }[];
  /** ユーザ定義色（コード = 添字 + 17）。0〜255 の RGB */
  userColors: [number, number, number][];
  /** ユーザ定義線種（コード = 添字 + 17）。pitch は線・空白の長さ（用紙上の mm） */
  userLineTypes: { name: string; pitch: number[] }[];
  /** ユーザ定義線幅（コード = 添字 + 11、mm） */
  userWidths: number[];
  /** 文字フォント（コード = 添字 + 1） */
  fonts: string[];
  /** 複合図形定義（定義の順。中の複合図形配置は、それより前の定義を参照する） */
  sfigs: SxfSfig[];
  /** 用紙に直接置いた図形 */
  items: SxfFeature[];
}

export function emptyDrawing(): SxfDrawing {
  return {
    sheet: { name: 'sheet', type: 3, orient: 1, x: 420, y: 297 },
    layers: [],
    userColors: [],
    userLineTypes: [],
    userWidths: [],
    fonts: [],
    sfigs: [],
    items: [],
  };
}

// ---------------------------------------------------------------- 既定義の表

/** 既定義色（コード 1〜16）の名前と RGB */
export const SXF_COLORS: { name: string; rgb: number }[] = [
  { name: 'black', rgb: 0x000000 },
  { name: 'red', rgb: 0xff0000 },
  { name: 'green', rgb: 0x00ff00 },
  { name: 'blue', rgb: 0x0000ff },
  { name: 'yellow', rgb: 0xffff00 },
  { name: 'magenta', rgb: 0xff00ff },
  { name: 'cyan', rgb: 0x00ffff },
  { name: 'white', rgb: 0xffffff },
  { name: 'deeppink', rgb: 0xc00080 },
  { name: 'brown', rgb: 0xc08040 },
  { name: 'orange', rgb: 0xff8000 },
  { name: 'lightgreen', rgb: 0x80c080 },
  { name: 'lightblue', rgb: 0x0080ff },
  { name: 'lavender', rgb: 0x8040ff },
  { name: 'lightgray', rgb: 0xc0c0c0 },
  { name: 'darkgray', rgb: 0x808080 },
];

/** 既定義線種（コード 1〜15）の名前と、線・空白の長さ（用紙上の mm） */
export const SXF_LINETYPES: { name: string; pitch: number[] }[] = [
  { name: 'continuous', pitch: [] },
  { name: 'dashed', pitch: [6, 1.5] },
  { name: 'dashed spaced', pitch: [6, 6] },
  { name: 'long dashed dotted', pitch: [12, 1.5, 0.25, 1.5] },
  { name: 'long dashed double-dotted', pitch: [12, 1.5, 0.25, 1.5, 0.25, 1.5] },
  { name: 'long dashed triplicate-dotted', pitch: [12, 1.5, 0.25, 1.5, 0.25, 1.5, 0.25, 1.5] },
  { name: 'dotted', pitch: [0.25, 1.5] },
  { name: 'chain', pitch: [12, 1.5, 3.5, 1.5] },
  { name: 'chain double dash', pitch: [12, 1.5, 3.5, 1.5, 3.5, 1.5] },
  { name: 'dashed dotted', pitch: [6, 1.5, 0.25, 1.5] },
  { name: 'double-dashed dotted', pitch: [6, 1.5, 6, 1.5, 0.25, 1.5] },
  { name: 'dashed double-dotted', pitch: [6, 1.5, 0.25, 1.5, 0.25, 1.5] },
  { name: 'double-dashed double-dotted', pitch: [6, 1.5, 6, 1.5, 0.25, 1.5, 0.25, 1.5] },
  { name: 'dashed triplicate-dotted', pitch: [6, 1.5, 0.25, 1.5, 0.25, 1.5, 0.25, 1.5] },
  { name: 'double-dashed triplicate-dotted', pitch: [6, 1.5, 6, 1.5, 0.25, 1.5, 0.25, 1.5, 0.25, 1.5] },
];

/** 既定義線幅（コード 1〜9、mm） */
export const SXF_WIDTHS = [0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0];

/** 矢印コード（1〜11）の名前（P21 の pre_defined_terminator_symbol） */
export const SXF_ARROWS = [
  'blanked arrow',
  'blanked box',
  'blanked dot',
  'dimension origin',
  'filled box',
  'filled arrow',
  'filled dot',
  'integral symbol',
  'open arrow',
  'slash',
  'unfilled arrow',
];

/** 点マーカのコード（1〜7）の名前（P21 の pre_defined_point_marker_symbol） */
export const SXF_MARKERS = ['asterisk', 'circle', 'dot', 'plus', 'square', 'triangle', 'x'];

/** 用紙サイズ種別（0〜4）の横長の寸法（mm） */
export const SXF_PAPERS: [number, number][] = [
  [1189, 841],
  [841, 594],
  [594, 420],
  [420, 297],
  [297, 210],
];

/** 用紙の幅・高さ（mm） */
export function sheetSize(s: SxfSheet): { w: number; h: number } {
  if (s.type >= 0 && s.type <= 4) {
    const [a, b] = SXF_PAPERS[s.type];
    return s.orient === 0 ? { w: b, h: a } : { w: a, h: b };
  }
  return { w: s.x > 0 ? s.x : 420, h: s.y > 0 ? s.y : 297 };
}

/** 色コード → RGB（ユーザ定義色も含む）。わからないときは undefined */
export function colorRgb(d: SxfDrawing, code: number): number | undefined {
  if (code >= 1 && code <= 16) return SXF_COLORS[code - 1].rgb;
  const u = d.userColors[code - 17];
  return u ? (u[0] << 16) | (u[1] << 8) | u[2] : undefined;
}

/** 線種コード → 名前と線・空白の長さ */
export function lineTypeOf(d: SxfDrawing, code: number): { name: string; pitch: number[]; predefined: boolean } | undefined {
  if (code >= 1 && code <= 15) return { ...SXF_LINETYPES[code - 1], predefined: true };
  const u = d.userLineTypes[code - 17];
  return u ? { ...u, predefined: false } : undefined;
}

/** 線幅コード → mm */
export function widthOf(d: SxfDrawing, code: number): number | undefined {
  if (code >= 1 && code <= 9) return SXF_WIDTHS[code - 1];
  return d.userWidths[code - 11];
}

/** 曲線のフィーチャの種類（複合曲線の構成要素になれるもの） */
export const isCurveSegment = (f: SxfFeature): boolean =>
  f.k === 'arc' || f.k === 'ellipse_arc' || f.k === 'polyline' || f.k === 'spline';

/** ハッチングのフィーチャか */
export const isHatch = (f: SxfFeature): f is Extract<SxfFeature, { out: SxfCurve }> =>
  f.k === 'hatch_ext' || f.k === 'hatch_fill' || f.k === 'hatch_user' || f.k === 'hatch_tiles';
