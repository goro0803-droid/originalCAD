/**
 * 印刷・PDF の共通部分。
 * 図面を、用紙（mm、左下が原点で上向きが +Y）の上の線・塗り・文字・点に変換する。
 * 見た目は画面の描画（view/renderer.ts）と同じ処理で作り、白い紙の上の色にする。
 */
import { boxValid, emptyBox, boxAddPoint, type BBox } from '../core/bbox.ts';
import type { CadDocument } from '../core/document.ts';
import type { Entity } from '../core/entities.ts';
import { entitiesBBox } from '../core/prims.ts';
import { estimateWidth, type Measure } from '../core/textlayout.ts';
import { paperOf } from '../io/jww/common.ts';
import { suggestJwwLayout } from '../io/jww/writer.ts';
import { pdfSheetOf, type SheetKind } from '../io/pdf/sheet.ts';
import { buildDisplayList, type DisplayList, type TextItem } from '../view/renderer.ts';
import { applyPenColor, pickPen, type PlotStyleTable, type RGB } from './ctb.ts';
import { RecPath, toPaperPath, type PaperPath, type Rect } from './path.ts';
import { findLayout, inSpace, paperBox, paperNameOf, viewportBox, viewportMatrix, type LayoutDef } from '../core/layout.ts';
import { key } from '../core/document.ts';
import { $t } from '../i18n/index.ts';

export interface PaperDef {
  id: string;
  label: string;
  /** 横向きのときの幅・高さ（mm） */
  w: number;
  h: number;
}

export const PRINT_PAPERS: PaperDef[] = [
  { id: 'A4', label: 'A4', w: 297, h: 210 },
  { id: 'A3', label: 'A3', w: 420, h: 297 },
  { id: 'A2', label: 'A2', w: 594, h: 420 },
  { id: 'A1', label: 'A1', w: 841, h: 594 },
  { id: 'A0', label: 'A0', w: 1189, h: 841 },
  { id: 'B5', label: $t`B5（JIS）`, w: 257, h: 182 },
  { id: 'B4', label: $t`B4（JIS）`, w: 364, h: 257 },
  { id: 'B3', label: $t`B3（JIS）`, w: 515, h: 364 },
];

export const paperDef = (id: string): PaperDef => PRINT_PAPERS.find((p) => p.id === id) ?? PRINT_PAPERS[1];

/** 印刷する範囲: 図面全体 / 今の画面 / 窓で指定 / JWW の用紙枠 / レイアウトの用紙 */
export type PlotArea = 'extents' | 'view' | 'window' | 'paper' | 'layout';

export interface PlotSettings {
  paper: string;
  landscape: boolean;
  area: PlotArea;
  /** area が 'window' のときの範囲（図面の座標） */
  window?: BBox;
  /** area が 'view' のときの範囲（今の画面に見えている範囲） */
  view?: BBox;
  /** 縮尺の分母（1/N）。'fit' は用紙に合わせる */
  scale: number | 'fit';
  /** 用紙に合わせるときの余白（mm） */
  margin: number;
  /** 白黒で印刷する（線・文字をすべて黒にする） */
  mono: boolean;
  /** 線の太さ（mm）。幅のあるポリラインは、その幅のほうが太ければその幅 */
  lineWidth: number;
  /**
   * 印刷スタイル表（CTB・STB）。あれば白黒・カラーの代わりに、色番号（CTB）・印刷スタイル名（STB）ごとの
   * 色・濃さ・線の太さを使う。線の太さが「オブジェクトの線の太さを使う」のものは lineWidth で印刷する
   */
  ctb?: PlotStyleTable | null;
  /**
   * 図形の線の太さ（AutoCAD の線の太さの属性）で印刷する（省略時は true）。
   * 線の太さが「既定」の図形と、false のときは lineWidth で印刷する。印刷スタイル表に線の太さがあれば、そちらが優先
   */
  objectLineweights?: boolean;
}

export type { RGB };
/** 2 次元の変換 [a b c d e f]（x' = a x + c y + e, y' = b x + d y + f） */
export type Mat6 = [number, number, number, number, number, number];

export interface PlotPage {
  /** 用紙の大きさ（mm、向きを反映したもの） */
  width: number;
  height: number;
  /** 描く範囲（この外は描かない） */
  clip: Rect;
  fills: { rgb: RGB; path: PaperPath }[];
  strokes: { rgb: RGB; width: number; dash: number[] | null; path: PaperPath }[];
  /** m は文字の座標（1 = 文字の高さ、上向きが +Y）→ 用紙の座標 */
  texts: { rgb: RGB; value: string; m: Mat6 }[];
  dots: { rgb: RGB; x: number; y: number; size: number }[];
  /** 図面の名前（PDF の題名に使う） */
  title: string;
  /** 図面の 1 単位が用紙上で何 mm か（k）と、用紙の中心に置いた図面の点（cx・cy）。SVG に書いて、読み直すときに元の位置へ戻す */
  frame?: { k: number; cx: number; cy: number };
}

/** 文字の寸法（文字の高さ＝1 としたときの値） */
export interface GlyphMetrics {
  width(s: string): number;
  /** 基準線から上端まで */
  ascent: number;
  /** 基準線から下端まで（正の値） */
  descent: number;
}

/** MS ゴシックの寸法（半角＝0.5、全角＝1）。フォントが読めないときに使う */
export const MONO_METRICS: GlyphMetrics = {
  width(s: string): number {
    let w = 0;
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      w += c < 0x1100 || (c >= 0xff61 && c <= 0xff9f) ? 0.5 : 1;
    }
    return w;
  },
  ascent: 0.859,
  descent: 0.141,
};

// ---------------------------------------------------------------------------
// 図面の記録（設定を変えても作り直さずに済むよう、用紙に置く前の形で持つ）
// ---------------------------------------------------------------------------

export interface RecordedDrawing {
  doc: CadDocument;
  dl: DisplayList;
  /** レイアウトを印刷するとき: そのレイアウトと、ビューポートの中身（用紙の座標。clip の外は描かない） */
  layout?: LayoutDef;
  parts?: { dl: DisplayList; clip: BBox }[];
  /** 表示しているレイヤーの図形全体の範囲 */
  extents: BBox;
}

const layerShown = (doc: CadDocument, e: Entity): boolean => {
  const L = doc.getLayer(e.layer);
  return !L || (L.visible && !L.frozen);
};

/** 図面を記録する。space はレイアウト名（省略・null はモデル空間） */
export function recordDrawing(doc: CadDocument, measure: Measure = estimateWidth, space: string | null = null): RecordedDrawing {
  const layout = space === null ? undefined : findLayout(doc, space);
  if (layout) return recordLayout(doc, measure, layout);
  const model = doc.entities.filter((e) => !e.paperSpace);
  const extents = entitiesBBox(
    model.filter((e) => layerShown(doc, e)),
    doc,
  );
  const origin = boxValid(extents) ? { x: (extents.minX + extents.maxX) / 2, y: (extents.minY + extents.maxY) / 2 } : { x: 0, y: 0 };
  const dl = buildDisplayList(doc, model, { dark: false, origin, measure, makePath: () => new RecPath() });
  return { doc, dl, extents };
}

/** レイアウト: 用紙の上の図形と、ビューポートごとの中身（モデルを用紙の座標に移したもの） */
function recordLayout(doc: CadDocument, measure: Measure, layout: LayoutDef): RecordedDrawing {
  const paper = doc.entities.filter((e) => inSpace(e, layout.name));
  const extents = paperBox(layout);
  const origin = { x: layout.paperX, y: layout.paperY };
  const dl = buildDisplayList(doc, paper, { dark: false, origin, measure, makePath: () => new RecPath() });
  const model = doc.entities.filter((e) => !e.paperSpace);
  const parts: { dl: DisplayList; clip: BBox }[] = [];
  for (const v of paper) {
    if (v.type !== 'viewport' || !v.on || !layerShown(doc, v)) continue;
    const vdl = buildDisplayList(doc, model, {
      dark: false,
      origin,
      measure,
      makePath: () => new RecPath(),
      matrix: viewportMatrix(v),
      hiddenLayers: new Set((v.frozenLayers ?? []).map((n) => key(n))),
    });
    parts.push({ dl: vdl, clip: viewportBox(v) });
  }
  return { doc, dl, extents, layout, parts };
}

// ---------------------------------------------------------------------------
// 初期設定・範囲
// ---------------------------------------------------------------------------

/**
 * 元の図面の用紙枠（図面の座標）。
 * JWW から開いた図面: Jw_cad は用紙の中心が原点（図形ファイル JWS には用紙がない）。
 * PDF・SVG から開いた図面（1 ページ）: そのページの用紙
 */
export function jwwPaperFrame(doc: CadDocument): { frame: BBox; scale: number; paper: string; source: 'jww' | SheetKind; landscape: boolean } | null {
  const pdf = pdfSheetOf(doc);
  if (pdf?.paper) {
    const frame = emptyBox();
    const y = pdf.y ?? 0;
    boxAddPoint(frame, { x: pdf.x, y });
    boxAddPoint(frame, { x: pdf.x + pdf.widthMm * pdf.scale, y: y + pdf.heightMm * pdf.scale });
    return { frame, scale: pdf.scale, paper: pdf.paper, source: pdf.kind ?? 'pdf', landscape: pdf.widthMm >= pdf.heightMm };
  }
  if (doc.sourceExtras.jwwHeader === undefined || doc.sourceExtras.jwsBase !== undefined) return null;
  const lay = suggestJwwLayout(doc);
  const p = paperOf(lay.paperSize);
  const s = lay.scale;
  const frame = emptyBox();
  boxAddPoint(frame, { x: (-p.w / 2) * s, y: (-p.h / 2) * s });
  boxAddPoint(frame, { x: (p.w / 2) * s, y: (p.h / 2) * s });
  return { frame, scale: s, paper: p.label, source: 'jww', landscape: true };
}

/**
 * 図面に合った初期設定。
 * JWW から開いた図面で用紙が A0〜A4 なら、その用紙・縮尺で用紙枠を印刷する。
 * それ以外は A3 で図面全体を用紙に合わせ、横長なら横向き
 */
export function defaultPlotSettings(rec: RecordedDrawing): PlotSettings {
  const base: PlotSettings = { paper: 'A3', landscape: true, area: 'extents', scale: 'fit', margin: 10, mono: true, lineWidth: 0.18 };
  const L = rec.layout;
  if (L) {
    // レイアウトは、その用紙に 1:1 で印刷する
    const id = paperNameOf(L.paperW, L.paperH);
    const paper = id && PRINT_PAPERS.some((p) => p.id === id) ? id : 'A3';
    return { ...base, paper, landscape: L.paperW >= L.paperH, area: 'layout', scale: id ? 1 : 'fit', margin: id ? 0 : 10 };
  }
  const jww = jwwPaperFrame(rec.doc);
  if (jww && PRINT_PAPERS.some((p) => p.id === jww.paper)) return { ...base, paper: jww.paper, landscape: jww.landscape, area: 'paper', scale: jww.scale };
  const b = rec.extents;
  if (boxValid(b)) base.landscape = b.maxX - b.minX >= b.maxY - b.minY;
  return base;
}

/** 印刷する範囲（図面の座標）。範囲がなければ null */
export function plotAreaBox(rec: RecordedDrawing, s: PlotSettings): BBox | null {
  let b: BBox | null = null;
  if (s.area === 'extents') b = rec.extents;
  else if (s.area === 'paper') b = jwwPaperFrame(rec.doc)?.frame ?? rec.extents;
  else if (s.area === 'layout') b = rec.layout ? paperBox(rec.layout) : rec.extents;
  else if (s.area === 'view') b = s.view ?? null;
  else b = s.window ?? null;
  return b && boxValid(b) ? b : null;
}

export interface PlotFrame {
  width: number;
  height: number;
  /** 図面の 1 単位が用紙上で何 mm か */
  k: number;
  /** 範囲の中心（図面の座標）。用紙の中心に置く */
  cx: number;
  cy: number;
  /** 範囲の用紙上の位置（用紙からはみ出す分は除いたもの） */
  clip: Rect;
}

export function plotFrame(rec: RecordedDrawing, s: PlotSettings): PlotFrame | null {
  const area = plotAreaBox(rec, s);
  if (!area) return null;
  const pd = paperDef(s.paper);
  const width = s.landscape ? pd.w : pd.h;
  const height = s.landscape ? pd.h : pd.w;
  const aw = Math.max(area.maxX - area.minX, 1e-9);
  const ah = Math.max(area.maxY - area.minY, 1e-9);
  const k =
    s.scale === 'fit'
      ? Math.min(Math.max(width - 2 * s.margin, 1) / aw, Math.max(height - 2 * s.margin, 1) / ah)
      : 1 / s.scale;
  const cx = (area.minX + area.maxX) / 2;
  const cy = (area.minY + area.maxY) / 2;
  // 図面全体のときは用紙全体に描く（線の太さのはみ出しを切らないため）。それ以外は範囲の中だけ
  let clip: Rect = { x: 0, y: 0, w: width, h: height };
  if (s.area !== 'extents') {
    const x0 = Math.max(0, width / 2 - (aw * k) / 2);
    const y0 = Math.max(0, height / 2 - (ah * k) / 2);
    const x1 = Math.min(width, width / 2 + (aw * k) / 2);
    const y1 = Math.min(height, height / 2 + (ah * k) / 2);
    clip = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }
  return { width, height, k, cx, cy, clip };
}

// ---------------------------------------------------------------------------
// 色
// ---------------------------------------------------------------------------

/** CSS の色（#rrggbb・rgb()・rgba()）を、白い紙に重ねたときの色にする */
export function cssToRgb(css: string, mono: boolean): RGB {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 1;
  const hex = /^#([0-9a-f]{6})$/i.exec(css);
  const fn = /^rgba?\(([^)]+)\)$/i.exec(css);
  if (hex) {
    const v = parseInt(hex[1], 16);
    r = (v >> 16) & 255;
    g = (v >> 8) & 255;
    b = v & 255;
  } else if (fn) {
    const p = fn[1].split(',').map((x) => Number(x.trim()));
    [r, g, b] = p;
    if (p.length > 3 && Number.isFinite(p[3])) a = p[3];
  }
  if (mono) r = g = b = 0;
  const blend = (c: number): number => Math.round(255 - a * (255 - c));
  return [blend(r), blend(g), blend(b)];
}

// ---------------------------------------------------------------------------
// 用紙に置く
// ---------------------------------------------------------------------------

/** 文字の配置: 文字の座標（1 = 文字の高さ）→ 用紙の座標 */
export function placeText(t: TextItem, k: number, map: (x: number, y: number) => [number, number], metrics: GlyphMetrics): Mat6 | null {
  const wEm = metrics.width(t.value);
  let h = t.h;
  let sx = t.wf || 1;
  if (t.fitWidth && wEm > 0) {
    if (t.fitMode === 'fit') sx = t.fitWidth / (wEm * h);
    else {
      h = t.fitWidth / wEm;
      sx = 1;
    }
  }
  if (!(h > 0)) return null;
  const frac = t.align === 'center' ? 0.5 : t.align === 'right' || t.align === 'end' ? 1 : 0;
  const dx = -wEm * frac;
  const { ascent: asc, descent: desc } = metrics;
  const dy =
    t.baseline === 'top' || t.baseline === 'hanging'
      ? -asc
      : t.baseline === 'bottom' || t.baseline === 'ideographic'
        ? desc
        : t.baseline === 'middle'
          ? -(asc - desc) / 2
          : 0;
  const K = k * h;
  const c = Math.cos(t.rot);
  const s = Math.sin(t.rot);
  const tn = Math.tan(t.oblique || 0);
  const my = t.mirror ? -1 : 1;
  // 回転 × 斜体 × （幅の倍率・裏返し）
  const a = K * c * sx;
  const b = K * s * sx;
  const cc = K * (c * tn - s) * my;
  const d = K * (s * tn + c) * my;
  const [X, Y] = map(t.x, t.y);
  return [a, b, cc, d, X + a * dx + cc * dy, Y + b * dx + d * dy];
}

/** 文字の外枠（基準線の左端を原点にした em 単位の箱）の四隅を、用紙の上の点にする */
function textCorners(m: Mat6, wEm: number, metrics: GlyphMetrics): [number, number][] {
  const [a, b, c, d, e, f] = m;
  const xs = [0, Math.max(wEm, 0)];
  const ys = [-metrics.descent, metrics.ascent];
  return xs.flatMap((x) => ys.map((y): [number, number] => [a * x + c * y + e, b * x + d * y + f]));
}

/** 点の集まりを囲む箱が、四角と重なるか */
function overlaps(pts: [number, number][], r: Rect): boolean {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return Math.max(...xs) >= r.x && Math.min(...xs) <= r.x + r.w && Math.max(...ys) >= r.y && Math.min(...ys) <= r.y + r.h;
}

/** 色番号・印刷スタイル名・線の太さ（表示リストの項目が持っている） */
interface PenKey {
  aci: number;
  ps: string;
  lw: number;
}

/** 線の太さ「0.00 mm」の図形を印刷する太さ（AutoCAD は「いちばん細い線」で印刷する） */
const THINNEST = 0.05;

/** 図形の色（css・色番号・印刷スタイル名）を、印刷の色にする */
function plotColor(css: string, k: PenKey, s: PlotSettings): RGB {
  if (!s.ctb) return cssToRgb(css, s.mono);
  return applyPenColor(pickPen(s.ctb, k.aci, k.ps), cssToRgb(css, false));
}

/**
 * 印刷する線の太さ（mm）。印刷スタイル表の線の太さ → 図形の線の太さ → 画面で選んだ太さ（既定）の順に決める
 */
export function plotWidth(k: PenKey, s: PlotSettings): number {
  const fromTable = s.ctb ? pickPen(s.ctb, k.aci, k.ps).lineweight : null;
  if (fromTable !== null) return fromTable;
  if (s.objectLineweights !== false && k.lw >= 0) return k.lw === 0 ? THINNEST : k.lw / 100;
  return s.lineWidth;
}

/** 記録した図面を、設定どおりに用紙へ置く */
export function layoutPlot(rec: RecordedDrawing, s: PlotSettings, metrics: GlyphMetrics, title = rec.doc.fileName): PlotPage | null {
  const f = plotFrame(rec, s);
  if (!f) return null;
  const { k } = f;
  const mapAbs = (x: number, y: number): [number, number] => [(x - f.cx) * k + f.width / 2, (y - f.cy) * k + f.height / 2];
  const page: PlotPage = { width: f.width, height: f.height, clip: f.clip, fills: [], strokes: [], texts: [], dots: [], title, frame: { k, cx: f.cx, cy: f.cy } };
  // ビューポートの中身は、その枠で切り取る
  for (const part of rec.parts ?? []) {
    const [x0, y0] = mapAbs(part.clip.minX, part.clip.minY);
    const [x1, y1] = mapAbs(part.clip.maxX, part.clip.maxY);
    const cx0 = Math.max(Math.min(x0, x1), f.clip.x);
    const cy0 = Math.max(Math.min(y0, y1), f.clip.y);
    const cx1 = Math.min(Math.max(x0, x1), f.clip.x + f.clip.w);
    const cy1 = Math.min(Math.max(y0, y1), f.clip.y + f.clip.h);
    if (cx1 <= cx0 || cy1 <= cy0) continue;
    addDisplayList(page, part.dl, { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 }, f, s, metrics);
  }
  addDisplayList(page, rec.dl, f.clip, f, s, metrics);
  return page;
}

/** 表示リストを、clip の中だけ用紙に置く */
function addDisplayList(page: PlotPage, dl: DisplayList, clip: Rect, f: PlotFrame, s: PlotSettings, metrics: GlyphMetrics): void {
  const { k } = f;
  const ox = dl.origin.x;
  const oy = dl.origin.y;
  const mapRel = (x: number, y: number): [number, number] => [(x + ox - f.cx) * k + f.width / 2, (y + oy - f.cy) * k + f.height / 2];
  const mapAbs = (x: number, y: number): [number, number] => [(x - f.cx) * k + f.width / 2, (y - f.cy) * k + f.height / 2];
  const rec = { dl };
  // 図面の座標（表示リストの原点からの相対値）→ 用紙
  for (const g of rec.dl.fills.values()) {
    const path = toPaperPath((g.path as RecPath).ops, mapRel, clip);
    if (path.length) page.fills.push({ rgb: plotColor(g.css, g, s), path });
  }
  for (const g of rec.dl.strokes.values()) {
    const path = toPaperPath((g.path as RecPath).ops, mapRel, clip);
    if (!path.length) continue;
    let dash = g.dash ? g.dash.map((v) => v * k) : null;
    // 用紙の上で細かすぎる破線は実線にする（画面と同じ考え方）
    if (dash && dash.reduce((a, b) => a + b, 0) < 0.3) dash = null;
    page.strokes.push({ rgb: plotColor(g.css, g, s), width: Math.max(g.width * k, plotWidth(g, s)), dash, path });
  }
  for (const t of rec.dl.texts) {
    if (!t.value || !(t.h > 0)) continue;
    const [X, Y] = mapAbs(t.x, t.y);
    const r = t.r * k;
    if (X + r < clip.x || X - r > clip.x + clip.w || Y + r < clip.y || Y - r > clip.y + clip.h) continue;
    const m = placeText(t, k, mapAbs, metrics);
    // 文字の四隅が描く範囲に少しもかからないものは入れない（PDF で見えない文字が検索に出ないように）
    if (m && overlaps(textCorners(m, metrics.width(t.value), metrics), clip)) {
      page.texts.push({ rgb: plotColor(t.css, t, s), value: t.value, m });
    }
  }
  for (const p of rec.dl.points) {
    const [X, Y] = mapAbs(p.x, p.y);
    if (X < clip.x || X > clip.x + clip.w || Y < clip.y || Y > clip.y + clip.h) continue;
    page.dots.push({ rgb: plotColor(p.css, p, s), x: X, y: Y, size: Math.max(0.5, plotWidth(p, s) * 2) });
  }
}

/** 用紙上で、図面の 1 mm が何 mm になるかの表示用（例: 「1/100」「約 1/137」） */
export function scaleLabel(k: number): string {
  if (!(k > 0)) return '';
  const n = 1 / k;
  if (Math.abs(n - Math.round(n)) < 1e-6) return `1/${Math.round(n).toLocaleString('ja-JP')}`;
  if (n >= 1) return $t`約 1/${n.toLocaleString('ja-JP', { maximumFractionDigits: n < 10 ? 2 : 0 })}`;
  return $t`約 ${(1 / n).toLocaleString('ja-JP', { maximumFractionDigits: 2 })}/1`;
}
