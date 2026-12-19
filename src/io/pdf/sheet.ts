/**
 * PDF から読んだ図面の用紙（保存・印刷で、元の用紙・縮尺を引き継ぐため）。
 * 読み込みのときに doc.sourceExtras.pdf.sheets に入れておく。
 */
import type { CadDocument } from '../../core/document.ts';

export interface PdfSheet {
  /** 0 から数えたページの番号 */
  page: number;
  /** 図面の座標での用紙の左端（ページを横に並べたときのずれ） */
  x: number;
  /** 用紙の大きさ（mm、表示の向き） */
  widthMm: number;
  heightMm: number;
  /** 縮尺の分母 */
  scale: number;
  /** 決まった用紙の大きさなら、その名前（A3 など） */
  paper: string | null;
}

/**
 * 1 ページだけを読んだ PDF の図面なら、その用紙。
 * code は JWW・SXF の用紙の番号（0 = A0 … 4 = A4。それ以外の大きさは null）、
 * cx・cy は図面の座標での用紙の中心
 */
export function pdfSheetOf(doc: CadDocument): (PdfSheet & { code: number | null; cx: number; cy: number }) | null {
  const sheets = (doc.sourceExtras.pdf as { sheets?: PdfSheet[] } | undefined)?.sheets;
  if (!Array.isArray(sheets) || sheets.length !== 1) return null;
  const s = sheets[0];
  if (!(s.scale > 0) || !(s.widthMm > 0) || !(s.heightMm > 0)) return null;
  const i = ['A0', 'A1', 'A2', 'A3', 'A4'].indexOf(s.paper ?? '');
  return { ...s, code: i >= 0 ? i : null, cx: s.x + (s.widthMm * s.scale) / 2, cy: (s.heightMm * s.scale) / 2 };
}
