/**
 * 線の太さを選ぶ画面（AutoCAD の「線の太さ」ダイアログと同じ考え方）。
 * 既定と 0.00〜2.11 mm の一覧から選ぶ。太さの見本の線を並べ、元の値と新しい値を出す。ダブルクリックでも決まる。
 */
import { LINEWEIGHTS } from '../core/entities.ts';
import { el } from './dom.ts';
import { $t } from '../i18n/index.ts';

/** 線の太さ（1/100 mm）の文字。undefined・負の値は「既定」 */
export function lineweightLabel(lw: number | undefined): string {
  return lw === undefined || lw < 0 ? $t`既定` : `${(lw / 100).toFixed(2)} mm`;
}

/** 一覧の見本の線の高さ（ピクセル）。画面の 96 dpi の実寸で、細い線も見えるよう 1 ピクセル以上 */
export function sampleHeightPx(lw: number): number {
  return Math.max(1, Math.round((lw / 100) * (96 / 25.4)));
}

/**
 * 線の太さを選ぶ。選んだ値（1/100 mm、既定は -3）を返す。キャンセルは null
 */
export function openLineweightDialog(title: string, current: number | undefined): Promise<number | null> {
  const cur = current === undefined || current < 0 ? -3 : current;
  const dlg = el('dialog', 'dlg dlg-lweight');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, title));

  const list = el('div', 'lweight-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', $t`線の太さ`);
  list.tabIndex = 0;
  const values = [-3, ...LINEWEIGHTS];
  if (!values.includes(cur)) values.push(cur); // 表にない値（読み込んだ図面の珍しい太さ）も見せる
  values.sort((a, b) => a - b);
  let chosen = cur;
  const rows = new Map<number, HTMLElement>();
  const now = el('p', 'dlg-hint');
  const select = (v: number, scroll = false): void => {
    chosen = v;
    for (const [k, r] of rows) {
      r.classList.toggle('on', k === v);
      r.setAttribute('aria-selected', String(k === v));
    }
    now.textContent = $t`元の値: ${lineweightLabel(cur)}　新しい値: ${lineweightLabel(v)}`;
    if (scroll) rows.get(v)?.scrollIntoView({ block: 'nearest' });
  };
  for (const v of values) {
    const r = el('div', 'lweight-row');
    r.setAttribute('role', 'option');
    const bar = el('span', 'lweight-bar');
    // 既定は AutoCAD の初めの値 0.25 mm の太さで見せる
    bar.style.height = `${sampleHeightPx(v < 0 ? 25 : v)}px`;
    const label = el('span', 'lweight-label', v < 0 ? $t`既定（0.25 mm）` : lineweightLabel(v));
    r.append(bar, label);
    r.addEventListener('click', () => select(v));
    r.addEventListener('dblclick', () => {
      select(v);
      dlg.close('ok');
    });
    rows.set(v, r);
    list.appendChild(r);
  }
  list.addEventListener('keydown', (e) => {
    const i = values.indexOf(chosen);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const j = Math.min(values.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
      select(values[j], true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      dlg.close('ok');
    }
  });
  form.append(list, now);

  const buttons = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const ok = el('button', 'primary', 'OK');
  ok.type = 'submit';
  ok.value = 'ok';
  buttons.append(cancel, ok);
  form.appendChild(buttons);

  document.body.appendChild(dlg);
  dlg.showModal();
  select(cur, true);
  list.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const r = dlg.returnValue === 'ok' ? chosen : null;
      dlg.remove();
      resolve(r);
    });
  });
}
