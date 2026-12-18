/**
 * レイアウトの設定画面（名前・用紙の大きさ・向き・削除）。
 */
import { key } from '../core/document.ts';
import { LAYOUT_PAPERS, paperNameOf, type LayoutDef } from '../core/layout.ts';
import { el, radio } from './dom.ts';
import { $t } from '../i18n/index.ts';

export type LayoutDialogResult =
  | { action: 'ok'; name: string; paperW: number; paperH: number; paperName?: string }
  | { action: 'delete' }
  | null;

/** cur = 変えるレイアウト。others = ほかのレイアウトの名前（同じ名前を避ける） */
export function openLayoutDialog(cur: LayoutDef, others: string[], opts: { title: string; canDelete: boolean }): Promise<LayoutDialogResult> {
  const dlg = el('dialog', 'dlg dlg-layout');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, opts.title));

  const row = (label: string, control: HTMLElement): void => {
    const r = el('label', 'dlg-row');
    const n = el('span', undefined, label);
    n.style.minWidth = '6em';
    r.append(n, control);
    form.appendChild(r);
  };
  const name = el('input');
  name.value = cur.name;
  name.style.width = '16em';
  row($t`名前`, name);

  const paper = el('select');
  const curName = cur.paperName ?? paperNameOf(cur.paperW, cur.paperH);
  if (!curName) {
    const o = el('option', undefined, $t`今の大きさ（${Math.round(cur.paperW)} × ${Math.round(cur.paperH)} mm）`);
    o.value = '';
    paper.appendChild(o);
  }
  for (const p of LAYOUT_PAPERS) {
    const o = el('option', undefined, $t`${p.id}（${p.w} × ${p.h} mm）`);
    o.value = p.id;
    paper.appendChild(o);
  }
  paper.value = curName ?? '';
  row($t`用紙`, paper);

  const landscape = cur.paperW >= cur.paperH;
  const orient = el('div', 'dlg-row');
  orient.appendChild(el('span', undefined, $t`向き`));
  (orient.firstChild as HTMLElement).style.minWidth = '6em';
  const yoko = radio('layout-orient', 'L', $t`横`, landscape);
  const tate = radio('layout-orient', 'P', $t`縦`, !landscape);
  orient.append(yoko.label, tate.label);
  form.appendChild(orient);
  form.appendChild(el('p', 'dlg-hint', $t`用紙の左下が (0, 0) です。用紙を変えても、レイアウトの図形・ビューポートの位置はそのままです。`));

  const err = el('p', 'dlg-error');
  form.appendChild(err);

  const buttons = el('div', 'dlg-buttons');
  if (opts.canDelete) {
    const del = el('button', 'danger', $t`このレイアウトを削除`);
    del.type = 'button';
    del.addEventListener('click', () => dlg.close('delete'));
    buttons.appendChild(del);
  }
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const ok = el('button', 'primary', 'OK');
  ok.type = 'submit';
  ok.value = 'ok';
  buttons.append(cancel, ok);
  form.appendChild(buttons);

  form.addEventListener('submit', (e) => {
    const n = name.value.trim();
    let msg = '';
    if (!n) msg = $t`名前を入れてください`;
    else if (/^model$/i.test(n) || n === $t`モデル`) msg = $t`その名前は使えません`;
    else if (/[<>/\\":;?*|,=`]/.test(n)) msg = $t`名前に使えない記号があります`;
    else if (others.some((o) => key(o) === key(n))) msg = $t`同じ名前のレイアウトがあります`;
    if (msg) {
      e.preventDefault();
      err.textContent = msg;
    }
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  name.select();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      let r: LayoutDialogResult = null;
      if (dlg.returnValue === 'delete') r = { action: 'delete' };
      else if (dlg.returnValue === 'ok') {
        const p = LAYOUT_PAPERS.find((x) => x.id === paper.value);
        let a = p ? p.w : Math.max(cur.paperW, cur.paperH);
        let b = p ? p.h : Math.min(cur.paperW, cur.paperH);
        if (tate.input.checked) [a, b] = [b, a];
        r = { action: 'ok', name: name.value.trim(), paperW: a, paperH: b, paperName: p?.id ?? paperNameOf(a, b) };
      }
      dlg.remove();
      resolve(r);
    });
  });
}
