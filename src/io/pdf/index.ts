/**
 * PDF の読み込み（図面化）の窓口。
 *
 * PDF の線や文字を、CAD の図形として取り込む。スキャンした画像の PDF は図形にできない（そう知らせる）。
 * 縮尺は、図面の中の「S=1/100」のような表記から選ぶ（なければ 1/1 = 用紙の mm のまま）。
 */
import type { CadDocument } from '../../core/document.ts';
import type { ImportReport } from '../dxf/reader.ts';
import { ContentReader, type PageContent } from './content.ts';
import { LAYER_FILL, LAYER_STROKE, LAYER_TEXT, PdfConverter, PT_MM } from './convert.ts';
import { PdfFile } from './file.ts';
import { $t } from '../../i18n/index.ts';

export interface PdfPageInfo {
  index: number;
  /** 表示の向きの大きさ（mm） */
  widthMm: number;
  heightMm: number;
  /** 決まった用紙の大きさなら、その名前（A3 など） */
  paper: string | null;
  landscape: boolean;
}

export interface ScaleGuess {
  /** 縮尺の分母（1/100 なら 100） */
  scale: number;
  /** 見つけた表記（「S=1/100」など）。見つからなければ null */
  found: string | null;
  /** ファイルに記録された縮尺（originalCAD で書き出した SVG） */
  fromFile?: boolean;
}

/** 読み込みの画面で使う、開いたファイル（PDF・SVG） */
export interface ImportSource {
  readonly pageCount: number;
  info(i: number): PdfPageInfo;
  content(i: number): PageContent;
  guessScale(i: number): ScaleGuess;
}

const PAPERS: { id: string; w: number; h: number }[] = [
  { id: 'A0', w: 1189, h: 841 },
  { id: 'A1', w: 841, h: 594 },
  { id: 'A2', w: 594, h: 420 },
  { id: 'A3', w: 420, h: 297 },
  { id: 'A4', w: 297, h: 210 },
  { id: 'A5', w: 210, h: 148 },
  { id: 'B1', w: 1030, h: 728 },
  { id: 'B2', w: 728, h: 515 },
  { id: 'B3', w: 515, h: 364 },
  { id: 'B4', w: 364, h: 257 },
  { id: 'B5', w: 257, h: 182 },
  { id: 'Letter', w: 279.4, h: 215.9 },
  { id: 'Legal', w: 355.6, h: 215.9 },
  { id: 'Tabloid', w: 431.8, h: 279.4 },
];

/** 用紙の大きさ（mm）→ 名前。決まった大きさでなければ null */
export function paperName(w: number, h: number): string | null {
  const a = Math.max(w, h);
  const b = Math.min(w, h);
  for (const p of PAPERS) if (Math.abs(p.w - a) <= 3 && Math.abs(p.h - b) <= 3) return p.id;
  return null;
}

/** よく使う縮尺 */
export const COMMON_SCALES = [1, 2, 3, 5, 10, 20, 25, 30, 40, 50, 60, 100, 150, 200, 250, 300, 400, 500, 600, 1000, 1200, 1500, 2000, 2500, 3000, 5000, 10000];

/**
 * 図面の文字から縮尺を探す。「S=1/100」「縮尺 1:50」「SCALE 1/200」など。
 * 「A1:1/100 A3:1/200」のように用紙ごとに書いてあれば、paper（このページの用紙）に合うほうを選ぶ
 */
export function detectScale(texts: string[], paper: string | null): ScaleGuess | null {
  const score = new Map<number, { s: number; found: string }>();
  const re = /(S\s*[=:]?\s*|縮尺\s*[=:]?\s*|SCALE\s*[=:]?\s*)?1\s*[/:]\s*(\d{1,5})(?![\d./])/gi;
  for (const raw of texts) {
    const t = raw
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/[／]/g, '/')
      .replace(/[：]/g, ':')
      .replace(/[＝]/g, '=')
      .replace(/[Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    re.lastIndex = 0;
    for (let m = re.exec(t); m; m = re.exec(t)) {
      const start = m.index + (m[1]?.length ?? 0);
      const before = t[start - 1];
      if (before && /[\d./]/.test(before)) continue;
      const n = Number(m[2]);
      if (!(n >= 1)) continue;
      let w = m[1] ? 3 : 1;
      w *= COMMON_SCALES.includes(n) ? 2 : 0.3;
      // 近くに用紙の名前（A1 など）があれば、このページの用紙と比べる
      const near = t.slice(Math.max(0, m.index - 8), m.index + m[0].length + 8);
      const pm = /\b([AB][0-5])\b/i.exec(near);
      if (pm && paper) {
        if (pm[1].toUpperCase() === paper.toUpperCase()) w += 6;
        else continue;
      }
      const cur = score.get(n);
      score.set(n, { s: (cur?.s ?? 0) + w, found: cur?.found ?? m[0].trim() });
    }
  }
  let best: { n: number; s: number; found: string } | null = null;
  for (const [n, v] of score) if (!best || v.s > best.s) best = { n, ...v };
  return best ? { scale: best.n, found: best.found } : null;
}

/** 開いた PDF（ページの中身は、必要になってから読む） */
export class PdfSource {
  readonly file: PdfFile;
  private reader: ContentReader;
  private contents = new Map<number, PageContent>();

  constructor(bytes: Uint8Array) {
    this.file = new PdfFile(bytes);
    if (this.file.encrypted) throw new Error($t`パスワードや使用制限のかかった（暗号化された）PDF は読み込めません`);
    if (!this.file.pages().length) throw new Error($t`PDF にページがありません`);
    this.reader = new ContentReader(this.file);
  }

  get pageCount(): number {
    return this.file.pages().length;
  }

  info(i: number): PdfPageInfo {
    const p = this.file.pages()[i];
    const [x0, y0, x1, y1] = p.box;
    const turned = p.rotate === 90 || p.rotate === 270;
    const w = (turned ? y1 - y0 : x1 - x0) * PT_MM;
    const h = (turned ? x1 - x0 : y1 - y0) * PT_MM;
    return { index: i, widthMm: w, heightMm: h, paper: paperName(w, h), landscape: w >= h };
  }

  content(i: number): PageContent {
    let c = this.contents.get(i);
    if (!c) {
      c = this.reader.read(this.file.pages()[i]);
      this.contents.set(i, c);
    }
    return c;
  }

  /** ページの文字から縮尺を推し量る（見つからなければ 1/1） */
  guessScale(i: number): ScaleGuess {
    const c = this.content(i);
    // 続いている文字列（1 字ずつの文字も）をつないでから探す
    const lines: string[] = [];
    let cur = '';
    let last: { ex: number; ey: number; em: number } | null = null;
    for (const t of c.texts) {
      const em = Math.hypot(t.bx, t.by) || 1;
      if (last && Math.hypot(t.x - last.ex, t.y - last.ey) < em * 0.8) cur += t.text;
      else {
        if (cur) lines.push(cur);
        cur = t.text;
      }
      last = { ex: t.ex, ey: t.ey, em };
    }
    if (cur) lines.push(cur);
    return detectScale(lines, this.info(i).paper) ?? { scale: 1, found: null };
  }
}

export interface PdfReadOptions {
  /** 読むページ（0 から）。省略するとすべて（横に並べる） */
  pages?: number[];
  /** 縮尺の分母。省略するとページごとに図面の表記から（なければ 1/1） */
  scale?: number;
  /** 文字を読むか（省略時は読む） */
  text?: boolean;
  /** 開いてある PDF（読み込みの画面で使ったもの） */
  source?: PdfSource;
}

/** ページ情報の文言（「A3 横（420 × 297 mm）」） */
export function pageLabel(p: PdfPageInfo): string {
  const size = `${fmt(p.widthMm)} × ${fmt(p.heightMm)} mm`;
  return p.paper ? $t`${p.paper} ${p.landscape ? $t`横` : $t`縦`}（${size}）` : size;
}

const fmt = (v: number): string => String(Math.round(v * 10) / 10);

export function readPdf(bytes: Uint8Array, fileName: string, opts: PdfReadOptions = {}): { doc: CadDocument; report: ImportReport } {
  const src = opts.source ?? new PdfSource(bytes);
  const all = Array.from({ length: src.pageCount }, (_, i) => i);
  const pages = (opts.pages ?? all).filter((i) => i >= 0 && i < src.pageCount);
  if (!pages.length) throw new Error($t`読み込むページがありません`);
  const scales = pages.map((i) => opts.scale ?? src.guessScale(i).scale);
  const conv = new PdfConverter(fileName, scales[0]);
  const warnings: string[] = [];
  let x = 0;
  let images = 0;
  let imageArea = 0;
  let pageArea = 0;
  let invisible = 0;
  let patterns = 0;
  const sheets: { page: number; x: number; widthMm: number; heightMm: number; scale: number; paper: string | null }[] = [];
  pages.forEach((i, k) => {
    const c = src.content(i);
    const info = src.info(i);
    const S = scales[k];
    conv.addPage(c, src.file.pages()[i], S, x, opts.text !== false);
    sheets.push({ page: i, x, widthMm: info.widthMm, heightMm: info.heightMm, scale: S, paper: info.paper });
    images += c.images;
    imageArea += c.imageArea;
    const [x0, y0, x1, y1] = src.file.pages()[i].box;
    pageArea += (x1 - x0) * (y1 - y0);
    invisible += c.invisibleText;
    patterns += c.patterns;
    x += info.widthMm * S * 1.1;
  });
  const doc = conv.doc;
  const st = conv.stats;
  doc.sourceExtras.pdf = { sheets };

  // --- 知らせること ---
  if (pages.length === 1) {
    const info = src.info(pages[0]);
    const guess = opts.scale === undefined ? src.guessScale(pages[0]) : null;
    const how = opts.scale !== undefined ? '' : guess?.found ? $t`（図面の「${guess.found}」から）` : $t`（縮尺の表記が見つからないので、用紙の大きさのまま）`;
    const of = src.pageCount > 1 ? $t`${src.pageCount} ページのうち ${pages[0] + 1} ページ目。` : '';
    warnings.push($t`${of}用紙 ${pageLabel(info)}、縮尺 1/${scales[0]}${how}で読み込みました`);
  } else {
    const list = pages.map((i, k) => $t`${i + 1} ページ目 1/${scales[k]}`).join('、');
    warnings.push($t`${pages.length} ページを左から順に並べて読み込みました（${list}）`);
  }
  if (st.pdfLayers) warnings.push($t`PDF のレイヤー ${st.pdfLayers} 個を、そのままレイヤーにしました`);
  else warnings.push($t`レイヤーのない PDF なので、線・塗りつぶし・文字をレイヤー「${LAYER_STROKE}」「${LAYER_FILL}」「${LAYER_TEXT}」に分けました`);
  if (st.unknownChars) warnings.push($t`字の分からない文字が ${st.unknownChars} 字あり、「?」にしました（フォントに文字の対応表がない PDF です）`);
  if (invisible) warnings.push($t`見えない文字 ${invisible} 個（スキャンした PDF の文字認識の結果など）は読み込んでいません`);
  if (st.white) warnings.push($t`白い線・塗りつぶし ${st.white} 個は読み込んでいません（紙の上では見えない図形や、下を隠すための塗りつぶしです）`);
  if (patterns) warnings.push($t`模様・グラデーションの塗りつぶし ${patterns} 個は読み込んでいません`);
  const scanned = images > 0 && imageArea > pageArea * 0.5;
  if (images && !doc.entities.length) {
    throw new Error($t`この PDF には線や文字がなく、画像だけです（スキャンした図面など）。画像の図面は CAD の図形にできません`);
  }
  if (!doc.entities.length) throw new Error($t`この PDF には、図形にできる線や文字がありません`);
  if (scanned) warnings.push($t`ページの大部分が画像です（スキャンした図面など）。画像は読み込めないので、線と文字だけを読み込みました`);
  else if (images) warnings.push($t`画像 ${images} 個は読み込んでいません`);
  if (src.file.repaired) warnings.push($t`PDF の目次が壊れていたので、ファイル全体を調べて読みました`);
  warnings.push($t`PDF は、保存すると DXF・JWW など別の形式になります（PDF への書き出しは「PDF で保存」で行います）`);

  const report: ImportReport = {
    format: 'PDF',
    version: src.file.version,
    encoding: 'Unicode',
    counts: st.counts,
    unsupported: {},
    warnings,
  };
  return { doc, report };
}
