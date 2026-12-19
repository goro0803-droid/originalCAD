/**
 * DGN（MicroStation V7・2D）の書き出し。
 *
 *  - 設計ファイルの頭（TCB）・色表・要素の順に書き、最後に FF FF を置く
 *  - 単位: 主単位は図面の単位（mm など）、副単位なし。1 主単位あたりの UOR は、図面の大きさが 32 ビットに収まる範囲で 1000 まで
 *  - レイヤー → レベル（1〜63）。名前が 1〜63 の数ならそのレベル、ほかは空いている番号を順に
 *  - 色は図面で使っている色で色表を作る。線の太さは 0〜31、線種は形の近い 0〜7
 *  - ブロック参照・寸法は中の図形に分ける。ポリラインの円弧・スプライン・複数行文字・ハッチングは、DGN の要素に置き換える
 */
import { aciToRgb } from '../../core/aci.ts';
import { blockEntities } from '../../core/attdef.ts';
import { boxValid } from '../../core/bbox.ts';
import { splinePoints } from '../../core/curves.ts';
import { key, type CadDocument } from '../../core/document.ts';
import { BYBLOCK, BYLAYER, type Entity, type EntityBase, type TextEntity, type MTextEntity } from '../../core/entities.ts';
import { bulgeToArc, insertMatrix, len, normAngle, sweepAngle, type Vec2 } from '../../core/geometry.ts';
import { hatchSegments } from '../../core/hatch.ts';
import { entitiesBBox } from '../../core/prims.ts';
import { textRuns } from '../../core/textlayout.ts';
import { transformEntity } from '../../core/transform.ts';
import { encodeShiftJis } from '../encoding.ts';
import { $t } from '../../i18n/index.ts';
import { FILL_LINKAGE, mmWeight, putI32, putU16, putVax, T } from './common.ts';

export interface DgnWriteResult {
  bytes: Uint8Array;
  warnings: string[];
}

/** 1 つの要素に入る点の数 */
const MAX_VERTS = 101;

interface Sym {
  level: number;
  color: number;
  weight: number;
  style: number;
}

interface Inherit {
  layer: string;
  color: number;
  trueColor?: number;
  lineType: string;
  lineWeight?: number;
}

const UNIT_NAMES: Record<number, string> = {
  1: 'in',
  2: 'ft',
  4: 'mm',
  5: 'cm',
  6: 'm',
  14: 'dm',
};

class DgnWriter {
  private parts: Uint8Array[] = [];
  private k = 1000;
  private ox = 0;
  private oy = 0;
  private levels = new Map<string, number>();
  private colorIndex = new Map<number, number>();
  private colors: number[] = [];
  private styleCache = new Map<string, number>();
  readonly warnings: string[] = [];
  private count = { paper: 0, blocks: 0, cut: 0, hatchLines: 0, textCut: 0 };

  private doc: CadDocument;

  constructor(doc: CadDocument) {
    this.doc = doc;
  }

  write(): Uint8Array {
    const ents = this.doc.entities.filter((e) => !e.paperSpace && e.type !== 'viewport');
    this.count.paper = this.doc.entities.length - ents.length;
    this.chooseUnits(ents);
    this.assignLevels();
    for (const e of ents) this.emit(e, undefined, 0);
    if (!this.parts.length) throw new Error($t`DGN に書く図形がありません`);

    const tcb = this.tcb();
    const ct = this.colorTable();
    const total = tcb.length + ct.length + this.parts.reduce((s, p) => s + p.length, 0) + 2;
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of [tcb, ct, ...this.parts]) {
      out.set(p, o);
      o += p.length;
    }
    out[o] = 0xff;
    out[o + 1] = 0xff;

    const c = this.count;
    const unit = UNIT_NAMES[this.doc.header.insUnits] ?? 'mm';
    this.warnings.unshift($t`主単位は「${unit}」、1 ${unit} あたり ${this.k} 単位（UOR）で書きました`);
    if (this.levels.size > 0) {
      const list = [...this.levels.entries()].map(([name, n]) => `${name} → ${n}`);
      this.warnings.push($t`レイヤーをレベルにしました（${list.slice(0, 8).join('、')}${list.length > 8 ? $t` ほか ${list.length - 8} 個` : ''}）`);
    }
    if (c.paper) this.warnings.push($t`レイアウト（ペーパー空間）の図形 ${c.paper} 個は書いていません（DGN V7 にはモデル空間だけを書きます）`);
    if (c.blocks) this.warnings.push($t`ブロック参照・寸法 ${c.blocks} 個は、中の図形に分けて書きました`);
    if (c.hatchLines) this.warnings.push($t`模様のハッチング ${c.hatchLines} 個は、線に分けて書きました`);
    if (c.textCut) this.warnings.push($t`長い文字 ${c.textCut} 個は、DGN の文字の長さ（255 バイト）で切りました`);
    return out;
  }

  // ------------------------------------------------------------ 単位・レベル・色・線種

  private chooseUnits(ents: Entity[]): void {
    const b = entitiesBBox(ents, this.doc);
    if (!boxValid(b)) return;
    const m = Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY));
    // 原点から遠い図面は、真ん中を原点にずらす（読むときに元の座標へ戻る）
    if (m * 1000 > 2e9) {
      this.ox = Math.round((b.minX + b.maxX) / 2);
      this.oy = Math.round((b.minY + b.maxY) / 2);
    }
    const r = Math.max(b.maxX - this.ox, this.ox - b.minX, b.maxY - this.oy, this.oy - b.minY, 1e-9);
    let k = 1000;
    while (k > 1 && r * k > 2e9) k /= 10;
    this.k = k;
  }

  private assignLevels(): void {
    const used = new Set<number>();
    const rest: string[] = [];
    for (const L of this.doc.layers.values()) {
      const n = /^\d+$/.test(L.name) ? Number(L.name) : NaN;
      if (n >= 1 && n <= 63 && !used.has(n)) {
        used.add(n);
        this.levels.set(L.name, n);
      } else rest.push(L.name);
    }
    let next = 1;
    let over = 0;
    for (const name of rest) {
      while (next <= 63 && used.has(next)) next++;
      if (next > 63) {
        this.levels.set(name, 63);
        over++;
        continue;
      }
      used.add(next);
      this.levels.set(name, next);
    }
    if (over) this.warnings.push($t`レベルは 63 個までなので、残りのレイヤー ${over} 個はレベル 63 にまとめました`);
  }

  private levelOf(layer: string): number {
    let n = this.levels.get(layer);
    if (n === undefined) {
      n = 1;
      this.levels.set(layer, n);
    }
    return n;
  }

  /** 色（0xRRGGBB）→ 色表の番号（0〜254） */
  private colorOf(rgb: number): number {
    let i = this.colorIndex.get(rgb);
    if (i !== undefined) return i;
    if (this.colors.length < 255) {
      i = this.colors.length;
      this.colors.push(rgb);
    } else {
      // 色表がいっぱいなら、いちばん近い色
      let best = 0;
      let bd = Infinity;
      this.colors.forEach((c, j) => {
        const d = ((c >> 16) - (rgb >> 16)) ** 2 + (((c >> 8) & 255) - ((rgb >> 8) & 255)) ** 2 + ((c & 255) - (rgb & 255)) ** 2;
        if (d < bd) {
          bd = d;
          best = j;
        }
      });
      i = best;
    }
    this.colorIndex.set(rgb, i);
    return i;
  }

  private styleOf(name: string): number {
    const k = key(name);
    const known = this.styleCache.get(k);
    if (known !== undefined) return known;
    let s = 0;
    const m = /^DGN_([1-7])$/i.exec(name);
    if (m) s = Number(m[1]);
    else {
      const pat = this.doc.lineTypes.get(k)?.pattern ?? [];
      const dashes = pat.filter((v) => v > 0);
      const dots = pat.filter((v) => v === 0).length;
      if (pat.length < 2 || !pat.some((v) => v < 0)) s = 0;
      else if (!dashes.length) s = 1;
      else if (dots >= 2) s = 6;
      else if (dots === 1) s = 4;
      else if (dashes.length >= 2 && Math.max(...dashes) > 2 * Math.min(...dashes)) s = 7;
      else {
        // 線の長さと、すきまとの比で短（1:1）・中（2:1）・長（4:1）を決める
        const gap = Math.abs(pat.find((v) => v < 0) ?? 1) || 1;
        const ratio = dashes[0] / gap;
        s = ratio < 1.5 ? 5 : ratio < 3 ? 2 : 3;
      }
    }
    this.styleCache.set(k, s);
    return s;
  }

  private resolve(e: EntityBase, parent?: Inherit): Inherit & { rgb: number } {
    const L = this.doc.layers.get(key(e.layer));
    let layer = e.layer;
    if (layer === '0' && parent) layer = parent.layer;
    let aci = e.color;
    let rgb: number | undefined = e.trueColor;
    if (rgb === undefined) {
      if (aci === BYBLOCK && parent) {
        aci = parent.color;
        rgb = parent.trueColor;
      }
      if (aci === BYLAYER) {
        aci = L?.color ?? 7;
        rgb = L?.trueColor;
      }
      if (aci === BYBLOCK || aci === BYLAYER) aci = 7;
    }
    if (rgb === undefined) {
      if (aci === 7) rgb = 0;
      else {
        const [r, g, b] = aciToRgb(aci);
        rgb = (r << 16) | (g << 8) | b;
      }
    }
    let lineType = e.lineType || 'CONTINUOUS';
    if (lineType.toUpperCase() === 'BYBLOCK') lineType = parent?.lineType ?? 'CONTINUOUS';
    if (lineType.toUpperCase() === 'BYLAYER') lineType = L?.lineType ?? 'CONTINUOUS';
    let lw = e.lineWeight;
    if (lw === undefined || lw === -1) lw = L?.lineWeight;
    if (lw === -2) lw = parent?.lineWeight;
    return { layer, color: 7, trueColor: rgb, rgb, lineType, lineWeight: lw };
  }

  private sym(e: EntityBase, parent?: Inherit): Sym {
    const r = this.resolve(e, parent);
    const lw = r.lineWeight !== undefined && r.lineWeight >= 0 ? r.lineWeight / 100 : 0;
    return {
      level: this.levelOf(r.layer),
      color: this.colorOf(r.rgb),
      weight: lw > 0 ? mmWeight(lw) : 0,
      style: this.styleOf(r.lineType),
    };
  }

  // ------------------------------------------------------------ 要素の組み立て

  private ix = (v: number, o: number): number => Math.round((v - o) * this.k);

  /** 要素の箱を作る（data は 36 バイト目からの中身、attrs は属性の結び付け） */
  private elem(
    type: number,
    s: Sym,
    data: Uint8Array,
    range: { x0: number; y0: number; x1: number; y1: number },
    opt: { complex?: boolean; attrs?: Uint8Array; props?: number } = {},
  ): Uint8Array {
    const dataLen = data.length + (data.length & 1);
    const attrs = opt.attrs ?? new Uint8Array(0);
    const size = 36 + dataLen + attrs.length;
    const b = new Uint8Array(size);
    b[0] = (s.level & 0x3f) | (opt.complex ? 0x80 : 0);
    b[1] = type;
    putU16(b, 2, size / 2 - 2);
    // 範囲（2 の補数の符号を逆にした形）
    const r = [this.ix(range.x0, this.ox), this.ix(range.y0, this.oy), 0, this.ix(range.x1, this.ox), this.ix(range.y1, this.oy), 0];
    r.forEach((v, i) => {
      putI32(b, 4 + i * 4, v);
      b[5 + i * 4] ^= 0x80;
    });
    putU16(b, 30, (36 + dataLen - 32) / 2);
    putU16(b, 32, (opt.props ?? 0) | (attrs.length ? 0x0800 : 0));
    putU16(b, 34, (s.color << 8) | ((s.weight & 0x1f) << 3) | (s.style & 7));
    b.set(data, 36);
    b.set(attrs, 36 + dataLen);
    return b;
  }

  private add(el: Uint8Array): void {
    this.parts.push(el);
  }

  private rangeOf(pts: Vec2[], pad = 0): { x0: number; y0: number; x1: number; y1: number } {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
  }

  private putPt(b: Uint8Array, o: number, p: Vec2): void {
    putI32(b, o, this.ix(p.x, this.ox));
    putI32(b, o + 4, this.ix(p.y, this.oy));
  }

  private fillAttr(color: number): Uint8Array {
    const a = new Uint8Array(16);
    a.set(FILL_LINKAGE);
    a[8] = color;
    return a;
  }

  private line(s: Sym, a: Vec2, b: Vec2, complex = false): Uint8Array {
    const d = new Uint8Array(16);
    this.putPt(d, 0, a);
    this.putPt(d, 8, b);
    return this.elem(T.LINE, s, d, this.rangeOf([a, b]), { complex });
  }

  private lineString(type: number, s: Sym, pts: Vec2[], opt: { complex?: boolean; fill?: number } = {}): Uint8Array {
    const d = new Uint8Array(2 + pts.length * 8);
    putU16(d, 0, pts.length);
    pts.forEach((p, i) => this.putPt(d, 2 + i * 8, p));
    return this.elem(type, s, d, this.rangeOf(pts), {
      complex: opt.complex,
      attrs: opt.fill !== undefined ? this.fillAttr(opt.fill) : undefined,
    });
  }

  /** 折れ線（101 点を超えるときは、つないだ複数の折れ線に） */
  private polyline(s: Sym, pts: Vec2[]): void {
    if (pts.length < 2) return;
    if (pts.length === 2) {
      this.add(this.line(s, pts[0], pts[1]));
      return;
    }
    if (pts.length <= MAX_VERTS) {
      this.add(this.lineString(T.LINE_STRING, s, pts));
      return;
    }
    const comps: Uint8Array[] = [];
    for (let i = 0; i < pts.length - 1; i += MAX_VERTS - 1)
      comps.push(
        this.lineString(T.LINE_STRING, s, pts.slice(i, i + MAX_VERTS), {
          complex: true,
        }),
      );
    this.add(this.complexHeader(T.COMPLEX_CHAIN, s, comps, pts));
    for (const c of comps) this.add(c);
  }

  /** 閉じた形（塗りつぶしの色を付けられる） */
  private shape(s: Sym, loop: Vec2[], fill?: number): void {
    if (loop.length < 3) return;
    const pts = [...loop, loop[0]];
    if (pts.length <= MAX_VERTS) {
      this.add(this.lineString(T.SHAPE, s, pts, { fill }));
      return;
    }
    const comps: Uint8Array[] = [];
    for (let i = 0; i < pts.length - 1; i += MAX_VERTS - 1)
      comps.push(
        this.lineString(T.LINE_STRING, s, pts.slice(i, i + MAX_VERTS), {
          complex: true,
        }),
      );
    this.add(this.complexHeader(T.COMPLEX_SHAPE, s, comps, pts, fill));
    for (const c of comps) this.add(c);
  }

  private complexHeader(type: number, s: Sym, comps: Uint8Array[], pts: Vec2[], fill?: number): Uint8Array {
    const d = new Uint8Array(8);
    const words = comps.reduce((a, c) => a + c.length / 2, 0);
    putU16(d, 0, words);
    putU16(d, 2, comps.length);
    return this.elem(type, s, d, this.rangeOf(pts), {
      attrs: fill !== undefined ? this.fillAttr(fill) : undefined,
    });
  }

  /** 円・楕円・円弧（a: 第 1 軸の長さ、b: 第 2 軸、rot: 第 1 軸の向き、start・sweep は軸に沿った角度） */
  private arcElem(s: Sym, c: Vec2, a: number, b: number, rot: number, start: number, sweep: number | null, fill?: number): void {
    const A = 360000 * (180 / Math.PI);
    const isArc = sweep !== null;
    const d = new Uint8Array(isArc ? 44 : 36);
    let o = 0;
    if (isArc) {
      putI32(d, 0, Math.round(normAngle(start) * A));
      const sw = Math.min(Math.round(Math.abs(sweep) * A), 0x7fffffff);
      putI32(d, 4, sw);
      if (sweep < 0) d[5] |= 0x80;
      o = 8;
    }
    putVax(d, o, a * this.k);
    putVax(d, o + 8, b * this.k);
    putI32(d, o + 16, Math.round(normAngle(rot) * A));
    putVax(d, o + 20, (c.x - this.ox) * this.k);
    putVax(d, o + 28, (c.y - this.oy) * this.k);
    const m = Math.max(a, b);
    this.add(
      this.elem(isArc ? T.ARC : T.ELLIPSE, s, d, this.rangeOf([c], m), {
        attrs: fill !== undefined ? this.fillAttr(fill) : undefined,
      }),
    );
  }

  private text(s: Sym, p: Vec2, h: number, wf: number, rot: number, value: string): void {
    let bytes = encodeShiftJis(value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/[Ø⌀∅]/g, 'φ'));
    if (!bytes.length || !(h > 0)) return;
    if (bytes.length > 255) {
      this.count.textCut++;
      let n = 255;
      // Shift_JIS の 2 バイトの字の途中で切らない
      let i = 0;
      while (i < n) i += (bytes[i] >= 0x81 && bytes[i] <= 0x9f) || bytes[i] >= 0xe0 ? 2 : 1;
      if (i > n) n = i - 2;
      bytes = bytes.subarray(0, n);
    }
    const d = new Uint8Array(24 + bytes.length);
    d[0] = 1; // 字体（フォント番号）
    d[1] = 2; // 左下
    const M = (this.k * 1000) / 6;
    putI32(d, 2, Math.round(h * wf * M));
    putI32(d, 6, Math.round(h * M));
    putI32(d, 10, Math.round(normAngle(rot) * 360000 * (180 / Math.PI)));
    this.putPt(d, 14, p);
    d[22] = bytes.length;
    d[23] = 0;
    d.set(bytes, 24);
    // 範囲は文字の枠の目安
    const w = bytes.length * h * wf * 0.5;
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    const corners = [p, { x: p.x + w * c, y: p.y + w * sn }, { x: p.x - h * sn, y: p.y + h * c }, { x: p.x + w * c - h * sn, y: p.y + w * sn + h * c }];
    this.add(this.elem(T.TEXT, s, d, this.rangeOf(corners)));
  }

  // ------------------------------------------------------------ 図形

  private emit(e: Entity, parent: Inherit | undefined, depth: number): void {
    switch (e.type) {
      case 'line': {
        const s = this.sym(e, parent);
        this.add(this.line(s, e.p1, e.p2));
        break;
      }
      case 'point': {
        const s = this.sym(e, parent);
        this.add(this.line(s, e.p, e.p));
        break;
      }
      case 'circle':
        this.arcElem(this.sym(e, parent), e.c, e.r, e.r, 0, 0, null);
        break;
      case 'arc':
        this.arcElem(this.sym(e, parent), e.c, e.r, e.r, 0, e.a0, sweepAngle(e.a0, e.a1));
        break;
      case 'ellipse': {
        const s = this.sym(e, parent);
        const a = len(e.major);
        const rot = Math.atan2(e.major.y, e.major.x);
        const sw = sweepAngle(e.t0, e.t1);
        const full = Math.abs(sw - 2 * Math.PI) < 1e-9 || Math.abs(e.t1 - e.t0) < 1e-12;
        if (full) this.arcElem(s, e.c, a, a * e.ratio, rot, 0, null);
        else this.arcElem(s, e.c, a, a * e.ratio, rot, e.t0, sw);
        break;
      }
      case 'polyline': {
        const s = this.sym(e, parent);
        const v = e.vertices;
        if (v.length === 1) {
          this.add(this.line(s, v[0], v[0]));
          break;
        }
        if (!v.some((q) => Math.abs(q.bulge) > 1e-12)) {
          const pts = v.map((q) => ({ x: q.x, y: q.y }));
          if (e.closed && pts.length >= 3) this.shape(s, pts);
          else this.polyline(s, e.closed ? [...pts, pts[0]] : pts);
          break;
        }
        // 円弧を含むポリライン: 直線の続きは折れ線、円弧は円弧の要素に
        const n = e.closed ? v.length : v.length - 1;
        let run: Vec2[] = [];
        const flush = (): void => {
          this.polyline(s, run);
          run = [];
        };
        for (let i = 0; i < n; i++) {
          const a = v[i];
          const b = v[(i + 1) % v.length];
          if (Math.abs(a.bulge) < 1e-12) {
            if (!run.length) run.push({ x: a.x, y: a.y });
            run.push({ x: b.x, y: b.y });
            continue;
          }
          flush();
          const { arc, ccw } = bulgeToArc(a, b, a.bulge);
          void ccw;
          this.arcElem(s, arc.c, arc.r, arc.r, 0, arc.a0, sweepAngle(arc.a0, arc.a1));
        }
        flush();
        break;
      }
      case 'spline': {
        const s = this.sym(e, parent);
        const pts = splinePoints(e);
        if (e.closed && pts.length > 2) pts.push(pts[0]);
        this.polyline(s, pts);
        break;
      }
      case 'text':
      case 'mtext':
        if (e.type === 'text' && e.invisible) break;
        this.texts(e, parent);
        break;
      case 'solid': {
        const s = this.sym(e, parent);
        const q = e.pts;
        const loop = q.length >= 4 && (q[2].x !== q[3].x || q[2].y !== q[3].y) ? [q[0], q[1], q[3], q[2]] : [q[0], q[1], q[2]];
        this.shape({ ...s, style: 0 }, loop, s.color);
        break;
      }
      case 'hatch': {
        const s = this.sym(e, parent);
        if (e.solid) {
          for (const loop of e.loops) this.shape({ ...s, style: 0 }, loop, s.color);
        } else {
          const segs = hatchSegments(e.loops, e.patternLines);
          if (!segs) break;
          this.count.hatchLines++;
          for (const [a, b] of segs) this.add(this.line({ ...s, style: 0 }, a, b));
        }
        break;
      }
      case 'insert': {
        const blk = this.doc.getBlock(e.block);
        const inh = this.inherit(e, parent);
        if (blk && depth < 32 && !(blk.flags & 4)) {
          this.count.blocks++;
          for (let r = 0; r < Math.max(1, e.rows); r++)
            for (let c = 0; c < Math.max(1, e.cols); c++) {
              const m = insertMatrix(e.p, e.sx, e.sy, e.rotation, blk.base, c * e.colSpacing, r * e.rowSpacing);
              for (const be of blockEntities(blk)) this.emit(transformEntity(be, m), inh, depth + 1);
            }
        }
        for (const a of e.attribs) this.emit(a, inh, depth + 1);
        break;
      }
      case 'dimension': {
        const blk = this.doc.getBlock(e.block);
        if (!blk || depth >= 32) break;
        this.count.blocks++;
        const inh = this.inherit(e, parent);
        const m = e.blockTransform;
        for (const be of blk.entities) this.emit(m ? transformEntity(be, m) : be, inh, depth + 1);
        break;
      }
      case 'viewport':
        break;
    }
  }

  private inherit(e: EntityBase, parent?: Inherit): Inherit {
    const r = this.resolve(e, parent);
    return {
      layer: r.layer,
      color: 7,
      trueColor: r.rgb,
      lineType: r.lineType,
      lineWeight: r.lineWeight,
    };
  }

  private texts(e: TextEntity | MTextEntity, parent?: Inherit): void {
    const s = { ...this.sym(e, parent), style: 0 };
    for (const run of textRuns(e)) {
      if (!run.value.trim()) continue;
      let h = run.h;
      let wf = run.wf;
      const cells = [...run.value].reduce((a, ch) => a + (ch.codePointAt(0)! < 0x1100 || /[\uff61-\uff9f]/.test(ch) ? 1 : 2), 0);
      // DGN の字の幅: 半角の字の送りは字の幅（length）の 1 つ分。高さと同じ幅の全角の字 = 半角 2 つ
      const halfW = (h * wf) / 2;
      let w = cells * halfW;
      if (run.fitWidth !== undefined) {
        w = run.fitWidth;
        if (run.fitMode === 'aligned') h = (2 * run.fitWidth) / (cells || 1);
        wf = (2 * w) / (cells || 1) / h;
      }
      // 基準点を左下（ベースライン）に直す
      const c = Math.cos(run.rot);
      const sn = Math.sin(run.rot);
      let dx = 0;
      if (run.fitWidth === undefined) dx = run.align === 'center' ? -w / 2 : run.align === 'right' ? -w : 0;
      const dy = run.baseline === 'middle' ? -h / 2 : run.baseline === 'top' ? -h : 0;
      const p = {
        x: run.p.x + dx * c - dy * sn,
        y: run.p.y + dx * sn + dy * c,
      };
      this.text(s, p, h, wf, run.rot, run.value);
    }
  }

  // ------------------------------------------------------------ 設計ファイルの頭・色表

  private tcb(): Uint8Array {
    const b = new Uint8Array(1536);
    b[0] = 0x08;
    b[1] = 0x09;
    putU16(b, 2, 1536 / 2 - 2);
    // 主単位あたりの副単位（1）・副単位あたりの UOR
    putI32(b, 1112, 1);
    putI32(b, 1116, this.k);
    const unit = UNIT_NAMES[this.doc.header.insUnits] ?? 'mm';
    b[1120] = unit.charCodeAt(0);
    b[1121] = unit.charCodeAt(1) || 0x20;
    b[1122] = unit.charCodeAt(0);
    b[1123] = unit.charCodeAt(1) || 0x20;
    b[1214] = 0; // 2D
    putVax(b, 1240, -this.ox * this.k);
    putVax(b, 1248, -this.oy * this.k);
    return b;
  }

  private colorTable(): Uint8Array {
    const b = new Uint8Array(806);
    b[0] = 1; // レベル 1
    b[1] = T.GROUP_DATA;
    putU16(b, 2, 806 / 2 - 2);
    putU16(b, 30, 806 / 2 - 16);
    // 背景（白）
    b[38] = 255;
    b[39] = 255;
    b[40] = 255;
    for (let i = 0; i < 255; i++) {
      const c = this.colors[i] ?? 0;
      b[41 + i * 3] = (c >> 16) & 255;
      b[42 + i * 3] = (c >> 8) & 255;
      b[43 + i * 3] = c & 255;
    }
    return b;
  }
}

/** 図面を DGN（V7・2D）にする */
export function writeDgn(doc: CadDocument): DgnWriteResult {
  const w = new DgnWriter(doc);
  const bytes = w.write();
  return { bytes, warnings: w.warnings };
}
