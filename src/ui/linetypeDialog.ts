/**
 * 線種の画面。
 * - 線種ファイル（.lin）から読み込む線種を選ぶ画面（AutoCAD の「線種のロードまたは再ロード」にあたる）
 * - 線種の管理（LINETYPE・LT。AutoCAD の「線種管理」にあたる）: 読み込み・削除・線種の尺度
 */
import { key, type CadDocument, type LineTypeDef } from '../core/document.ts';
import { decodeLin, parseLin, type LinEntry, type LinFile, type LinProblem } from '../io/lin.ts';
import { el } from './dom.ts';
import { pickFile } from './files.ts';
import { $t } from '../i18n/index.ts';

/**
 * 線種のパターン（図面単位。正=線・負=空白・0=点）を、見本を描くための setLineDash の値（ピクセル）にする。
 * 1 回のくり返しが 24〜100 ピクセルに収まるように縮める。実線は null
 */
export function sampleDash(pattern: number[]): number[] | null {
  const total = pattern.reduce((s, v) => s + Math.abs(v), 0);
  if (!pattern.length || total <= 0) return null;
  const k = Math.min(100, Math.max(24, total * (96 / 25.4) * 0.5)) / total;
  const seq: number[] = [];
  let lastDash: boolean | null = null;
  for (const v of pattern) {
    const isDash = v >= 0;
    const l = isDash ? Math.max(1, v * k) : -v * k; // 点（0）は 1 ピクセル
    if (lastDash === null && !isDash) {
      seq.push(0);
      lastDash = true;
    }
    if (lastDash === isDash) seq[seq.length - 1] += l;
    else seq.push(l);
    lastDash = isDash;
  }
  if (seq.length % 2 === 1) seq.push(0);
  return seq.map((v) => Math.round(v * 10) / 10);
}

/** 線種の見本の線を描く */
export function drawSample(c: HTMLCanvasElement, pattern: number[]): void {
  const dpr = window.devicePixelRatio || 1;
  const w = 120;
  const h = 12;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  const g = c.getContext('2d');
  if (!g) return;
  g.scale(dpr, dpr);
  g.strokeStyle = getComputedStyle(c).color || '#ddd';
  g.lineWidth = 1.5;
  g.setLineDash(sampleDash(pattern) ?? []);
  g.beginPath();
  g.moveTo(2, h / 2);
  g.lineTo(w - 2, h / 2);
  g.stroke();
}

/** 図面で使っている線種の名前（大文字）。レイヤー・図形・ブロックの中の図形を見る */
export function lineTypeUsage(doc: CadDocument): Set<string> {
  const used = new Set<string>();
  for (const L of doc.layers.values()) used.add(key(L.lineType));
  for (const e of doc.entities) used.add(key(e.lineType));
  for (const b of doc.blocks.values()) for (const e of b.entities) used.add(key(e.lineType));
  return used;
}

/** 消してはいけない線種か（実線・ByLayer・ByBlock・外部参照の線種） */
export function isFixedLineType(name: string): boolean {
  const k = key(name);
  return k === 'CONTINUOUS' || k === 'BYLAYER' || k === 'BYBLOCK' || name.includes('|');
}

export function linProblemText(p: LinProblem): string {
  switch (p.kind) {
    case 'noPattern':
      return $t`${p.line} 行目: ${p.name}（線の並びの行がありません）`;
    case 'noAlign':
      return $t`${p.line} 行目: ${p.name}（行が「A,」で始まっていません）`;
    case 'badValue':
      return $t`${p.line} 行目: ${p.name}（数でない値「${p.value ?? ''}」があります）`;
    default:
      return $t`${p.line} 行目: 名前のない線種`;
  }
}

/** 線種ファイルを選んで読む。取り消したら null。線種が 1 つもなければ例外 */
export async function chooseLinFile(): Promise<{ fileName: string; lin: LinFile } | null> {
  const f = await pickFile('.lin');
  if (!f) return null;
  const lin = parseLin(decodeLin(new Uint8Array(await f.arrayBuffer())));
  if (!lin.lineTypes.length) throw new Error($t`「${f.name}」に線種の定義が見つかりません`);
  return { fileName: f.name, lin };
}

/**
 * 線種ファイルの中から、読み込む線種を選ぶ。選んだ線種（図面にある名前を選んだときは置き換える）を返す。
 * 取り消したら null
 */
export function openLinLoadDialog(doc: CadDocument, fileName: string, lin: LinFile, pending: LineTypeDef[] = []): Promise<LineTypeDef[] | null> {
  const dlg = el('dialog', 'dlg dlg-layer dlg-linload');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, $t`線種の読み込み（${fileName}）`));
  form.appendChild(el('p', 'dlg-hint', $t`読み込む線種に印を付けてください。長さは図面の単位のまま使います（acad.lin はインチ用、acadiso.lin は mm 用です）。`));

  const has = (name: string): boolean => !!doc.getLineType(name) || pending.some((p) => key(p.name) === key(name));
  const list = el('div', 'lweight-list ltype-list ltype-load-list');
  const checks = new Map<LinEntry, HTMLInputElement>();
  for (const lt of lin.lineTypes) {
    const r = el('label', 'lweight-row');
    const cb = el('input');
    cb.type = 'checkbox';
    const exists = has(lt.name);
    // 図面にある線種は、置き換えになるので初めは外しておく
    cb.checked = false;
    const c = el('canvas', 'ltype-sample');
    const name = el('span', 'ltype-name', lt.name);
    const desc = el('span', 'ltype-desc', lt.description);
    r.append(cb, c, name, desc);
    const notes: string[] = [];
    if (exists) notes.push($t`図面にあり（選ぶと置き換え）`);
    if (lt.skipped) notes.push($t`文字・図形は省略`);
    if (notes.length) r.appendChild(el('span', 'ltype-note', notes.join(' / ')));
    r.title = [lt.name, lt.description, ...notes].filter(Boolean).join('  ');
    checks.set(lt, cb);
    list.appendChild(r);
    queueMicrotask(() => drawSample(c, lt.pattern));
  }
  form.appendChild(list);

  const tools = el('div', 'dlg-row');
  const all = el('button', undefined, $t`すべて選ぶ`);
  all.type = 'button';
  all.addEventListener('click', () => {
    for (const cb of checks.values()) cb.checked = true;
  });
  const none = el('button', undefined, $t`すべて外す`);
  none.type = 'button';
  none.addEventListener('click', () => {
    for (const cb of checks.values()) cb.checked = false;
  });
  tools.append(all, none, el('span', 'dlg-muted', $t`${lin.lineTypes.length} 個の線種`));
  form.appendChild(tools);

  if (lin.problems.length) {
    const det = el('details', 'dlg-hint warn');
    det.appendChild(el('summary', undefined, $t`読めなかった定義が ${lin.problems.length} 個あります`));
    for (const p of lin.problems.slice(0, 50)) det.appendChild(el('div', undefined, linProblemText(p)));
    form.appendChild(det);
  }

  const err = el('p', 'dlg-error');
  form.appendChild(err);
  const buttons = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const ok = el('button', 'primary', $t`読み込む`);
  ok.type = 'submit';
  ok.value = 'ok';
  buttons.append(cancel, ok);
  form.appendChild(buttons);

  let result: LineTypeDef[] = [];
  form.addEventListener('submit', (e) => {
    result = [...checks].filter(([, cb]) => cb.checked).map(([lt]) => ({ name: lt.name, description: lt.description, pattern: [...lt.pattern] }));
    if (!result.length) {
      e.preventDefault();
      err.textContent = $t`読み込む線種に印を付けてください`;
    }
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(dlg.returnValue === 'ok' && result.length ? result : null);
    });
  });
}

export interface LinetypeManagerResult {
  /** 図面に読み込む（同じ名前があれば置き換える）線種 */
  load: LineTypeDef[];
  /** 図面から消す線種の名前 */
  remove: string[];
  /** 線種の尺度（LTSCALE） */
  ltScale: number;
}

/** 線種の管理（LINETYPE・LT）。変えなかったら null */
export function openLinetypeManager(doc: CadDocument, onError: (msg: string) => void): Promise<LinetypeManagerResult | null> {
  const dlg = el('dialog', 'dlg dlg-layer');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, $t`線種の管理`));

  const used = lineTypeUsage(doc);
  const load = new Map<string, LineTypeDef>(); // 大文字の名前 → 読み込む定義
  const remove = new Set<string>(); // 大文字の名前
  let selected: string | null = null;

  const list = el('div', 'lweight-list ltype-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', $t`線種`);
  list.tabIndex = 0;
  const del = el('button', undefined, $t`削除`);
  del.type = 'button';
  const info = el('p', 'dlg-hint');

  /** 今の一覧（図面の線種に、読み込む予定を足し、消す予定を引いたもの） */
  const current = (): LineTypeDef[] => {
    const m = new Map<string, LineTypeDef>();
    for (const lt of doc.lineTypes.values()) if (!remove.has(key(lt.name))) m.set(key(lt.name), lt);
    for (const [k, lt] of load) m.set(k, lt);
    return [...m.values()];
  };
  const canDelete = (name: string): boolean => !isFixedLineType(name) && !used.has(key(name));
  const render = (): void => {
    list.replaceChildren();
    const items = current();
    if (selected && !items.some((lt) => key(lt.name) === selected)) selected = null;
    for (const lt of items) {
      const k = key(lt.name);
      const r = el('div', 'lweight-row');
      r.setAttribute('role', 'option');
      r.classList.toggle('on', k === selected);
      r.setAttribute('aria-selected', String(k === selected));
      const c = el('canvas', 'ltype-sample');
      r.append(c, el('span', 'ltype-name', lt.name), el('span', 'ltype-desc', lt.description));
      const notes: string[] = [];
      if (load.has(k)) notes.push(doc.getLineType(lt.name) ? $t`置き換え` : $t`読み込み`);
      if (used.has(k)) notes.push($t`使用中`);
      if (notes.length) r.appendChild(el('span', 'ltype-note', notes.join(' / ')));
      r.addEventListener('click', () => {
        selected = k;
        render();
      });
      list.appendChild(r);
      queueMicrotask(() => drawSample(c, lt.pattern));
    }
    del.disabled = !selected || !canDelete(selected);
    info.textContent = !selected
      ? $t`線種を選ぶと、使っていない線種は削除できます。`
      : isFixedLineType(selected)
        ? $t`この線種は削除できません。`
        : used.has(selected)
          ? $t`この線種はレイヤーか図形で使っているので、削除できません。`
          : $t`この線種は使っていないので、削除できます。`;
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = current().map((lt) => key(lt.name));
    const i = selected ? items.indexOf(selected) : -1;
    selected = items[Math.min(items.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))] ?? null;
    render();
  });
  del.addEventListener('click', () => {
    if (!selected || !canDelete(selected)) return;
    if (load.has(selected) && !doc.getLineType(selected)) load.delete(selected);
    else {
      load.delete(selected);
      remove.add(selected);
    }
    selected = null;
    render();
  });
  const fromFile = el('button', undefined, $t`ファイルから読み込む…`);
  fromFile.type = 'button';
  fromFile.addEventListener('click', () => {
    void (async () => {
      try {
        const f = await chooseLinFile();
        if (!f) return;
        const chosen = await openLinLoadDialog(doc, f.fileName, f.lin, [...load.values()]);
        if (!chosen) return;
        for (const lt of chosen) {
          remove.delete(key(lt.name));
          load.set(key(lt.name), lt);
        }
        selected = key(chosen[0].name);
        render();
      } catch (e) {
        onError(e instanceof Error ? e.message : String(e));
      }
    })();
  });
  form.appendChild(list);
  const tools = el('div', 'dlg-row');
  tools.append(fromFile, del);
  form.appendChild(tools);
  form.appendChild(info);

  // 線種の尺度（LTSCALE）
  const scaleRow = el('div', 'dlg-row');
  const scale = el('input');
  scale.className = 'num';
  scale.style.width = '90px';
  scale.value = String(doc.header.ltScale);
  scaleRow.append(el('span', 'layer-dlg-label', $t`線種の尺度`), scale);
  form.appendChild(scaleRow);
  form.appendChild(el('p', 'dlg-hint', $t`図面全体の破線・一点鎖線の間隔の倍率（LTSCALE）。1/100 の図面では 100 前後にします。`));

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

  let result: LinetypeManagerResult | null = null;
  form.addEventListener('submit', (e) => {
    const s = Number(scale.value.normalize('NFKC').trim());
    if (!(s > 0) || !Number.isFinite(s)) {
      e.preventDefault();
      err.textContent = $t`線種の尺度は 0 より大きい数を入れてください`;
      return;
    }
    const removeNames = [...remove].map((k) => doc.getLineType(k)?.name ?? k);
    result = { load: [...load.values()], remove: removeNames, ltScale: s };
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  render();
  list.focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      dlg.remove();
      const r = result;
      const changed = !!r && (r.load.length > 0 || r.remove.length > 0 || r.ltScale !== doc.header.ltScale);
      resolve(dlg.returnValue === 'ok' && changed ? r : null);
    });
  });
}
