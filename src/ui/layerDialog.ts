/**
 * レイヤーの設定画面（AutoCAD の画層プロパティ管理の 1 行分にあたる）。
 * 色・線種・線の太さ・印刷スタイル名をまとめて変える。
 * 線種は見本の線つきの一覧から選び、図面にまだ無い標準の線種も選べる（選ぶと図面に読み込む）。
 * 線種ファイル（.lin）からも読み込める。
 */
import { aciToCss } from '../core/aci.ts';
import { STANDARD_LINETYPES, key, type CadDocument, type Layer, type LineTypeDef } from '../core/document.ts';
import { LINEWEIGHTS } from '../core/entities.ts';
import { isStb, loadStoredTables } from '../plot/ctb.ts';
import { el } from './dom.ts';
import { lineweightLabel } from './lineweightDialog.ts';
import { chooseLinFile, drawSample, openLinLoadDialog } from './linetypeDialog.ts';
import { $t } from '../i18n/index.ts';

export interface LayerDialogResult {
  change: Partial<Layer>;
  /**
   * 図面に読み込む線種（同じ名前があれば置き換える）。
   * ファイルから読み込んだ線種と、図面にまだ無い標準の線種を選んだときのその線種
   */
  loadLineTypes: LineTypeDef[];
}

export { sampleDash } from './linetypeDialog.ts';


/** 印刷スタイル名の候補: Normal・覚えている STB の名前・図面で使っている名前（同じ名前は 1 つ） */
export function plotStyleCandidates(doc: CadDocument, stbNames: string[]): string[] {
  const out = new Map<string, string>();
  const add = (n: string | undefined): void => {
    if (!n) return;
    const u = n.toUpperCase();
    if (u === 'BYLAYER' || u === 'BYBLOCK') return;
    if (!out.has(u)) out.set(u, n);
  };
  add('Normal');
  for (const n of stbNames) add(n);
  for (const l of doc.layers.values()) add(l.plotStyle);
  for (const e of doc.entities) add(e.plotStyle);
  return [...out.values()];
}

export function openLayerDialog(doc: CadDocument, L: Layer): Promise<LayerDialogResult | null> {
  const dlg = el('dialog', 'dlg dlg-layer');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, $t`レイヤーの設定（${L.name}）`));

  const row = (label: string, control: HTMLElement): HTMLElement => {
    const r = el('div', 'dlg-row');
    const n = el('span', 'layer-dlg-label', label);
    r.append(n, control);
    form.appendChild(r);
    return r;
  };

  // ---- 色
  const colorBox = el('span', 'layer-dlg-color');
  const color = el('input');
  color.type = 'number';
  color.min = '1';
  color.max = '255';
  color.className = 'num';
  color.value = String(L.color);
  const sw = el('span', 'swatch');
  const colorName = el('span', 'dlg-muted');
  const showColor = (): void => {
    const n = parseInt(color.value.normalize('NFKC'), 10);
    const ok = n >= 1 && n <= 255;
    sw.style.background = ok ? aciToCss(n, true) : 'transparent';
    colorName.textContent = ok ? ([$t`赤`, $t`黄`, $t`緑`, $t`シアン`, $t`青`, $t`マゼンタ`, $t`白/黒`][n - 1] ?? '') : $t`1〜255 の番号`;
  };
  color.addEventListener('input', showColor);
  colorBox.append(sw, color, colorName);
  row($t`色番号`, colorBox);
  if (L.trueColor !== undefined) form.appendChild(el('p', 'dlg-hint', $t`このレイヤーはトゥルーカラーです。色番号を変えると、色番号の色になります。`));

  // ---- 線種（見本つきの一覧）
  form.appendChild(el('span', 'layer-dlg-label', $t`線種`));
  const list = el('div', 'lweight-list ltype-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', $t`線種`);
  list.tabIndex = 0;
  /** load: chosen=選んだときだけ図面に読み込む（標準の線種） / always=必ず読み込む（ファイルから読み込んだ線種） */
  type Item = { lt: LineTypeDef; load: false | 'chosen' | 'always' };
  const items: Item[] = [...doc.lineTypes.values()].map((lt) => ({ lt, load: false }));
  if (!doc.getLineType(L.lineType)) items.push({ lt: { name: L.lineType, description: $t`（図面に定義がない線種）`, pattern: [] }, load: false });
  const loadable = STANDARD_LINETYPES.filter((lt) => !doc.lineTypes.has(key(lt.name)));
  let chosenLt = items.find((i) => key(i.lt.name) === key(L.lineType)) ?? items[0];
  const ltRows = new Map<Item, { row: HTMLElement; canvas: HTMLCanvasElement; desc: HTMLElement }>();
  const itemOf = new Map<Element, Item>();
  const selectLt = (it: Item, scroll = false): void => {
    chosenLt = it;
    for (const [k, r] of ltRows) {
      r.row.classList.toggle('on', k === it);
      r.row.setAttribute('aria-selected', String(k === it));
    }
    if (scroll) ltRows.get(it)?.row.scrollIntoView({ block: 'nearest' });
  };
  const addLtRow = (it: Item, parent: HTMLElement): void => {
    const r = el('div', 'lweight-row');
    r.setAttribute('role', 'option');
    const c = el('canvas', 'ltype-sample');
    const name = el('span', 'ltype-name', it.lt.name);
    const desc = el('span', 'ltype-desc', it.lt.description);
    r.append(c, name, desc);
    r.title = it.lt.description ? `${it.lt.name}  ${it.lt.description}` : it.lt.name;
    r.addEventListener('click', () => selectLt(it));
    r.addEventListener('dblclick', () => {
      selectLt(it);
      form.requestSubmit();
    });
    ltRows.set(it, { row: r, canvas: c, desc });
    itemOf.set(r, it);
    parent.appendChild(r);
    // 見本は画面に出てから（色を読むため）描く
    queueMicrotask(() => drawSample(c, it.lt.pattern));
  };
  for (const it of items) addLtRow(it, list);
  // ファイルから読み込んだ線種の場所（標準の線種より上）
  const fileGroup = el('div');
  list.appendChild(fileGroup);
  if (loadable.length) {
    list.appendChild(el('div', 'ltype-group', $t`標準の線種（選ぶと図面に読み込みます）`));
    for (const lt of loadable) addLtRow({ lt: { ...lt, pattern: [...lt.pattern] }, load: 'chosen' }, list);
  }
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const order = [...list.querySelectorAll('.lweight-row')].map((r) => itemOf.get(r)).filter((i): i is Item => !!i);
    const i = order.indexOf(chosenLt);
    const j = Math.min(order.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
    selectLt(order[j], true);
  });
  form.appendChild(list);

  // 線種ファイル（.lin）から読み込む
  const fromFile = el('button', undefined, $t`ファイルから読み込む…`);
  fromFile.type = 'button';
  const ltErr = el('span', 'dlg-error');
  fromFile.addEventListener('click', () => {
    ltErr.textContent = '';
    void (async () => {
      try {
        const f = await chooseLinFile();
        if (!f) return;
        const pending = [...ltRows.keys()].filter((i) => i.load === 'always').map((i) => i.lt);
        const chosen = await openLinLoadDialog(doc, f.fileName, f.lin, pending);
        if (!chosen) return;
        let first: Item | null = null;
        const head = (): void => {
          if (!fileGroup.childElementCount) fileGroup.appendChild(el('div', 'ltype-group', $t`ファイルから読み込む線種`));
        };
        for (const lt of chosen) {
          // 一覧にある名前は置き換え、無い名前は足す
          let it = [...ltRows.keys()].find((i) => key(i.lt.name) === key(lt.name));
          if (it) {
            const wasStandard = it.load === 'chosen';
            it.lt = lt;
            it.load = 'always';
            const r = ltRows.get(it);
            if (r) {
              r.desc.textContent = lt.description;
              r.row.title = lt.description ? `${lt.name}  ${lt.description}` : lt.name;
              drawSample(r.canvas, lt.pattern);
              // 標準の線種の欄から、ファイルから読み込む線種の欄へ移す
              if (wasStandard) {
                head();
                fileGroup.appendChild(r.row);
              }
            }
          } else {
            head();
            it = { lt, load: 'always' };
            addLtRow(it, fileGroup);
          }
          first ??= it;
        }
        if (first) selectLt(first, true);
        list.focus();
      } catch (e) {
        ltErr.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
  const ltTools = el('div', 'dlg-row');
  ltTools.append(fromFile, ltErr);
  form.appendChild(ltTools);

  // ---- 線の太さ
  const lw = el('select');
  lw.appendChild(new Option($t`既定`, '-3'));
  for (const w of LINEWEIGHTS) lw.appendChild(new Option(lineweightLabel(w), String(w)));
  const curLw = L.lineWeight === undefined || L.lineWeight < 0 ? -3 : L.lineWeight;
  lw.value = String(curLw);
  if (lw.value !== String(curLw)) {
    lw.appendChild(new Option(lineweightLabel(curLw), String(curLw)));
    lw.value = String(curLw);
  }
  row($t`線の太さ`, lw);

  // ---- 印刷スタイル名
  const stbNames = loadStoredTables()
    .filter(isStb)
    .flatMap((t) => (t.styles ?? []).map((s) => s.name));
  const OTHER = '\u0000other';
  const ps = el('select');
  const psText = el('input');
  psText.placeholder = $t`印刷スタイル名`;
  psText.style.width = '12em';
  psText.hidden = true;
  for (const n of plotStyleCandidates(doc, stbNames)) ps.appendChild(new Option(n, n));
  ps.appendChild(new Option($t`その他（名前を入力）…`, OTHER));
  const curPs = L.plotStyle || 'Normal';
  ps.value = [...ps.options].find((o) => o.value.toUpperCase() === curPs.toUpperCase())?.value ?? 'Normal';
  ps.addEventListener('change', () => {
    psText.hidden = ps.value !== OTHER;
    if (!psText.hidden) psText.focus();
  });
  const psBox = el('span', 'layer-dlg-ps');
  psBox.append(ps, psText);
  row($t`印刷スタイル`, psBox);
  form.appendChild(
    el(
      'p',
      'dlg-hint',
      doc.header.namedPlotStyles
        ? $t`印刷スタイル名は、印刷の画面で印刷スタイル表（STB）を選んだときに使います。`
        : $t`この図面は色従属（CTB 用）の図面です。印刷スタイル名は、この CAD で STB を選んで印刷するときに使います（AutoCAD では、色従属の図面の印刷スタイル名は使われません）。`,
    ),
  );

  const err = el('p', 'dlg-error');
  form.appendChild(err);

  const buttons = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const ok = el('button', 'primary', 'OK');
  ok.type = 'submit';
  ok.value = 'ok';
  buttons.append(cancel, ok);
  form.appendChild(buttons);

  let result: LayerDialogResult | null = null;
  form.addEventListener('submit', (e) => {
    const c = parseInt(color.value.normalize('NFKC'), 10);
    const psName = ps.value === OTHER ? psText.value.trim() : ps.value;
    let msg = '';
    if (!(c >= 1 && c <= 255)) msg = $t`色番号は 1〜255 で入れてください`;
    else if (!psName) msg = $t`印刷スタイル名を入れてください`;
    if (msg) {
      e.preventDefault();
      err.textContent = msg;
      return;
    }
    const change: Partial<Layer> = {};
    if (c !== L.color) {
      change.color = c;
      change.trueColor = undefined;
    }
    if (key(chosenLt.lt.name) !== key(L.lineType)) change.lineType = chosenLt.lt.name;
    const w = parseInt(lw.value, 10);
    if (w !== curLw) change.lineWeight = w < 0 ? undefined : w;
    // 「Normal」は印刷スタイル名なし（読み込みと同じ扱い）
    const newPs = psName.toUpperCase() === 'NORMAL' ? undefined : psName;
    const oldPs = L.plotStyle && L.plotStyle.toUpperCase() !== 'NORMAL' ? L.plotStyle : undefined;
    if ((newPs ?? '').toUpperCase() !== (oldPs ?? '').toUpperCase()) change.plotStyle = newPs;
    const loadLineTypes = [...ltRows.keys()].filter((i) => i.load === 'always' || (i === chosenLt && i.load === 'chosen' && change.lineType)).map((i) => i.lt);
    result = { change, loadLineTypes };
    // form method="dialog" なので、このあと閉じる
    if (!e.submitter) {
      e.preventDefault();
      dlg.close('ok');
    }
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  showColor();
  selectLt(chosenLt, true);
  list.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(dlg.returnValue === 'ok' && result && (Object.keys(result.change).length || result.loadLineTypes.length) ? result : null);
    });
  });
}
