/**
 * 0.14.0 で足した編集の計算（画面に関係しない部分）。
 * 部分削除・ストレッチ・結合・長さ変更・等分割・計測・ドーナツ・重複の削除。
 */
import { boxContains, type BBox } from './bbox.ts';
import type { CadDocument } from './document.ts';
import { rebuildDimension, inferDimStyle, type DimStyle } from './dimension.ts';
import { baseOf } from './edit.ts';
import { ellipsePoints, splinePoints } from './curves.ts';
import type { ArcEntity, Entity, LineEntity, PolyVertex, PolylineEntity } from './entities.ts';
import { entityInRect } from './pick.ts';
import {
  add,
  angleOf,
  cross,
  dist,
  dot,
  len,
  mul,
  normAngle,
  perp,
  polar,
  sub,
  sweepAngle,
  TAU,
  translate,
  type Vec2,
} from './geometry.ts';
import { transformEntity } from './transform.ts';
import { $t } from '../i18n/index.ts';

const TOL = 1e-9;

// ===========================================================================
// 道のり（線・円弧・円・ポリラインを、始点からの長さで扱う）
// ===========================================================================

/** 道のりの一区間。円弧は中心 c・半径 r・始めの角度 a0・回る角度 sw（正 = 反時計回り） */
export type Piece = { k: 'seg'; a: Vec2; b: Vec2; L: number } | { k: 'arc'; c: Vec2; r: number; a0: number; sw: number; L: number };

export interface Path {
  pieces: Piece[];
  closed: boolean;
  length: number;
}

/** ふくらみ（bulge）付きの区間を円弧の区間に */
function bulgePiece(p1: Vec2, p2: Vec2, bulge: number): Piece {
  const sw = 4 * Math.atan(bulge);
  const u = sub(p2, p1);
  const L = len(u);
  const h = L / (2 * Math.tan(sw / 2));
  const c = add(mul(add(p1, p2), 0.5), mul(perp(u), h / L));
  const r = Math.abs(L / (2 * Math.sin(sw / 2)));
  return { k: 'arc', c, r, a0: angleOf(c, p1), sw, L: r * Math.abs(sw) };
}

const segPiece = (a: Vec2, b: Vec2): Piece => ({ k: 'seg', a, b, L: dist(a, b) });

/** 折れ線の点列を道のりに */
function pointsPath(pts: Vec2[], closed: boolean): Path {
  const pieces: Piece[] = [];
  for (let i = 0; i + 1 < pts.length; i++) if (dist(pts[i], pts[i + 1]) > TOL) pieces.push(segPiece(pts[i], pts[i + 1]));
  if (closed && pts.length > 2 && dist(pts[pts.length - 1], pts[0]) > TOL) pieces.push(segPiece(pts[pts.length - 1], pts[0]));
  return { pieces, closed, length: pieces.reduce((s, p) => s + p.L, 0) };
}

/** 図形の道のり。長さを測れない図形は null。approx=true なら楕円・スプラインを折れ線で近似する */
export function pathOf(e: Entity, approx = false): Path | null {
  let pieces: Piece[];
  let closed = false;
  switch (e.type) {
    case 'line':
      pieces = [segPiece(e.p1, e.p2)];
      break;
    case 'arc': {
      const sw = sweepAngle(e.a0, e.a1);
      pieces = [{ k: 'arc', c: e.c, r: e.r, a0: e.a0, sw, L: e.r * sw }];
      break;
    }
    case 'circle':
      pieces = [{ k: 'arc', c: e.c, r: e.r, a0: 0, sw: TAU, L: e.r * TAU }];
      closed = true;
      break;
    case 'polyline': {
      const v = e.vertices;
      pieces = [];
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (dist(a, b) < 1e-12) continue;
        pieces.push(Math.abs(a.bulge) < 1e-12 ? segPiece(a, b) : bulgePiece(a, b, a.bulge));
      }
      closed = e.closed;
      break;
    }
    case 'ellipse':
      if (!approx) return null;
      return pointsPath(ellipsePoints(e, 360), Math.abs(sweepAngle(e.t0, e.t1) - TAU) < 1e-9 || Math.abs(e.t1 - e.t0) < 1e-12);
    case 'spline':
      if (!approx) return null;
      return pointsPath(splinePoints(e), e.closed);
    default:
      return null;
  }
  if (!pieces.length) return null;
  return { pieces, closed, length: pieces.reduce((s, p) => s + p.L, 0) };
}

function piecePoint(p: Piece, t: number): Vec2 {
  if (p.k === 'seg') return p.L < TOL ? p.a : add(p.a, mul(sub(p.b, p.a), t / p.L));
  return polar(p.c, p.r, p.a0 + Math.sign(p.sw) * (t / p.r));
}

/** 進む向き（ラジアン） */
function pieceDir(p: Piece, t: number): number {
  if (p.k === 'seg') return angleOf(p.a, p.b);
  const a = p.a0 + Math.sign(p.sw) * (t / p.r);
  return a + (p.sw > 0 ? Math.PI / 2 : -Math.PI / 2);
}

function locate(path: Path, s: number): { p: Piece; t: number } {
  let rest = Math.max(0, Math.min(path.length, s));
  for (const p of path.pieces) {
    if (rest <= p.L + 1e-12) return { p, t: Math.min(rest, p.L) };
    rest -= p.L;
  }
  const last = path.pieces[path.pieces.length - 1];
  return { p: last, t: last.L };
}

/** 始点から長さ s の位置と、そこでの向き */
export function pointAtLength(path: Path, s: number): { p: Vec2; ang: number } {
  const { p, t } = locate(path, s);
  return { p: piecePoint(p, t), ang: pieceDir(p, t) };
}

/** 点 q にいちばん近い位置の、始点からの長さ */
export function lengthAt(path: Path, q: Vec2): number {
  let best = Infinity;
  let bestS = 0;
  let acc = 0;
  for (const p of path.pieces) {
    let t: number;
    if (p.k === 'seg') {
      const d = sub(p.b, p.a);
      const dd = dot(d, d);
      t = dd < TOL ? 0 : Math.max(0, Math.min(1, dot(sub(q, p.a), d) / dd)) * p.L;
    } else {
      const a = angleOf(p.c, q);
      const rel = p.sw > 0 ? normAngle(a - p.a0) : normAngle(p.a0 - a);
      const S = Math.abs(p.sw);
      if (rel <= S) t = rel * p.r;
      else t = rel - S < TAU - rel ? p.L : 0; // 円弧の外なら近い方の端
    }
    const d = dist(piecePoint(p, t), q);
    if (d < best - 1e-12) {
      best = d;
      bestS = acc + t;
    }
    acc += p.L;
  }
  return bestS;
}

/** 区間の一部（長さ t0〜t1）を、ポリラインの頂点（最後の点は含まない）にする */
function pieceVerts(p: Piece, t0: number, t1: number): PolyVertex {
  const a = piecePoint(p, t0);
  if (p.k === 'seg') return { x: a.x, y: a.y, bulge: 0 };
  const sw = Math.sign(p.sw) * ((t1 - t0) / p.r);
  return { x: a.x, y: a.y, bulge: Math.tan(sw / 4) };
}

/** 道のりの長さ s0〜s1 の部分を頂点列に（閉じた道のりで s0 > s1 なら終点をまたぐ） */
export function subVerts(path: Path, s0: number, s1: number): PolyVertex[] {
  if (path.closed && s0 > s1) {
    const a = subVerts(path, s0, path.length);
    const b = subVerts(path, 0, s1);
    return [...a.slice(0, -1), ...b];
  }
  const out: PolyVertex[] = [];
  let acc = 0;
  for (const p of path.pieces) {
    const lo = Math.max(s0, acc);
    const hi = Math.min(s1, acc + p.L);
    if (hi - lo > 1e-12) out.push(pieceVerts(p, lo - acc, hi - acc));
    acc += p.L;
  }
  const end = pointAtLength(path, s1).p;
  out.push({ x: end.x, y: end.y, bulge: 0 });
  return out;
}

/** 頂点列を元の図形と同じ種類の図形に（線 → 線、円弧・円 → 円弧、ポリライン → ポリライン） */
export function shapeFrom(e: Entity, v: PolyVertex[], id?: number): Entity | null {
  if (v.length < 2) return null;
  const base = { ...baseOf(e), ...(id !== undefined ? { id } : {}) };
  if (e.type === 'line') return { ...base, type: 'line', p1: { x: v[0].x, y: v[0].y }, p2: { x: v[1].x, y: v[1].y } };
  if (e.type === 'arc' || e.type === 'circle') {
    const c = e.c;
    let a0 = angleOf(c, v[0]);
    let a1 = angleOf(c, v[v.length - 1]);
    const total = v.slice(0, -1).reduce((s, x) => s + 4 * Math.atan(x.bulge), 0);
    if (Math.abs(total) < 1e-9) return null;
    if (total < 0) [a0, a1] = [a1, a0];
    return { ...base, type: 'arc', c, r: e.r, a0, a1 };
  }
  if (e.type === 'polyline') return { ...base, type: 'polyline', vertices: v, closed: false, width: e.width };
  return null;
}

// ===========================================================================
// 部分削除（BREAK）
// ===========================================================================

/**
 * 2 点の間を消す。p1 == p2 なら、その点で 2 つに分ける（円は分けられない）。
 * 円は p1 から p2 へ反時計回りの部分を消す（AutoCAD と同じ）。結果は残る図形（1 つ目は元の ID）
 */
export function breakEntity(e: Entity, p1: Vec2, p2: Vec2): Entity[] | string {
  if (e.type !== 'line' && e.type !== 'arc' && e.type !== 'circle' && e.type !== 'polyline')
    return $t`部分削除できるのは線・円弧・円・ポリラインです`;
  const path = pathOf(e)!;
  let s1 = lengthAt(path, p1);
  let s2 = lengthAt(path, p2);
  const L = path.length;
  if (path.closed) {
    if (Math.abs(s1 - s2) < 1e-9 || Math.abs(Math.abs(s1 - s2) - L) < 1e-9)
      return e.type === 'circle' ? $t`円は 1 点では分けられません。2 点を指定してください` : $t`閉じた図形は 1 点では分けられません。2 点を指定してください`;
    // 消す部分は s1 → s2（進む向き）。残りは s2 → s1
    const v = subVerts(path, s2, s1);
    const r = shapeFrom(e, v, e.id);
    return r ? [r] : $t`部分削除できませんでした`;
  }
  if (s1 > s2) [s1, s2] = [s2, s1];
  const out: Entity[] = [];
  if (s1 > 1e-9) {
    const r = shapeFrom(e, subVerts(path, 0, s1), e.id);
    if (r) out.push(r);
  }
  if (s2 < L - 1e-9) {
    const r = shapeFrom(e, subVerts(path, s2, L), out.length ? undefined : e.id);
    if (r) out.push(r);
  }
  if (Math.abs(s2 - s1) < 1e-9 && out.length < 2) return $t`端では分けられません`;
  return out;
}

// ===========================================================================
// 長さ変更（LENGTHEN）
// ===========================================================================

export type LengthenMode = { k: 'delta'; v: number } | { k: 'total'; v: number } | { k: 'percent'; v: number };

/** 線・円弧の、pick に近い方の端を伸ばす（縮める） */
export function lengthenEntity(e: Entity, pick: Vec2, mode: LengthenMode): Entity | string {
  if (e.type !== 'line' && e.type !== 'arc') return $t`長さを変えられるのは線・円弧です`;
  const path = pathOf(e)!;
  const L = path.length;
  const newL = mode.k === 'delta' ? L + mode.v : mode.k === 'total' ? mode.v : (L * mode.v) / 100;
  if (!(newL > 1e-9)) return $t`長さが 0 以下になります`;
  const d = newL - L;
  if (e.type === 'line') {
    const u = mul(sub(e.p2, e.p1), 1 / L);
    if (dist(pick, e.p2) <= dist(pick, e.p1)) return { ...e, p2: add(e.p2, mul(u, d)) };
    return { ...e, p1: sub(e.p1, mul(u, d)) };
  }
  const da = d / e.r;
  if (newL / e.r >= TAU - 1e-9) return $t`円弧が一周を超えます`;
  if (dist(pick, polar(e.c, e.r, e.a1)) <= dist(pick, polar(e.c, e.r, e.a0))) return { ...e, a1: e.a1 + da };
  return { ...e, a0: e.a0 - da };
}

// ===========================================================================
// 等分割（DIVIDE）・計測（MEASURE）
// ===========================================================================

export interface PathMark {
  p: Vec2;
  /** その位置での進む向き（ブロックを向きに合わせるとき用） */
  ang: number;
}

/** n 等分する点（両端は含まない。閉じた図形は始点を含めて n 個） */
export function dividePoints(path: Path, n: number): PathMark[] {
  const out: PathMark[] = [];
  const count = path.closed ? n : n - 1;
  for (let i = path.closed ? 0 : 1; out.length < count; i++) out.push(pointAtLength(path, (path.length * i) / n));
  return out;
}

/** fromEnd=true なら終点の側から、step ごとの点（始めの端は含まない） */
export function measurePoints(path: Path, step: number, fromEnd: boolean): PathMark[] {
  const out: PathMark[] = [];
  if (!(step > 0)) return out;
  for (let s = step; s < path.length - 1e-9; s += step) {
    const m = pointAtLength(path, fromEnd ? path.length - s : s);
    out.push(fromEnd ? { p: m.p, ang: m.ang + Math.PI } : m);
    if (out.length > 100000) break;
  }
  return out;
}

// ===========================================================================
// ドーナツ（DONUT）
// ===========================================================================

/** 内径・外径の輪（幅のある閉じたポリライン）。内径 0 なら塗りつぶした円 */
export function donutVertices(c: Vec2, inner: number, outer: number): { vertices: PolyVertex[]; width: number } {
  const rm = (inner + outer) / 4;
  const width = (outer - inner) / 2;
  return {
    vertices: [
      { x: c.x - rm, y: c.y, bulge: 1 },
      { x: c.x + rm, y: c.y, bulge: 1 },
    ],
    width,
  };
}

// ===========================================================================
// ストレッチ（STRETCH）
// ===========================================================================

/**
 * 交差窓 box にかかる図形を、窓の中の点だけ (dx, dy) 動かす。
 * 窓に全部入った図形はそのまま移動。線・ポリライン・ソリッドは中の頂点だけ、
 * 円・文字・ブロック参照・点は基点が中にあれば移動。寸法は中の定義点を動かして作り直す。
 * 結果は [元, 新しい] の組
 */
export function stretchEntities(list: Iterable<Entity>, box: BBox, d: Vec2, doc: CadDocument, dimStyle: DimStyle): [Entity, Entity][] {
  const m = translate(d.x, d.y);
  const inside = (p: Vec2): boolean => boxContains(box, p);
  const mv = (p: Vec2): Vec2 => (inside(p) ? add(p, d) : p);
  const out: [Entity, Entity][] = [];
  for (const e of list) {
    if (!entityInRect(e, box, true, doc)) continue;
    if (entityInRect(e, box, false, doc)) {
      out.push([e, transformEntity(e, m)]);
      continue;
    }
    let r: Entity | null = null;
    switch (e.type) {
      case 'line':
        if (inside(e.p1) || inside(e.p2)) r = { ...e, p1: mv(e.p1), p2: mv(e.p2) };
        break;
      case 'polyline':
        if (e.vertices.some(inside)) r = { ...e, vertices: e.vertices.map((v) => (inside(v) ? { ...v, x: v.x + d.x, y: v.y + d.y } : v)) };
        break;
      case 'solid':
        if (e.pts.some(inside)) r = { ...e, pts: e.pts.map(mv) };
        break;
      case 'circle':
      case 'ellipse':
        if (inside(e.c)) r = transformEntity(e, m);
        break;
      case 'text':
      case 'mtext':
      case 'insert':
      case 'point':
        if (inside(e.p)) r = transformEntity(e, m);
        break;
      case 'arc': {
        // 弦の高さを保って端を動かす（AutoCAD と同じ）
        const s = polar(e.c, e.r, e.a0);
        const t = polar(e.c, e.r, e.a1);
        if (!inside(s) && !inside(t)) break;
        const sw = sweepAngle(e.a0, e.a1);
        const s2 = mv(s);
        const t2 = mv(t);
        const ch = dist(s2, t2);
        if (ch < 1e-9) break;
        const pc = bulgePiece(s2, t2, Math.tan(sw / 4)) as Extract<Piece, { k: 'arc' }>;
        r = { ...e, c: pc.c, r: pc.r, a0: angleOf(pc.c, s2), a1: angleOf(pc.c, t2) };
        break;
      }
      case 'dimension': {
        const pts = [e.p13, e.p14, e.defPoint, e.textPoint];
        if (!pts.some(inside)) break;
        const st = inferDimStyle(doc, e, dimStyle);
        const moved = { ...e, p13: mv(e.p13), p14: mv(e.p14), p15: mv(e.p15) };
        const rb = rebuildDimension(doc, moved, st, mv(e.defPoint));
        if (typeof rb !== 'string') r = rb;
        break;
      }
    }
    if (r) out.push([e, r]);
  }
  return out;
}

// ===========================================================================
// 結合（JOIN）
// ===========================================================================

export interface JoinResult {
  remove: Entity[];
  add: Entity[];
  /** 結合しなかった図形の数 */
  skipped: number;
}

const JTOL = 1e-6;

/** 同じ直線の上にある線を 1 本に */
function joinCollinear(lines: LineEntity[]): LineEntity | null {
  const a = lines[0].p1;
  const u0 = sub(lines[0].p2, a);
  const L0 = len(u0);
  if (L0 < TOL) return null;
  const u = mul(u0, 1 / L0);
  let lo = Infinity;
  let hi = -Infinity;
  const scale = Math.max(1, ...lines.flatMap((l) => [Math.abs(l.p1.x), Math.abs(l.p1.y)]));
  for (const l of lines)
    for (const p of [l.p1, l.p2]) {
      if (Math.abs(cross(u, sub(p, a))) > JTOL * scale) return null;
      const t = dot(u, sub(p, a));
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
  return { ...lines[0], p1: add(a, mul(u, lo)), p2: add(a, mul(u, hi)) };
}

/** 同じ円の上にある円弧を 1 つに（いちばん大きいすき間を残す。すき間がなければ円） */
function joinConcentric(arcs: ArcEntity[]): Entity | null {
  const c = arcs[0].c;
  const r = arcs[0].r;
  if (arcs.some((x) => dist(x.c, c) > JTOL * Math.max(1, r) || Math.abs(x.r - r) > JTOL * Math.max(1, r))) return null;
  // 0〜2π の区間に並べて重なりをまとめる
  const iv: [number, number][] = [];
  for (const x of arcs) {
    const s = normAngle(x.a0);
    const sw = sweepAngle(x.a0, x.a1);
    if (s + sw <= TAU) iv.push([s, s + sw]);
    else iv.push([s, TAU], [0, s + sw - TAU]);
  }
  iv.sort((p, q) => p[0] - q[0]);
  const merged: [number, number][] = [];
  for (const x of iv) {
    const last = merged[merged.length - 1];
    if (last && x[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], x[1]);
    else merged.push([...x]);
  }
  // すき間（最後の区間の終わり → 最初の区間の始め も 1 つ）
  let best = -1;
  let gap: [number, number] | null = null;
  for (let i = 0; i < merged.length; i++) {
    const end = merged[i][1];
    const next = i + 1 < merged.length ? merged[i + 1][0] : merged[0][0] + TAU;
    if (next - end > best) {
      best = next - end;
      gap = [end, next];
    }
  }
  if (!gap || best < 1e-9) return { ...baseOf(arcs[0]), id: arcs[0].id, type: 'circle', c, r };
  return { ...arcs[0], a0: normAngle(gap[1]), a1: normAngle(gap[0]) };
}

type Chain = { verts: PolyVertex[]; src: Entity[] };

function chainOf(e: Entity): Chain | null {
  if (e.type === 'line') return { verts: [{ ...e.p1, bulge: 0 }, { ...e.p2, bulge: 0 }], src: [e] };
  if (e.type === 'arc') {
    const sw = sweepAngle(e.a0, e.a1);
    const s = polar(e.c, e.r, e.a0);
    const t = polar(e.c, e.r, e.a1);
    return { verts: [{ ...s, bulge: Math.tan(sw / 4) }, { ...t, bulge: 0 }], src: [e] };
  }
  if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) return { verts: e.vertices.map((v) => ({ ...v })), src: [e] };
  return null;
}

function reverseVerts(v: PolyVertex[]): PolyVertex[] {
  const n = v.length;
  return v.map((_, i) => {
    const o = v[n - 1 - i];
    return { x: o.x, y: o.y, bulge: i < n - 1 ? -v[n - 2 - i].bulge : 0 };
  });
}

/**
 * 図形をつなぐ。線だけで全部が同じ直線上なら 1 本の線、円弧だけで同じ円の上なら 1 つの円弧（円）。
 * それ以外は、端がつながる線・円弧・開いたポリラインをポリラインにする
 */
export function joinEntities(list: Entity[]): JoinResult | string {
  if (list.length < 2) return $t`2 つ以上の図形を選んでください`;
  if (list.every((e) => e.type === 'line')) {
    const r = joinCollinear(list as LineEntity[]);
    if (r) return { remove: list, add: [r], skipped: 0 };
  }
  if (list.every((e) => e.type === 'arc')) {
    const r = joinConcentric(list as ArcEntity[]);
    if (r) return { remove: list, add: [r], skipped: 0 };
  }
  const chains: Chain[] = [];
  let skipped = 0;
  for (const e of list) {
    const c = chainOf(e);
    if (c) chains.push(c);
    else skipped++;
  }
  const scale = Math.max(1, ...chains.flatMap((c) => c.verts.map((v) => Math.max(Math.abs(v.x), Math.abs(v.y)))));
  const tol = JTOL * scale;
  const near = (a: Vec2, b: Vec2): boolean => dist(a, b) <= tol;
  // つながるものを、つながらなくなるまでつなぐ
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < chains.length && !changed; i++)
      for (let j = i + 1; j < chains.length && !changed; j++) {
        const A = chains[i];
        const B = chains[j];
        const a0 = A.verts[0];
        const a1 = A.verts[A.verts.length - 1];
        const b0 = B.verts[0];
        const b1 = B.verts[B.verts.length - 1];
        let v: PolyVertex[] | null = null;
        if (near(a1, b0)) v = [...A.verts.slice(0, -1), ...B.verts];
        else if (near(a1, b1)) v = [...A.verts.slice(0, -1), ...reverseVerts(B.verts)];
        else if (near(a0, b1)) v = [...B.verts.slice(0, -1), ...A.verts];
        else if (near(a0, b0)) v = [...reverseVerts(B.verts).slice(0, -1), ...A.verts];
        if (v) {
          chains[i] = { verts: v, src: [...A.src, ...B.src] };
          chains.splice(j, 1);
          changed = true;
        }
      }
  }
  const remove: Entity[] = [];
  const added: Entity[] = [];
  for (const c of chains) {
    if (c.src.length < 2) {
      skipped++;
      continue;
    }
    let verts = c.verts;
    let closed = false;
    if (verts.length > 2 && near(verts[0], verts[verts.length - 1])) {
      verts = verts.slice(0, -1);
      closed = true;
    }
    const first = c.src[0];
    const width = first.type === 'polyline' ? first.width : 0;
    const pl: PolylineEntity = { ...baseOf(first), id: first.id, type: 'polyline', vertices: verts, closed, width };
    remove.push(...c.src);
    added.push(pl);
  }
  if (!added.length) return $t`つながる図形がありません（端どうしが重なっている線・円弧・ポリラインをつなぎます）`;
  return { remove, add: added, skipped };
}

// ===========================================================================
// 重複の削除（OVERKILL）
// ===========================================================================

const r6 = (v: number): string => (Math.round(v * 1e6) / 1e6).toFixed(6);
const pk = (p: Vec2): string => `${r6(p.x)},${r6(p.y)}`;

function propsKey(e: Entity): string {
  return [e.layer.toUpperCase(), e.color, e.trueColor ?? '', e.lineType.toUpperCase(), e.lineWeight ?? '', e.paperSpace ? e.layout ?? '' : ''].join('|');
}

function geomKey(e: Entity): string | null {
  switch (e.type) {
    case 'line': {
      const a = pk(e.p1);
      const b = pk(e.p2);
      return `L ${a < b ? a + ' ' + b : b + ' ' + a}`;
    }
    case 'circle':
      return `C ${pk(e.c)} ${r6(e.r)}`;
    case 'arc':
      return `A ${pk(e.c)} ${r6(e.r)} ${r6(normAngle(e.a0))} ${r6(normAngle(e.a1))}`;
    case 'point':
      return `P ${pk(e.p)}`;
    case 'text':
      return `T ${pk(e.p)} ${r6(e.height)} ${r6(e.rotation)} ${e.value}`;
    case 'mtext':
      return `M ${pk(e.p)} ${r6(e.height)} ${r6(e.rotation)} ${e.value}`;
    case 'insert':
      return `I ${e.block.toUpperCase()} ${pk(e.p)} ${r6(e.sx)} ${r6(e.sy)} ${r6(e.rotation)}`;
    case 'polyline':
      return `PL ${e.closed} ${r6(e.width)} ${e.vertices.map((v) => pk(v) + ':' + r6(v.bulge)).join(' ')}`;
    default:
      return null;
  }
}

/**
 * 重なった図形を整理する。まったく同じ図形は 1 つだけ残し、
 * 同じ直線の上で重なる・つながる線（同じレイヤー・色・線種）は 1 本にまとめる
 */
export function overkill(list: Entity[]): { remove: Entity[]; replace: [Entity, Entity][]; dup: number; merged: number } {
  const seen = new Set<string>();
  const remove: Entity[] = [];
  const rest: Entity[] = [];
  for (const e of list) {
    const g = geomKey(e);
    if (g === null) continue;
    const k = propsKey(e) + '#' + g;
    if (seen.has(k)) remove.push(e);
    else {
      seen.add(k);
      rest.push(e);
    }
  }
  const dup = remove.length;
  // 同じ直線の上の線をまとめる
  const groups = new Map<string, { l: LineEntity; t0: number; t1: number }[]>();
  for (const e of rest) {
    if (e.type !== 'line') continue;
    const d = sub(e.p2, e.p1);
    const L = len(d);
    if (L < TOL) continue;
    let u = mul(d, 1 / L);
    if (u.x < -1e-12 || (Math.abs(u.x) <= 1e-12 && u.y < 0)) u = mul(u, -1);
    const n = perp(u);
    const off = dot(n, e.p1);
    const k = `${propsKey(e)}#${r6(Math.atan2(u.y, u.x))}#${r6(off)}`;
    const t0 = dot(u, e.p1);
    const t1 = dot(u, e.p2);
    const arr = groups.get(k) ?? [];
    arr.push({ l: e, t0: Math.min(t0, t1), t1: Math.max(t0, t1) });
    groups.set(k, arr);
  }
  const replace: [Entity, Entity][] = [];
  let merged = 0;
  for (const arr of groups.values()) {
    if (arr.length < 2) continue;
    arr.sort((a, b) => a.t0 - b.t0);
    let cur = { ...arr[0], members: [arr[0].l] };
    const flush = (): void => {
      if (cur.members.length < 2) return;
      const l = cur.members[0];
      const d = sub(l.p2, l.p1);
      const u0 = mul(d, 1 / len(d));
      const u = u0.x < -1e-12 || (Math.abs(u0.x) <= 1e-12 && u0.y < 0) ? mul(u0, -1) : u0;
      const base = sub(l.p1, mul(u, dot(u, l.p1)));
      replace.push([l, { ...l, p1: add(base, mul(u, cur.t0)), p2: add(base, mul(u, cur.t1)) }]);
      remove.push(...cur.members.slice(1));
      merged += cur.members.length - 1;
    };
    for (const x of arr.slice(1)) {
      if (x.t0 <= cur.t1 + 1e-9) {
        cur.t1 = Math.max(cur.t1, x.t1);
        cur.members.push(x.l);
      } else {
        flush();
        cur = { ...x, members: [x.l] };
      }
    }
    flush();
  }
  return { remove, replace, dup, merged };
}
