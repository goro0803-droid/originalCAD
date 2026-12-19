/**
 * ページの描画命令（コンテンツストリーム）を読み、線（パス）と文字をページの座標（pt）で集める。
 *
 *  - 線: m l c v y h re と、描く命令 S s f F f* B B* b b* n。座標の変換 cm・q・Q
 *  - 色: g G rg RG k K と、色空間 cs CS sc SC scn SCN（ICCBased・Indexed・Separation など）
 *  - 文字: BT ET Tf Td TD Tm T* Tj TJ ' " Tc Tw Tz TL Ts Tr
 *  - 入れ子の図形（Form XObject）、画像（数だけ数える）、レイヤー（Optional Content の BDC /OC … EMC）
 *  - 切り抜き（W n）は、囲む四角だけを覚え、その外にある図形を捨てる
 */
import type { PdfFile, PdfPage } from './file.ts';
import { FontCache, type PdfFont } from './fonts.ts';
import { isBytes, isDict, Lexer, PName, PStream, textString, type PDict, type PValue } from './objects.ts';

/** 変換行列 [a b c d e f]（点は行ベクトル [x y 1] × 行列） */
export type Mat = [number, number, number, number, number, number];

const IDENT: Mat = [1, 0, 0, 1, 0, 0];

/** m を先に、n を後に掛けた行列 */
export const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

/** 1 つの区切りの線（サブパス）。d は [0, x, y]（直線）か [1, x1, y1, x2, y2, x, y]（3 次ベジェ曲線）の並び。座標はページ */
export interface SubPath {
  x0: number;
  y0: number;
  d: number[];
  closed: boolean;
}

export interface DrawnPath {
  subs: SubPath[];
  stroke: boolean;
  fill: boolean;
  evenOdd: boolean;
  /** 0xRRGGBB。模様（パターン）のときは -1 */
  strokeRgb: number;
  fillRgb: number;
  /** 線の太さ（ページの pt） */
  width: number;
  /** 破線の長さ（ページの pt）。実線は null */
  dash: number[] | null;
  roundCap: boolean;
  layer: string | null;
}

/** 1 回の文字の表示（Tj・TJ の文字列 1 つ）。座標はページ */
export interface DrawnText {
  text: string;
  /** 始まりの点（縦書きでは字の列の中心の上端） */
  x: number;
  y: number;
  /** 終わりの点（次の字が始まる点） */
  ex: number;
  ey: number;
  /** 文字の大きさ 1 の、文字の横方向・縦方向のベクトル */
  ax: number;
  ay: number;
  bx: number;
  by: number;
  vertical: boolean;
  rgb: number;
  layer: string | null;
  /** 字の分からなかった数 */
  unknown: number;
  /** 揃え（SVG の text-anchor）。1 = 中央、2 = 右。始まりの点 x・y が揃える点。省略は左 */
  align?: 1 | 2;
}

export interface PageContent {
  paths: DrawnPath[];
  texts: DrawnText[];
  /** 画像の数と、ページの上で占める面積（pt²） */
  images: number;
  imageArea: number;
  /** 見えない文字（OCR の文字など）で読まなかった数 */
  invisibleText: number;
  /** 模様（パターン）の塗りつぶし・グラデーションで読まなかった数 */
  patterns: number;
  /** レイヤー名 → 初めから表示か */
  layers: Map<string, boolean>;
}

// ---------------------------------------------------------------------------
// 色
// ---------------------------------------------------------------------------

interface ColorSpace {
  n: number;
  rgb(c: number[]): number;
}

const clamp255 = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));
const pack = (r: number, g: number, b: number): number => (clamp255(r) << 16) | (clamp255(g) << 8) | clamp255(b);

const GRAY: ColorSpace = { n: 1, rgb: (c) => pack(c[0] ?? 0, c[0] ?? 0, c[0] ?? 0) };
const RGB: ColorSpace = { n: 3, rgb: (c) => pack(c[0] ?? 0, c[1] ?? 0, c[2] ?? 0) };
const CMYK: ColorSpace = {
  n: 4,
  rgb: (c) => {
    const k = c[3] ?? 0;
    return pack((1 - (c[0] ?? 0)) * (1 - k), (1 - (c[1] ?? 0)) * (1 - k), (1 - (c[2] ?? 0)) * (1 - k));
  },
};
const PATTERN: ColorSpace = { n: 1, rgb: () => -1 };

// ---------------------------------------------------------------------------
// 描画の状態
// ---------------------------------------------------------------------------

interface GState {
  ctm: Mat;
  strokeCS: ColorSpace;
  fillCS: ColorSpace;
  strokeRgb: number;
  fillRgb: number;
  lineWidth: number;
  dash: number[] | null;
  roundCap: boolean;
  strokeAlpha: number;
  fillAlpha: number;
  font: PdfFont | null;
  fontSize: number;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  rise: number;
  tr: number;
  /** 切り抜きの範囲（ページの座標の四角） */
  clip: [number, number, number, number];
}

const MAX_OPS = 30_000_000;

export class ContentReader {
  private fonts: FontCache;
  private hidden: Set<PDict>;
  private out: PageContent = { paths: [], texts: [], images: 0, imageArea: 0, invisibleText: 0, patterns: 0, layers: new Map() };
  private gs!: GState;
  private stack: GState[] = [];
  private subs: SubPath[] = [];
  private cur: SubPath | null = null;
  private px = 0;
  private py = 0;
  private sx = 0;
  private sy = 0;
  private pendingClip = false;
  private tm: Mat = IDENT;
  private tlm: Mat = IDENT;
  /** 入れ子の内容（マークつき内容）ごとのレイヤー。undefined は「変えない」 */
  private mc: (string | null | undefined)[] = [];
  private layer: string | null = null;
  private forms = new Set<PStream>();
  private ops = 0;

  private file: PdfFile;
  constructor(file: PdfFile) {
    this.file = file;
    this.fonts = new FontCache(file);
    this.hidden = file.hiddenLayers();
  }

  read(page: PdfPage): PageContent {
    this.out = { paths: [], texts: [], images: 0, imageArea: 0, invisibleText: 0, patterns: 0, layers: new Map() };
    this.gs = {
      ctm: IDENT,
      strokeCS: GRAY,
      fillCS: GRAY,
      strokeRgb: 0,
      fillRgb: 0,
      lineWidth: 1,
      dash: null,
      roundCap: false,
      strokeAlpha: 1,
      fillAlpha: 1,
      font: null,
      fontSize: 0,
      tc: 0,
      tw: 0,
      th: 1,
      tl: 0,
      rise: 0,
      tr: 0,
      clip: [...page.box],
    };
    this.stack = [];
    this.mc = [];
    this.layer = null;
    this.ops = 0;
    const c = this.file.resolve(page.dict.get('Contents') ?? null);
    const parts: Uint8Array[] = [];
    for (const v of Array.isArray(c) ? c : [c]) {
      const s = this.file.resolve(v);
      if (s instanceof PStream) {
        const d = this.file.decode(s);
        if (d) parts.push(d);
      }
    }
    // 複数のストリームは、つないで 1 つとして読む（命令がストリームの境目で切れていることがある）
    const total = parts.reduce((s, p) => s + p.length + 1, 0);
    const all = new Uint8Array(total);
    let p = 0;
    for (const d of parts) {
      all.set(d, p);
      p += d.length;
      all[p++] = 10;
    }
    this.run(all, page.resources, 0);
    return this.out;
  }

  private run(data: Uint8Array, res: PDict, depth: number): void {
    const lx = new Lexer(data, 0, false);
    const ops: PValue[] = [];
    for (;;) {
      const t = lx.next();
      if (t === undefined) break;
      if (typeof t !== 'string') {
        ops.push(t);
        continue;
      }
      if (++this.ops > MAX_OPS) break;
      try {
        this.op(t, ops, res, lx, depth);
      } catch {
        // 壊れた命令は飛ばす
      }
      ops.length = 0;
    }
  }

  // -------------------------------------------------------------------------
  // 命令
  // -------------------------------------------------------------------------

  private op(op: string, a: PValue[], res: PDict, lx: Lexer, depth: number): void {
    const n = (i: number): number => {
      const v = a[a.length - i];
      return typeof v === 'number' ? v : 0;
    };
    const gs = this.gs;
    switch (op) {
      // --- 状態 ---
      case 'q':
        this.stack.push({ ...gs, clip: [...gs.clip] as GState['clip'] });
        break;
      case 'Q':
        if (this.stack.length) this.gs = this.stack.pop()!;
        break;
      case 'cm':
        gs.ctm = mul([n(6), n(5), n(4), n(3), n(2), n(1)], gs.ctm);
        break;
      case 'w':
        gs.lineWidth = Math.abs(n(1));
        break;
      case 'J':
        gs.roundCap = n(1) === 1;
        break;
      case 'd': {
        const arr = a[a.length - 2];
        const d = Array.isArray(arr) ? arr.map((x) => (typeof x === 'number' ? Math.abs(x) : 0)) : [];
        gs.dash = d.length && d.some((x) => x > 0) ? d : null;
        break;
      }
      case 'gs':
        this.extGState(a[a.length - 1], res);
        break;
      // --- 線を作る ---
      case 'm': {
        const [x, y] = this.pt(n(2), n(1));
        this.cur = { x0: x, y0: y, d: [], closed: false };
        this.subs.push(this.cur);
        this.px = this.sx = x;
        this.py = this.sy = y;
        break;
      }
      case 'l': {
        const [x, y] = this.pt(n(2), n(1));
        this.ensureSub().d.push(0, x, y);
        this.px = x;
        this.py = y;
        break;
      }
      case 'c': {
        const [x1, y1] = this.pt(n(6), n(5));
        const [x2, y2] = this.pt(n(4), n(3));
        const [x, y] = this.pt(n(2), n(1));
        this.ensureSub().d.push(1, x1, y1, x2, y2, x, y);
        this.px = x;
        this.py = y;
        break;
      }
      case 'v': {
        const [x2, y2] = this.pt(n(4), n(3));
        const [x, y] = this.pt(n(2), n(1));
        const s = this.ensureSub();
        s.d.push(1, this.px, this.py, x2, y2, x, y);
        this.px = x;
        this.py = y;
        break;
      }
      case 'y': {
        const [x1, y1] = this.pt(n(4), n(3));
        const [x, y] = this.pt(n(2), n(1));
        this.ensureSub().d.push(1, x1, y1, x, y, x, y);
        this.px = x;
        this.py = y;
        break;
      }
      case 'h':
        this.closePath();
        break;
      case 're': {
        const x = n(4);
        const y = n(3);
        const w = n(2);
        const h = n(1);
        const p0 = this.pt(x, y);
        const p1 = this.pt(x + w, y);
        const p2 = this.pt(x + w, y + h);
        const p3 = this.pt(x, y + h);
        this.subs.push({ x0: p0[0], y0: p0[1], d: [0, p1[0], p1[1], 0, p2[0], p2[1], 0, p3[0], p3[1]], closed: true });
        this.cur = null;
        this.px = this.sx = p0[0];
        this.py = this.sy = p0[1];
        break;
      }
      // --- 描く ---
      case 'S':
        this.paint(true, false, false);
        break;
      case 's':
        this.closePath();
        this.paint(true, false, false);
        break;
      case 'f':
      case 'F':
        this.paint(false, true, false);
        break;
      case 'f*':
        this.paint(false, true, true);
        break;
      case 'B':
        this.paint(true, true, false);
        break;
      case 'B*':
        this.paint(true, true, true);
        break;
      case 'b':
        this.closePath();
        this.paint(true, true, false);
        break;
      case 'b*':
        this.closePath();
        this.paint(true, true, true);
        break;
      case 'n':
        this.paint(false, false, false);
        break;
      case 'W':
      case 'W*':
        this.pendingClip = true;
        break;
      // --- 色 ---
      case 'G':
        gs.strokeCS = GRAY;
        gs.strokeRgb = GRAY.rgb([n(1)]);
        break;
      case 'g':
        gs.fillCS = GRAY;
        gs.fillRgb = GRAY.rgb([n(1)]);
        break;
      case 'RG':
        gs.strokeCS = RGB;
        gs.strokeRgb = RGB.rgb([n(3), n(2), n(1)]);
        break;
      case 'rg':
        gs.fillCS = RGB;
        gs.fillRgb = RGB.rgb([n(3), n(2), n(1)]);
        break;
      case 'K':
        gs.strokeCS = CMYK;
        gs.strokeRgb = CMYK.rgb([n(4), n(3), n(2), n(1)]);
        break;
      case 'k':
        gs.fillCS = CMYK;
        gs.fillRgb = CMYK.rgb([n(4), n(3), n(2), n(1)]);
        break;
      case 'CS':
        // 色空間を変えると、色は初めの色（黒）に戻る
        gs.strokeCS = this.colorSpace(a[a.length - 1], res, 0);
        gs.strokeRgb = gs.strokeCS === PATTERN ? -1 : 0;
        break;
      case 'cs':
        gs.fillCS = this.colorSpace(a[a.length - 1], res, 0);
        gs.fillRgb = gs.fillCS === PATTERN ? -1 : 0;
        break;
      case 'SC':
      case 'SCN':
        gs.strokeRgb = gs.strokeCS.rgb(a.filter((v): v is number => typeof v === 'number'));
        break;
      case 'sc':
      case 'scn':
        gs.fillRgb = gs.fillCS.rgb(a.filter((v): v is number => typeof v === 'number'));
        break;
      // --- 文字 ---
      case 'BT':
        this.tm = IDENT;
        this.tlm = IDENT;
        break;
      case 'ET':
        break;
      case 'Tc':
        gs.tc = n(1);
        break;
      case 'Tw':
        gs.tw = n(1);
        break;
      case 'Tz':
        gs.th = n(1) / 100;
        break;
      case 'TL':
        gs.tl = n(1);
        break;
      case 'Ts':
        gs.rise = n(1);
        break;
      case 'Tr':
        gs.tr = n(1);
        break;
      case 'Tf':
        gs.font = this.fonts.get(this.dictEntry(res, 'Font', a[a.length - 2]));
        gs.fontSize = n(1);
        break;
      case 'Td':
        this.tlm = this.translate(this.tlm, n(2), n(1));
        this.tm = this.tlm;
        break;
      case 'TD':
        gs.tl = -n(1);
        this.tlm = this.translate(this.tlm, n(2), n(1));
        this.tm = this.tlm;
        break;
      case 'Tm':
        this.tlm = [n(6), n(5), n(4), n(3), n(2), n(1)];
        this.tm = this.tlm;
        break;
      case 'T*':
        this.tlm = this.translate(this.tlm, 0, -gs.tl);
        this.tm = this.tlm;
        break;
      case 'Tj': {
        const s = a[a.length - 1];
        if (isBytes(s)) this.show(s);
        break;
      }
      case "'": {
        this.tlm = this.translate(this.tlm, 0, -gs.tl);
        this.tm = this.tlm;
        const s = a[a.length - 1];
        if (isBytes(s)) this.show(s);
        break;
      }
      case '"': {
        gs.tw = n(3);
        gs.tc = n(2);
        this.tlm = this.translate(this.tlm, 0, -gs.tl);
        this.tm = this.tlm;
        const s = a[a.length - 1];
        if (isBytes(s)) this.show(s);
        break;
      }
      case 'TJ': {
        const arr = a[a.length - 1];
        if (!Array.isArray(arr)) break;
        for (const e of arr) {
          if (isBytes(e)) this.show(e);
          else if (typeof e === 'number' && gs.font) {
            const d = (-e / 1000) * gs.fontSize;
            this.tm = gs.font.vertical ? this.translate(this.tm, 0, d) : this.translate(this.tm, d * gs.th, 0);
          }
        }
        break;
      }
      // --- 入れ子の図形・画像 ---
      case 'Do':
        this.doXObject(a[a.length - 1], res, depth);
        break;
      case 'BI':
        this.inlineImage(lx);
        break;
      case 'sh':
        this.out.patterns++;
        break;
      // --- レイヤー ---
      case 'BMC':
        this.mc.push(undefined);
        break;
      case 'BDC': {
        const tag = a[a.length - 2];
        let layer: string | null | undefined;
        if (tag instanceof PName && tag.name === 'OC') {
          const p = a[a.length - 1];
          const d = p instanceof PName ? this.dictEntry(res, 'Properties', p) : p;
          layer = this.ocgName(d);
        }
        this.mc.push(layer);
        this.updateLayer();
        break;
      }
      case 'EMC':
        this.mc.pop();
        this.updateLayer();
        break;
    }
  }

  // -------------------------------------------------------------------------
  // 線
  // -------------------------------------------------------------------------

  private pt(x: number, y: number): [number, number] {
    const m = this.gs.ctm;
    return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
  }

  private ensureSub(): SubPath {
    if (!this.cur) {
      this.cur = { x0: this.px, y0: this.py, d: [], closed: false };
      this.subs.push(this.cur);
      this.sx = this.px;
      this.sy = this.py;
    }
    return this.cur;
  }

  private closePath(): void {
    if (this.cur) {
      this.cur.closed = true;
      this.cur = null;
    }
    this.px = this.sx;
    this.py = this.sy;
  }

  private paint(stroke: boolean, fill: boolean, evenOdd: boolean): void {
    const gs = this.gs;
    const subs = this.subs;
    this.subs = [];
    this.cur = null;
    if (!subs.length) {
      this.pendingClip = false;
      return;
    }
    const bb = bboxOf(subs);
    if (this.pendingClip) {
      this.pendingClip = false;
      const c = gs.clip;
      gs.clip = [Math.max(c[0], bb[0]), Math.max(c[1], bb[1]), Math.min(c[2], bb[2]), Math.min(c[3], bb[3])];
    }
    if (!stroke && !fill) return;
    // 切り抜きの外の図形は捨てる
    const c = gs.clip;
    const tol = 0.5;
    if (bb[2] < c[0] - tol || bb[0] > c[2] + tol || bb[3] < c[1] - tol || bb[1] > c[3] + tol) return;
    if (stroke && gs.strokeAlpha <= 0) stroke = false;
    if (fill && gs.fillAlpha <= 0) fill = false;
    if (fill && gs.fillRgb < 0) {
      this.out.patterns++;
      fill = false;
    }
    if (!stroke && !fill) return;
    const m = gs.ctm;
    const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    this.out.paths.push({
      subs,
      stroke,
      fill,
      evenOdd,
      strokeRgb: gs.strokeRgb < 0 ? 0 : gs.strokeRgb,
      fillRgb: gs.fillRgb,
      width: gs.lineWidth * k,
      dash: gs.dash ? gs.dash.map((v) => v * k) : null,
      roundCap: gs.roundCap,
      layer: this.layer,
    });
  }

  // -------------------------------------------------------------------------
  // 状態の辞書・色空間
  // -------------------------------------------------------------------------

  private dictEntry(res: PDict, cat: string, name: PValue | undefined): PValue {
    if (!(name instanceof PName)) return null;
    return this.file.dict(res.get(cat)).get(name.name) ?? null;
  }

  private extGState(name: PValue | undefined, res: PDict): void {
    const d = this.file.dict(this.dictEntry(res, 'ExtGState', name) ?? undefined);
    const gs = this.gs;
    for (const [k, v0] of d) {
      const v = this.file.resolve(v0);
      switch (k) {
        case 'LW':
          if (typeof v === 'number') gs.lineWidth = Math.abs(v);
          break;
        case 'LC':
          if (typeof v === 'number') gs.roundCap = v === 1;
          break;
        case 'D':
          if (Array.isArray(v) && Array.isArray(this.file.resolve(v[0] ?? null))) {
            const arr = (this.file.resolve(v[0]) as PValue[]).map((x) => Math.abs(this.file.num(x, 0)));
            gs.dash = arr.length && arr.some((x) => x > 0) ? arr : null;
          }
          break;
        case 'CA':
          if (typeof v === 'number') gs.strokeAlpha = v;
          break;
        case 'ca':
          if (typeof v === 'number') gs.fillAlpha = v;
          break;
        case 'Font':
          if (Array.isArray(v)) {
            gs.font = this.fonts.get(v[0]);
            gs.fontSize = this.file.num(v[1], gs.fontSize);
          }
          break;
      }
    }
  }

  private colorSpace(v: PValue | undefined, res: PDict, depth: number): ColorSpace {
    if (depth > 8) return GRAY;
    v = this.file.resolve(v ?? null);
    if (v instanceof PName) {
      switch (v.name) {
        case 'DeviceGray':
        case 'G':
        case 'CalGray':
          return GRAY;
        case 'DeviceRGB':
        case 'RGB':
        case 'CalRGB':
          return RGB;
        case 'DeviceCMYK':
        case 'CMYK':
          return CMYK;
        case 'Pattern':
          return PATTERN;
      }
      const named = this.dictEntry(res, 'ColorSpace', v);
      return named !== null ? this.colorSpace(named, res, depth + 1) : GRAY;
    }
    if (!Array.isArray(v) || !v.length) return GRAY;
    const kind = this.file.name(v[0]);
    switch (kind) {
      case 'ICCBased': {
        const s = this.file.resolve(v[1] ?? null);
        const dict = s instanceof PStream ? s.dict : isDict(s) ? s : new Map();
        const alt = dict.get('Alternate');
        if (alt) return this.colorSpace(alt, res, depth + 1);
        const nn = this.file.num(dict.get('N'), 3);
        return nn === 1 ? GRAY : nn === 4 ? CMYK : RGB;
      }
      case 'CalRGB':
        return RGB;
      case 'CalGray':
        return GRAY;
      case 'Lab':
        return { n: 3, rgb: (c) => GRAY.rgb([(c[0] ?? 0) / 100]) };
      case 'Pattern':
        return PATTERN;
      case 'Indexed':
      case 'I': {
        const base = this.colorSpace(v[1], res, depth + 1);
        const hival = this.file.num(v[2], 255);
        const lk = this.file.resolve(v[3] ?? null);
        const table = isBytes(lk) ? lk : lk instanceof PStream ? (this.file.decode(lk) ?? new Uint8Array(0)) : new Uint8Array(0);
        return {
          n: 1,
          rgb: (c) => {
            const i = Math.max(0, Math.min(hival, Math.round(c[0] ?? 0)));
            const comp: number[] = [];
            for (let k = 0; k < base.n; k++) comp.push((table[i * base.n + k] ?? 0) / 255);
            return base.rgb(comp);
          },
        };
      }
      case 'Separation':
      case 'DeviceN': {
        const names = kind === 'Separation' ? [this.file.name(v[1])] : this.file.array(v[1]).map((x) => this.file.name(x));
        const alt = this.colorSpace(v[2], res, depth + 1);
        const fn = this.file.resolve(v[3] ?? null);
        const nIn = Math.max(1, names.length);
        return {
          n: nIn,
          rgb: (c) => {
            const t = c[0] ?? 1;
            if (names[0] === 'None') return 0xffffff;
            const out = evalFunction(this.file, fn, c.slice(0, nIn));
            if (out && out.length >= alt.n) return alt.rgb(out);
            // 計算できない関数: 濃さだけで灰色にする
            return GRAY.rgb([1 - t]);
          },
        };
      }
    }
    return GRAY;
  }

  // -------------------------------------------------------------------------
  // 文字
  // -------------------------------------------------------------------------

  private translate(m: Mat, tx: number, ty: number): Mat {
    return [m[0], m[1], m[2], m[3], tx * m[0] + ty * m[2] + m[4], tx * m[1] + ty * m[3] + m[5]];
  }

  private textPoint(): [number, number] {
    const m = mul(this.tm, this.gs.ctm);
    const r = this.gs.rise;
    return [r * m[2] + m[4], r * m[3] + m[5]];
  }

  private show(bytes: Uint8Array): void {
    const gs = this.gs;
    const font = gs.font;
    if (!font || !bytes.length) return;
    const glyphs = font.decode(bytes);
    const [x, y] = this.textPoint();
    const fs = gs.fontSize;
    let text = '';
    let unknown = 0;
    let tm = this.tm;
    for (const g of glyphs) {
      text += g.text;
      if (g.unknown) unknown++;
      const extra = gs.tc + (g.space ? gs.tw : 0);
      tm = font.vertical ? this.translate(tm, 0, -g.width * fs + extra) : this.translate(tm, (g.width * fs + extra) * gs.th, 0);
    }
    this.tm = tm;
    const [ex, ey] = this.textPoint();
    if (gs.tr === 3 || gs.tr === 7) {
      this.out.invisibleText++;
      return;
    }
    const c = gs.clip;
    if (x < c[0] - 1 || x > c[2] + 1 || y < c[1] - 1 || y > c[3] + 1) return;
    if (!text.trim()) return;
    const m = mul(this.tm, gs.ctm);
    const f = font.sizeFactor;
    const rgb = gs.tr === 1 || gs.tr === 5 ? gs.strokeRgb : gs.fillRgb;
    this.out.texts.push({
      text,
      x,
      y,
      ex,
      ey,
      ax: m[0] * fs * gs.th * f,
      ay: m[1] * fs * gs.th * f,
      bx: m[2] * fs * f,
      by: m[3] * fs * f,
      vertical: font.vertical,
      rgb: rgb < 0 ? 0 : rgb,
      layer: this.layer,
      unknown,
    });
  }

  // -------------------------------------------------------------------------
  // 入れ子の図形・画像
  // -------------------------------------------------------------------------

  private doXObject(name: PValue | undefined, res: PDict, depth: number): void {
    const xo = this.file.resolve(this.dictEntry(res, 'XObject', name));
    if (!(xo instanceof PStream)) return;
    const st = this.file.name(xo.dict.get('Subtype'));
    const gs = this.gs;
    if (st === 'Image') {
      this.out.images++;
      const m = gs.ctm;
      this.out.imageArea += Math.abs(m[0] * m[3] - m[1] * m[2]);
      return;
    }
    if (st !== 'Form' || depth > 16 || this.forms.has(xo)) return;
    const data = this.file.decode(xo);
    if (!data) return;
    this.forms.add(xo);
    this.stack.push({ ...gs, clip: [...gs.clip] as GState['clip'] });
    const mat = this.file.array(xo.dict.get('Matrix')).map((v) => this.file.num(v, 0));
    if (mat.length === 6) gs.ctm = mul(mat as Mat, gs.ctm);
    const bbox = this.file.array(xo.dict.get('BBox')).map((v) => this.file.num(v, NaN));
    if (bbox.length === 4 && bbox.every(Number.isFinite)) {
      const pts = [this.pt(bbox[0], bbox[1]), this.pt(bbox[2], bbox[1]), this.pt(bbox[2], bbox[3]), this.pt(bbox[0], bbox[3])];
      const c = gs.clip;
      gs.clip = [
        Math.max(c[0], Math.min(...pts.map((p) => p[0]))),
        Math.max(c[1], Math.min(...pts.map((p) => p[1]))),
        Math.min(c[2], Math.max(...pts.map((p) => p[0]))),
        Math.min(c[3], Math.max(...pts.map((p) => p[1]))),
      ];
    }
    const oc = xo.dict.get('OC');
    const hasOc = oc !== undefined;
    if (hasOc) {
      this.mc.push(this.ocgName(oc));
      this.updateLayer();
    }
    // 入れ子の中では、パスと文字の状態をいったん切り離す
    const saveSubs = this.subs;
    const saveTm = this.tm;
    const saveTlm = this.tlm;
    this.subs = [];
    this.cur = null;
    const mcDepth = this.mc.length;
    const inner = this.file.dict(xo.dict.get('Resources'));
    this.run(data, inner.size ? inner : res, depth + 1);
    this.mc.length = mcDepth;
    if (hasOc) this.mc.pop();
    this.updateLayer();
    this.subs = saveSubs;
    this.tm = saveTm;
    this.tlm = saveTlm;
    this.gs = this.stack.pop() ?? this.gs;
    this.forms.delete(xo);
  }

  private inlineImage(lx: Lexer): void {
    // BI の辞書を ID まで読み、EI まで飛ばす
    for (;;) {
      const t = lx.next();
      if (t === undefined || t === 'ID') break;
    }
    const b = lx.b;
    let p = lx.pos + 1;
    for (; p + 2 < b.length; p++) {
      if (b[p] === 69 && b[p + 1] === 73 && (p === 0 || b[p - 1] <= 32) && (p + 2 >= b.length || b[p + 2] <= 32)) break;
    }
    lx.pos = Math.min(b.length, p + 2);
    this.out.images++;
    const m = this.gs.ctm;
    this.out.imageArea += Math.abs(m[0] * m[3] - m[1] * m[2]);
  }

  // -------------------------------------------------------------------------
  // レイヤー
  // -------------------------------------------------------------------------

  private ocgName(v: PValue | undefined): string | null | undefined {
    const d = this.file.resolve(v ?? null);
    if (!isDict(d)) return undefined;
    let g: PDict = d;
    if (this.file.name(d.get('Type')) === 'OCMD') {
      const ocgs = this.file.resolve(d.get('OCGs') ?? null);
      const first = Array.isArray(ocgs) ? this.file.resolve(ocgs[0] ?? null) : ocgs;
      if (!isDict(first)) return undefined;
      g = first;
    }
    const nm = this.file.resolve(g.get('Name') ?? null);
    const name = isBytes(nm) ? textString(nm).trim() : '';
    if (!name) return undefined;
    if (!this.out.layers.has(name)) this.out.layers.set(name, !this.hidden.has(g));
    return name;
  }

  private updateLayer(): void {
    let l: string | null = null;
    for (let i = this.mc.length - 1; i >= 0; i--) {
      const v = this.mc[i];
      if (v !== undefined) {
        l = v;
        break;
      }
    }
    this.layer = l;
  }
}

/** 図形の範囲 [左, 下, 右, 上] */
function bboxOf(subs: SubPath[]): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number): void => {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  };
  for (const s of subs) {
    add(s.x0, s.y0);
    const d = s.d;
    for (let i = 0; i < d.length; ) {
      if (d[i] === 0) {
        add(d[i + 1], d[i + 2]);
        i += 3;
      } else {
        add(d[i + 1], d[i + 2]);
        add(d[i + 3], d[i + 4]);
        add(d[i + 5], d[i + 6]);
        i += 7;
      }
    }
  }
  return [x0, y0, x1, y1];
}

/** 色の変換の関数（指数の関数 Type 2 と、その組み合わせ Type 3 の一部だけ）。計算できなければ null */
function evalFunction(file: PdfFile, fn: PValue, input: number[]): number[] | null {
  const d = fn instanceof PStream ? fn.dict : isDict(fn) ? fn : null;
  if (!d) return null;
  const type = file.num(d.get('FunctionType'), -1);
  if (type === 2) {
    const c0 = file.array(d.get('C0')).map((v) => file.num(v, 0));
    const c1 = file.array(d.get('C1')).map((v) => file.num(v, 1));
    const N = file.num(d.get('N'), 1);
    const t = Math.pow(Math.max(0, Math.min(1, input[0] ?? 0)), N);
    const a = c0.length ? c0 : [0];
    const b = c1.length ? c1 : [1];
    return a.map((v, i) => v + t * ((b[i] ?? 1) - v));
  }
  return null;
}
