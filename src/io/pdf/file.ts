/**
 * PDF ファイルの骨組みの読み取り: 目次（xref の表・xref ストリーム）、オブジェクト、オブジェクトストリーム、ページの木。
 *
 * 目次が壊れている・ずれているファイルも多いので、そのときはファイル全体から「N G obj」を探して目次を作り直す。
 */
import { decodeStream } from './filters.ts';
import { isDict, isName, Lexer, nameOf, numOf, PName, PRef, PStream, type PDict, type PValue } from './objects.ts';
import { $t } from '../../i18n/index.ts';

type XrefEntry = { kind: 0 } | { kind: 1; offset: number } | { kind: 2; stm: number; idx: number };

export interface PdfPage {
  /** 0 から数えたページの番号 */
  index: number;
  dict: PDict;
  resources: PDict;
  /** 見える範囲（CropBox と MediaBox の重なり）[左, 下, 右, 上]（pt） */
  box: [number, number, number, number];
  /** 表示するときの回転（時計回り 0・90・180・270） */
  rotate: number;
}

const EMPTY: PDict = new Map();

/** バイト列を 1 バイト 1 文字の文字列にする（探すときに使う） */
function latinString(b: Uint8Array, s = 0, e = b.length): string {
  const parts: string[] = [];
  for (let i = s; i < e; i += 8192) parts.push(String.fromCharCode(...b.subarray(i, Math.min(e, i + 8192))));
  return parts.join('');
}

export class PdfFile {
  readonly bytes: Uint8Array;
  /** PDF の版（1.4 など） */
  readonly version: string;
  trailer: PDict = new Map();
  /** 目次が壊れていて、作り直して読んだか */
  repaired = false;

  private xref = new Map<number, XrefEntry>();
  private cache = new Map<number, PValue>();
  private decoded = new WeakMap<PStream, Uint8Array | null>();
  private objStm = new Map<number, { offsets: number[]; nums: number[]; data: Uint8Array; first: number } | null>();
  private rebuilt = false;
  private headerOffset: number;
  private textCache: string | null = null;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    const head = latinString(bytes, 0, Math.min(bytes.length, 1024));
    const h = head.indexOf('%PDF-');
    if (h < 0) throw new Error($t`PDF ではありません（先頭に %PDF- がありません）`);
    this.headerOffset = h;
    this.version = /%PDF-(\d+\.\d+)/.exec(head)?.[1] ?? '';
    let ok = false;
    try {
      ok = this.readXref();
    } catch {
      ok = false;
    }
    if (!ok || !isDict(this.resolve(this.trailer.get('Root') ?? null))) this.rebuild();
  }

  /** ファイル全体の文字列（探すとき用。必要になってから作る） */
  private text(): string {
    this.textCache ??= latinString(this.bytes);
    return this.textCache;
  }

  // -------------------------------------------------------------------------
  // 目次
  // -------------------------------------------------------------------------

  private readXref(): boolean {
    const b = this.bytes;
    const tailStart = Math.max(0, b.length - 4096);
    const tail = latinString(b, tailStart);
    const i = tail.lastIndexOf('startxref');
    if (i < 0) return false;
    const lx = new Lexer(b, tailStart + i + 9, false);
    let off: PValue | undefined = lx.value();
    const seen = new Set<number>();
    let first = true;
    while (typeof off === 'number' && !seen.has(off)) {
      seen.add(off);
      const t: PDict | null = this.readSection(off) ?? (this.headerOffset ? this.readSection(off + this.headerOffset) : null);
      if (!t) return false;
      if (first) {
        this.trailer = new Map(t);
        first = false;
      } else {
        for (const k of ['Root', 'Info', 'Encrypt', 'ID']) if (!this.trailer.has(k) && t.has(k)) this.trailer.set(k, t.get(k)!);
      }
      // 「ハイブリッド」形式: 表の続きが xref ストリームにある
      const xs = t.get('XRefStm');
      if (typeof xs === 'number') this.readSection(xs);
      off = t.get('Prev');
    }
    return this.trailer.has('Root');
  }

  /** off にある目次（表か xref ストリーム）を読み、トレーラーの辞書を返す */
  private readSection(off: number): PDict | null {
    const b = this.bytes;
    if (!(off >= 0 && off < b.length)) return null;
    const lx = new Lexer(b, off);
    const t: string | PValue | undefined = lx.next();
    if (t === 'xref') {
      for (;;) {
        const a = lx.next();
        if (a === 'trailer') {
          const d = lx.value();
          return isDict(d) ? d : new Map();
        }
        if (typeof a !== 'number') return null;
        const count = lx.next();
        if (typeof count !== 'number') return null;
        for (let k = 0; k < count; k++) {
          const o = lx.next();
          lx.next();
          const f = lx.next();
          if (typeof o !== 'number') return null;
          const num = a + k;
          if (this.xref.has(num)) continue;
          if (f === 'n' && o > 0) this.xref.set(num, { kind: 1, offset: o });
          else if (f === 'f') this.xref.set(num, { kind: 0 });
        }
      }
    }
    if (typeof t === 'number') {
      const r = this.parseIndirectAt(off);
      if (!r || !(r.value instanceof PStream) || !isName(r.value.dict.get('Type'), 'XRef')) return null;
      this.readXrefStream(r.value);
      return r.value.dict;
    }
    return null;
  }

  private readXrefStream(s: PStream): void {
    const d = s.dict;
    const w = (this.resolve(d.get('W') ?? null) as PValue[] | null) ?? [];
    if (!Array.isArray(w) || w.length < 3) return;
    const [w0, w1, w2] = w.map((x) => numOf(this.resolve(x)));
    const size = numOf(this.resolve(d.get('Size') ?? 0));
    const idx = this.resolve(d.get('Index') ?? null);
    const ranges = Array.isArray(idx) ? idx.map((x) => numOf(this.resolve(x))) : [0, size];
    const data = this.decode(s);
    if (!data) return;
    let p = 0;
    const read = (n: number): number => {
      let v = 0;
      for (let k = 0; k < n; k++) v = v * 256 + (data[p++] ?? 0);
      return v;
    };
    const rowLen = w0 + w1 + w2;
    for (let r = 0; r + 1 < ranges.length; r += 2) {
      const start = ranges[r];
      const count = ranges[r + 1];
      for (let k = 0; k < count && p + rowLen <= data.length; k++) {
        const type = w0 ? read(w0) : 1;
        const f2 = read(w1);
        const f3 = read(w2);
        const num = start + k;
        if (this.xref.has(num)) continue;
        if (type === 1) this.xref.set(num, { kind: 1, offset: f2 });
        else if (type === 2) this.xref.set(num, { kind: 2, stm: f2, idx: f3 });
        else this.xref.set(num, { kind: 0 });
      }
    }
  }

  /** 目次を、ファイル全体から「N G obj」を探して作り直す */
  private rebuild(): void {
    if (this.rebuilt) return;
    this.rebuilt = true;
    this.repaired = true;
    const text = this.text();
    const xref = new Map<number, XrefEntry>();
    const special: number[] = [];
    const re = /(?<![0-9])(\d+)[ \t\r\n\f\0]+(\d+)[ \t\r\n\f\0]+obj(?![A-Za-z])/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const num = Number(m[1]);
      xref.set(num, { kind: 1, offset: m.index });
      const peek = text.slice(m.index, m.index + 400);
      if (/\/(ObjStm|XRef|Catalog)\b/.test(peek)) special.push(num);
    }
    this.xref = xref;
    this.cache.clear();
    this.objStm.clear();
    const trailer: PDict = new Map();
    // 表の形式のトレーラー
    for (let i = text.indexOf('trailer'); i >= 0; i = text.indexOf('trailer', i + 7)) {
      const d = new Lexer(this.bytes, i + 7).value();
      if (isDict(d)) for (const k of ['Root', 'Info', 'Encrypt', 'ID']) if (d.has(k)) trailer.set(k, d.get(k)!);
    }
    for (const num of special) {
      const v = this.getObject(num);
      if (v instanceof PStream && isName(v.dict.get('Type'), 'ObjStm')) {
        const info = this.objStmInfo(num);
        if (info) info.nums.forEach((n, i) => xref.has(n) || xref.set(n, { kind: 2, stm: num, idx: i }));
      } else if (v instanceof PStream && isName(v.dict.get('Type'), 'XRef')) {
        for (const k of ['Root', 'Info', 'Encrypt', 'ID']) if (!trailer.has(k) && v.dict.has(k)) trailer.set(k, v.dict.get(k)!);
      }
    }
    // 根（Catalog）が見つからなければ、Type /Catalog のオブジェクトを探す
    if (!isDict(this.resolve(trailer.get('Root') ?? null))) {
      for (const [num, e] of xref) {
        if (e.kind === 0) continue;
        const v = this.getObject(num);
        if (isDict(v) && isName(v.get('Type'), 'Catalog')) {
          trailer.set('Root', new PRef(num, 0));
          break;
        }
      }
    }
    if (this.trailer.has('Encrypt') && !trailer.has('Encrypt')) trailer.set('Encrypt', this.trailer.get('Encrypt')!);
    this.trailer = trailer;
  }

  // -------------------------------------------------------------------------
  // オブジェクト
  // -------------------------------------------------------------------------

  /** off にある「N G obj … endobj」を読む */
  private parseIndirectAt(off: number): { num: number; value: PValue } | null {
    const b = this.bytes;
    if (!(off >= 0 && off < b.length)) return null;
    const lx = new Lexer(b, off);
    const num = lx.next();
    const gen = lx.next();
    const kw = lx.next();
    if (typeof num !== 'number' || typeof gen !== 'number' || kw !== 'obj') return null;
    const t = lx.next();
    const value: PValue = t === undefined || typeof t === 'string' ? null : t;
    if (isDict(value)) {
      lx.skipWhite();
      const p = lx.pos;
      if (b[p] === 115 && b[p + 1] === 116 && b[p + 2] === 114 && b[p + 3] === 101 && b[p + 4] === 97 && b[p + 5] === 109) {
        let s = p + 6;
        if (b[s] === 13) s++;
        if (b[s] === 10) s++;
        return { num, value: new PStream(value, this.streamData(value, s)) };
      }
    }
    return { num, value };
  }

  private streamData(dict: PDict, start: number): Uint8Array {
    const b = this.bytes;
    const len = numOf(this.resolve(dict.get('Length') ?? null), -1);
    if (len >= 0 && start + len <= b.length) {
      let p = start + len;
      while (p < b.length && (b[p] === 10 || b[p] === 13 || b[p] === 32 || b[p] === 9)) p++;
      if (b[p] === 101 && b[p + 1] === 110 && b[p + 2] === 100 && b[p + 3] === 115) return b.subarray(start, start + len);
    }
    // 長さが合わないときは endstream を探す
    const e = this.text().indexOf('endstream', start);
    let end = e < 0 ? b.length : e;
    if (end > start && b[end - 1] === 10) end--;
    if (end > start && b[end - 1] === 13) end--;
    return b.subarray(start, end);
  }

  private objStmInfo(stm: number): { offsets: number[]; nums: number[]; data: Uint8Array; first: number } | null {
    if (this.objStm.has(stm)) return this.objStm.get(stm)!;
    this.objStm.set(stm, null);
    const s = this.getObject(stm);
    if (!(s instanceof PStream)) return null;
    const data = this.decode(s);
    if (!data) return null;
    const n = numOf(this.resolve(s.dict.get('N') ?? 0));
    const first = numOf(this.resolve(s.dict.get('First') ?? 0));
    const lx = new Lexer(data, 0, false);
    const nums: number[] = [];
    const offsets: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = lx.next();
      const o = lx.next();
      if (typeof a !== 'number' || typeof o !== 'number') break;
      nums.push(a);
      offsets.push(o);
    }
    const info = { offsets, nums, data, first };
    this.objStm.set(stm, info);
    return info;
  }

  /** 番号 num のオブジェクト（世代番号は見ない） */
  getObject(num: number): PValue {
    if (this.cache.has(num)) return this.cache.get(num)!;
    this.cache.set(num, null); // 自分を参照するオブジェクトで止まらないように
    let v: PValue = null;
    const e = this.xref.get(num);
    if (e?.kind === 1) {
      let r = this.parseIndirectAt(e.offset);
      if ((!r || r.num !== num) && this.headerOffset) r = this.parseIndirectAt(e.offset + this.headerOffset);
      if (r && r.num === num) v = r.value;
      else if (!this.rebuilt) {
        // 目次がずれている。作り直してもう一度
        this.rebuild();
        return this.getObject(num);
      }
    } else if (e?.kind === 2) {
      const info = this.objStmInfo(e.stm);
      if (info) {
        let i = info.nums[e.idx] === num ? e.idx : info.nums.indexOf(num);
        if (i < 0) i = e.idx;
        if (i < info.offsets.length) v = new Lexer(info.data, info.first + info.offsets[i]).value();
      }
    } else if (!e && !this.rebuilt && num > 0 && this.xref.size > 0) {
      // 目次にない番号（壊れた目次のことがある）
      const before = this.xref.size;
      this.rebuild();
      if (this.xref.has(num) || this.xref.size !== before) return this.getObject(num);
    }
    this.cache.set(num, v);
    return v;
  }

  /** 参照ならたどる */
  resolve(v: PValue): PValue {
    for (let k = 0; v instanceof PRef && k < 32; k++) v = this.getObject(v.num);
    return v;
  }

  dict(v: PValue | undefined): PDict {
    const d = this.resolve(v ?? null);
    return isDict(d) ? d : d instanceof PStream ? d.dict : EMPTY;
  }

  num(v: PValue | undefined, def = 0): number {
    return numOf(this.resolve(v ?? null), def);
  }

  array(v: PValue | undefined): PValue[] {
    const a = this.resolve(v ?? null);
    return Array.isArray(a) ? a : [];
  }

  name(v: PValue | undefined): string | undefined {
    return nameOf(this.resolve(v ?? null));
  }

  /** ストリームの中身（フィルターを戻したもの）。戻せなければ null */
  decode(s: PStream): Uint8Array | null {
    if (this.decoded.has(s)) return this.decoded.get(s)!;
    const r = decodeStream(s.dict, s.raw, (v) => this.resolve(v));
    const data = r ? r.data : null;
    this.decoded.set(s, data);
    return data;
  }

  get encrypted(): boolean {
    return this.trailer.has('Encrypt') && this.resolve(this.trailer.get('Encrypt')!) !== null;
  }

  get catalog(): PDict {
    return this.dict(this.trailer.get('Root'));
  }

  // -------------------------------------------------------------------------
  // ページ
  // -------------------------------------------------------------------------

  private pageList: PdfPage[] | null = null;

  pages(): PdfPage[] {
    if (this.pageList) return this.pageList;
    let list = this.walkPages();
    if (!list.length && !this.rebuilt) {
      this.rebuild();
      list = this.walkPages();
    }
    if (!list.length) list = this.scanPages();
    this.pageList = list;
    return list;
  }

  private walkPages(): PdfPage[] {
    const out: PdfPage[] = [];
    const seen = new Set<PDict>();
    const walk = (node: PDict, inh: Inherited, depth: number): void => {
      if (seen.has(node) || depth > 64) return;
      seen.add(node);
      const here = this.inherit(node, inh);
      const kids = node.get('Kids');
      if (kids !== undefined && !isName(node.get('Type'), 'Page')) {
        for (const k of this.array(kids)) {
          const d = this.resolve(k);
          if (isDict(d)) walk(d, here, depth + 1);
        }
        return;
      }
      out.push(this.makePage(node, here, out.length));
    };
    const root = this.dict(this.catalog.get('Pages'));
    if (root !== EMPTY) walk(root, {}, 0);
    return out;
  }

  /** ページの木が壊れているとき: Type /Page のオブジェクトを順に集める */
  private scanPages(): PdfPage[] {
    const out: PdfPage[] = [];
    const nums = [...this.xref.keys()].sort((a, b) => a - b);
    for (const n of nums) {
      const v = this.getObject(n);
      if (isDict(v) && isName(v.get('Type'), 'Page')) out.push(this.makePage(v, this.inherit(v, {}), out.length));
    }
    return out;
  }

  private inherit(node: PDict, inh: Inherited): Inherited {
    const r: Inherited = { ...inh };
    for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const) if (node.has(k)) r[k] = node.get(k)!;
    return r;
  }

  private box(v: PValue | undefined): [number, number, number, number] | null {
    const a = this.array(v).map((x) => this.num(x, NaN));
    if (a.length < 4 || a.some((x) => !Number.isFinite(x))) return null;
    return [Math.min(a[0], a[2]), Math.min(a[1], a[3]), Math.max(a[0], a[2]), Math.max(a[1], a[3])];
  }

  private makePage(dict: PDict, inh: Inherited, index: number): PdfPage {
    let media = this.box(inh.MediaBox) ?? [0, 0, 595.28, 841.89];
    if (media[2] - media[0] < 1 || media[3] - media[1] < 1) media = [0, 0, 595.28, 841.89];
    const crop = this.box(inh.CropBox);
    let box = media;
    if (crop) {
      const b: [number, number, number, number] = [
        Math.max(media[0], crop[0]),
        Math.max(media[1], crop[1]),
        Math.min(media[2], crop[2]),
        Math.min(media[3], crop[3]),
      ];
      if (b[2] - b[0] >= 1 && b[3] - b[1] >= 1) box = b;
    }
    const rot = Math.round(this.num(inh.Rotate, 0) / 90) * 90;
    return { index, dict, resources: this.dict(inh.Resources), box, rotate: ((rot % 360) + 360) % 360 };
  }

  /** 初めは非表示のレイヤー（Optional Content の OFF） */
  hiddenLayers(): Set<PDict> {
    const out = new Set<PDict>();
    const oc = this.dict(this.catalog.get('OCProperties'));
    const d = this.dict(oc.get('D'));
    for (const r of this.array(d.get('OFF'))) {
      const g = this.resolve(r);
      if (isDict(g)) out.add(g);
    }
    return out;
  }
}

interface Inherited {
  Resources?: PValue;
  MediaBox?: PValue;
  CropBox?: PValue;
  Rotate?: PValue;
}

export { PName };
