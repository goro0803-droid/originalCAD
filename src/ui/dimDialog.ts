/**
 * 寸法の設定画面（AutoCAD の寸法スタイル管理の、よく使うところだけ）。
 * 設定は localStorage に覚えておく。
 */
import { ARROW_LABELS, DEFAULT_DIM_STYLE, sanitizeDimStyle, type ArrowKind, type DimStyle } from '../core/dimension.ts';
import { el } from './dom.ts';
import { $t } from '../i18n/index.ts';

const STORE_KEY = 'originalCAD.dimStyle';

export function loadDimStyle(): DimStyle {
  try {
    const s = localStorage.getItem(STORE_KEY);
    return s ? sanitizeDimStyle(JSON.parse(s)) : { ...DEFAULT_DIM_STYLE };
  } catch {
    return { ...DEFAULT_DIM_STYLE };
  }
}

export function saveDimStyle(st: DimStyle): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(st));
  } catch {
    // 覚えておけなくても、今の画面では使える
  }
}

/** 設定画面を開き、決めた設定を返す（キャンセルは null）。suggestScale は図面の縮尺（分かれば） */
export function openDimDialog(cur: DimStyle, suggestScale: number | null): Promise<DimStyle | null> {
  const dlg = el('dialog', 'dlg');
  dlg.setAttribute('aria-labelledby', 'dim-dlg-title');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  const title = el('h2', undefined, $t`寸法の設定`);
  title.id = 'dim-dlg-title';
  form.appendChild(title);

  const numInput = (value: number, step: string, min = '0'): HTMLInputElement => {
    const i = el('input');
    i.type = 'number';
    i.step = step;
    i.min = min;
    i.value = String(value);
    i.style.width = '6em';
    return i;
  };
  const row = (parent: HTMLElement, label: string, control: HTMLElement, unit = ''): void => {
    const r = el('label', 'dlg-row');
    const name = el('span', undefined, label);
    name.style.minWidth = '11em';
    r.append(name, control);
    if (unit) r.appendChild(el('span', 'dlg-muted', unit));
    parent.appendChild(r);
  };

  // ---- 全体の尺度
  const scaleSet = el('fieldset');
  scaleSet.appendChild(el('legend', undefined, $t`全体の尺度`));
  const scale = numInput(cur.scale, 'any', '0.000001');
  row(scaleSet, $t`大きさを`, scale, $t`倍にして描く`);
  scaleSet.appendChild(
    el('p', 'dlg-hint', $t`下の大きさは用紙の上での mm です。実寸（mm）で描いた 1/100 の図面なら 100、1/50 なら 50 にします（AutoCAD の DIMSCALE）。`),
  );
  if (suggestScale && suggestScale !== cur.scale) {
    const b = el('button', undefined, $t`図面の縮尺 1/${suggestScale} に合わせる`);
    b.type = 'button';
    b.addEventListener('click', () => (scale.value = String(suggestScale)));
    scaleSet.appendChild(b);
  }
  form.appendChild(scaleSet);

  // ---- 大きさ・形
  const sizeSet = el('fieldset');
  sizeSet.appendChild(el('legend', undefined, $t`寸法値・矢印・補助線（用紙上の mm）`));
  const th = numInput(cur.textHeight, 'any', '0.01');
  row(sizeSet, $t`寸法値の高さ`, th, 'mm');
  const dec = el('select');
  for (let i = 0; i <= 4; i++) {
    const o = el('option', undefined, i === 0 ? $t`整数（0）` : $t`小数点以下 ${i} 桁（${(0).toFixed(i)}）`);
    o.value = String(i);
    o.selected = i === cur.decimals;
    dec.appendChild(o);
  }
  row(sizeSet, $t`寸法値の桁`, dec);
  const arrow = el('select');
  for (const k of Object.keys(ARROW_LABELS) as ArrowKind[]) {
    const o = el('option', undefined, ARROW_LABELS[k]);
    o.value = k;
    o.selected = k === cur.arrow;
    arrow.appendChild(o);
  }
  row(sizeSet, $t`矢印の形`, arrow);
  const as = numInput(cur.arrowSize, 'any', '0.01');
  row(sizeSet, $t`矢印の大きさ`, as, 'mm');
  const gap = numInput(cur.textGap, 'any');
  row(sizeSet, $t`寸法値と寸法線の間`, gap, 'mm');
  const exo = numInput(cur.extOffset, 'any');
  row(sizeSet, $t`補助線と測る点の間`, exo, 'mm');
  const exe = numInput(cur.extBeyond, 'any');
  row(sizeSet, $t`補助線の寸法線からの出`, exe, 'mm');
  form.appendChild(sizeSet);
  form.appendChild(el('p', 'dlg-hint', $t`これから記入する寸法に使います。記入済みの寸法は変わりません。`));

  const buttons = el('div', 'dlg-buttons');
  const reset = el('button', undefined, $t`初めの値に戻す`);
  reset.type = 'button';
  reset.addEventListener('click', () => {
    const d = DEFAULT_DIM_STYLE;
    th.value = String(d.textHeight);
    dec.value = String(d.decimals);
    arrow.value = d.arrow;
    as.value = String(d.arrowSize);
    gap.value = String(d.textGap);
    exo.value = String(d.extOffset);
    exe.value = String(d.extBeyond);
  });
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const ok = el('button', 'primary', 'OK');
  ok.type = 'submit';
  ok.value = 'ok';
  buttons.append(reset, cancel, ok);
  form.appendChild(buttons);

  document.body.appendChild(dlg);
  dlg.showModal();
  ok.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const r =
        dlg.returnValue === 'ok'
          ? sanitizeDimStyle({
              scale: Number(scale.value),
              textHeight: Number(th.value),
              arrowSize: Number(as.value),
              arrow: arrow.value,
              extOffset: Number(exo.value),
              extBeyond: Number(exe.value),
              textGap: Number(gap.value),
              decimals: Number(dec.value),
            })
          : null;
      dlg.remove();
      resolve(r);
    });
  });
}
