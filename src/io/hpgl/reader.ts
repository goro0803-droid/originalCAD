/**
 * HPGL（HP-GL・HP-GL/2。プロッター用のファイル、拡張子 .plt など）の読み込み（図面化）。
 *
 * ペンを上げ下げして動かす命令を、PDF の読み込みと同じ形（ページの座標 pt の線・文字）に集め、
 * PDF と同じ変換（src/io/pdf/convert.ts）で CAD の図形にする。
 *
 *  - 線: PU・PD・PA・PR、PE（HP-GL/2 の詰めた座標）、円 CI、円弧 AA・AR・AT・RT、ベジェ BZ・BR
 *  - 四角・扇形: EA・ER・RA・RR・EW・WG、多角形 PM・EP・FP
 *  - ペン: SP（ペンの番号 → 色）・PC・NP・PW・WU、線種 LT・UL
 *  - 座標: 1 単位 = 0.025 mm。IP・IR・SC（利用者単位）、PS（用紙の大きさ）、RO（向き）
 *  - 文字: LB（DT で終わりの字を変える）、SI・SR・SD・DI・DR・DV・SL・LO・CP。日本語は Shift_JIS と見て読む
 *  - originalCAD で書き出した HPGL は、CO（注記）に記録した縮尺・位置で元の図面の座標に戻す
 *  - 前後の PJL・PCL の制御（ESC で始まるもの）は飛ばす。PCL のラスター（画像）は読まない
 */
import type { CadDocument } from '../../core/document.ts';
import type { ImportReport } from '../dxf/reader.ts';
import type { DrawnPath, DrawnText, PageContent, SubPath } from '../pdf/content.ts';
import { PdfConverter, PT_MM, type SourceNames } from '../pdf/convert.ts';
import { detectScale, pageLabel, paperName, type PdfPageInfo, type ScaleGuess } from '../pdf/index.ts';
import { $t } from '../../i18n/index.ts';

/** 1 単位（プロッターの単位）の mm・pt */
export const PLU_MM = 0.025;
const K = PLU_MM / PT_MM;

export const HPGL_NAMES: SourceNames = { stroke: 'HPGL_線', fill: 'HPGL_塗り', text: 'HPGL_文字', dash: 'HPGL' };

/** ペンの番号の色（HP-GL/2 の初めの色。8 番から先は黒） */
const PALETTE = [0xffffff, 0x000000, 0xff0000, 0x00ff00, 0xffff00, 0x0000ff, 0xff00ff, 0x00ffff];

/** 線種 1〜8 の形（HP-GL/2 の初めの値。線・すきまの長さを、1 周期に対する % で） */
const LINE_TYPES: Record<number, number[]> = {
  1: [0, 100],
  2: [50, 50],
  3: [70, 30],
  4: [80, 10, 0, 10],
  5: [70, 10, 10, 10],
  6: [50, 10, 10, 10, 10, 10],
  7: [70, 10, 0, 10, 0, 10],
  8: [50, 10, 0, 10, 10, 10, 0, 10],
};

/** 文字の大きさの初めの値（SI 0.19, 0.27 cm） */
const DEF_W = 0.19 * 400;
const DEF_H = 0.27 * 400;

interface Meta {
  scale: number;
  cx: number;
  cy: number;
}

// ---------------------------------------------------------------------------
// 中身の見分け
// ---------------------------------------------------------------------------

const HPGL_START = /^(?:IN|DF|BP|PS|SP|PU|PA|PD|CO|IP|SC|RO|PG|NP|PC|PW|LT|SI|DT|BP|WU|MG|QL)[\s;\d"\-+.,A-Z]/;

/** PJL・PCL の前置き（ESC で始まる制御・@PJL の行）を飛ばした所 */
function skipPreamble(s: string, i = 0): number {
  for (;;) {
    while (i < s.length && /[\s\0]/.test(s[i])) i++;
    if (s.charCodeAt(i) === 27) i = skipEsc(s, i);
    else if (s.startsWith('@PJL', i)) {
      const e = s.indexOf('\n', i);
      i = e < 0 ? s.length : e + 1;
    } else return i;
  }
}

/** ESC で始まる制御を飛ばす（PCL の ESC & l 1 O、ESC % -12345 X、ESC . ( など） */
function skipEsc(s: string, i: number): number {
  i++;
  const c = s[i];
  if (c === undefined) return i;
  if (c === 'E') return i + 1;
  if (c === '.') {
    // HP-GL の機器の制御（ESC . 文字 引数 : か大文字で終わり）
    i += 2;
    while (i < s.length && s[i] !== ':' && !/[A-Z]/.test(s[i]) && s.charCodeAt(i) !== 27) i++;
    return s[i] === ':' || /[A-Z]/.test(s[i] ?? '') ? i + 1 : i;
  }
  if (c === '%') {
    i++;
    while (i < s.length && /[-+\d]/.test(s[i])) i++;
    return i + 1;
  }
  if (/[&*()]/.test(c)) {
    // 引数付きの PCL の命令: 種類の字 + （数 + 小文字）… + （数 + 大文字）
    i += 2;
    for (;;) {
      const st = i;
      while (i < s.length && /[-+\d.]/.test(s[i])) i++;
      const v = parseFloat(s.slice(st, i)) || 0;
      const t = s[i++];
      if (t === undefined) return i;
      // ラスターなどのデータ（W は v バイトのデータが続く）
      if (t === 'W' || t === 'w') {
        i += Math.max(0, v);
        if (t === 'W') return i;
        continue;
      }
      if (t >= 'A' && t <= 'Z') return i;
      if (!(t >= 'a' && t <= 'z')) return i;
    }
  }
  return i + 1;
}

const latin1 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
};

/** 中身が HPGL らしいか（前置きを飛ばした先頭が IN; などの命令） */
export function looksLikeHpgl(bytes: Uint8Array): boolean {
  const s = latin1(bytes.subarray(0, 4096));
  const i = skipPreamble(s);
  return HPGL_START.test(s.slice(i, i + 40).toUpperCase());
}

// ---------------------------------------------------------------------------
// 読み取り
// ---------------------------------------------------------------------------

interface Attrs {
  pen: number;
  width: number;
  dash: number[] | null;
}

class Plotter {
  readonly paths: DrawnPath[] = [];
  readonly texts: DrawnText[] = [];
  meta: Meta | null = null;
  pages = 0;
  raster = 0;
  unknown = new Set<string>();
  /** HP-GL/2 の命令があった */
  hpgl2 = false;
  /** Shift_JIS の文字があった */
  sjis = false;
  /** 用紙の大きさ（PS。単位） */
  psize: [number, number] | null = null;
  rotate = 0;

  // ペン
  private x = 0;
  private y = 0;
  private down = false;
  private abs = true;
  private pen = 1;
  private widths = new Map<number, number>();
  private defWidth = 0.35;
  private relWidth = false;
  private colors = new Map<number, number>();
  private crange: [number, number, number, number, number, number] = [0, 255, 0, 255, 0, 255];
  private lt: { type: number; len: number; mode: number } | null = null;
  private ul = new Map<number, number[]>();
  // 座標
  private p1: [number, number] = [0, 0];
  private p2: [number, number] = [11880, 8400];
  private sc: number[] | null = null;
  private sx = 1;
  private sy = 1;
  private ox = 0;
  private oy = 0;
  // 線をまとめている所
  private cur: { attrs: Attrs; subs: SubPath[]; sub: SubPath | null } | null = null;
  // 多角形
  private poly: { subs: SubPath[]; sub: SubPath | null } | null = null;
  // 文字
  term = '\x03';
  private cw = DEF_W;
  private ch = DEF_H;
  private relSize: [number, number] | null = null;
  private dir: [number, number] = [1, 0];
  private relDir: [number, number] | null = null;
  private slant = 0;
  private lo = 1;
  private vertical = false;
  private lineStart: [number, number] = [0, 0];

  // -------------------------------------------------------------------------
  // 座標の換算
  // -------------------------------------------------------------------------

  /** 利用者単位 → 単位（SC があるとき） */
  private user(x: number, y: number): [number, number] {
    return this.sc ? [x * this.sx + this.ox, y * this.sy + this.oy] : [x, y];
  }
  private userVec(dx: number, dy: number): [number, number] {
    return this.sc ? [dx * this.sx, dy * this.sy] : [dx, dy];
  }
  private applyScale(): void {
    const p = this.sc;
    if (!p) return;
    const [x1, y1] = this.p1;
    const [x2, y2] = this.p2;
    const type = p[4] ?? 0;
    if (type === 2) {
      // SC xmin, x の倍率, ymin, y の倍率, 2
      this.sx = p[1];
      this.sy = p[3];
      this.ox = x1 - p[0] * this.sx;
      this.oy = y1 - p[2] * this.sy;
      return;
    }
    const dx = p[1] - p[0];
    const dy = p[3] - p[2];
    if (!dx || !dy) {
      this.sc = null;
      return;
    }
    let sx = (x2 - x1) / dx;
    let sy = (y2 - y1) / dy;
    let ex = 0;
    let ey = 0;
    if (type === 1) {
      // 縦横同じ倍率。余りは左・下から left %・bottom % の所に置く
      const s = Math.min(Math.abs(sx), Math.abs(sy));
      const left = (p[5] ?? 50) / 100;
      const bottom = (p[6] ?? 50) / 100;
      ex = (Math.abs(x2 - x1) - s * Math.abs(dx)) * left * Math.sign(x2 - x1 || 1);
      ey = (Math.abs(y2 - y1) - s * Math.abs(dy)) * bottom * Math.sign(y2 - y1 || 1);
      sx = s * Math.sign(sx);
      sy = s * Math.sign(sy);
    }
    this.sx = sx;
    this.sy = sy;
    this.ox = x1 + ex - p[0] * sx;
    this.oy = y1 + ey - p[2] * sy;
  }

  private get diag(): number {
    return Math.hypot(this.p2[0] - this.p1[0], this.p2[1] - this.p1[1]) || 14550;
  }

  // -------------------------------------------------------------------------
  // 線
  // -------------------------------------------------------------------------

  private attrs(): Attrs {
    const w = this.widths.get(this.pen) ?? this.defWidth;
    return { pen: this.pen, width: w, dash: this.dashPt() };
  }

  private penRgb(pen: number): number {
    return this.colors.get(pen) ?? (pen < PALETTE.length ? PALETTE[pen] : 0);
  }

  private dashPt(): number[] | null {
    const lt = this.lt;
    if (!lt) return null;
    const pat = this.ul.get(lt.type) ?? LINE_TYPES[Math.abs(lt.type)];
    if (!pat) return null;
    // 1 周期の長さ（mode 0: P1・P2 の対角の %、mode 1: mm）
    const lenPlu = lt.mode === 1 ? lt.len / PLU_MM : (lt.len / 100) * this.diag;
    if (!(lenPlu > 0)) return null;
    const total = pat.reduce((a, b) => a + b, 0) || 100;
    return pat.map((v) => (v / total) * lenPlu * K);
  }

  private sameAttrs(a: Attrs, b: Attrs): boolean {
    return a.pen === b.pen && a.width === b.width && (a.dash ?? []).join() === (b.dash ?? []).join();
  }

  /** まとめている線を確定する */
  flush(): void {
    const c = this.cur;
    this.cur = null;
    if (!c) return;
    const subs = c.subs.filter((s) => s.d.length > 0);
    if (!subs.length) return;
    this.paths.push(this.strokePath(subs, c.attrs));
  }

  private strokePath(subs: SubPath[], a: Attrs): DrawnPath {
    return {
      subs,
      stroke: true,
      fill: false,
      evenOdd: false,
      strokeRgb: this.penRgb(a.pen),
      fillRgb: 0,
      width: a.width / PT_MM,
      dash: a.dash,
      roundCap: true,
      layer: null,
    };
  }

  private fillPath(subs: SubPath[], evenOdd: boolean): void {
    if (this.pen <= 0) return;
    const s = subs.filter((p) => p.d.length > 0);
    if (!s.length) return;
    for (const p of s) p.closed = true;
    const rgb = this.penRgb(this.pen);
    this.paths.push({ subs: s, stroke: false, fill: true, evenOdd, strokeRgb: rgb, fillRgb: rgb, width: 0, dash: null, roundCap: false, layer: null });
  }

  /** 縁取り（EA・EW・EP・CI）: ペンの上げ下げにかかわらず描く */
  private edge(subs: SubPath[]): void {
    if (this.pen <= 0) return;
    const s = subs.filter((p) => p.d.length > 0);
    if (!s.length) return;
    this.flush();
    this.paths.push(this.strokePath(s, this.attrs()));
  }

  private sub(x: number, y: number): SubPath {
    return { x0: x * K, y0: y * K, d: [], closed: false };
  }

  /** いまの点から (x, y) へ（ペンが下りていれば線を引く） */
  private to(x: number, y: number): void {
    if (this.poly) {
      const p = this.poly;
      if (this.down) {
        if (!p.sub) {
          p.sub = this.sub(this.x, this.y);
          p.subs.push(p.sub);
        }
        p.sub.d.push(0, x * K, y * K);
      } else {
        p.sub = null;
      }
    } else if (this.down && this.pen > 0) {
      const a = this.attrs();
      if (!this.cur || !this.sameAttrs(this.cur.attrs, a)) {
        this.flush();
        this.cur = { attrs: a, subs: [], sub: null };
      }
      const c = this.cur;
      if (!c.sub) {
        c.sub = this.sub(this.x, this.y);
        c.subs.push(c.sub);
      }
      c.sub.d.push(0, x * K, y * K);
    } else if (this.cur) {
      this.cur.sub = null;
    }
    this.x = x;
    this.y = y;
  }

  /** いまの点から曲線（制御点 2 つと終わりの点。単位） */
  private curve(pts: number[]): void {
    const [x1, y1, x2, y2, x, y] = pts;
    const seg = [1, x1 * K, y1 * K, x2 * K, y2 * K, x * K, y * K];
    if (this.poly) {
      const p = this.poly;
      if (this.down) {
        if (!p.sub) {
          p.sub = this.sub(this.x, this.y);
          p.subs.push(p.sub);
        }
        p.sub.d.push(...seg);
      } else p.sub = null;
    } else if (this.down && this.pen > 0) {
      const a = this.attrs();
      if (!this.cur || !this.sameAttrs(this.cur.attrs, a)) {
        this.flush();
        this.cur = { attrs: a, subs: [], sub: null };
      }
      const c = this.cur;
      if (!c.sub) {
        c.sub = this.sub(this.x, this.y);
        c.subs.push(c.sub);
      }
      c.sub.d.push(...seg);
    } else if (this.cur) this.cur.sub = null;
    this.x = x;
    this.y = y;
  }

  /** 円弧（中心・回る角度。度、正 = 反時計回り）をいまの点から */
  private arc(cx: number, cy: number, sweepDeg: number): void {
    const r = Math.hypot(this.x - cx, this.y - cy);
    if (r < 1e-9 || !sweepDeg) return;
    const a0 = Math.atan2(this.y - cy, this.x - cx);
    for (const seg of arcBeziers(cx, cy, r, a0, (sweepDeg * Math.PI) / 180)) this.curve(seg);
  }

  // -------------------------------------------------------------------------
  // 命令
  // -------------------------------------------------------------------------

  private reset(): void {
    this.flush();
    this.down = false;
    this.abs = true;
    this.lt = null;
    this.ul.clear();
    this.sc = null;
    this.poly = null;
    this.term = '\x03';
    this.cw = DEF_W;
    this.ch = DEF_H;
    this.relSize = null;
    this.dir = [1, 0];
    this.relDir = null;
    this.slant = 0;
    this.lo = 1;
    this.vertical = false;
    this.p1 = [0, 0];
    this.p2 = this.psize ? [this.psize[0], this.psize[1]] : [11880, 8400];
    if (this.rotate === 90 || this.rotate === 270) this.p2 = [this.p2[1], this.p2[0]];
  }

  /** 座標の組を順に（PU・PD・PA・PR の引数） */
  private moves(p: number[]): void {
    for (let i = 0; i + 1 < p.length; i += 2) {
      if (this.abs) {
        const [x, y] = this.user(p[i], p[i + 1]);
        this.to(x, y);
      } else {
        const [dx, dy] = this.userVec(p[i], p[i + 1]);
        this.to(this.x + dx, this.y + dy);
      }
    }
    this.lineStart = [this.x, this.y];
  }

  run(cmd: string, p: number[]): void {
    if (HPGL2.has(cmd)) this.hpgl2 = true;
    switch (cmd) {
      case 'IN':
      case 'DF':
        if (cmd === 'IN') {
          this.rotate = 0;
          this.widths.clear();
          this.colors.clear();
          this.defWidth = 0.35;
          this.relWidth = false;
        }
        this.reset();
        break;
      case 'PU':
        this.down = false;
        if (this.poly) this.poly.sub = null;
        else if (this.cur) this.cur.sub = null;
        this.moves(p);
        break;
      case 'PD':
        this.down = true;
        this.moves(p);
        break;
      case 'PA':
        this.abs = true;
        this.moves(p);
        break;
      case 'PR':
        this.abs = false;
        this.moves(p);
        break;
      case 'SP':
        this.pen = Math.trunc(p[0] ?? 0);
        break;
      case 'NP':
        break;
      case 'PC': {
        if (p.length < 4) {
          if (p.length === 1) this.colors.delete(p[0]);
          else this.colors.clear();
          break;
        }
        const [r0, r1, g0, g1, b0, b1] = this.crange;
        const c = (v: number, lo: number, hi: number): number => Math.max(0, Math.min(255, Math.round(((v - lo) / (hi - lo || 1)) * 255)));
        this.colors.set(Math.trunc(p[0]), (c(p[1], r0, r1) << 16) | (c(p[2], g0, g1) << 8) | c(p[3], b0, b1));
        break;
      }
      case 'CR':
        this.crange = p.length >= 6 ? [p[0], p[1], p[2], p[3], p[4], p[5]] : [0, 255, 0, 255, 0, 255];
        break;
      case 'WU':
        this.relWidth = (p[0] ?? 0) === 1;
        break;
      case 'PW': {
        const w0 = p.length ? p[0] : this.relWidth ? 0.1 : 0.35;
        const mm = this.relWidth ? (w0 / 100) * this.diag * PLU_MM : w0;
        if (p.length >= 2) this.widths.set(Math.trunc(p[1]), mm);
        else {
          this.widths.clear();
          this.defWidth = mm;
        }
        break;
      }
      case 'LT':
        if (!p.length || p[0] === 0) this.lt = null;
        else this.lt = { type: Math.trunc(p[0]), len: p[1] ?? this.lt?.len ?? 4, mode: p[2] ?? 0 };
        if (this.lt && p.length < 2) this.lt.len = 4;
        break;
      case 'UL': {
        const i = Math.trunc(p[0] ?? 0);
        if (p.length > 1) this.ul.set(i, p.slice(1));
        else if (p.length) this.ul.delete(i);
        else this.ul.clear();
        break;
      }
      case 'PS':
        if (p.length) {
          this.psize = [p[0], p[1] ?? p[0]];
          this.p1 = [0, 0];
          this.p2 = [...this.psize] as [number, number];
        }
        break;
      case 'RO':
        this.rotate = (((Math.trunc(p[0] ?? 0) % 360) + 360) % 360) as number;
        if (this.psize) this.p2 = this.rotate === 90 || this.rotate === 270 ? [this.psize[1], this.psize[0]] : [...this.psize];
        this.p1 = [0, 0];
        this.applyScale();
        break;
      case 'IP':
        if (p.length >= 2) {
          const dx = this.p2[0] - this.p1[0];
          const dy = this.p2[1] - this.p1[1];
          this.p1 = [p[0], p[1]];
          this.p2 = p.length >= 4 ? [p[2], p[3]] : [p[0] + dx, p[1] + dy];
        } else {
          this.p1 = [0, 0];
          this.p2 = this.psize ? [...this.psize] : [11880, 8400];
        }
        this.applyScale();
        break;
      case 'IR': {
        const L = this.psize?.[0] ?? 11880;
        const W = this.psize?.[1] ?? 8400;
        if (p.length >= 2) {
          this.p1 = [(p[0] / 100) * L, (p[1] / 100) * W];
          this.p2 = p.length >= 4 ? [(p[2] / 100) * L, (p[3] / 100) * W] : this.p2;
        }
        this.applyScale();
        break;
      }
      case 'SC':
        this.sc = p.length >= 4 ? p.slice() : null;
        this.applyScale();
        break;
      case 'PG':
      case 'FR':
        this.flush();
        this.pages++;
        break;
      // ---- 円・円弧・曲線
      case 'CI': {
        const [r] = this.userVec(p[0] ?? 0, 0);
        const rr = Math.abs(r);
        if (!(rr > 0)) break;
        const cx = this.x;
        const cy = this.y;
        if (this.poly) {
          // 多角形の中の円は、それだけで 1 つの形
          const s = this.sub(cx + rr, cy);
          for (const b of arcBeziers(cx, cy, rr, 0, 2 * Math.PI)) s.d.push(1, ...b.map((v) => v * K));
          s.closed = true;
          this.poly.subs.push(s);
          this.poly.sub = null;
          break;
        }
        const s = this.sub(cx + rr, cy);
        for (const b of arcBeziers(cx, cy, rr, 0, 2 * Math.PI)) s.d.push(1, ...b.map((v) => v * K));
        s.closed = true;
        this.edge([s]);
        break;
      }
      case 'AA':
      case 'AR': {
        if (p.length < 3) break;
        const [cx, cy] = cmd === 'AA' ? this.user(p[0], p[1]) : ((): [number, number] => {
          const [dx, dy] = this.userVec(p[0], p[1]);
          return [this.x + dx, this.y + dy];
        })();
        // 利用者単位が裏返っている（倍率が負）ときは向きも逆
        const flip = this.sc && this.sx * this.sy < 0 ? -1 : 1;
        this.arc(cx, cy, p[2] * flip);
        break;
      }
      case 'AT':
      case 'RT': {
        if (p.length < 4) break;
        const rel = cmd === 'RT';
        const pt = (x: number, y: number): [number, number] => {
          if (!rel) return this.user(x, y);
          const [dx, dy] = this.userVec(x, y);
          return [this.x + dx, this.y + dy];
        };
        const [xi, yi] = pt(p[0], p[1]);
        const [xe, ye] = pt(p[2], p[3]);
        const c = circle3(this.x, this.y, xi, yi, xe, ye);
        if (!c) {
          this.to(xe, ye);
          break;
        }
        // 始まり → 途中 → 終わりの順に回る向き
        const a0 = Math.atan2(this.y - c.y, this.x - c.x);
        const ai = Math.atan2(yi - c.y, xi - c.x);
        const ae = Math.atan2(ye - c.y, xe - c.x);
        const norm = (a: number): number => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const ccw = norm(ai - a0) < norm(ae - a0);
        const sweep = ccw ? norm(ae - a0) : -norm(a0 - ae);
        this.arc(c.x, c.y, (sweep * 180) / Math.PI);
        this.x = xe;
        this.y = ye;
        break;
      }
      case 'BZ':
      case 'BR':
        for (let i = 0; i + 5 < p.length; i += 6) {
          const pts: number[] = [];
          for (let j = 0; j < 6; j += 2) {
            if (cmd === 'BZ') pts.push(...this.user(p[i + j], p[i + j + 1]));
            else {
              const [dx, dy] = this.userVec(p[i + j], p[i + j + 1]);
              pts.push(this.x + dx, this.y + dy);
            }
          }
          this.curve(pts);
        }
        break;
      // ---- 四角・扇形・多角形
      case 'EA':
      case 'ER':
      case 'RA':
      case 'RR': {
        if (p.length < 2) break;
        const [x2, y2] = cmd === 'EA' || cmd === 'RA' ? this.user(p[0], p[1]) : ((): [number, number] => {
          const [dx, dy] = this.userVec(p[0], p[1]);
          return [this.x + dx, this.y + dy];
        })();
        const s = this.sub(this.x, this.y);
        s.d.push(0, x2 * K, this.y * K, 0, x2 * K, y2 * K, 0, this.x * K, y2 * K);
        s.closed = true;
        if (cmd[0] === 'E') this.edge([s]);
        else this.fillPath([s], true);
        break;
      }
      case 'EW':
      case 'WG': {
        if (p.length < 3) break;
        const [r] = this.userVec(p[0], 0);
        const rr = Math.abs(r);
        if (!(rr > 0)) break;
        const a0 = (p[1] * Math.PI) / 180;
        const sw = (p[2] * Math.PI) / 180;
        const s = this.sub(this.x, this.y);
        const sx = this.x + rr * Math.cos(a0);
        const sy = this.y + rr * Math.sin(a0);
        s.d.push(0, sx * K, sy * K);
        for (const b of arcBeziers(this.x, this.y, rr, a0, sw)) s.d.push(1, ...b.map((v) => v * K));
        s.closed = true;
        if (cmd === 'EW') this.edge([s]);
        else this.fillPath([s], true);
        break;
      }
      case 'PM': {
        const m = Math.trunc(p[0] ?? 0);
        if (m === 0) {
          this.flush();
          this.poly = { subs: [], sub: null };
        } else if (m === 1) {
          if (this.poly) {
            if (this.poly.sub) this.poly.sub.closed = true;
            this.poly.sub = null;
          }
        } else if (m === 2) {
          if (this.poly?.sub) this.poly.sub.closed = true;
          this.polyDone = this.poly;
          this.poly = null;
        }
        break;
      }
      case 'EP':
        if (this.polyDone) this.edge(this.polyDone.subs.map(copySub));
        break;
      case 'FP':
        if (this.polyDone) this.fillPath(this.polyDone.subs.map(copySub), (p[0] ?? 0) === 0);
        break;
      case 'FT':
        break;
      // ---- 文字
      case 'SI':
        this.relSize = null;
        if (p.length >= 2) {
          this.cw = p[0] * 400;
          this.ch = p[1] * 400;
        } else {
          this.cw = DEF_W;
          this.ch = DEF_H;
        }
        break;
      case 'SR':
        this.relSize = p.length >= 2 ? [p[0], p[1]] : [0.75, 1.5];
        break;
      case 'SD':
      case 'AD':
        for (let i = 0; i + 1 < p.length; i += 2) {
          // 3: 字の間隔（1 インチの字数）、4: 字の高さ（pt）
          if (p[i] === 3 && p[i + 1] > 0) this.cw = 25.4 / p[i + 1] / 1.5 / PLU_MM;
          if (p[i] === 4 && p[i + 1] > 0) this.ch = (p[i + 1] * 25.4) / 72 / PLU_MM / 1.4;
          this.relSize = null;
        }
        break;
      case 'DI':
        this.relDir = null;
        this.dir = p.length >= 2 && (p[0] || p[1]) ? [p[0], p[1]] : [1, 0];
        break;
      case 'DR':
        this.relDir = p.length >= 2 && (p[0] || p[1]) ? [p[0], p[1]] : null;
        if (!this.relDir) this.dir = [1, 0];
        break;
      case 'DV':
        this.vertical = (p[0] ?? 0) === 1;
        break;
      case 'SL':
        this.slant = p[0] ?? 0;
        break;
      case 'LO':
        this.lo = Math.trunc(p[0] ?? 1) || 1;
        break;
      case 'CP': {
        const { w, h, u, v } = this.textFrame();
        const sp = p.length >= 1 ? p[0] : 0;
        const ln = p.length >= 2 ? p[1] : -1;
        // 字の幅 1.5 字ぶん・行の高さ 2 字ぶん
        this.x += u[0] * sp * 1.5 * w - v[0] * ln * 2 * h;
        this.y += u[1] * sp * 1.5 * w - v[1] * ln * 2 * h;
        if (!p.length) {
          this.lineStart = [this.lineStart[0] - v[0] * 2 * h, this.lineStart[1] - v[1] * 2 * h];
          this.x = this.lineStart[0];
          this.y = this.lineStart[1];
        }
        break;
      }
      default:
        this.unknown.add(cmd);
    }
  }

  polyDone: { subs: SubPath[] } | null = null;

  // -------------------------------------------------------------------------
  // 文字
  // -------------------------------------------------------------------------

  /** 字の幅・高さ（単位）と、字の横・縦の向き（長さ 1） */
  private textFrame(): { w: number; h: number; u: [number, number]; v: [number, number] } {
    let w = this.cw;
    let h = this.ch;
    if (this.relSize) {
      w = (this.relSize[0] / 100) * Math.abs(this.p2[0] - this.p1[0]);
      h = (this.relSize[1] / 100) * Math.abs(this.p2[1] - this.p1[1]);
    }
    let [dx, dy] = this.dir;
    if (this.relDir) {
      dx = (this.relDir[0] / 100) * (this.p2[0] - this.p1[0]);
      dy = (this.relDir[1] / 100) * (this.p2[1] - this.p1[1]);
    }
    const l = Math.hypot(dx, dy) || 1;
    const u: [number, number] = [dx / l, dy / l];
    return { w: Math.abs(w), h: Math.abs(h), u, v: [-u[1], u[0]] };
  }

  label(bytes: number[], textOn: boolean): void {
    this.flush();
    if (this.poly) return;
    const { w, h, u, v } = this.textFrame();
    if (!(h > 0)) return;
    const f = w > 0 ? (3 * w) / h : 1;
    const ax = u[0] * h * f;
    const ay = u[1] * h * f;
    const bx = v[0] * h + u[0] * h * this.slant;
    const by = v[1] * h + u[1] * h * this.slant;
    const lo = this.lo > 10 ? this.lo - 10 : this.lo;
    const col = Math.floor((lo - 1) / 3); // 0 左・1 中央・2 右
    const row = (lo - 1) % 3; // 0 下・1 中央・2 上
    const shift = row === 1 ? -0.5 * h : row === 2 ? -h : 0;
    const rgb = this.penRgb(this.pen > 0 ? this.pen : 1);
    let start: [number, number] = [this.x, this.y];
    let px = this.x;
    let py = this.y;
    let run: number[] = [];
    const emit = (): void => {
      if (!run.length) return;
      const text = decodeLabel(run);
      if (run.some((v) => v >= 0x80)) this.sjis = true;
      run = [];
      const adv = advance(text) * w * 1.5 * (this.vertical ? 0 : 1);
      const x = px + v[0] * shift;
      const y = py + v[1] * shift;
      if (textOn && this.pen > 0 && text.trim()) {
        const t: DrawnText = {
          text,
          x: x * K,
          y: y * K,
          ex: (x + u[0] * adv) * K,
          ey: (y + u[1] * adv) * K,
          ax: ax * K,
          ay: ay * K,
          bx: bx * K,
          by: by * K,
          vertical: this.vertical,
          rgb,
          layer: null,
          unknown: 0,
        };
        if (!this.vertical && col) t.align = col as 1 | 2;
        this.texts.push(t);
      }
      if (this.vertical) {
        const n = [...text].length;
        px -= v[0] * 2 * h * n;
        py -= v[1] * 2 * h * n;
      } else if (!col) {
        px += u[0] * adv;
        py += u[1] * adv;
      }
    };
    for (const b of bytes) {
      if (b === 13) {
        emit();
        px = start[0];
        py = start[1];
      } else if (b === 10) {
        emit();
        start = [start[0] - v[0] * 2 * h, start[1] - v[1] * 2 * h];
        px = start[0];
        py = start[1];
      } else if (b === 8) {
        emit();
        px -= u[0] * w * 1.5;
        py -= u[1] * w * 1.5;
      } else if (b >= 32) run.push(b);
    }
    emit();
    this.x = px;
    this.y = py;
  }

  // -------------------------------------------------------------------------
  // PE（詰めた座標）
  // -------------------------------------------------------------------------

  pe(s: string): void {
    let i = 0;
    let frac = 0;
    let base32 = false;
    let up = false;
    let abs = false;
    const num = (): number | null => {
      let v = 0;
      let mul = 1;
      while (i < s.length) {
        const c = s.charCodeAt(i++);
        if (base32) {
          if (c >= 63 && c <= 94) {
            v += (c - 63) * mul;
            mul *= 32;
            continue;
          }
          if (c >= 95 && c <= 126) {
            v += (c - 95) * mul;
            return v % 2 ? -Math.floor(v / 2) : Math.floor(v / 2);
          }
        } else {
          if (c >= 63 && c <= 126) {
            v += (c - 63) * mul;
            mul *= 64;
            continue;
          }
          if (c >= 191 && c <= 254) {
            v += (c - 191) * mul;
            return v % 2 ? -Math.floor(v / 2) : Math.floor(v / 2);
          }
        }
        // 区切りでない字は飛ばす
      }
      return null;
    };
    while (i < s.length) {
      const c = s[i];
      if (c === ':') {
        i++;
        const n = num();
        if (n !== null) {
          this.flush();
          this.pen = n;
        }
      } else if (c === '<') {
        i++;
        up = true;
      } else if (c === '>') {
        i++;
        frac = num() ?? 0;
      } else if (c === '=') {
        i++;
        abs = true;
      } else if (c === '7') {
        i++;
        base32 = true;
      } else {
        const x = num();
        const y = num();
        if (x === null || y === null) break;
        const d = 2 ** frac;
        this.down = !up;
        if (abs) {
          const [X, Y] = this.user(x / d, y / d);
          this.to(X, Y);
        } else {
          const [dx, dy] = this.userVec(x / d, y / d);
          this.to(this.x + dx, this.y + dy);
        }
        up = false;
        abs = false;
      }
    }
    this.down = false;
    if (this.cur) this.cur.sub = null;
  }
}

/** HP-GL/2 だけにある命令 */
const HPGL2 = new Set(['PS', 'PE', 'BZ', 'BR', 'NP', 'PC', 'PW', 'WU', 'CR', 'PM', 'EP', 'FP', 'RO', 'IR', 'SD', 'AD', 'LO', 'UL', 'CO', 'BP']);

const copySub = (s: SubPath): SubPath => ({ x0: s.x0, y0: s.y0, d: s.d.slice(), closed: true });

/** 円弧を 90° までのベジェに分ける（単位の座標。始まりの点は含めない） */
function arcBeziers(cx: number, cy: number, r: number, a0: number, sweep: number): number[][] {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const d = sweep / n;
  const k = (4 / 3) * Math.tan(d / 4);
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const a1 = a0 + i * d;
    const a2 = a1 + d;
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    const c2 = Math.cos(a2);
    const s2 = Math.sin(a2);
    out.push([cx + r * (c1 - k * s1), cy + r * (s1 + k * c1), cx + r * (c2 + k * s2), cy + r * (s2 - k * c2), cx + r * c2, cy + r * s2]);
  }
  return out;
}

/** 3 点を通る円 */
function circle3(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): { x: number; y: number } | null {
  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(d) < 1e-9) return null;
  const a = x1 * x1 + y1 * y1;
  const b = x2 * x2 + y2 * y2;
  const c = x3 * x3 + y3 * y3;
  return { x: (a * (y2 - y3) + b * (y3 - y1) + c * (y1 - y2)) / d, y: (a * (x3 - x2) + b * (x1 - x3) + c * (x2 - x1)) / d };
}

const SJIS = new TextDecoder('shift_jis');

/** LB の字（バイト）を文字列にする。0x80 以上があれば Shift_JIS と見る */
function decodeLabel(b: number[]): string {
  const bytes = Uint8Array.from(b.filter((v) => v !== 14 && v !== 15));
  if (bytes.some((v) => v >= 0x80)) {
    const s = SJIS.decode(bytes);
    if (!s.includes('\ufffd')) return s;
  }
  return String.fromCharCode(...bytes);
}

/** 字の幅（半角 = 1） */
function advance(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += c < 0x1100 || (c >= 0xff61 && c <= 0xff9f) ? 1 : 2;
  }
  return w;
}

/** 命令の並びを読んで、ペンを動かす */
function interpret(s: string, pl: Plotter, textOn: boolean): void {
  let i = 0;
  const n = s.length;
  const isUpper = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  while (i < n) {
    const c = s.charCodeAt(i);
    if (c === 27) {
      // PCL の ESC * b … W（ラスター）なども、ここで飛ばす
      const st = i;
      i = skipEsc(s, i);
      if (/\x1b\*b/.test(s.slice(st, st + 3))) pl.raster++;
      continue;
    }
    if (c === 64 && s.startsWith('@PJL', i)) {
      const e = s.indexOf('\n', i);
      i = e < 0 ? n : e + 1;
      continue;
    }
    if (!isUpper(c)) {
      i++;
      continue;
    }
    const c2 = s.charCodeAt(i + 1);
    if (!isUpper(c2)) {
      i++;
      continue;
    }
    const cmd = s.slice(i, i + 2).toUpperCase();
    i += 2;
    if (cmd === 'LB' || cmd === 'BL' || cmd === 'WD') {
      const e = s.indexOf(pl.term, i);
      const end = e < 0 ? n : e;
      if (cmd === 'LB') {
        const bytes: number[] = [];
        for (let j = i; j < end; j++) bytes.push(s.charCodeAt(j));
        pl.label(bytes, textOn);
      }
      i = end + 1;
      continue;
    }
    if (cmd === 'DT') {
      // DT 終わりの字[,mode];
      const t = s[i];
      if (t !== undefined && t !== ';') {
        pl.term = t;
        i++;
      } else pl.term = '\x03';
      while (i < n && s[i] !== ';' && !isUpper(s.charCodeAt(i))) i++;
      if (s[i] === ';') i++;
      continue;
    }
    if (cmd === 'CO') {
      // CO "注記"
      while (i < n && s[i] === ' ') i++;
      if (s[i] === '"') {
        const e = s.indexOf('"', i + 1);
        const text = s.slice(i + 1, e < 0 ? n : e);
        const m = /originalCAD\s+sheet\s+scale=([-+\d.eE]+)\s+cx=([-+\d.eE]+)\s+cy=([-+\d.eE]+)/.exec(text);
        if (m && Number(m[1]) > 0) pl.meta = { scale: Number(m[1]), cx: Number(m[2]), cy: Number(m[3]) };
        i = e < 0 ? n : e + 1;
      }
      if (s[i] === ';') i++;
      continue;
    }
    if (cmd === 'PE') {
      const e = s.indexOf(';', i);
      const end = e < 0 ? n : e;
      pl.flush();
      pl.hpgl2 = true;
      pl.pe(s.slice(i, end));
      i = end + 1;
      continue;
    }
    if (cmd === 'SM') {
      // 点の印の字（読まない）
      if (s[i] !== ';') i++;
      if (s[i] === ';') i++;
      continue;
    }
    // 数の引数
    const p: number[] = [];
    for (;;) {
      while (i < n && (s[i] === ' ' || s[i] === ',' || s[i] === '\t' || s[i] === '\r' || s[i] === '\n')) i++;
      const ch = s.charCodeAt(i);
      if ((ch >= 48 && ch <= 57) || ch === 45 || ch === 43 || ch === 46) {
        const st = i;
        i++;
        while (i < n) {
          const d = s.charCodeAt(i);
          if ((d >= 48 && d <= 57) || d === 46) i++;
          else if ((d === 101 || d === 69) && /[-+\d]/.test(s[i + 1] ?? '') && !isUpper(s.charCodeAt(i + 2) || 0)) i++;
          else if ((d === 45 || d === 43) && (s[i - 1] === 'e' || s[i - 1] === 'E')) i++;
          else break;
        }
        const v = parseFloat(s.slice(st, i));
        if (Number.isFinite(v)) p.push(v);
      } else if (ch === 34) {
        // 文字の引数は飛ばす
        const e = s.indexOf('"', i + 1);
        i = e < 0 ? n : e + 1;
      } else break;
    }
    if (s[i] === ';') i++;
    pl.run(cmd, p);
  }
  pl.flush();
}

// ---------------------------------------------------------------------------
// 窓口
// ---------------------------------------------------------------------------

/** 開いた HPGL（読み込みの画面と読み込みで使う。1 ページ） */
export class HpglSource {
  readonly meta: Meta | null;
  readonly pages: number;
  readonly raster: number;
  readonly version: string;
  readonly encoding: string;
  /** 用紙（pt。左下・右上） */
  readonly box: [number, number, number, number];
  readonly fromPs: boolean;
  private c: PageContent;

  constructor(bytes: Uint8Array) {
    const s = latin1(bytes);
    const pl = new Plotter();
    interpret(s, pl, true);
    this.meta = pl.meta;
    this.pages = pl.pages;
    this.raster = pl.raster;
    this.version = pl.hpgl2 ? 'HP-GL/2' : 'HP-GL';
    this.encoding = pl.sjis ? 'Shift_JIS' : 'ASCII';
    // 図形の範囲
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
    for (const p of pl.paths) {
      for (const sp of p.subs) {
        add(sp.x0, sp.y0);
        for (let i = 0; i < sp.d.length; ) {
          if (sp.d[i] === 0) {
            add(sp.d[i + 1], sp.d[i + 2]);
            i += 3;
          } else {
            add(sp.d[i + 5], sp.d[i + 6]);
            i += 7;
          }
        }
      }
    }
    for (const t of pl.texts) {
      add(t.x, t.y);
      add(t.ex, t.ey);
    }
    // 用紙: PS があり、図形がその中に収まっていれば PS。なければ図形の範囲
    let box: [number, number, number, number] | null = null;
    if (pl.psize) {
      let [L, W] = pl.psize;
      if (pl.rotate === 90 || pl.rotate === 270) [L, W] = [W, L];
      const b: [number, number, number, number] = [0, 0, L * K, W * K];
      const tol = Math.max(b[2], b[3]) * 0.02;
      if (!Number.isFinite(x0) || (x0 >= -tol && y0 >= -tol && x1 <= b[2] + tol && y1 <= b[3] + tol)) box = b;
    }
    this.fromPs = box !== null;
    if (!box) {
      box = Number.isFinite(x0) && x1 - x0 > 0 && y1 - y0 > 0 ? [x0, y0, x1, y1] : [0, 0, 1, 1];
    }
    this.box = box;
    this.c = {
      paths: pl.paths,
      texts: pl.texts,
      images: pl.raster,
      imageArea: 0,
      invisibleText: 0,
      patterns: 0,
      layers: new Map(),
    };
  }

  get pageCount(): number {
    return 1;
  }

  info(_i = 0): PdfPageInfo {
    const w = (this.box[2] - this.box[0]) * PT_MM;
    const h = (this.box[3] - this.box[1]) * PT_MM;
    return { index: 0, widthMm: w, heightMm: h, paper: paperName(w, h), landscape: w >= h };
  }

  content(_i = 0): PageContent {
    return this.c;
  }

  guessScale(_i = 0): ScaleGuess {
    if (this.meta) return { scale: this.meta.scale, found: null, fromFile: true };
    return detectScale(this.c.texts.map((t) => t.text), this.info().paper) ?? { scale: 1, found: null };
  }
}

export interface HpglReadOptions {
  /** 縮尺の分母。省略すると、記録された縮尺か図面の表記から（なければ 1/1） */
  scale?: number;
  /** 文字を読むか（省略時は読む） */
  text?: boolean;
  /** 開いてある HPGL（読み込みの画面で使ったもの） */
  source?: HpglSource;
}

export function readHpgl(bytes: Uint8Array, fileName: string, opts: HpglReadOptions = {}): { doc: CadDocument; report: ImportReport } {
  const src = opts.source ?? new HpglSource(bytes);
  const guess = src.guessScale();
  const S = opts.scale ?? guess.scale;
  const info = src.info();
  const meta = src.meta && src.fromPs && Math.abs(src.meta.scale - S) <= 1e-9 * S ? src.meta : null;
  const ox = meta ? meta.cx - (info.widthMm * S) / 2 : 0;
  const oy = meta ? meta.cy - (info.heightMm * S) / 2 : 0;
  const conv = new PdfConverter(fileName, S, HPGL_NAMES);
  const c = src.content();
  conv.addPage(c, { box: src.box, rotate: 0 }, S, ox, opts.text !== false, oy);
  const doc = conv.doc;
  const st = conv.stats;
  doc.sourceExtras.pdf = { sheets: [{ page: 0, x: ox, y: oy, widthMm: info.widthMm, heightMm: info.heightMm, scale: S, paper: info.paper, kind: 'hpgl' }] };

  const warnings: string[] = [];
  const how = meta
    ? $t`（originalCAD で書き出したときの縮尺・位置に戻しました）`
    : opts.scale !== undefined
      ? ''
      : guess.found
        ? $t`（図面の「${guess.found}」から）`
        : $t`（縮尺の表記が見つからないので、用紙の大きさのまま）`;
  const paper = src.fromPs ? pageLabel(info) : $t`図形の範囲 ${pageLabel(info)}`;
  warnings.push($t`${''}用紙 ${paper}、縮尺 1/${S}${how}で読み込みました`);
  warnings.push($t`線・塗りつぶし・文字をレイヤー「${HPGL_NAMES.stroke}」「${HPGL_NAMES.fill}」「${HPGL_NAMES.text}」に分け、ペンの番号を色にしました`);
  if (src.pages > 1) warnings.push($t`ページ送りが ${src.pages} 回ありました。すべてのページを重ねて読み込みました`);
  if (st.white) warnings.push($t`白い線・塗りつぶし ${st.white} 個は読み込んでいません（紙の上では見えない図形です）`);
  if (src.raster) warnings.push($t`ラスター（画像）のデータは読み込んでいません`);
  if (!doc.entities.length) throw new Error($t`この HPGL には、図形にできる線や文字がありません`);
  warnings.push($t`HPGL は、保存すると DXF・JWW など別の形式になります（HPGL への書き出しは、印刷の画面の「HPGL で保存」で行います）`);

  const counts = st.counts;
  const report: ImportReport = { format: 'HPGL', version: src.version, encoding: src.encoding, counts, unsupported: {}, warnings };
  return { doc, report };
}
