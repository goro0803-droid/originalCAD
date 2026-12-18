/**
 * レイアウト（ペーパー空間）。
 *
 * AutoCAD と同じく、図面にはモデル空間（実寸で描く所）と、いくつかのレイアウト（用紙の上に図枠・注記を描き、
 * ビューポートという窓からモデル空間を縮尺を付けて見せる所）がある。
 * ペーパー空間の図形は paperSpace = true で、layout にレイアウト名を持つ（座標は用紙上の mm）。
 */
import { key, type CadDocument } from './document.ts';
import type { Entity, ViewportEntity } from './entities.ts';
import { compose, rotation, scaling, translate as translation, type Mat } from './geometry.ts';
import { boxAddPoint, emptyBox, type BBox } from './bbox.ts';
import { $t } from '../i18n/index.ts';

export interface LayoutDef {
  name: string;
  /** 用紙の大きさ（mm。向きを反映した幅・高さ） */
  paperW: number;
  paperH: number;
  /** 用紙の左下の位置（ペーパー空間の座標） */
  paperX: number;
  paperY: number;
  /** 用紙の名前（A3 など。分かれば） */
  paperName?: string;
}

/** レイアウトの用紙として選べる大きさ（横向き） */
export const LAYOUT_PAPERS: { id: string; w: number; h: number }[] = [
  { id: 'A4', w: 297, h: 210 },
  { id: 'A3', w: 420, h: 297 },
  { id: 'A2', w: 594, h: 420 },
  { id: 'A1', w: 841, h: 594 },
  { id: 'A0', w: 1189, h: 841 },
  { id: 'B5', w: 257, h: 182 },
  { id: 'B4', w: 364, h: 257 },
  { id: 'B3', w: 515, h: 364 },
];

/** 用紙の大きさから名前（A3 など）を探す。向きは問わない */
export function paperNameOf(w: number, h: number): string | undefined {
  const a = Math.max(w, h);
  const b = Math.min(w, h);
  return LAYOUT_PAPERS.find((p) => Math.abs(p.w - a) < 1.5 && Math.abs(p.h - b) < 1.5)?.id;
}

export function newLayout(name: string, paper = 'A3', landscape = true): LayoutDef {
  const p = LAYOUT_PAPERS.find((x) => x.id === paper) ?? LAYOUT_PAPERS[1];
  return { name, paperW: landscape ? p.w : p.h, paperH: landscape ? p.h : p.w, paperX: 0, paperY: 0, paperName: p.id };
}

/** 新しいレイアウトの名前（レイアウト1, レイアウト2 …。同じ名前は避ける） */
export function newLayoutName(doc: CadDocument, base = $t`レイアウト`): string {
  for (let i = doc.layouts.length + 1; ; i++) {
    const n = `${base}${i}`;
    if (!findLayout(doc, n)) return n;
  }
}

export function findLayout(doc: CadDocument, name: string): LayoutDef | undefined {
  const k = key(name);
  return doc.layouts.find((l) => key(l.name) === k);
}

/** 図面にレイアウトが 1 つもなければ、既定のもの（A3 横）を作る */
export function ensureLayouts(doc: CadDocument): void {
  if (!doc.layouts.length) doc.layouts.push(newLayout($t`レイアウト1`));
  // どのレイアウトか分からないペーパー空間の図形は、最初のレイアウトのもの
  const first = doc.layouts[0].name;
  for (const e of doc.entities) if (e.paperSpace && (!e.layout || !findLayout(doc, e.layout))) e.layout = first;
}

/**
 * 図形がその空間（null = モデル空間、文字列 = レイアウト名）のものか
 */
export function inSpace(e: Entity, space: string | null): boolean {
  if (space === null) return !e.paperSpace;
  return !!e.paperSpace && key(e.layout ?? '') === key(space);
}

/** 用紙の範囲（ペーパー空間の座標） */
export function paperBox(l: LayoutDef): BBox {
  const b = emptyBox();
  boxAddPoint(b, { x: l.paperX, y: l.paperY });
  boxAddPoint(b, { x: l.paperX + l.paperW, y: l.paperY + l.paperH });
  return b;
}

/** ビューポートの縮尺（用紙 1 mm に、モデルの何単位が入るか＝縮尺の分母） */
export function viewportScaleDenom(v: ViewportEntity): number {
  return v.h > 0 ? v.viewHeight / v.h : 1;
}

/** モデル空間 → 用紙（ペーパー空間）の変換 */
export function viewportMatrix(v: ViewportEntity): Mat {
  const k = v.viewHeight > 0 ? v.h / v.viewHeight : 1;
  return compose(translation(v.c.x, v.c.y), compose(rotation(v.twist || 0), compose(scaling(k, k), translation(-v.viewCenter.x, -v.viewCenter.y))));
}

/** ビューポートの枠（用紙の上） */
export function viewportBox(v: ViewportEntity): BBox {
  return { minX: v.c.x - v.w / 2, minY: v.c.y - v.h / 2, maxX: v.c.x + v.w / 2, maxY: v.c.y + v.h / 2 };
}

/** ビューポートの中に見えるモデル空間の範囲（回転なしのとき） */
export function viewportModelBox(v: ViewportEntity): BBox {
  const k = v.viewHeight > 0 ? v.viewHeight / v.h : 1;
  const hw = (v.w * k) / 2;
  const hh = v.viewHeight / 2;
  return { minX: v.viewCenter.x - hw, minY: v.viewCenter.y - hh, maxX: v.viewCenter.x + hw, maxY: v.viewCenter.y + hh };
}

/** 縮尺の表示（1:100 など） */
export function scaleText(denom: number): string {
  if (!(denom > 0)) return '';
  if (denom >= 1) {
    const r = Math.round(denom * 1000) / 1000;
    return `1:${r.toLocaleString('ja-JP', { maximumFractionDigits: 3 })}`;
  }
  return `${(Math.round((1 / denom) * 1000) / 1000).toLocaleString('ja-JP', { maximumFractionDigits: 3 })}:1`;
}

/** 縮尺の入力（「100」「1/100」「1:100」「2:1」）を、縮尺の分母にする。読めなければ null */
export function parseScale(text: string): number | null {
  const t = text.normalize('NFKC').replace(/\s/g, '');
  let m = /^(\d+(?:\.\d+)?)[:/](\d+(?:\.\d+)?)$/.exec(t);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a > 0 && b > 0 ? b / a : null;
  }
  m = /^(\d+(?:\.\d+)?)$/.exec(t);
  if (m) {
    const v = Number(m[1]);
    return v > 0 ? v : null;
  }
  return null;
}

/** ビューポートの縮尺を変える（中心はそのまま） */
export function withScale(v: ViewportEntity, denom: number): ViewportEntity {
  return { ...v, viewHeight: v.h * denom };
}

/** よく使う縮尺 */
export const STANDARD_VP_SCALES = [1, 2, 5, 10, 20, 25, 30, 50, 100, 150, 200, 250, 300, 500, 1000];

/** ビューポートをモデルの範囲に合わせる（縮尺は、収まるいちばん大きな標準の縮尺にする） */
export function fitViewport(v: ViewportEntity, model: BBox, snapToStandard = true): ViewportEntity {
  const w = Math.max(model.maxX - model.minX, 1e-9);
  const h = Math.max(model.maxY - model.minY, 1e-9);
  let denom = Math.max(w / Math.max(v.w, 1e-9), h / Math.max(v.h, 1e-9)) * 1.05;
  if (snapToStandard) denom = STANDARD_VP_SCALES.find((s) => s >= denom) ?? denom;
  return { ...v, viewCenter: { x: (model.minX + model.maxX) / 2, y: (model.minY + model.maxY) / 2 }, viewHeight: v.h * denom };
}
