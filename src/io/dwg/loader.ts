/**
 * ブラウザ用：LibreDWG（WebAssembly、約 8MB）を、DWG を初めて開くときに1回だけ読み込む。
 * DXF だけを使うときは読み込まれないので、起動は遅くならない。
 */
import { createModule, LibreDwg, type LibreDwgEx } from '@mlightcad/libredwg-web';
// パッケージの公開範囲の外にあるファイルなので、node_modules への相対パスで指定する
import wasmUrl from '../../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url';
import { readDwg } from './reader.ts';
import { $t } from '../../i18n/index.ts';

let loading: Promise<LibreDwgEx> | null = null;

export function loadLibreDwg(): Promise<LibreDwgEx> {
  if (!loading) {
    const factory = createModule as unknown as (opts: { locateFile: (f: string) => string }) => Promise<object>;
    loading = factory({ locateFile: (f) => (f.endsWith('.wasm') ? wasmUrl : f) })
      .then((m) => LibreDwg.createByWasmInstance(m as Parameters<typeof LibreDwg.createByWasmInstance>[0]))
      .catch((err: unknown) => {
        loading = null; // 次に開くときにやり直せるようにする
        throw new Error($t`DWG 読み込み部品（WebAssembly）を準備できませんでした: ${(err as Error).message}`);
      });
  }
  return loading;
}

export async function readDwgFile(bytes: Uint8Array, fileName: string) {
  const lib = await loadLibreDwg();
  return readDwg(lib, bytes, fileName);
}
