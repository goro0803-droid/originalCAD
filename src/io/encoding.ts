/**
 * 文字コードの変換。
 * ブラウザの TextDecoder は Shift_JIS を読めるが、書き出し（エンコード）はできないため、
 * 変換表を TextDecoder から自動生成して Shift_JIS への書き出しを実現する。
 */

const CP_MAP: Record<string, string> = {
  ANSI_932: 'shift_jis',
  DOS932: 'shift_jis',
  ANSI_936: 'gbk',
  ANSI_949: 'euc-kr',
  ANSI_950: 'big5',
  ANSI_874: 'windows-874',
  ANSI_1250: 'windows-1250',
  ANSI_1251: 'windows-1251',
  ANSI_1252: 'windows-1252',
  ANSI_1253: 'windows-1253',
  ANSI_1254: 'windows-1254',
  ANSI_1255: 'windows-1255',
  ANSI_1256: 'windows-1256',
  ANSI_1257: 'windows-1257',
  ANSI_1258: 'windows-1258',
  UTF8: 'utf-8',
  'UTF-8': 'utf-8',
};

/** DXF の $DWGCODEPAGE の値 → TextDecoder のエンコーディング名 */
export function codePageToEncoding(cp: string): string | null {
  return CP_MAP[cp.trim().toUpperCase()] ?? null;
}

export function isValidUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Unicode のコードポイント → Shift_JIS のバイト（2バイトは上位<<8|下位） */
let sjisTable: Map<number, number> | null = null;

function buildSjisTable(): Map<number, number> {
  const t = new Map<number, number>();
  const dec = new TextDecoder('shift_jis');
  const buf = new Uint8Array(2);
  for (let lead = 0x81; lead <= 0xfc; lead++) {
    if (lead > 0x9f && lead < 0xe0) continue;
    for (let trail = 0x40; trail <= 0xfc; trail++) {
      if (trail === 0x7f) continue;
      buf[0] = lead;
      buf[1] = trail;
      const s = dec.decode(buf);
      if (s.length !== 1 || s === '�') continue;
      const cp = s.charCodeAt(0);
      if (!t.has(cp)) t.set(cp, (lead << 8) | trail);
    }
  }
  // 半角カナ
  for (let b = 0xa1; b <= 0xdf; b++) t.set(0xff61 + (b - 0xa1), b);
  // Windows の慣習に合わせた置き換え
  if (!t.has(0xa5)) t.set(0xa5, 0x5c); // ¥ → \
  if (!t.has(0x203e)) t.set(0x203e, 0x7e); // ‾ → ~
  return t;
}

/**
 * 文字列を Shift_JIS（CP932）のバイト列にする。
 * @param fallback Shift_JIS にない文字の代わりに出力する ASCII 文字列
 */
export function encodeShiftJis(str: string, fallback: (cp: number) => string = () => '?'): Uint8Array {
  const t = (sjisTable ??= buildSjisTable());
  let out = new Uint8Array(Math.max(16, str.length * 2));
  let n = 0;
  const push = (b: number) => {
    if (n >= out.length) {
      const bigger = new Uint8Array(out.length * 2);
      bigger.set(out);
      out = bigger;
    }
    out[n++] = b;
  };
  for (const ch of str) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) {
      push(cp);
      continue;
    }
    const v = t.get(cp);
    if (v !== undefined) {
      if (v > 0xff) {
        push(v >> 8);
        push(v & 0xff);
      } else push(v);
      continue;
    }
    for (const c of fallback(cp)) push(c.charCodeAt(0) & 0x7f);
  }
  return out.slice(0, n);
}

/** Shift_JIS で表せる文字か */
export function canEncodeShiftJis(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if (cp < 0x80) return true;
  return (sjisTable ??= buildSjisTable()).has(cp);
}
