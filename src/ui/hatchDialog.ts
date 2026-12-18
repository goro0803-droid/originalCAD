/**
 * ハッチングの設定画面（模様・尺度・角度、ユーザー定義の間隔）。見本つき。
 * 設定は localStorage に覚えておく。
 */
import { hatchSegments } from '../core/hatch.ts';
import type { HatchEntity } from '../core/entities.ts';
import { editHatch, HATCH_PATTERNS, isKnownPattern, patternLinesOf, sanitizeHatch, type HatchSettings } from '../core/hatchmake.ts';
import { el } from './dom.ts';
import { $t } from '../i18n/index.ts';

const STORE_KEY = 'originalCAD.hatch';

export function loadHatch(scaleDefault: number): HatchSettings {
  try {
    const s = localStorage.getItem(STORE_KEY);
    return sanitizeHatch(s ? JSON.parse(s) : {}, scaleDefault);
  } catch {
    return sanitizeHatch({}, scaleDefault);
  }
}

export function saveHatch(h: HatchSettings): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(h));
  } catch {
    // 覚えておけなくても、今の画面では使える
  }
}

/** 見本（用紙上 30 mm 角くらいの範囲に模様を描く） */
function drawSample(cv: HTMLCanvasElement, h: HatchSettings, current?: HatchEntity): void {
  const g = cv.getContext('2d');
  if (!g) return;
  const W = cv.width;
  const H = cv.height;
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  g.fillStyle = dark ? '#1e2126' : '#ffffff';
  g.fillRect(0, 0, W, H);
  g.strokeStyle = g.fillStyle = dark ? '#e8e8e8' : '#222222';
  // ユーザー定義は図面の単位のままなので、間隔の 8 本分くらいを見せる
  const size = h.pattern === 'USER' ? h.spacing * 8 : 30 * h.scale;
  const k = W / size;
  const sq = [
    { x: 0, y: 0 },
    { x: size, y: 0 },
    { x: size, y: size },
    { x: 0, y: size },
  ];
  if (h.pattern === 'SOLID') {
    g.fillRect(8, 8, W - 16, H - 16);
    return;
  }
  // 一覧にない模様（読み込んだ図面の模様）は、その図形の模様の線で見せる
  const lines = !isKnownPattern(h.pattern) && current ? editHatch(current, h).patternLines : patternLinesOf(h);
  const segs = hatchSegments([sq], lines, 20000);
  g.lineWidth = 1;
  g.beginPath();
  for (const [a, b] of segs ?? []) {
    g.moveTo(a.x * k, H - a.y * k);
    g.lineTo(b.x * k, H - b.y * k);
  }
  g.stroke();
}

export interface HatchDialogOptions {
  /** 画面の見出し */
  title?: string;
  /** 編集するハッチング（一覧にない模様の見本に使う）。あれば編集の画面になる */
  editing?: HatchEntity;
}

/** 設定画面を開き、決めた設定を返す（キャンセルは null） */
export function openHatchDialog(cur: HatchSettings, dimScale: number, opts: HatchDialogOptions = {}): Promise<HatchSettings | null> {
  const unknown = !isKnownPattern(cur.pattern) ? cur.pattern : null;
  const dlg = el('dialog', 'dlg');
  dlg.setAttribute('aria-labelledby', 'hatch-dlg-title');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  const title = el('h2', undefined, opts.title ?? $t`ハッチング`);
  title.id = 'hatch-dlg-title';
  form.appendChild(title);

  const row = (parent: HTMLElement, label: string, control: HTMLElement, unit = ''): HTMLElement => {
    const r = el('label', 'dlg-row');
    const name = el('span', undefined, label);
    name.style.minWidth = '7em';
    r.append(name, control);
    if (unit) r.appendChild(el('span', 'dlg-muted', unit));
    parent.appendChild(r);
    return r;
  };
  const numInput = (v: number): HTMLInputElement => {
    const i = el('input');
    i.type = 'number';
    i.step = 'any';
    i.value = String(v);
    i.style.width = '7em';
    return i;
  };

  const set = el('fieldset');
  set.appendChild(el('legend', undefined, $t`模様`));
  const wrap = el('div');
  wrap.style.display = 'flex';
  wrap.style.gap = '16px';
  const left = el('div');
  const cv = el('canvas');
  cv.width = 120;
  cv.height = 120;
  cv.style.border = '1px solid var(--border)';
  cv.style.flex = 'none';
  wrap.append(left, cv);
  set.appendChild(wrap);

  const pat = el('select');
  if (unknown) {
    const o = el('option', undefined, $t`${unknown}（今の模様）`);
    o.value = unknown;
    o.selected = true;
    pat.appendChild(o);
  }
  for (const p of HATCH_PATTERNS) {
    const o = el('option', undefined, p.label);
    o.value = p.name;
    o.selected = p.name === cur.pattern;
    pat.appendChild(o);
  }
  row(left, $t`模様`, pat);
  const scale = numInput(cur.scale);
  const scaleRow = row(left, $t`尺度`, scale, $t`倍`);
  const angle = numInput(cur.angle);
  const angleRow = row(left, $t`角度`, angle, $t`度`);
  const spacing = numInput(cur.spacing);
  const spacingRow = row(left, $t`線の間隔`, spacing, $t`（図面の単位）`);
  const crossLabel = el('label', 'dlg-check');
  const cross = el('input');
  cross.type = 'checkbox';
  cross.checked = cur.cross;
  crossLabel.append(cross, el('span', undefined, $t`直交する線も引く（格子）`));
  left.appendChild(crossLabel);
  const hint = el('p', 'dlg-hint');
  left.appendChild(hint);
  if (dimScale !== 1) {
    const b = el('button', undefined, $t`尺度を寸法の全体の尺度（${dimScale}）に合わせる`);
    b.type = 'button';
    b.addEventListener('click', () => {
      scale.value = String(dimScale);
      update();
    });
    left.appendChild(b);
  }
  form.appendChild(set);
  if (opts.editing) form.appendChild(el('p', 'dlg-hint', $t`OK で、選んだハッチングの模様・尺度・角度を変えます（境界はそのままです）。`));
  else form.appendChild(
    el('p', 'dlg-hint', $t`OK のあと、ハッチングする領域の内側の点をクリックします（O を入れると、閉じた図形を選ぶ方法になります）。Enter で確定します。`),
  );

  const read = (): HatchSettings => {
    const s = sanitizeHatch(
      { pattern: pat.value, scale: Number(scale.value), angle: Number(angle.value), spacing: Number(spacing.value), cross: cross.checked },
      cur.scale,
    );
    // 一覧にない今の模様は、名前を残す
    return unknown && pat.value === unknown ? { ...s, pattern: unknown } : s;
  };
  const update = (): void => {
    const h = read();
    const user = h.pattern === 'USER';
    const solid = h.pattern === 'SOLID';
    const show = (e: HTMLElement, on: boolean): void => {
      e.style.display = on ? '' : 'none';
    };
    show(scaleRow, !user && !solid);
    show(angleRow, !solid);
    show(spacingRow, user);
    show(crossLabel, user);
    hint.textContent = solid
      ? ''
      : user
        ? $t`線の間隔は、図面の単位（実寸）で指定します。`
        : $t`模様の大きさは用紙上の mm です。実寸で描いた 1/100 の図面なら、尺度を 100 にします。`;
    drawSample(cv, h, opts.editing);
  };
  for (const c of [pat, scale, angle, spacing, cross]) {
    c.addEventListener('input', update);
    c.addEventListener('change', update);
  }
  update();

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
  ok.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const r = dlg.returnValue === 'ok' ? read() : null;
      dlg.remove();
      resolve(r);
    });
  });
}
