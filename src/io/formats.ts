/**
 * ファイル形式の判定と、読み込み・書き出しの窓口。
 * 新しい形式（DWG・JWW・SXF）は、ここに読み書き関数を追加していく。
 */
import type { CadDocument } from '../core/document.ts';
import { bindAllForSave, xrefBlocks, xrefInfoOf } from '../core/xref.ts';
import { readDxf, type ImportReport } from './dxf/reader.ts';
import { dxfR12LayoutNotes, writeDxfR12 } from './dxf/writer.ts';
import { DEFAULT_DXF_VERSION, dxf2000Notes, writeDxf2000, type DxfVersion } from './dxf/writer2000.ts';
import { writeDwgVia, type DwgConverter } from './dwgwriter.ts';
// 窓口は小さい。LibreDWG（WebAssembly）は、DWG を初めて開くときに Worker の中で読み込む
import { readDwgBackground } from './dwg/client.ts';
import { readJwc, readJws, readJww } from './jww/reader.ts';
import { writeJww, type JwwWriteOptions } from './jww/writer.ts';
import { readP21, readSfc, readSxfZip, writeSxf, writeSxfZip, type SxfWriteOptions } from './sxf/index.ts';
import { isZip } from './zip.ts';
import { readPdf, type PdfReadOptions } from './pdf/index.ts';
import { isGzip, looksLikeSvg, readSvg, type SvgReadOptions } from './svg/reader.ts';
import { looksLikeHpgl, readHpgl, type HpglReadOptions } from './hpgl/reader.ts';
import { isOle, looksLikeDgn, readDgn } from './dgn/reader.ts';
import { writeDgn } from './dgn/writer.ts';
import { looksLikeIges, readIges } from './iges/reader.ts';
import { writeIges } from './iges/writer.ts';
import { $t } from '../i18n/index.ts';

export type FormatId = 'dxf' | 'dwg' | 'jww' | 'jws' | 'jwc' | 'sfc' | 'p21' | 'sfz' | 'p2z' | 'pdf' | 'svg' | 'hpgl' | 'dgn' | 'iges' | 'unknown';

export interface FormatInfo {
  label: string;
  canRead: boolean;
  canWrite: boolean;
}

export const FORMATS: Record<Exclude<FormatId, 'unknown'>, FormatInfo> = {
  dxf: { label: 'DXF', canRead: true, canWrite: true },
  dwg: { label: $t`DWG（AutoCAD）`, canRead: true, canWrite: false },
  jww: { label: $t`JWW（Jw_cad）`, canRead: true, canWrite: true },
  jws: { label: $t`JWS（Jw_cad の図形）`, canRead: true, canWrite: true },
  jwc: { label: $t`JWC（Jw_cad の DOS 版）`, canRead: true, canWrite: false },
  sfc: { label: $t`SFC（SXF）`, canRead: true, canWrite: true },
  p21: { label: $t`P21（SXF）`, canRead: true, canWrite: true },
  sfz: { label: $t`SFZ（SXF・圧縮）`, canRead: true, canWrite: true },
  p2z: { label: $t`P2Z（SXF・圧縮）`, canRead: true, canWrite: true },
  // PDF への書き出しは「PDF で保存」（印刷と同じ仕組み）で行う
  pdf: { label: $t`PDF（線と文字を図形に）`, canRead: true, canWrite: false },
  // SVG への書き出しは「SVG で保存」（印刷と同じ仕組み）で行う
  svg: { label: $t`SVG（線と文字を図形に）`, canRead: true, canWrite: false },
  // HPGL への書き出しも「HPGL で保存」（印刷と同じ仕組み）で行う
  hpgl: { label: $t`HPGL（線と文字を図形に）`, canRead: true, canWrite: false },
  dgn: { label: $t`DGN（MicroStation V7）`, canRead: true, canWrite: true },
  iges: { label: $t`IGES（2D の線）`, canRead: true, canWrite: true },
};

/** 「開く」ダイアログで選べる拡張子 */
export const OPEN_ACCEPT = '.dxf,.dwg,.jww,.jws,.jwc,.sfc,.p21,.sfz,.p2z,.pdf,.svg,.svgz,.plt,.hpgl,.hgl,.hpg,.dgn,.igs,.iges';

export function extOf(name: string): string {
  const m = /\.([^.\\/]+)$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

/** 拡張子と中身の先頭から形式を判定 */
export function detectFormat(name: string, bytes: Uint8Array): FormatId {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 64));
  if (/^AC10\d\d/.test(head)) return 'dwg';
  // PDF は先頭 1 KB のどこかに %PDF- がある（前に余分なバイトのあるファイルもある）
  if (new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) return 'pdf';
  if (head.startsWith('JwwData.')) return 'jww';
  if (head.startsWith('JwsData.')) return 'jws';
  if (head.startsWith('jw_cad(c)data')) return 'jwc';
  // DGN V7 は設計ファイルの頭で始まる。V8 は OLE の複合ファイル（読めないことを知らせるため DGN として扱う）
  if (looksLikeDgn(bytes) || (isOle(bytes) && extOf(name) === 'dgn')) return 'dgn';
  // IGES は 80 文字の行で、1 行目の 73 文字目が S
  if (looksLikeIges(bytes)) return 'iges';
  // SVG は XML の文字。圧縮した SVGZ は gzip
  if (looksLikeSvg(bytes) || (isGzip(bytes) && extOf(name) === 'svgz')) return 'svg';
  if (isZip(bytes)) {
    // SFZ・P2Z は ZIP。どちらかは拡張子で決める（中身は開くときに確かめる）
    const e = extOf(name);
    return e === 'p2z' ? 'p2z' : e === 'sfz' ? 'sfz' : 'unknown';
  }
  if (head.startsWith('ISO-10303-21')) {
    // SFC と P21 は、どちらも STEP のヘッダで始まる。SFC は「feature_mode」と /*SXF … SXF*/ で見分ける
    const more = new TextDecoder('latin1').decode(bytes.subarray(0, 8192));
    return /feature_mode|\/\*SXF/i.test(more) ? 'sfc' : 'p21';
  }
  // HPGL は IN; などの命令の文字（前に PJL・PCL の制御があることもある）
  if (looksLikeHpgl(bytes)) return 'hpgl';
  const ext = extOf(name);
  if (ext === 'svgz') return 'svg';
  if (ext === 'plt' || ext === 'hgl' || ext === 'hpg') return 'hpgl';
  if (ext === 'igs') return 'iges';
  if (ext in FORMATS) return ext as FormatId;
  if (/^\s*0\s*\r?\n\s*SECTION/.test(head)) return 'dxf';
  return 'unknown';
}

export interface OpenResult {
  doc: CadDocument;
  report: ImportReport;
}

export interface OpenOptions {
  /** PDF を読むときのページ・縮尺など（省略するとすべてのページを、図面の縮尺の表記に合わせて読む） */
  pdf?: PdfReadOptions;
  /** SVG を読むときの縮尺など（省略すると、記録された縮尺か図面の縮尺の表記に合わせて読む） */
  svg?: SvgReadOptions;
  /** HPGL を読むときの縮尺など */
  hpgl?: HpglReadOptions;
}

/** ファイルを開く。DWG のときは読み込み部品（WebAssembly）を初回だけ取り寄せ、裏（Web Worker）で読むので非同期 */
export async function openCadFile(name: string, bytes: Uint8Array, opts: OpenOptions = {}): Promise<OpenResult> {
  const fmt = detectFormat(name, bytes);
  switch (fmt) {
    case 'pdf':
      return readPdf(bytes, name, opts.pdf);
    case 'svg':
      return readSvg(bytes, name, opts.svg);
    case 'hpgl':
      return readHpgl(bytes, name, opts.hpgl);
    case 'dgn':
      return readDgn(bytes, name);
    case 'iges':
      return readIges(bytes, name);
    case 'dxf':
      return readDxf(bytes, name);
    case 'dwg': {
      // 大きな DWG でも画面が止まらないように、裏（Web Worker）で読む
      return readDwgBackground(bytes, name);
    }
    case 'jww':
      return readJww(bytes, name);
    case 'jws':
      return readJws(bytes, name);
    case 'sfz':
    case 'p2z':
      return readSxfZip(bytes, name, fmt);
    case 'jwc':
      return readJwc(bytes, name);
    case 'sfc':
      return readSfc(bytes, name);
    case 'p21':
      return readP21(bytes, name);
    default:
      throw new Error($t`対応していないファイル形式です。`);
  }
}

export interface SaveOptions {
  /** JWW で保存するときの縮尺・用紙など */
  jww?: JwwWriteOptions;
  /** SXF（SFC・P21）で保存するときの縮尺・用紙など */
  sxf?: SxfWriteOptions;
  /** DXF: 外部参照を図面に取り込んで（バインドして）保存する */
  bindXrefs?: boolean;
  /** DXF 2000 以降・DWG: 書き出す版（AC1015〜AC1032） */
  dxfVersion?: DxfVersion;
  /** DWG: DXF を DWG にする変換（アプリ版で ODA File Converter を使う。ないときは DWG で保存できない） */
  toDwg?: DwgConverter;
}

export interface SaveResult {
  bytes: Uint8Array;
  /** 保存はできたが、知らせておきたいこと（置き換えた図形など） */
  warnings: string[];
}

export interface SaveFormat {
  id: 'dxf-new' | 'dwg' | 'dxf-r12-sjis' | 'jww' | 'jws' | 'sfc' | 'p21' | 'sfz' | 'p2z' | 'dgn' | 'iges';
  label: string;
  ext: string;
  write: (doc: CadDocument, opts?: SaveOptions) => SaveResult | Promise<SaveResult>;
}

export const SAVE_FORMATS: SaveFormat[] = [
  {
    id: 'dxf-new',
    label: $t`DXF 2000 以降（線の太さ・印刷スタイル・すべてのレイアウトも残す）`,
    ext: 'dxf',
    write: (doc, opts) => {
      const version = opts?.dxfVersion ?? DEFAULT_DXF_VERSION;
      const xs = xrefBlocks(doc);
      const warnings: string[] = dxf2000Notes(doc);
      if (xs.length && opts?.bindXrefs) {
        const missing = xs.filter((b) => xrefInfoOf(b).status !== 'loaded').length;
        warnings.push($t`外部参照 ${xs.length} 個を図面に取り込んで保存しました${missing ? $t`（読み込めていない ${missing} 個は中身なし）` : ''}`);
        return { bytes: writeDxf2000(bindAllForSave(doc), { version }), warnings };
      }
      if (xs.length) warnings.push($t`外部参照 ${xs.length} 個は参照のまま保存しました（図面を渡すときは、参照先のファイルも一緒に渡してください）`);
      return { bytes: writeDxf2000(doc, { version }), warnings };
    },
  },
  {
    id: 'dwg',
    label: $t`DWG（ODA File Converter で変換・Windows 版）`,
    ext: 'dwg',
    write: async (doc, opts) => {
      if (!opts?.toDwg) throw new Error($t`DWG で保存できるのは Windows 版だけです`);
      const version = opts.dxfVersion ?? DEFAULT_DXF_VERSION;
      const xs = xrefBlocks(doc);
      const bind = xs.length > 0 && !!opts.bindXrefs;
      const r = await writeDwgVia(bind ? bindAllForSave(doc) : doc, version, opts.toDwg);
      if (bind) {
        const missing = xs.filter((b) => xrefInfoOf(b).status !== 'loaded').length;
        r.warnings.push($t`外部参照 ${xs.length} 個を図面に取り込んで保存しました${missing ? $t`（読み込めていない ${missing} 個は中身なし）` : ''}`);
      } else if (xs.length) r.warnings.push($t`外部参照 ${xs.length} 個は参照のまま保存しました（図面を渡すときは、参照先のファイルも一緒に渡してください）`);
      return r;
    },
  },
  {
    id: 'dxf-r12-sjis',
    label: $t`DXF R12（Shift_JIS・互換性重視）`,
    ext: 'dxf',
    write: (doc, opts) => {
      const xs = xrefBlocks(doc);
      const warnings: string[] = dxfR12LayoutNotes(doc);
      if (xs.length && opts?.bindXrefs) {
        const missing = xs.filter((b) => xrefInfoOf(b).status !== 'loaded').length;
        warnings.push($t`外部参照 ${xs.length} 個を図面に取り込んで保存しました${missing ? $t`（読み込めていない ${missing} 個は中身なし）` : ''}`);
        return { bytes: writeDxfR12(bindAllForSave(doc), { encoding: 'shift_jis' }), warnings };
      }
      if (xs.length) warnings.push($t`外部参照 ${xs.length} 個は参照のまま保存しました（図面を渡すときは、参照先のファイルも一緒に渡してください）`);
      return { bytes: writeDxfR12(doc, { encoding: 'shift_jis' }), warnings };
    },
  },
  {
    id: 'jww',
    label: $t`JWW（Jw_cad Ver.6 形式）`,
    ext: 'jww',
    write: (doc, opts) => {
      const r = writeJww(doc, opts?.jww);
      // JWW には外部参照がないので、読み込んだ中身を図面に入れる
      const xs = xrefBlocks(doc);
      const missing = xs.filter((b) => xrefInfoOf(b).status !== 'loaded').length;
      if (xs.length) r.warnings.push($t`外部参照 ${xs.length} 個の中身を図面に入れて保存しました${missing ? $t`（読み込めていない ${missing} 個は入っていません）` : ''}`);
      return { bytes: r.bytes, warnings: r.warnings };
    },
  },
  {
    id: 'jws',
    label: $t`JWS（Jw_cad の図形ファイル）`,
    ext: 'jws',
    write: (doc, opts) => {
      const r = writeJww(doc, { ...opts?.jww, jws: true });
      const xs = xrefBlocks(doc);
      if (xs.length) r.warnings.push($t`外部参照 ${xs.length} 個の中身を図形に入れて保存しました`);
      return { bytes: r.bytes, warnings: r.warnings };
    },
  },
  {
    id: 'sfc',
    label: $t`SFC（SXF Ver.3.1 レベル2・Shift_JIS）`,
    ext: 'sfc',
    write: (doc, opts) => sxfSave(doc, 'sfc', opts),
  },
  {
    id: 'p21',
    label: $t`P21（SXF Ver.3.1 レベル2・STEP AP202）`,
    ext: 'p21',
    write: (doc, opts) => sxfSave(doc, 'p21', opts),
  },
  {
    id: 'sfz',
    label: $t`SFZ（SFC を ZIP で圧縮）`,
    ext: 'sfz',
    write: (doc, opts) => sxfZipSave(doc, 'sfz', opts),
  },
  {
    id: 'p2z',
    label: $t`P2Z（P21 を ZIP で圧縮）`,
    ext: 'p2z',
    write: (doc, opts) => sxfZipSave(doc, 'p2z', opts),
  },
  {
    id: 'dgn',
    label: $t`DGN（MicroStation V7・2D）`,
    ext: 'dgn',
    write: (doc) => {
      const r = writeDgn(doc);
      const xs = xrefBlocks(doc);
      const missing = xs.filter((b) => xrefInfoOf(b).status !== 'loaded').length;
      if (xs.length) r.warnings.push($t`外部参照 ${xs.length} 個の中身を図面に入れて保存しました${missing ? $t`（読み込めていない ${missing} 個は入っていません）` : ''}`);
      return { bytes: r.bytes, warnings: r.warnings };
    },
  },
  {
    id: 'iges',
    label: $t`IGES（Ver.5.3・2D の線）`,
    ext: 'igs',
    write: (doc) => {
      const r = writeIges(doc);
      const xs = xrefBlocks(doc);
      const missing = xs.filter((b) => xrefInfoOf(b).status !== 'loaded').length;
      if (xs.length) r.warnings.push($t`外部参照 ${xs.length} 個の中身を図面に入れて保存しました${missing ? $t`（読み込めていない ${missing} 個は入っていません）` : ''}`);
      return { bytes: r.bytes, warnings: r.warnings };
    },
  },
];

async function sxfZipSave(doc: CadDocument, kind: 'sfz' | 'p2z', opts?: SaveOptions): Promise<SaveResult> {
  const r = await writeSxfZip(doc, kind, opts?.sxf);
  const xs = xrefBlocks(doc);
  const missing = xs.filter((b) => xrefInfoOf(b).status !== 'loaded').length;
  if (xs.length) r.warnings.push($t`外部参照 ${xs.length} 個の中身を図面に入れて保存しました${missing ? $t`（読み込めていない ${missing} 個は入っていません）` : ''}`);
  return { bytes: r.bytes, warnings: r.warnings };
}

function sxfSave(doc: CadDocument, kind: 'sfc' | 'p21', opts?: SaveOptions): SaveResult {
  const r = writeSxf(doc, kind, opts?.sxf);
  // SXF には外部参照がないので、読み込んだ中身を図面に入れる（ブロックとして書く）
  const xs = xrefBlocks(doc);
  const missing = xs.filter((b) => xrefInfoOf(b).status !== 'loaded').length;
  if (xs.length) r.warnings.push($t`外部参照 ${xs.length} 個の中身を図面に入れて保存しました${missing ? $t`（読み込めていない ${missing} 個は入っていません）` : ''}`);
  return { bytes: r.bytes, warnings: r.warnings };
}
