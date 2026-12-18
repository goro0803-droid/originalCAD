/**
 * ハッチングの作成: 模様の一覧と、境界の探し方。
 * - 内側の点から: まわりの図形を線分に分けて交点で切り、点を囲むいちばん小さい領域と、その中の島を探す（AutoCAD の「点をクリック」）
 * - 図形から: 閉じたポリライン・円・楕円・スプラインを境界にする（AutoCAD の「オブジェクトを選択」）
 */
import { ellipsePoints, ellipseSweep, splinePoints } from './curves.ts';
import type { CadDocument } from './document.ts';
import type { Entity, EntityBase, HatchEntity, HatchPatternLine, PolyVertex } from './entities.ts';
import {
  add,
  arcPoints,
  bulgeToArc,
  cross,
  DEG,
  dist,
  mul,
  perp,
  pointInPolygon,
  samePoint,
  sub,
  sweepAngle,
  TAU,
  type Vec2,
} from './geometry.ts';
import { entityPrims } from './prims.ts';
import { $t } from '../i18n/index.ts';

// ---------------------------------------------------------------------------
// 模様
// ---------------------------------------------------------------------------

/** 模様の線（AutoCAD の .pat と同じ並び: 角度[度], 基点 x, y, 線方向のずれ, 線の間隔, 破線…）。大きさは mm */
type PatLine = number[];

export interface HatchPatternDef {
  name: string;
  label: string;
  lines: PatLine[];
}

export const HATCH_PATTERNS: HatchPatternDef[] = [
  { name: 'SOLID', label: $t`塗りつぶし`, lines: [] },
  { name: 'ANSI31', label: $t`斜線（ANSI31）`, lines: [[45, 0, 0, 0, 3.175]] },
  { name: 'ANSI32', label: $t`鋼（ANSI32）`, lines: [[45, 0, 0, 0, 9.525], [45, 4.49013, 0, 0, 9.525]] },
  { name: 'ANSI37', label: $t`交差斜線（ANSI37）`, lines: [[45, 0, 0, 0, 3.175], [135, 0, 0, 0, 3.175]] },
  { name: 'NET', label: $t`格子（NET）`, lines: [[0, 0, 0, 0, 3.175], [90, 0, 0, 0, 3.175]] },
  { name: 'LINE', label: $t`横線（LINE）`, lines: [[0, 0, 0, 0, 3.175]] },
  { name: 'DOTS', label: $t`点（DOTS）`, lines: [[0, 0, 0, 0.79375, 1.5875, 0, -1.5875]] },
  {
    name: 'BRICK',
    label: $t`れんが（BRICK）`,
    lines: [
      [0, 0, 0, 0, 6.35],
      [90, 0, 0, 0, 12.7, 6.35, -6.35],
      [90, 6.35, 0, 0, 12.7, -6.35, 6.35],
    ],
  },
  { name: 'USER', label: $t`ユーザー定義（間隔と角度を指定）`, lines: [] },
];

/** ハッチングの設定 */
export interface HatchSettings {
  pattern: string;
  /** 模様の尺度（USER では使わない） */
  scale: number;
  /** 模様の角度（度） */
  angle: number;
  /** USER の線の間隔（図面の単位） */
  spacing: number;
  /** USER で直交する線も引く */
  cross: boolean;
}

export const DEFAULT_HATCH: HatchSettings = { pattern: 'ANSI31', scale: 1, angle: 0, spacing: 5, cross: false };

export function sanitizeHatch(v: unknown, scaleDefault = 1): HatchSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const num = (k: string, d: number, min: number): number => {
    const x = Number(o[k]);
    return Number.isFinite(x) && x >= min ? x : d;
  };
  const pattern = HATCH_PATTERNS.some((p) => p.name === o.pattern) ? (o.pattern as string) : DEFAULT_HATCH.pattern;
  return {
    pattern,
    scale: num('scale', scaleDefault, 1e-6),
    angle: Number.isFinite(Number(o.angle)) ? Number(o.angle) : 0,
    spacing: num('spacing', DEFAULT_HATCH.spacing, 1e-6),
    cross: o.cross === true,
  };
}

/** 設定から模様の線を作る（SOLID は空） */
export function patternLinesOf(s: HatchSettings): HatchPatternLine[] {
  const rot = s.angle * DEG;
  if (s.pattern === 'USER') {
    const lines: PatLine[] = [[0, 0, 0, 0, s.spacing]];
    if (s.cross) lines.push([90, 0, 0, 0, s.spacing]);
    return lines.map((l) => toLine(l, 1, rot));
  }
  const def = HATCH_PATTERNS.find((p) => p.name === s.pattern);
  return (def?.lines ?? []).map((l) => toLine(l, s.scale, rot));
}

function toLine(l: PatLine, scale: number, rot: number): HatchPatternLine {
  const [ang, ox, oy, dx, dy, ...dashes] = l;
  const a = ang * DEG + rot;
  const d = { x: Math.cos(a), y: Math.sin(a) };
  const n = perp(d);
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return {
    angle: a,
    base: { x: (ox * c - oy * s) * scale, y: (ox * s + oy * c) * scale },
    offset: add(mul(d, dx * scale), mul(n, dy * scale)),
    dashes: dashes.map((v) => v * scale),
  };
}

/**
 * 同じ境界が 2 回あれば両方を取り除く（島の中をあとからクリックしたときなど。偶奇規則では打ち消し合って塗られないため）
 */
export function mergeLoops(loops: Vec2[][]): Vec2[][] {
  const keyOf = (l: Vec2[]): string => {
    let size = 0;
    for (const p of l) size = Math.max(size, Math.abs(p.x), Math.abs(p.y));
    const q = Math.max(size * 1e-7, 1e-9);
    return l
      .map((p) => `${Math.round(p.x / q)},${Math.round(p.y / q)}`)
      .sort()
      .join(';');
  };
  const keys = loops.map(keyOf);
  const drop = new Set<number>();
  for (let i = 0; i < loops.length; i++) {
    if (drop.has(i)) continue;
    for (let j = i + 1; j < loops.length; j++)
      if (!drop.has(j) && keys[i] === keys[j]) {
        drop.add(i);
        drop.add(j);
        break;
      }
  }
  return loops.filter((_, i) => !drop.has(i));
}

/** ハッチングの図形を作る */
export function makeHatch(base: EntityBase, loops: Vec2[][], s: HatchSettings): HatchEntity {
  const solid = s.pattern === 'SOLID';
  return {
    ...base,
    type: 'hatch',
    pattern: s.pattern === 'USER' ? '_USER' : s.pattern,
    solid,
    loops,
    patternLines: solid ? [] : patternLinesOf(s),
    patternAngle: s.angle * DEG,
    patternScale: s.pattern === 'USER' ? 1 : s.scale,
  };
}

// ---------------------------------------------------------------------------
// 図形から境界を作る
// ---------------------------------------------------------------------------

function polyPoints(vs: PolyVertex[], closed: boolean): Vec2[] {
  const out: Vec2[] = [];
  const n = closed ? vs.length : vs.length - 1;
  for (let i = 0; i < n; i++) {
    const a = vs[i];
    const b = vs[(i + 1) % vs.length];
    out.push({ x: a.x, y: a.y });
    if (Math.abs(a.bulge) > 1e-12 && !samePoint(a, b)) {
      const { arc, ccw } = bulgeToArc(a, b, a.bulge);
      const sw = sweepAngle(arc.a0, arc.a1);
      const pts = ccw ? arcPoints(arc.c, arc.r, arc.a0, sw) : arcPoints(arc.c, arc.r, arc.a1, -sw);
      out.push(...pts.slice(1, -1));
    }
  }
  return cleanLoop(out);
}

/** 閉じた図形の境界（閉じていない図形は null） */
export function loopOfEntity(e: Entity): Vec2[] | null {
  switch (e.type) {
    case 'circle':
      return arcPoints(e.c, e.r, 0, TAU).slice(0, -1);
    case 'ellipse':
      return ellipseSweep(e) >= TAU - 1e-9 ? ellipsePoints(e).slice(0, -1) : null;
    case 'polyline': {
      const v = e.vertices;
      if (v.length < 2) return null;
      const closed = e.closed || samePoint(v[0], v[v.length - 1], 1e-9);
      if (!closed) return null;
      const vs = e.closed ? v : v.slice(0, -1);
      const loop = polyPoints(vs, true);
      return loop.length >= 3 ? loop : null;
    }
    case 'spline': {
      const pts = splinePoints(e);
      if (pts.length < 3 || !(e.closed || samePoint(pts[0], pts[pts.length - 1], 1e-9))) return null;
      return cleanLoop(pts);
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 内側の点から境界を探す
// ---------------------------------------------------------------------------

/** 境界にしない図形（文字・寸法・ハッチング・点） */
const IGNORED = new Set(['text', 'mtext', 'dimension', 'hatch', 'point', 'solid']);

/** 連続して同じ点・行って戻るだけのとげを取る */
function cleanLoop(pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) if (!out.length || !samePoint(out[out.length - 1], p, 1e-12)) out.push(p);
  while (out.length > 1 && samePoint(out[0], out[out.length - 1], 1e-12)) out.pop();
  let changed = true;
  while (changed && out.length >= 3) {
    changed = false;
    for (let i = 0; i < out.length && out.length >= 3; i++) {
      const a = out[(i - 1 + out.length) % out.length];
      const c = out[(i + 1) % out.length];
      if (samePoint(a, c, 1e-12)) {
        out.splice(i, 1);
        out.splice(i % out.length, 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

const signedArea = (pts: Vec2[]): number => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};

type Seg = [Vec2, Vec2];

function collectSegments(ents: Iterable<Entity>, doc: CadDocument): Seg[] {
  const segs: Seg[] = [];
  for (const e of ents) {
    if (IGNORED.has(e.type)) continue;
    for (const pr of entityPrims(e, doc)) {
      if (pr.k === 'seg') {
        if (!pr.soft && !samePoint(pr.a, pr.b, 1e-12)) segs.push([pr.a, pr.b]);
      } else {
        const sw = sweepAngle(pr.a0, pr.a1);
        const pts = arcPoints(pr.c, pr.r, pr.a0, sw >= TAU - 1e-12 || sw < 1e-12 ? TAU : sw, 96);
        for (let i = 0; i + 1 < pts.length; i++) segs.push([pts[i], pts[i + 1]]);
      }
    }
  }
  return segs;
}

/** 平面の図（交点で切った辺と頂点）。面をたどって境界を探す */
class Arrangement {
  pts: Vec2[] = [];
  /** 頂点ごとの出ていく辺（相手の頂点）を角度順に */
  out: number[][] = [];
  private grid = new Map<string, number[]>();
  private q: number;

  constructor(q: number) {
    this.q = q;
  }

  private cellKey(x: number, y: number): string {
    return `${Math.floor(x / this.q)},${Math.floor(y / this.q)}`;
  }

  /** 近い点はまとめて同じ頂点にする */
  vertex(p: Vec2): number {
    const cx = Math.floor(p.x / this.q);
    const cy = Math.floor(p.y / this.q);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        for (const i of this.grid.get(`${cx + dx},${cy + dy}`) ?? []) if (dist(this.pts[i], p) <= this.q) return i;
      }
    const i = this.pts.length;
    this.pts.push(p);
    this.out.push([]);
    const k = this.cellKey(p.x, p.y);
    const l = this.grid.get(k);
    if (l) l.push(i);
    else this.grid.set(k, [i]);
    return i;
  }

  private edgeSet = new Set<string>();
  edges: [number, number][] = [];

  edge(a: number, b: number): void {
    if (a === b) return;
    const k = a < b ? `${a},${b}` : `${b},${a}`;
    if (this.edgeSet.has(k)) return;
    this.edgeSet.add(k);
    this.edges.push([a, b]);
    this.out[a].push(b);
    this.out[b].push(a);
  }

  sortAll(): void {
    this.out.forEach((list, v) => {
      const p = this.pts[v];
      list.sort((i, j) => Math.atan2(this.pts[i].y - p.y, this.pts[i].x - p.x) - Math.atan2(this.pts[j].y - p.y, this.pts[j].x - p.x));
    });
  }

  /** u→v の次の辺（左側に面がある向きでたどる） */
  next(u: number, v: number): number {
    const list = this.out[v];
    const i = list.indexOf(u);
    return list[(i - 1 + list.length) % list.length];
  }

  /** u→v から面を 1 周たどる。通った向きの辺は visited に入れる */
  face(u0: number, v0: number, visited: Set<string>): number[] {
    const loop: number[] = [];
    let u = u0;
    let v = v0;
    for (let guard = 0; guard < this.edges.length * 2 + 4; guard++) {
      visited.add(`${u},${v}`);
      loop.push(u);
      const w = this.next(u, v);
      u = v;
      v = w;
      if (u === u0 && v === v0) break;
    }
    return loop;
  }
}

/** 交点で線分を切って、平面の図を作る */
function arrange(segs: Seg[]): Arrangement {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [a, b] of segs)
    for (const p of [a, b]) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  const size = Math.max(maxX - minX, maxY - minY, 1e-9);
  const params: number[][] = segs.map(() => [0, 1]);

  // 格子に分けて、近い線分どうしだけ交点を調べる
  const cell = Math.max(size / Math.max(1, Math.sqrt(segs.length)), size * 1e-4);
  const grid = new Map<string, number[]>();
  segs.forEach(([a, b], i) => {
    const x0 = Math.floor((Math.min(a.x, b.x) - minX) / cell);
    const x1 = Math.floor((Math.max(a.x, b.x) - minX) / cell);
    const y0 = Math.floor((Math.min(a.y, b.y) - minY) / cell);
    const y1 = Math.floor((Math.max(a.y, b.y) - minY) / cell);
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`;
        const l = grid.get(k);
        if (l) l.push(i);
        else grid.set(k, [i]);
      }
  });
  const done = new Set<number>();
  const tol = 1e-9;
  for (const list of grid.values()) {
    for (let x = 0; x < list.length; x++)
      for (let y = x + 1; y < list.length; y++) {
        const i = Math.min(list[x], list[y]);
        const j = Math.max(list[x], list[y]);
        const key = i * segs.length + j;
        if (done.has(key)) continue;
        done.add(key);
        const [a1, a2] = segs[i];
        const [b1, b2] = segs[j];
        const r = sub(a2, a1);
        const s = sub(b2, b1);
        const den = cross(r, s);
        if (Math.abs(den) < 1e-14 * Math.hypot(r.x, r.y) * Math.hypot(s.x, s.y)) continue;
        const w = sub(b1, a1);
        const t = cross(w, s) / den;
        const u = cross(w, r) / den;
        if (t < -tol || t > 1 + tol || u < -tol || u > 1 + tol) continue;
        params[i].push(Math.min(1, Math.max(0, t)));
        params[j].push(Math.min(1, Math.max(0, u)));
      }
  }
  const g = new Arrangement(size * 1e-7);
  segs.forEach(([a, b], i) => {
    const ts = [...new Set(params[i])].sort((x, y) => x - y);
    let prev = g.vertex(a);
    for (let k = 1; k < ts.length; k++) {
      const v = g.vertex(add(a, mul(sub(b, a), ts[k])));
      g.edge(prev, v);
      prev = v;
    }
  });
  g.sortAll();
  return g;
}

export interface BoundaryResult {
  loops: Vec2[][];
  islands: number;
}

/**
 * 内側の点 p を囲む領域の境界を探す。結果の 1 つ目が外側、残りは中の島（偶奇規則で塗る）。
 * 見つからないときは理由の文字列
 */
export function findBoundary(p: Vec2, ents: Iterable<Entity>, doc: CadDocument, maxSegments = 60000): BoundaryResult | string {
  const segs = collectSegments(ents, doc);
  if (!segs.length) return $t`まわりに境界になる図形がありません`;
  if (segs.length > maxSegments) return $t`図形が多すぎて境界を探せません。拡大して、ハッチングする所だけを表示してからやり直してください`;
  const g = arrange(segs);

  // 点から右へ伸ばした半直線と交わる辺を、近い順に
  const hits: { x: number; a: number; b: number }[] = [];
  for (const [a, b] of g.edges) {
    const A = g.pts[a];
    const B = g.pts[b];
    if (A.y > p.y === B.y > p.y) continue;
    const x = A.x + ((p.y - A.y) * (B.x - A.x)) / (B.y - A.y);
    if (x > p.x) hits.push({ x, a, b });
  }
  hits.sort((m, n) => m.x - n.x);

  const visited = new Set<string>();
  let outer: number[] | null = null;
  for (const h of hits) {
    const A = g.pts[h.a];
    const B = g.pts[h.b];
    const [u, v] = cross(sub(B, A), sub(p, A)) > 0 ? [h.a, h.b] : [h.b, h.a];
    if (visited.has(`${u},${v}`)) continue;
    const f = g.face(u, v, visited);
    const pts = f.map((i) => g.pts[i]);
    if (signedArea(pts) > 0 && pointInPolygon(p, pts)) {
      outer = f;
      break;
    }
  }
  if (!outer) return $t`点を囲む閉じた領域が見つかりません（境界の図形が閉じているか確かめてください）`;
  const outerPts = cleanLoop(outer.map((i) => g.pts[i]));

  // 外側の境界とつながっていない図形のかたまり（島）のうち、領域の中にあるもの
  const comp = new Int32Array(g.pts.length).fill(-1);
  let nComp = 0;
  for (let s = 0; s < g.pts.length; s++) {
    if (comp[s] >= 0) continue;
    const stack = [s];
    comp[s] = nComp;
    while (stack.length) {
      const v = stack.pop()!;
      for (const w of g.out[v])
        if (comp[w] < 0) {
          comp[w] = nComp;
          stack.push(w);
        }
    }
    nComp++;
  }
  const outerComp = comp[outer[0]];
  const loops: Vec2[][] = [outerPts];
  const seenComp = new Set<number>([outerComp]);
  for (let v = 0; v < g.pts.length; v++) {
    const c = comp[v];
    if (seenComp.has(c)) continue;
    seenComp.add(c);
    if (!g.out[v].length || !pointInPolygon(g.pts[v], outerPts)) continue;
    // かたまりの一番外側の輪郭（面積が負になる面）
    const vis = new Set<string>();
    let best: Vec2[] | null = null;
    let bestArea = 0;
    for (let x = 0; x < g.pts.length; x++) {
      if (comp[x] !== c) continue;
      for (const y of g.out[x]) {
        if (vis.has(`${x},${y}`)) continue;
        const pts = g.face(x, y, vis).map((i) => g.pts[i]);
        const ar = signedArea(pts);
        if (ar < bestArea) {
          bestArea = ar;
          best = pts;
        }
      }
    }
    if (best) {
      const cl = cleanLoop(best);
      if (cl.length >= 3) loops.push(cl);
    }
  }
  return { loops, islands: loops.length - 1 };
}

// ---------------------------------------------------------------------------
// ハッチングの編集
// ---------------------------------------------------------------------------

/** 一覧にある模様か */
export const isKnownPattern = (name: string): boolean => HATCH_PATTERNS.some((p) => p.name === name);

/**
 * 図形の今の設定。一覧にない模様（AutoCAD の AR-CONC など）は、名前をそのまま pattern に入れる
 */
export function hatchSettingsOf(h: HatchEntity): HatchSettings {
  const angle = Math.round((h.patternAngle / DEG) * 1e6) / 1e6;
  if (h.solid) return { ...DEFAULT_HATCH, pattern: 'SOLID', scale: h.patternScale || 1, angle };
  const name = h.pattern.toUpperCase();
  if (name === '_USER' || name === 'U' || name === '_U') {
    const l = h.patternLines[0];
    const sp = l ? Math.abs(cross({ x: Math.cos(l.angle), y: Math.sin(l.angle) }, l.offset)) : DEFAULT_HATCH.spacing;
    const a = l ? Math.round(((((l.angle / DEG) % 180) + 180) % 180) * 1e6) / 1e6 : angle;
    return { pattern: 'USER', scale: 1, angle: a, spacing: sp || DEFAULT_HATCH.spacing, cross: h.patternLines.length >= 2 };
  }
  return { ...DEFAULT_HATCH, pattern: isKnownPattern(name) ? name : h.pattern, scale: h.patternScale || 1, angle };
}

/** 模様の線を、原点を中心に k 倍・da 回す（一覧にない模様の尺度・角度を変えるとき） */
function transformLines(lines: HatchPatternLine[], k: number, da: number): HatchPatternLine[] {
  const c = Math.cos(da);
  const s = Math.sin(da);
  const R = (v: Vec2): Vec2 => ({ x: (v.x * c - v.y * s) * k, y: (v.x * s + v.y * c) * k });
  return lines.map((l) => ({ angle: l.angle + da, base: R(l.base), offset: R(l.offset), dashes: l.dashes.map((d) => d * k) }));
}

/** ハッチングの模様・尺度・角度を変える（境界はそのまま） */
export function editHatch(h: HatchEntity, s: HatchSettings): HatchEntity {
  if (isKnownPattern(s.pattern)) return { ...makeHatch(h, h.loops, s), id: h.id };
  // 一覧にない模様のまま、尺度・角度だけ変える
  const k = s.scale / (h.patternScale || 1);
  const da = s.angle * DEG - h.patternAngle;
  return { ...h, patternLines: transformLines(h.patternLines, k, da), patternScale: s.scale, patternAngle: s.angle * DEG };
}
