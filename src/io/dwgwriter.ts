/**
 * DWG の保存。DWG は中身が公開されていない形式なので、自前では書かない。
 * DXF 2000 以降の形式で書いてから、ODA File Converter（Open Design Alliance の無料のソフト。使う人が別に入れる）で
 * DWG に変換する。変換はアプリ版（src-tauri の dxf_to_dwg）だけができ、ここでは変換の関数を受け取って使う。
 */
import type { CadDocument } from '../core/document.ts';
import { dxf2000Notes, writeDxf2000, type DxfVersion } from './dxf/writer2000.ts';
import { $t } from '../i18n/index.ts';

/** DXF のバイト列を、ODA File Converter の版の名前（ACAD2018 など）の DWG にする */
export type DwgConverter = (dxf: Uint8Array, odaVersion: string) => Promise<Uint8Array>;

/** DXF の版 → ODA File Converter の版の名前 */
export const ODA_VERSION: Record<DxfVersion, string> = {
  AC1015: 'ACAD2000',
  AC1018: 'ACAD2004',
  AC1021: 'ACAD2007',
  AC1024: 'ACAD2010',
  AC1027: 'ACAD2013',
  AC1032: 'ACAD2018',
};

/** DWG のファイルか（先頭が AC10 で始まる版の印） */
export const looksLikeDwgBytes = (b: Uint8Array): boolean =>
  b.length > 6 && b[0] === 0x41 && b[1] === 0x43 && b[2] === 0x31 && b[3] === 0x30;

/** 図面を DWG にする（DXF を書いてから convert で変換する） */
export async function writeDwgVia(
  doc: CadDocument,
  version: DxfVersion,
  convert: DwgConverter,
): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const dxf = writeDxf2000(doc, { version });
  const bytes = await convert(dxf, ODA_VERSION[version]);
  if (!looksLikeDwgBytes(bytes)) throw new Error($t`DWG にできませんでした（変換の結果が DWG ではありません）`);
  return { bytes, warnings: dxf2000Notes(doc) };
}
