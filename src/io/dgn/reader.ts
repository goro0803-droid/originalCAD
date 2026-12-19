/**
 * DGN（MicroStation V7）の読み込み。
 *
 *  - 2D・3D（3D は上から見た形。高さは捨てる）
 *  - 線・折れ線（line string）・多角形（shape）・曲線（curve）・点の列・楕円・円弧・文字・B スプライン曲線
 *  - セル（cell）・複合の線（complex chain / shape）・文字のまとまり（text node）は、中の要素を読む
 *  - 色表（color table）・レベル（1〜63 → レイヤー「1」〜「63」）・線の太さ（0〜31）・線種（0〜7）
 *  - 塗りつぶした形（属性の 0x0041）はソリッドの塗りつぶし（ハッチング）にする
 *  - 単位: 設計ファイルの頭（TCB）の「主単位あたりの副単位」「副単位あたりの UOR」と原点で、主単位の座標にする
 *  - V8（MicroStation V8 以降。中身は OLE の複合ファイル）は読めないことを知らせる
 */
import { CadDocument, key } from '../../core/document.ts';
import { baseProps, type EntityBase, type Entity } from '../../core/entities.ts';
import { arcPoints, normAngle, type Vec2 } from '../../core/geometry.ts';
import type { ImportReport } from '../dxf/reader.ts';
import { colorProps, lineweightOf } from '../pdf/convert.ts';
import { $t } from '../../i18n/index.ts';
import { DGN_ANGLE, FILL_LINKAGE, defaultColorTable, i32, LINE_STYLES, T, u16, vax, weightMm } from './common.ts';

/** 中身が DGN V7 らしいか（先頭が設計ファイルの頭 08 09 FE 02、3D は C8 09 FE 02） */
export function looksLikeDgn(b: Uint8Array): boolean {
  return b.length >= 4 && (b[0] === 0x08 || b[0] === 0xc8) && b[1] === 0x09 && b[2] === 0xfe && b[3] === 0x02;
}

/** OLE の複合ファイル（DGN V8 など） */
export const isOle = (b: Uint8Array): boolean => b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;

interface Ctx {
  dim: 2 | 3;
  /** 主単位あたりの UOR */
  k: number;
  ox: number;
  oy: number;
  colors: number[];
}

const SJIS = new TextDecoder('shift_jis', { fatal: true });

/** 文字のバイト列 → 文字列（先頭が FF FD なら 16 ビットの字、0x80 以上があれば Shift_JIS と見る） */
function decodeText(b: Uint8Array): string {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfd) {
    let s = '';
    for (let i = 2; i + 1 < b.length; i += 2) {
      const c = u16(b, i);
      if (c) s += String.fromCharCode(c);
    }
    return s;
  }
  const n = b.indexOf(0);
  const t = n >= 0 ? b.subarray(0, n) : b;
  if (t.some((v) => v >= 0x80)) {
    try {
      return SJIS.decode(t);
    } catch {
      // Shift_JIS でなければ 1 バイトの字
    }
  }
  return String.fromCharCode(...t);
}

export function readDgn(bytes: Uint8Array, fileName: string): { doc: CadDocument; report: ImportReport } {
  if (isOle(bytes)) throw new Error($t`DGN V8（MicroStation V8 以降）の図面は読めません。MicroStation で V7 形式か DXF・DWG に書き出してから開いてください`);
  if (!looksLikeDgn(bytes)) throw new Error($t`DGN V7 の図面ではありません（先頭の設計ファイルの頭がありません）`);
  const doc = new CadDocument();
  doc.fileName = fileName;
  const warnings: string[] = [];
  const counts: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  const skip = (what: string): void => {
    skipped[what] = (skipped[what] ?? 0) + 1;
  };

  // ---- 設計ファイルの頭（TCB）
  const tcbSize = (u16(bytes, 2) + 2) * 2;
  const dim: 2 | 3 = bytes[0] & 0x40 || (tcbSize > 1214 && bytes[1214] & 0x40) ? 3 : 2;
  let k = 1;
  let ox = 0;
  let oy = 0;
  let unitName = '';
  if (tcbSize >= 1264 && bytes.length >= 1264) {
    const subPerMaster = i32(bytes, 1112);
    const uorPerSub = i32(bytes, 1116);
    if (subPerMaster > 0 && uorPerSub > 0) k = subPerMaster * uorPerSub;
    unitName = String.fromCharCode(bytes[1120], bytes[1121]).replace(/[^\x21-\x7e]/g, '');
    ox = vax(bytes, 1240) / k;
    oy = vax(bytes, 1248) / k;
  }
  const ctx: Ctx = { dim, k, ox, oy, colors: defaultColorTable() };
  const P = (b: Uint8Array, o: number): Vec2 => ({
    x: i32(b, o) / k - ox,
    y: i32(b, o + 4) / k - oy,
  });
  const PD = (b: Uint8Array, o: number): Vec2 => ({
    x: vax(b, o) / k - ox,
    y: vax(b, o + 8) / k - oy,
  });
  const stride = dim === 3 ? 12 : 8;

  // ---- レイヤー・線種
  const levels = new Set<number>();
  const layerOf = (level: number): string => {
    const name = String(level || 0);
    if (!levels.has(level)) {
      levels.add(level);
      doc.ensureLayer(name, 7);
    }
    return name;
  };
  const styleName = (s: number): string => {
    if (!s) return 'CONTINUOUS';
    const st = LINE_STYLES[s];
    const name = `DGN_${s}`;
    if (!doc.lineTypes.has(key(name)))
      doc.lineTypes.set(key(name), {
        name,
        description: `DGN ${st.name}`,
        pattern: st.pattern,
      });
    return name;
  };

  const out = doc.entities;
  const push = (e: Entity): void => {
    out.push(e);
    counts[e.type] = (counts[e.type] ?? 0) + 1;
  };

  /** 塗りつぶしを集めている複合の形 */
  let fillGroup: { base: EntityBase; loop: Vec2[]; outline: boolean } | null = null;
  const endFill = (): void => {
    const g = fillGroup;
    fillGroup = null;
    if (!g) return;
    const L = g.loop;
    if (L.length > 3 && Math.hypot(L[0].x - L[L.length - 1].x, L[0].y - L[L.length - 1].y) < 1e-9) L.pop();
    if (L.length < 3) return;
    push({
      ...g.base,
      type: 'hatch',
      pattern: 'SOLID',
      solid: true,
      loops: [g.loop],
      patternLines: [],
      patternAngle: 0,
      patternScale: 1,
    });
  };

  /** 共有セルの定義の中（読まない） */
  let inSharedDef = false;
  /** 複合の線（complex chain）の中で、つなげている折れ線 */
  let chain: Extract<Entity, { type: 'polyline' }> | null = null;
  /** 複合の線・複合の形の中か */
  let inChain: 'chain' | 'shape' | null = null;
  const endChain = (): void => {
    // 複合の形は、つないだ折れ線を閉じる
    if (chain && inChain === 'shape') {
      const v = chain.vertices;
      if (v.length > 2 && Math.hypot(v[0].x - v[v.length - 1].x, v[0].y - v[v.length - 1].y) < 1e-9) v.pop();
      chain.closed = true;
    }
    chain = null;
    inChain = null;
  };
  /** B スプラインを組み立てている所 */
  let spline: {
    base: EntityBase;
    order: number;
    closed: boolean;
    poles: Vec2[];
  } | null = null;
  const endSpline = (): void => {
    const s = spline;
    spline = null;
    if (!s || s.poles.length < 2) return;
    const deg = Math.max(1, Math.min(s.order - 1, s.poles.length - 1));
    let cps = s.poles;
    let knots: number[];
    if (s.closed) {
      // 閉じた曲線: 始めの点を後ろに足し、等間隔の節点にする
      cps = [...cps, ...cps.slice(0, deg)];
      knots = Array.from({ length: cps.length + deg + 1 }, (_, i) => i);
    } else {
      const n = cps.length;
      knots = [];
      for (let i = 0; i <= deg; i++) knots.push(0);
      for (let i = 1; i < n - deg; i++) knots.push(i);
      for (let i = 0; i <= deg; i++) knots.push(n - deg);
    }
    push({
      ...s.base,
      type: 'spline',
      degree: deg,
      controlPoints: cps,
      knots,
      weights: cps.map(() => 1),
      fitPoints: [],
      closed: false,
    });
  };

  let p = tcbSize;
  let elems = 0;
  while (p + 4 <= bytes.length) {
    if (bytes[p] === 0xff && bytes[p + 1] === 0xff) break;
    const size = (u16(bytes, p + 2) + 2) * 2;
    if (size < 4 || p + size > bytes.length) {
      warnings.push($t`ファイルの途中（${p} バイト目）で要素が壊れていたので、そこまでを読みました`);
      break;
    }
    const b = bytes.subarray(p, p + size);
    p += size;
    elems++;
    const type = b[1] & 0x7f;
    const deleted = (b[1] & 0x80) !== 0;
    const complex = (b[0] & 0x80) !== 0;
    const level = b[0] & 0x3f;
    if (deleted) continue;
    // 複合のまとまりが終わった
    if (!complex) {
      inSharedDef = false;
      endChain();
      if (fillGroup) endFill();
      if (spline && type !== T.BSPLINE_POLE && type !== T.BSPLINE_KNOT && type !== T.BSPLINE_WEIGHT) endSpline();
    }
    if (type === T.GROUP_DATA && level === 1 && size >= 806) {
      // 色表: 38 バイト目に背景（255 番）、41 バイト目から 0〜254 番
      const c: number[] = [];
      for (let i = 0; i < 255; i++) c.push((b[41 + i * 3] << 16) | (b[42 + i * 3] << 8) | b[43 + i * 3]);
      c.push((b[38] << 16) | (b[39] << 8) | b[40]);
      ctx.colors = c;
      continue;
    }
    if (
      type === T.TCB ||
      type === T.DIGITIZER ||
      type === T.LEVEL_SYMBOLOGY ||
      type === T.GROUP_DATA ||
      type === T.APPLICATION ||
      type === T.CELL_LIBRARY ||
      type === T.TAG_VALUE
    )
      continue;
    if (size < 36) continue;
    if (inSharedDef && complex) continue;

    // ---- 見た目
    const sym = u16(b, 34);
    const props = u16(b, 32);
    const color = (sym >> 8) & 0xff;
    const weight = (sym >> 3) & 0x1f;
    const style = sym & 7;
    const base: EntityBase = {
      ...baseProps(layerOf(level)),
      ...colorProps(ctx.colors[color] ?? 0),
      lineType: styleName(style),
      lineWeight: lineweightOf(weightMm(weight)),
    };
    // 塗りつぶしの印（属性の結び付け）
    let fillColor: number | null = null;
    if (props & 0x0800) {
      const a = 32 + u16(b, 30) * 2;
      for (let i = a; i + 9 < size; i += 2) {
        if (FILL_LINKAGE.slice(0, 4).every((v, j) => b[i + j] === v)) {
          fillColor = b[i + 8];
          break;
        }
      }
    }
    /** 塗りつぶしと同じ色の輪郭は、塗りつぶしだけにする */
    const outlineToo = (fill: number | null): boolean => fill === null || fill !== color;
    const inFill = fillGroup !== null && complex && !fillGroup.outline;
    const fillBase = (): EntityBase => ({
      ...base,
      ...colorProps(ctx.colors[fillColor ?? color] ?? 0),
      lineType: 'CONTINUOUS',
    });

    switch (type) {
      case T.LINE: {
        const a = P(b, 36);
        const e = P(b, 36 + stride);
        if (fillGroup && complex) fillGroup.loop.push(a, e);
        if (inFill) break;
        if (Math.hypot(a.x - e.x, a.y - e.y) < 1e-12) push({ ...base, type: 'point', p: a });
        else push({ ...base, type: 'line', p1: a, p2: e });
        break;
      }
      case T.LINE_STRING:
      case T.SHAPE:
      case T.CURVE:
      case T.POINT_STRING: {
        const n = u16(b, 36);
        const pts: Vec2[] = [];
        for (let i = 0; i < n && 38 + (i + 1) * stride <= size; i++) pts.push(P(b, 38 + i * stride));
        if (type === T.POINT_STRING) {
          for (const q of pts) push({ ...base, type: 'point', p: q });
          break;
        }
        let vs = pts;
        if (type === T.CURVE && vs.length >= 6) vs = vs.slice(2, vs.length - 2);
        const closed = type === T.SHAPE;
        if (closed && vs.length > 2 && Math.hypot(vs[0].x - vs[vs.length - 1].x, vs[0].y - vs[vs.length - 1].y) < 1e-9) vs = vs.slice(0, -1);
        if (fillGroup && complex) fillGroup.loop.push(...(fillGroup.loop.length ? vs.slice(1) : vs));
        if (vs.length < 2 || inFill) break;
        if (closed && fillColor !== null) {
          push({
            ...fillBase(),
            type: 'hatch',
            pattern: 'SOLID',
            solid: true,
            loops: [vs],
            patternLines: [],
            patternAngle: 0,
            patternScale: 1,
          });
          if (!outlineToo(fillColor)) break;
        }
        // 複合の線の中で前の折れ線の終わりから続くなら、1 本につなぐ
        if (chain && inChain && complex && type === T.LINE_STRING) {
          const last = chain.vertices[chain.vertices.length - 1];
          if (Math.hypot(last.x - vs[0].x, last.y - vs[0].y) < 1e-9) {
            chain.vertices.push(...vs.slice(1).map((q) => ({ x: q.x, y: q.y, bulge: 0 })));
            break;
          }
        }
        if (vs.length === 2 && !closed) push({ ...base, type: 'line', p1: vs[0], p2: vs[1] });
        else {
          const pl: Extract<Entity, { type: 'polyline' }> = {
            ...base,
            type: 'polyline',
            vertices: vs.map((q) => ({ x: q.x, y: q.y, bulge: 0 })),
            closed,
            width: 0,
          };
          push(pl);
          if (inChain && complex && type === T.LINE_STRING) chain = pl;
        }
        break;
      }
      case T.ELLIPSE:
      case T.ARC: {
        const isArc = type === T.ARC;
        let o = 36;
        let start = 0;
        let sweep = 2 * Math.PI;
        if (isArc) {
          start = i32(b, 36) * DGN_ANGLE;
          const raw = i32(b, 40) >>> 0;
          const sw = raw & 0x80000000 ? -(raw & 0x7fffffff) : raw;
          sweep = sw === 0 ? 2 * Math.PI : sw * DGN_ANGLE;
          o = 44;
        }
        const a = vax(b, o) / k;
        const c2 = vax(b, o + 8) / k;
        let rot = 0;
        let co: number;
        if (dim === 2) {
          rot = i32(b, o + 16) * DGN_ANGLE;
          co = o + 20;
        } else {
          // 3D: 回転は四元数（上から見た回転だけを使う）
          const w = i32(b, o + 16);
          const z = i32(b, o + 28);
          rot = 2 * Math.atan2(z, w);
          co = o + 32;
        }
        const c = PD(b, co);
        if (!(a > 0) || !(c2 > 0)) break;
        const full = Math.abs(Math.abs(sweep) - 2 * Math.PI) < 1e-9;
        if (Math.abs(a - c2) <= 1e-9 * Math.max(a, c2)) {
          if (full) {
            if (fillColor !== null)
              push({
                ...fillBase(),
                type: 'hatch',
                pattern: 'SOLID',
                solid: true,
                loops: [arcPoints(c, a, 0, 2 * Math.PI)],
                patternLines: [],
                patternAngle: 0,
                patternScale: 1,
              });
            if (outlineToo(fillColor)) push({ ...base, type: 'circle', c, r: a });
          } else {
            const s0 = start + rot;
            const s1 = s0 + sweep;
            const [a0, a1] = sweep > 0 ? [s0, s1] : [s1, s0];
            if (fillGroup && complex) fillGroup.loop.push(...arcPoints(c, a, s0, sweep));
            if (inFill) break;
            push({
              ...base,
              type: 'arc',
              c,
              r: a,
              a0: normAngle(a0),
              a1: normAngle(a1),
            });
          }
          break;
        }
        // 楕円: 長い方を長軸に
        let major = { x: a * Math.cos(rot), y: a * Math.sin(rot) };
        let ratio = c2 / a;
        let t0 = start;
        let t1 = start + sweep;
        if (c2 > a) {
          major = { x: -c2 * Math.sin(rot), y: c2 * Math.cos(rot) };
          ratio = a / c2;
          t0 -= Math.PI / 2;
          t1 -= Math.PI / 2;
        }
        if (sweep < 0) [t0, t1] = [t1, t0];
        push({
          ...base,
          type: 'ellipse',
          c,
          major,
          ratio,
          t0: full ? 0 : normAngle(t0),
          t1: full ? 2 * Math.PI : normAngle(t1),
        });
        break;
      }
      case T.TEXT: {
        let o: number;
        let rot: number;
        if (dim === 2) {
          rot = i32(b, 46) * DGN_ANGLE;
          o = 50;
        } else {
          const w = i32(b, 46);
          const z = i32(b, 58);
          rot = 2 * Math.atan2(z, w);
          o = 62;
        }
        const pos = { x: i32(b, o) / k - ox, y: i32(b, o + 4) / k - oy };
        const nOff = o + stride;
        const n = b[nOff];
        const text = decodeText(b.subarray(nOff + 2, Math.min(size, nOff + 2 + n)));
        const height = (i32(b, 42) / k) * (6 / 1000);
        const width = (i32(b, 38) / k) * (6 / 1000);
        if (!text.trim() || !(height > 0)) break;
        push({
          ...base,
          lineType: 'BYLAYER',
          type: 'text',
          p: pos,
          height,
          rotation: normAngle(rot),
          value: text,
          widthFactor: width > 0 ? Math.round((width / height) * 1000) / 1000 : 1,
          oblique: 0,
          hAlign: 0,
          vAlign: 0,
          style: 'STANDARD',
        });
        break;
      }
      case T.COMPLEX_SHAPE:
        inChain = 'shape';
        if (fillColor !== null)
          fillGroup = {
            base: fillBase(),
            loop: [],
            outline: fillColor !== color,
          };
        break;
      case T.COMPLEX_CHAIN:
        inChain = 'chain';
        break;
      case T.CELL_HEADER:
      case T.TEXT_NODE:
      case T.SURFACE:
      case T.SOLID:
        // 中の要素を読む
        break;
      case T.BSPLINE_CURVE: {
        endSpline();
        const f = b[36];
        spline = {
          base,
          order: (f & 0x0f) + 2,
          closed: (f & 0x80) !== 0,
          poles: [],
        };
        break;
      }
      case T.BSPLINE_POLE: {
        const n = u16(b, 36);
        for (let i = 0; i < n && 38 + (i + 1) * stride <= size; i++) spline?.poles.push(P(b, 38 + i * stride));
        if (!spline) {
          const vs: Vec2[] = [];
          for (let i = 0; i < n && 38 + (i + 1) * stride <= size; i++) vs.push(P(b, 38 + i * stride));
          if (vs.length >= 2)
            push({
              ...base,
              type: 'polyline',
              vertices: vs.map((q) => ({ ...q, bulge: 0 })),
              closed: false,
              width: 0,
            });
        }
        break;
      }
      case T.BSPLINE_KNOT:
      case T.BSPLINE_WEIGHT:
        break;
      case T.SHARED_CELL_DEF:
        inSharedDef = true;
        skip($t`共有セル`);
        break;
      case T.SHARED_CELL:
        skip($t`共有セル`);
        break;
      case T.DIMENSION:
        skip($t`寸法`);
        break;
      case T.CONE:
      case T.BSPLINE_SURFACE:
      case T.BSPLINE_BOUNDARY:
        skip($t`立体の面`);
        break;
      default:
        skip($t`種類 ${type} の要素`);
    }
  }
  endFill();
  endSpline();
  endChain();

  if (!out.length) throw new Error($t`この DGN には、読める図形がありません`);
  warnings.unshift($t`${dim === 3 ? '3D' : '2D'} の設計ファイル。主単位${unitName ? `（${unitName}）` : ''}あたり ${k} 単位（UOR）で、主単位の座標にしました`);
  warnings.push($t`レベル ${levels.size} 個を、レイヤー（名前はレベルの番号）にしました`);
  if (dim === 3) warnings.push($t`3D の図面は、上から見た形（高さを捨てた形）で読み込みました`);
  for (const [what, n] of Object.entries(skipped)) warnings.push($t`${what} ${n} 個は読み込んでいません`);
  const report: ImportReport = {
    format: 'DGN',
    version: dim === 3 ? 'V7 3D' : 'V7 2D',
    encoding: 'Shift_JIS',
    counts,
    unsupported: skipped,
    warnings,
  };
  void elems;
  return { doc, report };
}
