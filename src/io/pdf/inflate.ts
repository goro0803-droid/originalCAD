/**
 * deflate（zlib）の展開。PDF の FlateDecode に使う。
 *
 * ブラウザの DecompressionStream は、データの途中が壊れていたり、後ろに余分なバイトがあったりすると
 * それまでに展開できた分も含めてすべて失敗にしてしまう。PDF には、そうした少し壊れた圧縮データがよくあるので、
 * 自前で展開し、壊れていたら「そこまでに展開できた分」を返す。
 * 同期で動くので、PDF の読み込み全体を同期で書ける。
 */

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** ハフマン符号の早見表。表の番号 = 読んだビット（下位から）、値 = 記号 << 4 | 符号の長さ（-1 は無効） */
interface Huffman {
  table: Int32Array;
  bits: number;
}

function buildHuffman(lengths: ArrayLike<number>, n: number): Huffman {
  let max = 0;
  for (let i = 0; i < n; i++) if (lengths[i] > max) max = lengths[i];
  if (max === 0) return { table: new Int32Array(1).fill(-1), bits: 0 };
  const count = new Uint16Array(16);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  count[0] = 0;
  const next = new Uint16Array(16);
  let code = 0;
  for (let b = 1; b <= max; b++) {
    code = (code + count[b - 1]) << 1;
    next[b] = code;
  }
  const size = 1 << max;
  const table = new Int32Array(size).fill(-1);
  for (let s = 0; s < n; s++) {
    const len = lengths[s];
    if (!len) continue;
    const c = next[len]++;
    // deflate は下位ビットから読むので、符号を反転して表の番号にする
    let r = 0;
    for (let k = 0; k < len; k++) r |= ((c >> k) & 1) << (len - 1 - k);
    for (let j = r; j < size; j += 1 << len) table[j] = (s << 4) | len;
  }
  return { table, bits: max };
}

let FIXED_LIT: Huffman | null = null;
let FIXED_DIST: Huffman | null = null;

function fixedTables(): [Huffman, Huffman] {
  if (!FIXED_LIT || !FIXED_DIST) {
    const l = new Uint8Array(288);
    for (let i = 0; i < 144; i++) l[i] = 8;
    for (let i = 144; i < 256; i++) l[i] = 9;
    for (let i = 256; i < 280; i++) l[i] = 7;
    for (let i = 280; i < 288; i++) l[i] = 8;
    FIXED_LIT = buildHuffman(l, 288);
    FIXED_DIST = buildHuffman(new Uint8Array(30).fill(5), 30);
  }
  return [FIXED_LIT, FIXED_DIST];
}

class Truncated extends Error {}

class Inflater {
  private pos: number;
  private buf = 0;
  private cnt = 0;
  /** データの終わりを越えて読んだバイト数（越えすぎたら打ち切る） */
  private over = 0;
  out: Uint8Array;
  len = 0;

  private data: Uint8Array;
  constructor(data: Uint8Array, start: number) {
    this.data = data;
    this.pos = start;
    this.out = new Uint8Array(Math.max(1024, data.length * 4));
  }

  private need(n: number): void {
    while (this.cnt < n) {
      if (this.pos < this.data.length) this.buf |= this.data[this.pos++] << this.cnt;
      else if (++this.over > 4) throw new Truncated();
      this.cnt += 8;
    }
  }

  private bits(n: number): number {
    if (n === 0) return 0;
    this.need(n);
    const v = this.buf & ((1 << n) - 1);
    this.buf >>>= n;
    this.cnt -= n;
    return v;
  }

  private decode(h: Huffman): number {
    if (h.bits === 0) throw new Error('empty code');
    this.need(h.bits);
    const e = h.table[this.buf & ((1 << h.bits) - 1)];
    if (e < 0) throw new Error('bad code');
    const len = e & 15;
    this.buf >>>= len;
    this.cnt -= len;
    return e >> 4;
  }

  private ensure(n: number): void {
    if (this.len + n <= this.out.length) return;
    let size = this.out.length * 2;
    while (size < this.len + n) size *= 2;
    const o = new Uint8Array(size);
    o.set(this.out.subarray(0, this.len));
    this.out = o;
  }

  run(): void {
    let last = 0;
    while (!last) {
      last = this.bits(1);
      const type = this.bits(2);
      if (type === 0) this.stored();
      else if (type === 1) {
        const [l, d] = fixedTables();
        this.codes(l, d);
      } else if (type === 2) this.dynamic();
      else throw new Error('bad block type');
    }
  }

  private stored(): void {
    // バイトの区切りまで捨てる
    this.buf >>>= this.cnt & 7;
    this.cnt -= this.cnt & 7;
    const n = this.bits(16);
    this.bits(16); // NLEN（確かめない）
    this.ensure(n);
    let k = 0;
    // ビットの入れ物に残っているバイトから先に使う
    while (k < n && this.cnt >= 8) {
      this.out[this.len++] = this.buf & 255;
      this.buf >>>= 8;
      this.cnt -= 8;
      k++;
    }
    const avail = Math.min(n - k, this.data.length - this.pos);
    this.out.set(this.data.subarray(this.pos, this.pos + avail), this.len);
    this.len += avail;
    this.pos += avail;
    if (k + avail < n) throw new Truncated();
  }

  private dynamic(): void {
    const nlen = this.bits(5) + 257;
    const ndist = this.bits(5) + 1;
    const ncode = this.bits(4) + 4;
    const cl = new Uint8Array(19);
    for (let i = 0; i < ncode; i++) cl[CL_ORDER[i]] = this.bits(3);
    const clh = buildHuffman(cl, 19);
    const lengths = new Uint8Array(nlen + ndist);
    for (let i = 0; i < nlen + ndist; ) {
      const sym = this.decode(clh);
      if (sym < 16) lengths[i++] = sym;
      else {
        let rep = 0;
        let val = 0;
        if (sym === 16) {
          if (i === 0) throw new Error('bad repeat');
          val = lengths[i - 1];
          rep = 3 + this.bits(2);
        } else if (sym === 17) rep = 3 + this.bits(3);
        else rep = 11 + this.bits(7);
        if (i + rep > nlen + ndist) throw new Error('bad lengths');
        while (rep--) lengths[i++] = val;
      }
    }
    this.codes(buildHuffman(lengths, nlen), buildHuffman(lengths.subarray(nlen), ndist));
  }

  /** データの終わりを越えて、足した 0 のビットまで使ってしまったか */
  private pastEnd(): boolean {
    return this.over > 0 && this.cnt < this.over * 8;
  }

  private codes(lit: Huffman, dist: Huffman): void {
    for (;;) {
      const mark = this.len;
      const sym = this.decode(lit);
      if (this.pastEnd()) {
        this.len = mark;
        throw new Truncated();
      }
      if (sym < 256) {
        if (this.len >= this.out.length) this.ensure(1);
        this.out[this.len++] = sym;
      } else if (sym === 256) return;
      else {
        const li = sym - 257;
        if (li >= 29) throw new Error('bad length');
        const n = LEN_BASE[li] + this.bits(LEN_EXTRA[li]);
        const di = this.decode(dist);
        if (di >= 30) throw new Error('bad distance');
        const d = DIST_BASE[di] + this.bits(DIST_EXTRA[di]);
        if (this.pastEnd()) {
          this.len = mark;
          throw new Truncated();
        }
        if (d > this.len) throw new Error('distance too far');
        this.ensure(n);
        const o = this.out;
        let from = this.len - d;
        for (let k = 0; k < n; k++) o[this.len++] = o[from++];
      }
    }
  }
}

/**
 * zlib 形式（先頭 2 バイトの見出しつき）か、見出しのない deflate を展開する。
 * 壊れていたら、そこまでに展開できた分を返す（ok = false）
 */
export function inflate(data: Uint8Array): { data: Uint8Array; ok: boolean } {
  let start = 0;
  if (data.length >= 2 && (data[0] & 0x0f) === 8 && (data[0] >> 4) <= 7 && ((data[0] << 8) | data[1]) % 31 === 0) {
    start = data[1] & 0x20 ? 6 : 2;
  }
  const inf = new Inflater(data, start);
  let ok = true;
  try {
    inf.run();
  } catch {
    ok = false;
  }
  return { data: inf.out.slice(0, inf.len), ok };
}

/** 見出しのない deflate を展開する（gzip の中身など。zlib の見出しと見間違えないように、見出しを探さない） */
export function inflateRaw(data: Uint8Array): { data: Uint8Array; ok: boolean } {
  const inf = new Inflater(data, 0);
  let ok = true;
  try {
    inf.run();
  } catch {
    ok = false;
  }
  return { data: inf.out.slice(0, inf.len), ok };
}
