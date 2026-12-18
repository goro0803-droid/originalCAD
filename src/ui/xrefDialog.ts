/**
 * 外部参照の管理画面（AutoCAD の「外部参照」パレットに当たるもの）。
 * 一覧で選んだ外部参照を、再読み込み・アンロード・参照先の変更・種類の切り替え・バインド・解除する
 */
import { el } from './dom.ts';
import { $t } from '../i18n/index.ts';

export interface XrefRow {
  name: string;
  status: string;
  /** 読み込めているか（表示の色分け用） */
  ok: boolean;
  refs: number;
  overlay: boolean;
  path: string;
  /** 実際に読んだ場所・読めなかった理由など */
  detail: string;
}

export type XrefAction = 'reload' | 'unload' | 'path' | 'type' | 'bind' | 'detach';

export interface XrefDialogApi {
  rows(): XrefRow[];
  /** 操作する。終わったら一覧を作り直す */
  act(action: XrefAction, name: string): Promise<void>;
  /** 新しく外部参照を付ける（画面を閉じてから） */
  attach(): void;
}

const ACTIONS: { id: XrefAction; label: string; title: string }[] = [
  { id: 'reload', label: $t`再読み込み`, title: $t`参照先のファイルを読み直します` },
  { id: 'unload', label: $t`アンロード`, title: $t`参照は残したまま、表示しないようにします（再読み込みで戻ります）` },
  { id: 'path', label: $t`参照先を変更…`, title: $t`参照先のファイルを選び直します` },
  { id: 'type', label: $t`アタッチ ⇔ オーバーレイ`, title: $t`オーバーレイは、この図面をさらに参照した先では表示されません` },
  { id: 'bind', label: $t`バインド`, title: $t`図面に取り込み、ふつうのブロックにします（参照先が変わっても追いかけなくなります）` },
  { id: 'detach', label: $t`解除`, title: $t`外部参照と、それを参照している図形を図面から取り除きます` },
];

export function openXrefDialog(api: XrefDialogApi): Promise<void> {
  const dlg = el('dialog', 'dlg dlg-xref');
  dlg.setAttribute('aria-labelledby', 'xref-dlg-title');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  const title = el('h2', undefined, $t`外部参照`);
  title.id = 'xref-dlg-title';
  form.appendChild(title);

  const list = el('div', 'xref-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', $t`外部参照の一覧`);
  form.appendChild(list);
  const detail = el('p', 'dlg-hint xref-detail');
  form.appendChild(detail);

  const bar = el('div', 'xref-actions');
  const buttons = new Map<XrefAction, HTMLButtonElement>();
  for (const a of ACTIONS) {
    const b = el('button', 'small', a.label);
    b.type = 'button';
    b.title = a.title;
    b.addEventListener('click', () => void run(a.id));
    buttons.set(a.id, b);
    bar.appendChild(b);
  }
  form.appendChild(bar);
  form.appendChild(
    el('p', 'dlg-hint', $t`参照先は、保存されている場所 → 図面のフォルダーからの相対 → 図面と同じフォルダーの同じ名前のファイル、の順に探します。`),
  );

  const foot = el('div', 'dlg-buttons');
  const attach = el('button', undefined, $t`アタッチ…`);
  attach.type = 'button';
  attach.title = $t`別の図面ファイルを外部参照として付けます（XA）`;
  attach.addEventListener('click', () => {
    dlg.close('attach');
  });
  const close = el('button', 'primary', $t`閉じる`);
  close.type = 'submit';
  close.value = 'close';
  foot.append(attach, close);
  form.appendChild(foot);

  let selected: string | null = null;
  let busy = false;

  const render = (): void => {
    const rows = api.rows();
    if (!rows.some((r) => r.name === selected)) selected = rows[0]?.name ?? null;
    list.replaceChildren();
    if (!rows.length) list.appendChild(el('div', 'xref-empty', $t`外部参照はありません。「アタッチ…」で別の図面を付けられます。`));
    for (const r of rows) {
      const row = el('div', 'xref-row' + (r.name === selected ? ' sel' : ''));
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(r.name === selected));
      row.tabIndex = 0;
      const name = el('span', 'xref-name', r.name);
      const st = el('span', 'xref-status' + (r.ok ? '' : ' warn'), r.status);
      const info = el('span', 'xref-info', $t`${r.overlay ? $t`オーバーレイ` : $t`アタッチ`}・参照 ${r.refs}`);
      const path = el('span', 'xref-path', r.path || $t`（場所の記録なし）`);
      row.append(name, st, info, path);
      const pick = (): void => {
        selected = r.name;
        render();
      };
      row.addEventListener('click', pick);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pick();
        }
      });
      list.appendChild(row);
    }
    const cur = rows.find((r) => r.name === selected);
    detail.textContent = cur?.detail ?? '';
    for (const b of buttons.values()) b.disabled = busy || !cur;
  };

  const run = async (a: XrefAction): Promise<void> => {
    if (!selected || busy) return;
    busy = true;
    render();
    try {
      await api.act(a, selected);
    } finally {
      busy = false;
      render();
    }
  };

  render();
  document.body.appendChild(dlg);
  dlg.showModal();
  close.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue;
      dlg.remove();
      if (v === 'attach') api.attach();
      resolve();
    });
  });
}
