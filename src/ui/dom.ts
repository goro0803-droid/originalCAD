/** 画面の部品を作る小さな道具 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** ラジオボタンと説明の組 */
export function radio(name: string, value: string, label: string, checked: boolean): { label: HTMLLabelElement; input: HTMLInputElement } {
  const l = el('label', 'dlg-check');
  const input = el('input');
  input.type = 'radio';
  input.name = name;
  input.value = value;
  input.checked = checked;
  l.append(input, el('span', undefined, label));
  return { label: l, input };
}

export const fmtNum = (v: number, digits = 0): string =>
  v.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });
