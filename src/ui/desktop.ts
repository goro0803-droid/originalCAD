/**
 * Windows アプリ版（Tauri）だけで使う処理。Web 版では読み込まない（files.ts から必要なときだけ読む）。
 *  - ファイルの読み書き: アプリ本体（src-tauri/src/main.rs）の read_file / write_file を呼ぶ
 *  - 開く・保存の画面: Windows の普通のファイル選択画面
 *  - 起動時のファイル（ダブルクリックで開いたとき）、ファイルのドロップ、閉じるときの確認
 */
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ask, open, save } from '@tauri-apps/plugin-dialog';
import type { OpenedFile, SavedFile } from './files.ts';
import { $t, takeReopen } from '../i18n/index.ts';

export const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;
export const dirName = (path: string): string => path.replace(/[\\/][^\\/]*$/, '');

export async function readPath(path: string): Promise<OpenedFile> {
  const buf = await invoke<ArrayBuffer>('read_file', { path });
  return { name: baseName(path), path, bytes: new Uint8Array(buf) };
}

export async function pickOpen(extensions: string[]): Promise<OpenedFile | null> {
  const path = await open({
    title: $t`図面を開く`,
    multiple: false,
    directory: false,
    filters: [
      { name: $t`CAD 図面`, extensions },
      { name: $t`すべてのファイル`, extensions: ['*'] },
    ],
  });
  return typeof path === 'string' ? readPath(path) : null;
}

/**
 * 保存先を選んで書き込む。near があれば、そのファイルと同じフォルダーを最初に開く
 */
export async function pickSave(
  bytes: Uint8Array,
  suggestedName: string,
  description: string,
  ext: string,
  near: string | null,
): Promise<SavedFile | null> {
  const path = await save({
    title: $t`名前を付けて保存`,
    defaultPath: near ? `${dirName(near)}\\${suggestedName}` : suggestedName,
    filters: [{ name: description, extensions: [ext] }],
  });
  if (!path) return null;
  await invoke('write_file', bytes, { headers: { path: encodeURIComponent(path) } });
  return { name: baseName(path), path };
}

/** 複数のファイルを選ぶ（場所の一覧を返す。キャンセル時は空） */
export async function pickMany(title: string, extensions: string[]): Promise<string[]> {
  const r = await open({
    title,
    multiple: true,
    directory: false,
    filters: [
      { name: $t`CAD 図面`, extensions },
      { name: $t`すべてのファイル`, extensions: ['*'] },
    ],
  });
  return Array.isArray(r) ? r : typeof r === 'string' ? [r] : [];
}

/** フォルダーを選ぶ（キャンセル時は null） */
export async function pickDirectory(title: string): Promise<string | null> {
  const r = await open({ title, directory: true, multiple: false });
  return typeof r === 'string' ? r : null;
}

/** フォルダーの中の図面（DXF・DWG・JWW・JWS・JWC・SFC・P21・SFZ・P2Z・PDF・SVG・HPGL・DGN・IGES）の一覧 */
export function listCadFiles(dir: string): Promise<string[]> {
  return invoke<string[]>('list_cad_files', { dir });
}

export function pathExists(path: string): Promise<boolean> {
  return invoke<boolean>('path_exists', { path });
}

/** 場所を指定して書き込む */
export async function writePath(path: string, bytes: Uint8Array): Promise<void> {
  await invoke('write_file', bytes, { headers: { path: encodeURIComponent(path) } });
}

/** プリンターの名前と、持っている用紙（mm。縦向きの幅・高さ。分からないときは空） */
export interface PrinterInfo {
  name: string;
  papers: [number, number][];
}

/** プリンターの一覧と既定のプリンター */
export async function listPrinters(): Promise<{ defaultName: string | null; printers: PrinterInfo[] }> {
  const [defaultName, list] = await invoke<[string | null, [string, [number, number][]][]]>('list_printers');
  return { defaultName, printers: list.map(([name, papers]) => ({ name, papers })) };
}

/** 画面の印刷用の図面（#print-root）を、用紙の大きさ（向きどおりの mm）を指定してプリンターへ送る。終わるまで待つ */
export async function printToPrinter(o: { printer: string; copies: number; width: number; height: number; mono: boolean }): Promise<void> {
  await invoke('print_page', o);
}

/** Windows のフォントのファイルを読む（なければ null） */
export async function readFontFile(name: string): Promise<Uint8Array | null> {
  const dir = await invoke<string>('fonts_dir');
  const path = `${dir}\\${name}`;
  if (!(await pathExists(path))) return null;
  return new Uint8Array(await invoke<ArrayBuffer>('read_file', { path }));
}

/** 前に選んだ ODA File Converter の場所（ふつうの場所に入っていないとき） */
const ODA_KEY = 'originalcad.odaFileConverter';

/** ODA File Converter の場所。見つからなければ、入れ方を知らせて場所を選んでもらう（キャンセル時は null） */
async function odaConverterPath(): Promise<string | null> {
  const saved = localStorage.getItem(ODA_KEY);
  const found = await invoke<string | null>('oda_find', { custom: saved });
  if (found) return found;
  const pick = await ask(
    $t`DWG で保存するには、ODA File Converter（Open Design Alliance の無料のソフト）が必要です。\n\n入れていないときは、Open Design Alliance のサイト（opendesign.com）の「ODA File Converter」のページから入れてから、もう一度保存してください。\n\nふつうと違う場所に入れたときは、「場所を選ぶ」で ODAFileConverter.exe を選んでください。`,
    { title: 'originalCAD', kind: 'warning', okLabel: $t`場所を選ぶ…`, cancelLabel: $t`キャンセル` },
  );
  if (!pick) return null;
  const path = await open({
    title: $t`ODAFileConverter.exe を選ぶ`,
    multiple: false,
    directory: false,
    filters: [{ name: 'ODAFileConverter.exe', extensions: ['exe'] }],
  });
  if (typeof path !== 'string') return null;
  const ok = await invoke<string | null>('oda_find', { custom: path });
  if (!ok || ok !== path) throw new Error($t`選んだファイルは ODAFileConverter.exe ではありません`);
  localStorage.setItem(ODA_KEY, path);
  return path;
}

/** DXF のバイト列を DWG にする（ODA File Converter を裏で動かす） */
export async function dxfToDwg(dxf: Uint8Array, odaVersion: string): Promise<Uint8Array> {
  const exe = await odaConverterPath();
  if (!exe) throw new Error($t`ODA File Converter がないため、DWG で保存できませんでした`);
  const buf = await invoke<ArrayBuffer>('dxf_to_dwg', dxf, { headers: { exe: encodeURIComponent(exe), ver: odaVersion } });
  return new Uint8Array(buf);
}

export function askOk(message: string): Promise<boolean> {
  return ask(message, { title: 'originalCAD', kind: 'warning', okLabel: $t`はい`, cancelLabel: $t`いいえ` });
}

let lastTitle = '';
export function setWindowTitle(title: string): void {
  if (title === lastTitle) return;
  lastTitle = title;
  void getCurrentWindow().setTitle(title);
}

/** アプリ版のときに App が持っている必要のある機能 */
export interface DesktopHost {
  isDirty(): boolean;
  /** ファイルがドロップされた（まとめて変換の画面を開いていれば一覧に足し、そうでなければ最初のファイルを開く） */
  dropPaths(paths: string[]): void;
  loadPath(path: string): Promise<void>;
  setDropping(on: boolean): void;
}

/** アプリ版の起動処理 */
export async function startDesktop(host: DesktopHost): Promise<void> {
  // 閉じる前に、保存していない変更があれば確かめる
  void getCurrentWindow().onCloseRequested(async (ev) => {
    if (!host.isDirty()) return;
    if (!(await askOk($t`保存していない変更があります。保存せずに閉じますか？`))) ev.preventDefault();
  });

  // ファイルのドロップ（アプリ版ではファイルの場所も分かるので、そのフォルダーに保存できる）
  void getCurrentWebview().onDragDropEvent((ev) => {
    const p = ev.payload;
    if (p.type === 'enter' || p.type === 'over') host.setDropping(true);
    else if (p.type === 'leave') host.setDropping(false);
    else if (p.type === 'drop') {
      host.setDropping(false);
      if (p.paths.length) host.dropPaths(p.paths);
    }
  });

  // ブラウザーとしての操作（再読み込み・印刷・検索・戻る）は図面が消えるなどするので止める
  window.addEventListener(
    'keydown',
    (e) => {
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (
        k === 'f5' ||
        k === 'browserback' ||
        k === 'browserforward' ||
        (e.altKey && (k === 'arrowleft' || k === 'arrowright')) ||
        (ctrl && ['r', 'p', 'f', 'g', 'h', 'j', 'u'].includes(k))
      ) {
        e.preventDefault();
      }
    },
    true,
  );
  document.addEventListener('contextmenu', (e) => {
    if (!(e.target as HTMLElement).closest?.('input, textarea')) e.preventDefault();
  });

  // ダブルクリックで開いたときは、そのファイルを開く
  // 言語を切り替えて読み込み直したときは、そのとき開いていたファイルを開く
  const reopen = takeReopen();
  if (reopen !== null) {
    if (reopen) await host.loadPath(reopen);
    return;
  }
  const first = await invoke<string | null>('initial_file');
  if (first) await host.loadPath(first);
}

/** リンクをふだんのブラウザで開く（お知らせの画面から） */
export async function openExternal(url: string): Promise<void> {
  await invoke('open_url', { url });
}
