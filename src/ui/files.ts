/**
 * ファイルを開く・保存するダイアログ。
 * Windows アプリ版（Tauri）では Windows のファイル選択画面とアプリ本体の読み書きを使い（desktop.ts）、
 * Web 版ではブラウザーの機能を使う
 */

export interface OpenedFile {
  name: string;
  /** ファイルの場所（アプリ版だけ。Web 版では null） */
  path: string | null;
  bytes: Uint8Array;
}

export interface SavedFile {
  name: string;
  path: string | null;
}

/** Windows アプリ版（Tauri）で動いているか */
export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const desktop = () => import('./desktop.ts');

/** リンクを開く（アプリ版はふだんのブラウザ、Web 版は新しいタブ） */
export function openUrl(url: string): void {
  if (isDesktop) void desktop().then((d) => d.openExternal(url));
  else window.open(url, '_blank', 'noopener');
}

/** 開くファイルを選んで読み込む（キャンセル時は null） */
export async function openFileDialog(accept: string): Promise<OpenedFile | null> {
  if (isDesktop) return (await desktop()).pickOpen(accept.split(',').map((s) => s.trim().replace(/^\./, '')));
  const f = await pickFile(accept);
  return f ? { name: f.name, path: null, bytes: new Uint8Array(await f.arrayBuffer()) } : null;
}

/** 場所の分かっているファイルを読む（アプリ版だけ） */
export async function readFilePath(path: string): Promise<OpenedFile> {
  return (await desktop()).readPath(path);
}

/** 場所からファイルを読む。無いとき・Web 版では null（外部参照の読み込みで使う） */
export async function readFileIfExists(path: string): Promise<Uint8Array | null> {
  if (!isDesktop) return null;
  const d = await desktop();
  if (!(await d.pathExists(path))) return null;
  return (await d.readPath(path)).bytes;
}

/**
 * 保存先を選んで書き込む（キャンセル時は null）。
 * near（今のファイルの場所）があれば、アプリ版ではそのフォルダーを最初に開く
 */
export async function saveFileDialog(
  bytes: Uint8Array,
  suggestedName: string,
  description: string,
  ext: string,
  near: string | null,
): Promise<SavedFile | null> {
  if (isDesktop) return (await desktop()).pickSave(bytes, suggestedName, description, ext, near);
  const name = await saveBytes(bytes, suggestedName, description, ext);
  return name ? { name, path: null } : null;
}

/** DXF を DWG にする変換（アプリ版だけ。Web 版では null） */
export function dwgConverter(): ((dxf: Uint8Array, odaVersion: string) => Promise<Uint8Array>) | null {
  if (!isDesktop) return null;
  return async (dxf, ver) => (await desktop()).dxfToDwg(dxf, ver);
}

/** Windows のフォント（C:\Windows\Fonts のファイル）を読む。アプリ版だけで、Web 版では null */
export async function readSystemFont(name: string): Promise<Uint8Array | null> {
  if (!isDesktop) return null;
  return (await desktop()).readFontFile(name);
}

/** バイト列をダウンロードとして保存する（Web 版のまとめて変換で使う） */
export function downloadBytes(bytes: Uint8Array, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

/** 「はい／いいえ」で確かめる */
export async function confirmAsk(message: string): Promise<boolean> {
  if (isDesktop) return (await desktop()).askOk(message);
  return confirm(message);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      resolve(input.files?.[0] ?? null);
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve(null);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

interface SaveFilePickerWindow {
  showSaveFilePicker?: (opts: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{ name: string; createWritable: () => Promise<{ write: (d: BlobPart) => Promise<void>; close: () => Promise<void> }> }>;
}

/**
 * バイト列をファイルとして保存する。
 * Edge / Chrome では保存場所を選べるダイアログ、それ以外はダウンロード。
 * @returns 保存したファイル名（キャンセル時は null）
 */
export async function saveBytes(bytes: Uint8Array, suggestedName: string, description: string, ext: string): Promise<string | null> {
  const w = window as unknown as SaveFilePickerWindow;
  const blob = new Blob([bytes as BlobPart], { type: 'application/octet-stream' });
  if (w.showSaveFilePicker) {
    try {
      const handle = await w.showSaveFilePicker({
        suggestedName,
        types: [{ description, accept: { 'application/octet-stream': [`.${ext}`] } }],
      });
      const ws = await handle.createWritable();
      await ws.write(blob);
      await ws.close();
      return handle.name;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return null;
      // 使えない環境ならダウンロードに切り替える
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
  return suggestedName;
}
