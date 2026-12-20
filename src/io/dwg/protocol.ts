/**
 * DWG を裏（Web Worker）で読むときの、画面側と Worker 側のやり取りの決まり。
 *
 * Worker 側でも読み込まれるので、ここでは型だけを読み込む（図形などの部品は読み込まない）。
 * 部品を読み込むと、言語を決める前に文言が作られてしまうため。
 */
import type { CadDocument } from '../../core/document.ts';
import type { Lang } from '../../i18n/index.ts';
import type { ImportReport } from '../dxf/reader.ts';

/** 画面側 → Worker: この DWG を読んで */
export interface DwgRequest {
  id: number;
  bytes: Uint8Array;
  fileName: string;
  /** 文言（警告など）の言語 */
  lang: Lang;
}

/** Worker から画面側へ送る図面（Map や配列はそのまま送れる。CadDocument の型は送れないので中身だけ） */
export interface PackedDoc {
  layers: CadDocument['layers'];
  lineTypes: CadDocument['lineTypes'];
  blocks: CadDocument['blocks'];
  entities: CadDocument['entities'];
  layouts: CadDocument['layouts'];
  header: CadDocument['header'];
  currentLayer: string;
  fileName: string;
  sourceExtras: CadDocument['sourceExtras'];
}

/** Worker → 画面側: 読めた・読めなかった */
export type DwgResponse =
  | { id: number; ok: true; doc: PackedDoc; report: ImportReport }
  /** mainThread = Worker の都合で読めなかった（画面側で読み直せば読めるかもしれない） */
  | { id: number; ok: false; message: string; mainThread?: boolean };

export function packDoc(doc: CadDocument): PackedDoc {
  return {
    layers: doc.layers,
    lineTypes: doc.lineTypes,
    blocks: doc.blocks,
    entities: doc.entities,
    layouts: doc.layouts,
    header: doc.header,
    currentLayer: doc.currentLayer,
    fileName: doc.fileName,
    sourceExtras: doc.sourceExtras,
  };
}

/** Worker 側の処理: 読んで、送る形にする。読めなければ理由を返す */
export async function handleDwgRequest(
  req: DwgRequest,
  read: (bytes: Uint8Array, fileName: string) => Promise<{ doc: CadDocument; report: ImportReport }>,
): Promise<DwgResponse> {
  try {
    const { doc, report } = await read(req.bytes, req.fileName);
    return { id: req.id, ok: true, doc: packDoc(doc), report };
  } catch (err) {
    return { id: req.id, ok: false, message: (err as Error)?.message ?? String(err) };
  }
}
