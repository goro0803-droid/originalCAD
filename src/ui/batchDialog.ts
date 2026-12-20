/**
 * まとめて変換の画面。
 * 図面（DXF・DWG・JWW・JWS・JWC・SFC・P21・SFZ・P2Z・PDF・SVG・HPGL・DGN・IGES）をいくつも選び、DXF・JWW・JWS・SFC・P21・SFZ・P2Z・DGN・IGES・PDF・SVG・HPGL に一度に変換する。
 * アプリ版では元の図面と同じフォルダー（または選んだフォルダー）に保存し、Web 版ではダウンロードする。
 * 元の図面は、どの設定でも上書きしない。
 */
import type { Measure } from '../core/textlayout.ts';
import { BATCH_TARGETS, convertDrawing, freeName, stemOf, type BatchOptions, type BatchTarget } from '../io/batch.ts';
import { extOf } from '../io/formats.ts';
import { PAPER_SIZES } from '../io/jww/common.ts';
import { loadStoredTables, selectedTable } from '../plot/ctb.ts';
import { loadPdfFont } from '../plot/fonts.ts';
import { PRINT_PAPERS } from '../plot/plot.ts';
import { canvasGlyphMetrics } from '../plot/svg.ts';
import { el, fmtNum, radio } from './dom.ts';
import { downloadBytes, isDesktop, readFileIfExists } from './files.ts';
import { $t } from '../i18n/index.ts';

const CAD_EXTS = ['dxf', 'dwg', 'jww', 'jws', 'jwc', 'sfc', 'p21', 'sfz', 'p2z', 'pdf', 'svg', 'svgz', 'plt', 'hpgl', 'hgl', 'hpg', 'dgn', 'igs', 'iges'];

type Status = 'wait' | 'run' | 'ok' | 'ng' | 'skip';

interface Item {
  name: string;
  /** アプリ版で選んだファイルの場所 */
  path: string | null;
  /** Web 版で選んだファイル */
  file: File | null;
  status: Status;
  message: string;
}

type Policy = 'number' | 'overwrite' | 'skip';

/** 前回の設定（アプリを閉じるまで覚えておく） */
let last: { opts: BatchOptions; sameFolder: boolean; outDir: string | null; policy: Policy } = {
  opts: { targets: ['dxf'], jwwPaper: 3, pdf: { paper: 'A3', mono: true, lineWidth: 0.18, ctb: undefined } },
  sameFolder: true,
  outDir: null,
  policy: 'number',
};

export interface BatchDialogHost {
  measure: Measure;
  /** アプリ版でファイルがドロップされたときの受け口を登録する（閉じるときは null） */
  setDropSink(fn: ((paths: string[]) => void) | null): void;
  log(text: string, kind?: 'info' | 'error'): void;
}

const STATUS_LABEL: Record<Status, string> = { wait: $t`待ち`, run: $t`変換中…`, ok: $t`完了`, ng: $t`失敗`, skip: $t`飛ばしました` };

function pickWebFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = CAD_EXTS.map((e) => `.${e}`).join(',');
    input.style.display = 'none';
    input.addEventListener('change', () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve([]);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

export function openBatchDialog(host: BatchDialogHost): Promise<void> {
  const desktop = isDesktop ? import('./desktop.ts') : null;
  const items: Item[] = [];
  let running = false;
  let stopRequested = false;
  let outDir = last.outDir;

  const dlg = el('dialog', 'dlg dlg-batch');
  dlg.setAttribute('aria-labelledby', 'batch-dlg-title');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  const title = el('h2', undefined, $t`まとめて変換`);
  title.id = 'batch-dlg-title';
  form.appendChild(title);

  // ---- 変換する図面
  const listSet = el('fieldset');
  listSet.appendChild(el('legend', undefined, $t`変換する図面（DXF・DWG・JWW・JWS・JWC・SFC・P21・SFZ・P2Z・PDF・SVG・HPGL・DGN・IGES）`));
  const listTools = el('div', 'dlg-row');
  const addFilesBtn = el('button', 'small', $t`ファイルを追加…`);
  addFilesBtn.type = 'button';
  const addDirBtn = el('button', 'small', $t`フォルダーから追加…`);
  addDirBtn.type = 'button';
  addDirBtn.hidden = !isDesktop;
  const clearBtn = el('button', 'small', $t`一覧を空にする`);
  clearBtn.type = 'button';
  const countLabel = el('span', 'dlg-muted');
  listTools.append(addFilesBtn, addDirBtn, clearBtn, countLabel);
  const list = el('div', 'batch-list');
  listSet.append(
    listTools,
    list,
    el('p', 'dlg-hint', $t`図面のファイルを、この画面にドロップしても追加できます。PDF は、すべてのページを左から順に並べ、図面の中の縮尺の表記（なければ 1/1）に合わせて読み込みます。SVG・HPGL は、記録された縮尺か図面の中の縮尺の表記（なければ 1/1）に合わせて読み込みます。`),
  );
  form.appendChild(listSet);

  // ---- 変換先の形式
  const fmtSet = el('fieldset');
  fmtSet.appendChild(el('legend', undefined, $t`変換先の形式（いくつでも選べます）`));
  const fmtRow = el('div', 'dlg-row');
  const fmtBoxes = new Map<BatchTarget, HTMLInputElement>();
  for (const t of BATCH_TARGETS) {
    // DWG は ODA File Converter を呼べるアプリ版だけ
    if (t.id === 'dwg' && !isDesktop) continue;
    const l = el('label', 'dlg-check');
    const c = el('input');
    c.type = 'checkbox';
    c.checked = last.opts.targets.includes(t.id);
    fmtBoxes.set(t.id, c);
    l.append(c, el('span', undefined, t.label));
    fmtRow.appendChild(l);
  }
  fmtSet.appendChild(fmtRow);

  // JWW の設定
  const jwwRow = el('div', 'dlg-row batch-sub');
  const jwwPaper = el('select');
  jwwPaper.setAttribute('aria-label', $t`JWW・SXF の用紙`);
  for (const p of PAPER_SIZES.filter((q) => q.code <= 4)) {
    const o = el('option', undefined, p.label);
    o.value = String(p.code);
    o.selected = p.code === last.opts.jwwPaper;
    jwwPaper.appendChild(o);
  }
  jwwRow.append(el('span', undefined, $t`JWW・SXF: 用紙`), jwwPaper, el('span', 'dlg-muted', $t`縮尺は図面が用紙に収まるように自動で決めます`));
  fmtSet.appendChild(jwwRow);

  // PDF の設定
  const pdfRow = el('div', 'dlg-row batch-sub');
  const pdfPaper = el('select');
  pdfPaper.setAttribute('aria-label', $t`PDF の用紙`);
  for (const p of PRINT_PAPERS) {
    const o = el('option', undefined, p.label);
    o.value = p.id;
    o.selected = p.id === last.opts.pdf.paper;
    pdfPaper.appendChild(o);
  }
  const mono = radio('batch-color', 'mono', $t`白黒`, last.opts.pdf.mono);
  const color = radio('batch-color', 'color', $t`カラー`, !last.opts.pdf.mono);
  const lw = el('select');
  lw.setAttribute('aria-label', $t`線の太さ`);
  for (const w of [0.09, 0.13, 0.18, 0.25, 0.35, 0.5]) {
    const o = el('option', undefined, `${w} mm`);
    o.value = String(w);
    o.selected = Math.abs(w - last.opts.pdf.lineWidth) < 1e-9;
    lw.appendChild(o);
  }
  pdfRow.append(el('span', undefined, $t`PDF・SVG・HPGL: 用紙`), pdfPaper, mono.label, color.label, el('span', 'dlg-muted', $t`既定の線`), lw);
  fmtSet.appendChild(pdfRow);
  // 印刷スタイル表（CTB・STB）。読み込みは印刷画面で行い、ここでは覚えているものから選ぶ
  const tables = loadStoredTables();
  // 初めて開いたときは、前回印刷に使った印刷スタイル表
  const lastCtb = last.opts.pdf.ctb === undefined ? selectedTable() : last.opts.pdf.ctb;
  const ctbRow = el('div', 'dlg-row batch-sub');
  const ctbSel = el('select');
  ctbSel.setAttribute('aria-label', $t`PDF の印刷スタイル表（CTB・STB）`);
  const none = el('option', undefined, $t`なし（白黒・カラーで指定）`);
  none.value = '';
  ctbSel.appendChild(none);
  for (const t of tables) {
    const o = el('option', undefined, t.name);
    o.value = t.name;
    o.selected = t.name === lastCtb?.name;
    ctbSel.appendChild(o);
  }
  ctbRow.append(el('span', undefined, $t`PDF・SVG・HPGL: 印刷スタイル`), ctbSel);
  if (!tables.length) ctbRow.appendChild(el('span', 'dlg-muted', $t`CTB・STB は印刷画面の「CTB・STB を読み込む…」で読み込むと、ここで選べます`));
  fmtSet.appendChild(ctbRow);
  const currentCtb = () => tables.find((t) => t.name === ctbSel.value) ?? null;
  const pdfHint = el('p', 'dlg-hint', $t`PDF・SVG・HPGL は、図面全体を用紙に合わせて出力します（向きは図面に合わせて自動）。JWW・PDF・SVG・HPGL から読んだ図面は、元の用紙・縮尺で出力します。線の太さを指定した図形は、その太さで出力します。`);
  fmtSet.appendChild(pdfHint);
  form.appendChild(fmtSet);

  // ---- 保存先
  const outSet = el('fieldset');
  outSet.appendChild(el('legend', undefined, $t`保存先`));
  const same = radio('batch-out', 'same', $t`元の図面と同じフォルダー`, last.sameFolder);
  const other = radio('batch-out', 'other', $t`次のフォルダー:`, !last.sameFolder);
  const dirLabel = el('span', 'batch-dir');
  const dirBtn = el('button', 'small', $t`選ぶ…`);
  dirBtn.type = 'button';
  const otherRow = el('div', 'dlg-row');
  otherRow.append(other.label, dirLabel, dirBtn);
  const policyRow = el('div', 'dlg-row');
  const pNumber = radio('batch-policy', 'number', $t`名前に番号を付ける`, last.policy === 'number');
  const pOver = radio('batch-policy', 'overwrite', $t`上書きする`, last.policy === 'overwrite');
  const pSkip = radio('batch-policy', 'skip', $t`飛ばす`, last.policy === 'skip');
  policyRow.append(el('span', 'dlg-muted', $t`同じ名前のファイルがあるとき:`), pNumber.label, pOver.label, pSkip.label);
  if (isDesktop) outSet.append(same.label, otherRow, policyRow, el('p', 'dlg-hint', $t`元の図面は上書きしません（同じ形式に変換するときは、名前に番号を付けます）。`));
  else outSet.appendChild(el('p', 'dlg-hint', $t`ブラウザー版では、変換したファイルをダウンロードします。`));
  form.appendChild(outSet);

  // ---- 進み具合とボタン
  const note = el('p', 'dlg-note');
  form.appendChild(note);
  const buttons = el('div', 'dlg-buttons');
  const closeBtn = el('button', undefined, $t`閉じる`);
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => dlg.close());
  const startBtn = el('button', 'primary', $t`変換を始める`);
  startBtn.type = 'button';
  buttons.append(closeBtn, startBtn);
  form.appendChild(buttons);

  // ---- 一覧の表示
  const renderList = (): void => {
    list.replaceChildren();
    if (!items.length) list.appendChild(el('div', 'batch-empty', $t`まだ図面がありません。「ファイルを追加…」で選んでください。`));
    items.forEach((it, i) => {
      const row = el('div', `batch-row ${it.status}`);
      const name = el('span', 'batch-name', it.name);
      name.title = it.path ?? it.name;
      const st = el('span', 'batch-status', it.message ? `${STATUS_LABEL[it.status]}: ${it.message}` : STATUS_LABEL[it.status]);
      st.title = st.textContent ?? '';
      const del = el('button', 'batch-del', '×');
      del.type = 'button';
      del.title = $t`一覧から外す`;
      del.disabled = running;
      del.addEventListener('click', () => {
        items.splice(i, 1);
        renderList();
      });
      row.append(name, st, del);
      list.appendChild(row);
    });
    countLabel.textContent = items.length ? $t`${fmtNum(items.length)} 件` : '';
  };

  const updateControls = (): void => {
    jwwRow.hidden = !(['jww', 'sfc', 'p21', 'sfz', 'p2z'] as BatchTarget[]).some((id) => fmtBoxes.get(id)!.checked);
    const pdfOn = fmtBoxes.get('pdf')!.checked || fmtBoxes.get('svg')!.checked || fmtBoxes.get('hpgl')!.checked;
    pdfRow.hidden = !pdfOn;
    ctbRow.hidden = !pdfOn;
    mono.input.disabled = color.input.disabled = currentCtb() !== null;
    pdfHint.hidden = !pdfOn;
    dirLabel.textContent = outDir ?? $t`（未選択）`;
    for (const b of [addFilesBtn, addDirBtn, clearBtn, dirBtn]) b.disabled = running;
    closeBtn.disabled = running;
    startBtn.textContent = running ? $t`中止` : $t`変換を始める`;
  };

  const addPaths = (paths: string[]): void => {
    const known = new Set(items.map((it) => (it.path ?? '').toLowerCase()));
    let skipped = 0;
    for (const p of paths) {
      if (!CAD_EXTS.includes(extOf(p))) {
        skipped++;
        continue;
      }
      if (known.has(p.toLowerCase())) continue;
      known.add(p.toLowerCase());
      items.push({ name: p.split(/[\\/]/).pop() ?? p, path: p, file: null, status: 'wait', message: '' });
    }
    if (skipped) note.textContent = $t`DXF・DWG・JWW・JWS・JWC・SFC・P21・SFZ・P2Z・PDF・SVG・HPGL・DGN・IGES 以外のファイル ${skipped} 件は追加しませんでした`;
    renderList();
  };

  const addFiles = (files: File[]): void => {
    for (const f of files) {
      if (!CAD_EXTS.includes(extOf(f.name))) continue;
      items.push({ name: f.name, path: null, file: f, status: 'wait', message: '' });
    }
    renderList();
  };

  addFilesBtn.addEventListener('click', async () => {
    if (desktop) addPaths(await (await desktop).pickMany($t`変換する図面を選ぶ`, CAD_EXTS));
    else addFiles(await pickWebFiles());
  });
  addDirBtn.addEventListener('click', async () => {
    if (!desktop) return;
    const d = await desktop;
    const dir = await d.pickDirectory($t`図面のあるフォルダーを選ぶ`);
    if (!dir) return;
    const files = await d.listCadFiles(dir);
    if (!files.length) note.textContent = $t`${dir} には DXF・DWG・JWW・JWS・JWC・SFC・P21・SFZ・P2Z・PDF・SVG・HPGL・DGN・IGES の図面がありません`;
    addPaths(files);
  });
  clearBtn.addEventListener('click', () => {
    items.length = 0;
    note.textContent = '';
    renderList();
  });
  dirBtn.addEventListener('click', async () => {
    if (!desktop) return;
    const dir = await (await desktop).pickDirectory($t`保存先のフォルダーを選ぶ`);
    if (dir) {
      outDir = dir;
      other.input.checked = true;
    }
    updateControls();
  });
  form.addEventListener('change', updateControls);

  // Web 版: この画面へのドロップ
  dlg.addEventListener('dragover', (e) => e.preventDefault());
  dlg.addEventListener('drop', (e) => {
    e.preventDefault();
    addFiles([...(e.dataTransfer?.files ?? [])]);
  });
  // アプリ版: ドロップはアプリ本体から届く
  host.setDropSink(addPaths);

  // 変換中は Esc で閉じない
  dlg.addEventListener('cancel', (e) => {
    if (running) e.preventDefault();
  });

  const readOptions = (): BatchOptions => ({
    targets: BATCH_TARGETS.map((t) => t.id).filter((id) => fmtBoxes.get(id)?.checked),
    jwwPaper: Number(jwwPaper.value),
    pdf: { paper: pdfPaper.value, mono: mono.input.checked, lineWidth: Number(lw.value) || 0.18, ctb: currentCtb() },
  });
  const readPolicy = (): Policy => (pOver.input.checked ? 'overwrite' : pSkip.input.checked ? 'skip' : 'number');

  const run = async (): Promise<void> => {
    const opts = readOptions();
    const policy = readPolicy();
    const sameFolder = !isDesktop || same.input.checked;
    last = { opts, sameFolder, outDir, policy };
    note.classList.remove('warn');
    if (!items.length) {
      note.textContent = $t`変換する図面を追加してください`;
      return;
    }
    if (!opts.targets.length) {
      note.textContent = $t`変換先の形式を選んでください`;
      return;
    }
    if (isDesktop && !sameFolder && !outDir) {
      note.textContent = $t`保存先のフォルダーを選んでください`;
      return;
    }
    running = true;
    stopRequested = false;
    for (const it of items) {
      it.status = 'wait';
      it.message = '';
    }
    updateControls();
    renderList();
    const d = desktop ? await desktop : null;
    const font = opts.targets.includes('pdf') ? await loadPdfFont() : null;
    const svgMetrics = opts.targets.includes('svg') ? canvasGlyphMetrics() : undefined;
    // この変換で書いたファイル（同じ名前で上書きしないため）
    const written = new Set<string>();
    let ok = 0;
    let ng = 0;
    let skip = 0;
    let done = 0;
    for (const it of items) {
      if (stopRequested) break;
      it.status = 'run';
      renderList();
      note.textContent = $t`変換中 ${done + 1} / ${items.length}: ${it.name}`;
      // 画面を書き直す時間をとる
      await new Promise((r) => setTimeout(r, 0));
      try {
        const bytes = it.path ? (await d!.readPath(it.path)).bytes : new Uint8Array(await it.file!.arrayBuffer());
        const outs = await convertDrawing(it.name, bytes, opts, { font, svgMetrics, measure: host.measure, readXref: d ? readFileIfExists : undefined, toDwg: d ? d.dxfToDwg : undefined }, it.path ?? null);
        const made: string[] = [];
        const skipped: string[] = [];
        let warnings = 0;
        for (const o of outs) {
          warnings += o.warnings.length;
          const stem = stemOf(it.name);
          if (!d || !it.path) {
            const name = `${stem}.${o.ext}`;
            downloadBytes(o.bytes, name);
            made.push(name);
            continue;
          }
          const dir = sameFolder ? d.dirName(it.path) : outDir!;
          const full = (n: string): string => `${dir}\\${n}`;
          const src = it.path.toLowerCase();
          const reserved = (n: string): boolean => full(n).toLowerCase() === src || written.has(full(n).toLowerCase());
          const taken = async (n: string): Promise<boolean> => reserved(n) || (await d.pathExists(full(n)));
          let name = `${stem}.${o.ext}`;
          if (policy === 'number' || reserved(name)) name = await freeName(stem, o.ext, taken);
          else if (policy === 'skip' && (await d.pathExists(full(name)))) {
            skipped.push(name);
            continue;
          }
          await d.writePath(full(name), o.bytes);
          written.add(full(name).toLowerCase());
          made.push(name);
        }
        const parts: string[] = [];
        if (made.length) parts.push(made.join('、'));
        if (skipped.length) parts.push($t`同じ名前があるため飛ばした: ${skipped.join('、')}`);
        if (warnings) parts.push($t`置き換えた図形などの注意 ${warnings} 件`);
        it.message = parts.join($t` ／ `);
        it.status = made.length ? 'ok' : 'skip';
        if (made.length) ok++;
        else skip++;
      } catch (err) {
        it.status = 'ng';
        it.message = (err as Error).message;
        ng++;
      }
      done++;
      renderList();
    }
    running = false;
    const summary = $t`${stopRequested ? $t`中止しました` : $t`終わりました`}: 成功 ${ok} 件` + (ng ? $t`、失敗 ${ng} 件` : '') + (skip ? $t`、飛ばした ${skip} 件` : '');
    note.textContent = summary;
    note.classList.toggle('warn', ng > 0);
    host.log($t`まとめて変換 — ${summary}`, ng ? 'error' : 'info');
    for (const it of items) if (it.status === 'ng') host.log($t`  失敗: ${it.name} — ${it.message}`, 'error');
    updateControls();
    renderList();
  };

  startBtn.addEventListener('click', () => {
    if (running) {
      stopRequested = true;
      startBtn.disabled = true;
      note.textContent = $t`今の図面が終わったら中止します…`;
      return;
    }
    startBtn.disabled = false;
    void run().finally(() => {
      startBtn.disabled = false;
    });
  });

  updateControls();
  renderList();
  document.body.appendChild(dlg);
  dlg.showModal();
  addFilesBtn.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      host.setDropSink(null);
      last = { ...last, opts: readOptions(), sameFolder: !isDesktop || same.input.checked, outDir, policy: readPolicy() };
      dlg.remove();
      resolve();
    });
  });
}
