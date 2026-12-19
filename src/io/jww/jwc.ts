/**
 * Jw_cad の DOS 版の図面（JWC）を読む。
 *
 * JWC の作りは公開の仕様書がないため、オープンソースの ezjww（MIT ライセンス、Copyright (c) 2026 k-tanaka、
 * https://github.com/monozukuri-ai/ezjww）の資料とソースコードを読んで、ファイルの作りだけを調べて自分で書いた。
 *
 * 作り（数値はすべてリトルエンディアン。実数は単精度 f32）:
 *   0〜39       目印 "jw_cad(c)data.......a.f.m..............."（22 バイト目が f か . かで前置きの長さが違う）
 *   200・400・600  文字で書いた設定（カンマ区切り、NUL で終わる）
 *               200 の欄: [0]線の数 [1]円・円弧の数 [2]文字の数 [3]点の数 [4]仮点の数 [10]書込みレイヤ（上位 4 ビットがグループ）
 *                         [11]用紙（0〜4=A0〜A4, 8=2A…） [30]用紙の幅の座標値（既定 518）
 *               600 の欄: [0]・[1] 文字列の置き場の始まりと終わり（"SSSS:OOOO"）
 *   800〜      仮点 X（f32 × 101）、1204〜 仮点 Y、1608〜 仮点のレイヤ（1 バイト × 101。番号 1〜100 を使う）
 *   1709〜     文字種 0〜10 の線色・幅・高さ・間隔（u16 × 11 ずつ、0.1 mm 単位。0 は自由な大きさ）
 *   1797〜     レイヤグループ 0〜F の縮尺（22 バイト目が f なら f32 × 16、. なら u16 × 16）
 *   その後      グループ・レイヤの編集の印（16+256 バイト）、表示の印（16+256 バイト）、書込みレイヤ（16 バイト）
 *   前置きのあと  線（22 バイト）・円弧（32 バイト）・文字（24 バイト）・文字列の置き場・点（12 バイト）・名前の置き場（2304 バイト）
 *
 * 座標は、用紙の左下を原点に、用紙の幅を「用紙の幅の座標値」（518）とした値。
 * 用紙の中心を原点にした mm（図寸）に直して、JWW と同じ図形にして変換する（色・線種・レイヤの扱いが JWW と同じため）。
 */
import { defaultJwwHeader } from './defaults.ts';
import type { JwwBase, JwwEntity, JwwFile, JwwMoji } from './format.ts';
import { paperOf } from './common.ts';
import { $t } from '../../i18n/index.ts';

const MAGIC = 'jw_cad(c)data';
const SIGNATURE = 'jw_cad(c)data.......a.f.m...............';
const NAMES_SIZE = 2304;

export function isJwc(bytes: Uint8Array): boolean {
  return bytes.length >= 40 && new TextDecoder('latin1').decode(bytes.subarray(0, MAGIC.length)) === MAGIC;
}

class JwcError extends Error {}

/** JWC を読んで、JWW と同じ形（図寸 mm・用紙の中心が原点）にする */
export function parseJwc(bytes: Uint8Array): JwwFile {
  if (!isJwc(bytes)) throw new JwcError($t`JWC ファイルではありません（先頭に jw_cad(c)data がありません）`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const latin = new TextDecoder('latin1');
  const sjis = new TextDecoder('shift_jis');
  const warnings: string[] = [];

  // 目印。22 バイト目で前置きの長さが決まる
  const sig = latin.decode(bytes.subarray(0, 40));
  for (let i = 0; i < 40; i++) {
    if (i === 22 || i === 24) continue;
    if (sig[i] !== SIGNATURE[i]) throw new JwcError($t`この版の JWC には対応していません（${i} バイト目）`);
  }
  const floatScales = sig[22] === 'f';
  if (sig[22] !== 'f' && sig[22] !== '.') throw new JwcError($t`この版の JWC には対応していません（${22} バイト目）`);
  const headerSize = floatScales ? 2421 : 2389;
  if (bytes.length < headerSize) throw new JwcError($t`ファイルが途中で終わっています（${bytes.length} バイト）`);
  const shift = floatScales ? 0 : -32;

  const csv = (at: number): string[] => {
    let end = at;
    while (end < at + 199 && bytes[end] !== 0) end++;
    return latin.decode(bytes.subarray(at, end)).split(',').map((s) => s.trim());
  };
  const c0 = csv(200);
  const c2 = csv(600);
  const int = (s: string | undefined, what: string): number => {
    const v = Number(s);
    if (!Number.isInteger(v) || v < 0) throw new JwcError($t`JWC の設定が読めません（${what}）`);
    return v;
  };
  const nLine = int(c0[0], $t`線の数`);
  const nArc = int(c0[1], $t`円・円弧の数`);
  const nText = int(c0[2], $t`文字の数`);
  const nPoint = int(c0[3], $t`点の数`);
  const nTemp = Math.min(int(c0[4] ?? '0', $t`仮点の数`), 100);
  const writeSel = Number(c0[10]) || 0;
  const paperCode = Number(c0[11]);
  const paper = paperOf(Number.isInteger(paperCode) ? paperCode : 3);
  const extent = Number(c0[30]) > 0 ? Number(c0[30]) : 518;

  // 文字列の置き場（"SSSS:OOOO" は segment * 65536 + offset）
  const far = (s: string | undefined): number => {
    const m = /^([0-9a-f]{1,5}):([0-9a-f]{1,4})$/i.exec(s ?? '');
    if (!m) throw new JwcError($t`JWC の文字列の置き場が読めません`);
    return parseInt(m[1], 16) * 65536 + parseInt(m[2], 16);
  };
  const poolStartAddr = far(c2[0]);
  const poolLen = far(c2[1]) - poolStartAddr;
  if (poolLen < 0) throw new JwcError($t`JWC の文字列の置き場が読めません`);

  const linesAt = headerSize;
  const arcsAt = linesAt + 22 * nLine;
  const textsAt = arcsAt + 32 * nArc;
  const poolAt = textsAt + 24 * nText;
  const pointsAt = poolAt + poolLen;
  const namesAt = pointsAt + 12 * nPoint;
  const expected = namesAt + NAMES_SIZE;
  if (bytes.length < expected) throw new JwcError($t`ファイルが途中で終わっています（${bytes.length} / ${expected} バイト）`);
  if (bytes.length > expected) warnings.push($t`ファイルの最後に、読まなかったデータが ${bytes.length - expected} バイトあります`);

  const f32 = (at: number): number => dv.getFloat32(at, true);
  const u16 = (at: number): number => dv.getUint16(at, true);
  const i32 = (at: number): number => dv.getInt32(at, true);

  // 座標の換算（用紙の左下が原点・幅が extent → 用紙の中心が原点の mm）
  const k = paper.w / extent;
  const X = (x: number): number => x * k - paper.w / 2;
  const Y = (y: number): number => y * k - paper.h / 2;
  const deg = (raw: number): number => raw / 65536;
  const rad = (d: number): number => (d * Math.PI) / 180;

  // ヘッダー（縮尺・レイヤ・用紙）
  const header = defaultJwwHeader();
  header.version = 300;
  header.paperSize = paper.code;
  header.writeGroup = (writeSel >> 4) & 15;
  const editAt = 1861 + shift;
  const visibleAt = 2133 + shift;
  const writeAt = 2405 + shift;
  const stateOf = (edit: number, visible: number): number => (!(visible & 1) ? 0 : edit & 1 && !(edit & 2) ? 2 : 1);
  const name = (at: number, n: number): string => {
    let e = at;
    while (e < at + n && bytes[e] !== 0) e++;
    // 枠いっぱいの名前は、2 バイト文字が半分で切れていることがある。その半端な文字は落とす
    return sjis.decode(bytes.subarray(at, e)).replace(/\uFFFD+$/, '').trim();
  };
  for (let g = 0; g < 16; g++) {
    const G = header.groups[g];
    const s = floatScales ? f32(1797 + 4 * g) : u16(1797 + 2 * g);
    G.scale = Number.isFinite(s) && s > 0 ? s : 1;
    G.state = stateOf(bytes[editAt + g], bytes[visibleAt + g]);
    G.writeLayer = bytes[writeAt + g] & 15;
    G.name = name(namesAt + 2048 + 16 * g, 16);
    for (let l = 0; l < 16; l++) {
      const i = 16 + 16 * g + l;
      G.layers[l].state = stateOf(bytes[editAt + i], bytes[visibleAt + i]);
      G.layers[l].name = name(namesAt + 8 * (16 * g + l), 8);
    }
  }
  const wg = header.groups[header.writeGroup];
  wg.writeLayer = writeSel & 15;
  if (wg.state !== 0) wg.state = 3;
  if (wg.layers[wg.writeLayer].state !== 0) wg.layers[wg.writeLayer].state = 3;

  // 文字種 1〜10 の大きさ（0.1 mm 単位）
  const preset = (i: number): { color: number; sizeX: number; sizeY: number; spacing: number } => ({
    color: u16(1709 + 2 * i),
    sizeX: u16(1731 + 2 * i) / 10,
    sizeY: u16(1753 + 2 * i) / 10,
    spacing: u16(1775 + 2 * i) / 10,
  });
  for (let i = 1; i <= 10; i++) {
    const p = preset(i);
    if (header.textTypes[i - 1] && p.sizeX > 0 && p.sizeY > 0) header.textTypes[i - 1] = { ...p, color: p.color || 1 };
  }

  const base = (layerByte: number, penStyle: number, penColor: number): JwwBase => ({
    group: 0,
    penStyle: penStyle & 15 || 1,
    penColor: penColor >= 1 && penColor <= 9 ? penColor : 1,
    penWidth: 0,
    layer: layerByte & 15,
    gLayer: (layerByte >> 4) & 15,
    flag: 0,
  });

  const entities: JwwEntity[] = [];
  let skipped = 0;
  const ok = (...v: number[]): boolean => v.every(Number.isFinite);

  // 仮点（番号 1〜）
  for (let i = 1; i <= nTemp; i++) {
    const x = f32(800 + 4 * i);
    const y = f32(1204 + 4 * i);
    if (!ok(x, y)) {
      skipped++;
      continue;
    }
    entities.push({ kind: 'ten', base: base(bytes[1608 + i], 1, 9), x: X(x), y: Y(y), temporary: 1, code: 0, angle: 0, scale: 1 });
  }
  // 線
  for (let i = 0; i < nLine; i++) {
    const p = linesAt + 22 * i;
    const v = [f32(p), f32(p + 4), f32(p + 8), f32(p + 12)];
    if (!ok(...v)) {
      skipped++;
      continue;
    }
    entities.push({ kind: 'sen', base: base(bytes[p + 18], bytes[p + 16], bytes[p + 17]), x1: X(v[0]), y1: Y(v[1]), x2: X(v[2]), y2: Y(v[3]) });
  }
  // 円・円弧・楕円（角度は度 × 65536。扁平率は × 10000）
  for (let i = 0; i < nArc; i++) {
    const p = arcsAt + 32 * i;
    const cx = f32(p);
    const cy = f32(p + 4);
    const r = f32(p + 8);
    const flat = u16(p + 12) / 10000;
    if (!ok(cx, cy, r) || r <= 0 || flat <= 0) {
      skipped++;
      continue;
    }
    const a0 = ((deg(i32(p + 14)) % 360) + 360) % 360;
    const a1raw = deg(i32(p + 18));
    let sweep = (((a1raw - a0) % 360) + 360) % 360;
    const full = sweep < 1e-4 || Math.abs(Math.abs(a1raw - deg(i32(p + 14))) - 360) < 1e-4;
    if (full) sweep = 360;
    entities.push({
      kind: 'enko',
      base: base(bytes[p + 28], bytes[p + 26], bytes[p + 27]),
      cx: X(cx),
      cy: Y(cy),
      r: r * k,
      start: full ? 0 : rad(a0),
      sweep: rad(sweep),
      tilt: rad(deg(i32(p + 22))),
      flatness: flat,
      full: full ? 1 : 0,
    });
  }
  // 文字（文字列は置き場から順に。参照は置き場の先頭からの位置か、絶対の番地）
  let refBase = poolStartAddr;
  if (nText && dv.getUint32(textsAt + 16, true) === 0 && poolStartAddr !== 0) refBase = 0;
  const slot0 = preset(0);
  for (let i = 0; i < nText; i++) {
    const p = textsAt + 24 * i;
    const v = [f32(p), f32(p + 4), f32(p + 8), f32(p + 12)];
    const rel = dv.getUint32(p + 16, true) - refBase;
    if (!ok(...v) || rel < 0 || rel >= poolLen) {
      skipped++;
      continue;
    }
    let e = poolAt + rel;
    while (e < poolAt + poolLen && bytes[e] !== 0) e++;
    const raw = bytes.subarray(poolAt + rel, e);
    const text = sjis.decode(raw);
    if (!text) continue;
    const x1 = X(v[0]);
    const y1 = Y(v[1]);
    const x2 = X(v[2]);
    const y2 = Y(v[3]);
    const type = Math.min(bytes[p + 20], 10);
    const len = Math.hypot(x2 - x1, y2 - y1);
    let size: { sizeX: number; sizeY: number; spacing: number };
    if (type >= 1) {
      const q = preset(type);
      size = q.sizeX > 0 && q.sizeY > 0 ? q : { sizeX: 2, sizeY: 2, spacing: 0 };
    } else {
      // 自由な大きさ: 文字の幅は「基線の長さ ÷ 半角の文字数」。高さは文字種 0 の縦横比から
      const w = raw.length ? len / raw.length : 2;
      const ratio = slot0.sizeX > 0 && slot0.sizeY > 0 ? slot0.sizeY / slot0.sizeX : 1;
      size = { sizeX: w, sizeY: w * ratio, spacing: 0 };
    }
    const angle = len > 0 ? (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI : 0;
    const m: JwwMoji = {
      kind: 'moji',
      base: base(bytes[p + 21], 1, type >= 1 ? preset(type).color : 1),
      x1,
      y1,
      x2,
      y2,
      type: type >= 1 ? type : 0,
      sizeX: size.sizeX,
      sizeY: size.sizeY,
      spacing: size.spacing,
      angle,
      font: 'ＭＳ ゴシック',
      text,
    };
    entities.push(m);
  }
  // 点
  for (let i = 0; i < nPoint; i++) {
    const p = pointsAt + 12 * i;
    const x = f32(p);
    const y = f32(p + 4);
    if (!ok(x, y)) {
      skipped++;
      continue;
    }
    entities.push({ kind: 'ten', base: base(bytes[p + 8], 1, bytes[p + 9]), x: X(x), y: Y(y), temporary: 0, code: 0, angle: 0, scale: 1 });
  }
  if (skipped) warnings.push($t`値の壊れた図形 ${skipped} 個は読み込んでいません`);
  return { header, entities, blocks: [], images: [], warnings };
}

export { JwcError };
