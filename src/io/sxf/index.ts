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
