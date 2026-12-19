/**
 * PDF の値（オブジェクト）と、字句の読み取り。
 *
 * 値の表し方:
 *   数 = number、真偽 = boolean、null、名前 = PName、文字列 = Uint8Array（中身のバイトそのまま）、
 *   配列 = PValue[]、辞書 = Map（鍵は / を除いた名前）、参照 = PRef、ストリーム = PStream。
 * 描画命令（m・l・Tj など）やファイルの区切り（obj・R など）は、JS の文字列（string）で返す。
 */

export class PName {
  private static cache = new Map<string, PName>();
  readonly name: string;
  private constructor(name: string) {
    this.name = name;
  }
  static of(name: string): PName {
    let n = PName.cache.get(name);
    if (!n) {
      n = new PName(name);
      PName.cache.set(name, n);
    }
    return n;
  }
}

export class PRef {
  readonly num: number;
  readonly gen: number;
  constructor(num: number, gen: number) {
    this.num = num;
    this.gen = gen;
  }
}

export type PDict = Map<string, PValue>;

export class PStream {
  readonly dict: PDict;
  /** 圧縮されたままの中身 */
  readonly raw: Uint8Array;
  constructor(dict: PDict, raw: Uint8Array) {
    this.dict = dict;
    this.raw = raw;
  }
}

export type PValue = number | boolean | null | PName | Uint8Array | PValue[] | PDict | PRef | PStream;

/** 読み取りの途中で返る、値でない語（描画命令・obj・stream など） */
export type Token = PValue | string;

// 文字の種類: 1 = 空白、2 = 区切り
const CLASS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) CLASS[c] = 1;
for (const c of '()<>[]{}/%') CLASS[c.charCodeAt(0)] = 2;

export const isWhite = (c: number): boolean => CLASS[c] === 1;
export const isDelim = (c: number): boolean => CLASS[c] === 2;

const HEX = new Int8Array(256).fill(-1);
for (let i = 0; i < 10; i++) HEX[48 + i] = i;
for (let i = 0; i < 6; i++) {
  HEX[65 + i] = 10 + i;
  HEX[97 + i] = 10 + i;
}

/** 区切りで終わる語を、文字列にする（ASCII のみ） */
function latin(b: Uint8Array, s: number, e: number): string {
  let r = '';
  for (let i = s; i < e; i++) r += String.fromCharCode(b[i]);
  return r;
}

/** 字句の読み取り */
export class Lexer {
  pos: number;
  readonly b: Uint8Array;
  /** 「1 0 R」を参照として読むか（ファイルの中では読む。描画命令の中では読まない） */
  readonly refs: boolean;
  constructor(b: Uint8Array, pos = 0, refs = true) {
    this.b = b;
    this.pos = pos;
    this.refs = refs;
  }

  /** 空白と注釈（% から行末まで）を飛ばす */
  skipWhite(): void {
    const b = this.b;
    const n = b.length;
    let p = this.pos;
    for (;;) {
      while (p < n && CLASS[b[p]] === 1) p++;
      if (p < n && b[p] === 37) {
        while (p < n && b[p] !== 10 && b[p] !== 13) p++;
        continue;
      }
      break;
    }
    this.pos = p;
  }

  atEnd(): boolean {
    this.skipWhite();
    return this.pos >= this.b.length;
  }

  /** 次の語（値か、命令の文字列）。終わりなら undefined。配列・辞書は中まで読む */
  next(): Token | undefined {
    this.skipWhite();
    const b = this.b;
    if (this.pos >= b.length) return undefined;
    const c = b[this.pos];
    // 数
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) {
      const v = this.number();
      if (this.refs && Number.isInteger(v) && v >= 0) {
        const save = this.pos;
        const gen = this.tryInt();
        if (gen !== null) {
          this.skipWhite();
          if (b[this.pos] === 82 && (this.pos + 1 >= b.length || CLASS[b[this.pos + 1]] !== 0)) {
            this.pos++;
            return new PRef(v, gen);
          }
        }
        this.pos = save;
      }
      return v;
    }
    switch (c) {
      case 47: // /名前
        return this.name();
      case 40: // (文字列)
        return this.literal();
      case 60: // <16 進> か <<辞書>>
        if (b[this.pos + 1] === 60) {
          this.pos += 2;
          return this.dict();
        }
        return this.hexString();
      case 91: // [配列]
        this.pos++;
        return this.array();
      case 93: // ]
      case 62: // >
      case 41: // )
      case 123: // {
      case 125: // }
        this.pos++;
        if (c === 62 && b[this.pos] === 62) {
          this.pos++;
          return '>>';
        }
        return String.fromCharCode(c);
    }
    // 語（命令・true・false・null・obj など）
    const s = this.pos;
    let p = s;
    while (p < b.length && CLASS[b[p]] === 0) p++;
    this.pos = p;
    const w = latin(b, s, p);
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    return w;
  }

  /** 値を 1 つ読む（命令の文字列が来たら null） */
  value(): PValue {
    const t = this.next();
    return t === undefined || typeof t === 'string' ? null : t;
  }

  private tryInt(): number | null {
    this.skipWhite();
    const b = this.b;
    let p = this.pos;
    let v = 0;
    const s = p;
    while (p < b.length && b[p] >= 48 && b[p] <= 57) v = v * 10 + (b[p++] - 48);
    if (p === s || (p < b.length && CLASS[b[p]] === 0)) return null;
    this.pos = p;
    return v;
  }

  number(): number {
    const b = this.b;
    let p = this.pos;
    let neg = false;
    // 符号（「--5」のような崩れた書き方も許す）
    while (p < b.length && (b[p] === 45 || b[p] === 43)) {
      if (b[p] === 45) neg = !neg;
      p++;
    }
    let v = 0;
    while (p < b.length && b[p] >= 48 && b[p] <= 57) v = v * 10 + (b[p++] - 48);
    if (p < b.length && b[p] === 46) {
      p++;
      let f = 0.1;
      while (p < b.length && b[p] >= 48 && b[p] <= 57) {
        v += (b[p++] - 48) * f;
        f *= 0.1;
      }
    }
    // 数の後ろに続く余分な文字（「0.0.0」など）は飛ばす
    while (p < b.length && CLASS[b[p]] === 0 && ((b[p] >= 48 && b[p] <= 57) || b[p] === 46 || b[p] === 45)) p++;
    this.pos = p;
    return neg ? -v : v;
  }

  name(): PName {
    const b = this.b;
    let p = this.pos + 1;
    let s = '';
    let bytes: number[] | null = null;
    while (p < b.length && CLASS[b[p]] === 0) {
      let c = b[p++];
      if (c === 35 && p + 1 < b.length && HEX[b[p]] >= 0 && HEX[b[p + 1]] >= 0) {
        c = HEX[b[p]] * 16 + HEX[b[p + 1]];
        p += 2;
      }
      if (c >= 0x80) bytes ??= [];
      if (bytes) bytes.push(c);
      else s += String.fromCharCode(c);
    }
    this.pos = p;
    if (bytes) {
      // 名前に 2 バイトの字がある（UTF-8 のことが多い）
      const all = [...[...s].map((ch) => ch.charCodeAt(0)), ...bytes];
      s = decodeNameBytes(new Uint8Array(all));
    }
    return PName.of(s);
  }

  literal(): Uint8Array {
    const b = this.b;
    let p = this.pos + 1;
    const out: number[] = [];
    let depth = 1;
    while (p < b.length) {
      const c = b[p++];
      if (c === 40) {
        depth++;
        out.push(c);
      } else if (c === 41) {
        if (--depth === 0) break;
        out.push(c);
      } else if (c === 92) {
        if (p >= b.length) break;
        const e = b[p++];
        switch (e) {
          case 110:
            out.push(10);
            break;
          case 114:
            out.push(13);
            break;
          case 116:
            out.push(9);
            break;
          case 98:
            out.push(8);
            break;
          case 102:
            out.push(12);
            break;
          case 13:
            if (b[p] === 10) p++;
            break;
          case 10:
            break;
          default:
            if (e >= 48 && e <= 55) {
              let v = e - 48;
              for (let k = 0; k < 2 && p < b.length && b[p] >= 48 && b[p] <= 55; k++) v = v * 8 + (b[p++] - 48);
              out.push(v & 255);
            } else out.push(e);
        }
      } else out.push(c);
    }
    this.pos = p;
    return new Uint8Array(out);
  }

  hexString(): Uint8Array {
    const b = this.b;
    let p = this.pos + 1;
    const out: number[] = [];
    let hi = -1;
    while (p < b.length && b[p] !== 62) {
      const h = HEX[b[p++]];
      if (h < 0) continue;
      if (hi < 0) hi = h;
      else {
        out.push(hi * 16 + h);
        hi = -1;
      }
    }
    if (hi >= 0) out.push(hi * 16);
    this.pos = p + 1;
    return new Uint8Array(out);
  }

  array(): PValue[] {
    const a: PValue[] = [];
    for (;;) {
      const t = this.next();
      if (t === undefined || t === ']') break;
      if (typeof t === 'string') {
        // 配列の中の語（壊れたファイル）。辞書の終わりなら抜ける
        if (t === '>>') break;
        continue;
      }
      a.push(t);
    }
    return a;
  }

  dict(): PDict {
    const d: PDict = new Map();
    for (;;) {
      const k = this.next();
      if (k === undefined || k === '>>') break;
      if (!(k instanceof PName)) continue;
      const save = this.pos;
      const v = this.next();
      if (v === '>>') break;
      if (v === undefined) break;
      if (typeof v === 'string') {
        // 値のない鍵（壊れたファイル）。次の名前から続ける
        if (v !== 'R') this.pos = save + 0;
        continue;
      }
      d.set(k.name, v);
    }
    return d;
  }
}

function decodeNameBytes(b: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('shift_jis').decode(b);
  }
}

// ---------------------------------------------------------------------------
// 値を取り出す小さな関数
// ---------------------------------------------------------------------------

export const isDict = (v: unknown): v is PDict => v instanceof Map;
export const isName = (v: unknown, name?: string): v is PName => v instanceof PName && (name === undefined || v.name === name);
export const isBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array;
export const nameOf = (v: unknown): string | undefined => (v instanceof PName ? v.name : undefined);
export const numOf = (v: unknown, def = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : def);

/** PDF の文字列（題名・レイヤー名など）を JS の文字列にする。UTF-16（BOM 付き）・UTF-8（BOM 付き）・PDFDocEncoding */
export function textString(b: Uint8Array): string {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder('utf-8').decode(b.subarray(3));
  // PDFDocEncoding はほぼ Latin-1。ただし日本のソフトには Shift_JIS のまま書くものがあるので、それらしければ Shift_JIS で読む
  let high = false;
  for (const c of b) if (c >= 0x80) high = true;
  if (high) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(b);
    } catch {
      /* 次へ */
    }
    try {
      return new TextDecoder('shift_jis', { fatal: true }).decode(b);
    } catch {
      /* 次へ */
    }
  }
  return new TextDecoder('windows-1252').decode(b);
}
