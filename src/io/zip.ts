/**
 * ZIP の読み書き（SXF の SFZ・P2Z 用）。
 * 追加の部品を使わず、ブラウザと Node.js の両方にある CompressionStream・DecompressionStream（deflate-raw）で圧縮する。
 *
 * ファイル名: 書くときは、Shift_JIS で表せる名前は Shift_JIS で書く（日本の古い CAD ソフトでも読めるように）。
 * 表せない文字があるときは UTF-8 で書き、UTF-8 の印（フラグ 0x0800）を付ける。
 * 読むときは、UTF-8 の印があれば UTF-8、なければ Shift_JIS として読む。
 */
import { canEncodeShiftJis, encodeShiftJis } from './encoding.ts';
import { $t } from '../i18n/index.ts';

export interface ZipFileEntry {
  /** ZIP の中の場所（フォルダーの区切りは /） */
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function pipe(data: Uint8Array, stream: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  const out = new Blob([data as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

const deflateRaw = (d: Uint8Array): Promise<Uint8Array> =>
  pipe(d, new CompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>);
const inflateRaw = (d: Uint8Array): Promise<Uint8Array> =>
  pipe(d, new DecompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>);

/** ZIP の日時（MS-DOS 形式。2 秒単位） */
function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function encodeName(name: string): { bytes: Uint8Array; utf8: boolean } {
  if ([...name].every((ch) => canEncodeShiftJis(ch))) return { bytes: encodeShiftJis(name), utf8: false };
  return { bytes: new TextEncoder().encode(name), utf8: true };
}

/** ZIP を作る（縮まないファイルは圧縮せずに入れる） */
export async function makeZip(entries: ZipFileEntry[], date = new Date()): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const { time, date: day } = dosTime(date);
  for (const e of entries) {
    const { bytes: name, utf8 } = encodeName(e.name);
    const flags = utf8 ? 0x0800 : 0;
    const packed = await deflateRaw(e.data);
    const stored = packed.length >= e.data.length;
    const body = stored ? e.data : packed;
    const method = stored ? 0 : 8;
    const crc = crc32(e.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, flags, true);
    local.setUint16(8, method, true);
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, e.data.length, true);
    local.setUint16(26, name.length, true);
    const head = new DataView(new ArrayBuffer(46));
    head.setUint32(0, 0x02014b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(6, 20, true);
    head.setUint16(8, flags, true);
    head.setUint16(10, method, true);
    head.setUint16(12, time, true);
    head.setUint16(14, day, true);
    head.setUint32(16, crc, true);
    head.setUint32(20, body.length, true);
    head.setUint32(24, e.data.length, true);
    head.setUint16(28, name.length, true);
    head.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, body);
    central.push(new Uint8Array(head.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const centralSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let p = 0;
  for (const a of all) {
    out.set(a, p);
    p += a.length;
  }
  return out;
}

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 22 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** ZIP の中のファイルを全部取り出す（フォルダーの項目は除く） */
export async function readZip(bytes: Uint8Array): Promise<ZipFileEntry[]> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 最後の「中央ディレクトリの終わり」を後ろから探す（後ろにコメントが付くことがある）
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error($t`ZIP ファイルが壊れています（目次が見つかりません）`);
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const sjis = new TextDecoder('shift_jis');
  const utf8 = new TextDecoder('utf-8');
  const out: ZipFileEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error($t`ZIP ファイルが壊れています（目次が読めません）`);
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localAt = dv.getUint32(p + 42, true);
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    const name = (flags & 0x0800 ? utf8 : sjis).decode(nameBytes);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error($t`パスワード付きの ZIP には対応していません`);
    if (localAt + 30 > bytes.length || dv.getUint32(localAt, true) !== 0x04034b50) throw new Error($t`ZIP ファイルが壊れています（${name}）`);
    const start = localAt + 30 + dv.getUint16(localAt + 26, true) + dv.getUint16(localAt + 28, true);
    const body = bytes.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = body.slice();
    else if (method === 8) data = await inflateRaw(body);
    else throw new Error($t`対応していない圧縮方式の ZIP です（方式 ${method}）`);
    if (crc32(data) !== crc) throw new Error($t`ZIP の中のファイルが壊れています（${name}）`);
    out.push({ name, data });
  }
  return out;
}
