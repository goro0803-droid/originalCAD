/**
 * STEP 物理ファイル（ISO 10303-21、P21）の読み書きの部品。
 * DATA セクションのインスタンス「#番号 = 名前(引数);」と、複合インスタンス「#番号 = (名前(引数) 名前(引数) …);」を読む。
 */

/** 引数の値 */
import { $t } from '../../i18n/index.ts';
export type StepValue =
  | number
  | { s: string } // 文字列
  | { r: number } // インスタンスの参照 #番号
  | { e: string } // 列挙 .名前.
  | { t: string; v: StepValue[] } // 型付きの値 名前(…)
  | null // $ と *
  | StepValue[];

/** インスタンス。単純なものも複合のものも、部分（名前 → 引数）の集まりとして持つ */
export interface StepInstance {
  id: number;
  parts: Map<string, StepValue[]>;
}

export const isRef = (v: StepValue | undefined): v is { r: number } => !!v && typeof v === 'object' && !Array.isArray(v) && 'r' in v;
export const isStr = (v: StepValue | undefined): v is { s: string } => !!v && typeof v === 'object' && !Array.isArray(v) && 's' in v;
export const isEnum = (v: StepValue | undefined): v is { e: string } => !!v && typeof v === 'object' && !Array.isArray(v) && 'e' in v;
export const isTyped = (v: StepValue | undefined): v is { t: string; v: StepValue[] } =>
  !!v && typeof v === 'object' && !Array.isArray(v) && 't' in v;

/** STEP の文字列の書き方（\X2\…\X0\ など）を普通の文字列にする */
export function decodeStepString(raw: string): string {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === "'" && raw[i + 1] === "'") {
      out += "'";
      i += 2;
    } else if (c === '\\') {
      if (raw.startsWith('\\\\', i)) {
        out += '\\';
        i += 2;
      } else if (/^\\X2\\/i.test(raw.slice(i, i + 4))) {
        const end = raw.indexOf('\\X0\\', i + 4);
        const hex = raw.slice(i + 4, end < 0 ? raw.length : end);
        for (let k = 0; k + 4 <= hex.length; k += 4) out += String.fromCharCode(parseInt(hex.slice(k, k + 4), 16));
        i = end < 0 ? raw.length : end + 4;
      } else if (/^\\X4\\/i.test(raw.slice(i, i + 4))) {
        const end = raw.indexOf('\\X0\\', i + 4);
        const hex = raw.slice(i + 4, end < 0 ? raw.length : end);
        for (let k = 0; k + 8 <= hex.length; k += 8) out += String.fromCodePoint(parseInt(hex.slice(k, k + 8), 16));
        i = end < 0 ? raw.length : end + 4;
      } else if (/^\\X\\[0-9A-F]{2}/i.test(raw.slice(i, i + 5))) {
        out += String.fromCharCode(parseInt(raw.slice(i + 3, i + 5), 16));
        i += 5;
      } else if (/^\\S\\/i.test(raw.slice(i, i + 3)) && i + 3 < raw.length) {
        out += String.fromCharCode(raw.charCodeAt(i + 3) + 128);
        i += 4;
      } else if (/^\\P[A-I]\\/i.test(raw.slice(i, i + 4))) {
        i += 4;
      } else {
        out += c;
        i++;
      }
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** 普通の文字列を STEP の文字列（ASCII だけ）にする。ASCII 以外は \X2\…\X0\ */
export function encodeStepString(s: string): string {
  let out = '';
  let wide = '';
  const flush = (): void => {
    if (wide) out += `\\X2\\${wide}\\X0\\`;
    wide = '';
  };
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x20 && c < 0x7f) {
      flush();
      out += ch === "'" ? "''" : ch === '\\' ? '\\\\' : ch;
    } else if (c < 0x20 || c === 0x7f) {
      flush();
      out += ' ';
    } else {
      for (let k = 0; k < ch.length; k++) wide += ch.charCodeAt(k).toString(16).toUpperCase().padStart(4, '0');
    }
  }
  flush();
  return out;
}

class Lexer {
  i = 0;
  src: string;
  constructor(src: string) {
    this.src = src;
  }
  ws(): void {
    const s = this.src;
    for (;;) {
      while (this.i < s.length && /\s/.test(s[this.i])) this.i++;
      if (s.startsWith('/*', this.i)) {
        const e = s.indexOf('*/', this.i + 2);
        this.i = e < 0 ? s.length : e + 2;
      } else return;
    }
  }
  peek(): string {
    this.ws();
    return this.src[this.i] ?? '';
  }
  expect(c: string): void {
    if (this.peek() !== c) throw new Error($t`「${c}」がありません（${this.i} 文字目）`);
    this.i++;
  }
  keyword(): string {
    this.ws();
    const m = /^!?[A-Za-z_][A-Za-z0-9_]*/.exec(this.src.slice(this.i, this.i + 200));
    if (!m) throw new Error($t`名前がありません（${this.i} 文字目）`);
    this.i += m[0].length;
    return m[0].toUpperCase();
  }
  value(): StepValue {
    const c = this.peek();
    const s = this.src;
    if (c === "'") {
      let j = this.i + 1;
      let raw = '';
      for (;;) {
        if (j >= s.length) throw new Error($t`文字列が閉じていません`);
        if (s[j] === "'") {
          if (s[j + 1] === "'") {
            raw += "''";
            j += 2;
            continue;
          }
          break;
        }
        raw += s[j++];
      }
      this.i = j + 1;
      return { s: decodeStepString(raw.replace(/\r?\n/g, '')) };
    }
    if (c === '#') {
      this.i++;
      const m = /^\d+/.exec(s.slice(this.i, this.i + 20));
      if (!m) throw new Error($t`参照の番号がありません`);
      this.i += m[0].length;
      return { r: Number(m[0]) };
    }
    if (c === '.') {
      const e = s.indexOf('.', this.i + 1);
      const name = s.slice(this.i + 1, e).trim().toUpperCase();
      this.i = e + 1;
      return { e: name };
    }
    if (c === '$' || c === '*') {
      this.i++;
      return null;
    }
    if (c === '(') return this.list();
    if (c === '"') {
      const e = s.indexOf('"', this.i + 1);
      this.i = e + 1;
      return null;
    }
    if (/[-+0-9]/.test(c)) {
      const m = /^[-+]?\d*\.?\d*(?:[Ee][-+]?\d+)?/.exec(s.slice(this.i, this.i + 64));
      this.i += m![0].length;
      const v = Number(m![0]);
      if (!Number.isFinite(v)) throw new Error($t`数の書き方が正しくありません`);
      return v;
    }
    const name = this.keyword();
    return { t: name, v: this.list() };
  }
  list(): StepValue[] {
    this.expect('(');
    const out: StepValue[] = [];
    if (this.peek() === ')') {
      this.i++;
      return out;
    }
    for (;;) {
      out.push(this.value());
      const c = this.peek();
      if (c === ',') {
        this.i++;
        continue;
      }
      if (c === ')') {
        this.i++;
        return out;
      }
      throw new Error($t`「,」か「)」がありません（${this.i} 文字目）`);
    }
  }
}

export interface StepFile {
  header: Map<string, StepValue[]>;
  data: Map<number, StepInstance>;
  /** 読めなかったインスタンスの数 */
  broken: number;
}

/** P21 の文字列を読む */
export function parseStep(text: string): StepFile {
  const lx = new Lexer(text);
  const header = new Map<string, StepValue[]>();
  const data = new Map<number, StepInstance>();
  let broken = 0;
  const hs = text.search(/HEADER\s*;/i);
  const ds = text.search(/DATA\s*;/i);
  if (ds < 0) throw new Error($t`DATA セクションがありません`);
  if (hs >= 0 && hs < ds) {
    lx.i = text.indexOf(';', hs) + 1;
    while (lx.i < ds) {
      try {
        const name = lx.keyword();
        if (name === 'ENDSEC') break;
        header.set(name, lx.list());
        lx.expect(';');
      } catch {
        break;
      }
    }
  }
  lx.i = text.indexOf(';', ds) + 1;
  for (;;) {
    const c = lx.peek();
    if (c === '') break;
    if (c !== '#') {
      // ENDSEC;
      const name = lx.keyword();
      if (name === 'ENDSEC') break;
      const e = text.indexOf(';', lx.i);
      lx.i = e < 0 ? text.length : e + 1;
      continue;
    }
    const start = lx.i;
    try {
      lx.i++;
      const m = /^\d+/.exec(text.slice(lx.i, lx.i + 20));
      if (!m) throw new Error($t`番号がありません`);
      lx.i += m[0].length;
      const id = Number(m[0]);
      lx.expect('=');
      const parts = new Map<string, StepValue[]>();
      if (lx.peek() === '(') {
        lx.i++;
        while (lx.peek() !== ')') {
          const name = lx.keyword();
          parts.set(name, lx.list());
        }
        lx.i++;
      } else {
        const name = lx.keyword();
        parts.set(name, lx.list());
      }
      lx.expect(';');
      data.set(id, { id, parts });
    } catch {
      broken++;
      // 次の「;」の後から読み直す（文字列の中の「;」は気にしない）
      const e = text.indexOf(';', start + 1);
      lx.i = e < 0 ? text.length : e + 1;
    }
  }
  return { header, data, broken };
}

// ---------------------------------------------------------------- 書き出し

/** P21 の DATA セクションを組み立てる */
export class StepWriter {
  private n = 0;
  lines: string[] = [];

  /** インスタンスを足して、その参照（#番号）を返す。body は「名前(引数)」か、複合なら「(名前(引数) …)」 */
  add(body: string): string {
    this.n += 10;
    this.lines.push(`#${this.n}=${body};`);
    return `#${this.n}`;
  }

  /** 番号だけ先に取る（参照が前後するとき用） */
  reserve(): string {
    this.n += 10;
    return `#${this.n}`;
  }

  set(ref: string, body: string): void {
    this.lines.push(`${ref}=${body};`);
  }
}

/** 文字列の引数 */
export const sq = (s: string): string => `'${encodeStepString(s)}'`;

/** 長さ（小数 6 桁） */
export function len6(v: number): string {
  const s = (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6);
  return s === '-0.000000' ? '0.000000' : s;
}

/** 角度（ラジアン）・方向・倍率（小数 14 桁） */
export function real14(v: number): string {
  const s = (Math.abs(v) < 5e-15 ? 0 : v).toFixed(14);
  return s.startsWith('-0.') && Number(s) === 0 ? s.slice(1) : s;
}
