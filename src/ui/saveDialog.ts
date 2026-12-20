/**
 * 保存ダイアログ。
 * 保存する形式（DXF / DWG（アプリ版）/ JWW / JWS / SFC / P21 / SFZ / P2Z / DGN / IGES）と、JWW・SXF で保存するときの用紙・縮尺を選ぶ。
 */
import { boxValid } from '../core/bbox.ts';
import type { CadDocument } from '../core/document.ts';
import { entitiesBBox } from '../core/prims.ts';
import type { SaveFormat, SaveOptions } from '../io/formats.ts';
import { PAPER_SIZES, paperOf, STANDARD_SCALES } from '../io/jww/common.ts';
import { suggestJwwLayout } from '../io/jww/writer.ts';
import { suggestSxfLayout } from '../io/sxf/index.ts';
import { xrefBlocks } from '../core/xref.ts';
import { DEFAULT_DXF_VERSION, DXF_VERSIONS, dxfVersionFor, type DxfVersion } from '../io/dxf/writer2000.ts';
import { $t } from '../i18n/index.ts';

export interface SaveChoice {
  format: SaveFormat;
  options: SaveOptions;
}

/** 形式ごとの短い説明 */
const FORMAT_NOTES: Record<SaveFormat['id'], string> = {
  'dxf-new': $t`AutoCAD・IJCAD などで開けます。版は下の「DXF の設定」で選べます`,
  dwg: $t`AutoCAD・IJCAD の図面。ODA File Converter（別に入れる無料のソフト）で変換します。版は下の「DWG の設定」で選べます`,
  'dxf-r12-sjis': $t`AutoCAD・IJCAD など、ほとんどの CAD で開けます`,
  jww: $t`Jw_cad（Ver.6 以降）で開けます`,
  jws: $t`Jw_cad の図形ファイル。Jw_cad の「図形」コマンドで読み込んで配置できます`,
  sfc: $t`電子納品の CAD データ（SXF）。Jw_cad・SXF ブラウザなどで開けます`,
  p21: $t`電子納品の CAD データ（SXF）の国際標準の書き方。SXF 対応の CAD で開けます`,
  sfz: $t`SFC を ZIP で圧縮したもの。ファイルが小さくなります`,
  p2z: $t`P21 を ZIP で圧縮したもの。電子納品でよく使われます`,
  dgn: $t`MicroStation の図面（V7 形式）。海外の土木・インフラでよく使われます`,
  iges: $t`機械設計のソフト間の受け渡し用。2D の線・円弧・文字を書きます`,
};

const fmtNum = (v: number, digits = 0): string =>
  v.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * 保存ダイアログを開き、選んだ形式と設定を返す（キャンセル時は null）。
 * 最初に選ばれている形式は、JWW から開いた図面なら JWW、SXF から開いた図面なら SFC か P21、
 * 2000 以降の DXF・DWG から開いた図面なら DXF 2000 以降（元と同じ版）、それ以外は DXF R12。
 */
export function chooseSaveFormat(doc: CadDocument, formats: SaveFormat[]): Promise<SaveChoice | null> {
  const fromJww = doc.sourceExtras.jwwHeader !== undefined;
  const fromSxf = doc.sourceExtras.sxf !== undefined;
  const ext = /\.([^.\\/]+)$/.exec(doc.fileName)?.[1].toLowerCase() ?? '';
  const byExt: Partial<Record<string, SaveFormat['id']>> = { dwg: 'dwg', jww: 'jww', jws: 'jws', sfc: 'sfc', p21: 'p21', sfz: 'sfz', p2z: 'p2z', dgn: 'dgn', igs: 'iges', iges: 'iges' };
  const srcVer = dxfVersionFor(doc.header.acadVer);
  const has = (id: SaveFormat['id'] | undefined): id is SaveFormat['id'] => !!id && formats.some((f) => f.id === id);
  const fromExt = byExt[ext];
  // DWG から開いた図面は、DWG で保存できるとき（アプリ版）は DWG、できないときは DXF 2000 以降
  const initial = has(fromExt) ? fromExt : fromJww ? 'jww' : fromSxf ? 'sfc' : srcVer ? 'dxf-new' : 'dxf-r12-sjis';
  let jwsMode = false;
  const base = doc.fileName.replace(/\.[^.]*$/, '') || $t`無題`;

  const dlg = el('dialog', 'dlg');
  dlg.setAttribute('aria-labelledby', 'save-dlg-title');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);

  const title = el('h2', undefined, $t`保存`);
  title.id = 'save-dlg-title';
  form.appendChild(title);

  const fileLine = el('div', 'dlg-file');
  form.appendChild(fileLine);

  // ---- 形式
  const fmtSet = el('fieldset');
  fmtSet.appendChild(el('legend', undefined, $t`形式`));
  const radios: HTMLInputElement[] = [];
  for (const f of formats) {
    const label = el('label', 'dlg-choice');
    const r = el('input');
    r.type = 'radio';
    r.name = 'fmt';
    r.value = f.id;
    r.checked = f.id === initial;
    radios.push(r);
    const body = el('span');
    body.appendChild(el('span', undefined, f.label));
    body.appendChild(el('small', undefined, FORMAT_NOTES[f.id]));
    label.append(r, body);
    fmtSet.appendChild(label);
  }
  form.appendChild(fmtSet);

  // ---- 用紙・縮尺の設定（JWW・SXF）
  const jwwSet = el('fieldset', 'dlg-jww');
  const layoutLegend = el('legend', undefined, $t`用紙と縮尺`);
  jwwSet.appendChild(layoutLegend);
  const keepNote = el('p', 'dlg-note');
  const controls = el('div');
  const note = el('p', 'dlg-note');
  const jl = suggestJwwLayout(doc);
  const sl = suggestSxfLayout(doc);
  const startScale = fromSxf ? sl.scale : jl.scale;
  const startPaper = fromSxf ? (sl.paperSize >= 0 && sl.paperSize <= 4 ? sl.paperSize : 3) : jl.paperSize;

  const row = el('div', 'dlg-row');
  const paperLabel = el('label', undefined, $t`用紙 `);
  const paperSel = el('select');
  paperSel.name = 'paper';
  for (const p of PAPER_SIZES) {
    const o = el('option', undefined, $t`${p.label}（${fmtNum(p.w)} × ${fmtNum(p.h)} mm）`);
    o.value = String(p.code);
    o.selected = p.code === startPaper;
    paperSel.appendChild(o);
  }
  paperLabel.appendChild(paperSel);

  const scaleLabel = el('label', undefined, $t`縮尺 1/`);
  const scaleSel = el('select');
  scaleSel.name = 'scale';
  const scales = STANDARD_SCALES.includes(startScale) ? STANDARD_SCALES : [...STANDARD_SCALES, startScale].sort((a, b) => a - b);
  for (const v of scales) {
    const o = el('option', undefined, fmtNum(v, Number.isInteger(v) ? 0 : 2));
    o.value = String(v);
    o.selected = v === startScale;
    scaleSel.appendChild(o);
  }
  scaleLabel.appendChild(scaleSel);
  row.append(paperLabel, scaleLabel);
  controls.appendChild(row);
  controls.appendChild(note);

  const centerLabel = el('label', 'dlg-check');
  const centerBox = el('input');
  centerBox.type = 'checkbox';
  centerBox.name = 'center';
  centerBox.checked = true;
  centerLabel.append(centerBox, el('span', undefined, $t`図面を用紙の中央に移動する`));
  controls.appendChild(centerLabel);
  const centerHint = el('p', 'dlg-hint');
  controls.appendChild(centerHint);
  jwwSet.append(keepNote, controls);
  form.appendChild(jwwSet);

  // ---- DXF の設定（2000 以降の版と、外部参照があるときの取り込み）
  const dxfSet = el('fieldset');
  const dxfLegend = el('legend', undefined, $t`DXF の設定`);
  dxfSet.appendChild(dxfLegend);
  const verRow = el('div');
  const verLabel = el('label', undefined, $t`AutoCAD の版 `);
  const verSel = el('select');
  verSel.name = 'dxfVersion';
  for (const v of DXF_VERSIONS) {
    const o = el('option', undefined, $t`AutoCAD ${v.year} 形式`);
    o.value = v.id;
    o.selected = v.id === (srcVer ?? DEFAULT_DXF_VERSION);
    verSel.appendChild(o);
  }
  verLabel.appendChild(verSel);
  verRow.append(
    verLabel,
    el('p', 'dlg-hint', $t`渡す相手の CAD の版と同じか、それより古い版を選んでください。2007 以降の形式は文字を UTF-8 で書くので、どの言語の文字もそのまま残ります。`),
  );
  dxfSet.appendChild(verRow);
  let bindBox: HTMLInputElement | null = null;
  const nXref = xrefBlocks(doc).length;
  form.appendChild(dxfSet);
  if (nXref) {
    const l = el('label', 'dlg-check');
    bindBox = el('input');
    bindBox.type = 'checkbox';
    bindBox.name = 'bind';
    l.append(bindBox, el('span', undefined, $t`外部参照（${nXref} 個）を図面に取り込んで保存する`));
    dxfSet.appendChild(l);
    dxfSet.appendChild(
      el('p', 'dlg-hint', $t`取り込まないときは、参照先の場所だけを保存します（AutoCAD・IJCAD で開くと参照先を読み込みます）。外部参照に対応していない CAD に渡すときは、取り込んでください。`),
    );
  }

  // 図面の大きさと、選んだ縮尺での用紙上の大きさ
  const b = entitiesBBox(
    doc.entities.filter((e) => !e.paperSpace),
    doc,
  );
  const updateNote = (): void => {
    if (!boxValid(b)) {
      note.textContent = $t`図形がありません。`;
      note.classList.remove('warn');
      return;
    }
    const paper = paperOf(Number(paperSel.value));
    const s = Number(scaleSel.value);
    const w = (b.maxX - b.minX) / s;
    const h = (b.maxY - b.minY) / s;
    // 図形ファイル（JWS）には用紙がないので、はみ出しは見ない
    const over = !jwsMode && (w > paper.w || h > paper.h);
    note.textContent =
      (jwsMode
        ? $t`図形の大きさ ${fmtNum(b.maxX - b.minX)} × ${fmtNum(b.maxY - b.minY)} → 図寸 ${fmtNum(w, 1)} × ${fmtNum(h, 1)} mm`
        : $t`図面の大きさ ${fmtNum(b.maxX - b.minX)} × ${fmtNum(b.maxY - b.minY)} → 用紙上 ${fmtNum(w, 1)} × ${fmtNum(h, 1)} mm`) +
      (over ? $t`（${paper.label} の用紙からはみ出します）` : '');
    note.classList.toggle('warn', over);
  };
  paperSel.addEventListener('change', () => {
    // 用紙を変えたら、その用紙に収まる縮尺を選び直す
    const lay = suggestJwwLayout(doc, Number(paperSel.value));
    if (!lay.fromJww) scaleSel.value = String(lay.scale);
    updateNote();
  });
  scaleSel.addEventListener('change', updateNote);
  updateNote();

  // ---- ボタン
  const buttons = el('div', 'dlg-buttons');
  const cancel = el('button', undefined, $t`キャンセル`);
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close('cancel'));
  const ok = el('button', 'primary', $t`保存`);
  ok.type = 'submit';
  ok.value = 'ok';
  buttons.append(cancel, ok);
  form.appendChild(buttons);

  const current = (): SaveFormat => formats.find((f) => f.id === radios.find((r) => r.checked)?.value) ?? formats[0];
  const updateFormat = (): void => {
    const f = current();
    const isSxf = f.id === 'sfc' || f.id === 'p21' || f.id === 'sfz' || f.id === 'p2z';
    const isJw = f.id === 'jww' || f.id === 'jws';
    jwsMode = f.id === 'jws';
    jwwSet.hidden = !isJw && !isSxf;
    layoutLegend.textContent = isSxf ? $t`SXF の用紙と縮尺` : jwsMode ? $t`JWS の設定` : $t`JWW の設定`;
    paperLabel.hidden = jwsMode;
    centerLabel.lastElementChild!.textContent = jwsMode ? $t`図形の中心を基準点にする` : $t`図面を用紙の中央に移動する`;
    // 元の図面と同じ形式で保存するときは、元の縮尺・用紙のまま
    const keep = (isJw && fromJww) || (isSxf && fromSxf);
    controls.hidden = keep;
    keepNote.hidden = !keep;
    if (jwsMode && fromJww) {
      keepNote.textContent = $t`元の Jw_cad の図面の縮尺（1/${fmtNum(jl.scale)}）・レイヤ構成のまま保存します。`;
    } else if (f.id === 'jww' && fromJww) {
      keepNote.textContent = $t`元の JWW 図面の縮尺（1/${fmtNum(jl.scale)}）・用紙（${paperOf(jl.paperSize).label}）・レイヤ構成のまま保存します。`;
    } else if (isSxf && fromSxf) {
      keepNote.textContent = $t`元の SXF 図面の縮尺（1/${fmtNum(sl.scale, Number.isInteger(sl.scale) ? 0 : 2)}）・用紙のまま保存します。`;
    }
    centerHint.textContent = isSxf
      ? $t`SXF は用紙の左下が原点です。中央に移動すると、ほかの CAD で開いたときに図面が用紙に収まります。`
      : jwsMode
        ? $t`基準点は、Jw_cad で図形を配置するときにマウスで指す点です。外すと、図面の原点（0,0）が基準点になります。`
        : $t`Jw_cad は用紙の中心が原点です。中央に移動すると、Jw_cad で開いたときに図面が用紙に収まります。`;
    updateNote();
    dxfSet.style.display = f.id === 'dxf-new' || f.id === 'dwg' || (f.id === 'dxf-r12-sjis' && nXref) ? '' : 'none';
    verRow.hidden = f.id !== 'dxf-new' && f.id !== 'dwg';
    dxfLegend.textContent = f.id === 'dwg' ? $t`DWG の設定` : $t`DXF の設定`;
    fileLine.textContent = $t`ファイル名: ${base}.${f.ext}`;
  };
  for (const r of radios) r.addEventListener('change', updateFormat);
  updateFormat();

  document.body.appendChild(dlg);
  dlg.showModal();
  ok.focus();

  const optionsFor = (id: SaveFormat['id']): SaveOptions => {
    const layout = { paperSize: Number(paperSel.value), scale: Number(scaleSel.value), center: centerBox.checked };
    if (id === 'jww' || id === 'jws') return fromJww ? {} : { jww: layout };
    if (id === 'sfc' || id === 'p21' || id === 'sfz' || id === 'p2z') return fromSxf ? {} : { sxf: layout };
    if (id === 'dxf-new' || id === 'dwg') return { bindXrefs: !!bindBox?.checked, dxfVersion: verSel.value as DxfVersion };
    return { bindXrefs: !!bindBox?.checked };
  };

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const f = current();
      const result: SaveChoice | null =
        dlg.returnValue === 'ok'
          ? {
              format: f,
              options: optionsFor(f.id),
            }
          : null;
      dlg.remove();
      resolve(result);
    });
  });
}
