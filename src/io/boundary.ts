/**
 * ハッチング境界（線分・円弧・楕円弧・スプライン・ふくらみ付きポリライン）を、
 * 折れ線の点列にまとめる処理。DXF と DWG の読み込みで共用する。
 *
 * 時計回りの円弧・楕円弧は、DXF・DWG とも「角度の符号を反転した値」で保存されている。
 */
import { ellipsePoint, splinePoints } from '../core/curves.ts';
import type { PolyVertex, SplineEntity } from '../core/entities.ts';
import { arcPoints, bulgeToArc, samePoint, sweepAngle, type Vec2 } from '../core/geometry.ts';

export class LoopBuilder {
  private pts: Vec2[] = [];

  push(q: Vec2): void {
    const l = this.pts[this.pts.length - 1];
    if (!l || !samePoint(l, q, 1e-12)) this.pts.push({ x: q.x, y: q.y });
  }

  pushAll(qs: Vec2[]): void {
    for (const q of qs) this.push(q);
  }

  /** ふくらみ付きの閉じたポリライン */
  polyline(vs: PolyVertex[]): void {
    for (let v = 0; v < vs.length; v++) {
      const a = vs[v];
      const c = vs[(v + 1) % vs.length];
      this.push(a);
      if (Math.abs(a.bulge) > 1e-12) {
        const { arc, ccw } = bulgeToArc(a, c, a.bulge);
        const sw = sweepAngle(arc.a0, arc.a1);
        this.pushAll(ccw ? arcPoints(arc.c, arc.r, arc.a0, sw) : arcPoints(arc.c, arc.r, arc.a1, -sw));
      }
    }
  }

  /** 円弧の辺（角度はラジアン） */
  arc(c: Vec2, r: number, s: number, e: number, ccw: boolean): void {
    this.pushAll(ccw ? arcPoints(c, r, s, sweepAngle(s, e)) : arcPoints(c, r, -s, -sweepAngle(-e, -s)));
  }

  /** 楕円弧の辺。major は中心から長軸端点へのベクトル */
  ellipse(c: Vec2, major: Vec2, ratio: number, s: number, e: number, ccw: boolean): void {
    const start = ccw ? s : -s;
    const sw = ccw ? sweepAngle(s, e) : -sweepAngle(-e, -s);
    const n = Math.max(8, Math.ceil((Math.abs(sw) / (Math.PI * 2)) * 72));
    for (let j = 0; j <= n; j++) this.push(ellipsePoint(c, major, ratio, start + (sw * j) / n));
  }

  /** スプラインの辺 */
  spline(degree: number, knots: number[], controlPoints: Vec2[], weights: number[], fitPoints: Vec2[]): void {
    const sp = { degree, controlPoints, knots, weights, fitPoints, closed: false } as unknown as SplineEntity;
    this.pushAll(splinePoints(sp));
  }

  /** 閉じた境界として取り出す（3点未満なら null） */
  finish(): Vec2[] | null {
    const loop = this.pts;
    this.pts = [];
    if (loop.length > 1 && samePoint(loop[0], loop[loop.length - 1], 1e-12)) loop.pop();
    return loop.length >= 3 ? loop : null;
  }
}
