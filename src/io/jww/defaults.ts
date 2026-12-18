/**
 * JWW 以外（DXF・DWG・新規）の図面を JWW で保存するときに使う、ヘッダーの既定値。
 * 値は Jw_cad の初期設定（Jw_cad 付属の図面に保存されている設定）に合わせている。
 */
import { JWW_WRITE_VERSION, type JwwHeader, type JwwLinePattern, type JwwSxfLineParam } from './format.ts';

/** SXF の既定の色（名前と COLORREF） */
const SXF_COLORS: [string, number][] = [
  ['', 0x000000],
  ['black', 0x000000],
  ['red', 0x0000ff],
  ['green', 0x00ff00],
  ['blue', 0xff0000],
  ['yellow', 0x00ffff],
  ['magenta', 0xff00ff],
  ['cyan', 0xffff00],
  ['white', 0xffffff],
  ['deeppink', 0x8000c0],
  ['brown', 0x4080c0],
  ['orange', 0x0080ff],
  ['lightgreen', 0x80c080],
  ['lightblue', 0xff8000],
  ['lavender', 0xff4080],
  ['lightgray', 0xc0c0c0],
  ['darkgray', 0x808080],
];

/** SXF の既定の線種（名前と、線・空白の長さ mm） */
const SXF_LINES: [string, number[]][] = [
  ['', []],
  ['continuous', []],
  ['dashed', [6, 1.5]],
  ['dashed spaced', [6, 6]],
  ['long dashed dotted', [12, 1.5, 0.25, 1.5]],
  ['long dashed double-dotted', [12, 1.5, 0.25, 1.5, 0.25, 1.5]],
  ['long dashed triplicate-dotted', [12, 1.5, 0.25, 1.5, 0.25, 1.5, 0.25, 1.5]],
  ['dotted', [0.25, 1.5]],
  ['chain', [12, 1.5, 3.5, 1.5]],
  ['chain double dash', [12, 1.5, 3.5, 1.5, 3.5, 1.5]],
  ['dashed dotted', [6, 1.5, 0.25, 1.5]],
  ['double-dashed dotted', [6, 1.5, 6, 1.5, 0.25, 1.5]],
  ['dashed double-dotted', [6, 1.5, 0.25, 1.5, 0.25, 1.5]],
  ['double-dashed double-dotted', [6, 1.5, 6, 1.5, 0.25, 1.5, 0.25, 1.5]],
  ['dashed triplicate-dotted', [6, 1.5, 0.25, 1.5, 0.25, 1.5, 0.25, 1.5]],
  ['double-dashed triplicate-dotted', [6, 1.5, 6, 1.5, 0.25, 1.5, 0.25, 1.5, 0.25, 1.5]],
  ['undefined', []],
];

/** SXF 線種の画面表示用パターン（パターン・1ユニットのドット数・プリンタ出力ピッチ） */
const SXF_PATTERNS: [number, number, number][] = [
  [0x00000000, 0, 0],
  [0xffffffff, 32, 10],
  [0xfe3ffe3f, 16, 15],
  [0xf00ff00f, 16, 24],
  [0xfffbbfff, 32, 15],
  [0xffeeefff, 32, 17],
  [0xffbbbbff, 32, 19],
  [0x10101010, 8, 7],
  [0xfffdbfff, 32, 19],
  [0xfff6dfff, 32, 24],
  [0xffe083ff, 32, 9],
  [0xfc7ff11f, 32, 17],
  [0xff8421ff, 32, 11],
  [0xf8ff888f, 32, 19],
  [0xfe10843f, 32, 13],
  [0xf9ff249f, 32, 20],
  [0xffffffff, 32, 10],
];

const lp = (pattern: number, unitDot: number, pitch: number, prtPitch: number): JwwLinePattern => ({
  pattern: pattern >>> 0,
  unitDot,
  pitch,
  prtPitch,
});

export function defaultJwwHeader(): JwwHeader {
  const sxfLineTypes: JwwLinePattern[] = [];
  for (let i = 0; i <= 32; i++) {
    const p = SXF_PATTERNS[i];
    if (i === 0) sxfLineTypes.push(lp(0, 0, 0, 0));
    else if (p) sxfLineTypes.push(lp(p[0], p[1], 1, p[2]));
    else sxfLineTypes.push(lp(0, i === 18 || i === 19 ? 16 : i === 23 ? 8 : 32, 1, 10));
  }
  const sxfLineParams: JwwSxfLineParam[] = [];
  for (let i = 0; i <= 32; i++) {
    const [name, pitch] = SXF_LINES[i] ?? ['', []];
    sxfLineParams.push({ name, segments: pitch.length, pitch: [...pitch, ...new Array<number>(10 - pitch.length).fill(0)] });
  }
  return {
    version: JWW_WRITE_VERSION,
    memo: '',
    paperSize: 3,
    writeGroup: 0,
    groups: Array.from({ length: 16 }, () => ({
      state: 2,
      writeLayer: 0,
      scale: 1,
      protect: 0,
      name: '',
      layers: Array.from({ length: 16 }, (_, l) => ({ state: l === 0 ? 3 : 2, protect: 0, name: '' })),
    })),
    dummy14: [25000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    sunpou: [2002111, 5, 50150030, 11000000, 4100],
    dummy1: 9572,
    maxDrawWidth: 100,
    prtOriginX: 0,
    prtOriginY: 0,
    prtScale: 1,
    prtSet: 0,
    memoriMode: 0,
    memoriMin: 15,
    memoriX: 5,
    memoriY: 5,
    memoriBaseX: -210,
    memoriBaseY: -148.5,
    kageLevel: 0,
    kageIdo: 36,
    kage9to15: 0,
    kabeKageLevel: 0,
    tenkuuLevel: 0,
    tenkuuR2: 50,
    mmTani3D: 0,
    viewScale: 1,
    viewX: 0,
    viewY: 0,
    rangeScale: 1,
    rangeX: 0,
    rangeY: 0,
    zoomJumps: Array.from({ length: 8 }, () => ({ scale: 1, x: 0, y: 0, group: 0xffffffff })),
    textDraw: [0, 0, 0, 0, 0, 0, 0, 11],
    fukusen: [4900, 600, 2000, 200, 10308.31085, 300, 1100, 75, 2850, 3700],
    ryougawaTomeDe: 0,
    pens: [
      [0xffffff, 1],
      [0xc0c000, 1],
      [0x000000, 1],
      [0x00c000, 1],
      [0x00c0c0, 1],
      [0xc000c0, 1],
      [0xff0000, 2],
      [0x808000, 3],
      [0x8000ff, 5],
      [0xc0c0c0, 1],
    ].map(([color, width]) => ({ color, width })),
    prtPens: [
      [0xffffff, 1, 1],
      [0xffff00, 1, 0.2],
      [0x000000, 2, 0.3],
      [0x00ff00, 3, 0.4],
      [0x00ffff, 4, 0.5],
      [0xff00ff, 5, 0.5],
      [0xff0000, 6, 0.5],
      [0x808000, 7, 0.5],
      [0x0000ff, 8, 0.5],
      [0xc0c0c0, 1, 1],
    ].map(([color, width, pointRadius]) => ({ color, width, pointRadius })),
    lineTypes: [
      lp(0x99999999, 4, 1, 10),
      lp(0xc3c3c3c3, 8, 1, 10),
      lp(0xe7e7e7e7, 8, 1, 10),
      lp(0xf99ff99f, 16, 1, 10),
      lp(0xfff99fff, 32, 1, 10),
      lp(0xf24ff24f, 16, 1, 10),
      lp(0xfff24fff, 32, 1, 10),
      lp(0x22222222, 4, 1, 10),
    ],
    randomLines: [
      [1, 3, 1, 5],
      [1, 4, 1, 10],
      [2, 5, 2, 15],
      [2, 6, 2, 20],
      [2, 7, 2, 25],
    ].map(([wide, pitch, prtWide, prtPitch]) => ({ pattern: 3434263338, wide, pitch, prtWide, prtPitch })),
    doubleLines: [lp(0xfff99fff, 32, 2, 20), lp(0xfff24fff, 32, 2, 20), lp(0xfffe7fff, 32, 2, 20), lp(0xfffe7fff, 32, 4, 40)],
    drawFlags: [0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 10, 0, 0],
    eyeH: [0xffffee6c, 0xffffee6c, 0xffffee6c],
    eye: [2000, 1000000, 1000000, 1000000, 35.264389682754654],
    senNagasa: 0,
    boxX: 0,
    boxY: 0,
    enHankei: 0,
    solidAnyColor: 0,
    solidColor: 0x808080,
    sxfPens: Array.from({ length: 257 }, (_, i) => ({
      color: i <= 16 ? SXF_COLORS[i][1] : i <= 32 ? 0xc0c0c0 : 0,
      width: 18,
    })),
    sxfPrtPens: Array.from({ length: 257 }, (_, i) => ({
      name: i <= 16 ? SXF_COLORS[i][0] : '',
      color: i <= 16 ? SXF_COLORS[i][1] : i <= 32 ? 0xc0c0c0 : 0,
      width: 18,
      pointRadius: i <= 16 ? 0.18 : 18,
    })),
    sxfLineTypes,
    sxfLineParams,
    textTypes: [
      [2, 0, 1],
      [2.5, 0, 1],
      [3, 0.5, 2],
      [4, 0.5, 2],
      [5, 0.5, 3],
      [6, 1, 3],
      [7, 1, 4],
      [8, 1, 4],
      [9, 1, 5],
      [10, 1, 5],
    ].map(([size, spacing, color]) => ({ sizeX: size, sizeY: size, spacing, color })),
    textSizeX: 3,
    textSizeY: 3,
    textSpacing: 0.5,
    textColor: 2,
    textType: 3,
    seiriGyouKan: 5,
    seiriSuu: 0,
    kijunZureOn: 0,
    zureX: [-1, 0, 1],
    zureY: [-1, 0, 1],
  };
}
