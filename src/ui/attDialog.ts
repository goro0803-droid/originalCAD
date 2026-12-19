/**
 * ブロックの属性の画面:
 * - 属性定義（ATTDEF）の画面（作るとき・直すとき）
 * - 属性の値を入れる画面（挿入のとき・属性の編集 ATTEDIT のとき）
 */
import type { AttDefDialogResult, AttDefForm, AttribRow } from '../core/attdef.ts';
import { ATT_CONSTANT, ATT_INVISIBLE, ATT_PRESET, ATT_VERIFY } from '../core/entities.ts';
import { el } from './dom.ts';
import { $t } from '../i18n/index.ts';


function buttons(form: HTMLFormElement, dlg: HTMLDialogElement): void {
  const b = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const ok = el('button', 'primary', 'OK');
  ok.type = 'submit';
  ok.value = 'ok';
  b.append(cancel, ok);
  form.appendChild(b);
}

function row(form: HTMLElement, label: string, control: HTMLElement): void {
  const r = el('label', 'dlg-row');
  const n = el('span', undefined, label);
  n.style.minWidth = '7em';
  r.append(n, control);
  form.appendChild(r);
}

/**
 * 属性定義の画面。editing = 今ある属性定義を直す（高さ・並べ方は出さない）。
 * canAlign = 前の属性定義があり、その下に並べられる
 */
export function openAttDefDialog(init: AttDefForm, opts: { editing: boolean; canAlign: boolean }): Promise<AttDefDialogResult | null> {
  const dlg = el('dialog', 'dlg dlg-attdef');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, opts.editing ? $t`属性定義の編集` : $t`属性定義`));

  const tag = el('input');
  tag.value = init.tag;
  tag.style.width = '16em';
  row(form, $t`タグ`, tag);
  const prompt = el('input');
  prompt.value = init.prompt;
  prompt.style.width = '16em';
  row(form, $t`プロンプト`, prompt);
  const value = el('input');
  value.value = init.value;
  value.style.width = '16em';
  row(form, $t`既定値`, value);

  const modes = el('fieldset');
  modes.appendChild(el('legend', undefined, $t`モード`));
  const checks: [number, HTMLInputElement][] = [];
  for (const [bit, label] of [
    [ATT_INVISIBLE, $t`非表示（値を図面に表示しない）`],
    [ATT_CONSTANT, $t`一定（値を聞かず、いつも既定値）`],
    [ATT_VERIFY, $t`確認（挿入のとき値を確かめる）`],
    [ATT_PRESET, $t`プリセット（挿入のとき聞かずに既定値を入れる）`],
  ] as const) {
    const l = el('label', 'dlg-check');
    const c = el('input');
    c.type = 'checkbox';
    c.checked = (init.flags & bit) !== 0;
    l.append(c, el('span', undefined, label));
    modes.appendChild(l);
    checks.push([bit, c]);
  }
  form.appendChild(modes);

  const height = el('input', 'num');
  height.type = 'number';
  height.min = '0';
  height.step = 'any';
  height.value = String(init.height);
  const align = el('input');
  align.type = 'checkbox';
  if (!opts.editing) {
    row(form, $t`文字の高さ`, height);
    if (opts.canAlign) {
      const l = el('label', 'dlg-check');
      l.append(align, el('span', undefined, $t`前の属性定義の下に並べる（挿入点を指定しない）`));
      form.appendChild(l);
    }
    form.appendChild(el('p', 'dlg-hint', $t`OK のあと、挿入点を指定します。属性定義を図形と一緒に B（ブロック作成）でブロックにすると、挿入のときに値を入れられます。`));
  }

  const err = el('p', 'dlg-error');
  form.appendChild(err);
  buttons(form, dlg);

  form.addEventListener('submit', (e) => {
    let msg = '';
    const t = tag.value.trim();
    if (!t) msg = $t`タグを入れてください`;
    else if (/\s/.test(t)) msg = $t`タグに空白は使えません`;
    else if (!opts.editing && !(Number(height.value) > 0)) msg = $t`文字の高さは 0 より大きい数にしてください`;
    if (msg) {
      e.preventDefault();
      err.textContent = msg;
    }
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  tag.select();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      let r: AttDefDialogResult | null = null;
      if (dlg.returnValue === 'ok') {
        r = {
          // AutoCAD と同じく、タグは大文字にする（英字だけ）
          tag: tag.value.trim().toUpperCase(),
          prompt: prompt.value,
          value: value.value,
          flags: checks.reduce((f, [bit, c]) => (c.checked ? f | bit : f), 0),
          height: Number(height.value) || init.height,
          alignBelow: align.checked,
        };
      }
      dlg.remove();
      resolve(r);
    });
  });
}

/** 属性の値を入れる画面。結果は rows と同じ順の値 */
export function openAttribDialog(title: string, rows: AttribRow[]): Promise<string[] | null> {
  const dlg = el('dialog', 'dlg dlg-attrib');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, title));
  const list = el('div', 'attrib-list');
  const inputs = rows.map((r) => {
    const i = el('input');
    i.value = r.value;
    i.style.width = '18em';
    i.title = $t`タグ: ${r.tag}`;
    row(list, r.prompt, i);
    return i;
  });
  form.appendChild(list);
  buttons(form, dlg);
  document.body.appendChild(dlg);
  dlg.showModal();
  inputs[0]?.select();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const r = dlg.returnValue === 'ok' ? inputs.map((i) => i.value) : null;
      dlg.remove();
      resolve(r);
    });
  });
}
