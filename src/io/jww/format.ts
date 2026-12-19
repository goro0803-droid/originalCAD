/**
 * JWW（Jw_cad）ファイルの構造そのもの（ヘッダー・図形・ブロック定義）の読み書き。
 * 公開仕様「Jw_cad のデータ形式」（https://www.jwcad.net/jwdatafmt.txt、Ver.7.02）に沿っている。
 *
 * 読みと書きは同じ関数（serializeHeader など）で行う。MFC の Serialize と同じく、
 * 読むときは値を読み込んで返し、書くときは渡された値を書き出してそのまま返す。
 * こうしておくと、読みと書きで項目の順番が食い違うことがない。
 *
 * 座標は「用紙上の mm（図寸）」で、原点は用紙の中心。実寸にするにはレイヤグループの縮尺を掛ける。
 * 角度は、円弧はラジアン、文字は度。
 */
import { ArchiveError, ArReader, ArWriter } from './archive.ts';
import { $t } from '../../i18n/index.ts';

export { ArchiveError };

/** ファイルの先頭の目印 */
export const JWW_MAGIC = 'JwwData.';
/** このソフトが書き出す版（Jw_cad Ver.6.00 の形式。Jw_cad 6 以降のすべてで開ける） */
export const JWW_WRITE_VERSION = 600;
/** 読み込める最も古い版 */
export const JWW_MIN_VERSION = 300;

// ---------------------------------------------------------------- 型

export interface JwwLayerInfo {
  /** 0=非表示 1=表示のみ 2=編集可能 3=書込 */
  state: number;
  protect: number;
  name: string;
}

export interface JwwGroupInfo {
  state: number;
  writeLayer: number;
  /** 縮尺の分母（1/100 なら 100） */
  scale: number;
  protect: number;
  name: string;
  layers: JwwLayerInfo[];
}

export interface JwwPen {
  color: number;
  width: number;
}

export interface JwwPrtPen {
  color: number;
  width: number;
  pointRadius: number;
}

/** 線種のパターン（32 ビットの点の並び）と、1 単位のドット数・ピッチ */
export interface JwwLinePattern {
  pattern: number;
  unitDot: number;
  pitch: number;
  prtPitch: number;
}

export interface JwwRandomLine {
  pattern: number;
  wide: number;
  pitch: number;
  prtWide: number;
  prtPitch: number;
}

export interface JwwZoomJump {
  scale: number;
  x: number;
  y: number;
  group: number;
}

export interface JwwTextType {
  sizeX: number;
  sizeY: number;
  spacing: number;
  color: number;
}

export interface JwwSxfPrtPen extends JwwPrtPen {
  name: string;
}

export interface JwwSxfLineParam {
  name: string;
  segments: number;
  pitch: number[];
}

export interface JwwHeader {
  version: number;
  memo: string;
  /** 0〜4=A0〜A4, 8=2A, 9=3A, 10=4A, 11=5A, 12=10m, 13=50m, 14=100m */
  paperSize: number;
  writeGroup: number;
  groups: JwwGroupInfo[];
  dummy14: number[];
  sunpou: number[];
  dummy1: number;
  maxDrawWidth: number;
  prtOriginX: number;
  prtOriginY: number;
  prtScale: number;
  prtSet: number;
  memoriMode: number;
  memoriMin: number;
  memoriX: number;
  memoriY: number;
  memoriBaseX: number;
  memoriBaseY: number;
  kageLevel: number;
  kageIdo: number;
  kage9to15: number;
  kabeKageLevel: number;
  tenkuuLevel: number;
  tenkuuR2: number;
  mmTani3D: number;
  viewScale: number;
  viewX: number;
  viewY: number;
  rangeScale: number;
  rangeX: number;
  rangeY: number;
  zoomJumps: JwwZoomJump[];
  /** 文字の描画状態（ダミーを含む 8 項目） */
  textDraw: number[];
  fukusen: number[];
  ryougawaTomeDe: number;
  /** 線色 0〜9 の画面表示色（COLORREF: 0x00BBGGRR）と線幅 */
  pens: JwwPen[];
  prtPens: JwwPrtPen[];
  /** 線種 2〜9 */
  lineTypes: JwwLinePattern[];
  /** ランダム線 11〜15 */
  randomLines: JwwRandomLine[];
  /** 倍長線種 16〜19 */
  doubleLines: JwwLinePattern[];
  /** 実点の描画〜作図時間などの設定（13 項目） */
  drawFlags: number[];
  eyeH: number[];
  eye: number[];
  senNagasa: number;
  boxX: number;
  boxY: number;
  enHankei: number;
  solidAnyColor: number;
  solidColor: number;
  /** SXF 対応の拡張線色（色番号 100〜356）・拡張線種（30〜62）。Ver.4.20 以降 */
  sxfPens: JwwPen[];
  sxfPrtPens: JwwSxfPrtPen[];
  sxfLineTypes: JwwLinePattern[];
  sxfLineParams: JwwSxfLineParam[];
  /** 文字種 1〜10 */
  textTypes: JwwTextType[];
  textSizeX: number;
  textSizeY: number;
  textSpacing: number;
  textColor: number;
  textType: number;
  seiriGyouKan: number;
  seiriSuu: number;
  kijunZureOn: number;
  zureX: number[];
  zureY: number[];
}

/** 全図形に共通の属性 */
export interface JwwBase {
  /** 曲線属性番号 */
  group: number;
  /** 線種番号（文字では基点位置、点では 1 か 100） */
  penStyle: number;
  /** 線色番号（1〜9、100〜356 は SXF 拡張線色、ソリッドの 10 は任意色） */
  penColor: number;
  /** 線幅（文字では寸法値設定のフラグ） */
  penWidth: number;
  layer: number;
  gLayer: number;
  /** 属性フラグ */
  flag: number;
}

export interface JwwSen {
  kind: 'sen';
  base: JwwBase;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 円・円弧・楕円（角度はラジアン、扁平率 = 縦半径 / 横半径） */
export interface JwwEnko {
  kind: 'enko';
  base: JwwBase;
  cx: number;
  cy: number;
  r: number;
  start: number;
  sweep: number;
  tilt: number;
  flatness: number;
  full: number;
}

export interface JwwTen {
  kind: 'ten';
  base: JwwBase;
  x: number;
  y: number;
  /** 仮点（印刷しない点） */
  temporary: number;
  code: number;
  angle: number;
  scale: number;
}

export interface JwwMoji {
  kind: 'moji';
  base: JwwBase;
  /** 文字列の始点（左下）と終点（右下） */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** 文字種（+10000 斜体、+20000 太字） */
  type: number;
  sizeX: number;
  sizeY: number;
  spacing: number;
  /** 角度（度） */
  angle: number;
  font: string;
  text: string;
}

export interface JwwSunpou {
  kind: 'sunpou';
  base: JwwBase;
  sen: JwwSen;
  moji: JwwMoji;
  /** Ver.4.20 以降のみ */
  sxfMode?: number;
  senHo1?: JwwSen;
  senHo2?: JwwSen;
  ten1?: JwwTen;
  ten2?: JwwTen;
  tenHo1?: JwwTen;
  tenHo2?: JwwTen;
}

/**
 * ソリッド。penStyle が 101 以上なら円のソリッドで、項目の意味が変わる
 * （x1,y1=中心 x4=半径 y4=扁平率 x2=傾き角 y2=開始角 x3=円弧角 y3=種類）
 */
export interface JwwSolid {
  kind: 'solid';
  base: JwwBase;
  x1: number;
  y1: number;
  x4: number;
  y4: number;
  x2: number;
  y2: number;
  x3: number;
  y3: number;
  /** 任意色（penColor が 10 のときだけ。COLORREF: 0x00BBGGRR） */
  color?: number;
}

export interface JwwBlockRef {
  kind: 'block';
  base: JwwBase;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  /** 回転角（ラジアン） */
  rotation: number;
  /** ブロック定義の通し番号 */
  number: number;
}

export type JwwEntity = JwwSen | JwwEnko | JwwTen | JwwMoji | JwwSunpou | JwwSolid | JwwBlockRef;

export interface JwwBlockDef {
  base: JwwBase;
  number: number;
  referred: number;
  time: number;
  /** 名前（Ver.4.10 以降は "@@SfigorgFlag@@" と種別が後ろに付くことがある） */
  name: string;
  entities: JwwEntity[];
}

export interface JwwImage {
  name: string;
  data: Uint8Array;
}

export interface JwwFile {
  header: JwwHeader;
  entities: JwwEntity[];
  blocks: JwwBlockDef[];
  images: JwwImage[];
  /** 読み込み時の注意（書き出しでは使わない） */
  warnings: string[];
}

const CLASS_OF: Record<JwwEntity['kind'], string> = {
  sen: 'CDataSen',
  enko: 'CDataEnko',
  ten: 'CDataTen',
  moji: 'CDataMoji',
  sunpou: 'CDataSunpou',
  solid: 'CDataSolid',
  block: 'CDataBlock',
};

// ---------------------------------------------------------------- 読み書き共通の窓口

interface Io {
  readonly reading: boolean;
  version: number;
  u8(v?: number): number;
  u16(v?: number): number;
  u32(v?: number): number;
  i32(v?: number): number;
  f64(v?: number): number;
  str(v?: string): string;
  count(n?: number): number;
  objectClass(name?: string): string | null;
}

class ReadIo implements Io {
  readonly reading = true;
  version = 0;
  ar: ArReader;
  constructor(ar: ArReader) {
    this.ar = ar;
  }
  u8 = (): number => this.ar.u8();
  u16 = (): number => this.ar.u16();
  u32 = (): number => this.ar.u32();
  i32 = (): number => this.ar.i32();
  f64 = (): number => this.ar.f64();
  str = (): string => this.ar.str();
  count = (): number => this.ar.count();
  objectClass = (): string | null => this.ar.objectClass();
}

class WriteIo implements Io {
  readonly reading = false;
  version: number;
  ar: ArWriter;
  constructor(ar: ArWriter, version: number) {
    this.ar = ar;
    this.version = version;
  }
  private static v(x: number | undefined, what: string): number {
    if (x === undefined || !Number.isFinite(x)) throw new Error($t`JWW の書き出しで値が不正です（${what}）`);
    return x;
  }
  u8 = (v?: number): number => (this.ar.u8(WriteIo.v(v, 'BYTE')), v!);
  u16 = (v?: number): number => (this.ar.u16(WriteIo.v(v, 'WORD')), v!);
  u32 = (v?: number): number => (this.ar.u32(WriteIo.v(v, 'DWORD')), v!);
  i32 = (v?: number): number => (this.ar.i32(WriteIo.v(v, 'DWORD')), v!);
  f64 = (v?: number): number => (this.ar.f64(WriteIo.v(v, 'double')), v!);
  str = (v?: string): string => (this.ar.str(v ?? ''), v ?? '');
  count = (n?: number): number => (this.ar.count(n ?? 0), n ?? 0);
  objectClass = (name?: string): string | null => (this.ar.objectClass(name!), name!);
}

/** 読むときは新しい配列を作り、書くときは元の配列の要素を順に渡す */
function arr<T>(io: Io, n: number, cur: T[] | undefined, fn: (item: T | undefined, i: number) => T): T[] {
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(fn(io.reading ? undefined : cur?.[i], i));
  return out;
}

/** 読むときは空のオブジェクト、書くときは元を書き換えないよう写しを作る */
const obj = <T>(x: T | undefined): T => (x ? { ...x } : {}) as T;

// ---------------------------------------------------------------- ヘッダー

function linePattern(io: Io, p?: JwwLinePattern): JwwLinePattern {
  const r = obj(p);
  r.pattern = io.u32(r.pattern);
  r.unitDot = io.u32(r.unitDot);
  r.pitch = io.u32(r.pitch);
  r.prtPitch = io.u32(r.prtPitch);
  return r;
}

function serializeHeader(io: Io, hIn?: JwwHeader): JwwHeader {
  const h = obj(hIn);
  h.version = io.u32(h.version);
  io.version = h.version;
  if (io.reading && h.version < JWW_MIN_VERSION) {
    throw new ArchiveError($t`古い版の JWW（版 ${h.version}）には対応していません`);
  }
  const v = h.version;
  h.memo = io.str(h.memo);
  h.paperSize = io.u32(h.paperSize);
  h.writeGroup = io.u32(h.writeGroup);
  h.groups = arr(io, 16, h.groups, (gIn) => {
    const g = obj(gIn);
    g.state = io.u32(g.state);
    g.writeLayer = io.u32(g.writeLayer);
    g.scale = io.f64(g.scale);
    g.protect = io.u32(g.protect);
    g.layers = arr(io, 16, g.layers, (lIn) => {
      const l = obj(lIn);
      l.state = io.u32(l.state);
      l.protect = io.u32(l.protect);
      return l;
    });
    return g;
  });
  h.dummy14 = arr(io, 14, h.dummy14, (x) => io.u32(x));
  h.sunpou = arr(io, 5, h.sunpou, (x) => io.u32(x));
  h.dummy1 = io.u32(h.dummy1);
  h.maxDrawWidth = io.i32(h.maxDrawWidth);
  h.prtOriginX = io.f64(h.prtOriginX);
  h.prtOriginY = io.f64(h.prtOriginY);
  h.prtScale = io.f64(h.prtScale);
  h.prtSet = io.u32(h.prtSet);
  h.memoriMode = io.i32(h.memoriMode);
  h.memoriMin = io.f64(h.memoriMin);
  h.memoriX = io.f64(h.memoriX);
  h.memoriY = io.f64(h.memoriY);
  h.memoriBaseX = io.f64(h.memoriBaseX);
  h.memoriBaseY = io.f64(h.memoriBaseY);
  for (const g of h.groups) for (const l of g.layers) l.name = io.str(l.name);
  for (const g of h.groups) g.name = io.str(g.name);
  h.kageLevel = io.f64(h.kageLevel);
  h.kageIdo = io.f64(h.kageIdo);
  h.kage9to15 = io.u32(h.kage9to15);
  h.kabeKageLevel = io.f64(h.kabeKageLevel);
  if (v >= 300) {
    h.tenkuuLevel = io.f64(h.tenkuuLevel);
    h.tenkuuR2 = io.f64(h.tenkuuR2);
  }
  h.mmTani3D = io.u32(h.mmTani3D);
  h.viewScale = io.f64(h.viewScale);
  h.viewX = io.f64(h.viewX);
  h.viewY = io.f64(h.viewY);
  h.rangeScale = io.f64(h.rangeScale);
  h.rangeX = io.f64(h.rangeX);
  h.rangeY = io.f64(h.rangeY);
  h.zoomJumps = arr(io, v >= 300 ? 8 : 4, h.zoomJumps, (zIn) => {
    const z = obj(zIn);
    z.scale = io.f64(z.scale);
    z.x = io.f64(z.x);
    z.y = io.f64(z.y);
    z.group = v >= 300 ? io.u32(z.group) : 0;
    return z;
  });
  if (v >= 300) {
    const t = h.textDraw ?? [];
    h.textDraw = [io.f64(t[0]), io.f64(t[1]), io.f64(t[2]), io.u32(t[3]), io.f64(t[4]), io.f64(t[5]), io.f64(t[6]), io.u32(t[7])];
  }
  h.fukusen = arr(io, 10, h.fukusen, (x) => io.f64(x));
  h.ryougawaTomeDe = io.f64(h.ryougawaTomeDe);
  h.pens = arr(io, 10, h.pens, (pIn) => {
    const p = obj(pIn);
    p.color = io.u32(p.color);
    p.width = io.u32(p.width);
    return p;
  });
  h.prtPens = arr(io, 10, h.prtPens, (pIn) => {
    const p = obj(pIn);
    p.color = io.u32(p.color);
    p.width = io.u32(p.width);
    p.pointRadius = io.f64(p.pointRadius);
    return p;
  });
  h.lineTypes = arr(io, 8, h.lineTypes, (p) => linePattern(io, p));
  h.randomLines = arr(io, 5, h.randomLines, (pIn) => {
    const p = obj(pIn);
    p.pattern = io.u32(p.pattern);
    p.wide = io.u32(p.wide);
    p.pitch = io.u32(p.pitch);
    p.prtWide = io.u32(p.prtWide);
    p.prtPitch = io.u32(p.prtPitch);
    return p;
  });
  h.doubleLines = arr(io, 4, h.doubleLines, (p) => linePattern(io, p));
  h.drawFlags = arr(io, 13, h.drawFlags, (x) => io.u32(x));
  h.eyeH = arr(io, 3, h.eyeH, (x) => io.u32(x));
  h.eye = arr(io, 5, h.eye, (x) => io.f64(x));
  h.senNagasa = io.f64(h.senNagasa);
  h.boxX = io.f64(h.boxX);
  h.boxY = io.f64(h.boxY);
  h.enHankei = io.f64(h.enHankei);
  h.solidAnyColor = io.u32(h.solidAnyColor);
  h.solidColor = io.u32(h.solidColor);
  if (v >= 420) {
    h.sxfPens = arr(io, 257, h.sxfPens, (pIn) => {
      const p = obj(pIn);
      p.color = io.u32(p.color);
      p.width = io.u32(p.width);
      return p;
    });
    h.sxfPrtPens = arr(io, 257, h.sxfPrtPens, (pIn) => {
      const p = obj(pIn);
      p.name = io.str(p.name);
      p.color = io.u32(p.color);
      p.width = io.u32(p.width);
      p.pointRadius = io.f64(p.pointRadius);
      return p;
    });
    h.sxfLineTypes = arr(io, 33, h.sxfLineTypes, (p) => linePattern(io, p));
    h.sxfLineParams = arr(io, 33, h.sxfLineParams, (pIn) => {
      const p = obj(pIn);
      p.name = io.str(p.name);
      p.segments = io.u32(p.segments);
      p.pitch = arr(io, 10, p.pitch, (x) => io.f64(x));
      return p;
    });
  } else if (io.reading) {
    h.sxfPens = [];
    h.sxfPrtPens = [];
    h.sxfLineTypes = [];
    h.sxfLineParams = [];
  }
  h.textTypes = arr(io, 10, h.textTypes, (tIn) => {
    const t = obj(tIn);
    t.sizeX = io.f64(t.sizeX);
    t.sizeY = io.f64(t.sizeY);
    t.spacing = io.f64(t.spacing);
    t.color = io.u32(t.color);
    return t;
  });
  h.textSizeX = io.f64(h.textSizeX);
  h.textSizeY = io.f64(h.textSizeY);
  h.textSpacing = io.f64(h.textSpacing);
  h.textColor = io.u32(h.textColor);
  h.textType = io.u32(h.textType);
  h.seiriGyouKan = io.f64(h.seiriGyouKan);
  h.seiriSuu = io.f64(h.seiriSuu);
  h.kijunZureOn = io.u32(h.kijunZureOn);
  h.zureX = arr(io, 3, h.zureX, (x) => io.f64(x));
  h.zureY = arr(io, 3, h.zureY, (x) => io.f64(x));
  return h;
}

// ---------------------------------------------------------------- 図形

function serializeBase(io: Io, bIn?: JwwBase): JwwBase {
  const b = obj(bIn);
  b.group = io.u32(b.group);
  b.penStyle = io.u8(b.penStyle);
  b.penColor = io.u16(b.penColor);
  b.penWidth = io.version >= 351 ? io.u16(b.penWidth) : (b.penWidth ?? 0);
  b.layer = io.u16(b.layer);
  b.gLayer = io.u16(b.gLayer);
  b.flag = io.u16(b.flag);
  return b;
}

function sen(io: Io, eIn?: JwwSen): JwwSen {
  const e = obj(eIn);
  e.kind = 'sen';
  e.base = serializeBase(io, e.base);
  e.x1 = io.f64(e.x1);
  e.y1 = io.f64(e.y1);
  e.x2 = io.f64(e.x2);
  e.y2 = io.f64(e.y2);
  return e;
}

function enko(io: Io, eIn?: JwwEnko): JwwEnko {
  const e = obj(eIn);
  e.kind = 'enko';
  e.base = serializeBase(io, e.base);
  e.cx = io.f64(e.cx);
  e.cy = io.f64(e.cy);
  e.r = io.f64(e.r);
  e.start = io.f64(e.start);
  e.sweep = io.f64(e.sweep);
  e.tilt = io.f64(e.tilt);
  e.flatness = io.f64(e.flatness);
  e.full = io.u32(e.full);
  return e;
}

function ten(io: Io, eIn?: JwwTen): JwwTen {
  const e = obj(eIn);
  e.kind = 'ten';
  if (!io.reading) {
    // Jw_cad と同じく、記号（点コード）がある点だけ線種番号を 100 にする
    e.base = { ...e.base, penStyle: e.code ? 100 : 1 };
  }
  e.base = serializeBase(io, e.base);
  e.x = io.f64(e.x);
  e.y = io.f64(e.y);
  e.temporary = io.u32(e.temporary);
  if (e.base.penStyle === 100) {
    e.code = io.u32(e.code);
    e.angle = io.f64(e.angle);
    e.scale = io.f64(e.scale);
  } else if (io.reading) {
    e.code = 0;
    e.angle = 0;
    e.scale = 0;
  }
  return e;
}

function moji(io: Io, eIn?: JwwMoji): JwwMoji {
  const e = obj(eIn);
  e.kind = 'moji';
  e.base = serializeBase(io, e.base);
  e.x1 = io.f64(e.x1);
  e.y1 = io.f64(e.y1);
  e.x2 = io.f64(e.x2);
  e.y2 = io.f64(e.y2);
  e.type = io.u32(e.type);
  e.sizeX = io.f64(e.sizeX);
  e.sizeY = io.f64(e.sizeY);
  e.spacing = io.f64(e.spacing);
  e.angle = io.f64(e.angle);
  e.font = io.str(e.font);
  e.text = io.str(e.text);
  return e;
}

function sunpou(io: Io, eIn?: JwwSunpou): JwwSunpou {
  const e = obj(eIn);
  e.kind = 'sunpou';
  e.base = serializeBase(io, e.base);
  e.sen = sen(io, e.sen);
  e.moji = moji(io, e.moji);
  if (io.version >= 420) {
    e.sxfMode = io.u16(e.sxfMode ?? 0);
    const zeroSen = (): JwwSen => ({ kind: 'sen', base: { ...e.sen.base }, x1: 0, y1: 0, x2: 0, y2: 0 });
    const zeroTen = (): JwwTen => ({ kind: 'ten', base: { ...e.sen.base }, x: 0, y: 0, temporary: 0, code: 0, angle: 0, scale: 0 });
    e.senHo1 = sen(io, io.reading ? undefined : (e.senHo1 ?? zeroSen()));
    e.senHo2 = sen(io, io.reading ? undefined : (e.senHo2 ?? zeroSen()));
    e.ten1 = ten(io, io.reading ? undefined : (e.ten1 ?? zeroTen()));
    e.ten2 = ten(io, io.reading ? undefined : (e.ten2 ?? zeroTen()));
    e.tenHo1 = ten(io, io.reading ? undefined : (e.tenHo1 ?? zeroTen()));
    e.tenHo2 = ten(io, io.reading ? undefined : (e.tenHo2 ?? zeroTen()));
  }
  return e;
}

function solid(io: Io, eIn?: JwwSolid): JwwSolid {
  const e = obj(eIn);
  e.kind = 'solid';
  e.base = serializeBase(io, e.base);
  e.x1 = io.f64(e.x1);
  e.y1 = io.f64(e.y1);
  e.x4 = io.f64(e.x4);
  e.y4 = io.f64(e.y4);
  e.x2 = io.f64(e.x2);
  e.y2 = io.f64(e.y2);
  e.x3 = io.f64(e.x3);
  e.y3 = io.f64(e.y3);
  if (e.base.penColor === 10) e.color = io.u32(e.color ?? 0);
  return e;
}

function blockRef(io: Io, eIn?: JwwBlockRef): JwwBlockRef {
  const e = obj(eIn);
  e.kind = 'block';
  e.base = serializeBase(io, e.base);
  e.x = io.f64(e.x);
  e.y = io.f64(e.y);
  e.scaleX = io.f64(e.scaleX);
  e.scaleY = io.f64(e.scaleY);
  e.rotation = io.f64(e.rotation);
  e.number = io.u32(e.number);
  return e;
}

function entityBody(io: Io, cls: string, e?: JwwEntity): JwwEntity {
  switch (cls) {
    case 'CDataSen':
      return sen(io, e as JwwSen);
    case 'CDataEnko':
      return enko(io, e as JwwEnko);
    case 'CDataTen':
      return ten(io, e as JwwTen);
    case 'CDataMoji':
      return moji(io, e as JwwMoji);
    case 'CDataSunpou':
      return sunpou(io, e as JwwSunpou);
    case 'CDataSolid':
      return solid(io, e as JwwSolid);
    case 'CDataBlock':
      return blockRef(io, e as JwwBlockRef);
    default:
      throw new ArchiveError($t`未対応の図形の種類（${cls}）があるため、これ以上読めません`);
  }
}

function serializeList(io: Io, list?: JwwEntity[]): JwwEntity[] {
  const n = io.count(list?.length);
  const out: JwwEntity[] = [];
  for (let i = 0; i < n; i++) {
    const cur = io.reading ? undefined : list![i];
    const cls = io.objectClass(cur ? CLASS_OF[cur.kind] : undefined);
    if (cls === null) continue;
    out.push(entityBody(io, cls, cur));
  }
  return out;
}

function serializeBlockDefs(io: Io, defs?: JwwBlockDef[]): JwwBlockDef[] {
  const n = io.count(defs?.length);
  const out: JwwBlockDef[] = [];
  for (let i = 0; i < n; i++) {
    const cur = io.reading ? undefined : defs![i];
    const cls = io.objectClass(cur ? 'CDataList' : undefined);
    if (cls === null) continue;
    if (cls !== 'CDataList') throw new ArchiveError($t`ブロック定義の位置に想定外のデータ（${cls}）があります`);
    const d = obj(cur);
    d.base = serializeBase(io, d.base);
    d.number = io.u32(d.number);
    d.referred = io.u32(d.referred);
    d.time = io.u32(d.time);
    d.name = io.str(d.name);
    d.entities = serializeList(io, d.entities);
    out.push(d);
  }
  return out;
}

// ---------------------------------------------------------------- 入口

export function isJww(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && new TextDecoder('latin1').decode(bytes.subarray(0, 8)) === JWW_MAGIC;
}

export function parseJww(bytes: Uint8Array): JwwFile {
  if (!isJww(bytes)) throw new ArchiveError($t`JWW ファイルではありません（先頭に JwwData. がありません）`);
  const ar = new ArReader(bytes.subarray(8));
  const io = new ReadIo(ar);
  const warnings: string[] = [];
  const header = serializeHeader(io);
  const entities = serializeList(io);
  let blocks: JwwBlockDef[] = [];
  try {
    blocks = serializeBlockDefs(io);
  } catch (e) {
    warnings.push($t`ブロック定義の一部を読めませんでした（${(e as Error).message}）`);
  }
  const images: JwwImage[] = [];
  if (header.version >= 700 && ar.remaining >= 4) {
    try {
      const n = ar.u32();
      for (let i = 0; i < n; i++) {
        const name = ar.str();
        const size = ar.u32();
        images.push({ name, data: ar.raw(size) });
      }
    } catch {
      warnings.push($t`図面に同梱された画像の一部を読めませんでした`);
    }
  }
  return { header, entities, blocks, images, warnings };
}

// ---------------------------------------------------------------- JWS（Jw_cad の図形ファイル）

/** 図形ファイルの先頭の目印。後ろを「.」で埋めて 200 バイトにしてある */
export const JWS_MAGIC = 'JwsData.';
const JWS_TEXT_LEN = 200;

/** 図形ファイルの前置き（版の後ろに double が 31 個並ぶ） */
export interface JwsInfo {
  version: number;
  /** 図形の基準点（図寸 mm）。付属の図形の多くは 0,0 */
  baseX: number;
  baseY: number;
  /** レイヤグループ 0〜F の縮尺の分母 */
  scales: number[];
  /** 図形の範囲（図寸 mm）: 左・下・右・上 */
  bbox: [number, number, number, number];
}

/** 前置きのうち、どの図形ファイルでも同じ値の部分（整数 1〜6 と、実数 1〜6） */
const JWS_FIXED_INTS = [1, 2, 3, 4, 5, 6];
const JWS_FIXED_DOUBLES = [1, 2, 3, 4, 5, 6];

export function isJws(bytes: Uint8Array): boolean {
  return bytes.length >= JWS_TEXT_LEN + 4 && new TextDecoder('latin1').decode(bytes.subarray(0, 8)) === JWS_MAGIC;
}

export interface JwsFile {
  info: JwsInfo;
  entities: JwwEntity[];
  blocks: JwwBlockDef[];
  warnings: string[];
}

export function parseJws(bytes: Uint8Array): JwsFile {
  if (!isJws(bytes)) throw new ArchiveError($t`JWS ファイルではありません（先頭に JwsData. がありません）`);
  const ar = new ArReader(bytes.subarray(JWS_TEXT_LEN));
  const io = new ReadIo(ar);
  const version = ar.u32();
  if (version < JWW_MIN_VERSION) throw new ArchiveError($t`古い版の JWS（版 ${version}）には対応していません`);
  io.version = version;
  const baseX = ar.f64();
  const baseY = ar.f64();
  const scales: number[] = [];
  for (let i = 0; i < 16; i++) scales.push(ar.f64());
  ar.raw(JWS_FIXED_INTS.length * 4 + JWS_FIXED_DOUBLES.length * 8);
  const bbox: [number, number, number, number] = [ar.f64(), ar.f64(), ar.f64(), ar.f64()];
  const warnings: string[] = [];
  const entities = serializeList(io);
  let blocks: JwwBlockDef[] = [];
  if (ar.remaining > 0) {
    try {
      blocks = serializeBlockDefs(io);
    } catch (e) {
      warnings.push($t`ブロック定義の一部を読めませんでした（${(e as Error).message}）`);
    }
  }
  return { info: { version, baseX, baseY, scales, bbox }, entities, blocks, warnings };
}

/** JWS のバイト列を作る（版は info.version） */
export function serializeJws(file: Omit<JwsFile, 'warnings'>): { bytes: Uint8Array; wideStrings: number } {
  const { info } = file;
  const ar = new ArWriter(info.version);
  for (let i = 0; i < JWS_TEXT_LEN; i++) ar.u8(i < JWS_MAGIC.length ? JWS_MAGIC.charCodeAt(i) : 0x2e);
  const io = new WriteIo(ar, info.version);
  ar.u32(info.version);
  ar.f64(info.baseX);
  ar.f64(info.baseY);
  for (let i = 0; i < 16; i++) ar.f64(info.scales[i] ?? 1);
  for (const v of JWS_FIXED_INTS) ar.i32(v);
  for (const v of JWS_FIXED_DOUBLES) ar.f64(v);
  for (const v of info.bbox) ar.f64(v);
  serializeList(io, file.entities);
  serializeBlockDefs(io, file.blocks);
  return { bytes: ar.bytes(), wideStrings: ar.wideStrings };
}

/**
 * 図形の範囲（図寸 mm）: 左・下・右・上。ブロックは定義の中身の範囲を、位置・倍率・回転に合わせて広げる。
 * 基準点も範囲に含める（Jw_cad と同じ）
 */
export function jwsBBox(entities: JwwEntity[], blocks: JwwBlockDef[], base?: { x: number; y: number }): [number, number, number, number] {
  const defs = new Map(blocks.map((d) => [d.number, d]));
  const memo = new Map<number, number[] | null>();
  const boxOf = (list: JwwEntity[], depth: number): number[] | null => {
    let b: number[] | null = null;
    const add = (x: number, y: number): void => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (!b) b = [x, y, x, y];
      else {
        b[0] = Math.min(b[0], x);
        b[1] = Math.min(b[1], y);
        b[2] = Math.max(b[2], x);
        b[3] = Math.max(b[3], y);
      }
    };
    const text = (m: JwwMoji): void => {
      const a = (m.angle * Math.PI) / 180;
      const ux = -Math.sin(a) * m.sizeY;
      const uy = Math.cos(a) * m.sizeY;
      add(m.x1, m.y1);
      add(m.x2, m.y2);
      add(m.x1 + ux, m.y1 + uy);
      add(m.x2 + ux, m.y2 + uy);
    };
    for (const e of list) {
      switch (e.kind) {
        case 'sen':
          add(e.x1, e.y1);
          add(e.x2, e.y2);
          break;
        case 'enko': {
          const r = Math.max(e.r, e.r * e.flatness);
          add(e.cx - r, e.cy - r);
          add(e.cx + r, e.cy + r);
          break;
        }
        case 'ten':
          add(e.x, e.y);
          break;
        case 'moji':
          text(e);
          break;
        case 'sunpou':
          add(e.sen.x1, e.sen.y1);
          add(e.sen.x2, e.sen.y2);
          text(e.moji);
          for (const s of [e.senHo1, e.senHo2]) if (s) (add(s.x1, s.y1), add(s.x2, s.y2));
          break;
        case 'solid':
          if (e.base.penStyle >= 101) {
            const r = Math.abs(e.x4) * Math.max(1, Math.abs(e.y4) || 1);
            add(e.x1 - r, e.y1 - r);
            add(e.x1 + r, e.y1 + r);
          } else {
            add(e.x1, e.y1);
            add(e.x2, e.y2);
            add(e.x3, e.y3);
            add(e.x4, e.y4);
          }
          break;
        case 'block': {
          const d = defs.get(e.number);
          let inner: number[] | null = null;
          if (d && depth < 16) {
            if (!memo.has(d.number)) memo.set(d.number, boxOf(d.entities, depth + 1));
            inner = memo.get(d.number) ?? null;
          }
          if (!inner) {
            add(e.x, e.y);
            break;
          }
          const c = Math.cos(e.rotation);
          const s = Math.sin(e.rotation);
          for (const [px, py] of [
            [inner[0], inner[1]],
            [inner[2], inner[1]],
            [inner[2], inner[3]],
            [inner[0], inner[3]],
          ]) {
            const x = px * e.scaleX;
            const y = py * e.scaleY;
            add(e.x + x * c - y * s, e.y + x * s + y * c);
          }
          break;
        }
      }
    }
    return b;
  };
  // Jw_cad の図形の範囲は、基準点も含む（基準点を渡さないときは図形だけの範囲。図形もなければ 0）
  const p = base ?? { x: 0, y: 0 };
  const b = (boxOf(entities, 0) as number[] | null) ?? [p.x, p.y, p.x, p.y];
  if (!base) return [b[0], b[1], b[2], b[3]];
  return [Math.min(b[0], p.x), Math.min(b[1], p.y), Math.max(b[2], p.x), Math.max(b[3], p.y)];
}

/** JWW のバイト列を作る（版は header.version。画像は版 700 以上のときだけ書く） */
export function serializeJww(file: Omit<JwwFile, 'warnings'>): { bytes: Uint8Array; wideStrings: number } {
  const ver = file.header.version;
  const ar = new ArWriter(ver);
  for (const c of JWW_MAGIC) ar.u8(c.charCodeAt(0));
  const io = new WriteIo(ar, ver);
  serializeHeader(io, file.header);
  serializeList(io, file.entities);
  serializeBlockDefs(io, file.blocks);
  if (ver >= 700) {
    ar.u32(file.images.length);
    for (const img of file.images) {
      ar.str(img.name);
      ar.u32(img.data.length);
      ar.raw(img.data);
    }
  }
  return { bytes: ar.bytes(), wideStrings: ar.wideStrings };
}
