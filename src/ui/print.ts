/**
 * 印刷。用紙に置いた図面の SVG を印刷用の場所に入れて、Windows（ブラウザー）の印刷画面を出す。
 * 印刷画面では、プリンター・部数などを選べる（用紙の大きさと向きは、こちらで選んだものが最初に選ばれる）
 */
import type { PlotPage } from '../plot/plot.ts';
import { plotToSvg } from '../plot/svg.ts';

export async function printPage(page: PlotPage): Promise<void> {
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
    window.print();
  } finally {
    root.remove();
    style.remove();
  }
}
