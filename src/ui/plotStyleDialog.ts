/**
 * 印刷スタイル表（CTB・STB）を作る・直す画面（AutoCAD の「印刷スタイル テーブル エディタ」にあたる）。
 * 色番号（CTB）・印刷スタイル（STB）ごとに、印刷する色・グレースケール・濃さ・線の太さを決める。
 * 「保存して使う」でアプリに覚えさせ、「ファイルに書き出す」で AutoCAD・IJCAD でも使える .ctb・.stb にする
 */
import { ACI_NAMES, aciToRgb } from '../core/aci.ts';
import {
  cloneTable,
  isStb,
  objectPen,
  PEN_LINEWEIGHTS,
  tableFileName,
  writePlotStyleTable,
  type CtbPen,
  type PlotStyleTable,
  type RGB,
} from '../plot/ctb.ts';
import { el } from './dom.ts';
import { saveFileDialog } from './files.ts';
import { $t } from '../i18n/index.ts';

export interface PlotStyleEditorOptions {
  title: string;
  /** この図面で使っている色番号（CTB で「使っている色だけ」を表示するため） */
  usedAci: number[];
  /** この図面で使っている印刷スタイル名（STB で足りないものを知らせるため） */
  usedStyles: string[];
  /** ほかの表のファイル名（同じ名前で上書きするときに確かめる） */
  otherNames: string[];
}

const hex = (rgb: RGB): string => '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const isBlack = (rgb: RGB | null): boolean => !!rgb && rgb[0] === 0 && rgb[1] === 0 && rgb[2] === 0;

/** 1 つの設定（色・グレースケール・濃さ・線の太さ）を入力する部品。値を変えると pen を直接書き換える */
function penCells(pen: CtbPen, changed: () => void): HTMLElement[] {
  // 印刷する色
  const colorCell = el('div', 'pst-color');
  const mode = el('select');
  mode.setAttribute('aria-label', $t`印刷する色`);
  for (const [v, t] of [
    ['object', $t`元の色`],
    ['black', $t`黒`],
    ['custom', $t`色を指定`],
  ]) {
    const o = el('option', undefined, t);
    o.value = v;
    mode.appendChild(o);
  }
  const picker = el('input');
  picker.type = 'color';
  picker.setAttribute('aria-label', $t`指定する色`);
  const showColor = (): void => {
    mode.value = !pen.rgb ? 'object' : isBlack(pen.rgb) ? 'black' : 'custom';
    picker.value = pen.rgb ? hex(pen.rgb) : '#000000';
    picker.hidden = mode.value !== 'custom';
  };
  mode.addEventListener('change', () => {
    pen.rgb = mode.value === 'object' ? null : mode.value === 'black' ? [0, 0, 0] : pen.rgb && !isBlack(pen.rgb) ? pen.rgb : [255, 0, 0];
    showColor();
    changed();
  });
  picker.addEventListener('input', () => {
    pen.rgb = fromHex(picker.value);
    changed();
  });
  showColor();
  colorCell.append(mode, picker);

  // グレースケール
  const gray = el('input');
  gray.type = 'checkbox';
  gray.checked = pen.grayscale;
  gray.title = $t`グレースケール（色を濃淡の灰色にする）`;
  gray.addEventListener('change', () => {
    pen.grayscale = gray.checked;
    changed();
  });
  const grayCell = el('div', 'pst-center');
  grayCell.appendChild(gray);

  // 濃さ
  const screen = el('input', 'num');
  screen.type = 'number';
  screen.min = '0';
  screen.max = '100';
  screen.step = '10';
  screen.value = String(pen.screen);
  screen.setAttribute('aria-label', $t`濃さ（%）`);
  screen.addEventListener('change', () => {
    const v = Number(screen.value);
    pen.screen = Number.isFinite(v) ? Math.round(Math.min(100, Math.max(0, v))) : 100;
    screen.value = String(pen.screen);
    changed();
  });

  // 線の太さ
  const lw = el('select');
  lw.setAttribute('aria-label', $t`線の太さ`);
  const objOpt = el('option', undefined, $t`図形のまま`);
  objOpt.value = '';
  lw.appendChild(objOpt);
  const values = [...PEN_LINEWEIGHTS];
  if (pen.lineweight !== null && !values.some((w) => Math.abs(w - pen.lineweight!) < 1e-6)) values.push(pen.lineweight);
  for (const w of values.sort((a, b) => a - b)) {
    const o = el('option', undefined, `${w.toFixed(2)} mm`);
    o.value = String(w);
    lw.appendChild(o);
  }
  lw.value = pen.lineweight === null ? '' : String(values.find((w) => Math.abs(w - pen.lineweight!) < 1e-6));
  lw.addEventListener('change', () => {
    pen.lineweight = lw.value === '' ? null : Number(lw.value);
    changed();
  });
  return [colorCell, grayCell, screen, lw];
}

/** 印刷スタイル表を直す画面。OK なら直した表（元の表は変えない）、キャンセルなら null */
export function openPlotStyleEditor(src: PlotStyleTable, o: PlotStyleEditorOptions): Promise<PlotStyleTable | null> {
  const t = cloneTable(src);
  const stb = isStb(t);
  const kind = stb ? 'stb' : 'ctb';

  const dlg = el('dialog', 'dlg dlg-pst');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, o.title));

  // ---- 名前と説明
  const head = el('div', 'pst-head');
  const nameIn = el('input');
  nameIn.value = t.name.replace(/\.(ctb|stb)$/i, '');
  nameIn.setAttribute('aria-label', $t`ファイル名`);
  const nameRow = el('label', 'dlg-row');
  nameRow.append(el('span', 'pst-label', $t`ファイル名`), nameIn, el('span', 'dlg-muted', `.${kind}`));
  const descIn = el('input');
  descIn.value = t.description;
  descIn.setAttribute('aria-label', $t`説明`);
  const descRow = el('label', 'dlg-row');
  descRow.append(el('span', 'pst-label', $t`説明`), descIn);
  head.append(nameRow, descRow);
  form.appendChild(head);
  form.appendChild(
    el(
      'p',
      'dlg-hint',
      stb
        ? $t`印刷スタイル（図形・レイヤーに付いている名前）ごとに、印刷する色・濃さ・線の太さを決めます。図面にない名前のスタイルは使われません。`
        : $t`図形の色番号ごとに、印刷する色・濃さ・線の太さを決めます。「元の色」「図形のまま」は、図形の色・線の太さで印刷します。`,
    ),
  );

  // ---- まとめて変える・絞り込み
  const tools = el('div', 'dlg-row pst-tools');
  const allBlack = el('button', 'small', $t`すべて黒に`);
  allBlack.type = 'button';
  const allObject = el('button', 'small', $t`すべて元の色に`);
  allObject.type = 'button';
  const bulkLw = el('select');
  bulkLw.setAttribute('aria-label', $t`まとめて設定する線の太さ`);
  const bulkNone = el('option', undefined, $t`線の太さをまとめて…`);
  bulkNone.value = 'none';
  const bulkObj = el('option', undefined, $t`図形のまま`);
  bulkObj.value = '';
  bulkLw.append(bulkNone, bulkObj);
  for (const w of PEN_LINEWEIGHTS) {
    const op = el('option', undefined, `${w.toFixed(2)} mm`);
    op.value = String(w);
    bulkLw.appendChild(op);
  }
  tools.append(el('span', 'dlg-muted', $t`表示している行をまとめて:`), allBlack, allObject, bulkLw);
  let onlyUsed: HTMLInputElement | null = null;
  if (!stb && o.usedAci.length) {
    const l = el('label', 'dlg-check pst-only');
    onlyUsed = el('input');
    onlyUsed.type = 'checkbox';
    onlyUsed.checked = true;
    l.append(onlyUsed, el('span', undefined, $t`この図面で使っている色だけ（${o.usedAci.length} 色）`));
    tools.appendChild(l);
  }
  form.appendChild(tools);

  // ---- 一覧
  const list = el('div', 'pst-list');
  form.appendChild(list);
  const addRow = el('div', 'dlg-row');
  const addBtn = el('button', 'small', $t`スタイルを追加`);
  addBtn.type = 'button';
  if (stb) {
    addRow.appendChild(addBtn);
    const missing = o.usedStyles.filter((n) => !(t.styles ?? []).some((s) => s.name.toUpperCase() === n.toUpperCase()));
    if (missing.length) addRow.appendChild(el('span', 'dlg-muted', $t`この図面で使っていて、まだない名前: ${missing.slice(0, 8).join('、')}${missing.length > 8 ? $t` ほか` : ''}`));
    form.appendChild(addRow);
  }

  const err = el('p', 'dlg-error');
  form.appendChild(err);

  /** 今表示している行の設定 */
  let shownPens: CtbPen[] = [];

  const render = (): void => {
    list.replaceChildren();
    const header = el('div', 'pst-row pst-header');
    header.append(
      el('span', undefined, stb ? $t`印刷スタイル` : $t`色番号`),
      el('span', undefined, $t`印刷する色`),
      el('span', 'pst-center', $t`グレー`),
      el('span', undefined, $t`濃さ %`),
      el('span', undefined, $t`線の太さ`),
      el('span'),
    );
    list.appendChild(header);
    shownPens = [];
    if (stb) {
      const styles = t.styles ?? [];
      styles.forEach((s, i) => {
        const row = el('div', 'pst-row');
        const name = el('input');
        name.value = s.name;
        name.setAttribute('aria-label', $t`印刷スタイル名`);
        const normal = s.name.toUpperCase() === 'NORMAL' && i === 0;
        name.readOnly = normal;
        name.title = normal ? $t`「Normal」は名前を変えられません（印刷スタイル名のない図形に使われます）` : '';
        name.addEventListener('change', () => {
          s.name = name.value.trim();
          s.localName = s.name;
        });
        const del = el('button', 'small', $t`削除`);
        del.type = 'button';
        del.disabled = normal;
        del.addEventListener('click', () => {
          styles.splice(i, 1);
          render();
        });
        shownPens.push(s.pen);
        row.append(name, ...penCells(s.pen, () => {}), del);
        list.appendChild(row);
      });
      return;
    }
    const used = new Set(o.usedAci);
    for (let i = 0; i < 255; i++) {
      const aci = i + 1;
      if (onlyUsed?.checked && !used.has(aci)) continue;
      const pen = (t.pens[i] ??= objectPen());
      const row = el('div', 'pst-row');
      const label = el('span', 'pst-aci');
      const sw = el('span', 'pst-swatch');
      sw.style.background = hex(aciToRgb(aci));
      label.append(sw, el('span', undefined, $t`色 ${aci}${ACI_NAMES[aci] ? $t`（${ACI_NAMES[aci]}）` : ''}`));
      shownPens.push(pen);
      row.append(label, ...penCells(pen, () => {}), el('span'));
      list.appendChild(row);
    }
  };
  render();

  allBlack.addEventListener('click', () => {
    for (const p of shownPens) p.rgb = [0, 0, 0];
    render();
  });
  allObject.addEventListener('click', () => {
    for (const p of shownPens) {
      p.rgb = null;
      p.grayscale = false;
    }
    render();
  });
  bulkLw.addEventListener('change', () => {
    if (bulkLw.value === 'none') return;
    const w = bulkLw.value === '' ? null : Number(bulkLw.value);
    for (const p of shownPens) p.lineweight = w;
    bulkLw.value = 'none';
    render();
  });
  onlyUsed?.addEventListener('change', render);
  addBtn.addEventListener('click', () => {
    const styles = (t.styles ??= []);
    const missing = o.usedStyles.find((n) => !styles.some((s) => s.name.toUpperCase() === n.toUpperCase()));
    let name = missing ?? '';
    for (let k = 1; !name || styles.some((s) => s.name.toUpperCase() === name.toUpperCase()); k++) name = $t`スタイル ${k}`;
    styles.push({ name, localName: name, pen: objectPen() });
    render();
    list.scrollTop = list.scrollHeight;
  });

  /** 入力を確かめて、表を仕上げる（問題があれば理由） */
  const finish = (): string | null => {
    const base = nameIn.value.trim().replace(/\.(ctb|stb)$/i, '');
    if (!base || /[\\/:*?"<>|]/.test(base)) return $t`ファイル名を入れてください（\\ / : * ? " < > | は使えません）`;
    t.name = tableFileName(base, kind);
    t.description = descIn.value.trim();
    if (stb) {
      const names = (t.styles ?? []).map((s) => s.name.trim());
      if (names.some((n) => !n)) return $t`名前のない印刷スタイルがあります`;
      const dup = names.find((n, i) => names.findIndex((m) => m.toUpperCase() === n.toUpperCase()) !== i);
      if (dup) return $t`「${dup}」という印刷スタイルが 2 つあります`;
    }
    return null;
  };

  // ---- ボタン
  const buttons = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const exportBtn = el('button', undefined, $t`ファイルに書き出す…`);
  exportBtn.type = 'button';
  exportBtn.title = $t`AutoCAD・IJCAD でも使える .ctb・.stb ファイルにします`;
  exportBtn.addEventListener('click', async () => {
    const why = finish();
    err.textContent = why ?? '';
    if (why) return;
    try {
      const bytes = await writePlotStyleTable(t);
      const saved = await saveFileDialog(bytes, t.name, stb ? $t`名前の印刷スタイル表` : $t`色従属印刷スタイル表`, kind, null);
      if (saved) err.textContent = $t`書き出しました: ${saved.path ?? saved.name}`;
    } catch (e) {
      err.textContent = $t`書き出せませんでした: ${(e as Error).message}`;
    }
  });
  const ok = el('button', 'primary', $t`保存して使う`);
  ok.type = 'submit';
  ok.value = 'ok';
  buttons.append(cancel, exportBtn, ok);
  form.appendChild(buttons);

  form.addEventListener('submit', (e) => {
    const why = finish();
    if (why) {
      e.preventDefault();
      err.textContent = why;
      return;
    }
    const same = o.otherNames.find((n) => n.toLowerCase() === t.name.toLowerCase());
    if (same && same.toLowerCase() !== src.name.toLowerCase() && !confirm($t`「${same}」はもうあります。置き換えますか？`)) e.preventDefault();
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  nameIn.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue;
      dlg.remove();
      resolve(v === 'ok' ? t : null);
    });
  });
}
