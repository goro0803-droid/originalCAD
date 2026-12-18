/**
 * SFC ファイル（SXF の簡易な形式）の読み書き。
 * 仕様: 「SXF Ver.3.1 仕様書・同解説 附属書 SFC 編（第2版）」（国土交通省）
 *
 *  - 1 つのフィーチャを「/*SXF #番号 = フィーチャ名(パラメータ) SXF*\/」で書く（Ver.3.0・3.1 で増えたものは /*SXF3・/*SXF3.1）
 *  - 文字列は \'…\'、数は '…' でくくる。文字コードは Shift_JIS
 *  - 複合図形定義・複合曲線定義の前に書いた図形が、その定義の中身になる。最後の定義のあとから用紙までが用紙の図形
 */
import { encodeShiftJis, isValidUtf8 } from '../encoding.ts';
import {
  emptyDrawing,
  isCurveSegment,
  isHatch,
  SXF_COLORS,
  SXF_LINETYPES,
  SXF_WIDTHS,
  type SxfArrow,
  type SxfCurve,
  type SxfDimText,
  type SxfDrawing,
  type SxfExtLine,
  type SxfFeature,
} from './model.ts';
import { $t } from '../../i18n/index.ts';

export interface SxfParseResult {
  drawing: SxfDrawing;
  /** 読み飛ばしたフィーチャ（名前ごとの数） */
  unsupported: Record<string, number>;
  warnings: string[];
  encoding: string;
}

// ================================================================ 読み込み

/** パラメータ 1 個。s: 文字列（\'…\'）、v: 数や集合（'…'） */
type Token = { s: string } | { v: string };

/** パラメータの並びを切り分ける */
export function tokenizeSfcParams(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '\\' && src[i + 1] === "'") {
      // 文字列: \' から \' まで。\\ は \ 1 文字
      i += 2;
      let s = '';
      while (i < n) {
        if (src[i] === '\\' && src[i + 1] === '\\') {
          s += '\\';
          i += 2;
        } else if (src[i] === '\\' && src[i + 1] === "'") {
          i += 2;
          break;
        } else {
          s += src[i++];
        }
      }
      out.push({ s });
    } else if (c === "'") {
      i++;
      let v = '';
      while (i < n && src[i] !== "'") v += src[i++];
      i++;
      out.push({ v: v.replace(/\s+/g, '') });
    } else if (c === '$') {
      out.push({ v: '' });
      i++;
    } else i++;
  }
  return out;
}

class Params {
  private i = 0;
  private t: Token[];
  constructor(t: Token[]) {
    this.t = t;
  }
  get length(): number {
    return this.t.length;
  }
  private next(): Token {
    const t = this.t[this.i++];
    if (!t) throw new Error($t`パラメータが足りません`);
    return t;
  }
  num(): number {
    const t = this.next();
    const v = 'v' in t ? Number(t.v) : Number(t.s);
    if (!Number.isFinite(v)) throw new Error($t`数ではないパラメータがあります`);
    return v;
  }
  int(): number {
    return Math.round(this.num());
  }
  str(): string {
    const t = this.next();
    return 's' in t ? t.s : t.v;
  }
  list(): number[] {
    const t = this.next();
    const raw = ('v' in t ? t.v : t.s).replace(/[()\s]/g, '');
    if (raw === '') return [];
    return raw.split(',').map((x) => {
      const v = Number(x);
      if (!Number.isFinite(v)) throw new Error($t`数ではない値があります`);
      return v;
    });
  }
}

const attr = (p: Params) => ({ layer: p.int(), color: p.int(), type: p.int(), width: p.int() });

function extLine(p: Params): SxfExtLine | null {
  const flag = p.int();
  const e = { x0: p.num(), y0: p.num(), x1: p.num(), y1: p.num(), x2: p.num(), y2: p.num() };
  return flag ? e : null;
}

const arrow = (p: Params): SxfArrow => ({ code: p.int(), inout: p.int(), x: p.num(), y: p.num(), r: p.num() });

function dimText(p: Params): SxfDimText | null {
  const flag = p.int();
  const t: SxfDimText = {
    font: p.int(),
    str: p.str(),
    x: p.num(),
    y: p.num(),
    h: p.num(),
    w: p.num(),
    spc: p.num(),
    angle: p.num(),
    slant: p.num(),
    bpnt: p.int(),
    direct: p.int(),
  };
  return flag ? t : null;
}

function xyLists(p: Params): { xs: number[]; ys: number[] } {
  const n = p.int();
  const xs = p.list();
  const ys = p.list();
  const m = Math.min(n, xs.length, ys.length);
  return { xs: xs.slice(0, m), ys: ys.slice(0, m) };
}

/** 図形のフィーチャを読む（図面構造のフィーチャは null） */
function geometry(name: string, p: Params, curves: SxfCurve[]): SxfFeature | null | undefined {
  const curve = (code: number): SxfCurve => {
    const c = curves[code - 1];
    if (!c) throw new Error($t`定義のない複合曲線を参照しています`);
    return c;
  };
  const hatchArea = () => {
    const out = curve(p.int());
    const n = p.int();
    const ids = p.list().slice(0, n);
    return { out, holes: ids.map(curve) };
  };
  switch (name) {
    case 'point_marker_feature':
      return { k: 'point_marker', layer: p.int(), color: p.int(), x: p.num(), y: p.num(), marker: p.int(), angle: p.num(), scale: p.num() };
    case 'line_feature':
      return { k: 'line', ...attr(p), x1: p.num(), y1: p.num(), x2: p.num(), y2: p.num() };
    case 'polyline_feature':
      return { k: 'polyline', ...attr(p), ...xyLists(p) };
    case 'circle_feature':
      return { k: 'circle', ...attr(p), cx: p.num(), cy: p.num(), r: p.num() };
    case 'arc_feature':
      return { k: 'arc', ...attr(p), cx: p.num(), cy: p.num(), r: p.num(), dir: p.int(), a0: p.num(), a1: p.num() };
    case 'ellipse_feature':
      return { k: 'ellipse', ...attr(p), cx: p.num(), cy: p.num(), rx: p.num(), ry: p.num(), rot: p.num() };
    case 'ellipse_arc_feature':
      return {
        k: 'ellipse_arc',
        ...attr(p),
        cx: p.num(),
        cy: p.num(),
        rx: p.num(),
        ry: p.num(),
        dir: p.int(),
        rot: p.num(),
        a0: p.num(),
        a1: p.num(),
      };
    case 'text_string_feature':
      return {
        k: 'text',
        layer: p.int(),
        color: p.int(),
        font: p.int(),
        str: p.str(),
        x: p.num(),
        y: p.num(),
        h: p.num(),
        w: p.num(),
        spc: p.num(),
        angle: p.num(),
        slant: p.num(),
        bpnt: p.int(),
        direct: p.int(),
      };
    case 'spline_feature': {
      const a = attr(p);
      const closed = p.int() === 0;
      return { k: 'spline', ...a, closed, ...xyLists(p) };
    }
    case 'clothoid_feature':
      return {
        k: 'clothoid',
        ...attr(p),
        x: p.num(),
        y: p.num(),
        param: p.num(),
        dir: p.int(),
        angle: p.num(),
        l0: p.num(),
        l1: p.num(),
      };
    case 'sfig_locate_feature':
      return { k: 'sfig_locate', layer: p.int(), name: p.str(), x: p.num(), y: p.num(), angle: p.num(), rx: p.num(), ry: p.num() };
    case 'externally_defined_symbol_feature':
    case 'symbol_externally_defined_feature':
      return {
        k: 'symbol',
        layer: p.int(),
        colorFlag: p.int(),
        color: p.int(),
        name: p.str(),
        x: p.num(),
        y: p.num(),
        angle: p.num(),
        scale: p.num(),
      };
    case 'linear_dim_feature':
      return {
        k: 'linear_dim',
        ...attr(p),
        x1: p.num(),
        y1: p.num(),
        x2: p.num(),
        y2: p.num(),
        ho1: extLine(p),
        ho2: extLine(p),
        arr1: arrow(p),
        arr2: arrow(p),
        text: dimText(p),
      };
    case 'curve_dim_feature':
    case 'angular_dim_feature':
      return {
        k: name === 'curve_dim_feature' ? 'curve_dim' : 'angular_dim',
        ...attr(p),
        cx: p.num(),
        cy: p.num(),
        r: p.num(),
        a0: p.num(),
        a1: p.num(),
        ho1: extLine(p),
        ho2: extLine(p),
        arr1: arrow(p),
        arr2: arrow(p),
        text: dimText(p),
      };
    case 'radius_dim_feature':
      return { k: 'radius_dim', ...attr(p), x1: p.num(), y1: p.num(), x2: p.num(), y2: p.num(), arr: arrow(p), text: dimText(p) };
    case 'diameter_dim_feature':
      return {
        k: 'diameter_dim',
        ...attr(p),
        x1: p.num(),
        y1: p.num(),
        x2: p.num(),
        y2: p.num(),
        arr1: arrow(p),
        arr2: arrow(p),
        text: dimText(p),
      };
    case 'label_feature':
      return { k: 'label', ...attr(p), ...xyLists(p), arrCode: p.int(), arrR: p.num(), text: dimText(p) };
    case 'balloon_feature':
      return {
        k: 'balloon',
        ...attr(p),
        ...xyLists(p),
        cx: p.num(),
        cy: p.num(),
        r: p.num(),
        arrCode: p.int(),
        arrR: p.num(),
        text: dimText(p),
      };
    case 'externally_defined_hatch_feature':
      return { k: 'hatch_ext', layer: p.int(), name: p.str(), ...hatchArea() };
    case 'fill_area_style_colour_feature':
      return { k: 'hatch_fill', layer: p.int(), color: p.int(), ...hatchArea() };
    case 'fill_area_style_hatching_feature': {
      const layer = p.int();
      const n = p.int();
      const lines = [];
      for (let i = 0; i < n; i++) {
        const v = p.list();
        if (v.length < 7) throw new Error($t`ハッチング線の指定が足りません`);
        lines.push({ color: v[0], type: v[1], width: v[2], x: v[3], y: v[4], spacing: v[5], angle: v[6] });
      }
      return { k: 'hatch_user', layer, lines, ...hatchArea() };
    }
    case 'fill_area_style_tiles_feature':
    case 'fill_area_style_tiles_hatching_feature':
      return {
        k: 'hatch_tiles',
        layer: p.int(),
        name: p.str(),
        color: p.int(),
        x: p.num(),
        y: p.num(),
        v1: p.num(),
        a1: p.num(),
        v2: p.num(),
        a2: p.num(),
        sx: p.num(),
        sy: p.num(),
        angle: p.num(),
        ...hatchArea(),
      };
    default:
      return undefined;
  }
}

/** SFC のバイト列の文字コードを判定して文字列にする */
export function decodeSxfText(bytes: Uint8Array): { text: string; encoding: string } {
  if (isValidUtf8(bytes)) {
    let ascii = true;
    for (const b of bytes) if (b >= 0x80) ascii = false;
    if (!ascii) return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' };
  }
  return { text: new TextDecoder('shift_jis').decode(bytes), encoding: 'shift_jis' };
}

/** SFC を読む */
export function parseSfc(text: string): SxfParseResult {
  const d = emptyDrawing();
  const unsupported: Record<string, number> = {};
  const warnings: string[] = [];
  const curves: SxfCurve[] = [];
  let pending: SxfFeature[] = [];
  let sheetSeen = false;
  let broken = 0;
  const re = /\/\*SXF[\d.]*\s*#(\d+)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*?)\)\s*SXF[\d.]*\*\//g;
  let count = 0;
  for (const m of text.matchAll(re)) {
    count++;
    const name = m[2].toLowerCase();
    const p = new Params(tokenizeSfcParams(m[3]));
    try {
      switch (name) {
        case 'drawing_sheet_feature': {
          d.sheet = { name: p.str(), type: p.int(), orient: p.int(), x: p.num(), y: p.num() };
          d.items.push(...pending);
          pending = [];
          sheetSeen = true;
          continue;
        }
        case 'drawing_attribute_feature':
          d.attribute = {
            project: p.str(),
            construction: p.str(),
            contractType: p.str(),
            title: p.str(),
            number: p.str(),
            kind: p.str(),
            scale: p.str(),
            year: p.int(),
            month: p.int(),
            day: p.int(),
            contractor: p.str(),
            owner: p.str(),
          };
          continue;
        case 'layer_feature':
          d.layers.push({ name: p.str(), visible: p.int() !== 0 });
          continue;
        case 'pre_defined_font_feature':
        case 'pre_defined_colour_feature':
          continue;
        case 'user_defined_font_feature': {
          const nm = p.str();
          const segs = p.int();
          d.userLineTypes.push({ name: nm, pitch: p.list().slice(0, segs) });
          continue;
        }
        case 'user_defined_colour_feature':
          d.userColors.push([p.int(), p.int(), p.int()]);
          continue;
        case 'width_feature': {
          const w = p.num();
          // 既定義の 9 種類は番号が決まっているので、それ以外だけをユーザ定義線幅として数える
          if (!SXF_WIDTHS.some((v) => Math.abs(v - w) < 1e-6)) d.userWidths.push(w);
          continue;
        }
        case 'text_font_feature':
          d.fonts.push(p.str());
          continue;
        case 'sfig_org_feature':
          d.sfigs.push({ name: p.str(), flag: p.int(), items: pending });
          pending = [];
          continue;
        case 'composite_curve_org_feature': {
          const c: SxfCurve = { color: p.int(), type: p.int(), width: p.int(), visible: p.int() !== 0, segs: pending.filter(isCurveSegment) };
          const others = pending.length - c.segs.length;
          if (others) unsupported[$t`複合曲線の中の対応外の図形`] = (unsupported[$t`複合曲線の中の対応外の図形`] ?? 0) + others;
          curves.push(c);
          pending = [];
          continue;
        }
      }
      const f = geometry(name, p, curves);
      if (f === undefined) {
        unsupported[name] = (unsupported[name] ?? 0) + 1;
        continue;
      }
      if (f) {
        if (sheetSeen) d.items.push(f);
        else pending.push(f);
      }
    } catch {
      broken++;
    }
  }
  if (!count) throw new Error($t`SXF のフィーチャが見つかりません（SFC ファイルではないようです）`);
  if (!sheetSeen) warnings.push($t`用紙のフィーチャがありません。用紙は A3 横として読みました`);
  if (pending.length) d.items.push(...pending);
  if (broken) warnings.push($t`書き方の正しくないフィーチャ ${broken} 個を読み飛ばしました`);
  return { drawing: d, unsupported, warnings, encoding: 'shift_jis' };
}

// ================================================================ 書き出し

/** 長さ（小数 6 桁） */
export function fmtLen(v: number): string {
  const s = (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6);
  return s === '-0.000000' ? '0.000000' : s;
}

/** 角度・尺度（有効 15 桁） */
export function fmtReal(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-12) v = 0;
  const s = v.toPrecision(15);
  return /e/i.test(s) ? v.toFixed(15) : s;
}

const I = (v: number): string => `'${Math.round(v)}'`;
const L = (v: number): string => `'${fmtLen(v)}'`;
const A = (v: number): string => `'${fmtReal(v)}'`;
const S = (s: string): string => `\\'${s.replace(/\\/g, '\\\\')}\\'`;
const LIST = (vs: number[], f: (v: number) => string = fmtLen): string => `'(${vs.map(f).join(',')})'`;
const INTS = (vs: number[]): string => `'(${vs.map((v) => String(Math.round(v))).join(',')})'`;

const attrP = (f: { layer: number; color: number; type: number; width: number }): string[] => [I(f.layer), I(f.color), I(f.type), I(f.width)];

function extP(e: SxfExtLine | null): string[] {
  const v = e ?? { x0: 0, y0: 0, x1: 0, y1: 0, x2: 0, y2: 0 };
  return [I(e ? 1 : 0), L(v.x0), L(v.y0), L(v.x1), L(v.y1), L(v.x2), L(v.y2)];
}

const arrowP = (a: SxfArrow): string[] => [I(a.code), I(a.inout), L(a.x), L(a.y), A(a.r)];

function textP(t: SxfDimText | null, withFlag = true): string[] {
  const v = t ?? { font: 1, str: '', x: 0, y: 0, h: 1, w: 1, spc: 0, angle: 0, slant: 0, bpnt: 1, direct: 1 };
  const out = [I(v.font), S(v.str), L(v.x), L(v.y), L(v.h), L(v.w), L(v.spc), A(v.angle), A(v.slant), I(v.bpnt), I(v.direct)];
  return withFlag ? [I(t ? 1 : 0), ...out] : out;
}

/** フィーチャ → [SFC の版の印, フィーチャ名, パラメータ] */
function featureRecord(f: SxfFeature, curveCode: (c: SxfCurve) => number): [string, string, string[]] {
  const area = (h: { out: SxfCurve; holes: SxfCurve[] }): string[] => [
    I(curveCode(h.out)),
    I(h.holes.length),
    INTS(h.holes.map(curveCode)),
  ];
  switch (f.k) {
    case 'point_marker':
      return ['', 'point_marker_feature', [I(f.layer), I(f.color), L(f.x), L(f.y), I(f.marker), A(f.angle), A(f.scale)]];
    case 'line':
      return ['', 'line_feature', [...attrP(f), L(f.x1), L(f.y1), L(f.x2), L(f.y2)]];
    case 'polyline':
      return ['', 'polyline_feature', [...attrP(f), I(f.xs.length), LIST(f.xs), LIST(f.ys)]];
    case 'circle':
      return ['', 'circle_feature', [...attrP(f), L(f.cx), L(f.cy), L(f.r)]];
    case 'arc':
      return ['', 'arc_feature', [...attrP(f), L(f.cx), L(f.cy), L(f.r), I(f.dir), A(f.a0), A(f.a1)]];
    case 'ellipse':
      return ['', 'ellipse_feature', [...attrP(f), L(f.cx), L(f.cy), L(f.rx), L(f.ry), A(f.rot)]];
    case 'ellipse_arc':
      return ['', 'ellipse_arc_feature', [...attrP(f), L(f.cx), L(f.cy), L(f.rx), L(f.ry), I(f.dir), A(f.rot), A(f.a0), A(f.a1)]];
    case 'text':
      return ['', 'text_string_feature', [I(f.layer), I(f.color), ...textP(f, false)]];
    case 'spline':
      return ['', 'spline_feature', [...attrP(f), I(f.closed ? 0 : 1), I(f.xs.length), LIST(f.xs), LIST(f.ys)]];
    case 'clothoid':
      return ['3.1', 'clothoid_feature', [...attrP(f), L(f.x), L(f.y), L(f.param), I(f.dir), A(f.angle), L(f.l0), L(f.l1)]];
    case 'sfig_locate':
      return ['', 'sfig_locate_feature', [I(f.layer), S(f.name), L(f.x), L(f.y), A(f.angle), A(f.rx), A(f.ry)]];
    case 'symbol':
      return ['', 'externally_defined_symbol_feature', [I(f.layer), I(f.colorFlag), I(f.color), S(f.name), L(f.x), L(f.y), A(f.angle), A(f.scale)]];
    case 'linear_dim':
      return [
        '',
        'linear_dim_feature',
        [...attrP(f), L(f.x1), L(f.y1), L(f.x2), L(f.y2), ...extP(f.ho1), ...extP(f.ho2), ...arrowP(f.arr1), ...arrowP(f.arr2), ...textP(f.text)],
      ];
    case 'curve_dim':
    case 'angular_dim':
      return [
        f.k === 'curve_dim' ? '3.1' : '',
        f.k === 'curve_dim' ? 'curve_dim_feature' : 'angular_dim_feature',
        [...attrP(f), L(f.cx), L(f.cy), L(f.r), A(f.a0), A(f.a1), ...extP(f.ho1), ...extP(f.ho2), ...arrowP(f.arr1), ...arrowP(f.arr2), ...textP(f.text)],
      ];
    case 'radius_dim':
      return ['', 'radius_dim_feature', [...attrP(f), L(f.x1), L(f.y1), L(f.x2), L(f.y2), ...arrowP(f.arr), ...textP(f.text)]];
    case 'diameter_dim':
      return ['', 'diameter_dim_feature', [...attrP(f), L(f.x1), L(f.y1), L(f.x2), L(f.y2), ...arrowP(f.arr1), ...arrowP(f.arr2), ...textP(f.text)]];
    case 'label':
      return ['', 'label_feature', [...attrP(f), I(f.xs.length), LIST(f.xs), LIST(f.ys), I(f.arrCode), A(f.arrR), ...textP(f.text)]];
    case 'balloon':
      return [
        '',
        'balloon_feature',
        [...attrP(f), I(f.xs.length), LIST(f.xs), LIST(f.ys), L(f.cx), L(f.cy), L(f.r), I(f.arrCode), A(f.arrR), ...textP(f.text)],
      ];
    case 'hatch_ext':
      return ['', 'externally_defined_hatch_feature', [I(f.layer), S(f.name), ...area(f)]];
    case 'hatch_fill':
      return ['', 'fill_area_style_colour_feature', [I(f.layer), I(f.color), ...area(f)]];
    case 'hatch_user':
      return [
        '',
        'fill_area_style_hatching_feature',
        [
          I(f.layer),
          I(f.lines.length),
          ...f.lines.map(
            (l) =>
              `'(${[Math.round(l.color), Math.round(l.type), Math.round(l.width)].join(',')},${[l.x, l.y, l.spacing].map(fmtLen).join(',')},${fmtReal(l.angle)})'`,
          ),
          ...area(f),
        ],
      ];
    case 'hatch_tiles':
      return [
        '',
        'fill_area_style_tiles_feature',
        [I(f.layer), S(f.name), I(f.color), L(f.x), L(f.y), L(f.v1), A(f.a1), L(f.v2), A(f.a2), A(f.sx), A(f.sy), A(f.angle), ...area(f)],
      ];
  }
}

export interface SxfFileInfo {
  fileName: string;
  /** 作成日時（ISO 形式。テスト用に固定できる） */
  time?: string;
  author?: string;
  organization?: string;
}

/** ヘッダセクション（SFC・P21 共通） */
export function sxfHeader(mode: 'feature' | 'AP202', info: SxfFileInfo, enc: (s: string) => string): string[] {
  const t = info.time ?? isoNow();
  return [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('SCADEC level2 ${mode === 'feature' ? 'feature_mode' : 'AP202_mode'}'),`,
    "        '2;1');",
    `FILE_NAME('${enc(info.fileName)}',`,
    `        '${t}',`,
    `        ('${enc(info.author ?? '')}'),`,
    `        ('${enc(info.organization ?? '')}'),`,
    "        'SCADEC_API_Ver3.10$$3.1',",
    "        'originalCAD',",
    "        '');",
    "FILE_SCHEMA(('ASSOCIATIVE_DRAUGHTING'));",
    'ENDSEC;',
  ];
}

function isoNow(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 書く順番: 色・線種・線幅・文字フォント・レイヤ・表題欄 → 複合図形定義（定義ごとに、ハッチングの複合曲線 → 中の図形 → 定義）
 * → 用紙の図形（ハッチングの複合曲線 → 図形）→ 用紙
 */
export function writeSfc(d: SxfDrawing, info: SxfFileInfo): { text: string; bytes: Uint8Array; lossyChars: number } {
  const lines: string[] = sxfHeader('feature', info, (s) => s.replace(/'/g, "''"));
  lines.push('DATA;');
  let id = 0;
  const rec = (ver: string, name: string, params: string[]): void => {
    id += 10;
    lines.push(`/*SXF${ver}`, `#${id} = ${name}(${params.join(',')})`, `SXF${ver}*/`);
  };

  for (const c of SXF_COLORS) rec('', 'pre_defined_colour_feature', [S(c.name)]);
  for (const [r, g, b] of d.userColors) rec('', 'user_defined_colour_feature', [I(r), I(g), I(b)]);
  for (const t of SXF_LINETYPES) rec('', 'pre_defined_font_feature', [S(t.name)]);
  for (const t of d.userLineTypes) rec('', 'user_defined_font_feature', [S(t.name), I(t.pitch.length), LIST(t.pitch)]);
  for (const w of SXF_WIDTHS) rec('', 'width_feature', [L(w)]);
  for (const w of d.userWidths) rec('', 'width_feature', [L(w)]);
  for (const f of d.fonts) rec('', 'text_font_feature', [S(f)]);
  for (const l of d.layers) rec('', 'layer_feature', [S(l.name), I(l.visible ? 1 : 0)]);
  const a = d.attribute;
  if (a) {
    rec('3', 'drawing_attribute_feature', [
      S(a.project),
      S(a.construction),
      S(a.contractType),
      S(a.title),
      S(a.number),
      S(a.kind),
      S(a.scale),
      I(a.year),
      I(a.month),
      I(a.day),
      S(a.contractor),
      S(a.owner),
    ]);
  }

  const curveCodes = new Map<SxfCurve, number>();
  const curveCode = (c: SxfCurve): number => curveCodes.get(c) ?? 0;
  const writeItems = (items: SxfFeature[]): void => {
    // ハッチングが使う複合曲線を先に定義する（構成要素 → 複合曲線定義）
    for (const f of items) {
      if (!isHatch(f)) continue;
      for (const c of [f.out, ...f.holes]) {
        if (curveCodes.has(c)) continue;
        for (const s of c.segs) rec(...featureRecord(s, curveCode));
        rec('', 'composite_curve_org_feature', [I(c.color), I(c.type), I(c.width), I(c.visible ? 1 : 0)]);
        curveCodes.set(c, curveCodes.size + 1);
      }
    }
    for (const f of items) rec(...featureRecord(f, curveCode));
  };
  for (const s of d.sfigs) {
    writeItems(s.items);
    rec('', 'sfig_org_feature', [S(s.name), I(s.flag)]);
  }
  writeItems(d.items);
  rec('', 'drawing_sheet_feature', [S(d.sheet.name), I(d.sheet.type), I(d.sheet.orient), I(d.sheet.x), I(d.sheet.y)]);
  lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
  const text = lines.join('\r\n');
  let lossyChars = 0;
  const bytes = encodeShiftJis(text, () => {
    lossyChars++;
    return '?';
  });
  return { text, bytes, lossyChars };
}
