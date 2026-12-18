/**
 * オプションの画面（OP）。今は画面の言語（日本語・English）を選ぶ。
 */
import { el, radio } from './dom.ts';
import { $t, type Lang } from '../i18n/index.ts';

export interface OptionsResult {
  lang: Lang;
}

export function openOptionsDialog(cur: Lang): Promise<OptionsResult | null> {
  const dlg = el('dialog', 'dlg dlg-options');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, $t`オプション`));

  const set = el('fieldset');
  // 言語の名前は、どちらの言語のときもその言語の書き方で出す
  set.appendChild(el('legend', undefined, $t`画面の言語`));
  const ja = radio('opt-lang', 'ja', '日本語', cur === 'ja');
  const en = radio('opt-lang', 'en', 'English', cur === 'en');
  set.append(ja.label, en.label);
  set.appendChild(
    el('p', 'dlg-hint', $t`言語を切り替えると、画面を読み込み直します。アプリ版では、開いている図面を開き直します（保存していない変更は消えます）。`),
  );
  form.appendChild(set);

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

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const r = dlg.returnValue === 'ok' ? { lang: (en.input.checked ? 'en' : 'ja') as Lang } : null;
      dlg.remove();
      resolve(r);
    });
  });
}
