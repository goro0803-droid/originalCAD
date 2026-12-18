/**
 * コマンドラインからの座標入力（AutoCAD と同じ書き方）
 *   100,50     … 絶対座標
 *   @100,0     … 直前の点からの相対座標
 *   @100<45    … 直前の点から距離100・角度45度
 *   100<30     … 原点から距離100・角度30度
 *   100        … 直前の点からカーソルの方向へ距離100
 * 全角の数字・記号も受け付ける。
 */
import { DEG, normalize, orthoConstrain, sub, type Vec2 } from '../core/geometry.ts';

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
const RE_XY = new RegExp(`^(${NUM}),(${NUM})$`);
const RE_POLAR = new RegExp(`^(${NUM})<(${NUM})$`);
const RE_NUM = new RegExp(`^${NUM}$`);

export function normalizeInput(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, '').replace(/、/g, ',');
}

export function parseNumber(text: string): number | null {
  const t = normalizeInput(text);
  return RE_NUM.test(t) ? Number(t) : null;
}

export function parsePointInput(
  text: string,
  base: Vec2 | null,
  cursor: Vec2 | null,
  ortho = false,
): Vec2 | null {
  let t = normalizeInput(text);
  let rel = false;
  if (t.startsWith('@')) {
    rel = true;
    t = t.slice(1);
    if (t === '') return base ? { ...base } : null;
  }
  const o = rel ? (base ?? { x: 0, y: 0 }) : { x: 0, y: 0 };
  let m = RE_XY.exec(t);
  if (m) return { x: o.x + Number(m[1]), y: o.y + Number(m[2]) };
  m = RE_POLAR.exec(t);
  if (m) {
    const d = Number(m[1]);
    const a = Number(m[2]) * DEG;
    return { x: o.x + d * Math.cos(a), y: o.y + d * Math.sin(a) };
  }
  if (!rel && base && cursor && RE_NUM.test(t)) {
    const d = Number(t);
    const target = ortho ? orthoConstrain(base, cursor) : cursor;
    let dir = normalize(sub(target, base));
    if (dir.x === 0 && dir.y === 0) dir = { x: 1, y: 0 };
    return { x: base.x + dir.x * d, y: base.y + dir.y * d };
  }
  return null;
}
