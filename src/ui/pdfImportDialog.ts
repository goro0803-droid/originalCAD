/**
 * PDF・SVG・HPGL を開くときの画面: 読み込むページ・縮尺・文字を読むかを選ぶ。
 * 縮尺は、図面の中の「S=1/100」などの表記から選んでおく（見つからなければ 1/1 = 用紙の mm のまま）。
 * originalCAD で書き出した SVG は、記録してある縮尺にしておく。
 */
import { COMMON_SCALES, pageLabel, type ImportSource } from '../io/pdf/index.ts';
import { el } from './dom.ts';
import { $t } from '../i18n/index.ts';

export interface PdfImportChoice {
  pages: number[];
  scale: number;
  text: boolean;
}

export function openPdfImportDialog(src: ImportSource, fileName: string, kind: 'pdf' | 'svg' | 'hpgl' = 'pdf'): Promise<PdfImportChoice | null> {
  const dlg = el('dialog', 'dlg dlg-pdf');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, kind === 'svg' ? $t`SVG の読み込み` : kind === 'hpgl' ? $t`HPGL の読み込み` : $t`PDF の読み込み`));
  form.appendChild(el('div', 'dlg-file', fileName));

  const row = (label: string, ...controls: HTMLElement[]): HTMLElement => {
    const r = el('div', 'dlg-row');
    const n = el('span', undefined, label);
    n.style.minWidth = '5em';
    r.append(n, ...controls);
    form.appendChild(r);
    return r;
  };

  // --- ページ ---
  const n = src.pageCount;
  const page = el('select');
  for (let i = 0; i < n; i++) {
    const o = el('option', undefined, $t`${i + 1} ページ目　${pageLabel(src.info(i))}`);
    o.value = String(i);
    page.appendChild(o);
  }
  if (n > 1) {
    const o = el('option', undefined, $t`すべてのページ（左から順に並べる）`);
    o.value = 'all';
    page.appendChild(o);
  }
  if (n > 1) row($t`ページ`, page);
  else row($t`用紙`, el('span', undefined, pageLabel(src.info(0))));

  const summary = el('p', 'dlg-hint');
  form.appendChild(summary);

  // --- 縮尺 ---
  const scale = el('input', 'num');
  scale.type = 'number';
  scale.min = '0.001';
  scale.step = 'any';
  const common = el('select');
  const head = el('option', undefined, $t`よく使う縮尺`);
  head.value = '';
  common.appendChild(head);
  for (const s of COMMON_SCALES) {
    const o = el('option', undefined, `1/${s}`);
    o.value = String(s);
    common.appendChild(o);
  }
  row($t`縮尺`, el('span', undefined, '1 /'), scale, common);
  const scaleHint = el('p', 'dlg-hint');
  form.appendChild(scaleHint);

  // --- 文字 ---
  const textRow = el('label', 'dlg-check');
  const text = el('input');
  text.type = 'checkbox';
  text.checked = true;
  textRow.append(text, el('span', undefined, $t`文字を読み込む`));
  form.appendChild(textRow);

  form.appendChild(
    el(
      'p',
      'dlg-hint',
      kind === 'hpgl'
        ? $t`ペンで描いた線は線・円弧・円・ポリラインに、塗りつぶしはソリッド・ハッチングに、文字（LB）は文字になります。ペンの番号を色にします。用紙の大きさ（PS）がなければ、図形の範囲を用紙にします。`
        : kind === 'svg'
        ? $t`線は線・円弧・円・ポリラインに、塗りつぶしはソリッド・ハッチングに、文字は文字になります。SVG のレイヤー（Inkscape のレイヤーや、名前の付いたいちばん外のグループ）があれば、そのレイヤーに分けます。画像は図形にできません。`
        : $t`線は線・円弧・円・ポリラインに、塗りつぶしはソリッド・ハッチングに、文字は文字になります。PDF のレイヤーがあれば、そのレイヤーに分けます。スキャンした画像の PDF は図形にできません。`,
    ),
  );

  const err = el('p', 'dlg-error');
  form.appendChild(err);

  const buttons = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const ok = el('button', 'primary', $t`読み込む`);
  ok.type = 'submit';
  ok.value = 'ok';
  buttons.append(cancel, ok);
  form.appendChild(buttons);

  let edited = false;
  const update = (): void => {
    const i = page.value === 'all' ? 0 : Number(page.value);
    const c = src.content(i);
    const parts = [$t`線・塗りつぶし ${c.paths.length} 個`, $t`文字 ${c.texts.length} 個`];
    if (c.images) parts.push($t`画像 ${c.images} 個（読み込めません）`);
    summary.textContent = $t`このページ: ${parts.join('、')}`;
    summary.classList.toggle('warn', !c.paths.length && !c.texts.length);
    if (!c.paths.length && !c.texts.length) summary.textContent += c.images ? $t` — 画像だけのページです` : $t` — 図形にできるものがありません`;
    if (edited) return;
    const g = src.guessScale(i);
    scale.value = String(g.scale);
    scaleHint.textContent = g.fromFile
      ? $t`ファイルに記録された縮尺（originalCAD で書き出したときのもの）にしました。このままなら、元の図面の位置・大きさに戻ります。`
      : g.found
      ? $t`図面の中の「${g.found}」から縮尺を選びました。違うときは変えてください。`
      : $t`図面の中に縮尺の表記が見つからないので、1/1（用紙の大きさのまま mm）にしました。図面の縮尺に変えてください。`;
  };
  page.addEventListener('change', update);
  scale.addEventListener('input', () => {
    edited = true;
    scaleHint.textContent = '';
  });
  common.addEventListener('change', () => {
    if (!common.value) return;
    scale.value = common.value;
    common.value = '';
    edited = true;
    scaleHint.textContent = '';
  });
  update();

  form.addEventListener('submit', (e) => {
    const s = Number(scale.value);
    if (!(s > 0) || !Number.isFinite(s)) {
      e.preventDefault();
      err.textContent = $t`縮尺の分母には 0 より大きい数を入れてください`;
    }
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  ok.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      let r: PdfImportChoice | null = null;
      if (dlg.returnValue === 'ok') {
        const pages = page.value === 'all' ? Array.from({ length: n }, (_, i) => i) : [Number(page.value)];
        r = { pages, scale: Number(scale.value), text: text.checked };
      }
      dlg.remove();
      resolve(r);
    });
  });
}
