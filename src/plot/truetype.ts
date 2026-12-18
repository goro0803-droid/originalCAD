/**
 * TrueType フォント（.ttf）・フォント集（.ttc）の読み込みと、使う字だけを取り出した小さなフォントの作成。
 * PDF に日本語の文字を埋め込むために使う（MS ゴシックなど Windows のフォント）。
 *
 * 取り出したフォントは、字の番号（グリフ番号）を元のまま保ち、使わない字の形だけを空にする。
 * PDF 側では「字の番号＝そのまま」（Identity）で指定するので、番号の付け替えがいらない。
 */

import { $t } from '../i18n/index.ts';
interface TableRec {
  offset: number;
  length: number;
}

const tag = (d: DataView, o: number): string =>
  String.fromCharCode(d.getUint8(o), d.getUint8(o + 1), d.getUint8(o + 2), d.getUint8(o + 3));

export class TrueTypeFont {
  readonly bytes: Uint8Array;
  private d: DataView;
  private tables = new Map<string, TableRec>();
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  readonly capHeight: number;
  readonly bbox: [number, number, number, number];
  readonly numGlyphs: number;
  /** 埋め込みの許可（OS/2 の fsType。2 = 埋め込み禁止） */
  readonly fsType: number;
  readonly postscriptName: string;
  private longLoca: boolean;
  private numHMetrics: number;
  private cmapLookup: (cp: number) => number;

  private constructor(bytes: Uint8Array, fontOffset: number) {
    this.bytes = bytes;
    this.d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const d = this.d;
    const numTables = d.getUint16(fontOffset + 4);
    for (let i = 0; i < numTables; i++) {
      const r = fontOffset + 12 + i * 16;
      this.tables.set(tag(d, r), { offset: d.getUint32(r + 8), length: d.getUint32(r + 12) });
    }
    for (const t of ['head', 'hhea', 'maxp', 'hmtx', 'loca', 'glyf']) {
      if (!this.tables.has(t)) throw new Error($t`フォントに ${t} 表がありません（TrueType の形のフォントではありません）`);
    }
    const head = this.table('head').offset;
    this.unitsPerEm = d.getUint16(head + 18);
    this.bbox = [d.getInt16(head + 36), d.getInt16(head + 38), d.getInt16(head + 40), d.getInt16(head + 42)];
    this.longLoca = d.getInt16(head + 50) === 1;
    const hhea = this.table('hhea').offset;
    this.ascender = d.getInt16(hhea + 4);
    this.descender = d.getInt16(hhea + 6);
    this.numHMetrics = d.getUint16(hhea + 34);
    this.numGlyphs = d.getUint16(this.table('maxp').offset + 4);
    const os2 = this.tables.get('OS/2');
    this.fsType = os2 ? d.getUint16(os2.offset + 8) : 0;
    this.capHeight = os2 && d.getUint16(os2.offset) >= 2 && os2.length >= 90 ? d.getInt16(os2.offset + 88) : this.ascender;
    this.postscriptName = this.readName(6) ?? 'Font';
    this.cmapLookup = this.readCmap();
  }

  /**
   * フォントのファイルを読む。フォント集（.ttc）なら、名前（PostScript 名か名前の一部）が合うもの、
   * なければ最初のフォントを使う
   */
  static parse(bytes: Uint8Array, name?: string): TrueTypeFont {
    const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (tag(d, 0) !== 'ttcf') return new TrueTypeFont(bytes, 0);
    const count = d.getUint32(8);
    const fonts: TrueTypeFont[] = [];
    for (let i = 0; i < count; i++) fonts.push(new TrueTypeFont(bytes, d.getUint32(12 + i * 4)));
    const key = name?.replace(/[\s-]/g, '').toLowerCase();
    return (key && fonts.find((f) => f.postscriptName.replace(/[\s-]/g, '').toLowerCase().includes(key))) || fonts[0];
  }

  /** 埋め込んでよいフォントか（fsType の「埋め込み禁止」が立っていない） */
  get canEmbed(): boolean {
    return (this.fsType & 0x000f) !== 0x0002;
  }

  private table(t: string): TableRec {
    return this.tables.get(t)!;
  }

  private readName(id: number): string | null {
    const t = this.tables.get('name');
    if (!t) return null;
    const d = this.d;
    const count = d.getUint16(t.offset + 2);
    const strings = t.offset + d.getUint16(t.offset + 4);
    let best: string | null = null;
    for (let i = 0; i < count; i++) {
      const r = t.offset + 6 + i * 12;
      const platform = d.getUint16(r);
      if (d.getUint16(r + 6) !== id) continue;
      const len = d.getUint16(r + 8);
      const off = strings + d.getUint16(r + 10);
      if (platform === 3 || platform === 0) {
        let s = '';
        for (let j = 0; j + 1 < len; j += 2) s += String.fromCharCode(d.getUint16(off + j));
        return s;
      }
      if (platform === 1 && best === null) best = String.fromCharCode(...this.bytes.subarray(off, off + len));
    }
    return best;
  }

  /** 文字コード → 字の番号の表（Windows の Unicode 用。format 12 か 4） */
  private readCmap(): (cp: number) => number {
    const d = this.d;
    const cmap = this.tables.get('cmap');
    // 取り出したフォント（PDF 用）には文字表を入れないので、そのときは常に 0
    if (!cmap) return () => 0;
    const base = cmap.offset;
    const n = d.getUint16(base + 2);
    let f4 = -1;
    let f12 = -1;
    for (let i = 0; i < n; i++) {
      const r = base + 4 + i * 8;
      const platform = d.getUint16(r);
      const enc = d.getUint16(r + 2);
      const sub = base + d.getUint32(r + 4);
      const format = d.getUint16(sub);
      if (format === 12 && (platform === 3 || platform === 0) && f12 < 0) f12 = sub;
      if (format === 4 && ((platform === 3 && enc === 1) || platform === 0) && f4 < 0) f4 = sub;
    }
    if (f12 >= 0) {
      const groups = d.getUint32(f12 + 12);
      return (cp) => {
        let lo = 0;
        let hi = groups - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const g = f12 + 16 + mid * 12;
          const start = d.getUint32(g);
          const end = d.getUint32(g + 4);
          if (cp < start) hi = mid - 1;
          else if (cp > end) lo = mid + 1;
          else return d.getUint32(g + 8) + (cp - start);
        }
        return 0;
      };
    }
    if (f4 >= 0) {
      const segX2 = d.getUint16(f4 + 6);
      const ends = f4 + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const ranges = deltas + segX2;
      return (cp) => {
        if (cp > 0xffff) return 0;
        let lo = 0;
        let hi = segX2 / 2 - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (d.getUint16(ends + mid * 2) < cp) lo = mid + 1;
          else hi = mid;
        }
        const s = lo * 2;
        const start = d.getUint16(starts + s);
        if (cp < start || cp > d.getUint16(ends + s)) return 0;
        const delta = d.getUint16(deltas + s);
        const ro = d.getUint16(ranges + s);
        if (ro === 0) return (cp + delta) & 0xffff;
        const g = d.getUint16(ranges + s + ro + (cp - start) * 2);
        return g === 0 ? 0 : (g + delta) & 0xffff;
      };
    }
    throw new Error($t`フォントに Unicode の文字表がありません`);
  }

  glyphId(codePoint: number): number {
    return this.cmapLookup(codePoint);
  }

  /** 字の送り幅（フォントの単位） */
  advance(gid: number): number {
    const h = this.table('hmtx').offset;
    const i = Math.min(gid, this.numHMetrics - 1);
    return this.d.getUint16(h + i * 4);
  }

  /** 文字列の幅（文字の大きさ＝1 のとき） */
  measure(s: string): number {
    let w = 0;
    for (const ch of s) w += this.advance(this.glyphId(ch.codePointAt(0)!));
    return w / this.unitsPerEm;
  }

  /** 文字の寸法（文字の高さ＝1）。印刷・PDF の文字の配置に使う */
  metrics(): { width(s: string): number; ascent: number; descent: number } {
    const cache = new Map<string, number>();
    return {
      width: (s: string): number => {
        let w = cache.get(s);
        if (w === undefined) {
          w = this.measure(s);
          if (cache.size < 50000) cache.set(s, w);
        }
        return w;
      },
      ascent: this.ascender / this.unitsPerEm,
      descent: -this.descender / this.unitsPerEm,
    };
  }

  private glyphRange(gid: number): [number, number] {
    const loca = this.table('loca').offset;
    const glyf = this.table('glyf').offset;
    if (this.longLoca) return [glyf + this.d.getUint32(loca + gid * 4), glyf + this.d.getUint32(loca + gid * 4 + 4)];
    return [glyf + this.d.getUint16(loca + gid * 2) * 2, glyf + this.d.getUint16(loca + gid * 2 + 2) * 2];
  }

  /** 組み合わせの字（composite glyph）が使う部品の字も含めた、字の番号の集まり */
  private withComponents(gids: Iterable<number>): Set<number> {
    const all = new Set<number>([0]);
    const stack = [...gids];
    const d = this.d;
    while (stack.length) {
      const g = stack.pop()!;
      if (all.has(g) && g !== 0) continue;
      all.add(g);
      if (g >= this.numGlyphs) continue;
      const [s, e] = this.glyphRange(g);
      if (e - s < 10 || d.getInt16(s) >= 0) continue;
      let p = s + 10;
      for (;;) {
        const flags = d.getUint16(p);
        const comp = d.getUint16(p + 2);
        if (!all.has(comp)) stack.push(comp);
        p += 4 + (flags & 0x0001 ? 4 : 2);
        if (flags & 0x0008) p += 2;
        else if (flags & 0x0040) p += 4;
        else if (flags & 0x0080) p += 8;
        if (!(flags & 0x0020)) break;
      }
    }
    return all;
  }

  /**
   * 使う字だけの形を持つフォントを作る（字の番号は元のまま）。
   * 入れる表: head・hhea・maxp・hmtx・loca・glyf と、字の形の調整に使う cvt・fpgm・prep・OS/2・post
   */
  subset(gids: Iterable<number>): Uint8Array {
    const keep = this.withComponents(gids);
    const n = this.numGlyphs;
    const glyfParts: Uint8Array[] = [];
    const loca = new DataView(new ArrayBuffer((n + 1) * 4));
    let pos = 0;
    for (let g = 0; g < n; g++) {
      loca.setUint32(g * 4, pos);
      if (!keep.has(g)) continue;
      const [s, e] = this.glyphRange(g);
      if (e <= s) continue;
      const len = e - s;
      const padded = (len + 3) & ~3;
      const buf = new Uint8Array(padded);
      buf.set(this.bytes.subarray(s, e));
      glyfParts.push(buf);
      pos += padded;
    }
    loca.setUint32(n * 4, pos);
    const glyf = new Uint8Array(pos);
    let p = 0;
    for (const part of glyfParts) {
      glyf.set(part, p);
      p += part.length;
    }
    const copy = (t: string): Uint8Array | null => {
      const r = this.tables.get(t);
      return r ? this.bytes.slice(r.offset, r.offset + r.length) : null;
    };
    const head = copy('head')!;
    const hv = new DataView(head.buffer);
    hv.setUint32(8, 0); // checkSumAdjustment（あとで計算）
    hv.setInt16(50, 1); // loca は 4 バイト形式
    const tables = new Map<string, Uint8Array>();
    tables.set('head', head);
    for (const t of ['hhea', 'maxp', 'hmtx', 'cvt ', 'fpgm', 'prep', 'OS/2', 'post']) {
      const b = copy(t);
      if (b) tables.set(t, b);
    }
    tables.set('loca', new Uint8Array(loca.buffer));
    tables.set('glyf', glyf);
    const out = buildSfnt(tables);
    // フォント全体の検査値を head に入れる
    const sum = checksum(out);
    const headPos = sfntTableOffset(out, 'head');
    new DataView(out.buffer).setUint32(headPos + 8, (0xb1b0afba - sum) >>> 0);
    return out;
  }
}

function checksum(b: Uint8Array): number {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let sum = 0;
  const n = b.length & ~3;
  for (let i = 0; i < n; i += 4) sum = (sum + d.getUint32(i)) >>> 0;
  if (b.length > n) {
    let last = 0;
    for (let i = n; i < b.length; i++) last |= b[i] << (24 - (i - n) * 8);
    sum = (sum + (last >>> 0)) >>> 0;
  }
  return sum;
}

/** 表を並べて TrueType のファイルにする（表の名前順・4 バイト境界） */
function buildSfnt(tables: Map<string, Uint8Array>): Uint8Array {
  const tags = [...tables.keys()].sort();
  const num = tags.length;
  let pow = 1;
  let log = 0;
  while (pow * 2 <= num) {
    pow *= 2;
    log++;
  }
  let size = 12 + num * 16;
  for (const t of tags) size += (tables.get(t)!.length + 3) & ~3;
  const out = new Uint8Array(size);
  const d = new DataView(out.buffer);
  d.setUint32(0, 0x00010000);
  d.setUint16(4, num);
  d.setUint16(6, pow * 16);
  d.setUint16(8, log);
  d.setUint16(10, num * 16 - pow * 16);
  let off = 12 + num * 16;
  tags.forEach((t, i) => {
    const data = tables.get(t)!;
    const r = 12 + i * 16;
    for (let j = 0; j < 4; j++) d.setUint8(r + j, t.charCodeAt(j));
    d.setUint32(r + 4, checksum(data));
    d.setUint32(r + 8, off);
    d.setUint32(r + 12, data.length);
    out.set(data, off);
    off += (data.length + 3) & ~3;
  });
  return out;
}

function sfntTableOffset(b: Uint8Array, t: string): number {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const num = d.getUint16(4);
  for (let i = 0; i < num; i++) {
    const r = 12 + i * 16;
    if (tag(d, r) === t) return d.getUint32(r + 8);
  }
  throw new Error($t`${t} 表がありません`);
}
