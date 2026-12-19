/**
 * ストリームの復号（フィルター）。
 * FlateDecode・LZWDecode・ASCIIHexDecode・ASCII85Decode・RunLengthDecode と、その後の予測（Predictor）を戻す。
 * 画像用のフィルター（DCTDecode など）は図形にしないので扱わない（null を返す）。
 */
import { inflate } from './inflate.ts';
import { isDict, nameOf, numOf, type PDict, type PValue } from './objects.ts';

/** 画像の圧縮など、ここでは戻さないフィルター */
const IMAGE_FILTERS = new Set(['DCTDecode', 'DCT', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode', 'CCF']);

export interface DecodeResult {
  data: Uint8Array;
  /** 途中で壊れていて、読めた所までのとき false */
  ok: boolean;
}

/**
 * フィルターを順に戻す。resolve は間接参照をたどる関数。
 * 戻せないフィルター（画像用・知らないもの）があれば null
 */
export function decodeStream(dict: PDict, raw: Uint8Array, resolve: (v: PValue) => PValue): DecodeResult | null {
  const f = resolve(dict.get('Filter') ?? dict.get('F') ?? null);
  const p = resolve(dict.get('DecodeParms') ?? dict.get('DP') ?? null);
  const filters = Array.isArray(f) ? f.map((x) => nameOf(resolve(x))) : f ? [nameOf(f)] : [];
  const parms = Array.isArray(p) ? p.map((x) => resolve(x)) : [p];
  let data = raw;
  let ok = true;
  for (let i = 0; i < filters.length; i++) {
    const name = filters[i];
    const parm = parms[i];
    switch (name) {
      case 'FlateDecode':
      case 'Fl': {
        const r = inflate(data);
        data = r.data;
        ok &&= r.ok;
        data = predict(data, isDict(parm) ? parm : null, resolve);
        break;
      }
      case 'LZWDecode':
      case 'LZW': {
        const early = isDict(parm) ? numOf(resolve(parm.get('EarlyChange') ?? 1), 1) : 1;
        data = lzw(data, early !== 0);
        data = predict(data, isDict(parm) ? parm : null, resolve);
        break;
      }
      case 'ASCIIHexDecode':
      case 'AHx':
        data = asciiHex(data);
        break;
      case 'ASCII85Decode':
      case 'A85':
        data = ascii85(data);
        break;
      case 'RunLengthDecode':
      case 'RL':
        data = runLength(data);
        break;
      case 'Crypt':
        // 暗号化は読み込みの前に断っているので、ここに来るのは「Identity」（何もしない）だけ
        break;
      default:
        if (name && IMAGE_FILTERS.has(name)) return null;
        return null;
    }
  }
  return { data, ok };
}

/** 予測（Predictor）を戻す。2 = TIFF、10〜15 = PNG */
function predict(data: Uint8Array, parm: PDict | null, resolve: (v: PValue) => PValue): Uint8Array {
  if (!parm) return data;
  const pred = numOf(resolve(parm.get('Predictor') ?? 1), 1);
  if (pred <= 1) return data;
  const colors = Math.max(1, numOf(resolve(parm.get('Colors') ?? 1), 1));
  const bpc = Math.max(1, numOf(resolve(parm.get('BitsPerComponent') ?? 8), 8));
  const cols = Math.max(1, numOf(resolve(parm.get('Columns') ?? 1), 1));
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * cols) / 8);
  if (pred === 2) {
    if (bpc !== 8) return data;
    const out = data.slice();
    for (let r = 0; r + rowLen <= out.length; r += rowLen) for (let i = bpp; i < rowLen; i++) out[r + i] = (out[r + i] + out[r + i - bpp]) & 255;
    return out;
  }
  // PNG: 行ごとに先頭 1 バイトの種類つき
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  const prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const src = r * (rowLen + 1);
    const type = data[src];
    const row = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const x = data[src + 1 + i];
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v: number;
      switch (type) {
        case 1:
          v = x + a;
          break;
        case 2:
          v = x + b;
          break;
        case 3:
          v = x + ((a + b) >> 1);
          break;
        case 4: {
          const pp = a + b - c;
          const pa = Math.abs(pp - a);
          const pb = Math.abs(pp - b);
          const pc = Math.abs(pp - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default:
          v = x;
      }
      row[i] = v & 255;
    }
    prev.set(row);
  }
  return out;
}

function lzw(data: Uint8Array, early: boolean): Uint8Array {
  const out: number[] = [];
  let dict: Uint8Array[] = [];
  const reset = (): void => {
    dict = [];
    for (let i = 0; i < 256; i++) dict.push(new Uint8Array([i]));
    dict.push(new Uint8Array(0), new Uint8Array(0));
  };
  reset();
  let bits = 9;
  let buf = 0;
  let cnt = 0;
  let prev: Uint8Array | null = null;
  for (let p = 0; p < data.length || cnt >= bits; ) {
    while (cnt < bits && p < data.length) {
      buf = ((buf << 8) | data[p++]) >>> 0;
      cnt += 8;
    }
    if (cnt < bits) break;
    const code = (buf >>> (cnt - bits)) & ((1 << bits) - 1);
    cnt -= bits;
    buf &= (1 << cnt) - 1;
    if (code === 256) {
      reset();
      bits = 9;
      prev = null;
      continue;
    }
    if (code === 257) break;
    let entry: Uint8Array;
    if (code < dict.length) entry = dict[code];
    else if (prev) {
      entry = new Uint8Array(prev.length + 1);
      entry.set(prev);
      entry[prev.length] = prev[0];
    } else break;
    for (const c of entry) out.push(c);
    if (prev && dict.length < 4096) {
      const n = new Uint8Array(prev.length + 1);
      n.set(prev);
      n[prev.length] = entry[0];
      dict.push(n);
    }
    prev = entry;
    const size = dict.length + (early ? 1 : 0);
    if (size >= 4096) bits = 12;
    else if (size >= 2048) bits = 12;
    else if (size >= 1024) bits = 11;
    else if (size >= 512) bits = 10;
  }
  return new Uint8Array(out);
}

function asciiHex(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let hi = -1;
  for (const c of data) {
    if (c === 62) break;
    const h = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (h < 0) continue;
    if (hi < 0) hi = h;
    else {
      out.push(hi * 16 + h);
      hi = -1;
    }
  }
  if (hi >= 0) out.push(hi * 16);
  return new Uint8Array(out);
}

function ascii85(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  const group: number[] = [];
  let i = 0;
  // 先頭の「<~」は飛ばす
  while (i < data.length && (data[i] <= 32 || data[i] === 60)) {
    if (data[i] === 60 && data[i + 1] === 126) {
      i += 2;
      break;
    }
    if (data[i] === 60) break;
    i++;
  }
  for (; i < data.length; i++) {
    const c = data[i];
    if (c === 126) break; // ~>
    if (c <= 32) continue;
    if (c === 122 && group.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    if (c < 33 || c > 117) continue;
    group.push(c - 33);
    if (group.length === 5) {
      let v = 0;
      for (const g of group) v = v * 85 + g;
      out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
      group.length = 0;
    }
  }
  if (group.length > 1) {
    const n = group.length;
    while (group.length < 5) group.push(84);
    let v = 0;
    for (const g of group) v = v * 85 + g;
    const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, n - 1));
  }
  return new Uint8Array(out);
}

function runLength(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < data.length; ) {
    const n = data[i++];
    if (n === 128) break;
    if (n < 128) {
      for (let k = 0; k <= n && i < data.length; k++) out.push(data[i++]);
    } else {
      const v = data[i++];
      for (let k = 0; k < 257 - n; k++) out.push(v);
    }
  }
  return new Uint8Array(out);
}
