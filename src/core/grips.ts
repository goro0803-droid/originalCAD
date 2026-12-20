/**
 * グリップ（AutoCAD で図形を選ぶと出る青い四角）。
 * 図形ごとのグリップの位置と、グリップを別の点へ動かしたとき（ストレッチ）の図形の変わり方を決める。
 *
 * - 線: 両端（その端だけ動かす）・中点（線ごと移動）
 * - 円: 中心（移動）・四半円点（半径を変える）
 * - 円弧: 中心（移動）・両端・弧の中点（他の 2 点を通るまま、その点を通る円弧にする）
 * - ポリライン: 頂点（その頂点を動かす）・区間の中点（直線の区間は両端ごと動かし、円弧の区間はふくらみを変える）
 * - 楕円: 中心（移動）・軸の端（その軸の長さを変える）
 * - スプライン: 通過点があれば通過点、なければ制御点（その点を動かす）
 * - 文字・複数行文字・点・ブロック参照: 挿入点（移動）。両端揃え・フィットの文字は両端（それぞれ動かす）
 * - ブロック参照の属性: 属性の位置（その属性だけ動かす。見えない属性は出さない）
 * - ソリッド: 角（その角を動かす）
 * - 寸法: 補助線の起点（その点を動かして作り直す）・寸法線・寸法値（寸法線の位置を変えて作り直す）
 * - ハッチング: 中心（移動）
 * - ビューポート: 中心（移動）・枠の角（向かいの角を止めて大きさを変える。縮尺と、用紙の上の図面の位置は変えない）
 *
 * ポリラインは AutoCAD の多機能グリップと同じく、頂点の追加・削除、区間の円弧・直線の切り替えもできる（polyAddVertex など）
 */
import type { CadDocument } from './document.ts';
import { DIM_ALIGNED, DIM_ANGULAR, DIM_DIAMETER, DIM_LINEAR, DIM_RADIUS, canRebuild, inferDimStyle, rebuildDimension, type DimStyle } from './dimension.ts';
import { fitSplineControl, ellipsePoint } from './curves.ts';
import type { Entity, PolylineEntity, PolyVertex, TextEntity, ViewportEntity } from './entities.ts';
import { add, applyVec, arcFrom3, bulgeToArc, cross, dist, len, mid, mul, polar, rotation, sub, sweepAngle, translate, type Vec2 } from './geometry.ts';
import { transformEntity } from './transform.ts';

export interface Grip {
  /** グリップの位置 */
  p: Vec2;
  /** グリップを to へ動かした図形。動かせないときは null */
  stretch: (to: Vec2) => Entity | null;
  /** 図形ごと動かすグリップ（中心・挿入点など） */
  move?: boolean;
}

/** AutoCAD の GRIPOBJLIMIT と同じ: これより多くの図形を選んだときはグリップを出さない */
export const GRIP_OBJECT_LIMIT = 100;

/** 図形ごと動かすグリップ */
const moveGrip = (e: Entity, p: Vec2): Grip => ({ p, move: true, stretch: (to) => transformEntity(e, translate(to.x - p.x, to.y - p.y)) });

/** 3 点（始点・通過点・終点）を通る区間のふくらみ。3 点が一直線なら 0 */
export function bulgeFrom3(a: Vec2, m: Vec2, b: Vec2): number {
  const arc = arcFrom3(a, m, b);
  if (!arc) return 0;
  const sw = sweepAngle(arc.a0, arc.a1);
  // a から反時計回りに進む円弧なら正
  const ccw = cross(sub(m, a), sub(b, m)) > 0;
  return (ccw ? 1 : -1) * Math.tan(sw / 4);
}

/** 区間の中点（円弧の区間は弧の上の中点） */
function segmentMid(a: PolyVertex, b: PolyVertex): Vec2 {
  if (Math.abs(a.bulge) < 1e-12) return mid(a, b);
  const { arc } = bulgeToArc(a, b, a.bulge);
  const sw = sweepAngle(arc.a0, arc.a1);
  return polar(arc.c, arc.r, arc.a0 + sw / 2);
}

export function entityGrips(e: Entity, doc: CadDocument, dimStyle: DimStyle): Grip[] {
  switch (e.type) {
    case 'line': {
      const m = mid(e.p1, e.p2);
      return [
        { p: e.p1, stretch: (to) => ({ ...e, p1: to }) },
        moveGrip(e, m),
        { p: e.p2, stretch: (to) => ({ ...e, p2: to }) },
      ];
    }
    case 'circle': {
      const out: Grip[] = [moveGrip(e, e.c)];
      for (let i = 0; i < 4; i++) {
        out.push({
          p: polar(e.c, e.r, (i * Math.PI) / 2),
          stretch: (to) => {
            const r = dist(e.c, to);
            return r > 1e-12 ? { ...e, r } : null;
          },
        });
      }
      return out;
    }
    case 'arc': {
      const s = polar(e.c, e.r, e.a0);
      const t = polar(e.c, e.r, e.a1);
      const m = polar(e.c, e.r, e.a0 + sweepAngle(e.a0, e.a1) / 2);
      // 始点・通過点・終点から作り直す（向きは反時計回りにそろう）
      const by3 = (p1: Vec2, p2: Vec2, p3: Vec2): Entity | null => {
        const a = arcFrom3(p1, p2, p3);
        return a ? { ...e, c: a.c, r: a.r, a0: a.a0, a1: a.a1 } : null;
      };
      return [
        moveGrip(e, e.c),
        { p: s, stretch: (to) => by3(to, m, t) },
        { p: m, stretch: (to) => by3(s, to, t) },
        { p: t, stretch: (to) => by3(s, m, to) },
      ];
    }
    case 'polyline': {
      const v = e.vertices;
      const out: Grip[] = [];
      const n = v.length;
      const segs = e.closed ? n : n - 1;
      for (let i = 0; i < n; i++) {
        out.push({
          p: { x: v[i].x, y: v[i].y },
          stretch: (to) => ({ ...e, vertices: v.map((w, j) => (j === i ? { ...w, x: to.x, y: to.y } : w)) }),
        });
        if (i >= segs || n < 2) continue;
        const a = v[i];
        const b = v[(i + 1) % n];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-12) continue;
        const m = segmentMid(a, b);
        if (Math.abs(a.bulge) < 1e-12) {
          // 直線の区間: 区間ごと動かす（両端の頂点を同じだけ動かす）
          out.push({
            p: m,
            stretch: (to) => {
              const d = sub(to, m);
              const k = (i + 1) % n;
              return { ...e, vertices: v.map((w, j) => (j === i || j === k ? { ...w, x: w.x + d.x, y: w.y + d.y } : w)) };
            },
          });
        } else {
          // 円弧の区間: 両端を通り、動かした点を通るふくらみにする
          out.push({
            p: m,
            stretch: (to) => ({ ...e, vertices: v.map((w, j) => (j === i ? { ...w, bulge: bulgeFrom3(a, to, b) } : w)) }),
          });
        }
      }
      return out;
    }
    case 'ellipse': {
      const L = len(e.major);
      const minorLen = L * e.ratio;
      const u = mul(e.major, 1 / (L || 1));
      const w = { x: -u.y, y: u.x };
      const out: Grip[] = [moveGrip(e, e.c)];
      if (L < 1e-12) return out;
      // 軸の端（媒介変数 0・90・180・270 度）
      for (let i = 0; i < 4; i++) {
        const p = ellipsePoint(e.c, e.major, e.ratio, (i * Math.PI) / 2);
        const onMajor = i % 2 === 0;
        out.push({
          p,
          stretch: (to) => {
            const d = dist(e.c, to);
            if (d < 1e-12) return null;
            if (onMajor) {
              // 長軸の長さを変える（向きはそのまま。短軸より短くなったら軸を入れ替える）
              if (d >= minorLen) return { ...e, major: mul(u, d), ratio: minorLen / d };
              return { ...e, major: mul(w, minorLen), ratio: d / minorLen, t0: e.t0 - Math.PI / 2, t1: e.t1 - Math.PI / 2 };
            }
            // 短軸の長さを変える（長軸より長くなったら軸を入れ替える）
            if (d <= L) return { ...e, ratio: d / L };
            return { ...e, major: mul(w, d), ratio: L / d, t0: e.t0 - Math.PI / 2, t1: e.t1 - Math.PI / 2 };
          },
        });
      }
      return out;
    }
    case 'spline': {
      if (e.fitPoints.length >= 2) {
        return e.fitPoints.map((q, i) => ({
          p: q,
          stretch: (to) => {
            const fitPoints = e.fitPoints.map((f, j) => (j === i ? to : f));
            const fit = fitSplineControl(fitPoints, e.degree || 3, e.closed);
            return fit
              ? { ...e, fitPoints, degree: fit.degree, controlPoints: fit.controlPoints, knots: fit.knots, weights: [] }
              : { ...e, fitPoints, controlPoints: [], knots: [], weights: [] };
          },
        }));
      }
      return e.controlPoints.map((q, i) => ({
        p: q,
        stretch: (to) => ({ ...e, controlPoints: e.controlPoints.map((c, j) => (j === i ? to : c)) }),
      }));
    }
    case 'text': {
      const aligned = e.hAlign !== 0 || e.vAlign !== 0;
      if (aligned && e.p2 && (e.hAlign === 3 || e.hAlign === 5) && e.vAlign === 0) {
        // 両端揃え・フィット: 両端をそれぞれ動かす
        const p2 = e.p2;
        return [
          { p: e.p, stretch: (to) => ({ ...e, p: to }) },
          { p: p2, stretch: (to) => ({ ...e, p2: to }) },
        ];
      }
      const p = aligned && e.p2 ? e.p2 : e.p;
      return [moveGrip(e, p)];
    }
    case 'mtext':
    case 'point':
      return [moveGrip(e, e.p)];
    case 'insert': {
      const out: Grip[] = [moveGrip(e, e.p)];
      e.attribs.forEach((a, i) => {
        if (a.invisible) return;
        const at = attribAnchor(a);
        out.push({
          p: at,
          stretch: (to) => {
            const d = sub(to, at);
            return { ...e, attribs: e.attribs.map((b, j) => (j === i ? moveText(b, d) : b)) };
          },
        });
      });
      return out;
    }
    case 'solid':
      return e.pts.map((q, i) => ({ p: q, stretch: (to) => ({ ...e, pts: e.pts.map((r, j) => (j === i ? to : r)) }) }));
    case 'hatch': {
      const pts = e.loops.flat();
      if (!pts.length) return [];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of pts) {
        x0 = Math.min(x0, q.x);
        y0 = Math.min(y0, q.y);
        x1 = Math.max(x1, q.x);
        y1 = Math.max(y1, q.y);
      }
      const c = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
      return [moveGrip(e, c)];
    }
    case 'viewport': {
      const out: Grip[] = [moveGrip(e, e.c)];
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        out.push({
          p: { x: e.c.x + (sx * e.w) / 2, y: e.c.y + (sy * e.h) / 2 },
          stretch: (to) => resizeViewport(e, { x: e.c.x - (sx * e.w) / 2, y: e.c.y - (sy * e.h) / 2 }, to),
        });
      }
      return out;
    }
    case 'dimension': {
      const k = e.dimType & 7;
      if (!canRebuild(e)) return [moveGrip(e, e.textPoint)];
      const st = (): DimStyle => inferDimStyle(doc, e, dimStyle);
      const rebuild = (moved: typeof e, loc?: Vec2): Entity | null => {
        const r = rebuildDimension(doc, moved, st(), loc);
        return typeof r === 'string' ? null : r;
      };
      // 寸法線（寸法値）の位置を変える
      const locGrip = (p: Vec2): Grip => ({ p, stretch: (to) => rebuild(e, to) });
      if (k === DIM_LINEAR || k === DIM_ALIGNED) {
        return [
          { p: e.p13, stretch: (to) => rebuild({ ...e, p13: to }, e.defPoint) },
          { p: e.p14, stretch: (to) => rebuild({ ...e, p14: to }, e.defPoint) },
          locGrip(e.defPoint),
          locGrip(e.textPoint),
        ];
      }
      if (k === DIM_RADIUS || k === DIM_DIAMETER) return [locGrip(e.textPoint)];
      if (k === DIM_ANGULAR) return [locGrip(e.textPoint)];
      return [];
    }
  }
}

/** 属性（文字）のグリップの位置: 揃えのある文字は揃えの点、ほかは挿入点 */
function attribAnchor(a: TextEntity): Vec2 {
  return (a.hAlign !== 0 || a.vAlign !== 0) && a.p2 ? a.p2 : a.p;
}

const moveText = (a: TextEntity, d: Vec2): TextEntity => ({ ...a, p: add(a.p, d), ...(a.p2 ? { p2: add(a.p2, d) } : {}) });

/**
 * ビューポートの枠を、角 fixed と角 to を対角とする大きさにする。
 * 縮尺（用紙 1 mm あたりのモデルの長さ）と、用紙の上での図面の位置は変えない（AutoCAD と同じ）
 */
export function resizeViewport(v: ViewportEntity, fixed: Vec2, to: Vec2): ViewportEntity | null {
  const w = Math.abs(to.x - fixed.x);
  const h = Math.abs(to.y - fixed.y);
  if (w < 1e-9 || h < 1e-9) return null;
  const k = v.viewHeight > 0 && v.h > 0 ? v.h / v.viewHeight : 1;
  const c = mid(fixed, to);
  // 用紙の上の点 = c + 回転(twist)・k・(モデル - viewCenter)。c が動いた分だけ viewCenter をずらす
  const dc = applyVec(rotation(-(v.twist || 0)), sub(c, v.c));
  return { ...v, c, w, h, viewHeight: h / k, viewCenter: add(v.viewCenter, mul(dc, 1 / k)) };
}

/** ポリラインの、点 p にあるグリップ（頂点 i、または区間 i〔頂点 i → i+1〕の中点）。なければ null */
export function polyGripAt(e: PolylineEntity, p: Vec2, tol: number): { kind: 'vertex' | 'mid'; i: number } | null {
  const v = e.vertices;
  const n = v.length;
  for (let i = 0; i < n; i++) if (sameGrip(v[i], p, tol)) return { kind: 'vertex', i };
  const segs = e.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = v[i];
    const b = v[(i + 1) % n];
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-12) continue;
    if (sameGrip(segmentMid(a, b), p, tol)) return { kind: 'mid', i };
  }
  return null;
}

/**
 * 頂点 i のあと（区間 i の途中）に、点 at の頂点を足す。
 * 区間 i が円弧なら、元の円弧の上にあるかに関わらず、足した頂点の前後の区間は直線にする
 */
export function polyAddVertex(e: PolylineEntity, i: number, at: Vec2): PolylineEntity {
  const v = e.vertices.map((w, j) => (j === i ? { ...w, bulge: 0 } : w));
  v.splice(i + 1, 0, { x: at.x, y: at.y, bulge: 0 });
  return { ...e, vertices: v };
}

/** 頂点 i を消す。残りが少なすぎる（開いた線で 2 点、閉じた線で 3 点より少ない）ときは null */
export function polyRemoveVertex(e: PolylineEntity, i: number): PolylineEntity | null {
  const n = e.vertices.length;
  if (n - 1 < (e.closed ? 3 : 2)) return null;
  const prev = e.closed ? (i - 1 + n) % n : i - 1;
  const v = e.vertices.map((w, j) => (j === prev ? { ...w, bulge: 0 } : w));
  v.splice(i, 1);
  return { ...e, vertices: v };
}

/** 区間 i を直線にする */
export function polySegmentToLine(e: PolylineEntity, i: number): PolylineEntity {
  return { ...e, vertices: e.vertices.map((w, j) => (j === i ? { ...w, bulge: 0 } : w)) };
}

/** 区間 i を、両端と点 through を通る円弧にする（一直線なら直線） */
export function polySegmentToArc(e: PolylineEntity, i: number, through: Vec2): PolylineEntity {
  const n = e.vertices.length;
  const a = e.vertices[i];
  const b = e.vertices[(i + 1) % n];
  return { ...e, vertices: e.vertices.map((w, j) => (j === i ? { ...w, bulge: bulgeFrom3(a, through, b) } : w)) };
}

/**
 * 同じ位置の別の図形のグリップもまとめて動かすため、tol 以内で同じ点かを調べる
 */
export function sameGrip(a: Vec2, b: Vec2, tol: number): boolean {
  return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
}

/**
 * 図形の、p と同じ位置のグリップをすべて to へ動かした図形（動かすグリップがなければ null）。
 * 図形ごと動かすグリップがあればそれだけを使い、なければ 1 つずつ動かして作り直す
 * （閉じたスプラインの始点と終点のような、同じ図形の重なったグリップもそろって動く）
 */
export function stretchAt(e: Entity, p: Vec2, to: Vec2, tol: number, doc: CadDocument, dimStyle: DimStyle): Entity | null {
  const first = entityGrips(e, doc, dimStyle);
  const idx = first.map((g, i) => (sameGrip(g.p, p, tol) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return null;
  const mv = idx.find((i) => first[i].move);
  if (mv !== undefined) return first[mv].stretch(to);
  let cur: Entity = e;
  for (const i of idx) {
    const g = i === idx[0] ? first[i] : entityGrips(cur, doc, dimStyle)[i];
    if (!g) break;
    const next = g.stretch(to);
    if (!next) return null;
    cur = next;
  }
  return cur;
}
