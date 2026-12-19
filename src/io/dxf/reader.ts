/**
 * DXF 読み込み（ASCII 形式、R12〜2018 以降）。
 *
 * DXF は「グループコード（数字）」と「値」が1行ずつ交互に並ぶテキスト形式。
 *   0 SECTION / 2 HEADER … 0 ENDSEC のように区切られている。
 * 文字コードは 2007 以降が UTF-8、それより前は $DWGCODEPAGE（日本語なら ANSI_932 = Shift_JIS）。
 */
import { CadDocument, key, type Layer, type BlockDef } from '../../core/document.ts';
import { markVerticalTexts, verticalOfStyle } from '../../core/textstyle.ts';
import type { VerticalKind } from '../../core/entities.ts';
import {
  isLineweight,
  newId,
  type Entity,
  type EntityBase,
  type HatchEntity,
  type InsertEntity,
  type PolyVertex,
  type TextEntity,
  type ViewportEntity,
} from '../../core/entities.ts';
import { paperNameOf, type LayoutDef } from '../../core/layout.ts';
import { DEG, type Vec2 } from '../../core/geometry.ts';
import { LoopBuilder } from '../boundary.ts';
import { codePageToEncoding, isValidUtf8 } from '../encoding.ts';
import { $t } from '../../i18n/index.ts';

export interface ImportReport {
  format: string;
  version: string;
  encoding: string;
  /** 読み込めた図形の数（DXF の図形名ごと） */
  counts: Record<string, number>;
  /** 未対応で読み飛ばした図形の数 */
  unsupported: Record<string, number>;
  warnings: string[];
}

export const VERSION_NAMES: Record<string, string> = {
  AC1006: 'R10',
  AC1009: 'R11/R12',
  AC1012: 'R13',
  AC1014: 'R14',
  AC1015: '2000',
  AC1018: '2004',
  AC1021: '2007',
  AC1024: '2010',
  AC1027: '2013',
  AC1032: '2018',
};

interface Pair {
  code: number;
  value: string;
}

/** 1つの図形（またはテーブル項目）分のグループコードの並び */
class Rec {
  type: string;
  pairs: Pair[];
  constructor(type: string, pairs: Pair[]) {
    this.type = type;
    this.pairs = pairs;
  }
  private find(code: number): Pair | undefined {
    for (const p of this.pairs) if (p.code === code) return p;
    return undefined;
  }
  has(code: number): boolean {
    return this.find(code) !== undefined;
  }
  raw(code: number, def = ''): string {
    return this.find(code)?.value ?? def;
  }
  name(code: number, def = ''): string {
    const p = this.find(code);
    return p ? decodeDxfString(p.value.trim()) : def;
  }
  num(code: number, def = 0): number {
    const p = this.find(code);
    if (!p) return def;
    const v = parseFloat(p.value);
    return Number.isFinite(v) ? v : def;
  }
  int(code: number, def = 0): number {
    const p = this.find(code);
    if (!p) return def;
    const v = parseInt(p.value.trim(), 10);
    return Number.isFinite(v) ? v : def;
  }
  pt(code: number): Vec2 {
    return { x: this.num(code), y: this.num(code + 10) };
  }
}

/** DXF 文字列中の \U+XXXX（Unicode）と \M+nXXXX（2バイト文字）を実際の文字に戻す */
export function decodeDxfString(s: string): string {
  if (s.indexOf('\\') < 0) return s;
  return s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\M\+([1-5])([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})/g, (m, n: string, hi: string, lo: string) => {
      const enc = ({ '1': 'shift_jis', '2': 'big5', '3': 'euc-kr', '5': 'gbk' } as Record<string, string>)[n];
      if (!enc) return m;
      try {
        return new TextDecoder(enc).decode(new Uint8Array([parseInt(hi, 16), parseInt(lo, 16)]));
      } catch {
        return m;
      }
    });
}

function decodeBytes(bytes: Uint8Array): { text: string; encoding: string } {
  const sentinel = 'AutoCAD Binary DXF';
  if (bytes.length > sentinel.length && new TextDecoder('latin1').decode(bytes.subarray(0, sentinel.length)) === sentinel) {
    throw new Error($t`バイナリ形式の DXF には未対応です（ASCII 形式の DXF で保存し直してください）`);
  }
  let start = 0;
  let enc: string | null = null;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
    enc = 'utf-8';
  }
  if (!enc) {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 131072)));
    const ver = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(\S+)/.exec(head)?.[1] ?? '';
    const cp = /\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*(\S+)/.exec(head)?.[1] ?? '';
    if (ver >= 'AC1021') enc = 'utf-8';
    else enc = codePageToEncoding(cp) ?? (isValidUtf8(bytes) ? 'utf-8' : 'shift_jis');
  }
  return { text: new TextDecoder(enc).decode(bytes.subarray(start)), encoding: enc };
}

function tokenize(text: string): Pair[] {
  const lines = text.split(/\r\n|\r|\n/);
  const pairs: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i], 10);
    if (Number.isNaN(code)) {
      i -= 1; // 壊れた行を1行だけ読み飛ばして同期をとり直す
      continue;
    }
    pairs.push({ code, value: lines[i + 1] });
  }
  return pairs;
}

export function readDxf(
  data: ArrayBuffer | Uint8Array | string,
  fileName = $t`図面.dxf`,
): { doc: CadDocument; report: ImportReport } {
  const { text, encoding } =
    typeof data === 'string'
      ? { text: data, encoding: 'unicode' }
      : decodeBytes(data instanceof Uint8Array ? data : new Uint8Array(data));
  const parser = new DxfParser(tokenize(text));
  parser.parse();
  const { doc, report } = parser;
  doc.fileName = fileName;
  report.encoding = encoding;
  report.version = `${doc.header.acadVer} (${VERSION_NAMES[doc.header.acadVer] ?? $t`不明`})`;
  return { doc, report };
}

/** 印刷スタイル名がまだハンドルのままであることを示す印 */
const PS_HANDLE = '\u0000handle:';

const IGNORED = new Set(['SEQEND', 'VERTEX', 'ENDBLK']);

/** DXF の LAYOUT オブジェクトから読んだもの */
interface RawLayout {
  name: string;
  tab: number;
  /** このレイアウトのブロックの記録（*Paper_Space 等）のハンドル */
  blockRecord: string;
  handle: string;
  paperW: number;
  paperH: number;
  rot: number;
  margins: [number, number, number, number];
  limMin: Vec2 | null;
  limMax: Vec2 | null;
}

class DxfParser {
  doc = new CadDocument(false);
  report: ImportReport = { format: 'DXF', version: '', encoding: '', counts: {}, unsupported: {}, warnings: [] };
  private pairs: Pair[];
  private i = 0;
  private usedLayers = new Set<string>();

  constructor(pairs: Pair[]) {
    this.pairs = pairs;
  }

  parse(): void {
    const P = this.pairs;
    while (this.i < P.length) {
      const p = P[this.i++];
      if (p.code !== 0) continue;
      const v = p.value.trim();
      if (v === 'EOF') break;
      if (v !== 'SECTION') continue;
      const name = P[this.i]?.code === 2 ? P[this.i++].value.trim() : '';
      switch (name) {
        case 'HEADER':
          this.parseHeader();
          break;
        case 'TABLES':
          this.parseTables();
          break;
        case 'BLOCKS':
          this.parseBlocks();
          break;
        case 'ENTITIES':
          this.doc.entities.push(...this.parseEntities(new Set(['ENDSEC'])));
          break;
        case 'OBJECTS':
          this.parseObjects();
          break;
        default:
          this.skipSection();
      }
    }
    this.resolvePlotStyles();
    markVerticalTexts(this.doc, this.verticalStyles);
    this.finishLayouts();
    this.finish();
  }

  // ---- 読み取りの基本操作 -------------------------------------------------

  private readRecord(): Rec | null {
    const P = this.pairs;
    while (this.i < P.length && P[this.i].code !== 0) this.i++;
    if (this.i >= P.length) return null;
    const type = P[this.i++].value.trim();
    const start = this.i;
    while (this.i < P.length && P[this.i].code !== 0) this.i++;
    return new Rec(type, P.slice(start, this.i));
  }

  private peekType(): string | null {
    const P = this.pairs;
    let j = this.i;
    while (j < P.length && P[j].code !== 0) j++;
    return j < P.length ? P[j].value.trim() : null;
  }

  private skipSection(): void {
    const P = this.pairs;
    while (this.i < P.length) {
      const p = P[this.i++];
      if (p.code === 0 && p.value.trim() === 'ENDSEC') return;
    }
  }

  // ---- HEADER --------------------------------------------------------------

  private parseHeader(): void {
    const P = this.pairs;
    const h = this.doc.header;
    let name = '';
    while (this.i < P.length) {
      const p = P[this.i];
      if (p.code === 0) {
        if (p.value.trim() === 'ENDSEC') this.i++;
        return;
      }
      this.i++;
      if (p.code === 9) {
        name = p.value.trim();
        continue;
      }
      switch (name) {
        case '$ACADVER':
          if (p.code === 1) h.acadVer = p.value.trim();
          break;
        case '$DWGCODEPAGE':
          if (p.code === 3) h.codePage = p.value.trim();
          break;
        case '$LTSCALE':
          if (p.code === 40) h.ltScale = parseFloat(p.value) || 1;
          break;
        case '$INSUNITS':
          if (p.code === 70) h.insUnits = parseInt(p.value, 10) || 0;
          break;
        case '$PLIMMIN':
          if (p.code === 10) this.plim[0].x = parseFloat(p.value) || 0;
          if (p.code === 20) this.plim[0].y = parseFloat(p.value) || 0;
          break;
        case '$PLIMMAX':
          if (p.code === 10) this.plim[1].x = parseFloat(p.value) || 0;
          if (p.code === 20) this.plim[1].y = parseFloat(p.value) || 0;
          break;
        case '$LWDISPLAY':
          if (p.code === 290) h.lwDisplay = parseInt(p.value, 10) !== 0;
          break;
        case '$PSTYLEMODE':
          // 1 = 色従属印刷スタイル（CTB）、0 = 名前の印刷スタイル（STB）
          if (p.code === 290) h.namedPlotStyles = parseInt(p.value, 10) === 0;
          break;
      }
    }
  }

  // ---- TABLES（レイヤー・線種） ---------------------------------------------

  private parseTables(): void {
    let table = '';
    for (;;) {
      const rec = this.readRecord();
      if (!rec || rec.type === 'ENDSEC') return;
      if (rec.type === 'TABLE') table = rec.name(2).toUpperCase();
      else if (rec.type === 'ENDTAB') table = '';
      else if (table === 'LAYER' && rec.type === 'LAYER') this.addLayer(rec);
      else if (table === 'LTYPE' && rec.type === 'LTYPE') this.addLineType(rec);
      else if (table === 'STYLE' && rec.type === 'STYLE') this.addTextStyle(rec);
      else if (table === 'BLOCK_RECORD' && rec.type === 'BLOCK_RECORD') {
        const h = rec.raw(5).trim().toUpperCase();
        if (h) this.blockRecords.set(h, rec.name(2));
      }
    }
  }

  /** 縦書きの文字スタイル（スタイル名 → 縦書きの種類） */
  private verticalStyles = new Map<string, VerticalKind>();

  private addTextStyle(rec: Rec): void {
    const name = rec.name(2);
    if (!name) return;
    // TrueType の書体名は拡張データ（1001 ACAD の後の 1000）にある
    let family: string | undefined;
    for (let i = 0; i < rec.pairs.length; i++) {
      const p = rec.pairs[i];
      if (p.code === 1001 && p.value.trim().toUpperCase() === 'ACAD') {
        const next = rec.pairs[i + 1];
        if (next?.code === 1000) family = decodeDxfString(next.value.trim());
      }
    }
    const v = verticalOfStyle(rec.int(70, 0), rec.name(3), rec.name(4), family);
    if (v) this.verticalStyles.set(key(name), v);
  }

  private addLayer(rec: Rec): void {
    const name = rec.name(2) || '0';
    const c = rec.int(62, 7);
    const flags = rec.int(70, 0);
    const layer: Layer = {
      name,
      color: Math.abs(c) || 7,
      trueColor: rec.has(420) ? rec.int(420) & 0xffffff : undefined,
      lineType: rec.name(6, 'CONTINUOUS') || 'CONTINUOUS',
      visible: c >= 0,
      frozen: (flags & 1) !== 0,
      locked: (flags & 4) !== 0,
    };
    const lw = rec.int(370, -3);
    if (lw >= 0 && lw <= 211) layer.lineWeight = lw;
    this.doc.layers.set(key(name), layer);
    const lh = rec.raw(5).trim().toUpperCase();
    if (lh) this.layerHandles.set(lh, name);
    if (rec.has(390)) this.plotStyleRefs.push({ target: layer, handle: rec.raw(390).trim().toUpperCase() });
  }

  // ---- 印刷スタイル名（STB 用） ----------------------------------------------

  /** 印刷スタイル名を指しているレイヤーと、指している先（ACDBPLACEHOLDER のハンドル） */
  private plotStyleRefs: { target: Layer; handle: string }[] = [];
  /** 辞書（DICTIONARY・ACDBDICTIONARYWDFLT）: ハンドル → 項目（名前 → ハンドル） */
  private dictionaries = new Map<string, Map<string, string>>();
  private rootDictionary = '';

  private parseObjects(): void {
    for (;;) {
      const rec = this.readRecord();
      if (!rec || rec.type === 'ENDSEC') return;
      if (rec.type === 'LAYOUT') {
        this.addLayout(rec);
        continue;
      }
      if (rec.type !== 'DICTIONARY' && rec.type !== 'ACDBDICTIONARYWDFLT') continue;
      const handle = rec.raw(5).trim().toUpperCase();
      const entries = new Map<string, string>();
      let name: string | null = null;
      for (const p of rec.pairs) {
        if (p.code === 3) name = decodeDxfString(p.value.trim());
        else if ((p.code === 350 || p.code === 360) && name !== null) {
          entries.set(name, p.value.trim().toUpperCase());
          name = null;
        }
      }
      if (!this.rootDictionary && rec.type === 'DICTIONARY') this.rootDictionary = handle;
      this.dictionaries.set(handle, entries);
    }
  }

  /** 印刷スタイルのハンドルを名前にする（辞書 ACAD_PLOTSTYLENAME の項目） */
  private resolvePlotStyles(): void {
    const root = this.dictionaries.get(this.rootDictionary);
    const dictHandle = root ? [...root].find(([k]) => k.toUpperCase() === 'ACAD_PLOTSTYLENAME')?.[1] : undefined;
    const names = new Map<string, string>();
    for (const [name, h] of this.dictionaries.get(dictHandle ?? '') ?? []) names.set(h, name);
    for (const { target, handle } of this.plotStyleRefs) {
      const name = names.get(handle);
      // 「Normal」はレイヤーの既定（指定なしと同じ）。AutoCAD はすべてのレイヤーに書くので、名前としては残さない
      if (name && key(name) !== 'NORMAL') target.plotStyle = name;
    }
    const fix = (list: Entity[]): void => {
      for (const e of list) {
        if (e.plotStyle?.startsWith(PS_HANDLE)) {
          const name = names.get(e.plotStyle.slice(PS_HANDLE.length));
          if (name) e.plotStyle = name;
          else delete e.plotStyle;
        }
        if (e.type === 'insert') fix(e.attribs);
      }
    };
    fix(this.doc.entities);
    for (const b of this.doc.blocks.values()) fix(b.entities);
  }

  private addLineType(rec: Rec): void {
    const name = rec.name(2);
    const u = name.toUpperCase();
    if (!name || u === 'BYLAYER' || u === 'BYBLOCK') return;
    const pattern = rec.pairs.filter((p) => p.code === 49).map((p) => parseFloat(p.value) || 0);
    this.doc.lineTypes.set(key(name), { name, description: decodeDxfString(rec.raw(3)), pattern });
  }

  // ---- BLOCKS --------------------------------------------------------------

  private parseBlocks(): void {
    for (;;) {
      const rec = this.readRecord();
      if (!rec || rec.type === 'ENDSEC') return;
      if (rec.type !== 'BLOCK') continue;
      const name = rec.name(2) || rec.name(3);
      const flags = rec.int(70, 0);
      const base = rec.pt(10);
      const ents = this.parseEntities(new Set(['ENDBLK', 'ENDSEC']));
      const ended = this.lastEnd === 'ENDSEC';
      const isLayout = /^[*$](model|paper)_space/i.test(name);
      // レイアウトのブロック（*Paper_Space0 など）の図形は、あとでそのレイアウトの図形にする
      if (/^[*$]paper_space/i.test(name)) this.paperBlocks.push({ name, owner: rec.raw(330).trim().toUpperCase(), entities: ents });
      if (!isLayout) {
        const b: BlockDef = { name, base, flags, entities: flags & 4 ? [] : ents };
        // 外部参照（4）は、1 番に参照先の場所がある
        if (flags & 4) b.xref = { path: decodeDxfString(rec.raw(1).trim()), overlay: (flags & 8) !== 0, status: 'pending' };
        this.doc.blocks.set(key(name), b);
      }
      if (ended) return;
    }
  }

  private lastEnd = '';

  // ---- ENTITIES ------------------------------------------------------------

  private parseEntities(end: Set<string>): Entity[] {
    const out: Entity[] = [];
    for (;;) {
      const rec = this.readRecord();
      if (!rec) break;
      if (end.has(rec.type)) {
        this.lastEnd = rec.type;
        break;
      }
      let ent: Entity | Entity[] | null;
      if (rec.type === 'POLYLINE') {
        const verts: Rec[] = [];
        while (this.peekType() === 'VERTEX') verts.push(this.readRecord()!);
        if (this.peekType() === 'SEQEND') this.readRecord();
        ent = this.polyline(rec, verts);
      } else if (rec.type === 'INSERT') {
        const attrs: Rec[] = [];
        while (this.peekType() === 'ATTRIB') attrs.push(this.readRecord()!);
        if (attrs.length && this.peekType() === 'SEQEND') this.readRecord();
        ent = this.insert(rec, attrs);
      } else if (IGNORED.has(rec.type)) {
        continue;
      } else {
        ent = this.convert(rec);
      }
      if (ent === null) {
        this.report.unsupported[rec.type] = (this.report.unsupported[rec.type] ?? 0) + 1;
        continue;
      }
      this.report.counts[rec.type] = (this.report.counts[rec.type] ?? 0) + 1;
      if (Array.isArray(ent)) out.push(...ent);
      else out.push(ent);
    }
    return out;
  }

  // ---- レイアウト・ビューポート ------------------------------------------------

  /** 用紙の範囲（ヘッダーの $PLIMMIN・$PLIMMAX。R12 のペーパー空間の用紙） */
  private plim: [Vec2, Vec2] = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  /** ブロックの記録: ハンドル → 名前 */
  private blockRecords = new Map<string, string>();
  /** レイヤー: ハンドル → 名前（ビューポートだけで非表示にするレイヤー 331 番に使う） */
  private layerHandles = new Map<string, string>();
  private rawLayouts: RawLayout[] = [];
  private paperBlocks: { name: string; owner: string; entities: Entity[] }[] = [];
  /** ビューポートの番号（69 番。1 は用紙全体を表すもので、表示しない）と、非表示レイヤーのハンドル */
  private vpInfo = new Map<ViewportEntity, { id: number; frozen: string[] }>();

  private addLayout(rec: Rec): void {
    const p330 = rec.pairs.filter((p) => p.code === 330).map((p) => p.value.trim().toUpperCase());
    const pt = (code: number): Vec2 | null => (rec.has(code) ? rec.pt(code) : null);
    this.rawLayouts.push({
      // 1 番は 2 つある（初めは印刷の設定の名前、あとがレイアウトの名前）
      name: decodeDxfString((rec.pairs.filter((p) => p.code === 1).pop()?.value ?? '').trim()),
      tab: rec.int(71, 0),
      blockRecord: p330[p330.length - 1] ?? '',
      handle: rec.raw(5).trim().toUpperCase(),
      paperW: rec.num(44),
      paperH: rec.num(45),
      rot: rec.int(73, 0),
      margins: [rec.num(40), rec.num(41), rec.num(42), rec.num(43)],
      limMin: pt(10),
      limMax: pt(11),
    });
  }

  private viewport(rec: Rec, b: EntityBase): ViewportEntity | null {
    const w = rec.num(40);
    const h = rec.num(41);
    if (!(w > 0 && h > 0)) return null;
    const status = rec.int(68, 1);
    const v: ViewportEntity = {
      ...b,
      paperSpace: true,
      type: 'viewport',
      c: rec.pt(10),
      w,
      h,
      viewCenter: { x: 0, y: 0 },
      viewHeight: h,
      twist: 0,
      on: status !== 0,
    };
    let frozen: string[] = [];
    if (rec.has(12) || rec.has(45)) {
      // R2000 以降
      // 12 番は、ターゲット（17 番）からの位置
      const c12 = rec.pt(12);
      const t = rec.has(17) ? rec.pt(17) : { x: 0, y: 0 };
      v.viewCenter = { x: c12.x + t.x, y: c12.y + t.y };
      v.viewHeight = rec.num(45, h) || h;
      v.twist = rec.num(51) * DEG;
      const flags = rec.int(90, 0);
      if (flags & 131072) v.on = false;
      if (flags & 16384) v.locked = true;
      frozen = rec.pairs.filter((p) => p.code === 331).map((p) => p.value.trim().toUpperCase());
    } else {
      // R12: 拡張データ（ACAD の MVIEW）に表示の情報がある
      const i = rec.pairs.findIndex((p) => p.code === 1000 && p.value.trim().toUpperCase() === 'MVIEW');
      if (i >= 0) {
        const after = rec.pairs.slice(i + 1);
        const nums = after.filter((p) => p.code === 1040).map((p) => parseFloat(p.value) || 0);
        if (nums.length >= 4) {
          v.twist = nums[0] * DEG;
          v.viewHeight = nums[1] || h;
          v.viewCenter = { x: nums[2], y: nums[3] };
        }
        const names = after.filter((p) => p.code === 1003).map((p) => decodeDxfString(p.value.trim()));
        if (names.length) v.frozenLayers = names;
      }
    }
    this.vpInfo.set(v, { id: rec.int(69, 0), frozen });
    return v;
  }

  /** 読み込んだレイアウトを図面にまとめる（ペーパー空間の図形をレイアウトに振り分け、用紙を決める） */
  private finishLayouts(): void {
    const doc = this.doc;
    for (const [v, info] of this.vpInfo) {
      const names = info.frozen.map((h) => this.layerHandles.get(h)).filter((n): n is string => !!n);
      if (names.length) v.frozenLayers = names;
    }
    const paperOf = (r: RawLayout | null): LayoutDef => {
      const name = r?.name || $t`レイアウト1`;
      let W = 0;
      let H = 0;
      if (r && r.paperW > 0 && r.paperH > 0) {
        const swap = r.rot === 1 || r.rot === 3;
        W = swap ? r.paperH : r.paperW;
        H = swap ? r.paperW : r.paperH;
      }
      const lim = r ? (r.limMin && r.limMax ? [r.limMin, r.limMax] : null) : this.plim;
      const lw = lim ? lim[1].x - lim[0].x : 0;
      const lh = lim ? lim[1].y - lim[0].y : 0;
      let x = 0;
      let y = 0;
      if (W > 0 && lim && Math.abs(lw - W) < 1 && Math.abs(lh - H) < 1) ({ x, y } = lim[0]);
      else if (W > 0 && r) {
        x = -r.margins[0];
        y = -r.margins[1];
      } else if (lw > 1 && lh > 1 && lim) {
        W = lw;
        H = lh;
        ({ x, y } = lim[0]);
      } else {
        W = 420;
        H = 297;
      }
      return { name, paperW: W, paperH: H, paperX: x, paperY: y, paperName: paperNameOf(W, H) };
    };
    const raws = this.rawLayouts
      .filter((r) => !/^[*$]model_space/i.test(this.blockRecords.get(r.blockRecord) ?? '') && r.name.toUpperCase() !== 'MODEL')
      .sort((a, b) => a.tab - b.tab);
    const recName = (r: RawLayout): string => this.blockRecords.get(r.blockRecord) ?? '';
    const active = raws.find((r) => /^[*$]paper_space$/i.test(recName(r))) ?? null;
    const hasPaper = doc.entities.some((e) => e.paperSpace) || this.paperBlocks.some((b) => b.entities.length);
    if (!raws.length && !hasPaper) return;
    doc.layouts = raws.length ? raws.map(paperOf) : [paperOf(null)];
    const activeName = (active ? paperOf(active) : doc.layouts[0]).name;
    let activeCount = 0;
    for (const e of doc.entities) if (e.paperSpace) {
      e.layout = activeName;
      activeCount++;
    }
    for (const pb of this.paperBlocks) {
      if (/^[*$]paper_space$/i.test(pb.name)) {
        // 今のレイアウトの図形はふつう ENTITIES にある。ブロックにもあれば重ねない
        if (activeCount) continue;
        for (const e of pb.entities) doc.entities.push(Object.assign(e, { paperSpace: true, layout: activeName }));
        continue;
      }
      const owner = raws.find((r) => r.blockRecord === pb.owner || recName(r).toUpperCase() === pb.name.toUpperCase());
      if (!owner) continue;
      for (const e of pb.entities) doc.entities.push(Object.assign(e, { paperSpace: true, layout: owner.name }));
    }
    // 用紙全体を表すビューポート（番号 1、またはレイアウトの最初の大きなもの）は除く
    const drop = new Set<Entity>();
    for (const L of doc.layouts) {
      const vps = doc.entities.filter((e): e is ViewportEntity => e.type === 'viewport' && e.layout === L.name);
      vps.forEach((v, i) => {
        const id = this.vpInfo.get(v)?.id ?? 0;
        const big = v.w * v.h >= 0.8 * L.paperW * L.paperH;
        if (id === 1 || (i === 0 && big)) drop.add(v);
      });
    }
    if (drop.size) doc.entities = doc.entities.filter((e) => !drop.has(e));
  }

  private base(rec: Rec): EntityBase {
    let lt = rec.name(6, 'BYLAYER') || 'BYLAYER';
    const ltu = lt.toUpperCase();
    if (ltu === 'BYLAYER' || ltu === 'BYBLOCK') lt = ltu;
    let color = rec.int(62, 256);
    if (color < 0 || color > 256) color = 256;
    const b: EntityBase = {
      id: newId(),
      layer: rec.name(8, '0') || '0',
      color,
      lineType: lt,
      lineTypeScale: rec.num(48, 1) || 1,
    };
    if (rec.has(420)) b.trueColor = rec.int(420) & 0xffffff;
    if (rec.int(67, 0) === 1) b.paperSpace = true;
    // 線の太さ（1/100 mm）。-1 = ByLayer は省略する
    const lw = rec.int(370, -1);
    if (lw !== -1 && isLineweight(lw)) b.lineWeight = lw;
    // 印刷スタイル: 380 = 0 ByLayer・1 ByBlock・2 辞書の既定・3 名前で指定（390 が指す先）
    const pst = rec.int(380, 0);
    if (pst === 1) b.plotStyle = 'BYBLOCK';
    // 名前は OBJECTS（ファイルの後ろの方）にあるので、いったんハンドルの印を付けておき、最後に名前にする
    else if (rec.has(390)) b.plotStyle = PS_HANDLE + rec.raw(390).trim().toUpperCase();
    this.usedLayers.add(b.layer);
    return b;
  }

  /** 押し出し方向が (0,0,-1) の図形（鏡像コピーでよく発生）を XY 平面に直す */
  private flip(rec: Rec): boolean {
    return rec.num(230, 1) < 0;
  }

  private convert(rec: Rec): Entity | Entity[] | null {
    const b = this.base(rec);
    if (rec.type === 'VIEWPORT') return this.viewport(rec, b);
    const flip = this.flip(rec);
    const fx = (p: Vec2): Vec2 => (flip ? { x: -p.x, y: p.y } : p);
    switch (rec.type) {
      case 'LINE':
        return { ...b, type: 'line', p1: rec.pt(10), p2: rec.pt(11) };
      case 'POINT':
        return { ...b, type: 'point', p: rec.pt(10) };
      case 'CIRCLE':
        return { ...b, type: 'circle', c: fx(rec.pt(10)), r: rec.num(40) };
      case 'ARC': {
        let a0 = rec.num(50) * DEG;
        let a1 = rec.num(51) * DEG;
        if (flip) [a0, a1] = [Math.PI - a1, Math.PI - a0];
        return { ...b, type: 'arc', c: fx(rec.pt(10)), r: rec.num(40), a0, a1 };
      }
      case 'LWPOLYLINE': {
        const vs: PolyVertex[] = [];
        for (const p of rec.pairs) {
          if (p.code === 10) vs.push({ x: parseFloat(p.value) || 0, y: 0, bulge: 0 });
          else if (p.code === 20 && vs.length) vs[vs.length - 1].y = parseFloat(p.value) || 0;
          else if (p.code === 42 && vs.length) vs[vs.length - 1].bulge = parseFloat(p.value) || 0;
        }
        if (flip) for (const v of vs) {
          v.x = -v.x;
          v.bulge = -v.bulge;
        }
        return { ...b, type: 'polyline', vertices: vs, closed: (rec.int(70) & 1) !== 0, width: rec.num(43) };
      }
      case 'TEXT':
        return this.text(rec, b, fx);
      case 'ATTDEF': {
        // 属性定義: 1 = 既定値、2 = タグ、3 = プロンプト、70 = モード
        const t = this.text(rec, b, fx, true);
        delete t.invisible;
        t.attdef = { prompt: decodeDxfString(rec.raw(3)), flags: rec.int(70) };
        return t;
      }
      case 'MTEXT': {
        let value = '';
        for (const p of rec.pairs) if (p.code === 3) value += p.value;
        value = decodeDxfString(value + rec.raw(1));
        const rotation = rec.has(11) ? Math.atan2(rec.num(21), rec.num(11)) : rec.num(50);
        return {
          ...b,
          type: 'mtext',
          p: fx(rec.pt(10)),
          height: rec.num(40, 2.5),
          rotation,
          width: rec.num(41),
          value,
          attachment: rec.int(71, 1) || 1,
          lineSpacing: rec.num(44, 1) || 1,
          style: rec.name(7, 'STANDARD'),
        };
      }
      case 'ELLIPSE': {
        let t0 = rec.num(41);
        let t1 = rec.num(42, Math.PI * 2);
        if (flip) [t0, t1] = [-t1, -t0];
        return { ...b, type: 'ellipse', c: rec.pt(10), major: rec.pt(11), ratio: rec.num(40, 1), t0, t1 };
      }
      case 'SPLINE': {
        const ctrl: Vec2[] = [];
        const fit: Vec2[] = [];
        const knots: number[] = [];
        const weights: number[] = [];
        for (const p of rec.pairs) {
          const v = parseFloat(p.value) || 0;
          if (p.code === 10) ctrl.push({ x: v, y: 0 });
          else if (p.code === 20 && ctrl.length) ctrl[ctrl.length - 1].y = v;
          else if (p.code === 11) fit.push({ x: v, y: 0 });
          else if (p.code === 21 && fit.length) fit[fit.length - 1].y = v;
          else if (p.code === 40) knots.push(v);
          else if (p.code === 41) weights.push(v);
        }
        return {
          ...b,
          type: 'spline',
          degree: rec.int(71, 3),
          controlPoints: ctrl,
          knots,
          weights,
          fitPoints: fit,
          closed: (rec.int(70) & 1) !== 0,
        };
      }
      case 'SOLID':
      case 'TRACE': {
        const pts = [rec.pt(10), rec.pt(11), rec.pt(12), rec.has(13) ? rec.pt(13) : rec.pt(12)].map(fx);
        return { ...b, type: 'solid', pts };
      }
      case '3DFACE': {
        const pts = [rec.pt(10), rec.pt(11), rec.pt(12), rec.has(13) ? rec.pt(13) : rec.pt(12)];
        return { ...b, type: 'polyline', vertices: pts.map((p) => ({ ...p, bulge: 0 })), closed: true, width: 0 };
      }
      case 'LEADER': {
        const vs: PolyVertex[] = [];
        for (const p of rec.pairs) {
          if (p.code === 10) vs.push({ x: parseFloat(p.value) || 0, y: 0, bulge: 0 });
          else if (p.code === 20 && vs.length) vs[vs.length - 1].y = parseFloat(p.value) || 0;
        }
        return { ...b, type: 'polyline', vertices: vs, closed: false, width: 0 };
      }
      case 'DIMENSION':
      case 'ARC_DIMENSION':
      case 'LARGE_RADIAL_DIMENSION':
        return {
          ...b,
          type: 'dimension',
          block: rec.name(2),
          dimType: rec.int(70),
          defPoint: rec.pt(10),
          textPoint: fx(rec.pt(11)),
          p13: rec.pt(13),
          p14: rec.pt(14),
          p15: rec.pt(15),
          angle: rec.num(50) * DEG,
          text: decodeDxfString(rec.raw(1)),
          measurement: rec.num(42),
          style: rec.name(3, 'STANDARD'),
        };
      case 'HATCH':
        return this.hatch(rec, b);
      default:
        return null;
    }
  }

  private text(rec: Rec, b: EntityBase, fx: (p: Vec2) => Vec2, attrib = false): TextEntity {
    const t: TextEntity = {
      ...b,
      type: 'text',
      p: fx(rec.pt(10)),
      height: rec.num(40, 2.5),
      rotation: rec.num(50) * DEG,
      value: decodeDxfString(rec.raw(1)),
      widthFactor: rec.num(41, 1) || 1,
      oblique: rec.num(51) * DEG,
      hAlign: rec.int(72),
      vAlign: attrib ? rec.int(74) : rec.int(73),
      style: rec.name(7, 'STANDARD'),
    };
    if (rec.has(11)) t.p2 = fx(rec.pt(11));
    if (attrib) {
      t.tag = rec.name(2);
      if (rec.int(70) & 1) t.invisible = true;
    }
    return t;
  }

  private polyline(rec: Rec, verts: Rec[]): Entity | null {
    const b = this.base(rec);
    const flags = rec.int(70);
    if (flags & (16 | 64)) return null; // 3Dメッシュ・ポリフェイスメッシュは未対応
    const is3d = (flags & 8) !== 0;
    const flip = !is3d && this.flip(rec);
    const vs: PolyVertex[] = [];
    for (const v of verts) {
      if (v.int(70) & 16) continue; // スプラインのフレーム制御点
      const p = v.pt(10);
      vs.push({ x: flip ? -p.x : p.x, y: p.y, bulge: (flip ? -1 : 1) * v.num(42) });
    }
    return { ...b, type: 'polyline', vertices: vs, closed: (flags & 1) !== 0, width: rec.num(40) };
  }

  private insert(rec: Rec, attrs: Rec[]): InsertEntity {
    const b = this.base(rec);
    const flip = this.flip(rec);
    const p = rec.pt(10);
    const ins: InsertEntity = {
      ...b,
      type: 'insert',
      block: rec.name(2),
      p: flip ? { x: -p.x, y: p.y } : p,
      sx: rec.num(41, 1) || 1,
      sy: rec.num(42, 1) || 1,
      rotation: rec.num(50) * DEG,
      cols: Math.max(1, rec.int(70, 1)),
      rows: Math.max(1, rec.int(71, 1)),
      colSpacing: rec.num(44),
      rowSpacing: rec.num(45),
      attribs: [],
    };
    if (flip) {
      ins.rotation = -ins.rotation;
      ins.sx = -ins.sx;
      ins.colSpacing = -ins.colSpacing;
    }
    for (const a of attrs) {
      const ab = this.base(a);
      const af = this.flip(a);
      ins.attribs.push(this.text(a, ab, (q) => (af ? { x: -q.x, y: q.y } : q), true));
    }
    return ins;
  }

  /** HATCH は境界・模様のデータが順番に並ぶので、先頭から順に読む */
  private hatch(rec: Rec, b: EntityBase): HatchEntity {
    const P = rec.pairs;
    let i = 0;
    const h: HatchEntity = {
      ...b,
      type: 'hatch',
      pattern: '',
      solid: false,
      loops: [],
      patternLines: [],
      patternAngle: 0,
      patternScale: 1,
    };
    const take = (code: number): number | undefined => {
      if (i < P.length && P[i].code === code) return parseFloat(P[i++].value) || 0;
      return undefined;
    };
    const takePt = (cx: number): Vec2 => {
      const x = take(cx) ?? 0;
      const y = take(cx + 10) ?? 0;
      return { x, y };
    };
    while (i < P.length && P[i].code !== 91) {
      const p = P[i++];
      if (p.code === 2) h.pattern = p.value.trim();
      else if (p.code === 70) h.solid = parseInt(p.value, 10) === 1;
    }
    if (i >= P.length) return h;
    const nPaths = parseInt(P[i++].value, 10) || 0;

    for (let k = 0; k < nPaths && i < P.length; k++) {
      while (i < P.length && P[i].code !== 92) i++;
      if (i >= P.length) break;
      const flags = parseInt(P[i++].value, 10) || 0;
      const lb = new LoopBuilder();

      if (flags & 2) {
        // ポリライン境界
        take(72);
        take(73);
        const n = take(93) ?? 0;
        const vs: PolyVertex[] = [];
        for (let v = 0; v < n && i < P.length; v++) {
          const q = takePt(10);
          vs.push({ ...q, bulge: take(42) ?? 0 });
        }
        lb.polyline(vs);
      } else {
        // 線分・円弧・楕円弧・スプラインの辺の集まり
        const nEdges = take(93) ?? 0;
        for (let ed = 0; ed < nEdges && i < P.length; ed++) {
          const et = take(72) ?? 0;
          if (et === 1) {
            lb.push(takePt(10));
            lb.push(takePt(11));
          } else if (et === 2) {
            const c = takePt(10);
            const r = take(40) ?? 0;
            const s = (take(50) ?? 0) * DEG;
            const e = (take(51) ?? 0) * DEG;
            lb.arc(c, r, s, e, (take(73) ?? 1) !== 0);
          } else if (et === 3) {
            const c = takePt(10);
            const mj = takePt(11);
            const ratio = take(40) ?? 1;
            const s = (take(50) ?? 0) * DEG;
            const e = (take(51) ?? 0) * DEG;
            lb.ellipse(c, mj, ratio, s, e, (take(73) ?? 1) !== 0);
          } else if (et === 4) {
            const degree = take(94) ?? 3;
            take(73);
            take(74);
            const nk = take(95) ?? 0;
            const nc = take(96) ?? 0;
            const knots: number[] = [];
            for (let j = 0; j < nk; j++) knots.push(take(40) ?? 0);
            const ctrl: Vec2[] = [];
            const weights: number[] = [];
            for (let j = 0; j < nc; j++) {
              ctrl.push(takePt(10));
              const w = take(42);
              if (w !== undefined) weights.push(w);
            }
            const nf = take(97) ?? 0;
            const fit: Vec2[] = [];
            for (let j = 0; j < nf; j++) fit.push(takePt(11));
            takePt(12);
            takePt(13);
            lb.spline(degree, knots, ctrl, weights, fit);
          } else {
            break;
          }
        }
      }
      const ns = take(97) ?? 0;
      for (let s = 0; s < ns && i < P.length && P[i].code === 330; s++) i++;
      const loop = lb.finish();
      if (loop) h.loops.push(loop);
    }

    while (i < P.length) {
      const p = P[i++];
      if (p.code === 52) h.patternAngle = (parseFloat(p.value) || 0) * DEG;
      else if (p.code === 41) h.patternScale = parseFloat(p.value) || 1;
      else if (p.code === 78) {
        const n = parseInt(p.value, 10) || 0;
        for (let k = 0; k < n && i < P.length; k++) {
          const angle = (take(53) ?? 0) * DEG;
          const base = { x: take(43) ?? 0, y: take(44) ?? 0 };
          const offset = { x: take(45) ?? 0, y: take(46) ?? 0 };
          const nd = take(79) ?? 0;
          const dashes: number[] = [];
          for (let d = 0; d < nd; d++) dashes.push(take(49) ?? 0);
          h.patternLines.push({ angle, base, offset, dashes });
        }
      }
    }

    if (this.flip(rec)) {
      h.loops = h.loops.map((l) => l.map((q) => ({ x: -q.x, y: q.y })));
      h.patternLines = h.patternLines.map((pl) => ({
        angle: Math.PI - pl.angle,
        base: { x: -pl.base.x, y: pl.base.y },
        offset: { x: -pl.offset.x, y: pl.offset.y },
        dashes: pl.dashes,
      }));
    }
    if (!h.solid && h.patternLines.length === 0 && /^SOLID$/i.test(h.pattern)) h.solid = true;
    return h;
  }

  private finish(): void {
    const doc = this.doc;
    const addLayers = (list: Entity[]) => {
      for (const e of list) {
        if (!doc.getLayer(e.layer)) doc.ensureLayer(e.layer);
        if (e.type === 'insert') for (const a of e.attribs) if (!doc.getLayer(a.layer)) doc.ensureLayer(a.layer);
      }
    };
    addLayers(doc.entities);
    for (const b of doc.blocks.values()) addLayers(b.entities);
    if (!doc.getLineType('CONTINUOUS')) doc.lineTypes.set('CONTINUOUS', { name: 'CONTINUOUS', description: '実線', pattern: [] });
    const missing = new Set<string>();
    for (const e of doc.entities) if (e.type === 'insert' && !doc.getBlock(e.block)) missing.add(e.block);
    if (missing.size) this.report.warnings.push($t`定義が見つからないブロック: ${[...missing].slice(0, 5).join(', ')}`);
  }
}
