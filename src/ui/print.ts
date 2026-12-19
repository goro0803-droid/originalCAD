/**
 * 印刷。用紙に置いた図面の SVG を印刷用の場所（#print-root）に入れて印刷する。
 *  - printPage: Windows（ブラウザー）の印刷画面を出す。プリンター・部数などはそこで選ぶ（用紙はプリンターの既定になることがある）
 *  - printPageTo: アプリ版で、プリンター・部数・用紙の大きさと向きを指定して、印刷画面を出さずに印刷する
 */
import type { PlotPage } from '../plot/plot.ts';
import { plotToSvg } from '../plot/svg.ts';

async function withPrintRoot(page: PlotPage, run: () => void | Promise<void>): Promise<void> {
  const root = document.createElement('div');
  root.id = 'print-root';
  root.style.width = `${page.width}mm`;
  // 端数で 2 枚目の白紙が出ないよう、高さをわずかに小さくする
  root.style.height = `${Math.max(1, page.height - 0.5)}mm`;
  root.innerHTML = plotToSvg(page);
  const style = document.createElement('style');
  style.textContent = `@page { size: ${page.width}mm ${page.height}mm; margin: 0; }`;
  document.head.appendChild(style);
  document.body.appendChild(root);
  try {
    // 文字のフォントの準備ができてから印刷する
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await run();
  } finally {
    root.remove();
    style.remove();
  }
}

export function printPage(page: PlotPage): Promise<void> {
  return withPrintRoot(page, () => window.print());
}

export async function printPageTo(page: PlotPage, printer: string, copies: number, mono: boolean): Promise<void> {
  const d = await import('./desktop.ts');
  await withPrintRoot(page, () => d.printToPrinter({ printer, copies, width: page.width, height: page.height, mono }));
}
