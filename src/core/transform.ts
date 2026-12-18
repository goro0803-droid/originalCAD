/**
 * 図形の移動・回転・拡大縮小・鏡像（相似変換）。
 * 元の図形は変更せず、変換した新しい図形（同じ ID）を返す。
 */
import type { Entity, TextEntity, MTextEntity } from './entities.ts';
import {
  angleOf,
  apply,
  applyVec,
  compose,
  det,
  IDENTITY,
  polar,
  rotation,
  scaleOf,
  type Mat,
  type Vec2,
} from './geometry.ts';

export function transformEntity<T extends Entity>(e: T, m: Mat): T {
  const c = structuredClone(e) as Entity;
  const P = (p: Vec2) => apply(m, p);
  const s = scaleOf(m);
  const mirrored = det(m) < 0;

  switch (c.type) {
    case 'line':
      c.p1 = P(c.p1);
      c.p2 = P(c.p2);
      break;
    case 'circle':
      c.c = P(c.c);
      c.r *= s;
      break;
    case 'arc': {
      const C = P(c.c);
      const s0 = angleOf(C, P(polar(c.c, c.r, c.a0)));
      const s1 = angleOf(C, P(polar(c.c, c.r, c.a1)));
      c.c = C;
      c.r *= s;
      if (mirrored) {
        c.a0 = s1;
        c.a1 = s0;
      } else {
        c.a0 = s0;
        c.a1 = s1;
      }
      break;
    }
    case 'polyline':
      c.vertices = c.vertices.map((v) => {
        const q = P(v);
        return { x: q.x, y: q.y, bulge: mirrored ? -v.bulge : v.bulge };
      });
      c.width *= s;
      break;
    case 'ellipse':
      c.c = P(c.c);
      c.major = applyVec(m, c.major);
      if (mirrored) [c.t0, c.t1] = [-c.t1, -c.t0];
      break;
    case 'spline':
      c.controlPoints = c.controlPoints.map(P);
      c.fitPoints = c.fitPoints.map(P);
      break;
    case 'text':
      transformText(c, m);
      break;
    case 'mtext':
      transformMText(c, m);
      break;
    case 'point':
      c.p = P(c.p);
      break;
    case 'solid':
      c.pts = c.pts.map(P);
      break;
    case 'insert': {
      const lin: Mat = { ...m, e: 0, f: 0 };
      const L = compose(lin, compose(rotation(c.rotation), { a: c.sx, b: 0, c: 0, d: c.sy, e: 0, f: 0 }));
      const sx = Math.hypot(L.a, L.b);
      const rot = Math.atan2(L.b, L.a);
      const sy = det(L) / (sx || 1);
      const k = compose(rotation(-rot), compose(lin, rotation(c.rotation)));
      c.p = P(c.p);
      c.colSpacing *= k.a;
      c.rowSpacing *= k.d;
      c.sx = sx;
      c.sy = sy;
      c.rotation = rot;
      for (const a of c.attribs) transformText(a, m);
      break;
    }
    case 'dimension':
      c.defPoint = P(c.defPoint);
      c.textPoint = P(c.textPoint);
      c.p13 = P(c.p13);
      c.p14 = P(c.p14);
      c.p15 = P(c.p15);
      // 長さ寸法の向きも一緒に回す（作り直すときに使う）
      if ((c.dimType & 7) === 0) {
        const u = applyVec(m, { x: Math.cos(c.angle), y: Math.sin(c.angle) });
        c.angle = Math.atan2(u.y, u.x);
      }
      c.blockTransform = compose(m, c.blockTransform ?? IDENTITY);
      break;
    case 'hatch':
      c.loops = c.loops.map((l) => l.map(P));
      c.patternLines = c.patternLines.map((pl) => {
        const d = applyVec(m, { x: Math.cos(pl.angle), y: Math.sin(pl.angle) });
        return {
          angle: Math.atan2(d.y, d.x),
          base: P(pl.base),
          offset: applyVec(m, pl.offset),
          dashes: pl.dashes.map((v) => v * s),
        };
      });
      c.patternScale *= s;
      break;
    case 'viewport':
      // 枠は傾けない（中心を動かし、大きさだけ変える）。縮尺は変えない（AutoCAD と同じ）
      c.c = P(c.c);
      c.w *= s;
      c.h *= s;
      c.viewHeight *= s;
      break;
  }
  return c as T;
}

/** 鏡像のとき、文字が裏返らない向きを選ぶ（AutoCAD の MIRRTEXT=0 相当） */
function readable(rot: number, m: Mat): { rot: number; flippedDir: boolean } {
  const d = applyVec(m, { x: Math.cos(rot), y: Math.sin(rot) });
  if (det(m) >= 0) return { rot: Math.atan2(d.y, d.x), flippedDir: false };
  const up = applyVec(m, { x: -Math.sin(rot), y: Math.cos(rot) });
  if (up.y >= -1e-9) return { rot: Math.atan2(-d.y, -d.x), flippedDir: true };
  return { rot: Math.atan2(d.y, d.x), flippedDir: false };
}

function transformText(t: TextEntity, m: Mat): void {
  const s = scaleOf(m);
  t.p = apply(m, t.p);
  if (t.p2) t.p2 = apply(m, t.p2);
  t.height *= s;
  const r = readable(t.rotation, m);
  t.rotation = r.rot;
  if (det(m) < 0) {
    if (t.hAlign === 3 || t.hAlign === 5) {
      if (r.flippedDir && t.p2) [t.p, t.p2] = [t.p2, t.p];
    } else if (r.flippedDir) {
      // 左寄せ ↔ 右寄せを入れ替えて、文字が同じ側に伸びるようにする
      if (t.hAlign === 0) {
        t.p2 = t.p2 && !(t.vAlign === 0) ? t.p2 : t.p;
        t.hAlign = 2;
      } else if (t.hAlign === 2) {
        t.hAlign = 0;
        if (t.vAlign === 0 && t.p2) t.p = t.p2;
      }
    } else {
      // 上下を入れ替え
      if (t.vAlign === 0 || t.vAlign === 1) {
        t.p2 = t.p2 && !(t.hAlign === 0 && t.vAlign === 0) ? t.p2 : t.p;
        t.vAlign = 3;
      } else if (t.vAlign === 3) t.vAlign = 1;
    }
  }
}

function transformMText(t: MTextEntity, m: Mat): void {
  const s = scaleOf(m);
  t.p = apply(m, t.p);
  t.height *= s;
  t.width *= s;
  const r = readable(t.rotation, m);
  t.rotation = r.rot;
  if (det(m) < 0) {
    const col = (t.attachment - 1) % 3;
    const row = Math.floor((t.attachment - 1) / 3);
    const newCol = r.flippedDir ? 2 - col : col;
    const newRow = r.flippedDir ? row : 2 - row;
    t.attachment = newRow * 3 + newCol + 1;
  }
}
