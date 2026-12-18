/**
 * 幅のあるポリライン（AutoCAD の線幅つきポリライン）を、塗りつぶす四角形に分ける。
 * 線の太さを実寸で持てない形式（JWW など）に書き出すときに使う。
 *  - 直線の部分 → 1つの四角形
 *  - 円弧の部分 → 5° ごとの四角形
 *  - 折れ曲がる角 → 外側のとがった部分（AutoCAD と同じ「留め継ぎ」）。とがりすぎる角は面取り
 */
import { add, bulgeToArc, cross, dot, len, mul, polar, sub, type Vec2 } from './geometry.ts';
import type { PolyVertex } from './entities.ts';

/** 多角形の順に並んだ4点（三角形は最後の点が重なる） */
export type Quad = [Vec2, Vec2, Vec2, Vec2];

interface Seg {
  /** 終点 */
  b: Vec2;
  /** 始点・終点での進む向き（長さ 1） */
  t0: Vec2;
  t1: Vec2;
}

/** 右に90度回した向き */
const right = (d: Vec2): Vec2 => ({ x: d.y, y: -d.x });

const rotate = (d: Vec2, a: number): Vec2 => {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: d.x * c - d.y * s, y: d.x * s + d.y * c };
};

/** 円弧の部分を分ける細かさ */
const ARC_STEP = Math.PI / 36;
/** 留め継ぎのとがりの長さの上限（線幅の半分の何倍まで） */
const MITER_LIMIT = 10;

export function widePolylineQuads(vertices: PolyVertex[], closed: boolean, width: number): Quad[] {
  const h = width / 2;
  if (!(h > 0) || vertices.length < 2) return [];
  const out: Quad[] = [];
  const segs: Seg[] = [];
  const n = closed ? vertices.length : vertices.length - 1;
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const l = len(sub(b, a));
    if (l < 1e-12) continue;
    const chord = mul(sub(b, a), 1 / l);
    if (Math.abs(a.bulge) < 1e-12) {
      const o = mul(right(chord), h);
      out.push([add(a, o), add(b, o), sub(b, o), sub(a, o)]);
      segs.push({ b, t0: chord, t1: chord });
    } else {
      // 円弧（ふくらみ）: 中心角は 4·atan(ふくらみ)、正なら反時計回り
      const theta = 4 * Math.atan(a.bulge);
      const { arc } = bulgeToArc(a, b, a.bulge);
      const s0 = Math.atan2(a.y - arc.c.y, a.x - arc.c.x);
      const k = Math.max(1, Math.ceil(Math.abs(theta) / ARC_STEP));
      const ri = Math.max(0, arc.r - h);
      const ro = arc.r + h;
      for (let j = 0; j < k; j++) {
        const u0 = s0 + (theta * j) / k;
        const u1 = s0 + (theta * (j + 1)) / k;
        out.push([polar(arc.c, ro, u0), polar(arc.c, ro, u1), polar(arc.c, ri, u1), polar(arc.c, ri, u0)]);
      }
      segs.push({ b, t0: rotate(chord, -theta / 2), t1: rotate(chord, theta / 2) });
    }
  }
  // 角の継ぎ目（曲がる向きの外側を埋める）
  const m = segs.length;
  const joints = closed ? m : m - 1;
  for (let i = 0; i < joints && m > 1; i++) {
    const s1 = segs[i];
    const s2 = segs[(i + 1) % m];
    const turn = cross(s1.t1, s2.t0);
    if (Math.abs(turn) < 1e-12) continue;
    // 左に曲がるなら外側は右
    const side = turn > 0 ? 1 : -1;
    const n1 = mul(right(s1.t1), side);
    const n2 = mul(right(s2.t0), side);
    const P = s1.b;
    const A = add(P, mul(n1, h));
    const B = add(P, mul(n2, h));
    const c = 1 + dot(n1, n2);
    if (c > 2 / (MITER_LIMIT * MITER_LIMIT)) {
      const M = add(P, mul(add(n1, n2), h / c));
      out.push([P, A, M, B]);
    } else {
      out.push([P, A, B, B]);
    }
  }
  return out;
}
