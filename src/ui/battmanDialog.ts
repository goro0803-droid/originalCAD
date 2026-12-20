/**
 * ブロック属性管理の画面（AutoCAD の BATTMAN）。
 * ブロックを選び、属性定義のタグ・プロンプト・既定値・モードを表で直す。行の並べ替え・削除もできる。
 * 「適用」「OK」でブロック定義を変え、選べば置いてあるブロック参照の属性も合わせる（ATTSYNC と同じ）
 */
import type { BattmanRow } from '../core/attdef.ts';
import { ATT_CONSTANT, ATT_INVISIBLE, ATT_PRESET, ATT_VERIFY } from '../core/entities.ts';
import { el } from './dom.ts';
import { $t } from '../i18n/index.ts';

export interface BattmanDialogApi {
  /** 選べるブロックの名前 */
  blocks: string[];
  /** はじめに開くブロック */
  initial: string;
  /** ブロックの属性定義（今の図面から読む） */
  rows(block: string): BattmanRow[];
  /** 図面に置いてあるブロック参照の数 */
  refCount(block: string): number;
  /** 変更を図面に入れる。できないときは理由 */
  apply(block: string, rows: BattmanRow[], sync: boolean): string | null;
}

const MODES: [number, string, string][] = [
  [ATT_INVISIBLE, $t`非表示`, $t`値を図面に表示しない`],
  [ATT_CONSTANT, $t`一定`, $t`値を聞かず、いつも既定値`],
  [ATT_VERIFY, $t`確認`, $t`挿入のとき値をもう一度確かめる`],
  [ATT_PRESET, $t`プリセット`, $t`挿入のとき聞かずに既定値を入れる`],
];

export function openBattmanDialog(api: BattmanDialogApi): Promise<void> {
  const dlg = el('dialog', 'dlg dlg-battman');
  dlg.setAttribute('aria-labelledby', 'battman-dlg-title');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  const title = el('h2', undefined, $t`ブロック属性管理`);
  title.id = 'battman-dlg-title';
  form.appendChild(title);

  // ブロックの選択
  const top = el('div', 'dlg-row');
  const select = el('select');
  for (const n of api.blocks) select.appendChild(new Option(n, n));
  select.value = api.initial;
  const refs = el('span', 'dlg-muted');
  top.append(el('span', undefined, $t`ブロック`), select, refs);
  form.appendChild(top);

  const grid = el('div', 'battman-grid');
  grid.setAttribute('role', 'table');
  form.appendChild(grid);

  const sync = el('input');
  sync.type = 'checkbox';
  sync.checked = true;
  const syncRow = el('label', 'dlg-check');
  syncRow.append(sync, el('span', undefined, $t`置いてあるブロック参照の属性も合わせる（ATTSYNC と同じ。値は同じタグのものを残します）`));
  form.appendChild(syncRow);
  const hint = el('p', 'dlg-hint');
  form.appendChild(hint);
  const error = el('p', 'dlg-error');
  error.setAttribute('role', 'alert');
  form.appendChild(error);

  const bar = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`閉じる`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const applyBtn = el('button', undefined, $t`適用`);
  applyBtn.type = 'button';
  const ok = el('button', 'primary', 'OK');
  ok.type = 'submit';
  ok.value = 'ok';
  bar.append(cancel, applyBtn, ok);
  form.appendChild(bar);

  let rows: BattmanRow[] = [];
  let dirty = false;

  const setDirty = (d: boolean): void => {
    dirty = d;
    select.disabled = d;
    applyBtn.disabled = !d;
    hint.textContent = d ? $t`ほかのブロックに切り替えるには、先に「適用」してください（「閉じる」で変更を捨てます）` : '';
  };

  const head = (text: string, tip?: string): void => {
    const h = el('span', 'battman-head', text);
    h.setAttribute('role', 'columnheader');
    if (tip) h.title = tip;
    grid.appendChild(h);
  };

  const render = (): void => {
    grid.replaceChildren();
    head($t`タグ`);
    head($t`プロンプト`);
    head($t`既定値`);
    for (const [, label, tip] of MODES) head(label, tip);
    head('');
    if (!rows.length) {
      const empty = el('span', 'battman-empty dlg-muted', $t`属性定義はありません`);
      grid.appendChild(empty);
      return;
    }
    rows.forEach((r, i) => {
      const text = (key: 'tag' | 'prompt' | 'value', label: string): void => {
        const input = el('input');
        input.value = r[key];
        input.setAttribute('aria-label', `${label} ${i + 1}`);
        input.addEventListener('input', () => {
          r[key] = input.value;
          setDirty(true);
          error.textContent = '';
        });
        grid.appendChild(input);
      };
      text('tag', $t`タグ`);
      text('prompt', $t`プロンプト`);
      text('value', $t`既定値`);
      for (const [bit, label] of MODES) {
        const c = el('input');
        c.type = 'checkbox';
        c.checked = (r.flags & bit) !== 0;
        c.setAttribute('aria-label', `${label} ${i + 1}`);
        c.addEventListener('change', () => {
          r.flags = c.checked ? r.flags | bit : r.flags & ~bit;
          setDirty(true);
        });
        const cell = el('span', 'battman-check');
        cell.appendChild(c);
        grid.appendChild(cell);
      }
      const ops = el('span', 'battman-ops');
      const op = (label: string, tip: string, disabled: boolean, fn: () => void): void => {
        const b = el('button', 'small', label);
        b.type = 'button';
        b.title = tip;
        b.setAttribute('aria-label', `${tip} ${i + 1}`);
        b.disabled = disabled;
        b.addEventListener('click', () => {
          fn();
          setDirty(true);
          render();
        });
        ops.appendChild(b);
      };
      op('↑', $t`上へ`, i === 0, () => ([rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]));
      op('↓', $t`下へ`, i === rows.length - 1, () => ([rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]));
      op('×', $t`削除`, false, () => rows.splice(i, 1));
      grid.appendChild(ops);
    });
  };

  const load = (): void => {
    rows = api.rows(select.value).map((r) => ({ ...r }));
    refs.textContent = $t`（図面のブロック参照: ${api.refCount(select.value)} 個）`;
    error.textContent = '';
    setDirty(false);
    render();
  };

  const apply = (): boolean => {
    if (!dirty) return true;
    const err = api.apply(select.value, rows, sync.checked);
    if (err) {
      error.textContent = err;
      return false;
    }
    load();
    return true;
  };

  select.addEventListener('change', load);
  applyBtn.addEventListener('click', () => void apply());
  form.addEventListener('submit', (ev) => {
    if (!apply()) ev.preventDefault();
  });
  load();
  document.body.appendChild(dlg);
  dlg.showModal();
  select.focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve();
    });
  });
}
