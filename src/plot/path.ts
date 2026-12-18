/**
 * 印刷・PDF 用の線の入れ物。
 * 描画処理（view/renderer.ts）が Canvas に描くのと同じ命令（moveTo・lineTo・arc・closePath）を記録しておき、
 * あとで用紙上の座標（mm）の折れ線とベジェ曲線に変換する。
 */
import type { PathLike } from '../view/renderer.ts';
import { $t } from '../i18n/index.ts';

const M = 0;
const L = 1;
const A = 2;
const Z = 3;
const TAU = Math.PI * 2;

export class RecPath implements PathLike {
  ops: number[] = [];
  moveTo(x: number, y: number): void {
    this.ops.push(M, x, y);
  }
  lineTo(x: number, y: number): void {
    this.ops.push(L, x, y);
  }
  arc(x: number, y: number, r: number, a0: number, a1: number, ccw = false): void {
    this.ops.push(A, x, y, r, a0, a1, ccw ? 1 : 0);
  }
  closePath(): void {
    this.ops.push(Z);
  }
}

/**
 * 用紙上の線（mm、上向きが +Y）。
 * 命令の並び: 0=移動 x y / 1=直線 x y / 2=ベジェ曲線 x1 y1 x2 y2 x y / 3=閉じる
 */
export type PaperPath = number[];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Canvas の arc と同じ決まりで、回る角度（正=反時計回り）を求める */
export function arcSweep(a0: number, a1: number, ccw: boolean): number {
  if (!ccw) {
    const d = a1 - a0;
    return d >= TAU ? TAU : ((d % TAU) + TAU) % TAU;
  }
  const d = a0 - a1;
  return -(d >= TAU ? TAU : ((d % TAU) + TAU) % TAU);
}

/**
 * 記録した命令を用紙上の線に変換する。
 * map は図面の座標 → 用紙の座標（拡大縮小と平行移動だけ）。円弧はベジェ曲線（90° ごと）にする。
 * clip を渡すと、その範囲に一部もかからない線（つながった一続きごと）は省く
 */
export function toPaperPath(ops: number[], map: (x: number, y: number) => [number, number], clip?: Rect): PaperPath {
  const out: number[] = [];
  let sub: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  const flush = (): void => {
    if (sub.length > 3) {
      const inside = !clip || (maxX >= clip.x && minX <= clip.x + clip.w && maxY >= clip.y && minY <= clip.y + clip.h);
      if (inside) for (const v of sub) out.push(v);
    }
    sub = [];
    minX = minY = Infinity;
    maxX = maxY = -Infinity;
  };
  // 今の点と、一続きの線の始点（図面の座標）
  let cur: [number, number] | null = null;
  let start: [number, number] | null = null;
  const moveTo = (x: number, y: number): void => {
    flush();
    const [X, Y] = map(x, y);
    sub.push(0, X, Y);
    add(X, Y);
    cur = start = [x, y];
  };
  const lineTo = (x: number, y: number): void => {
    if (!cur) return moveTo(x, y);
    const [X, Y] = map(x, y);
    sub.push(1, X, Y);
    add(X, Y);
    cur = [x, y];
  };

  for (let i = 0; i < ops.length; ) {
    switch (ops[i]) {
      case M:
        moveTo(ops[i + 1], ops[i + 2]);
        i += 3;
        break;
      case L:
        lineTo(ops[i + 1], ops[i + 2]);
        i += 3;
        break;
      case A: {
        const cx = ops[i + 1];
        const cy = ops[i + 2];
        const r = ops[i + 3];
        const a0 = ops[i + 4];
        const sweep = arcSweep(a0, ops[i + 5], ops[i + 6] === 1);
        i += 7;
        const sx = cx + r * Math.cos(a0);
        const sy = cy + r * Math.sin(a0);
        const c = cur as [number, number] | null;
        if (!c) moveTo(sx, sy);
        else if (Math.abs(c[0] - sx) > 1e-9 * (1 + r) || Math.abs(c[1] - sy) > 1e-9 * (1 + r)) lineTo(sx, sy);
        if (sweep === 0 || r <= 0) break;
        const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
        const th = sweep / n;
        const k = (4 / 3) * Math.tan(th / 4);
        let t0 = a0;
        for (let j = 0; j < n; j++) {
          const t1 = a0 + th * (j + 1);
          const c0 = Math.cos(t0);
          const s0 = Math.sin(t0);
          const c1 = Math.cos(t1);
          const s1 = Math.sin(t1);
          const p1 = map(cx + r * (c0 - k * s0), cy + r * (s0 + k * c0));
          const p2 = map(cx + r * (c1 + k * s1), cy + r * (s1 - k * c1));
          const p3 = map(cx + r * c1, cy + r * s1);
          sub.push(2, p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]);
          add(p1[0], p1[1]);
          add(p2[0], p2[1]);
          add(p3[0], p3[1]);
          t0 = t1;
        }
        cur = [cx + r * Math.cos(a0 + sweep), cy + r * Math.sin(a0 + sweep)];
        break;
      }
      case Z:
        if (cur) sub.push(3);
        cur = start;
        i += 1;
        break;
      default:
        throw new Error($t`線の記録が壊れています`);
    }
  }
  flush();
  return out;
}
