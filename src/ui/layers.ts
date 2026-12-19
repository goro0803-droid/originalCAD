/** レイヤー一覧パネル */
import { aciToCss, rgbToCss } from '../core/aci.ts';
import type { App } from './app.ts';
import { lineweightLabel, openLineweightDialog } from './lineweightDialog.ts';
import { openLayerDialog } from './layerDialog.ts';
import { $t } from '../i18n/index.ts';

export class LayersPanel {
  private el: HTMLElement;
  private app: App;

  constructor(el: HTMLElement, app: App) {
    this.el = el;
    this.app = app;
  }

  render(): void {
    const { doc } = this.app;
    const el = this.el;
    el.replaceChildren();

    const head = document.createElement('div');
    head.className = 'panel-head';
    head.innerHTML = $t`<span>レイヤー</span>`;
    const addBtn = button($t`＋ 新規`, $t`レイヤーを追加`, () => {
      const name = prompt($t`新しいレイヤーの名前`);
      if (name?.trim()) this.app.addLayer(name.trim());
      this.app.focusCommand();
    });
    addBtn.className = 'small';
    head.appendChild(addBtn);
    el.appendChild(head);

    const counts = new Map<string, number>();
    for (const e of doc.entities) counts.set(e.layer.toUpperCase(), (counts.get(e.layer.toUpperCase()) ?? 0) + 1);

    const layers = [...doc.layers.values()].sort((a, b) =>
      a.name === '0' ? -1 : b.name === '0' ? 1 : a.name.localeCompare(b.name, 'ja'),
    );
    const list = document.createElement('div');
    list.className = 'layer-list';
    for (const L of layers) {
      const row = document.createElement('div');
      row.className = 'layer-row';
      if (L.name.toUpperCase() === doc.currentLayer.toUpperCase()) row.classList.add('current');
      if (!L.visible || L.frozen) row.classList.add('hidden');

      const eye = button(L.visible ? '●' : '○', L.visible ? $t`表示中（クリックで非表示）` : $t`非表示（クリックで表示）`, () =>
        this.app.updateLayer(L.name, { visible: !L.visible }),
      );
      eye.className = 'icon';
      const lock = button(L.locked ? $t`鍵` : '　', L.locked ? $t`ロック中（クリックで解除）` : $t`クリックでロック`, () =>
        this.app.updateLayer(L.name, { locked: !L.locked }),
      );
      lock.className = 'icon lock' + (L.locked ? ' on' : '');

      const sw = document.createElement('button');
      sw.className = 'swatch';
      sw.title = $t`色番号 ${L.color}（クリックで変更）`;
      sw.style.background = L.trueColor !== undefined ? rgbToCss(L.trueColor) : aciToCss(L.color, true);
      sw.addEventListener('click', () => {
        const v = prompt($t`色番号（1〜255）  1=赤 2=黄 3=緑 4=シアン 5=青 6=マゼンタ 7=白/黒`, String(L.color));
        const n = v ? parseInt(v.normalize('NFKC'), 10) : NaN;
        if (n >= 1 && n <= 255) this.app.updateLayer(L.name, { color: n, trueColor: undefined });
        this.app.focusCommand();
      });

      const name = document.createElement('span');
      name.className = 'layer-name';
      name.textContent = L.name;
      name.title =
        $t`${L.name}（クリックで現在のレイヤーにする。ダブルクリックでレイヤーの設定）\n線種: ${L.lineType}` +
        $t`\n線の太さ: ${L.lineWeight !== undefined && L.lineWeight >= 0 ? `${(L.lineWeight / 100).toFixed(2)} mm` : $t`既定`}` +
        (L.plotStyle ? $t`\n印刷スタイル: ${L.plotStyle}` : '');
      name.addEventListener('click', () => {
        this.app.setCurrentLayer(L.name);
        this.app.focusCommand();
      });
      const openSettings = (): void => {
        void openLayerDialog(doc, L).then((r) => {
          if (r) this.app.applyLayerSettings(L.name, r.change, r.loadLineTypes);
          this.app.focusCommand();
        });
      };
      name.addEventListener('dblclick', openSettings);

      // 線の太さ（AutoCAD の画層プロパティ管理の「線の太さ」の列）
      const lwText = L.lineWeight !== undefined && L.lineWeight >= 0 ? (L.lineWeight / 100).toFixed(2) : $t`既定`;
      const lw = button(lwText, $t`線の太さ ${lineweightLabel(L.lineWeight)}（クリックで変更）`, () => {
        void openLineweightDialog($t`線の太さ（レイヤー「${L.name}」）`, L.lineWeight).then((v) => {
          if (v !== null && v !== (L.lineWeight ?? -3)) this.app.updateLayer(L.name, { lineWeight: v < 0 ? undefined : v });
          this.app.focusCommand();
        });
      });
      lw.className = 'layer-lw';

      const cnt = document.createElement('span');
      cnt.className = 'layer-count';
      cnt.textContent = String(counts.get(L.name.toUpperCase()) ?? 0);

      // レイヤーの設定（色・線種・線の太さ・印刷スタイル）
      const more = button('…', $t`レイヤーの設定（色・線種・線の太さ・印刷スタイル）`, openSettings);
      more.className = 'icon layer-more';

      row.append(eye, lock, sw, name, lw, cnt, more);
      list.appendChild(row);
    }
    el.appendChild(list);
  }
}

export function button(text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}
