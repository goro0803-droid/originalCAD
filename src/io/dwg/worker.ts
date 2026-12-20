/**
 * DWG を裏で読む Web Worker。大きな DWG でも、読んでいる間に画面が止まらないようにする。
 *
 * LibreDWG（WebAssembly）は最初の依頼のときに読み込み、そのあとは使い回す。
 * 言語は最初の依頼で受け取り、文言を作る部品（読み込み部分）はそのあとで読み込む。
 */
import { setLangInWorker } from '../../i18n/index.ts';
import { handleDwgRequest, type DwgRequest, type DwgResponse } from './protocol.ts';

interface WorkerScope {
  onmessage: ((ev: MessageEvent<DwgRequest>) => void) | null;
  postMessage(message: DwgResponse): void;
}

const scope = self as unknown as WorkerScope;
let loader: Promise<typeof import('./loader.ts')> | null = null;

scope.onmessage = async (ev) => {
  const req = ev.data;
  if (!loader) {
    setLangInWorker(req.lang);
    loader = import('./loader.ts');
  }
  const res = await handleDwgRequest(req, async (bytes, name) => (await loader!).readDwgFile(bytes, name));
  try {
    scope.postMessage(res);
  } catch (err) {
    // 図面の中に送れない値があった。画面側で読み直してもらう
    scope.postMessage({ id: req.id, ok: false, mainThread: true, message: (err as Error)?.message ?? String(err) });
  }
};
