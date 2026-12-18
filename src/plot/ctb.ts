/**
 * 印刷スタイル表（CTB・STB）。
 * - CTB（色従属印刷スタイル表）: 色番号（1〜255）ごとに、印刷の色・濃さ（スクリーニング）・線の太さを決める
 * - STB（名前の印刷スタイル表）: 「Normal」「太線」などの名前ごとに同じ設定を決める。
 *   図形・レイヤーに付いている印刷スタイル名（DXF・DWG の図面が持っている）で当てはめる
 *
 * ファイルの形（CTB・STB 共通）:
 *   先頭 48 バイト  "PIAFILEVERSION_2.0,CTBVER1,compress\r\npmzlibcodec"（STB は STBVER1）
 *   続く 12 バイト  確認用の値・圧縮前の大きさ・圧縮後の大きさ（4 バイトずつ）
 *   その後          zlib で圧縮した文字の設定
 *                   CTB: description="…"、aci_table{ 0{ color=… lineweight=… } … } など
 *                   STB: description="…"、plot_style{ 0{ name="Normal" color=… } 1{ name="太線" … } … } など
 */
import { encodeShiftJis, isValidUtf8 } from '../io/encoding.ts';
import { $t } from '../i18n/index.ts';

export type RGB = [number, number, number];

/** 1 つの色番号（CTB）・印刷スタイル（STB）の印刷のしかた */
export interface CtbPen {
  /** 印刷する色。null は「オブジェクトの色を使う」 */
  rgb: RGB | null;
  /** グレースケール（色を濃淡の灰色に変える） */
  grayscale: boolean;
  /** 濃さ（スクリーニング）。100 がそのまま、0 で白 */
  screen: number;
  /** 線の太さ（mm）。null は「オブジェクトの線の太さを使う」 */
  lineweight: number | null;
}

export interface NamedPen {
  /** 印刷スタイル名（図面の印刷スタイル名と照らし合わせる） */
  name: string;
  /** 画面に出す名前（日本語版の「標準」など。なければ name） */
  localName: string;
  pen: CtbPen;
}

export interface PlotStyleTable {
  /** 'ctb' か 'stb'（0.5.0 で覚えたものには無く、CTB として扱う） */
  kind?: 'ctb' | 'stb';
  /** ファイル名（例: 「monochrome.ctb」） */
  name: string;
  description: string;
  /** CTB: pens[i] が色番号 i+1 の設定（255 個）。STB では空 */
  pens: CtbPen[];
  /** STB: 印刷スタイルの一覧（ファイルの順。ふつう先頭が Normal） */
  styles?: NamedPen[];
}

export const isStb = (t: PlotStyleTable): boolean => t.kind === 'stb';

/** AutoCAD の既定の線の太さの表（custom_lineweight_table がないとき用。mm） */
const DEFAULT_LINEWEIGHTS = [
  0, 0.05, 0.09, 0.1, 0.13, 0.15, 0.18, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.53, 0.6, 0.65, 0.7, 0.8, 0.9, 1, 1.06, 1.2, 1.4,
  1.58, 2, 2.11,
];

export const objectPen = (): CtbPen => ({ rgb: null, grayscale: false, screen: 100, lineweight: null });

// ---------------------------------------------------------------------------
// 読み込み
// ---------------------------------------------------------------------------

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function decodeText(b: Uint8Array): string {
  let end = b.length;
  while (end > 0 && b[end - 1] === 0) end--;
  const body = b.subarray(0, end);
  return new TextDecoder(isValidUtf8(body) ? 'utf-8' : 'shift_jis').decode(body);
}

/** 印刷スタイル表（CTB・STB）のファイルを読む。読めないときは理由つきのエラー */
export async function readPlotStyleTable(bytes: Uint8Array, name: string): Promise<PlotStyleTable> {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 64));
  if (!head.startsWith('PIAFILEVERSION')) throw new Error($t`${name} は印刷スタイル表（CTB・STB）ではありません`);
  const stb = /STBVER/i.test(head);
  if (!stb && !/CTBVER/i.test(head)) throw new Error($t`${name} は CTB・STB ファイルではありません`);
  // 圧縮した部分は、ふつう 60 バイト目から。違うときは zlib の先頭（0x78）を探す
  const starts = [60];
  const codec = head.indexOf('pmzlibcodec');
  for (let i = Math.max(codec, 0); i < Math.min(bytes.length - 1, 128); i++) {
    if (bytes[i] === 0x78 && (bytes[i] * 256 + bytes[i + 1]) % 31 === 0 && !starts.includes(i)) starts.push(i);
  }
  for (const s of starts) {
    try {
      const text = decodeText(await inflate(bytes.subarray(s)));
      if (stb && text.includes('plot_style')) return parseStbText(text, name);
      if (!stb && text.includes('aci_table')) return parseCtbText(text, name);
    } catch {
      // 次の位置を試す
    }
  }
  throw new Error($t`${name} の中身を読めませんでした（壊れているか、対応していない形式です）`);
}

interface Node {
  values: Map<string, string>;
  children: Map<string, Node>;
}

/** 「key=value」と「name{ … }」の入れ子を読む */
function parseTree(text: string): Node {
  const root: Node = { values: new Map(), children: new Map() };
  const stack: Node[] = [root];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const top = stack[stack.length - 1];
    if (line === '}') {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const open = /^([^=]+)\{$/.exec(line);
    if (open) {
      const n: Node = { values: new Map(), children: new Map() };
      top.children.set(open[1].trim(), n);
      stack.push(n);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) {
      let v = line.slice(eq + 1).trim();
      if (v.startsWith('"')) v = v.replace(/^"/, '').replace(/"$/, '');
      top.values.set(line.slice(0, eq).trim(), v);
    }
  }
  return root;
}

/**
 * CTB の色の値（32 ビット）。-1 と 0xC3FFFFFF は「オブジェクトの色を使う」。
 * それ以外は下の 3 バイトが RGB（上の 1 バイトは 0xC2 など色の種類の印）
 */
function ctbColor(v: string | undefined): RGB | null {
  if (v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const u = n >>> 0;
  if (u === 0xffffffff || u === 0xc3ffffff) return null;
  const low = u & 0xffffff;
  return [(low >> 16) & 255, (low >> 8) & 255, low & 255];
}

/** 0.5.0 からの名前（CTB だけだったころの呼び方） */
export const readCtb = readPlotStyleTable;

/** 線の太さの表（custom_lineweight_table。なければ AutoCAD の既定の表） */
function lineweightTable(root: Node): number[] {
  const lwTable = root.children.get('custom_lineweight_table');
  const lineweights = [...DEFAULT_LINEWEIGHTS];
  if (lwTable) {
    for (const [k, v] of lwTable.values) {
      const i = Number(k);
      const w = Number(v);
      if (Number.isInteger(i) && i >= 0 && Number.isFinite(w)) lineweights[i] = w;
    }
  }
  return lineweights;
}

/** 1 色（1 スタイル）分の設定を読む */
function readPen(n: Node, lineweights: number[]): CtbPen {
  const policy = Number(n.values.get('color_policy') ?? 1);
  const screen = Number(n.values.get('screen') ?? 100);
  const lwIndex = Number(n.values.get('lineweight') ?? 0);
  const lw = Number.isInteger(lwIndex) ? lineweights[lwIndex] : undefined;
  return {
    rgb: ctbColor(n.values.get('color')),
    grayscale: (policy & 2) !== 0,
    screen: Number.isFinite(screen) ? Math.min(100, Math.max(0, screen)) : 100,
    lineweight: lw !== undefined && lw > 0 ? lw : null,
  };
}

/** 子の項目を番号（0, 1, 2 …）の順に並べる */
const ordered = (n: Node): Node[] =>
  [...n.children]
    .filter(([k]) => /^\d+$/.test(k))
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([, v]) => v);

export function parseCtbText(text: string, name: string): PlotStyleTable {
  const root = parseTree(text);
  const table = root.children.get('aci_table');
  if (!table) throw new Error($t`${name} に色ごとの設定（aci_table）がありません`);
  const lineweights = lineweightTable(root);
  const pens: CtbPen[] = [];
  for (let i = 0; i < 255; i++) {
    const n = table.children.get(String(i));
    pens.push(n ? readPen(n, lineweights) : objectPen());
  }
  return { kind: 'ctb', name, description: root.values.get('description') ?? '', pens };
}

export function parseStbText(text: string, name: string): PlotStyleTable {
  const root = parseTree(text);
  const table = root.children.get('plot_style');
  if (!table) throw new Error($t`${name} に印刷スタイルの一覧（plot_style）がありません`);
  const lineweights = lineweightTable(root);
  const styles: NamedPen[] = [];
  for (const n of ordered(table)) {
    const sn = n.values.get('name');
    if (!sn) continue;
    styles.push({ name: sn, localName: n.values.get('localized_name') || sn, pen: readPen(n, lineweights) });
  }
  if (!styles.length) throw new Error($t`${name} に印刷スタイルが 1 つもありません`);
  return { kind: 'stb', name, description: root.values.get('description') ?? '', pens: [], styles };
}

// ---------------------------------------------------------------------------
// 当てはめ
// ---------------------------------------------------------------------------

/** 色番号の設定（CTB。範囲外は「オブジェクトのまま」） */
export function penOf(t: PlotStyleTable, aci: number): CtbPen {
  return t.pens[aci - 1] ?? objectPen();
}

/** 印刷スタイル名で探す（STB。大文字・小文字は区別しない。表示名でも探す） */
export function findStyle(t: PlotStyleTable, name: string): NamedPen | undefined {
  const u = name.toUpperCase();
  return t.styles?.find((s) => s.name.toUpperCase() === u) ?? t.styles?.find((s) => s.localName.toUpperCase() === u);
}

/**
 * 印刷スタイル名の設定（STB）。表にない名前は「Normal」で印刷する
 * （Normal も無ければオブジェクトのまま）
 */
export function styleOf(t: PlotStyleTable, name: string): CtbPen {
  return (findStyle(t, name) ?? findStyle(t, 'Normal'))?.pen ?? objectPen();
}

/** 図形 1 つ分の設定: CTB は色番号、STB は印刷スタイル名で選ぶ */
export function pickPen(t: PlotStyleTable, aci: number, plotStyle: string): CtbPen {
  return isStb(t) ? styleOf(t, plotStyle) : penOf(t, aci);
}

/** オブジェクトの色（白い紙の上の色）に、CTB の色・グレースケール・濃さを当てはめる */
export function applyPenColor(pen: CtbPen, objectRgb: RGB): RGB {
  let [r, g, b] = pen.rgb ?? objectRgb;
  if (pen.grayscale) r = g = b = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  const k = pen.screen / 100;
  const sc = (c: number): number => Math.round(255 - k * (255 - c));
  return [sc(r), sc(g), sc(b)];
}

/** 画面に出す短い説明（例: 「黒・0.35 mm」） */
export function describePen(pen: CtbPen): string {
  const parts: string[] = [];
  if (pen.rgb) {
    const [r, g, b] = pen.rgb;
    parts.push(r === 0 && g === 0 && b === 0 ? $t`黒` : `RGB ${r},${g},${b}`);
  } else parts.push($t`元の色`);
  if (pen.grayscale) parts.push($t`グレースケール`);
  if (pen.screen < 100) parts.push($t`濃さ ${pen.screen}%`);
  parts.push(pen.lineweight !== null ? `${pen.lineweight} mm` : $t`線の太さは図形のまま`);
  return parts.join($t`・`);
}

// ---------------------------------------------------------------------------
// 覚えておく（読み込んだ CTB・STB を次回も選べるように）
// ---------------------------------------------------------------------------

const STORE_KEY = 'originalCAD.ctb';

export function loadStoredTables(): PlotStyleTable[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]') as PlotStyleTable[];
    return Array.isArray(v)
      ? v.filter(
          (t) =>
            t &&
            typeof t.name === 'string' &&
            Array.isArray(t.pens) &&
            (t.kind === 'stb' ? Array.isArray(t.styles) && t.styles.length > 0 : t.pens.length === 255),
        )
      : [];
  } catch {
    return [];
  }
}

export function storeTables(tables: PlotStyleTable[]): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(tables));
  } catch {
    // 覚えられなくても、今回の印刷には使える
  }
}

/** 同じ名前のものは置き換えて覚える */
export function rememberTable(t: PlotStyleTable): PlotStyleTable[] {
  const list = loadStoredTables().filter((x) => x.name.toLowerCase() !== t.name.toLowerCase());
  list.push(t);
  list.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  storeTables(list);
  return list;
}

export function forgetTable(name: string): PlotStyleTable[] {
  const list = loadStoredTables().filter((x) => x.name !== name);
  storeTables(list);
  return list;
}

const SELECTED_KEY = 'originalCAD.ctb.selected';

/** 前回印刷に使った印刷スタイル表（なければ null） */
export function selectedTable(): PlotStyleTable | null {
  try {
    const name = localStorage.getItem(SELECTED_KEY);
    return name ? (loadStoredTables().find((t) => t.name === name) ?? null) : null;
  } catch {
    return null;
  }
}

export function setSelectedTable(name: string | null): void {
  try {
    if (name) localStorage.setItem(SELECTED_KEY, name);
    else localStorage.removeItem(SELECTED_KEY);
  } catch {
    // 覚えられなくてもよい
  }
}

// ---------------------------------------------------------------------------
// 作る・書き出す（AutoCAD の「印刷スタイル テーブル エディタ」と同じ形のファイル）
// ---------------------------------------------------------------------------

/** 線の太さの選択肢（mm。AutoCAD の既定の表と同じ） */
export const PEN_LINEWEIGHTS = DEFAULT_LINEWEIGHTS.slice(1);

/**
 * 新しい CTB。base='monochrome' はすべての色を黒で印刷（AutoCAD の monochrome.ctb と同じ）、
 * 'object' は色も線の太さも図形のまま
 */
export function newCtb(name: string, base: 'monochrome' | 'object' = 'monochrome'): PlotStyleTable {
  const pen = (): CtbPen => (base === 'monochrome' ? { rgb: [0, 0, 0], grayscale: false, screen: 100, lineweight: null } : objectPen());
  return { kind: 'ctb', name, description: '', pens: Array.from({ length: 255 }, pen) };
}

/** 新しい STB（Normal だけ。Normal は図形のまま印刷する） */
export function newStb(name: string): PlotStyleTable {
  return { kind: 'stb', name, description: '', pens: [], styles: [{ name: 'Normal', localName: '標準', pen: objectPen() }] };
}

/** 別のものとして書き換えるための写し */
export function cloneTable(t: PlotStyleTable): PlotStyleTable {
  return structuredClone({ ...t, kind: t.kind ?? 'ctb' });
}

/** ファイル名の拡張子を、表の種類に合わせる */
export function tableFileName(name: string, kind: 'ctb' | 'stb'): string {
  const base = name.trim().replace(/\.(ctb|stb)$/i, '') || $t`新しい印刷スタイル`;
  return `${base}.${kind}`;
}

/** 色の値（32 ビット、符号付き）。オブジェクトの色は 0xC3FFFFFF、決めた色は 0xC2RRGGBB */
function colorValue(rgb: RGB | null): number {
  if (!rgb) return 0xc3ffffff | 0;
  return (0xc2000000 | (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]) | 0;
}

/** CTB・STB の中身の文字（圧縮する前） */
export function plotStyleText(t: PlotStyleTable): string {
  const stb = isStb(t);
  // 線の太さの表: 既定の表に、表にない太さを足す（0 番の 0.0 は「オブジェクトの線の太さ」）
  const lws = [...DEFAULT_LINEWEIGHTS];
  const lwIndex = (w: number | null): number => {
    if (w === null || !(w > 0)) return 0;
    let i = lws.findIndex((x) => Math.abs(x - w) < 1e-6);
    if (i < 0) i = lws.push(w) - 1;
    return i;
  };
  const q = (s: string): string => s.replace(/["\r\n]/g, ' ');
  const pen = (i: number, name: string, localName: string, p: CtbPen): string[] => {
    const c = colorValue(p.rgb);
    return [
      ` ${i}{`,
      `  name="${q(name)}`,
      `  localized_name="${q(localName)}`,
      `  description="`,
      `  color=${c}`,
      `  mode_color=${c}`,
      `  color_policy=${1 | (p.grayscale ? 2 : 0)}`,
      `  physical_pen_number=0`,
      `  virtual_pen_number=0`,
      `  screen=${Math.round(Math.min(100, Math.max(0, p.screen)))}`,
      `  linepattern_size=0.5`,
      `  linetype=31`,
      `  adaptive_linetype=TRUE`,
      `  lineweight=${lwIndex(p.lineweight)}`,
      `  fill_style=73`,
      `  end_style=4`,
      `  join_style=5`,
      ` }`,
    ];
  };
  const out = [
    `description="${q(t.description)}`,
    `aci_table_available=${stb ? 'FALSE' : 'TRUE'}`,
    `scale_factor=1.0`,
    `apply_factor=FALSE`,
    `custom_lineweight_display_units=0`,
  ];
  if (stb) {
    out.push('plot_style{');
    (t.styles ?? []).forEach((s, i) => out.push(...pen(i, s.name, s.localName, s.pen)));
    out.push('}');
  } else {
    out.push('aci_table{');
    for (let i = 0; i < 255; i++) out.push(...pen(i, `Color_${i + 1}`, `Color_${i + 1}`, t.pens[i] ?? objectPen()));
    out.push('}');
  }
  out.push('custom_lineweight_table{');
  lws.forEach((w, i) => out.push(` ${i}=${w.toFixed(4)}`));
  out.push('}');
  return out.join('\n') + '\n';
}

function adler32(b: Uint8Array): number {
  let a = 1;
  let s = 0;
  for (let i = 0; i < b.length; i++) {
    a = (a + b[i]) % 65521;
    s = (s + a) % 65521;
  }
  return ((s << 16) | a) >>> 0;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** AutoCAD・IJCAD で読める .ctb・.stb のファイルにする（文字は Shift_JIS） */
export async function writePlotStyleTable(t: PlotStyleTable): Promise<Uint8Array> {
  const raw = encodeShiftJis(plotStyleText(t));
  const comp = await deflate(raw);
  const head = new TextEncoder().encode(`PIAFILEVERSION_2.0,${isStb(t) ? 'STB' : 'CTB'}VER1,compress\r\npmzlibcodec`);
  const out = new Uint8Array(head.length + 12 + comp.length);
  out.set(head, 0);
  const v = new DataView(out.buffer);
  v.setUint32(head.length, adler32(comp), true);
  v.setUint32(head.length + 4, raw.length, true);
  v.setUint32(head.length + 8, comp.length, true);
  out.set(comp, head.length + 12);
  return out;
}
