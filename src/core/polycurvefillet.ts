/**
 * 円弧・円とポリライン、円弧の区間を含むポリラインのフィレット。
 *
 * 選んだポリラインの区間を線・円弧の図形として、arcfillet.ts の filletCurves で丸め方を決め、
 * 結果をポリラインの頂点に戻す。
 *
 * - 別の図形どうし（線・円弧・円・ポリラインの端の区間）→ 1 本のポリラインにつなぐ（円はそのまま残し、つなぐ円弧から先は円に任せる）
 * - 同じポリラインの隣り合う区間（どちらかが円弧）→ その角を丸める
 */
import { filletCurves, type FilletCurve } from './arcfillet.ts';
import { baseOf } from './edit.ts';
import type { ArcEntity, Entity, LineEntity, PolyVertex, PolylineEntity } from './entities.ts';
import { bulgeToArc, dist, dot, polar, sub, sweepAngle, type Vec2 } from './geometry.ts';
import type { CornerEdit } from './polyfillet.ts';
import { $t } from '../i18n/index.ts';

const near = (a: Vec2, b: Vec2): boolean => dist(a, b) <= 1e-7 * (1 + Math.abs(a.x) + Math.abs(a.y));

/** ポリラインの区間 i（頂点 i → i+1）を、線か円弧の図形にする（ID は新しいもの） */
export function segmentEntity(e: PolylineEntity, i: number): LineEntity | ArcEntity {
  const v = e.vertices;
  const a = v[i];
  const b = v[(i + 1) % v.length];
  if (Math.abs(a.bulge) < 1e-12) return { ...baseOf(e), type: 'line', p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } };
  const { arc } = bulgeToArc(a, b, a.bulge);
  return { ...baseOf(e), type: 'arc', c: arc.c, r: arc.r, a0: arc.a0, a1: arc.a1 };
}

interface Directed {
  start: Vec2;
  end: Vec2;
  bulge: number;
}

/** 線・円弧を、点 from から進む向きの区間にする。from が端でなければ null */
function directed(e: LineEntity | ArcEntity, from: Vec2): Directed | null {
  if (e.type === 'line') {
    if (near(e.p1, from)) return { start: e.p1, end: e.p2, bulge: 0 };
    if (near(e.p2, from)) return { start: e.p2, end: e.p1, bulge: 0 };
    return null;
  }
  const s = polar(e.c, e.r, e.a0);
  const t = polar(e.c, e.r, e.a1);
  const b = Math.tan(sweepAngle(e.a0, e.a1) / 4);
  if (near(s, from)) return { start: s, end: t, bulge: b };
  if (near(t, from)) return { start: t, end: s, bulge: -b };
  return null;
}

/** 区間 from → 元の区間の向き（to・bulge）と、同じ向きに進んでいるか */
function sameWay(d: Directed, to: Vec2, bulge: number): boolean {
  if (Math.abs(bulge) < 1e-12) return Math.abs(d.bulge) < 1e-12 && dot(sub(d.end, d.start), sub(to, d.start)) > 0;
  return Math.sign(d.bulge) === Math.sign(bulge);
}

/** filletCurves の結果から、図形 x の切った・延ばした形（消えたら 'gone'、変わらなければ x） */
function resultOf(edit: CornerEdit, x: Entity): Entity | 'gone' {
  if (edit.remove.includes(x)) return 'gone';
  return edit.replace.find(([o]) => o === x)?.[1] ?? x;
}

const vx = (p: Vec2, bulge: number): PolyVertex => ({ x: p.x, y: p.y, bulge });

function tidy(v: PolyVertex[], closed: boolean): PolyVertex[] {
  const out: PolyVertex[] = [];
  for (const w of v) {
    if (out.length && near(out[out.length - 1], w)) out[out.length - 1] = { ...w };
    else out.push({ ...w });
  }
  if (closed && out.length > 1 && near(out[out.length - 1], out[0])) out.pop();
  return out;
}

function reversed(v: PolyVertex[]): PolyVertex[] {
  const n = v.length;
  return v.map((_, j) => {
    const w = v[n - 1 - j];
    return { x: w.x, y: w.y, bulge: j < n - 1 ? -v[n - 2 - j].bulge : 0 };
  });
}

/** つなぐ円弧の、T1 から T2 へ進むふくらみ */
function arcBulge(arc: ArcEntity, T1: Vec2): number {
  const b = Math.tan(sweepAngle(arc.a0, arc.a1) / 4);
  return near(polar(arc.c, arc.r, arc.a0), T1) ? b : -b;
}

const TOO_BIG = (): string => $t`半径が大きすぎます（線が短すぎます）`;

/** 区間の番号 s のポリラインを、選んだ端の区間が最後になる頂点の並びにする（区間が 1 つなら null） */
function chainOf(e: PolylineEntity, s: number): PolyVertex[] | string | null {
  if (e.closed) return $t`閉じたポリラインは、ほかの図形とつなげません`;
  const nS = e.vertices.length - 1;
  if (nS < 1) return $t`長さのないポリラインです`;
  if (nS === 1) return null;
  if (s !== 0 && s !== nS - 1) return $t`ポリラインは端の区間を選んでください`;
  return s === 0 ? reversed(e.vertices) : e.vertices.map((w) => ({ ...w }));
}

interface Side {
  src: Entity;
  ent: FilletCurve;
  /** 選んだ端の区間が最後になる頂点の並び（区間が 2 つ以上のポリラインだけ） */
  chain: PolyVertex[] | null;
}

function sideOf(e: Entity, pick: Vec2, segIdx: (e: PolylineEntity, p: Vec2) => number): Side | string {
  if (e.type === 'polyline') {
    const s = segIdx(e, pick);
    const chain = chainOf(e, s);
    if (typeof chain === 'string') return chain;
    return { src: e, ent: segmentEntity(e, s), chain };
  }
  if (e.type === 'line' || e.type === 'arc' || e.type === 'circle') return { src: e, ent: e, chain: null };
  return $t`フィレットできるのは線・円弧・円・楕円・スプライン・ポリラインです`;
}

/**
 * 別の図形どうし（少なくとも 1 つはポリライン）を半径 r で丸め、1 本のポリラインにつなぐ。
 * 先に選んだポリライン（なければ後のもの）の ID・レイヤー・色・幅を引き継ぐ。円はそのまま残す
 */
export function joinCurveCorner(
  e1: Entity,
  p1: Vec2,
  e2: Entity,
  p2: Vec2,
  r: number,
  segIdx: (e: PolylineEntity, p: Vec2) => number,
): CornerEdit | string {
  const s1 = sideOf(e1, p1, segIdx);
  if (typeof s1 === 'string') return s1;
  const s2 = sideOf(e2, p2, segIdx);
  if (typeof s2 === 'string') return s2;
  const edit = filletCurves(s1.ent, p1, s2.ent, p2, r);
  if (typeof edit === 'string') return edit;
  const arc = (edit.add[0] as ArcEntity | undefined) ?? null;
  const arcEnds = arc ? [polar(arc.c, arc.r, arc.a0), polar(arc.c, arc.r, arc.a1)] : [];

  /** 切った・延ばした区間（内側の端 → 接する点）。円は null */
  const pieceOf = (s: Side, other: Side): { d: Directed | null; T: Vec2 } | string => {
    if (s.ent.type === 'circle') return { d: null, T: { x: NaN, y: NaN } };
    const res = resultOf(edit, s.ent);
    const ent = s.ent;
    const inner: Vec2 | null = s.chain ? s.chain[s.chain.length - 2] : null;
    // 接する点の候補: 円弧の端、なければもう一方の図形
    const score = (q: Vec2): number => {
      if (arcEnds.length) return Math.min(...arcEnds.map((a) => dist(a, q)));
      const o = resultOf(edit, other.ent);
      if (other.ent.type === 'circle') return Math.abs(dist(q, other.ent.c) - other.ent.r);
      if (o === 'gone') return 0;
      const ends = o.type === 'line' ? [o.p1, o.p2] : o.type === 'arc' ? [polar(o.c, o.r, o.a0), polar(o.c, o.r, o.a1)] : [];
      return Math.min(...ends.map((a) => dist(a, q)));
    };
    if (res === 'gone') {
      const ends = ent.type === 'line' ? [ent.p1, ent.p2] : [polar(ent.c, ent.r, ent.a0), polar(ent.c, ent.r, ent.a1)];
      return { d: null, T: inner ?? ends.reduce((a, b) => (score(a) <= score(b) ? a : b)) };
    }
    const piece = res as LineEntity | ArcEntity;
    const ends = piece.type === 'line' ? [piece.p1, piece.p2] : [polar(piece.c, piece.r, piece.a0), polar(piece.c, piece.r, piece.a1)];
    const T = ends.reduce((a, b) => (score(a) <= score(b) ? a : b));
    const X = ends.find((q) => q !== T)!;
    if (inner && !near(X, inner)) return TOO_BIG();
    const d = directed(piece, X);
    if (!d) return TOO_BIG();
    if (s.chain) {
      const n = s.chain.length;
      if (!sameWay(d, s.chain[n - 1], s.chain[n - 2].bulge)) return TOO_BIG();
    }
    return { d, T: d.end };
  };
  const a = pieceOf(s1, s2);
  if (typeof a === 'string') return a;
  const b = pieceOf(s2, s1);
  if (typeof b === 'string') return b;
  // 円の側の接する点は、円弧のもう一方の端（円弧がなければ相手の接する点）
  if (s1.ent.type === 'circle') a.T = arcEnds.length ? arcEnds.reduce((x, y) => (dist(x, b.T) >= dist(y, b.T) ? x : y)) : b.T;
  if (s2.ent.type === 'circle') b.T = arcEnds.length ? arcEnds.reduce((x, y) => (dist(x, a.T) >= dist(y, a.T) ? x : y)) : a.T;

  const verts: PolyVertex[] = [];
  // 1 つ目: 内側から接する点まで
  if (s1.chain) verts.push(...s1.chain.slice(0, s1.chain.length - 2));
  if (a.d) verts.push(vx(a.d.start, a.d.bulge));
  verts.push(vx(a.T, arc ? arcBulge(arc, a.T) : 0));
  // 2 つ目: 接する点から内側へ、そのあと残りを逆向きに
  if (b.d) verts.push(vx(b.T, -b.d.bulge), vx(b.d.start, 0));
  else verts.push(vx(b.T, 0));
  if (s2.chain) {
    const rest = reversed(s2.chain.slice(0, s2.chain.length - 1));
    // rest[0] は内側の頂点（b.d.start と同じ）
    verts.pop();
    verts.push(...rest);
  }
  const keep = (e1.type === 'polyline' ? e1 : e2) as PolylineEntity;
  const result: PolylineEntity = { ...keep, vertices: tidy(verts, false), closed: false };
  const out: CornerEdit = { replace: [[keep, result]], remove: [], add: [] };
  for (const s of [s1, s2]) if (s.src !== keep && s.src.type !== 'circle') out.remove.push(s.src);
  return out;
}

/** 同じポリラインの隣り合う区間（どちらかが円弧）の角を丸める。i が前、k = i+1 が後の区間 */
export function sameCurveCorner(e: PolylineEntity, i: number, pi: Vec2, pk: Vec2, r: number): PolylineEntity | string {
  const v = e.vertices;
  const n = v.length;
  const k = (i + 1) % n;
  const m = k; // 角の頂点（区間 i の終わり = 区間 k の始め）
  const A = segmentEntity(e, i);
  const B = segmentEntity(e, k);
  const edit = filletCurves(A, pi, B, pk, r);
  if (typeof edit === 'string') return edit;
  const arc = (edit.add[0] as ArcEntity | undefined) ?? null;
  const innerA = v[i];
  const innerB = v[(k + 1) % n];
  const piece = (x: LineEntity | ArcEntity, inner: Vec2, to: Vec2, bulge: number): Directed | 'gone' | null => {
    const res = resultOf(edit, x);
    if (res === 'gone') return 'gone';
    const d = directed(res as LineEntity | ArcEntity, inner);
    if (!d || !sameWay(d, to, bulge)) return null;
    // 元の区間の中に収まる（角の頂点を越えない）
    if (Math.abs(bulge) < 1e-12) {
      if (dist(d.start, d.end) > dist(inner, to) * (1 + 1e-9) + 1e-9) return null;
    } else if (Math.abs(d.bulge) > Math.abs(bulge) * (1 + 1e-9) + 1e-12) return null;
    return d;
  };
  const da = piece(A, innerA, v[m], v[i].bulge);
  // 後の区間は、角の頂点の反対側（innerB）から角へ向かって見る
  const db = piece(B, innerB, v[m], -v[k].bulge);
  if (!da || !db) return TOO_BIG();
  const T1 = da === 'gone' ? innerA : da.end;
  const T2 = db === 'gone' ? innerB : db.end;
  const out = v.map((w) => ({ ...w }));
  if (da !== 'gone') out[i] = { ...out[i], bulge: da.bulge };
  const repl: PolyVertex[] = [vx(T1, arc ? arcBulge(arc, T1) : 0), vx(T2, db === 'gone' ? 0 : -db.bulge)];
  const verts = out.flatMap((w, j) => (j === m ? repl : [w]));
  return { ...e, vertices: tidy(verts, e.closed) };
}
