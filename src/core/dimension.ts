/**
 * 寸法の作成（長さ・平行・半径・直径・角度）。
 * AutoCAD と同じく、寸法の見た目（寸法線・補助線・矢印・寸法値）は無名ブロック（*D…）に入れ、
 * 寸法の図形（DIMENSION）がそのブロックを指す。ブロックの中の図形は ByBlock（寸法の色・線種に従う）。
 */
import type { CadDocument } from './document.ts';
import {
  BYBLOCK,
  LW_BYBLOCK,
  newId,
  type DimensionEntity,
  type Entity,
  type EntityBase,
  type LineEntity,
  type TextEntity,
} from './entities.ts';
import {
  add,
  angleInSweep,
  angleOf,
  dist,
  dot,
  len,
  lineLineIntersect,
  mid,
  mul,
  normalize,
  normAngle,
  perp,
  polar,
  sub,
  sweepAngle,
  type Vec2,
} from './geometry.ts';
import { $t } from '../i18n/index.ts';

export type ArrowKind = 'arrow' | 'dot' | 'tick';

/** 寸法の設定（大きさは用紙上の mm。図面には scale を掛けた大きさで描く） */
export interface DimStyle {
  /** 全体の尺度（AutoCAD の DIMSCALE。1/100 の図面なら 100） */
  scale: number;
  textHeight: number;
  arrowSize: number;
  arrow: ArrowKind;
  /** 補助線の、測る点からの離れ（DIMEXO） */
  extOffset: number;
  /** 補助線の、寸法線からの延長（DIMEXE） */
  extBeyond: number;
  /** 寸法値と寸法線の間（DIMGAP） */
  textGap: number;
  /** 小数点以下の桁数 */
  decimals: number;
}

export const DEFAULT_DIM_STYLE: DimStyle = {
  scale: 1,
  textHeight: 2.5,
  arrowSize: 2.5,
  arrow: 'arrow',
  extOffset: 1,
  extBeyond: 2,
  textGap: 1,
  decimals: 0,
};

export const ARROW_LABELS: Record<ArrowKind, string> = { arrow: $t`矢印（塗り）`, dot: $t`黒丸`, tick: $t`斜線` };

/** 寸法の種類（DXF の 70 番の下位 3 ビット） */
export const DIM_LINEAR = 0;
export const DIM_ALIGNED = 1;
export const DIM_ANGULAR = 2;
export const DIM_DIAMETER = 3;
export const DIM_RADIUS = 4;
/** 70 番の 32: このブロックはこの寸法だけが使う */
const DIM_UNIQUE_BLOCK = 32;

/** 寸法の形（ブロックの中身と、寸法の図形の値） */
export interface DimShape {
  parts: Entity[];
  dimType: number;
  defPoint: Vec2;
  textPoint: Vec2;
  p13: Vec2;
  p14: Vec2;
  p15: Vec2;
  angle: number;
  measurement: number;
}

/** 寸法値の文字（小数点以下の桁数をそろえる） */
export function formatDimValue(v: number, decimals: number): string {
  const s = v.toFixed(Math.max(0, Math.min(8, Math.round(decimals))));
  return /^-0(\.0*)?$/.test(s) ? s.slice(1) : s;
}

const inner = (): EntityBase => ({
  id: newId(),
  layer: '0',
  color: BYBLOCK,
  lineType: 'BYBLOCK',
  lineTypeScale: 1,
  lineWeight: LW_BYBLOCK,
});

const seg = (a: Vec2, b: Vec2): LineEntity => ({ ...inner(), type: 'line', p1: a, p2: b });

/** 矢印など。tip が先端、dir は先端へ向かう向き（単位ベクトル） */
function arrowHead(tip: Vec2, dir: Vec2, st: DimStyle): Entity[] {
  const s = st.arrowSize * st.scale;
  const n = perp(dir);
  switch (st.arrow) {
    case 'dot': {
      const r = s / 4;
      return [
        {
          ...inner(),
          type: 'polyline',
          vertices: [
            { x: tip.x - r / 2, y: tip.y, bulge: 1 },
            { x: tip.x + r / 2, y: tip.y, bulge: 1 },
          ],
          closed: true,
          width: r,
        },
      ];
    }
    case 'tick': {
      const v = mul(normalize(add(dir, n)), s / 2);
      return [seg(sub(tip, v), add(tip, v))];
    }
    default: {
      const b = sub(tip, mul(dir, s));
      const w = mul(n, s / 6);
      return [{ ...inner(), type: 'solid', pts: [tip, add(b, w), sub(b, w), sub(b, w)] }];
    }
  }
}

/** 読める向き（-90°〜90°）にした文字の角度 */
function readable(ang: number): number {
  let a = normAngle(ang);
  if (a > Math.PI / 2 + 1e-9 && a <= (Math.PI * 3) / 2 + 1e-9) a -= Math.PI;
  return a;
}

/**
 * 寸法値。at を基準に、onLine=true なら線の上側（文字の下端が at から間隔だけ離れる）、false なら at が文字の中心
 */
function dimText(value: string, at: Vec2, lineAng: number, st: DimStyle, onLine: boolean): { text: TextEntity; center: Vec2 } {
  const h = st.textHeight * st.scale;
  const rot = readable(lineAng);
  const up = polar({ x: 0, y: 0 }, 1, rot + Math.PI / 2);
  const p = onLine ? add(at, mul(up, st.textGap * st.scale)) : at;
  const center = onLine ? add(p, mul(up, h / 2)) : at;
  const text: TextEntity = {
    ...inner(),
    type: 'text',
    p,
    p2: p,
    height: h,
    rotation: rot,
    value,
    widthFactor: 1,
    oblique: 0,
    hAlign: 1,
    vAlign: onLine ? 1 : 2,
    style: 'STANDARD',
  };
  return { text, center };
}

/** 寸法値の幅のおおよそ（矢印を外に出すかの判断に使う） */
const textWidth = (value: string, st: DimStyle): number => value.length * st.textHeight * st.scale * 0.7;

/** 補助線（測る点 p から、寸法線上の点 f の少し先まで） */
function extLine(p: Vec2, f: Vec2, st: DimStyle): LineEntity | null {
  const v = sub(f, p);
  const L = len(v);
  const exo = st.extOffset * st.scale;
  if (L <= exo + 1e-9) return null;
  const d = mul(v, 1 / L);
  return seg(add(p, mul(d, exo)), add(f, mul(d, st.extBeyond * st.scale)));
}

/** 寸法線と矢印（f1→f2）。間が狭ければ矢印を外に出す */
function dimLine(f1: Vec2, f2: Vec2, st: DimStyle, value: string): Entity[] {
  const e = normalize(sub(f2, f1));
  const s = st.arrowSize * st.scale;
  const L = dist(f1, f2);
  const outside = st.arrow === 'arrow' && L < s * 2 + textWidth(value, st) * 0.2;
  if (!outside) return [seg(f1, f2), ...arrowHead(f1, mul(e, -1), st), ...arrowHead(f2, e, st)];
  return [seg(sub(f1, mul(e, s * 2)), add(f2, mul(e, s * 2))), ...arrowHead(f1, e, st), ...arrowHead(f2, mul(e, -1), st)];
}

/**
 * 長さの寸法（ang の向きに測る。水平 0、垂直 90°）・平行寸法（aligned=true。p1→p2 の向きに測る）。
 * loc は寸法線が通る点
 */
export function linearDim(p1: Vec2, p2: Vec2, loc: Vec2, ang: number, st: DimStyle, aligned = false): DimShape | null {
  const a = aligned ? angleOf(p1, p2) : ang;
  const u = polar({ x: 0, y: 0 }, 1, a);
  const n = perp(u);
  const meas = Math.abs(dot(sub(p2, p1), u));
  if (meas < 1e-9) return null;
  const f1 = add(p1, mul(n, dot(sub(loc, p1), n)));
  const f2 = add(p2, mul(n, dot(sub(loc, p2), n)));
  const value = formatDimValue(meas, st.decimals);
  const { text, center } = dimText(value, mid(f1, f2), a, st, true);
  const parts: Entity[] = [...dimLine(f1, f2, st, value), text];
  for (const x of [extLine(p1, f1, st), extLine(p2, f2, st)]) if (x) parts.push(x);
  // JWW の寸法として書けるように、寸法線・寸法値を先頭に置く
  const first = parts[0];
  parts.sort((x, y) => order(x, first) - order(y, first));
  return {
    parts,
    dimType: (aligned ? DIM_ALIGNED : DIM_LINEAR) | DIM_UNIQUE_BLOCK,
    defPoint: f2,
    textPoint: center,
    p13: p1,
    p14: p2,
    p15: { x: 0, y: 0 },
    angle: aligned ? 0 : normAngle(a),
    measurement: meas,
  };
}

/** 並べ順: 寸法線 → 寸法値 → 補助線 → 矢印 */
function order(e: Entity, first: Entity): number {
  if (e === first) return 0;
  if (e.type === 'text') return 1;
  if (e.type === 'line') return 2;
  return 3;
}

/** 長さの寸法で、水平・垂直のどちらにするか（AutoCAD と同じく、寸法線の位置で決める） */
export function autoLinearAngle(p1: Vec2, p2: Vec2, loc: Vec2): number {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  const inX = loc.x >= minX && loc.x <= maxX;
  const inY = loc.y >= minY && loc.y <= maxY;
  if (inX && !inY) return 0;
  if (inY && !inX) return Math.PI / 2;
  const w = Math.max(maxX - minX, 1e-9);
  const h = Math.max(maxY - minY, 1e-9);
  const ox = Math.max(0, Math.abs(loc.x - (minX + maxX) / 2) - w / 2) / w;
  const oy = Math.max(0, Math.abs(loc.y - (minY + maxY) / 2) - h / 2) / h;
  return oy >= ox ? 0 : Math.PI / 2;
}

/** 半径・直径の寸法。loc は寸法値の位置（円の外なら引き出す） */
export function radialDim(c: Vec2, r: number, loc: Vec2, diameter: boolean, st: DimStyle): DimShape | null {
  if (r <= 1e-12) return null;
  const d = dist(c, loc);
  const u = d < 1e-12 ? { x: 1, y: 0 } : mul(sub(loc, c), 1 / d);
  const P = add(c, mul(u, r));
  const Q = sub(c, mul(u, r));
  const outside = d > r + 1e-9;
  const value = (diameter ? '%%c' : 'R') + formatDimValue(diameter ? r * 2 : r, st.decimals);
  const ang = angleOf(c, P);
  const parts: Entity[] = [];
  const start = diameter ? Q : c;
  parts.push(seg(start, outside ? loc : P));
  const at = outside ? mid(P, loc) : mid(c, P);
  const { text, center } = dimText(value, at, ang, st, true);
  parts.push(text, ...arrowHead(P, u, st));
  if (diameter) parts.push(...arrowHead(Q, mul(u, -1), st));
  return {
    parts,
    dimType: (diameter ? DIM_DIAMETER : DIM_RADIUS) | DIM_UNIQUE_BLOCK,
    defPoint: diameter ? Q : c,
    textPoint: center,
    p13: { x: 0, y: 0 },
    p14: { x: 0, y: 0 },
    p15: P,
    angle: 0,
    measurement: diameter ? r * 2 : r,
  };
}

/** 角度の寸法（2本の線の間）。loc は円弧の寸法線が通る点。どちらの角を測るかも loc で決まる */
export function angularDim(a: [Vec2, Vec2], b: [Vec2, Vec2], loc: Vec2, st: DimStyle): DimShape | string {
  const I = lineLineIntersect(a[0], a[1], b[0], b[1]);
  if (!I) return $t`平行な線の角度は測れません`;
  const R = dist(I, loc);
  if (R < 1e-9) return $t`寸法線の位置を、2本の線の交点から離して指定してください`;
  const aL = angleOf(I, loc);
  const ta = angleOf(a[0], a[1]);
  const tb = angleOf(b[0], b[1]);
  // 線 a・b の、交点から伸びる向き（それぞれ 2 通り）の組み合わせで、loc を含む 180° 未満の角を探す
  let pick: { a0: number; a1: number; ra: number; rb: number } | null = null;
  for (const x of [ta, ta + Math.PI])
    for (const y of [tb, tb + Math.PI]) {
      if (pick) break;
      if (sweepAngle(x, y) < Math.PI - 1e-9 && angleInSweep(aL, x, y)) pick = { a0: x, a1: y, ra: x, rb: y };
      else if (sweepAngle(y, x) < Math.PI - 1e-9 && angleInSweep(aL, y, x)) pick = { a0: y, a1: x, ra: x, rb: y };
    }
  if (!pick) return $t`線の向きがそろっているため、角度を測れません`;
  const a0 = normAngle(pick.a0);
  const a1 = normAngle(pick.a1);
  const sw = sweepAngle(a0, a1);
  const parts: Entity[] = [{ ...inner(), type: 'arc', c: I, r: R, a0, a1 }];
  const exo = st.extOffset * st.scale;
  const exe = st.extBeyond * st.scale;
  for (const [ln, t] of [
    [a, pick.ra],
    [b, pick.rb],
  ] as [[Vec2, Vec2], number][]) {
    // 円弧が線から外れるときだけ、線の延長上に補助線を引く
    const u = polar({ x: 0, y: 0 }, 1, t);
    const ts = ln.map((p) => dot(sub(p, I), u));
    const far = Math.max(...ts);
    const near = Math.max(0, Math.min(...ts));
    if (R > far + 1e-9) parts.push(seg(add(I, mul(u, Math.max(0, far) + exo)), add(I, mul(u, R + exe))));
    else if (R < near - 1e-9) parts.push(seg(add(I, mul(u, near - exo)), add(I, mul(u, Math.max(0, R - exe)))));
  }
  const uniq = parts;
  const A0 = polar(I, R, a0);
  const A1 = polar(I, R, a1);
  uniq.push(...arrowHead(A0, { x: Math.sin(a0), y: -Math.cos(a0) }, st), ...arrowHead(A1, { x: -Math.sin(a1), y: Math.cos(a1) }, st));
  const am = a0 + sw / 2;
  const h = st.textHeight * st.scale;
  const { text, center } = dimText(
    formatDimValue((sw * 180) / Math.PI, st.decimals) + '%%d',
    polar(I, R + st.textGap * st.scale + h / 2, am),
    am + Math.PI / 2,
    st,
    false,
  );
  uniq.splice(1, 0, text);
  return {
    parts: uniq,
    dimType: DIM_ANGULAR | DIM_UNIQUE_BLOCK,
    defPoint: b[1],
    textPoint: center,
    p13: a[0],
    p14: a[1],
    p15: b[0],
    angle: 0,
    measurement: sw,
  };
}

/** 寸法の見た目のブロックを図面に足し、寸法の図形を作る */
/** 寸法の見た目のブロックを図面に足し、その名前を返す */
export function addDimBlock(doc: CadDocument, parts: Entity[]): string {
  let n = doc.blocks.size;
  let name: string;
  do name = `*D${++n}`;
  while (doc.getBlock(name));
  doc.blocks.set(name.toUpperCase(), { name, base: { x: 0, y: 0 }, flags: 1, entities: parts });
  return name;
}

export function makeDimension(doc: CadDocument, base: EntityBase, shape: DimShape): DimensionEntity {
  const name = addDimBlock(doc, shape.parts);
  return {
    ...base,
    type: 'dimension',
    block: name,
    dimType: shape.dimType,
    defPoint: shape.defPoint,
    textPoint: shape.textPoint,
    p13: shape.p13,
    p14: shape.p14,
    p15: shape.p15,
    angle: shape.angle,
    text: '',
    measurement: shape.measurement,
    style: 'STANDARD',
  };
}

/**
 * 直列寸法の続きのもとになる情報（長さ・平行寸法から）。
 * 2本目の補助線の点・寸法線上の点・寸法線の向き
 */
export function continueBase(e: DimensionEntity): { p: Vec2; loc: Vec2; ang: number; aligned: boolean } | null {
  const kind = e.dimType & 7;
  if (kind !== DIM_LINEAR && kind !== DIM_ALIGNED) return null;
  const v = sub(e.defPoint, e.p14);
  let ang: number;
  if (len(v) > 1e-9) ang = angleOf({ x: 0, y: 0 }, perp(v));
  else if (kind === DIM_ALIGNED) ang = angleOf(e.p13, e.p14);
  else ang = e.angle;
  return { p: e.p14, loc: e.defPoint, ang, aligned: kind === DIM_ALIGNED };
}

/** 寸法の設定を読み込む（壊れた値は既定値） */
export function sanitizeDimStyle(v: unknown): DimStyle {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const pos = (k: keyof DimStyle, min = 0): number => {
    const x = Number(o[k]);
    return Number.isFinite(x) && x >= min ? x : (DEFAULT_DIM_STYLE[k] as number);
  };
  const arrow = o.arrow === 'dot' || o.arrow === 'tick' || o.arrow === 'arrow' ? o.arrow : DEFAULT_DIM_STYLE.arrow;
  return {
    scale: pos('scale', 1e-6),
    textHeight: pos('textHeight', 1e-6),
    arrowSize: pos('arrowSize', 1e-6),
    arrow,
    extOffset: pos('extOffset'),
    extBeyond: pos('extBeyond'),
    textGap: pos('textGap'),
    decimals: Math.min(8, Math.round(pos('decimals'))),
  };
}

// ---------------------------------------------------------------------------
// 寸法の編集
// ---------------------------------------------------------------------------

/** 寸法の見た目の中の寸法値の文字（文字・複数行文字） */
function dimTexts(doc: CadDocument, e: DimensionEntity): Entity[] {
  return (doc.getBlock(e.block)?.entities ?? []).filter((x) => x.type === 'text' || x.type === 'mtext');
}

/** 寸法値の文字の中身（複数行文字の書式コードは取る） */
function plain(x: Entity): string {
  if (x.type === 'text') return x.value;
  if (x.type === 'mtext')
    return x.value
      .replace(/\\[A-OQ-Za-z][^;\\]*;/g, '')
      .replace(/\\P/g, ' ')
      .replace(/[{}]/g, '');
  return '';
}

const KIND_PREFIX: Record<number, string> = { [DIM_RADIUS]: 'R', [DIM_DIAMETER]: '%%c' };

/** 書き換える前の（測った）寸法値の文字 */
export function measuredTextOf(doc: CadDocument, e: DimensionEntity, st: DimStyle): string {
  if (e.measuredText !== undefined) return e.measuredText;
  const t = dimTexts(doc, e)[0];
  if (t && (!e.text || e.text === '<>')) return plain(t);
  const kind = e.dimType & 7;
  if (kind === DIM_ANGULAR) return formatDimValue((e.measurement * 180) / Math.PI, st.decimals) + '%%d';
  return (KIND_PREFIX[kind] ?? '') + formatDimValue(e.measurement, st.decimals);
}

/** 書き換えの指定（'' または '<>' は測った値に戻す。'<>' を含めば、そこに測った値を入れる）から、表示する文字を作る */
export function overrideText(override: string, measured: string): string {
  return override === '' || override === '<>' ? measured : override.split('<>').join(measured);
}

/** 寸法値を書き換える（AutoCAD の寸法値の優先）。どの寸法にも使える（見た目のブロックの文字だけを替える） */
export function setDimText(doc: CadDocument, e: DimensionEntity, override: string, st: DimStyle): DimensionEntity | string {
  const blk = doc.getBlock(e.block);
  if (!blk || !dimTexts(doc, e).length) return $t`この寸法には寸法値の文字が見つかりません`;
  const measured = measuredTextOf(doc, e, st);
  const value = overrideText(override, measured);
  const parts = blk.entities.map((x): Entity => {
    if (x.type === 'text') return { ...x, id: newId(), value };
    if (x.type === 'mtext') return { ...x, id: newId(), value: value.replace(/\\/g, '\\\\') };
    return x;
  });
  const out: DimensionEntity = { ...e, block: addDimBlock(doc, parts), text: override === '<>' ? '' : override, measuredText: measured };
  if (!out.text) delete out.measuredText;
  return out;
}

/** 作り直せる寸法か（長さ・平行・角度（2本の線）・直径・半径） */
export function canRebuild(e: DimensionEntity): boolean {
  const k = e.dimType & 7;
  return k === DIM_LINEAR || k === DIM_ALIGNED || k === DIM_ANGULAR || k === DIM_DIAMETER || k === DIM_RADIUS;
}

/** 今の見た目から、文字の高さと小数の桁を読み取った設定（寸法線の移動で大きさが変わらないように） */
export function inferDimStyle(doc: CadDocument, e: DimensionEntity, st: DimStyle): DimStyle {
  const t = dimTexts(doc, e)[0];
  const m = e.blockTransform;
  const k = m ? Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) : 1;
  const out = { ...st };
  if (t && (t.type === 'text' || t.type === 'mtext') && t.height > 0) out.scale = (t.height * k) / st.textHeight;
  const digits = /\d+(?:\.(\d+))?/.exec(e.measuredText ?? (t ? plain(t) : ''));
  if (digits) out.decimals = digits[1]?.length ?? 0;
  return out;
}

/** 寸法線（寸法値）の今の位置 */
function currentLoc(e: DimensionEntity, st: DimStyle): Vec2 | null {
  const k = e.dimType & 7;
  if (k === DIM_LINEAR || k === DIM_ALIGNED) return e.defPoint;
  if (k === DIM_RADIUS || k === DIM_DIAMETER) {
    const P = e.p15;
    const c = k === DIM_RADIUS ? e.defPoint : mid(e.defPoint, P);
    const r = dist(c, P);
    if (r < 1e-12) return null;
    const u = mul(sub(P, c), 1 / r);
    const proj = dot(sub(e.textPoint, c), u);
    // 円の外に寸法値があるときは、寸法値が線の中ほどにあるので、引き出した先はその倍の所
    return proj > r * 1.02 ? add(c, mul(u, 2 * proj - r)) : P;
  }
  if (k === DIM_ANGULAR) {
    const I = lineLineIntersect(e.p13, e.p14, e.p15, e.defPoint);
    if (!I) return null;
    const d = dist(I, e.textPoint);
    const R = d - (st.textGap + st.textHeight / 2) * st.scale;
    return add(I, mul(sub(e.textPoint, I), Math.max(R, d * 0.5) / Math.max(d, 1e-12)));
  }
  return null;
}

/**
 * 寸法を作り直す。loc を渡せば寸法線（寸法値）をその位置に、渡さなければ今の位置のまま。
 * 寸法値の書き換え（e.text）は引き継ぐ。作り直せない寸法は理由の文字列
 */
export function rebuildDimension(doc: CadDocument, e: DimensionEntity, st: DimStyle, loc?: Vec2): DimensionEntity | string {
  const shape = rebuildShape(e, st, loc);
  if (typeof shape === 'string') return shape;
  const measured = (shape.parts.find((x) => x.type === 'text') as TextEntity | undefined)?.value ?? '';
  const overridden = !!e.text && e.text !== '<>';
  if (overridden) {
    const v = overrideText(e.text, measured);
    for (const x of shape.parts) if (x.type === 'text') x.value = v;
  }
  const { blockTransform: _bt, measuredText: _mt, ...rest } = e;
  const out: DimensionEntity = {
    ...rest,
    block: addDimBlock(doc, shape.parts),
    dimType: shape.dimType,
    defPoint: shape.defPoint,
    textPoint: shape.textPoint,
    p13: shape.p13,
    p14: shape.p14,
    p15: shape.p15,
    angle: shape.angle,
    measurement: shape.measurement,
  };
  if (overridden) out.measuredText = measured;
  return out;
}

/** 作り直した形（仮表示にも使う） */
export function rebuildShape(e: DimensionEntity, st: DimStyle, loc?: Vec2): DimShape | string {
  if (!canRebuild(e)) return $t`この種類の寸法（座標寸法・3点の角度寸法など）は作り直せません`;
  const at = loc ?? currentLoc(e, st);
  if (!at) return $t`寸法の位置が分かりません`;
  const k = e.dimType & 7;
  let shape: DimShape | string | null;
  if (k === DIM_LINEAR) shape = linearDim(e.p13, e.p14, at, e.angle, st, false);
  else if (k === DIM_ALIGNED) shape = linearDim(e.p13, e.p14, at, 0, st, true);
  else if (k === DIM_RADIUS) shape = radialDim(e.defPoint, dist(e.defPoint, e.p15), at, false, st);
  else if (k === DIM_DIAMETER) shape = radialDim(mid(e.defPoint, e.p15), dist(e.defPoint, e.p15) / 2, at, true, st);
  else shape = angularDim([e.p13, e.p14], [e.p15, e.defPoint], at, st);
  if (!shape) return $t`長さが 0 の寸法は作り直せません`;
  return shape;
}
