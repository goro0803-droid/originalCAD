/**
 * SXF（SFC・P21）の読み書きの窓口。
 */
import type { CadDocument } from '../../core/document.ts';
import type { ImportReport } from '../dxf/reader.ts';
import { sxfToDocument } from './reader.ts';
import { parseP21 } from './p21.ts';
import { writeP21 } from './p21write.ts';
import { decodeSxfText, parseSfc, writeSfc, type SxfFileInfo, type SxfParseResult } from './sfc.ts';
import { documentToSxf, type SxfLayout, type SxfWriteOptions } from './writer.ts';
import { makeZip, readZip, type ZipFileEntry } from '../zip.ts';
import { $t } from '../../i18n/index.ts';

export { suggestSxfLayout, type SxfLayout, type SxfWriteOptions } from './writer.ts';

function levelOf(text: string): string {
  const m = /SCADEC\s+level\s*(\d)/i.exec(text.slice(0, 2000));
  const v = /SCADEC_API_Ver([\d.]+)(?:\$\$([\d.]+))?/i.exec(text.slice(0, 2000));
  const parts = [m ? $t`レベル${m[1]}` : '', v ? `Ver.${v[2] ?? v[1]}` : ''].filter(Boolean);
  return parts.join($t`・`) || $t`版不明`;
}

function toDocument(r: SxfParseResult, kind: 'SFC' | 'P21', text: string, fileName: string): { doc: CadDocument; report: ImportReport } {
  const report: ImportReport = {
    format: $t`SXF・${kind}`,
    version: levelOf(text),
    encoding: r.encoding,
    counts: {},
    unsupported: { ...r.unsupported },
    warnings: [...r.warnings],
  };
  return sxfToDocument(r.drawing, fileName, report);
}

export function readSfc(bytes: Uint8Array, fileName: string): { doc: CadDocument; report: ImportReport } {
  const { text, encoding } = decodeSxfText(bytes);
  const r = parseSfc(text);
  r.encoding = encoding;
  return toDocument(r, 'SFC', text, fileName);
}

export function readP21(bytes: Uint8Array, fileName: string): { doc: CadDocument; report: ImportReport } {
  // P21 は ASCII（日本語は \X2\…\X0\）。古いものに Shift_JIS のまま書いたものがあるので、同じ判定で読む
  const { text, encoding } = decodeSxfText(bytes);
  const r = parseP21(text);
  if (/[^\x00-\x7f]/.test(text)) r.encoding = encoding;
  return toDocument(r, 'P21', text, fileName);
}

export interface SxfSaveResult {
  bytes: Uint8Array;
  warnings: string[];
  layout: SxfLayout;
}

/** 図面を SFC か P21 で書く */
export function writeSxf(doc: CadDocument, kind: 'sfc' | 'p21', opts: SxfWriteOptions = {}, info: Partial<SxfFileInfo> = {}): SxfSaveResult {
  const { drawing, warnings, layout } = documentToSxf(doc, opts);
  const fileName = info.fileName ?? (doc.fileName || 'drawing').replace(/\.[^.\\/]*$/, '') + (kind === 'sfc' ? '.sfc' : '.p21');
  const fi: SxfFileInfo = { ...info, fileName };
  if (kind === 'sfc') {
    const r = writeSfc(drawing, fi);
    if (r.lossyChars) warnings.push($t`Shift_JIS で表せない文字 ${r.lossyChars} 個は「?」にしました`);
    return { bytes: r.bytes, warnings, layout };
  }
  return { bytes: writeP21(drawing, fi).bytes, warnings, layout };
}

// ---------------------------------------------------------------- SFZ・P2Z（SFC・P21 を ZIP で固めたもの）

export type SxfZipKind = 'sfz' | 'p2z';

/** ZIP の中の図面の形式 */
const INNER: Record<SxfZipKind, 'sfc' | 'p21'> = { sfz: 'sfc', p2z: 'p21' };

const extLower = (name: string): string => /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase() ?? '';
const stemOfName = (name: string): string => name.replace(/^.*[\\/]/, '').replace(/\.[^.\\/]*$/, '');

/**
 * SFZ・P2Z を開く。中の SFC・P21 のうち、ZIP と同じ名前のもの（なければ最初のもの）を読む。
 * 一緒に入っている画像・属性（SAF）のファイルは、今は読み込まない
 */
export async function readSxfZip(bytes: Uint8Array, fileName: string, kind: SxfZipKind): Promise<{ doc: CadDocument; report: ImportReport }> {
  const label = kind.toUpperCase();
  let files: ZipFileEntry[];
  try {
    files = await readZip(bytes);
  } catch (e) {
    throw new Error($t`${label} を読めませんでした（${(e as Error).message}）`);
  }
  const drawings = files.filter((f) => extLower(f.name) === 'sfc' || extLower(f.name) === 'p21');
  if (!drawings.length) throw new Error($t`${label} の中に SFC・P21 のファイルがありません`);
  const stem = stemOfName(fileName).toLowerCase();
  const pick =
    drawings.find((f) => stemOfName(f.name).toLowerCase() === stem && extLower(f.name) === INNER[kind]) ??
    drawings.find((f) => extLower(f.name) === INNER[kind]) ??
    drawings[0];
  const r = extLower(pick.name) === 'sfc' ? readSfc(pick.data, fileName) : readP21(pick.data, fileName);
  r.report.format = $t`SXF・${label}`;
  if (drawings.length > 1) r.report.warnings.push($t`${label} の中に図面が ${drawings.length} 個あります。${pick.name} を開きました`);
  const others = files.filter((f) => !drawings.includes(f));
  if (others.length) {
    const names = others.map((f) => f.name.replace(/^.*\//, ''));
    r.report.warnings.push($t`${label} に一緒に入っているファイル ${others.length} 個（${names.slice(0, 5).join($t`、`)}${names.length > 5 ? $t` など` : ''}）は読み込んでいません`);
  }
  return r;
}

/** 図面を SFZ・P2Z で書く（中身は SFC・P21 が 1 つ。名前は図面の名前） */
export async function writeSxfZip(doc: CadDocument, kind: SxfZipKind, opts: SxfWriteOptions = {}): Promise<SxfSaveResult> {
  const inner = INNER[kind];
  const innerName = `${stemOfName(doc.fileName || '') || 'drawing'}.${inner}`;
  const r = writeSxf(doc, inner, opts, { fileName: innerName });
  return { ...r, bytes: await makeZip([{ name: innerName, data: r.bytes }]) };
}
