/**
 * まとめて変換の中心部分（画面とは切り離して、テストできるようにしている）。
 * 1 つの図面（DXF・DWG・JWW・JWS・JWC・SFC・P21・SFZ・P2Z・PDF・SVG・HPGL）を読み、選んだ形式（DXF・JWW・JWS・SFC・P21・SFZ・P2Z・PDF・SVG・HPGL）のファイルにする。
 */
import { estimateWidth, type Measure } from '../core/textlayout.ts';
import { writePdf } from '../plot/pdf.ts';
import { writeSvg } from '../plot/svg.ts';
import { writeHpgl } from '../plot/hpgl.ts';
import { defaultPlotSettings, layoutPlot, MONO_METRICS, recordDrawing, type GlyphMetrics } from '../plot/plot.ts';
import type { PlotStyleTable } from '../plot/ctb.ts';
import type { TrueTypeFont } from '../plot/truetype.ts';
import { writeDxfR12 } from './dxf/writer.ts';
import { dxf2000Notes, writeDxf2000 } from './dxf/writer2000.ts';
import { writeDgn } from './dgn/writer.ts';
import { writeIges } from './iges/writer.ts';
import { openCadFile } from './formats.ts';
import { resolveXrefs, type ReadBytes } from './xref.ts';
import { writeJww } from './jww/writer.ts';
import { writeSxf, writeSxfZip } from './sxf/index.ts';
import { writeDwgVia, type DwgConverter } from './dwgwriter.ts';
import { $t } from '../i18n/index.ts';

export type BatchTarget = 'dxf' | 'dxf2007' | 'dwg' | 'jww' | 'jws' | 'sfc' | 'p21' | 'sfz' | 'p2z' | 'pdf' | 'svg' | 'hpgl' | 'dgn' | 'iges';

export const BATCH_TARGETS: { id: BatchTarget; label: string; ext: string }[] = [
  { id: 'dxf', label: $t`DXF R12（Shift_JIS）`, ext: 'dxf' },
  { id: 'dxf2007', label: $t`DXF 2007（UTF-8・線の太さ・レイアウトも残す）`, ext: 'dxf' },
  { id: 'dwg', label: $t`DWG 2007（ODA File Converter で変換・Windows 版）`, ext: 'dwg' },
  { id: 'jww', label: $t`JWW（Jw_cad）`, ext: 'jww' },
  { id: 'jws', label: $t`JWS（Jw_cad の図形）`, ext: 'jws' },
  { id: 'sfc', label: $t`SFC（SXF）`, ext: 'sfc' },
  { id: 'p21', label: $t`P21（SXF）`, ext: 'p21' },
  { id: 'sfz', label: $t`SFZ（SXF・圧縮）`, ext: 'sfz' },
  { id: 'p2z', label: $t`P2Z（SXF・圧縮）`, ext: 'p2z' },
  { id: 'dgn', label: $t`DGN（MicroStation V7）`, ext: 'dgn' },
  { id: 'iges', label: $t`IGES（2D の線）`, ext: 'igs' },
  { id: 'pdf', label: 'PDF', ext: 'pdf' },
  { id: 'svg', label: 'SVG', ext: 'svg' },
  { id: 'hpgl', label: 'HPGL', ext: 'plt' },
];

export interface BatchOptions {
  targets: BatchTarget[];
  /** JWW・SXF にするときの用紙（元と違う形式の図面のとき。縮尺は図面が収まるように自動で決める） */
  jwwPaper: number;
  /** PDF・SVG にするときの用紙・色・線の太さ・印刷スタイル表 CTB・STB（JWW の図面は、元の用紙・縮尺で出す） */
  pdf: { paper: string; mono: boolean; lineWidth: number; ctb?: PlotStyleTable | null };
}

export interface BatchEnv {
  /** PDF に埋め込むフォント（null なら埋め込まない） */
  font: TrueTypeFont | null;
  /** PDF の文字の寸法（省略時はフォントから、フォントもなければ MS ゴシックの値） */
  metrics?: GlyphMetrics;
  /** SVG の文字の寸法（開くパソコンのフォントで表示されるので、画面のフォントで測ったもの。省略時は MS ゴシックの値） */
  svgMetrics?: GlyphMetrics;
  /** 複数行文字の折り返しに使う文字幅の測り方 */
  measure?: Measure;
  /** 外部参照の参照先を読む（アプリ版。省略すると外部参照は読み込まない） */
  readXref?: ReadBytes;
  /** DXF を DWG にする変換（アプリ版。省略すると DWG にはできない） */
  toDwg?: DwgConverter;
}

export interface BatchOutput {
  target: BatchTarget;
  ext: string;
  bytes: Uint8Array;
  warnings: string[];
}

/** 図面を読んで、選んだ形式のファイルを作る */
export async function convertDrawing(
  name: string,
  bytes: Uint8Array,
  opts: BatchOptions,
  env: BatchEnv,
  path: string | null = null,
): Promise<BatchOutput[]> {
  if (!opts.targets.length) throw new Error($t`変換先の形式が選ばれていません`);
  const { doc } = await openCadFile(name, bytes);
  // 外部参照は、読めれば JWW・PDF に中身を入れる（DXF は参照のまま）
  const xrefWarn: string[] = [];
  if (env.readXref && path) {
    for (const r of await resolveXrefs(doc, path, env.readXref, { chain: [path.toLowerCase()] })) if (!r.ok) xrefWarn.push(r.message);
  }
  // 図面ではないファイルも「図形が 0 個の図面」として読めてしまうので、空の図面は変換しない
  if (!doc.entities.length) throw new Error($t`図形が 1 つもありません（図面ではないか、読めない形式かもしれません）`);
  const out: BatchOutput[] = [];
  for (const target of BATCH_TARGETS.filter((t) => opts.targets.includes(t.id))) {
    switch (target.id) {
      case 'dxf':
        out.push({ target: 'dxf', ext: 'dxf', bytes: writeDxfR12(doc, { encoding: 'shift_jis' }), warnings: [] });
        break;
      case 'dxf2007':
        out.push({ target: 'dxf2007', ext: 'dxf', bytes: writeDxf2000(doc, { version: 'AC1021' }), warnings: dxf2000Notes(doc) });
        break;
      case 'dwg': {
        if (!env.toDwg) throw new Error($t`DWG にできるのは Windows 版だけです`);
        const r = await writeDwgVia(doc, 'AC1021', env.toDwg);
        out.push({ target: 'dwg', ext: 'dwg', bytes: r.bytes, warnings: r.warnings });
        break;
      }
      case 'jww': {
        const r = writeJww(doc, { paperSize: opts.jwwPaper });
        out.push({ target: 'jww', ext: 'jww', bytes: r.bytes, warnings: [...xrefWarn, ...r.warnings] });
        break;
      }
      case 'dgn': {
        const r = writeDgn(doc);
        out.push({ target: 'dgn', ext: 'dgn', bytes: r.bytes, warnings: [...xrefWarn, ...r.warnings] });
        break;
      }
      case 'iges': {
        const r = writeIges(doc);
        out.push({ target: 'iges', ext: 'igs', bytes: r.bytes, warnings: [...xrefWarn, ...r.warnings] });
        break;
      }
      case 'jws': {
        const r = writeJww(doc, { paperSize: opts.jwwPaper, jws: true });
        out.push({ target: 'jws', ext: 'jws', bytes: r.bytes, warnings: [...xrefWarn, ...r.warnings] });
        break;
      }
      case 'sfz':
      case 'p2z': {
        const r = await writeSxfZip(doc, target.id, { paperSize: opts.jwwPaper });
        out.push({ target: target.id, ext: target.ext, bytes: r.bytes, warnings: [...xrefWarn, ...r.warnings] });
        break;
      }
      case 'sfc':
      case 'p21': {
        const r = writeSxf(doc, target.id, { paperSize: opts.jwwPaper });
        out.push({ target: target.id, ext: target.ext, bytes: r.bytes, warnings: [...xrefWarn, ...r.warnings] });
        break;
      }
      case 'pdf':
      case 'svg':
      case 'hpgl': {
        const rec = recordDrawing(doc, env.measure ?? estimateWidth);
        const def = defaultPlotSettings(rec);
        // 元の用紙枠で出す図面（JWW・PDF・SVG・HPGL から読んだ図面）は元の用紙・縮尺のまま。それ以外は選んだ用紙に合わせる
        const settings =
          def.area === 'paper'
            ? { ...def, mono: opts.pdf.mono, lineWidth: opts.pdf.lineWidth, ctb: opts.pdf.ctb ?? null }
            : { ...def, paper: opts.pdf.paper, mono: opts.pdf.mono, lineWidth: opts.pdf.lineWidth, ctb: opts.pdf.ctb ?? null };
        if (target.id === 'hpgl') {
          const page = layoutPlot(rec, settings, MONO_METRICS, doc.fileName);
          if (!page) throw new Error($t`HPGL にする図形がありません`);
          out.push({ target: 'hpgl', ext: 'plt', bytes: writeHpgl(page), warnings: xrefWarn });
          break;
        }
        if (target.id === 'svg') {
          const page = layoutPlot(rec, settings, env.svgMetrics ?? MONO_METRICS, doc.fileName);
          if (!page) throw new Error($t`SVG にする図形がありません`);
          out.push({ target: 'svg', ext: 'svg', bytes: writeSvg(page), warnings: xrefWarn });
          break;
        }
        const metrics = env.metrics ?? env.font?.metrics() ?? MONO_METRICS;
        const page = layoutPlot(rec, settings, metrics, doc.fileName);
        if (!page) throw new Error($t`PDF にする図形がありません`);
        out.push({ target: 'pdf', ext: 'pdf', bytes: await writePdf([page], env.font), warnings: xrefWarn });
        break;
      }
    }
  }
  return out;
}

/** 拡張子を除いたファイル名 */
export const stemOf = (name: string): string => name.replace(/\.[^.\\/]*$/, '') || $t`無題`;

/**
 * 同じ名前のファイルがあるときに、使える名前を探す（「名前 (2).dxf」「名前 (3).dxf」…）。
 * taken は、その名前が使えないとき true を返す関数
 */
export async function freeName(stem: string, ext: string, taken: (name: string) => Promise<boolean>): Promise<string> {
  const first = `${stem}.${ext}`;
  if (!(await taken(first))) return first;
  for (let i = 2; i < 1000; i++) {
    const n = `${stem} (${i}).${ext}`;
    if (!(await taken(n))) return n;
  }
  throw new Error($t`${first} と同じ名前のファイルが多すぎます`);
}
