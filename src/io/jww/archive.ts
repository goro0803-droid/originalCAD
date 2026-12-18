/**
 * MFC の CArchive 形式（Jw_cad の JWW ファイルの土台）のバイナリ読み書き。
 *
 * - 数値はリトルエンディアン（BYTE=1, WORD=2, DWORD=4, double=8 バイト）
 * - 文字列（CString）は長さ＋本体。長さは BYTE、255 以上なら 0xFF＋WORD、さらに 0xFFFF＋DWORD。
 *   0xFF 0xFFFE が先頭にあれば UTF-16 の文字列（その後ろに改めて長さが続く）。
 *   それ以外は ANSI（日本語の Windows では Shift_JIS）
 * - オブジェクトの一覧（CObList）は件数（WORD、65535 以上なら 0xFFFF＋DWORD）＋各オブジェクト。
 *   各オブジェクトの前にクラスの目印（タグ）が付く。初出のクラスは 0xFFFF＋スキーマ＋クラス名、
 *   2回目以降は 0x8000|通し番号。通し番号はクラスとオブジェクトの両方に 1 から順に振られる。
 */
import { canEncodeShiftJis, encodeShiftJis } from '../encoding.ts';
import { $t } from '../../i18n/index.ts';

const NEW_CLASS_TAG = 0xffff;
const CLASS_TAG = 0x8000;
const BIG_OBJECT_TAG = 0x7fff;
const BIG_CLASS_TAG = 0x80000000;

export class ArchiveError extends Error {}

export class ArReader {
  private view: DataView;
  private bytes: Uint8Array;
  pos = 0;
  private ansi: TextDecoder;
  private utf16 = new TextDecoder('utf-16le');
  /** 通し番号 → クラス名（オブジェクトの番号には null を入れる） */
  private loaded: (string | null)[] = [null];

  constructor(bytes: Uint8Array, ansiEncoding = 'shift_jis') {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.ansi = new TextDecoder(ansiEncoding);
  }

  get length(): number {
    return this.bytes.length;
  }

  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  private need(n: number): void {
    if (this.pos + n > this.bytes.length) {
      throw new ArchiveError($t`ファイルが途中で終わっています（${this.pos} バイト目）`);
    }
  }

  u8(): number {
    this.need(1);
    return this.view.getUint8(this.pos++);
  }

  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  raw(n: number): Uint8Array {
    this.need(n);
    const v = this.bytes.slice(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }

  /** CString。UTF-16 の文字列だったかどうかも返す */
  strEx(): { value: string; wide: boolean } {
    let wide = false;
    let len = this.u8();
    if (len === 0xff) {
      len = this.u16();
      if (len === 0xfffe) {
        wide = true;
        len = this.u8();
        if (len === 0xff) {
          len = this.u16();
          if (len === 0xffff) len = this.u32();
        }
      } else if (len === 0xffff) len = this.u32();
    }
    const n = wide ? len * 2 : len;
    this.need(n);
    const body = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return { value: (wide ? this.utf16 : this.ansi).decode(body), wide };
  }

  str(): string {
    return this.strEx().value;
  }

  /** 一覧の件数 */
  count(): number {
    const n = this.u16();
    return n === 0xffff ? this.u32() : n;
  }

  /**
   * オブジェクトのクラスの目印を読み、クラス名を返す（null のオブジェクトなら null）。
   * 呼んだ側は続けてオブジェクトの中身を読むこと。
   */
  objectClass(): string | null {
    const wTag = this.u16();
    if (wTag === 0) return null;
    let obTag: number;
    if (wTag === BIG_OBJECT_TAG) obTag = this.u32();
    else obTag = ((wTag & CLASS_TAG) << 16) | (wTag & ~CLASS_TAG);
    obTag >>>= 0;
    if (wTag === NEW_CLASS_TAG) {
      this.u16(); // スキーマ番号（Jw_cad ではファイルの版）
      const nameLen = this.u16();
      this.need(nameLen);
      const name = new TextDecoder('latin1').decode(this.bytes.subarray(this.pos, this.pos + nameLen));
      this.pos += nameLen;
      this.loaded.push(name);
      this.loaded.push(null);
      return name;
    }
    if (!(obTag & BIG_CLASS_TAG)) {
      throw new ArchiveError($t`想定外のオブジェクト参照です（${this.pos - 2} バイト目）`);
    }
    const idx = obTag & ~BIG_CLASS_TAG;
    const name = this.loaded[idx];
    if (!name) throw new ArchiveError($t`不明なクラス番号 ${idx} です（${this.pos - 2} バイト目）`);
    this.loaded.push(null);
    return name;
  }
}

export class ArWriter {
  private buf = new Uint8Array(1 << 16);
  private view = new DataView(this.buf.buffer);
  pos = 0;
  private classes = new Map<string, number>();
  private mapCount = 1;
  private schema: number;
  /** Shift_JIS で表せず UTF-16 で書いた文字列の数 */
  wideStrings = 0;

  constructor(schema: number) {
    this.schema = schema;
  }

  private grow(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const b = new Uint8Array(size);
    b.set(this.buf);
    this.buf = b;
    this.view = new DataView(b.buffer);
  }

  u8(v: number): void {
    this.grow(1);
    this.view.setUint8(this.pos++, v);
  }

  u16(v: number): void {
    this.grow(2);
    this.view.setUint16(this.pos, v, true);
    this.pos += 2;
  }

  u32(v: number): void {
    this.grow(4);
    this.view.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  i32(v: number): void {
    this.grow(4);
    this.view.setInt32(this.pos, v | 0, true);
    this.pos += 4;
  }

  f64(v: number): void {
    this.grow(8);
    this.view.setFloat64(this.pos, v, true);
    this.pos += 8;
  }

  raw(b: Uint8Array): void {
    this.grow(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

  private len(n: number): void {
    if (n < 0xff) this.u8(n);
    else if (n < 0xfffe) {
      this.u8(0xff);
      this.u16(n);
    } else {
      this.u8(0xff);
      this.u16(0xffff);
      this.u32(n);
    }
  }

  /** CString。Shift_JIS で表せる文字列は Shift_JIS、表せない文字を含むときは UTF-16 で書く */
  str(s: string, forceWide = false): void {
    if (forceWide || ![...s].every(canEncodeShiftJis)) {
      this.wideStrings++;
      this.u8(0xff);
      this.u16(0xfffe);
      this.len(s.length);
      for (let i = 0; i < s.length; i++) this.u16(s.charCodeAt(i));
      return;
    }
    const b = encodeShiftJis(s);
    this.len(b.length);
    this.raw(b);
  }

  count(n: number): void {
    if (n < 0xffff) this.u16(n);
    else {
      this.u16(0xffff);
      this.u32(n);
    }
  }

  /** オブジェクトのクラスの目印を書く。続けてオブジェクトの中身を書くこと */
  objectClass(name: string): void {
    const idx = this.classes.get(name);
    if (idx === undefined) {
      this.u16(NEW_CLASS_TAG);
      this.u16(this.schema);
      this.u16(name.length);
      for (let i = 0; i < name.length; i++) this.u8(name.charCodeAt(i));
      this.classes.set(name, this.mapCount++);
    } else if (idx < BIG_OBJECT_TAG) {
      this.u16(CLASS_TAG | idx);
    } else {
      this.u16(BIG_OBJECT_TAG);
      this.u32((BIG_CLASS_TAG | idx) >>> 0);
    }
    this.mapCount++;
  }

  bytes(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}
