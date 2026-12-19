/**
 * PDF のフォント: 文字列のバイト → 字（Unicode）と送り幅。
 *
 * 対応:
 *  - 1 バイトのフォント（Type1・TrueType・Type3）: ToUnicode、Encoding（WinAnsi・MacRoman・Standard と Differences の字の名前）
 *  - 複合フォント（Type0）: ToUnicode、Identity-H/V、日本語などの既定の CMap（UniJIS-UCS2・UTF16・RKSJ（Shift_JIS）・EUC・JIS など）、
 *    ファイルに埋め込まれた CMap（符号の長さと CID）
 *  - 縦書き（-V の CMap・WMode 1）
 * 字が分からないとき（ToUnicode のない Identity-H など）は「?」にして数える。
 */
import type { PdfFile } from './file.ts';
import { isBytes, isDict, Lexer, nameOf, PName, PStream, type PDict, type PValue } from './objects.ts';

export interface Glyph {
  /** 字（分からなければ '?'） */
  text: string;
  /** 送り幅（文字の大きさ = 1 としたときの値） */
  width: number;
  /** 1 バイトの符号 32（単語の間隔 Tw を足す字） */
  space: boolean;
  /** 字が分からなかった */
  unknown?: boolean;
}

type Kind = 'simple' | 'identity' | 'ucs2' | 'utf16' | 'utf8' | 'utf32' | 'sjis' | 'eucjp' | 'jis' | 'gbk' | 'big5' | 'euckr' | 'embedded';

interface CodeRange {
  len: number;
  lo: number;
  hi: number;
}

/** 符号 → 字・CID の対応表（CMap） */
interface CMapData {
  uni: Map<number, string>;
  uniRanges: { len: number; lo: number; hi: number; dst: string | string[] }[];
  cid: Map<number, number>;
  cidRanges: { len: number; lo: number; hi: number; cid: number }[];
  space: CodeRange[];
  wmode: number;
}

const key = (len: number, code: number): number => len * 4294967296 + code;

const decoders = new Map<string, TextDecoder | null>();
function decoder(label: string): TextDecoder | null {
  if (!decoders.has(label)) {
    try {
      decoders.set(label, new TextDecoder(label));
    } catch {
      decoders.set(label, null);
    }
  }
  return decoders.get(label)!;
}

function utf16be(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
  return s;
}

const codeOf = (b: Uint8Array, s: number, n: number): number => {
  let v = 0;
  for (let i = 0; i < n; i++) v = v * 256 + (b[s + i] ?? 0);
  return v;
};

/** CMap（ToUnicode・埋め込みの CMap）を読む */
export function parseCMap(data: Uint8Array): CMapData {
  const m: CMapData = { uni: new Map(), uniRanges: [], cid: new Map(), cidRanges: [], space: [], wmode: 0 };
  const lx = new Lexer(data, 0, false);
  let last: PValue | string | undefined;
  let prev: PValue | string | undefined;
  for (;;) {
    const t = lx.next();
    if (t === undefined) break;
    if (t === 'def' && prev instanceof PName && prev.name === 'WMode' && typeof last === 'number') m.wmode = last;
    if (t === 'begincodespacerange') {
      for (;;) {
        const a = lx.next();
        if (!isBytes(a)) break;
        const b = lx.next();
        if (!isBytes(b)) break;
        m.space.push({ len: a.length, lo: codeOf(a, 0, a.length), hi: codeOf(b, 0, b.length) });
      }
    } else if (t === 'beginbfchar') {
      for (;;) {
        const a = lx.next();
        if (!isBytes(a)) break;
        const b = lx.next();
        if (isBytes(b)) m.uni.set(key(a.length, codeOf(a, 0, a.length)), utf16be(b));
        else if (b instanceof PName) m.uni.set(key(a.length, codeOf(a, 0, a.length)), glyphNameToUnicode(b.name) ?? '');
        else break;
      }
    } else if (t === 'beginbfrange') {
      for (;;) {
        const a = lx.next();
        if (!isBytes(a)) break;
        const b = lx.next();
        const d = lx.next();
        if (!isBytes(b)) break;
        const r = { len: a.length, lo: codeOf(a, 0, a.length), hi: codeOf(b, 0, b.length) };
        if (isBytes(d)) m.uniRanges.push({ ...r, dst: utf16be(d) });
        else if (Array.isArray(d)) m.uniRanges.push({ ...r, dst: d.map((x) => (isBytes(x) ? utf16be(x) : '')) });
        else break;
      }
    } else if (t === 'begincidrange') {
      for (;;) {
        const a = lx.next();
        if (!isBytes(a)) break;
        const b = lx.next();
        const c = lx.next();
        if (!isBytes(b) || typeof c !== 'number') break;
        m.cidRanges.push({ len: a.length, lo: codeOf(a, 0, a.length), hi: codeOf(b, 0, b.length), cid: c });
      }
    } else if (t === 'begincidchar') {
      for (;;) {
        const a = lx.next();
        if (!isBytes(a)) break;
        const c = lx.next();
        if (typeof c !== 'number') break;
        m.cid.set(key(a.length, codeOf(a, 0, a.length)), c);
      }
    }
    prev = last;
    last = t;
  }
  return m;
}

function cmapUnicode(m: CMapData, len: number, code: number): string | undefined {
  const s = m.uni.get(key(len, code));
  if (s !== undefined) return s;
  for (const r of m.uniRanges) {
    if (r.len !== len || code < r.lo || code > r.hi) continue;
    if (Array.isArray(r.dst)) return r.dst[code - r.lo];
    if (!r.dst.length) return '';
    // 最後の字を、範囲の始めからの差だけ進める
    const last = r.dst.charCodeAt(r.dst.length - 1) + (code - r.lo);
    return r.dst.slice(0, -1) + String.fromCharCode(last & 0xffff);
  }
  return undefined;
}

function cmapCid(m: CMapData, len: number, code: number): number | undefined {
  const c = m.cid.get(key(len, code));
  if (c !== undefined) return c;
  for (const r of m.cidRanges) if (r.len === len && code >= r.lo && code <= r.hi) return r.cid + (code - r.lo);
  return undefined;
}

// ---------------------------------------------------------------------------
// 字の名前 → Unicode（よく使う名前だけ）
// ---------------------------------------------------------------------------

const ASCII_NAMES =
  'space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash ' +
  'zero one two three four five six seven eight nine colon semicolon less equal greater question at';
const ASCII_NAMES2 = 'bracketleft backslash bracketright asciicircum underscore grave';
const ASCII_NAMES3 = 'braceleft bar braceright asciitilde';
const LATIN1_NAMES =
  'exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot softhyphen registered macron ' +
  'degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf ' +
  'threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute ' +
  'Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn ' +
  'germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis ' +
  'eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis';
const GREEK = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma1 sigma tau upsilon phi chi psi omega';
const EXTRA: Record<string, number> = {
  quoteright: 0x2019,
  quoteleft: 0x2018,
  quotedblleft: 0x201c,
  quotedblright: 0x201d,
  quotesinglbase: 0x201a,
  quotedblbase: 0x201e,
  endash: 0x2013,
  emdash: 0x2014,
  bullet: 0x2022,
  ellipsis: 0x2026,
  dagger: 0x2020,
  daggerdbl: 0x2021,
  perthousand: 0x2030,
  trademark: 0x2122,
  Euro: 0x20ac,
  florin: 0x0192,
  circumflex: 0x02c6,
  tilde: 0x02dc,
  guilsinglleft: 0x2039,
  guilsinglright: 0x203a,
  fi: 0xfb01,
  fl: 0xfb02,
  minus: 0x2212,
  nbspace: 0x00a0,
  nonbreakingspace: 0x00a0,
  dotlessi: 0x0131,
  Delta: 0x0394,
  Omega: 0x03a9,
  mugreek: 0x03bc,
  emptyset: 0x2205,
  infinity: 0x221e,
  lessequal: 0x2264,
  greaterequal: 0x2265,
  notequal: 0x2260,
  approxequal: 0x2248,
  radical: 0x221a,
  integral: 0x222b,
  summation: 0x2211,
  product: 0x220f,
  partialdiff: 0x2202,
  angle: 0x2220,
  perpendicular: 0x22a5,
  arrowleft: 0x2190,
  arrowup: 0x2191,
  arrowright: 0x2192,
  arrowdown: 0x2193,
  circle: 0x25cb,
  fraction: 0x2044,
  periodcentered: 0x00b7,
};

let NAMES: Map<string, number> | null = null;
function nameTable(): Map<string, number> {
  if (NAMES) return NAMES;
  const t = new Map<string, number>();
  ASCII_NAMES.split(' ').forEach((n, i) => t.set(n, 0x20 + i));
  ASCII_NAMES2.split(' ').forEach((n, i) => t.set(n, 0x5b + i));
  ASCII_NAMES3.split(' ').forEach((n, i) => t.set(n, 0x7b + i));
  LATIN1_NAMES.split(' ').forEach((n, i) => t.set(n, 0xa1 + i));
  GREEK.split(' ').forEach((n, i) => {
    t.set(n, 0x3b1 + i);
    if (n !== 'sigma1') t.set(n[0].toUpperCase() + n.slice(1), 0x391 + i);
  });
  for (const [k, v] of Object.entries(EXTRA)) t.set(k, v);
  t.set('mu', 0xb5);
  NAMES = t;
  return t;
}

export function glyphNameToUnicode(name: string): string | undefined {
  const base = name.split('.')[0].split('_')[0];
  if (/^[A-Za-z]$/.test(base)) return base;
  const v = nameTable().get(base);
  if (v !== undefined) return String.fromCodePoint(v);
  let m = /^uni([0-9A-Fa-f]{4,})$/.exec(base);
  if (m) {
    let s = '';
    for (let i = 0; i + 4 <= m[1].length; i += 4) s += String.fromCharCode(parseInt(m[1].slice(i, i + 4), 16));
    return s;
  }
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(base);
  if (m) {
    const cp = parseInt(m[1], 16);
    if (cp <= 0x10ffff) return String.fromCodePoint(cp);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 1 バイトのフォントの基本の並び
// ---------------------------------------------------------------------------

function baseEncoding(name: string | undefined): string[] {
  const t: string[] = new Array(256);
  const label = name === 'MacRomanEncoding' ? 'macintosh' : 'windows-1252';
  const dec = decoder(label) ?? decoder('windows-1252')!;
  for (let i = 0; i < 256; i++) t[i] = i < 32 ? '' : dec.decode(new Uint8Array([i]));
  if (name === 'StandardEncoding') {
    t[0x27] = '’';
    t[0x60] = '‘';
  }
  return t;
}

/** Symbol フォントの並び（図面で使う記号だけ） */
function symbolEncoding(): string[] {
  const t = baseEncoding('WinAnsiEncoding');
  const lower = 'αβχδεφγηιϕκλμνοπθρστυϖωξψζ';
  const upper = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ';
  for (let i = 0; i < 26; i++) {
    t[0x61 + i] = lower[i];
    t[0x41 + i] = upper[i];
  }
  const sp: Record<number, string> = { 0xb0: '°', 0xb1: '±', 0xb4: '×', 0xb8: '÷', 0xc6: '∅', 0xa3: '≤', 0xb3: '≥', 0xb9: '≠', 0xbb: '≈', 0xd6: '√', 0xa5: '∞', 0xf2: '∫', 0xd0: '∠', 0x5e: '⊥' };
  for (const [k, v] of Object.entries(sp)) t[Number(k)] = v;
  return t;
}

/** 幅が分からないときの見当（文字の大きさ = 1） */
export function estimateAdvance(text: string): number {
  let w = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 32) w += 0.278;
    else if (c < 0x1100 || (c >= 0xff61 && c <= 0xff9f)) w += 0.55;
    else w += 1;
  }
  return w;
}

/** 日本語などの等幅のフォント（半角 = 0.5、全角 = 1）。CID が分からず、幅の表を引けないときに使う */
function monoAdvance(text: string): number {
  let w = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    w += c < 0x1100 || (c >= 0xff61 && c <= 0xff9f) ? 0.5 : 1;
  }
  return w;
}

// ---------------------------------------------------------------------------
// フォント
// ---------------------------------------------------------------------------

export class PdfFont {
  /** 縦書きのフォント */
  vertical = false;
  /** 字の大きさの倍率（Type3 のフォント行列の分） */
  sizeFactor = 1;
  /** Type3 の字の幅の倍率（字の座標 → 文字空間） */
  private widthScale = 0.001;
  private kind: Kind = 'simple';
  private toUni: CMapData | null = null;
  private encCMap: CMapData | null = null;
  /** 1 バイトのフォント: 符号 → 字 */
  private enc: string[] | null = null;
  private widths: number[] = [];
  private firstChar = 0;
  private missingWidth = 0;
  private hasWidths = false;
  /** 複合フォント: CID → 幅、範囲 */
  private cidW = new Map<number, number>();
  private dw = 1000;
  private vAdvance = 1;
  readonly baseFont: string;

  constructor(file: PdfFile, dict: PDict) {
    const subtype = file.name(dict.get('Subtype'));
    this.baseFont = file.name(dict.get('BaseFont')) ?? '';
    const tu = file.resolve(dict.get('ToUnicode') ?? null);
    if (tu instanceof PStream) {
      const d = file.decode(tu);
      if (d) this.toUni = parseCMap(d);
    }
    if (subtype === 'Type0') this.initType0(file, dict);
    else this.initSimple(file, dict, subtype);
  }

  private initSimple(file: PdfFile, dict: PDict, subtype: string | undefined): void {
    this.kind = 'simple';
    const encV = file.resolve(dict.get('Encoding') ?? null);
    const desc = file.dict(dict.get('FontDescriptor'));
    const flags = file.num(desc.get('Flags'), 0);
    let baseName: string | undefined;
    let diffs: PValue[] = [];
    if (encV instanceof PName) baseName = encV.name;
    else if (isDict(encV)) {
      baseName = file.name(encV.get('BaseEncoding'));
      diffs = file.array(encV.get('Differences'));
    }
    const symbolic = /Symbol/i.test(this.baseFont) && !/Wingding/i.test(this.baseFont);
    this.enc = symbolic && !baseName ? symbolEncoding() : baseEncoding(baseName ?? (subtype === 'Type1' && !(flags & 4) ? 'StandardEncoding' : 'WinAnsiEncoding'));
    let code = 0;
    for (const d of diffs) {
      const v = file.resolve(d);
      if (typeof v === 'number') code = v;
      else if (v instanceof PName) {
        if (code >= 0 && code < 256) {
          const u = glyphNameToUnicode(v.name);
          if (u !== undefined) this.enc[code] = u;
        }
        code++;
      }
    }
    this.firstChar = file.num(dict.get('FirstChar'), 0);
    const w = file.array(dict.get('Widths'));
    this.widths = w.map((x) => file.num(x, 0));
    this.hasWidths = this.widths.length > 0;
    this.missingWidth = file.num(desc.get('MissingWidth'), 0);
    if (subtype === 'Type3') {
      const fm = file.array(dict.get('FontMatrix')).map((x) => file.num(x, 0));
      if (fm.length >= 4) {
        this.widthScale = Math.abs(fm[0]) || 0.001;
        const f = Math.abs(fm[3]) * 1000;
        this.sizeFactor = f >= 0.1 && f <= 10 ? f : 1;
      }
    }
  }

  private initType0(file: PdfFile, dict: PDict): void {
    const encV = file.resolve(dict.get('Encoding') ?? null);
    const desc = file.dict(file.array(dict.get('DescendantFonts'))[0]);
    this.dw = file.num(desc.get('DW'), 1000);
    const w = file.array(desc.get('W'));
    for (let i = 0; i < w.length; ) {
      const first = file.num(w[i], NaN);
      const nxt = file.resolve(w[i + 1] ?? null);
      if (Array.isArray(nxt)) {
        nxt.forEach((x, k) => this.cidW.set(first + k, file.num(x, this.dw)));
        i += 2;
      } else {
        const last = file.num(nxt, NaN);
        const width = file.num(w[i + 2], this.dw);
        if (Number.isFinite(first) && Number.isFinite(last) && last - first < 70000) for (let c = first; c <= last; c++) this.cidW.set(c, width);
        i += 3;
      }
    }
    const dw2 = file.array(desc.get('DW2'));
    if (dw2.length >= 2) this.vAdvance = Math.abs(file.num(dw2[1], -1000)) / 1000 || 1;
    if (encV instanceof PName) {
      const n = encV.name;
      this.vertical = /-V$/.test(n) || n === 'V';
      if (/^Identity-[HV]$/.test(n)) this.kind = 'identity';
      else if (/^Uni.*-UCS2(-HW)?-[HV]$/.test(n)) this.kind = 'ucs2';
      else if (/^Uni.*-UTF16-[HV]$/.test(n)) this.kind = 'utf16';
      else if (/^Uni.*-UTF8-[HV]$/.test(n)) this.kind = 'utf8';
      else if (/^Uni.*-UTF32-[HV]$/.test(n)) this.kind = 'utf32';
      else if (/RKSJ/.test(n)) this.kind = 'sjis';
      else if (/^(EUC|.*JIS.*EUC)-[HV]$/.test(n)) this.kind = 'eucjp';
      else if (/^GB|^UniGB/.test(n)) this.kind = 'gbk';
      else if (/B5|CNS/.test(n)) this.kind = 'big5';
      else if (/KSC|UHC/.test(n)) this.kind = 'euckr';
      else if (/^((78|83pv|90ms|Ext|Add|NWP|Hankaku|Hiragana|Katakana|Roman|WP-Symbol)-)?[HV]$/.test(n)) this.kind = 'jis';
      else this.kind = 'identity';
    } else if (encV instanceof PStream) {
      const d = file.decode(encV);
      this.encCMap = d ? parseCMap(d) : null;
      this.kind = 'embedded';
      if (this.encCMap?.wmode === 1) this.vertical = true;
      const name = file.name(encV.dict.get('CMapName')) ?? '';
      if (/-V$/.test(name)) this.vertical = true;
    } else this.kind = 'identity';
  }

  /** 文字列のバイトを字に分ける */
  decode(b: Uint8Array): Glyph[] {
    const out: Glyph[] = [];
    if (this.kind === 'simple') {
      for (let i = 0; i < b.length; i++) {
        const c = b[i];
        let text = this.toUni ? cmapUnicode(this.toUni, 1, c) : undefined;
        if (text === undefined) text = this.enc![c] ?? '';
        let w: number;
        if (this.hasWidths) {
          const k = c - this.firstChar;
          w = (k >= 0 && k < this.widths.length ? this.widths[k] : this.missingWidth) * this.widthScale;
        } else w = /Courier/i.test(this.baseFont) ? 0.6 : estimateAdvance(text || 'x');
        out.push({ text: text || (c === 32 ? ' ' : '?'), width: w, space: c === 32, unknown: !text && c !== 32 });
      }
      return out;
    }
    for (let i = 0; i < b.length; ) {
      const n = this.codeLength(b, i);
      const code = codeOf(b, i, n);
      const bytes = b.subarray(i, i + n);
      i += n;
      let text = this.toUni ? cmapUnicode(this.toUni, n, code) : undefined;
      if (text === undefined) text = this.predefined(bytes, code);
      const unknown = text === undefined || text === '';
      const t = unknown ? '?' : text!;
      let w: number;
      if (this.vertical) w = this.vAdvance;
      else {
        const cid = this.kind === 'identity' ? code : this.kind === 'embedded' && this.encCMap ? cmapCid(this.encCMap, n, code) : undefined;
        if (cid !== undefined) w = (this.cidW.get(cid) ?? this.dw) / 1000;
        else w = monoAdvance(t);
      }
      out.push({ text: t, width: w, space: n === 1 && code === 32, unknown });
    }
    return out;
  }

  private codeLength(b: Uint8Array, i: number): number {
    const c = b[i];
    switch (this.kind) {
      case 'utf16':
        return c >= 0xd8 && c <= 0xdb ? 4 : 2;
      case 'utf8':
        return c < 0x80 ? 1 : c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4;
      case 'utf32':
        return 4;
      case 'sjis':
        return (c >= 0x81 && c <= 0x9f) || (c >= 0xe0 && c <= 0xfc) ? 2 : 1;
      case 'eucjp':
        return c === 0x8f ? 3 : c === 0x8e || (c >= 0xa1 && c <= 0xfe) ? 2 : 1;
      case 'gbk':
      case 'big5':
      case 'euckr':
        return c >= 0x81 && c <= 0xfe ? 2 : 1;
      case 'embedded': {
        const space = this.encCMap?.space.length ? this.encCMap.space : this.toUni?.space ?? [];
        for (let n = 1; n <= 4; n++) {
          const code = codeOf(b, i, n);
          if (space.some((r) => r.len === n && code >= r.lo && code <= r.hi)) return n;
        }
        return 2;
      }
      default: {
        // Identity・UCS2・JIS は 2 バイト。ToUnicode に 1 バイトの範囲しかないときは 1 バイト
        const sp = this.toUni?.space;
        if (sp?.length && sp.every((r) => r.len === 1)) return 1;
        return 2;
      }
    }
  }

  /** 既定の CMap で、符号を字にする */
  private predefined(bytes: Uint8Array, code: number): string | undefined {
    switch (this.kind) {
      case 'ucs2':
        return String.fromCharCode(code);
      case 'utf16':
        return utf16be(bytes);
      case 'utf8':
        return decoder('utf-8')?.decode(bytes);
      case 'utf32':
        return code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
      case 'sjis':
        return decoder('shift_jis')?.decode(bytes);
      case 'eucjp':
        return decoder('euc-jp')?.decode(bytes);
      case 'gbk':
        return decoder('gbk')?.decode(bytes);
      case 'big5':
        return decoder('big5')?.decode(bytes);
      case 'euckr':
        return decoder('euc-kr')?.decode(bytes);
      case 'jis': {
        // JIS X 0208 の 2 バイト → Shift_JIS にして読む
        let j1 = bytes[0];
        let j2 = bytes[1];
        if (j1 < 0x21 || j1 > 0x7e || j2 < 0x21 || j2 > 0x7e) return undefined;
        const s1 = ((j1 + 1) >> 1) + (j1 <= 0x5e ? 0x70 : 0xb0);
        const s2 = j2 + (j1 & 1 ? (j2 >= 0x60 ? 0x20 : 0x1f) : 0x7e);
        j1 = s1;
        j2 = s2;
        return decoder('shift_jis')?.decode(new Uint8Array([j1, j2]));
      }
      default:
        return undefined;
    }
  }
}

/** フォント辞書からフォントを作る（同じ辞書は 1 回だけ） */
export class FontCache {
  private map = new Map<PDict, PdfFont>();
  private file: PdfFile;
  constructor(file: PdfFile) {
    this.file = file;
  }
  get(v: PValue | undefined): PdfFont | null {
    const d = this.file.resolve(v ?? null);
    if (!isDict(d)) return null;
    let f = this.map.get(d);
    if (!f) {
      try {
        f = new PdfFont(this.file, d);
      } catch {
        return null;
      }
      this.map.set(d, f);
    }
    return f;
  }
}

export { nameOf };
