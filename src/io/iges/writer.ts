/**
 * IGES（Ver.5.3）の書き出し。2D の線の部分だけ。
 *
 *  - 線 → 線（110）、円・円弧 → 円弧（100）、楕円 → 円錐曲線（104 の 1 番）と変換行列（124）
 *  - ポリライン → 折れ線（106 の 11 番、閉じたものは 63 番）。円弧を含むものは複合曲線（102）
 *  - スプライン → B スプライン曲線（126）、点 → 点（116）、文字 → 注記（212）
 *  - 塗りつぶしは輪郭の線に、模様のハッチングは線に。ブロック参照・寸法は中の図形に分ける
 *  - レイヤー → レベル（数の名前はその番号、ほかは空いている番号。名前は 406 の 3 番に書く）
 *  - 色は 1〜8 の色か、色の定義（314）。線種は 1〜5、線の太さは 100 段階（最大 2 mm）
 */
import { aciToRgb } from '../../core/aci.ts';
import { blockEntities } from '../../core/attdef.ts';
import { boxValid } from '../../core/bbox.ts';
import { splinePoints } from '../../core/curves.ts';
import { key, type CadDocument } from '../../core/document.ts';
import { BYBLOCK, BYLAYER, type Entity, type EntityBase, type MTextEntity, type TextEntity } from '../../core/entities.ts';
import { bulgeToArc, insertMatrix, len, polar, sweepAngle, type Vec2 } from '../../core/geometry.ts';
import { hatchSegments } from '../../core/hatch.ts';
import { entitiesBBox } from '../../core/prims.ts';
import { textRuns } from '../../core/textlayout.ts';
import { transformEntity } from '../../core/transform.ts';
import { encodeShiftJis } from '../encoding.ts';
import { $t } from '../../i18n/index.ts';
import { fmtReal, IGES_COLORS, IGES_UNITS } from './common.ts';

export interface IgesWriteResult {
  bytes: Uint8Array;
  warnings: string[];
}

interface Inherit {
  layer: string;
  color: number;
  trueColor?: number;
  lineType: string;
  lineWeight?: number;
}

interface Attr {
  level: number;
  color: number;
  font: number;
  weight: number;
}

interface Item {
  type: number;
  form: number;
  params: string[];
  attr: Attr;
  matrix: number;
  /** 状態の番号（8 桁: 見えるか・従属・使い道・階層） */
  status: string;
}

/** 線の太さの段階の数と、いちばん太い線（mm） */
const GRADATIONS = 100;
const MAX_WIDTH_MM = 2;

const r = fmtReal;
const i = (v: number): string => String(Math.round(v));
/** 文字列（ホレリス）。中身はバイトを 1 文字ずつにした文字列 */
const h = (bytes: Uint8Array): string => `${bytes.length}H${String.fromCharCode(...bytes)}`;
const hs = (s: string): string => h(encodeShiftJis(s));

/** 図面の単位（$INSUNITS）→ IGES の単位の番号 */
function unitFlagOf(ins: number): number {
  for (const [k, u] of Object.entries(IGES_UNITS)) if (u.ins === ins) return Number(k);
  return 2;
}

class IgesWriter {
  private items: Item[] = [];
  private levels = new Map<string, number>();
  private colorDefs = new Map<number, number>();
  private flipMatrix = 0;
  private count = { paper: 0, blocks: 0, fills: 0, hatchLines: 0 };
  readonly warnings: string[] = [];
  private doc: CadDocument;
  private unitFlag: number;

  constructor(doc: CadDocument) {
    this.doc = doc;
    this.unitFlag = unitFlagOf(doc.header.insUnits);
  }

  write(fileName: string): Uint8Array {
    const ents = this.doc.entities.filter((e) => !e.paperSpace && e.type !== 'viewport');
    this.count.paper = this.doc.entities.length - ents.length;
    this.assignLevels();
    // レベルの名前（406 の 3 番）
    for (const [name, lv] of this.levels) {
      if (lv > 0 && name !== String(lv)) this.add(406, 3, ['2', '0', hs(name)], { level: lv, color: 0, font: 0, weight: 0 }, 0, '00000100');
    }
    const before = this.items.length;
    for (const e of ents) this.emit(e, undefined, 0);
    if (this.items.length === before) throw new Error($t`IGES に書く図形がありません`);

    const out = this.assemble(fileName, ents);
    const c = this.count;
    const unit = IGES_UNITS[this.unitFlag].name;
    this.warnings.unshift($t`単位は ${unit}（IGES の単位の番号 ${this.unitFlag}）で書きました`);
    const named = [...this.levels.entries()].filter(([name, n]) => name !== String(n));
    if (named.length) {
      const list = named.map(([name, n]) => `${name} → ${n}`);
      this.warnings.push($t`レイヤーをレベルにしました（${list.slice(0, 8).join('、')}${list.length > 8 ? $t` ほか ${list.length - 8} 個` : ''}）`);
    }
    if (c.paper) this.warnings.push($t`レイアウト（ペーパー空間）の図形 ${c.paper} 個は書いていません（モデル空間だけを書きます）`);
    if (c.blocks) this.warnings.push($t`ブロック参照・寸法 ${c.blocks} 個は、中の図形に分けて書きました`);
    if (c.fills) this.warnings.push($t`塗りつぶし ${c.fills} 個は、輪郭の線にしました（IGES の 2D には塗りつぶしがありません）`);
    if (c.hatchLines) this.warnings.push($t`模様のハッチング ${c.hatchLines} 個は、線に分けて書きました`);
    return out;
  }

  // ------------------------------------------------------------ レベル・色・線種

  private assignLevels(): void {
    const used = new Set<number>();
    const rest: string[] = [];
    for (const L of this.doc.layers.values()) {
      const n = /^\d{1,9}$/.test(L.name) ? Number(L.name) : NaN;
      if (Number.isInteger(n) && !used.has(n)) {
        used.add(n);
        this.levels.set(L.name, n);
      } else rest.push(L.name);
    }
    let next = 1;
    for (const name of rest) {
      while (used.has(next)) next++;
      used.add(next);
      this.levels.set(name, next);
    }
  }

  private levelOf(layer: string): number {
    let n = this.levels.get(layer);
    if (n === undefined) {
      n = Math.max(0, ...this.levels.values()) + 1;
      this.levels.set(layer, n);
    }
    return n;
  }

  private colorOf(rgb: number): number {
    for (const [k, v] of Object.entries(IGES_COLORS)) if (v === rgb) return Number(k);
    let de = this.colorDefs.get(rgb);
    if (de === undefined) {
      const pc = (v: number): string => r(Math.round((v / 255) * 100 * 1000) / 1000);
      de = this.add(314, 0, [pc((rgb >> 16) & 255), pc((rgb >> 8) & 255), pc(rgb & 255)], { level: 0, color: 0, font: 0, weight: 0 }, 0, '00000200');
      this.colorDefs.set(rgb, de);
    }
    return -de;
  }

  private fontOf(name: string): number {
    const m = /^IGES_(DASHED|PHANTOM|CENTER|DOTTED)$/i.exec(name);
    if (m) return { DASHED: 2, PHANTOM: 3, CENTER: 4, DOTTED: 5 }[m[1].toUpperCase() as 'DASHED'];
    const pat = this.doc.lineTypes.get(key(name))?.pattern ?? [];
    if (pat.length < 2 || !pat.some((v) => v < 0)) return 1;
    const dashes = pat.filter((v) => v > 0).length;
    const dots = pat.filter((v) => v === 0).length;
    if (!dashes) return 5;
    if (dots >= 2) return 3;
    if (dots === 1) return 4;
    return 2;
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
        const [cr, cg, cb] = aciToRgb(aci);
        rgb = (cr << 16) | (cg << 8) | cb;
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

  private attr(e: EntityBase, parent?: Inherit): Attr {
    const rs = this.resolve(e, parent);
    const mm = rs.lineWeight !== undefined && rs.lineWeight > 0 ? rs.lineWeight / 100 : 0;
    return {
      level: this.levelOf(rs.layer),
      color: this.colorOf(rs.rgb),
      font: this.fontOf(rs.lineType),
      weight: mm > 0 ? Math.max(1, Math.min(GRADATIONS, Math.round((mm / MAX_WIDTH_MM) * GRADATIONS))) : 0,
    };
  }

  private inherit(e: EntityBase, parent?: Inherit): Inherit {
    const rs = this.resolve(e, parent);
    return { layer: rs.layer, color: 7, trueColor: rs.rgb, lineType: rs.lineType, lineWeight: rs.lineWeight };
  }

  // ------------------------------------------------------------ 図形

  /** 図形を足して、目録の番号（DE）を返す */
  private add(type: number, form: number, params: string[], attr: Attr, matrix = 0, status = '00000000'): number {
    this.items.push({ type, form, params, attr, matrix, status });
    return this.items.length * 2 - 1;
  }

  private line(a: Attr, p: Vec2, q: Vec2, status?: string): number {
    return this.add(110, 0, [r(p.x), r(p.y), '0.', r(q.x), r(q.y), '0.'], a, 0, status);
  }

  /** 円弧（反時計回りに a0 → a1。cw なら時計回り） */
  private arc(a: Attr, c: Vec2, rad: number, a0: number, a1: number, full: boolean, cw = false, status?: string): number {
    const s = full ? { x: c.x + rad, y: c.y } : polar(c, rad, a0);
    const e = full ? s : polar(c, rad, a1);
    if (!cw) return this.add(100, 0, ['0.', r(c.x), r(c.y), r(s.x), r(s.y), r(e.x), r(e.y)], a, 0, status);
    // 時計回り: y を逆にした所に反時計回りの円弧を書き、x 軸のまわりに裏返す行列を掛ける
    if (!this.flipMatrix) this.flipMatrix = this.add(124, 0, ['1.', '0.', '0.', '0.', '0.', '-1.', '0.', '0.', '0.', '0.', '-1.', '0.'], { level: 0, color: 0, font: 0, weight: 0 }, 0, '00000000');
    return this.add(100, 0, ['0.', r(c.x), r(-c.y), r(s.x), r(-s.y), r(e.x), r(-e.y)], a, this.flipMatrix, status);
  }

  private polyline(a: Attr, pts: Vec2[], closed: boolean): void {
    const v = closed && pts.length > 2 ? [...pts, pts[0]] : pts;
    if (v.length < 2) return;
    if (v.length === 2) {
      this.line(a, v[0], v[1]);
      return;
    }
    const ps = ['1', i(v.length), '0.'];
    for (const p of v) ps.push(r(p.x), r(p.y));
    this.add(106, closed ? 63 : 11, ps, a);
  }

  private emit(e: Entity, parent: Inherit | undefined, depth: number): void {
    switch (e.type) {
      case 'line':
        this.line(this.attr(e, parent), e.p1, e.p2);
        break;
      case 'point':
        this.add(116, 0, [r(e.p.x), r(e.p.y), '0.', '0'], this.attr(e, parent));
        break;
      case 'circle':
        this.arc(this.attr(e, parent), e.c, e.r, 0, 0, true);
        break;
      case 'arc':
        this.arc(this.attr(e, parent), e.c, e.r, e.a0, e.a1, false);
        break;
      case 'ellipse': {
        const at = this.attr(e, parent);
        const A = len(e.major);
        const B = A * e.ratio;
        if (!(A > 0) || !(B > 0)) break;
        const ang = Math.atan2(e.major.y, e.major.x);
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const m = this.add(124, 0, [r(c), r(-s), '0.', r(e.c.x), r(s), r(c), '0.', r(e.c.y), '0.', '0.', '1.', '0.'], { ...at, font: 0, weight: 0 });
        const sw = sweepAngle(e.t0, e.t1);
        const full = Math.abs(sw - 2 * Math.PI) < 1e-9 || Math.abs(e.t1 - e.t0) < 1e-12;
        const p0 = full ? { x: A, y: 0 } : { x: A * Math.cos(e.t0), y: B * Math.sin(e.t0) };
        const p1 = full ? p0 : { x: A * Math.cos(e.t1), y: B * Math.sin(e.t1) };
        this.add(104, 1, [r(B * B), '0.', r(A * A), '0.', '0.', r(-A * A * B * B), '0.', r(p0.x), r(p0.y), r(p1.x), r(p1.y)], at, m);
        break;
      }
      case 'polyline': {
        const at = this.attr(e, parent);
        const v = e.vertices;
        if (v.length === 1) {
          this.add(116, 0, [r(v[0].x), r(v[0].y), '0.', '0'], at);
          break;
        }
        if (!v.some((q) => Math.abs(q.bulge) > 1e-12)) {
          this.polyline(
            at,
            v.map((q) => ({ x: q.x, y: q.y })),
            e.closed,
          );
          break;
        }
        // 円弧を含む: 線と円弧をつないだ複合曲線
        const parts: number[] = [];
        const n = e.closed ? v.length : v.length - 1;
        for (let k = 0; k < n; k++) {
          const a = v[k];
          const b = v[(k + 1) % v.length];
          if (Math.abs(a.bulge) < 1e-12) {
            if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-12) parts.push(this.line(at, a, b, '00010000'));
            continue;
          }
          const { arc } = bulgeToArc(a, b, a.bulge);
          // a から b へ（ふくらみが負なら時計回り）
          const angA = Math.atan2(a.y - arc.c.y, a.x - arc.c.x);
          const angB = Math.atan2(b.y - arc.c.y, b.x - arc.c.x);
          parts.push(this.arc(at, arc.c, arc.r, angA, angB, false, a.bulge < 0, '00010000'));
        }
        if (parts.length) this.add(102, 0, [i(parts.length), ...parts.map(i)], at);
        break;
      }
      case 'spline': {
        const at = this.attr(e, parent);
        const n = e.controlPoints.length;
        const M = e.degree;
        if (n > M && M >= 1 && e.knots.length === n + M + 1) {
          const w = e.weights.length === n ? e.weights : e.controlPoints.map(() => 1);
          const rational = w.some((x) => Math.abs(x - 1) > 1e-12);
          const ps = [i(n - 1), i(M), '1', '0', rational ? '0' : '1', '0'];
          ps.push(...e.knots.map(r), ...w.map(r));
          for (const p of e.controlPoints) ps.push(r(p.x), r(p.y), '0.');
          ps.push(r(e.knots[M]), r(e.knots[n]), '0.', '0.', '1.');
          this.add(126, 0, ps, at);
        } else {
          const pts = splinePoints(e);
          this.polyline(at, pts, e.closed && pts.length > 2);
        }
        break;
      }
      case 'text':
      case 'mtext':
        if (e.type === 'text' && e.invisible) break;
        this.texts(e, parent);
        break;
      case 'solid': {
        const at = this.attr(e, parent);
        const q = e.pts;
        const loop = q.length >= 4 && (q[2].x !== q[3].x || q[2].y !== q[3].y) ? [q[0], q[1], q[3], q[2]] : [q[0], q[1], q[2]];
        this.count.fills++;
        this.polyline({ ...at, font: 1 }, loop, true);
        break;
      }
      case 'hatch': {
        const at = { ...this.attr(e, parent), font: 1 };
        if (e.solid) {
          this.count.fills++;
          for (const loop of e.loops) this.polyline(at, loop, true);
        } else {
          const segs = hatchSegments(e.loops, e.patternLines);
          if (!segs) break;
          this.count.hatchLines++;
          for (const [a, b] of segs) this.line(at, a, b);
        }
        break;
      }
      case 'insert': {
        const blk = this.doc.getBlock(e.block);
        const inh = this.inherit(e, parent);
        if (blk && depth < 32 && !(blk.flags & 4)) {
          this.count.blocks++;
          for (let row = 0; row < Math.max(1, e.rows); row++)
            for (let col = 0; col < Math.max(1, e.cols); col++) {
              const m = insertMatrix(e.p, e.sx, e.sy, e.rotation, blk.base, col * e.colSpacing, row * e.rowSpacing);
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

  private texts(e: TextEntity | MTextEntity, parent?: Inherit): void {
    const at = { ...this.attr(e, parent), font: 1 };
    for (const run of textRuns(e)) {
      const value = run.value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/[Ø⌀∅]/g, 'φ');
      if (!value.trim()) continue;
      let ht = run.h;
      const cells = [...value].reduce((a, ch) => a + (ch.codePointAt(0)! < 0x1100 || /[\uff61-\uff9f]/.test(ch) ? 1 : 2), 0);
      let w = (cells * ht * run.wf) / 2;
      if (run.fitWidth !== undefined) {
        w = run.fitWidth;
        if (run.fitMode === 'aligned') ht = (2 * w) / (cells || 1);
      }
      // 基準点を左下（ベースライン）に直す
      const c = Math.cos(run.rot);
      const s = Math.sin(run.rot);
      const dx = run.fitWidth === undefined ? (run.align === 'center' ? -w / 2 : run.align === 'right' ? -w : 0) : 0;
      const dy = run.baseline === 'middle' ? -ht / 2 : run.baseline === 'top' ? -ht : 0;
      const p = { x: run.p.x + dx * c - dy * s, y: run.p.y + dx * s + dy * c };
      const bytes = encodeShiftJis(value);
      this.add(
        212,
        0,
        ['1', i(bytes.length), r(w), r(ht), '1', r(Math.PI / 2 - (run.oblique || 0)), r(run.rot), '0', '0', r(p.x), r(p.y), '0.', h(bytes)],
        at,
      );
    }
  }

  // ------------------------------------------------------------ ファイルの組み立て

  private assemble(fileName: string, ents: Entity[]): Uint8Array {
    const seq = (n: number): string => String(n).padStart(7, '0');
    const lines: string[] = [];
    // S
    const sLines = ['IGES file written by originalCAD (2D)'];
    sLines.forEach((t, k) => lines.push(t.padEnd(72) + 'S' + seq(k + 1)));
    // G
    const b = entitiesBBox(ents, this.doc);
    const maxCoord = boxValid(b) ? Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY), 1) : 1;
    const now = new Date();
    const p2 = (v: number): string => String(v).padStart(2, '0');
    const date = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}.${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
    const unit = IGES_UNITS[this.unitFlag];
    const ascii = (s: string): string => hs(s);
    const g = [
      '1H,',
      '1H;',
      ascii('originalCAD'),
      ascii(fileName),
      ascii('originalCAD'),
      ascii('originalCAD IGES writer'),
      '32',
      '38',
      '6',
      '308',
      '15',
      ascii('originalCAD'),
      '1.',
      i(this.unitFlag),
      ascii(unit.name),
      i(GRADATIONS),
      r(MAX_WIDTH_MM / unit.mm),
      ascii(date),
      r(0.001 / unit.mm),
      r(maxCoord),
      '',
      '',
      '11',
      '0',
      ascii(date),
    ];
    const gLines = this.chunk(g, 72);
    gLines.forEach((t, k) => lines.push(t.padEnd(72) + 'G' + seq(k + 1)));
    // P（先に作って、目録に行番号を書く）
    const pLines: string[] = [];
    const pInfo: { start: number; count: number }[] = [];
    this.items.forEach((it, k) => {
      const de = k * 2 + 1;
      const chunks = this.chunk([i(it.type), ...it.params], 64);
      pInfo.push({ start: pLines.length + 1, count: chunks.length });
      for (const ch of chunks) pLines.push(ch.padEnd(64) + String(de).padStart(8) + 'P' + seq(pLines.length + 1));
    });
    // D
    const fld = (v: string | number): string => String(v).padStart(8);
    this.items.forEach((it, k) => {
      const de = k * 2 + 1;
      const a = it.attr;
      lines.push([it.type, pInfo[k].start, 0, a.font, a.level, 0, it.matrix, 0].map(fld).join('') + it.status.padStart(8, '0') + 'D' + seq(de));
      lines.push([it.type, a.weight, a.color, pInfo[k].count, it.form, '', '', '', 0].map(fld).join('') + 'D' + seq(de + 1));
    });
    lines.push(...pLines);
    // T
    lines.push(`S${seq(sLines.length)}G${seq(gLines.length)}D${seq(this.items.length * 2)}P${seq(pLines.length)}`.padEnd(72) + 'T' + seq(1));
    const text = lines.join('\r\n') + '\r\n';
    return Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
  }

  /** 値を区切り（,）と終わりの印（;）でつないで、width 文字ずつの行に分ける（値は行をまたがない。長い文字列だけ分ける） */
  private chunk(tokens: string[], width: number): string[] {
    const out: string[] = [];
    let cur = '';
    tokens.forEach((t, k) => {
      let piece = t + (k === tokens.length - 1 ? ';' : ',');
      if (cur.length + piece.length <= width) {
        cur += piece;
        return;
      }
      if (piece.length <= width) {
        out.push(cur);
        cur = piece;
        return;
      }
      // 長い文字列: 行の残りを埋めて続ける
      while (piece.length) {
        const room = width - cur.length;
        cur += piece.slice(0, room);
        piece = piece.slice(room);
        if (piece.length) {
          out.push(cur);
          cur = '';
        }
      }
    });
    if (cur) out.push(cur);
    return out;
  }
}

/** 図面を IGES（Ver.5.3・2D）にする */
export function writeIges(doc: CadDocument): IgesWriteResult {
  const w = new IgesWriter(doc);
  const name = (doc.fileName || 'drawing').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '') + '.igs';
  const bytes = w.write(name);
  return { bytes, warnings: w.warnings };
}
