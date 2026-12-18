/**
 * 2次元の幾何計算。
 * 座標系は数学と同じく Y 軸が上向き。角度はラジアンで、反時計回りが正。
 */

export interface Vec2 {
  x: number;
  y: number;
}

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;
export const EPS = 1e-9;

export const vec = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
export const polar = (c: Vec2, r: number, ang: number): Vec2 => ({
  x: c.x + r * Math.cos(ang),
  y: c.y + r * Math.sin(ang),
});
export const angleOf = (from: Vec2, to: Vec2): number => Math.atan2(to.y - from.y, to.x - from.x);
/** 左に90度回したベクトル */
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function normalize(a: Vec2): Vec2 {
  const l = len(a);
  return l < EPS ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
}

export function samePoint(a: Vec2, b: Vec2, tol = 1e-9): boolean {
  return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
}

/** 角度を 0〜2π に正規化 */
export function normAngle(a: number): number {
  a %= TAU;
  return a < 0 ? a + TAU : a;
}

/** start から end まで反時計回りに進む角度（差が 0 のときは一周とみなす） */
export function sweepAngle(start: number, end: number): number {
  const s = normAngle(end - start);
  return s < 1e-12 ? TAU : s;
}

/** 角度 a が start→end（反時計回り）の範囲に入っているか */
export function angleInSweep(a: number, start: number, end: number): boolean {
  return normAngle(a - start) <= sweepAngle(start, end) + 1e-12;
}

// ---------------------------------------------------------------------------
// 円弧
// ---------------------------------------------------------------------------

/** 円弧（a0 から a1 へ反時計回り） */
export interface ArcData {
  c: Vec2;
  r: number;
  a0: number;
  a1: number;
}

/**
 * ふくらみ（bulge）付きの区間 p1→p2 を円弧に変換する。
 * bulge = tan(中心角/4)。正なら反時計回り。
 */
export function bulgeToArc(p1: Vec2, p2: Vec2, bulge: number): { arc: ArcData; ccw: boolean } {
  const u = sub(p2, p1);
  const k = (1 - bulge * bulge) / (4 * bulge);
  const c = { x: (p1.x + p2.x) / 2 - u.y * k, y: (p1.y + p2.y) / 2 + u.x * k };
  const r = dist(c, p1);
  const s = angleOf(c, p1);
  const e = angleOf(c, p2);
  return bulge > 0
    ? { arc: { c, r, a0: s, a1: e }, ccw: true }
    : { arc: { c, r, a0: e, a1: s }, ccw: false };
}

/** 3点を通る円 */
export function circleFrom3(p1: Vec2, p2: Vec2, p3: Vec2): { c: Vec2; r: number } | null {
  const ax = p1.x, ay = p1.y, bx = p2.x, by = p2.y, cx = p3.x, cy = p3.y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return { c: { x: ux, y: uy }, r: Math.hypot(ax - ux, ay - uy) };
}

/** 始点・通過点・終点の3点から円弧を作る */
export function arcFrom3(p1: Vec2, p2: Vec2, p3: Vec2): ArcData | null {
  const ci = circleFrom3(p1, p2, p3);
  if (!ci) return null;
  const ccw = cross(sub(p2, p1), sub(p3, p2)) > 0;
  const s = angleOf(ci.c, p1);
  const e = angleOf(ci.c, p3);
  return ccw ? { c: ci.c, r: ci.r, a0: s, a1: e } : { c: ci.c, r: ci.r, a0: e, a1: s };
}

/**
 * 円弧を折れ線の点列にする。
 * start から signedSweep（正=反時計回り、負=時計回り）だけ進む。始点・終点を含む。
 */
export function arcPoints(c: Vec2, r: number, start: number, signedSweep: number, segPerCircle = 72): Vec2[] {
  const n = Math.max(2, Math.ceil((Math.abs(signedSweep) / TAU) * segPerCircle));
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) pts.push(polar(c, r, start + (signedSweep * i) / n));
  return pts;
}

// ---------------------------------------------------------------------------
// 2次元アフィン変換行列  x' = a*x + c*y + e,  y' = b*x + d*y + f
// ---------------------------------------------------------------------------

export interface Mat {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function apply(m: Mat, p: Vec2): Vec2 {
  return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
}

/** 平行移動を含めずにベクトルを変換 */
export function applyVec(m: Mat, v: Vec2): Vec2 {
  return { x: m.a * v.x + m.c * v.y, y: m.b * v.x + m.d * v.y };
}

/** m1 × m2（m2 を先に適用） */
export function compose(m1: Mat, m2: Mat): Mat {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

export const translate = (dx: number, dy: number): Mat => ({ a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });

export function rotation(ang: number): Mat {
  const co = Math.cos(ang);
  const si = Math.sin(ang);
  return { a: co, b: si, c: -si, d: co, e: 0, f: 0 };
}

export const scaling = (sx: number, sy = sx): Mat => ({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 });

export function rotateAbout(center: Vec2, ang: number): Mat {
  return compose(translate(center.x, center.y), compose(rotation(ang), translate(-center.x, -center.y)));
}

export function scaleAbout(center: Vec2, s: number): Mat {
  return compose(translate(center.x, center.y), compose(scaling(s), translate(-center.x, -center.y)));
}

/** p1-p2 を通る直線で鏡像反転 */
export function mirrorAcross(p1: Vec2, p2: Vec2): Mat {
  const ang = angleOf(p1, p2);
  const co = Math.cos(2 * ang);
  const si = Math.sin(2 * ang);
  const r: Mat = { a: co, b: si, c: si, d: -co, e: 0, f: 0 };
  return compose(translate(p1.x, p1.y), compose(r, translate(-p1.x, -p1.y)));
}

export const det = (m: Mat): number => m.a * m.d - m.b * m.c;

export function invert(m: Mat): Mat | null {
  const dt = det(m);
  if (Math.abs(dt) < 1e-300) return null;
  const a = m.d / dt, b = -m.b / dt, c = -m.c / dt, d = m.a / dt;
  return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) };
}

/** 相似変換（回転・等倍拡大・鏡像・移動のみ）かどうか */
export function isUniform(m: Mat): boolean {
  const l1 = m.a * m.a + m.b * m.b;
  const l2 = m.c * m.c + m.d * m.d;
  const o = m.a * m.c + m.b * m.d;
  const tol = 1e-9 * Math.max(l1, l2, 1e-300);
  return Math.abs(l1 - l2) <= tol && Math.abs(o) <= tol;
}

/** 平均的な拡大率 */
export const scaleOf = (m: Mat): number => Math.sqrt(Math.abs(det(m)));
/** X 軸の回転角 */
export const rotationOf = (m: Mat): number => Math.atan2(m.b, m.a);

/** ブロック参照の変換行列: 挿入点→回転→（配列の位置）→尺度→基点 */
export function insertMatrix(
  p: Vec2,
  sx: number,
  sy: number,
  rot: number,
  base: Vec2,
  offX = 0,
  offY = 0,
): Mat {
  let m = translate(p.x, p.y);
  m = compose(m, rotation(rot));
  if (offX || offY) m = compose(m, translate(offX, offY));
  m = compose(m, scaling(sx, sy));
  return compose(m, translate(-base.x, -base.y));
}

// ---------------------------------------------------------------------------
// 距離・交点
// ---------------------------------------------------------------------------

export function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const abx = b.x - a.x, aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  const t = l2 < 1e-300 ? 0 : clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / l2, 0, 1);
  return { x: a.x + abx * t, y: a.y + aby * t };
}

export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  return dist(p, closestOnSegment(p, a, b));
}

export function distToArc(p: Vec2, arc: ArcData): number {
  const ang = angleOf(arc.c, p);
  if (angleInSweep(ang, arc.a0, arc.a1)) return Math.abs(dist(p, arc.c) - arc.r);
  return Math.min(dist(p, polar(arc.c, arc.r, arc.a0)), dist(p, polar(arc.c, arc.r, arc.a1)));
}

/** 線分同士の交点（端点を含む） */
export function segSegIntersect(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): Vec2 | null {
  const r = sub(a2, a1);
  const s = sub(b2, b1);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-300) return null;
  const w = sub(b1, a1);
  const t = cross(w, s) / den;
  const u = cross(w, r) / den;
  const tol = 1e-9;
  if (t < -tol || t > 1 + tol || u < -tol || u > 1 + tol) return null;
  return { x: a1.x + r.x * t, y: a1.y + r.y * t };
}

/** 無限直線同士の交点 */
export function lineLineIntersect(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): Vec2 | null {
  const r = sub(a2, a1);
  const s = sub(b2, b1);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-300) return null;
  const t = cross(sub(b1, a1), s) / den;
  return { x: a1.x + r.x * t, y: a1.y + r.y * t };
}

/** 線分と円の交点。bounded=false なら無限直線として扱う */
export function segCircleIntersect(a: Vec2, b: Vec2, c: Vec2, r: number, bounded = true): Vec2[] {
  const d = sub(b, a);
  const f = sub(a, c);
  const A = dot(d, d);
  if (A < 1e-300) return [];
  const B = 2 * dot(f, d);
  const C = dot(f, f) - r * r;
  let disc = B * B - 4 * A * C;
  if (disc < 0) {
    if (disc > -1e-12 * A * r * r) disc = 0;
    else return [];
  }
  const sq = Math.sqrt(disc);
  const ts = disc === 0 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  const tol = 1e-9;
  return ts.filter((t) => !bounded || (t >= -tol && t <= 1 + tol)).map((t) => lerp(a, b, t));
}

export function circleCircleIntersect(c1: Vec2, r1: number, c2: Vec2, r2: number): Vec2[] {
  const d = dist(c1, c2);
  if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = r1 * r1 - a * a;
  const h = h2 > 0 ? Math.sqrt(h2) : 0;
  const u = mul(sub(c2, c1), 1 / d);
  const m = add(c1, mul(u, a));
  if (h === 0) return [m];
  const pv = perp(u);
  return [add(m, mul(pv, h)), sub(m, mul(pv, h))];
}

/** 点が多角形の内側か（偶奇規則） */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** 直交モード: 基点から水平または垂直に拘束 */
export function orthoConstrain(base: Vec2, p: Vec2): Vec2 {
  return Math.abs(p.x - base.x) >= Math.abs(p.y - base.y) ? { x: p.x, y: base.y } : { x: base.x, y: p.y };
}
