/**
 * 印刷・PDF・SVG 出力の画面。
 * 用紙・向き・印刷する範囲・尺度・色・線の太さ（または印刷スタイル表 CTB・STB）を選び、右側の下見で仕上がりを確かめてから、印刷か PDF 保存を選ぶ。
 */
import type { BBox } from '../core/bbox.ts';
import { STANDARD_SCALES } from '../io/jww/common.ts';
import {
  jwwPaperFrame,
  layoutPlot,
  paperDef,
  plotAreaBox,
  plotFrame,
  PRINT_PAPERS,
  scaleLabel,
  type GlyphMetrics,
  type PlotArea,
  type PlotSettings,
  type RecordedDrawing,
} from '../plot/plot.ts';
import {
  describePen,
  findStyle,
  forgetTable,
  isStb,
  newCtb,
  newStb,
  loadStoredTables,
  penOf,
  readPlotStyleTable,
  rememberTable,
  setSelectedTable,
  styleOf,
  type PlotStyleTable,
} from '../plot/ctb.ts';
import { plotToSvg } from '../plot/svg.ts';
import { ACI_NAMES } from '../core/aci.ts';
import { el, fmtNum, radio } from './dom.ts';
import { openFileDialog } from './files.ts';
import { openPlotStyleEditor } from './plotStyleDialog.ts';
import { $t } from '../i18n/index.ts';

export type PrintAction = 'print' | 'pdf' | 'svg' | 'hpgl' | 'pickWindow';

export interface PrintChoice {
  action: PrintAction;
  settings: PlotSettings;
  /** アプリ版で、印刷画面を出さずに送るプリンター（なければ Windows の印刷画面を出す） */
  printer?: string;
  /** 部数（printer があるとき） */
  copies?: number;
}

/** アプリ版のプリンターの一覧（desktop.ts の listPrinters の結果） */
export interface PrinterList {
  defaultName: string | null;
  printers: { name: string; papers: [number, number][] }[];
}

export interface PrintDialogOptions {
  /** 最初に強調するボタン（「印刷」「PDF」「SVG」のどれから開いたか） */
  primary: 'print' | 'pdf' | 'svg' | 'hpgl';
  /** 今の画面に見えている範囲 */
  viewBox: BBox | null;
  /** 下見の文字の寸法 */
  metrics: GlyphMetrics;
  /** アプリ版だけ: プリンターの一覧（読み込み中は Promise。読めなければ null） */
  printers?: Promise<PrinterList | null> | null;
}

/** 前に選んだプリンター（'' は Windows の印刷画面で選ぶ） */
const PRINTER_KEY = 'originalcad.printer';
const loadPrinter = (): string | null => {
  try {
    return localStorage.getItem(PRINTER_KEY);
  } catch {
    return null;
  }
};
const savePrinter = (name: string): void => {
  try {
    localStorage.setItem(PRINTER_KEY, name);
  } catch {
    // 覚えられなくても印刷はできる
  }
};

/** プリンターがその大きさの用紙を持っているか（向きは問わない。2 mm まで違ってよい）。分からないときは true */
export function printerHasPaper(papers: [number, number][], w: number, h: number): boolean {
  if (papers.length === 0) return true;
  const a = Math.min(w, h);
  const b = Math.max(w, h);
  return papers.some(([pw, ph]) => Math.abs(Math.min(pw, ph) - a) <= 2 && Math.abs(Math.max(pw, ph) - b) <= 2);
}

const LINE_WIDTHS = [0.09, 0.13, 0.18, 0.25, 0.35, 0.5];

export function openPrintDialog(rec: RecordedDrawing, initial: PlotSettings, o: PrintDialogOptions): Promise<PrintChoice | null> {
  const s: PlotSettings = { ...initial, view: o.viewBox ?? initial.view };
  const srcFrame = jwwPaperFrame(rec.doc);
  const hasJww = srcFrame !== null;

  const dlg = el('dialog', 'dlg dlg-print');
  dlg.setAttribute('aria-labelledby', 'print-dlg-title');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  const title = el('h2', undefined, $t`印刷・ファイルへの出力`);
  title.id = 'print-dlg-title';
  form.appendChild(title);

  const body = el('div', 'print-body');
  const left = el('div', 'print-settings');
  const right = el('div', 'print-side');
  body.append(left, right);
  form.appendChild(body);

  // ---- プリンター（アプリ版だけ）。選んだ用紙を指定して、Windows の印刷画面を出さずに印刷する
  let printerList: PrinterList | null = null;
  let printerSel: HTMLSelectElement | null = null;
  let copiesInput: HTMLInputElement | null = null;
  if (o.printers) {
    const printerSet = el('fieldset');
    printerSet.appendChild(el('legend', undefined, $t`プリンター`));
    const row = el('div', 'dlg-row printer-row');
    const sel = el('select');
    sel.setAttribute('aria-label', $t`プリンター`);
    const loading = el('option', undefined, $t`プリンターを調べています…`);
    loading.value = '';
    sel.appendChild(loading);
    const copies = el('input');
    copies.type = 'number';
    copies.min = '1';
    copies.max = '99';
    copies.step = '1';
    copies.value = '1';
    copies.className = 'num';
    copies.setAttribute('aria-label', $t`部数`);
    const copiesLabel = el('label', undefined, $t`部数 `);
    copiesLabel.appendChild(copies);
    row.append(sel, copiesLabel);
    printerSet.appendChild(row);
    left.appendChild(printerSet);
    printerSel = sel;
    copiesInput = copies;
    void o.printers.then((list) => {
      printerList = list;
      const names = list?.printers.map((p) => p.name) ?? [];
      const saved = loadPrinter();
      const want = saved !== null && (saved === '' || names.includes(saved)) ? saved : (list?.defaultName && names.includes(list.defaultName) ? list.defaultName : (names[0] ?? ''));
      sel.replaceChildren();
      for (const n of names) {
        const opt = el('option', undefined, n === list?.defaultName ? $t`${n}（既定）` : n);
        opt.value = n;
        sel.appendChild(opt);
      }
      const viaDialog = el('option', undefined, $t`Windows の印刷画面で選ぶ…`);
      viaDialog.value = '';
      sel.appendChild(viaDialog);
      sel.value = want;
      update();
    });
  }
  const chosenPrinter = (): string => printerSel?.value ?? '';

  // ---- 用紙
  const paperSet = el('fieldset');
  paperSet.appendChild(el('legend', undefined, $t`用紙`));
  const paperRow = el('div', 'dlg-row');
  const paperSel = el('select');
  paperSel.setAttribute('aria-label', $t`用紙の大きさ`);
  for (const p of PRINT_PAPERS) {
    const opt = el('option', undefined, $t`${p.label}（${fmtNum(p.w)} × ${fmtNum(p.h)} mm）`);
    opt.value = p.id;
    opt.selected = p.id === s.paper;
    paperSel.appendChild(opt);
  }
  const land = radio('orient', 'land', $t`横`, s.landscape);
  const port = radio('orient', 'port', $t`縦`, !s.landscape);
  paperRow.append(paperSel, land.label, port.label);
  paperSet.appendChild(paperRow);
  left.appendChild(paperSet);

  // ---- 印刷する範囲
  const areaSet = el('fieldset');
  areaSet.appendChild(el('legend', undefined, $t`印刷する範囲`));
  const areas: { value: PlotArea; label: string }[] = [
    { value: 'extents', label: $t`図面全体` },
    { value: 'view', label: $t`今の画面に見えている範囲` },
    { value: 'window', label: $t`窓で指定` },
  ];
  if (hasJww) areas.push({ value: 'paper', label: srcFrame.source === 'pdf' ? $t`PDF の用紙枠` : srcFrame.source === 'svg' ? $t`SVG の用紙枠` : srcFrame.source === 'hpgl' ? $t`HPGL の用紙枠` : $t`JWW の用紙枠` });
  if (rec.layout) areas.unshift({ value: 'layout', label: $t`レイアウトの用紙（${rec.layout.name}）` });
  const areaRadios: HTMLInputElement[] = [];
  for (const a of areas) {
    const r = radio('area', a.value, a.label, s.area === a.value);
    areaRadios.push(r.input);
    if (a.value === 'window') {
      const row = el('div', 'dlg-row');
      const pick = el('button', 'small', $t`範囲を指定…`);
      pick.type = 'submit';
      pick.value = 'pickWindow';
      row.append(r.label, pick);
      areaSet.appendChild(row);
    } else areaSet.appendChild(r.label);
  }
  left.appendChild(areaSet);

  // ---- 尺度
  const scaleSet = el('fieldset');
  scaleSet.appendChild(el('legend', undefined, $t`尺度`));
  const fit = radio('scale', 'fit', $t`用紙に合わせる`, s.scale === 'fit');
  const marginInput = el('input');
  marginInput.type = 'number';
  marginInput.min = '0';
  marginInput.max = '100';
  marginInput.step = '1';
  marginInput.value = String(s.margin);
  marginInput.className = 'num';
  marginInput.setAttribute('aria-label', $t`余白（mm）`);
  const fitRow = el('div', 'dlg-row');
  fitRow.append(fit.label, el('span', 'dlg-muted', $t`余白`), marginInput, el('span', 'dlg-muted', 'mm'));
  const fixed = radio('scale', 'fixed', $t`縮尺 1/`, s.scale !== 'fit');
  const scaleInput = el('input');
  scaleInput.type = 'number';
  scaleInput.min = '0.001';
  scaleInput.step = 'any';
  scaleInput.className = 'num';
  scaleInput.setAttribute('aria-label', $t`縮尺の分母`);
  scaleInput.setAttribute('list', 'print-scales');
  const scaleList = el('datalist');
  scaleList.id = 'print-scales';
  for (const v of STANDARD_SCALES) {
    const opt = el('option');
    opt.value = String(v);
    scaleList.appendChild(opt);
  }
  scaleInput.value = String(s.scale === 'fit' ? 100 : s.scale);
  const fixedRow = el('div', 'dlg-row');
  fixedRow.append(fixed.label, scaleInput, scaleList);
  scaleSet.append(fitRow, fixedRow);
  left.appendChild(scaleSet);

  // ---- 色・線
  const styleSet = el('fieldset');
  styleSet.appendChild(el('legend', undefined, $t`色・線`));
  const mono = radio('color', 'mono', $t`白黒`, s.mono);
  const color = radio('color', 'color', $t`カラー`, !s.mono);
  const lwSel = el('select');
  lwSel.setAttribute('aria-label', $t`既定の線の太さ`);
  for (const w of LINE_WIDTHS) {
    const opt = el('option', undefined, `${w} mm`);
    opt.value = String(w);
    opt.selected = Math.abs(w - s.lineWidth) < 1e-9;
    lwSel.appendChild(opt);
  }
  const styleRow = el('div', 'dlg-row');
  styleRow.append(mono.label, color.label, el('span', 'dlg-muted', $t`既定の線の太さ`), lwSel);
  styleSet.appendChild(styleRow);

  // 図形の線の太さ（AutoCAD の線の太さの属性）
  const objLw = el('label', 'dlg-check');
  const objLwBox = el('input');
  objLwBox.type = 'checkbox';
  objLwBox.checked = s.objectLineweights !== false;
  objLw.append(objLwBox, el('span', undefined, $t`図形の線の太さで印刷する`));
  const lwItems = [...rec.dl.strokes.values(), ...rec.dl.fills.values(), ...rec.dl.points];
  const usedLw = [...new Set(lwItems.map((g) => g.lw).filter((w) => w >= 0))].sort((a, b) => a - b);
  styleSet.appendChild(objLw);
  styleSet.appendChild(
    el(
      'p',
      'dlg-hint',
      (usedLw.length
        ? $t`この図面の線の太さ: ${usedLw.map((w) => (w / 100).toFixed(2)).join($t`・`)} mm。`
        : $t`この図面には、線の太さを指定した図形がありません。`) +
        $t`線の太さが「既定」の図形と、チェックを外したときは、既定の線の太さで印刷します。幅のあるポリライン（壁など）は、その幅で印刷します。`,
    ),
  );

  // 印刷スタイル表（CTB・STB）
  let tables = loadStoredTables();
  const ctbRow = el('div', 'dlg-row');
  const ctbSel = el('select');
  ctbSel.setAttribute('aria-label', $t`印刷スタイル表（CTB・STB）`);
  const ctbLoad = el('button', 'small', $t`CTB・STB を読み込む…`);
  ctbLoad.type = 'button';
  const ctbForget = el('button', 'small', $t`一覧から外す`);
  ctbForget.type = 'button';
  ctbRow.append(el('span', undefined, $t`印刷スタイル`), ctbSel);
  const ctbNew = el('button', 'small', $t`新規作成…`);
  ctbNew.type = 'button';
  ctbNew.title = $t`印刷スタイル表をこの場で作ります（色従属の図面は CTB、名前の印刷スタイルの図面は STB）`;
  const ctbEdit = el('button', 'small', $t`編集…`);
  ctbEdit.type = 'button';
  ctbEdit.title = $t`選んでいる印刷スタイル表の色・濃さ・線の太さを変えます`;
  const ctbRow2 = el('div', 'dlg-row');
  ctbRow2.append(ctbNew, ctbEdit, ctbLoad, ctbForget);
  const ctbMsg = el('p', 'dlg-hint');
  const ctbInfo = el('ul', 'ctb-info');
  styleSet.append(ctbRow, ctbRow2, ctbMsg, ctbInfo);
  left.appendChild(styleSet);

  const fillCtb = (selected: string | null): void => {
    ctbSel.replaceChildren();
    const none = el('option', undefined, $t`なし（白黒・カラーで指定）`);
    none.value = '';
    ctbSel.appendChild(none);
    for (const t of tables) {
      const opt = el('option', undefined, t.name);
      opt.value = t.name;
      ctbSel.appendChild(opt);
    }
    ctbSel.value = selected && tables.some((t) => t.name === selected) ? selected : '';
  };
  // 画面を開いたときの CTB が一覧から消えていても（別の窓で外したなど）、今回は選べるようにしておく
  if (s.ctb && !tables.some((t) => t.name === s.ctb!.name)) tables = [...tables, s.ctb];
  fillCtb(s.ctb?.name ?? null);
  const currentCtb = (): PlotStyleTable | null => tables.find((t) => t.name === ctbSel.value) ?? null;

  // 図面で使っている色番号・印刷スタイル名（当てはめを一覧で見せる）
  const items = [...rec.dl.strokes.values(), ...rec.dl.fills.values(), ...rec.dl.texts, ...rec.dl.points];
  const usedAci = [...new Set(items.map((g) => g.aci))].sort((a, b) => a - b);
  const usedStyles = [...new Map(items.map((g) => [g.ps.toUpperCase(), g.ps])).values()].sort((a, b) => a.localeCompare(b, 'ja'));
  const named = rec.doc.header.namedPlotStyles === true;

  const showCtb = (): void => {
    const t = currentCtb();
    mono.input.disabled = color.input.disabled = t !== null;
    ctbForget.disabled = ctbEdit.disabled = t === null;
    ctbInfo.replaceChildren();
    if (!t) {
      ctbMsg.textContent = named ? $t`この図面は、名前の印刷スタイル（STB）を使う図面です。` : '';
      ctbMsg.classList.remove('warn');
      return;
    }
    const stb = isStb(t);
    const kind = stb ? 'STB' : 'CTB';
    // AutoCAD では、色従属の図面には CTB、名前の印刷スタイルの図面には STB しか使えない
    // 色従属の図面でも、レイヤーの設定で印刷スタイル名を付けたときは、その名前で印刷する
    const mismatch = stb
      ? named || usedStyles.some((n) => n.toUpperCase() !== 'NORMAL')
        ? ''
        : $t`この図面は色従属（CTB 用）の図面なので、印刷スタイル名が付いていません。すべて「Normal」で印刷します。`
      : named
        ? $t`この図面は名前の印刷スタイル（STB 用）の図面ですが、CTB で色ごとに印刷します。`
        : '';
    ctbMsg.textContent =
      (t.description ? `${t.description}。` : '') +
      $t`色・濃さ・線の太さは ${kind} に従います（白黒・カラーの選択は使いません）。${kind} で線の太さが「オブジェクト」のものは、図形の線の太さ（なければ既定の線の太さ）で印刷します。` +
      mismatch;
    ctbMsg.classList.toggle('warn', mismatch !== '');
    const MAX = 12;
    if (stb) {
      for (const ps of usedStyles.slice(0, MAX)) {
        const li = el('li');
        const found = findStyle(t, ps);
        li.textContent = found
          ? `${found.localName !== found.name ? $t`${found.name}（${found.localName}）` : found.name} → ${describePen(found.pen)}`
          : $t`${ps}（この STB にないので Normal）→ ${describePen(styleOf(t, ps))}`;
        ctbInfo.appendChild(li);
      }
      if (usedStyles.length > MAX) ctbInfo.appendChild(el('li', 'dlg-muted', $t`ほか ${usedStyles.length - MAX} 個`));
      return;
    }
    for (const aci of usedAci.slice(0, MAX)) {
      const li = el('li');
      li.textContent = $t`色 ${aci}${ACI_NAMES[aci] ? $t`（${ACI_NAMES[aci]}）` : ''} → ${describePen(penOf(t, aci))}`;
      ctbInfo.appendChild(li);
    }
    if (usedAci.length > MAX) ctbInfo.appendChild(el('li', 'dlg-muted', $t`ほか ${usedAci.length - MAX} 色`));
  };

  ctbLoad.addEventListener('click', async () => {
    try {
      const file = await openFileDialog('.ctb,.stb');
      if (!file) return;
      const t = await readPlotStyleTable(file.bytes, file.name);
      tables = rememberTable(t);
      fillCtb(t.name);
      update();
    } catch (err) {
      ctbMsg.textContent = (err as Error).message;
      ctbInfo.replaceChildren();
    }
  });
  /** 作った・直した表を覚えて、選ぶ */
  const editTable = async (src: PlotStyleTable, title: string): Promise<void> => {
    const t = await openPlotStyleEditor(src, {
      title,
      usedAci,
      usedStyles: usedStyles.filter((n) => n.toUpperCase() !== 'NORMAL'),
      otherNames: tables.map((x) => x.name).filter((n) => n !== src.name),
    });
    if (!t) return;
    tables = rememberTable(t);
    fillCtb(t.name);
    update();
  };
  ctbNew.addEventListener('click', () => {
    const kind = named ? 'stb' : 'ctb';
    let name = '';
    for (let k = 1; !name || tables.some((x) => x.name.toLowerCase() === name.toLowerCase()); k++) name = $t`新しい印刷スタイル${k > 1 ? k : ''}.${kind}`;
    void editTable(kind === 'stb' ? newStb(name) : newCtb(name, 'monochrome'), $t`印刷スタイルの作成（${kind === 'stb' ? $t`STB・名前の印刷スタイル` : $t`CTB・色ごと`}）`);
  });
  ctbEdit.addEventListener('click', () => {
    const t = currentCtb();
    if (t) void editTable(t, $t`印刷スタイルの編集（${t.name}）`);
  });
  ctbForget.addEventListener('click', () => {
    const t = currentCtb();
    if (!t) return;
    tables = forgetTable(t.name);
    fillCtb(null);
    update();
  });

  // ---- 下見
  const preview = el('div', 'print-preview');
  const note = el('p', 'dlg-note');
  // Windows の印刷画面は、用紙サイズが初めプリンターの既定（A4 など）になっていて、違う用紙だと縮小して印刷される
  const paperHint = el('p', 'dlg-hint');
  right.append(preview, note, paperHint);

  // ---- ボタン
  const buttons = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const pdfBtn = el('button', o.primary === 'pdf' ? 'primary' : undefined, $t`PDF で保存…`);
  pdfBtn.type = 'submit';
  pdfBtn.value = 'pdf';
  const svgBtn = el('button', o.primary === 'svg' ? 'primary' : undefined, $t`SVG で保存…`);
  svgBtn.type = 'submit';
  svgBtn.value = 'svg';
  svgBtn.title = $t`線と文字のまま（ベクター）の画像。Web やイラストのソフトで使えます`;
  const printBtn = el('button', o.primary === 'print' ? 'primary' : undefined, $t`印刷…`);
  printBtn.type = 'submit';
  printBtn.value = 'print';
  const hpglBtn = el('button', o.primary === 'hpgl' ? 'primary' : undefined, $t`HPGL で保存…`);
  hpglBtn.type = 'submit';
  hpglBtn.value = 'hpgl';
  hpglBtn.title = $t`プロッター（大判の印刷機）用のファイル（.plt）`;
  buttons.append(cancel, hpglBtn, svgBtn, pdfBtn, printBtn);
  form.appendChild(buttons);

  // ---- 設定を読み取って下見を作り直す
  const read = (): void => {
    s.paper = paperSel.value;
    s.landscape = land.input.checked;
    s.area = (areaRadios.find((r) => r.checked)?.value ?? 'extents') as PlotArea;
    const margin = Number(marginInput.value);
    s.margin = Number.isFinite(margin) && margin >= 0 ? margin : 10;
    const n = Number(scaleInput.value);
    s.scale = fit.input.checked || !(n > 0) ? 'fit' : n;
    s.mono = mono.input.checked;
    s.lineWidth = Number(lwSel.value) || 0.18;
    s.objectLineweights = objLwBox.checked;
    s.ctb = currentCtb();
  };

  let pending = false;
  const update = (): void => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      read();
      showCtb();
      const page = layoutPlot(rec, s, o.metrics);
      const f = plotFrame(rec, s);
      const area = plotAreaBox(rec, s);
      const ok = page !== null && f !== null && area !== null;
      pdfBtn.disabled = svgBtn.disabled = hpglBtn.disabled = printBtn.disabled = !ok;
      if (!ok) {
        preview.replaceChildren(el('p', 'dlg-muted', s.area === 'window' ? $t`「範囲を指定…」で印刷する範囲を指定してください。` : $t`印刷する図形がありません。`));
        note.textContent = '';
        note.classList.remove('warn');
        paperHint.textContent = '';
        paperHint.classList.remove('warn');
        return;
      }
      preview.innerHTML = plotToSvg(page, { sheet: true });
      const svg = preview.querySelector('svg');
      if (svg) {
        svg.removeAttribute('width');
        svg.removeAttribute('height');
      }
      const pd = paperDef(s.paper);
      const w = (area.maxX - area.minX) * f.k;
      const h = (area.maxY - area.minY) * f.k;
      const over = w > f.width + 1e-6 || h > f.height + 1e-6;
      note.textContent =
        $t`${pd.label} ${s.landscape ? $t`横` : $t`縦`}（${fmtNum(f.width)} × ${fmtNum(f.height)} mm）・` +
        `${s.scale === 'fit' ? $t`用紙に合わせた縮尺 ` : $t`縮尺 `}${scaleLabel(f.k)}` +
        (over ? $t`。範囲が用紙からはみ出します（はみ出した部分は印刷されません）` : '');
      note.classList.toggle('warn', over);
      const printer = chosenPrinter();
      const info = printerList?.printers.find((p) => p.name === printer);
      const lacks = info !== undefined && !printerHasPaper(info.papers, page.width, page.height);
      printBtn.textContent = printer ? $t`印刷` : $t`印刷…`;
      paperHint.classList.toggle('warn', lacks);
      paperHint.textContent = printer
        ? $t`「印刷」を押すと、用紙を ${pd.label} ${s.landscape ? $t`横` : $t`縦`} に指定して、${printer} へ送ります（Windows の印刷画面は出ません）。` +
          (lacks ? $t`このプリンターの用紙に ${pd.label} がありません。縮小されたり、印刷できなかったりすることがあります。` : '')
        : $t`印刷するときは、次に出る Windows の印刷画面で「その他の設定」の「用紙サイズ」を ${pd.label} にしてください。` +
          $t`違う用紙のままだと、用紙に合わせて縮小され、縮尺どおりに印刷されません。`;
    });
  };

  for (const r of areaRadios) {
    r.addEventListener('change', () => {
      // 窓をまだ指定していなければ、すぐ指定してもらう
      if (r.checked && r.value === 'window' && !s.window) {
        read();
        dlg.close('pickWindow');
        return;
      }
      update();
    });
  }
  scaleInput.addEventListener('focus', () => {
    fixed.input.checked = true;
    update();
  });
  marginInput.addEventListener('focus', () => {
    fit.input.checked = true;
    update();
  });
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();

  document.body.appendChild(dlg);
  dlg.showModal();
  (o.primary === 'pdf' ? pdfBtn : o.primary === 'svg' ? svgBtn : o.primary === 'hpgl' ? hpglBtn : printBtn).focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue;
      read();
      const done = v === 'print' || v === 'pdf' || v === 'svg' || v === 'hpgl';
      if (done) setSelectedTable(s.ctb?.name ?? null);
      // 一覧を読み終えていれば、選んだプリンターを次も使う
      if (done && printerSel && printerSel.options.length > 1) savePrinter(chosenPrinter());
      const printer = chosenPrinter();
      const copies = Math.min(99, Math.max(1, Math.round(Number(copiesInput?.value)) || 1));
      dlg.remove();
      resolve(done || v === 'pickWindow' ? { action: v, settings: { ...s }, ...(printer ? { printer, copies } : {}) } : null);
    });
  });
}
