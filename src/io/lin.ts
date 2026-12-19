/**
 * 線種ファイル（AutoCAD・IJCAD の .lin）の読み込み。
 *
 *   ;; コメント
 *   *DASHED,破線 __ __ __
 *   A,12.7,-6.35
 *
 * 「*名前,説明」の行のあとに「A,長さ,長さ,…」の行が続く（正=線・負=空白・0=点。図面の単位のまま）。
 * 行の終わりが「,」なら次の行に続く。
 * 文字や図形の入った線種（["GAS",STANDARD,S=2.54,…] や [TRACK1,ltypeshp.shx,…]）は、
 * 文字・図形を省いて、線と空白だけを読む（文字・図形は長さを持たないので、間隔はそのまま）。
 */
import type { LineTypeDef } from '../core/document.ts';
import { isValidUtf8 } from './encoding.ts';

export interface LinEntry extends LineTypeDef {
  /** 省いた文字・図形の数（0 なら線と空白だけの線種） */
  skipped: number;
}

export interface LinProblem {
  /** 行番号（1 から） */
  line: number;
  name: string;
  /** noPattern=線の並びの行がない / noAlign=「A,」で始まっていない / badValue=数でない値 / noName=名前がない */
  kind: 'noPattern' | 'noAlign' | 'badValue' | 'noName';
  value?: string;
}

export interface LinFile {
  lineTypes: LinEntry[];
  /** 読めなかった定義 */
  problems: LinProblem[];
}

/** .lin のバイト列を文字にする。UTF-8 として正しければ UTF-8、そうでなければ Shift_JIS */
export function decodeLin(bytes: Uint8Array): string {
  let b = bytes;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
  return new TextDecoder(isValidUtf8(b) ? 'utf-8' : 'shift_jis').decode(b);
}

/** 「,」で区切る。ただし [ ] と " " の中の「,」では区切らない */
function splitFields(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  let quote = false;
  for (const ch of s) {
    if (quote) {
      cur += ch;
      if (ch === '"' || ch === '”') quote = false;
      continue;
    }
    if (ch === '"' || ch === '“') quote = true;
    else if (ch === '[') depth++;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parseLin(text: string): LinFile {
  const lineTypes: LinEntry[] = [];
  const problems: LinProblem[] = [];
  const seen = new Set<string>();
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);

  let head: { name: string; description: string; line: number } | null = null;
  let body = '';
  let bodyLine = 0;

  const finish = (): void => {
    const h = head;
    const b = body;
    head = null;
    body = '';
    if (!h) return;
    if (!b) {
      problems.push({ line: h.line, name: h.name, kind: 'noPattern' });
      return;
    }
    const f = splitFields(b);
    if (f[0].toUpperCase() !== 'A') {
      problems.push({ line: bodyLine, name: h.name, kind: 'noAlign' });
      return;
    }
    const pattern: number[] = [];
    let skipped = 0;
    for (const v of f.slice(1)) {
      if (v === '') continue;
      if (v.startsWith('[')) {
        skipped++;
        continue;
      }
      const n = Number(v.normalize('NFKC'));
      if (!Number.isFinite(n)) {
        problems.push({ line: bodyLine, name: h.name, kind: 'badValue', value: v });
        return;
      }
      pattern.push(n);
    }
    // 同じ名前が 2 度あれば、AutoCAD と同じく最初のものを使う
    const k = h.name.toUpperCase();
    if (seen.has(k)) return;
    seen.add(k);
    // 空白（負の値）がなければ実線
    const solid = !pattern.some((v) => v < 0);
    lineTypes.push({ name: h.name, description: h.description, pattern: solid ? [] : pattern, skipped });
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith(';')) continue;
    if (raw.startsWith('*')) {
      finish();
      const c = raw.indexOf(',');
      const name = (c < 0 ? raw.slice(1) : raw.slice(1, c)).trim();
      const description = c < 0 ? '' : raw.slice(c + 1).trim();
      if (!name) {
        problems.push({ line: i + 1, name: '', kind: 'noName' });
        continue;
      }
      head = { name, description, line: i + 1 };
      continue;
    }
    if (!head) continue; // 定義の外の行は無視
    if (!body) bodyLine = i + 1;
    body += raw;
    // 行末が「,」なら次の行に続く。そうでなければ 1 つの定義の終わり
    if (!raw.endsWith(',')) finish();
  }
  finish();
  return { lineTypes, problems };
}
