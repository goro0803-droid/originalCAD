/** 起動処理: 画面の部品をアプリ本体につなぐ */
import './style.css';
import { App } from './ui/app.ts';
import { isDesktop, openUrl } from './ui/files.ts';
import { startNotices } from './ui/notice.ts';
import { $t, currentLang, translateDom } from './i18n/index.ts';

// HTML に書いた文言を、選んである言語にする（App を作る前に）
document.documentElement.lang = currentLang();
translateDom(document.body);
document.documentElement.style.setProperty('--drop-label', JSON.stringify($t`ここにドロップして開く`));

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const app = new App({
  canvas: $<HTMLCanvasElement>('view'),
  cmdInput: $<HTMLInputElement>('cmd-input'),
  cmdPrompt: $('cmd-prompt'),
  cmdLog: $('cmd-log'),
  coords: $('coords'),
  info: $('info'),
  title: $('title'),
  toggles: { snap: $('t-snap'), ortho: $('t-ortho'), grid: $('t-grid'), lw: $('t-lw'), bg: $('t-bg') },
  layers: $('layers'),
  props: $('props'),
});

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-cmd]')) {
  b.addEventListener('click', () => app.runCommandById(b.dataset.cmd!));
}

for (const name of ['snap', 'ortho', 'grid', 'lw', 'bg'] as const) {
  $(`t-${name}`).addEventListener('click', () => {
    app.toggle(name);
    app.focusCommand();
  });
}

const samples = $<HTMLSelectElement>('samples');
samples.addEventListener('change', () => {
  const url = samples.value;
  if (url) void app.loadUrl(url, url.split('/').pop()!);
  samples.value = '';
  app.focusCommand();
});

app.focusCommand();

// Windows アプリ版: 閉じるときの確認・ファイルのドロップ・ダブルクリックで開いたファイル
if (isDesktop) {
  void import('./ui/desktop.ts')
    .then((d) => d.startDesktop(app))
    .catch((err: unknown) => app.log($t`アプリの準備でエラーが起きました: ${(err as Error).message ?? err}`, 'error'));
}

// お知らせ（起動したときと 30 分ごと。作図の途中には出さない）
startNotices({ isIdle: () => app.isIdle(), openUrl });

// 開発中の確認用（ブラウザのコンソールから app を触れるようにする）
(window as unknown as { app: App }).app = app;
