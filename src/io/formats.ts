/**
 * ファイル形式の判定と、読み込み・書き出しの窓口。
 * 新しい形式（DWG・JWW・SXF）は、ここに読み書き関数を追加していく。
 */
import type { CadDocument } from '../core/document.ts';
import { bindAllForSave, xrefBlocks, xrefInfoOf } from '../core/xref.ts';
import { readDxf, type ImportReport } from './dxf/reader.ts';
import { dxfR12LayoutNotes, writeDxfR12 } from './dxf/writer.ts';
import { readJwc, readJws, readJww } from './jww/reader.ts';
import { writeJww, type JwwWriteOptions } from './jww/writer.ts';
import { readP21, readSfc, readSxfZip, writeSxf, writeSxfZip, type SxfWriteOptions } from './sxf/index.ts';
import { isZip } from './zip.ts';
import { readPdf, type PdfReadOptions } from './pdf/index.ts';
import { $t } from '../i18n/index.ts';

export type FormatId = 'dxf' | 'dwg' | 'jww' | 'jws' | 'jwc' | 'sfc' | 'p21' | 'sfz' | 'p2z' | 'pdf' | 'unknown';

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
};

/** 「開く」ダイアログで選べる拡張子 */
export const OPEN_ACCEPT = '.dxf,.dwg,.jww,.jws,.jwc,.sfc,.p21,.sfz,.p2z,.pdf';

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
  const ext = extOf(name);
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
}

/** ファイルを開く。DWG のときは読み込み部品（WebAssembly）を初回だけ取り寄せるので非同期 */
export async function openCadFile(name: string, bytes: Uint8Array, opts: OpenOptions = {}): Promise<OpenResult> {
  const fmt = detectFormat(name, bytes);
  switch (fmt) {
    case 'pdf':
      return readPdf(bytes, name, opts.pdf);
    case 'dxf':
      return readDxf(bytes, name);
    case 'dwg': {
      const { readDwgFile } = await import('./dwg/loader.ts');
      return readDwgFile(bytes, name);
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
}

export interface SaveResult {
  bytes: Uint8Array;
  /** 保存はできたが、知らせておきたいこと（置き換えた図形など） */
  warnings: string[];
}

export interface SaveFormat {
  id: 'dxf-r12-sjis' | 'jww' | 'jws' | 'sfc' | 'p21' | 'sfz' | 'p2z';
  label: string;
  ext: string;
  write: (doc: CadDocument, opts?: SaveOptions) => SaveResult | Promise<SaveResult>;
}

export const SAVE_FORMATS: SaveFormat[] = [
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
