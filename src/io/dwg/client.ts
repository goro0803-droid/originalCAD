/**
 * DWG を裏（Web Worker）で読む、画面側の窓口。
 *
 * - Worker は 1 つだけ作り、使い回す（LibreDWG の準備は最初の 1 回だけ）
 * - 読んでいる間も画面は動く。cancelDwgRead() で読み込みをやめられる（Worker を止める）
 * - Worker が使えない・Worker で読めない事情があるときは、今までどおり画面側で読む
 */
import { CadDocument } from '../../core/document.ts';
import { newId, type Entity } from '../../core/entities.ts';
import { currentLang, $t } from '../../i18n/index.ts';
import type { ImportReport } from '../dxf/reader.ts';
import type { DwgRequest, DwgResponse, PackedDoc } from './protocol.ts';

export interface WorkerLike {
  onmessage: ((ev: MessageEvent<DwgResponse>) => void) | null;
  onerror: ((ev: Event) => void) | null;
  postMessage(message: DwgRequest, transfer: Transferable[]): void;
  terminate(): void;
}

type ReadResult = { doc: CadDocument; report: ImportReport };

/** 読み込みをやめたとき */
export class DwgReadCancelled extends Error {
  constructor() {
    super($t`DWG の読み込みをやめました`);
    this.name = 'DwgReadCancelled';
  }
}

/** Worker の都合で読めなかった（画面側で読み直す） */
class WorkerUnavailable extends Error {}

const defaultFactory = (): WorkerLike =>
  new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;

let factory: (() => WorkerLike) | null = typeof Worker === 'undefined' ? null : defaultFactory;
let mainThreadRead: (bytes: Uint8Array, fileName: string) => Promise<ReadResult> = async (bytes, fileName) => {
  const { readDwgFile } = await import('./loader.ts');
  return readDwgFile(bytes, fileName);
};

let worker: WorkerLike | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (r: ReadResult) => void; reject: (e: Error) => void }>();

/** 試験用: Worker の作り方と、画面側で読む関数を差し替える（null = Worker を使わない） */
export function setDwgWorkerForTest(
  f: (() => WorkerLike) | null,
  main?: (bytes: Uint8Array, fileName: string) => Promise<ReadResult>,
): void {
  cancelDwgRead();
  factory = f;
  if (main) mainThreadRead = main;
}

/** Worker から受け取った図面を、CadDocument に組み立て直す。図形の番号は、画面側の番号に振り直す */
export function unpackDoc(p: PackedDoc): CadDocument {
  const doc = new CadDocument(false);
  doc.layers = p.layers;
  doc.lineTypes = p.lineTypes;
  doc.blocks = p.blocks;
  doc.entities = p.entities;
  doc.layouts = p.layouts;
  doc.header = p.header;
  doc.currentLayer = p.currentLayer;
  doc.fileName = p.fileName;
  doc.sourceExtras = p.sourceExtras;
  const renumber = (list: Entity[]) => {
    for (const e of list) {
      e.id = newId();
      if (e.type === 'insert') for (const a of e.attribs) a.id = newId();
    }
  };
  renumber(doc.entities);
  for (const b of doc.blocks.values()) renumber(b.entities);
  return doc;
}

function failAll(err: Error): void {
  const list = [...pending.values()];
  pending.clear();
  for (const p of list) p.reject(err);
}

function getWorker(): WorkerLike {
  if (worker) return worker;
  const w = factory!();
  w.onmessage = (ev) => {
    const r = ev.data;
    const p = pending.get(r.id);
    if (!p) return;
    pending.delete(r.id);
    if (r.ok) p.resolve({ doc: unpackDoc(r.doc), report: r.report });
    else p.reject(r.mainThread ? new WorkerUnavailable(r.message) : new Error(r.message));
  };
  w.onerror = (ev) => {
    // Worker を起こせなかった・Worker の中で思わぬエラー。作り直せるように捨てる
    ev.preventDefault?.();
    if (worker === w) worker = null;
    w.terminate();
    failAll(new WorkerUnavailable((ev as ErrorEvent).message || 'worker error'));
  };
  worker = w;
  return w;
}

function readInWorker(bytes: Uint8Array, fileName: string): Promise<ReadResult> {
  return new Promise((resolve, reject) => {
    let w: WorkerLike;
    try {
      w = getWorker();
    } catch (err) {
      reject(new WorkerUnavailable((err as Error)?.message ?? String(err)));
      return;
    }
    const id = ++seq;
    pending.set(id, { resolve, reject });
    // 呼んだ側の bytes はそのまま残す（写しを Worker に渡す）
    const copy = bytes.slice();
    w.postMessage({ id, bytes: copy, fileName, lang: currentLang() }, [copy.buffer]);
  });
}

/** DWG を読む。できれば裏（Worker）で読み、だめなら画面側で読む */
export async function readDwgBackground(bytes: Uint8Array, fileName: string): Promise<ReadResult> {
  if (!factory) return mainThreadRead(bytes, fileName);
  try {
    return await readInWorker(bytes, fileName);
  } catch (err) {
    if (err instanceof WorkerUnavailable) return mainThreadRead(bytes, fileName);
    throw err;
  }
}

/** 裏で読んでいる DWG があるか */
export function dwgReadBusy(): boolean {
  return pending.size > 0;
}

/** 裏で読んでいる DWG の読み込みをやめる（Worker を止める。次に読むときは作り直す）。やめたものがあれば true */
export function cancelDwgRead(): boolean {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  if (!pending.size) return false;
  failAll(new DwgReadCancelled());
  return true;
}
