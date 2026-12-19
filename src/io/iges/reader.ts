/**
 * IGES（.igs・.iges）の読み込み。2D の線の部分だけ。
 *
 *  - 線（110）・円弧（100）・楕円（104 の 1 番）・折れ線と点の列（106）・点（116）・パラメトリック スプライン（112）・
 *    B スプライン曲線（126）・注記の文字（212）・引出線の矢印（214）
 *  - 複合曲線（102）は中の曲線を読む。部品（308）の配置（408）は、部品の中の図形を置いた所に読む
 *  - 変換行列（124）を掛ける。3D の図形は、上から見た形（z を捨てた形）にする
 *  - 色（1〜8 と 314 の色の定義）・線種（1〜5）・線の太さ・レベル（→ レイヤー。406 の 3 番に名前があればその名前）
 *  - 面・立体（曲面・トリム面・ソリッドなど）と、面の上の曲線（パラメーター空間の曲線）は読まない
 */
import { CadDocument, key } from '../../core/document.ts';
import { baseProps, type Entity, type EntityBase } from '../../core/entities.ts';
import { normAngle, type Vec2 } from '../../core/geometry.ts';
import type { ImportReport } from '../dxf/reader.ts';
import { colorProps, lineweightOf } from '../pdf/convert.ts';
import { $t } from '../../i18n/index.ts';
import { IGES_COLORS, IGES_FONTS, IGES_UNITS, num, parseParams, type Param } from './common.ts';

/** 中身が IGES らしいか（1 行目の 73 文字目が S、続く番号が 1） */
export function looksLikeIges(b: Uint8Array): boolean {
  const head = new TextDecoder('latin1').decode(b.subarray(0, 82));
  return head.length >= 80 && /^S\s*0*1$/.test(head.slice(72, 80).trimEnd());
}

interface DirEntry {
  /** 目録の行番号（1 行目） */
  de: number;
  type: number;
  pStart: number;
  pCount: number;
  font: number;
  level: number;
  matrix: number;
  status: string;
  weight: number;
  color: number;
  form: number;
}

/** 3 × 4 の変換行列（回転・拡大の 3 × 3 と、移動） */
interface Mat3 {
  r: number[];
  t: number[];
}

const IDENT: Mat3 = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

function mul(a: Mat3, b: Mat3): Mat3 {
  const r: number[] = [];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) r.push(a.r[i * 3] * b.r[j] + a.r[i * 3 + 1] * b.r[3 + j] + a.r[i * 3 + 2] * b.r[6 + j]);
  const t = [0, 1, 2].map((i) => a.r[i * 3] * b.t[0] + a.r[i * 3 + 1] * b.t[1] + a.r[i * 3 + 2] * b.t[2] + a.t[i]);
  return { r, t };
}

const apply3 = (m: Mat3, x: number, y: number, z = 0): Vec2 => ({
  x: m.r[0] * x + m.r[1] * y + m.r[2] * z + m.t[0],
  y: m.r[3] * x + m.r[4] * y + m.r[5] * z + m.t[1],
});
/** 向き（移動なし）の xy */
const vec3 = (m: Mat3, x: number, y: number, z = 0): Vec2 => ({ x: m.r[0] * x + m.r[1] * y + m.r[2] * z, y: m.r[3] * x + m.r[4] * y + m.r[5] * z });

const SJIS = new TextDecoder('shift_jis', { fatal: true });

/** バイトを 1 文字ずつの文字列に（TextDecoder の latin1 は windows-1252 なので使わない） */
function binaryString(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}

/** 文字列（バイトを 1 文字ずつにしたもの）→ 文字。0x80 以上があれば Shift_JIS と見る */
function decodeStr(s: string): string {
  if (!/[\x80-\xff]/.test(s)) return s;
  const b = Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
  try {
    return SJIS.decode(b);
  } catch {
    return s;
  }
}

/** 面・立体の種類（読まない） */
const SURFACES = new Set([108, 114, 118, 120, 122, 128, 140, 141, 142, 143, 144, 150, 152, 154, 156, 158, 160, 162, 164, 168, 180, 182, 184, 186, 190, 192, 194, 196, 198, 502, 504, 508, 510, 514]);
/** 図形でない種類（色・行列・属性・表示など） */
const NON_GRAPHIC = new Set([124, 125, 302, 304, 306, 308, 310, 312, 314, 316, 320, 322, 402, 404, 406, 410, 412, 414, 416, 418, 420, 422, 430]);

export function readIges(bytes: Uint8Array, fileName: string): { doc: CadDocument; report: ImportReport } {
  const text = binaryString(bytes);
  let lines = text.split(/\r?\n|\r/);
  // 改行のないファイル（80 文字ずつ続けて書いたもの）
  if (lines.length <= 2 && text.length >= 160) {
    lines = [];
    for (let i = 0; i + 80 <= text.length; i += 80) lines.push(text.slice(i, i + 80));
  }
  const sec: Record<string, string[]> = { S: [], G: [], D: [], P: [], T: [] };
  for (const l of lines) {
    if (l.length < 73) continue;
    const c = l[72].toUpperCase();
    if (c === 'C' || c === 'B') throw new Error($t`圧縮した IGES（C 区画）・バイナリの IGES は読めません`);
    sec[c]?.push(l.padEnd(80));
  }
  if (!sec.D.length || !sec.P.length) throw new Error($t`IGES の図形の目録（D）か値（P）がありません`);

  // ---- 全体の設定（G）
  const gText = sec.G.map((l) => l.slice(0, 72)).join('');
  let pd = ',';
  let rd = ';';
  const m1 = /^\s*1H(.)/i.exec(gText);
  if (m1) pd = m1[1];
  const m2 = new RegExp(`^\\s*(?:1H.|)\\${pd}\\s*1H(.)`, 'i').exec(gText);
  if (m2) rd = m2[1];
  const G = parseParams(gText, pd, rd);
  const unitFlag = num(G[13], 2);
  const unit = IGES_UNITS[unitFlag] ?? IGES_UNITS[2];
  const gradations = Math.max(1, num(G[15], 1));
  const maxWidth = num(G[16], 0);
  const system = decodeStr(String(G[4] ?? '')).trim();
  const igesVer = num(G[22], 0);

  // ---- 目録（D）
  const dir = new Map<number, DirEntry>();
  const f = (l: string, i: number): string => l.slice(i * 8, i * 8 + 8);
  const fi = (l: string, i: number): number => {
    const v = parseInt(f(l, i), 10);
    return Number.isFinite(v) ? v : 0;
  };
  for (let i = 0; i + 1 < sec.D.length; i += 2) {
    const a = sec.D[i];
    const b = sec.D[i + 1];
    const de = parseInt(a.slice(73, 80), 10) || i + 1;
    dir.set(de, {
      de,
      type: fi(a, 0),
      pStart: fi(a, 1),
      font: fi(a, 3),
      level: fi(a, 4),
      matrix: fi(a, 6),
      status: f(a, 8).replace(/ /g, '0').padStart(8, '0'),
      weight: fi(b, 1),
      color: fi(b, 2),
      pCount: fi(b, 3),
      form: fi(b, 4),
    });
  }

  // ---- 値（P）: 行番号 → 1〜64 文字目
  const pLines = new Map<number, string>();
  for (const l of sec.P) pLines.set(parseInt(l.slice(73, 80), 10), l.slice(0, 64));
  const pCache = new Map<number, Param[]>();
  const params = (d: DirEntry): Param[] => {
    let p = pCache.get(d.de);
    if (p) return p;
    let s = '';
    for (let i = 0; i < Math.max(1, d.pCount); i++) s += pLines.get(d.pStart + i) ?? '';
    p = parseParams(s, pd, rd);
    pCache.set(d.de, p);
    return p;
  };

  const doc = new CadDocument();
  doc.fileName = fileName;
  doc.header.insUnits = unit.ins;
  const warnings: string[] = [];
  const counts: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  const skip = (what: string): void => {
    skipped[what] = (skipped[what] ?? 0) + 1;
  };

  // ---- レベルの名前（406 の 3 番）・ほかの図形から指される図形
  const levelNames = new Map<number, string>();
  const inSubfigure = new Set<number>();
  const inComposite = new Set<number>();
  const onSurface = new Set<number>();
  for (const d of dir.values()) {
    const p = params(d);
    if (d.type === 406 && d.form === 3 && d.level > 0) {
      const name = typeof p[3] === 'string' ? decodeStr(p[3]).trim() : '';
      if (name) levelNames.set(d.level, name);
    } else if (d.type === 308) {
      const n = num(p[3]);
      for (let i = 0; i < n; i++) inSubfigure.add(num(p[4 + i]));
    } else if (d.type === 102) {
      const n = num(p[1]);
      for (let i = 0; i < n; i++) inComposite.add(num(p[2 + i]));
    } else if (d.type === 142) {
      // 面の上の曲線: パラメーター空間の曲線（B）は読まない。モデル空間の曲線（C）は読む
      onSurface.add(num(p[3]));
    } else if (d.type === 144 || d.type === 143 || d.type === 141) {
      // 面の境界: 面と一緒に扱う図形
      for (const v of p.slice(1)) if (typeof v === 'number' && dir.get(v)?.type === 142) onSurface.add(v);
    }
  }

  // ---- 見た目
  const layers = new Set<string>();
  const layerOf = (level: number): string => {
    const name = level > 0 ? (levelNames.get(level) ?? String(level)) : '0';
    if (!layers.has(name)) {
      layers.add(name);
      doc.ensureLayer(name, 7);
    }
    return name;
  };
  const colorOf = (c: number): number => {
    if (c > 0) return IGES_COLORS[c] ?? 0;
    if (c < 0) {
      const d = dir.get(-c);
      if (d?.type === 314) {
        const p = params(d);
        const v = (x: Param): number => Math.max(0, Math.min(255, Math.round((num(x) / 100) * 255)));
        return (v(p[1]) << 16) | (v(p[2]) << 8) | v(p[3]);
      }
    }
    return 0;
  };
  const fontOf = (n: number): string => {
    const ft = IGES_FONTS[n];
    if (!ft) return 'CONTINUOUS';
    if (!doc.lineTypes.has(key(ft.name))) doc.lineTypes.set(key(ft.name), { name: ft.name, description: `IGES ${ft.label}`, pattern: ft.pattern });
    return ft.name;
  };
  const baseOf = (d: DirEntry): EntityBase => {
    const b: EntityBase = { ...baseProps(layerOf(d.level)), ...colorProps(colorOf(d.color)), lineType: fontOf(d.font) };
    if (d.weight > 0 && maxWidth > 0) b.lineWeight = lineweightOf(((d.weight * maxWidth) / gradations) * unit.mm);
    return b;
  };

  const out = doc.entities;
  const push = (e: Entity): void => {
    out.push(e);
    counts[e.type] = (counts[e.type] ?? 0) + 1;
  };

  /** 図形の変換行列（124 の連なり） */
  const matrixOf = (ptr: number, depth = 0): Mat3 => {
    if (ptr <= 0 || depth > 16) return IDENT;
    const d = dir.get(ptr);
    if (!d || d.type !== 124) return IDENT;
    const p = params(d);
    const v = (i: number): number => num(p[i]);
    const m: Mat3 = { r: [v(1), v(2), v(3), v(5), v(6), v(7), v(9), v(10), v(11)], t: [v(4), v(8), v(12)] };
    return mul(matrixOf(d.matrix, depth + 1), m);
  };

  /** 定義の空間の楕円（中心 c・軸 u・v、媒介変数 t0〜t1）を、行列を掛けて図形に */
  const conic = (base: EntityBase, m: Mat3, c: Vec2, zt: number, a: number, b: number, t0: number, t1: number, full: boolean): void => {
    const C = apply3(m, c.x, c.y, zt);
    const u = vec3(m, a, 0);
    const v = vec3(m, 0, b);
    const lu = Math.hypot(u.x, u.y);
    const lv = Math.hypot(v.x, v.y);
    const cr = u.x * v.y - u.y * v.x;
    const perp = Math.abs(u.x * v.x + u.y * v.y) <= 1e-9 * Math.max(lu * lv, 1e-30);
    if (lu < 1e-12 || lv < 1e-12) return;
    if (!perp) {
      // 直交しない（斜めから見た円など）: 折れ線に
      const sw = full ? 2 * Math.PI : t1 - t0;
      const n = Math.max(8, Math.ceil((Math.abs(sw) / (2 * Math.PI)) * 96));
      const pts = Array.from({ length: n + 1 }, (_, i) => {
        const t = t0 + (sw * i) / n;
        return { x: C.x + u.x * Math.cos(t) + v.x * Math.sin(t), y: C.y + u.y * Math.cos(t) + v.y * Math.sin(t), bulge: 0 };
      });
      if (full) pts.pop();
      push({ ...base, type: 'polyline', vertices: pts, closed: full, width: 0 });
      return;
    }
    // p(t) = C + U cos s + V sin s（V は U を左に 90° 回した向き）に直す
    let U = u;
    let s0 = t0;
    let s1 = t1;
    let ratio = lv / lu;
    if (lv > lu) {
      U = v;
      ratio = lu / lv;
      if (cr > 0) {
        s0 = t0 - Math.PI / 2;
        s1 = t1 - Math.PI / 2;
      } else {
        s0 = Math.PI / 2 - t1;
        s1 = Math.PI / 2 - t0;
      }
    } else if (cr < 0) {
      s0 = -t1;
      s1 = -t0;
    }
    if (Math.abs(ratio - 1) < 1e-9) {
      const r = Math.hypot(U.x, U.y);
      if (full) push({ ...base, type: 'circle', c: C, r });
      else {
        const rot = Math.atan2(U.y, U.x);
        push({ ...base, type: 'arc', c: C, r, a0: normAngle(s0 + rot), a1: normAngle(s1 + rot) });
      }
      return;
    }
    push({ ...base, type: 'ellipse', c: C, major: { x: U.x, y: U.y }, ratio, t0: full ? 0 : normAngle(s0), t1: full ? 2 * Math.PI : normAngle(s1) });
  };

  const polyline = (base: EntityBase, pts: Vec2[], closed = false): void => {
    // 続けて同じ点は 1 つに
    const v: Vec2[] = [];
    for (const p of pts) if (!v.length || Math.hypot(p.x - v[v.length - 1].x, p.y - v[v.length - 1].y) > 1e-12) v.push(p);
    if (closed && v.length > 2 && Math.hypot(v[0].x - v[v.length - 1].x, v[0].y - v[v.length - 1].y) < 1e-12) v.pop();
    if (v.length < 2) {
      if (v.length === 1) push({ ...base, type: 'point', p: v[0] });
      return;
    }
    if (v.length === 2 && !closed) push({ ...base, type: 'line', p1: v[0], p2: v[1] });
    else push({ ...base, type: 'polyline', vertices: v.map((q) => ({ x: q.x, y: q.y, bulge: 0 })), closed, width: 0 });
  };

  /** 図形を読む（outer は外側の変換。部品の配置など） */
  const emit = (de: number, outer: Mat3, depth: number): void => {
    const d = dir.get(de);
    if (!d || depth > 16) return;
    const p = params(d);
    const m = mul(outer, matrixOf(d.matrix));
    const base = baseOf(d);
    switch (d.type) {
      case 110: {
        const a = apply3(m, num(p[1]), num(p[2]), num(p[3]));
        const b = apply3(m, num(p[4]), num(p[5]), num(p[6]));
        if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-12) push({ ...base, type: 'point', p: a });
        else push({ ...base, type: 'line', p1: a, p2: b });
        break;
      }
      case 100: {
        const zt = num(p[1]);
        const c = { x: num(p[2]), y: num(p[3]) };
        const s = { x: num(p[4]), y: num(p[5]) };
        const e = { x: num(p[6]), y: num(p[7]) };
        const r = Math.hypot(s.x - c.x, s.y - c.y);
        if (!(r > 0)) break;
        const t0 = Math.atan2(s.y - c.y, s.x - c.x);
        let t1 = Math.atan2(e.y - c.y, e.x - c.x);
        const full = Math.hypot(s.x - e.x, s.y - e.y) <= 1e-9 * Math.max(r, 1);
        if (t1 <= t0) t1 += 2 * Math.PI;
        conic(base, m, c, zt, r, r, t0, full ? t0 + 2 * Math.PI : t1, full);
        break;
      }
      case 104: {
        const [A, B, C, D, E, F] = [1, 2, 3, 4, 5, 6].map((i) => num(p[i]));
        const zt = num(p[7]);
        if (Math.abs(B) > 1e-12 * (Math.abs(A) + Math.abs(C)) || Math.abs(D) > 1e-12 || Math.abs(E) > 1e-12 || !(A * C > 0) || !(-F / A > 0)) {
          skip($t`双曲線・放物線・傾いた円錐曲線`);
          break;
        }
        const a = Math.sqrt(-F / A);
        const b = Math.sqrt(-F / C);
        const s = { x: num(p[8]), y: num(p[9]) };
        const e = { x: num(p[10]), y: num(p[11]) };
        const t0 = Math.atan2(s.y / b, s.x / a);
        let t1 = Math.atan2(e.y / b, e.x / a);
        const full = Math.hypot(s.x - e.x, s.y - e.y) <= 1e-9 * Math.max(a, b);
        if (t1 <= t0) t1 += 2 * Math.PI;
        conic(base, m, { x: 0, y: 0 }, zt, a, b, t0, full ? t0 + 2 * Math.PI : t1, full);
        break;
      }
      case 106: {
        const ip = num(p[1], 1);
        const n = num(p[2]);
        const pts: Vec2[] = [];
        if (ip === 1) {
          const zt = num(p[3]);
          for (let i = 0; i < n; i++) pts.push(apply3(m, num(p[4 + i * 2]), num(p[5 + i * 2]), zt));
        } else {
          const st = ip === 3 ? 6 : 3;
          for (let i = 0; i < n; i++) pts.push(apply3(m, num(p[3 + i * st]), num(p[4 + i * st]), num(p[5 + i * st])));
        }
        const form = d.form;
        if (form >= 1 && form <= 3) for (const q of pts) push({ ...base, type: 'point', p: q });
        else if (form >= 31 && form <= 38) {
          // 断面の線: 2 点ずつ 1 本
          for (let i = 0; i + 1 < pts.length; i += 2) polyline(base, [pts[i], pts[i + 1]]);
        } else if (form === 40) {
          // 寸法の補助線: 初めの 2 点の間はすきま
          polyline(base, pts.slice(1));
        } else polyline(base, pts, form === 63);
        break;
      }
      case 112: {
        // パラメトリック スプライン: 各区間の 3 次式を点にする
        const n = num(p[4]);
        const bp = Array.from({ length: n + 1 }, (_, i) => num(p[5 + i]));
        const c0 = 5 + n + 1;
        const pts: Vec2[] = [];
        for (let k = 0; k < n; k++) {
          const o = c0 + k * 12;
          const cx = [num(p[o]), num(p[o + 1]), num(p[o + 2]), num(p[o + 3])];
          const cy = [num(p[o + 4]), num(p[o + 5]), num(p[o + 6]), num(p[o + 7])];
          const cz = [num(p[o + 8]), num(p[o + 9]), num(p[o + 10]), num(p[o + 11])];
          const len = bp[k + 1] - bp[k];
          for (let j = k ? 1 : 0; j <= 12; j++) {
            const s = (len * j) / 12;
            const ev = (q: number[]): number => q[0] + s * (q[1] + s * (q[2] + s * q[3]));
            pts.push(apply3(m, ev(cx), ev(cy), ev(cz)));
          }
        }
        polyline(base, pts);
        break;
      }
      case 126: {
        const K = num(p[1]);
        const M = num(p[2]);
        const n = K + 1;
        const rational = num(p[5]) === 0;
        const knots = Array.from({ length: n + M + 1 }, (_, i) => num(p[7 + i]));
        const wOff = 7 + n + M + 1;
        const weights = Array.from({ length: n }, (_, i) => (rational ? num(p[wOff + i], 1) : 1));
        const cOff = wOff + n;
        const cps = Array.from({ length: n }, (_, i) => apply3(m, num(p[cOff + i * 3]), num(p[cOff + i * 3 + 1]), num(p[cOff + i * 3 + 2])));
        if (M <= 1) polyline(base, cps);
        else if (n > M) push({ ...base, type: 'spline', degree: M, controlPoints: cps, knots, weights, fitPoints: [], closed: false });
        break;
      }
      case 116:
        push({ ...base, type: 'point', p: apply3(m, num(p[1]), num(p[2]), num(p[3])) });
        break;
      case 212: {
        const ns = num(p[1]);
        let o = 2;
        for (let i = 0; i < ns; i++) {
          const nc = num(p[o]);
          const wt = num(p[o + 1]);
          const ht = num(p[o + 2]);
          const sl = num(p[o + 4], Math.PI / 2);
          const ang = num(p[o + 5]);
          const vh = num(p[o + 7]);
          const at = apply3(m, num(p[o + 8]), num(p[o + 9]), num(p[o + 10]));
          const raw = typeof p[o + 11] === 'string' ? (p[o + 11] as string) : String(p[o + 11] ?? '');
          o += 12;
          const value = decodeStr(raw.slice(0, Math.max(nc, raw.length))).replace(/\s+$/, '');
          if (!value || !(ht > 0)) continue;
          // 向きと大きさは行列を掛けた向きで
          const dirv = vec3(m, Math.cos(ang), Math.sin(ang));
          const upv = vec3(m, -Math.sin(ang), Math.cos(ang));
          const sc = Math.hypot(upv.x, upv.y) || 1;
          const h = ht * sc;
          const natural = [...value].reduce((a, ch) => a + (ch.codePointAt(0)! < 0x1100 || /[\uff61-\uff9f]/.test(ch) ? 0.5 : 1), 0) * h;
          const wf = wt > 0 && natural > 0 ? Math.round(((wt * Math.hypot(dirv.x, dirv.y)) / natural) * 1000) / 1000 : 1;
          push({
            ...base,
            lineType: 'BYLAYER',
            type: 'text',
            p: at,
            height: h,
            rotation: normAngle(Math.atan2(dirv.y, dirv.x)),
            value,
            widthFactor: wf > 0.05 && wf < 20 ? wf : 1,
            oblique: Math.abs(sl - Math.PI / 2) > 1e-6 ? Math.PI / 2 - sl : 0,
            hAlign: 0,
            vAlign: 0,
            style: 'STANDARD',
            ...(vh === 1 ? { vertical: 'font' as const } : {}),
          });
        }
        break;
      }
      case 214: {
        // 引出線（矢印）: 矢の先から折れ線、先に矢じり
        const n = num(p[1]);
        const ah = num(p[2]);
        const aw = num(p[3]);
        const zt = num(p[4]);
        const head = apply3(m, num(p[5]), num(p[6]), zt);
        const pts = [head];
        for (let i = 0; i < n; i++) pts.push(apply3(m, num(p[7 + i * 2]), num(p[8 + i * 2]), zt));
        polyline(base, pts);
        if (pts.length >= 2 && ah > 0) {
          const dx = pts[1].x - head.x;
          const dy = pts[1].y - head.y;
          const L = Math.hypot(dx, dy) || 1;
          const ux = dx / L;
          const uy = dy / L;
          const sc = Math.hypot(vec3(m, 1, 0).x, vec3(m, 1, 0).y) || 1;
          const h = ah * sc;
          const w = (aw * sc) / 2;
          const l = { x: head.x + ux * h - uy * w, y: head.y + uy * h + ux * w };
          const r = { x: head.x + ux * h + uy * w, y: head.y + uy * h - ux * w };
          if (d.form === 3 || d.form === 6) push({ ...base, type: 'solid', pts: [head, l, r, r] });
          else polyline(base, [l, head, r]);
        }
        break;
      }
      case 408: {
        // 部品の配置: 部品の中の図形を、尺度 → 移動 → この図形の行列 の順に掛けて置く
        const def = dir.get(num(p[1]));
        if (!def || def.type !== 308) break;
        const s = num(p[5], 1) || 1;
        const place: Mat3 = { r: [s, 0, 0, 0, s, 0, 0, 0, s], t: [num(p[2]), num(p[3]), num(p[4])] };
        const mm = mul(m, place);
        const dp = params(def);
        const n = num(dp[3]);
        for (let i = 0; i < n; i++) emit(num(dp[4 + i]), mm, depth + 1);
        counts.insert = (counts.insert ?? 0) + 1;
        break;
      }
      case 102:
        // 複合曲線: 中の曲線を、複合曲線の行列を掛けてそれぞれ読む
        for (let i = 0; i < num(p[1]); i++) emit(num(p[2 + i]), m, depth + 1);
        break;
      default:
        if (d.type >= 202 && d.type <= 222) {
          // 寸法: 中の注記・引出線・補助線は、それぞれの図形として読む
          counts.dimension = (counts.dimension ?? 0) + 1;
          break;
        }
        if (SURFACES.has(d.type)) skip($t`面・立体`);
        else skip($t`種類 ${d.type} の図形`);
    }
  };

  for (const d of dir.values()) {
    if (NON_GRAPHIC.has(d.type)) continue;
    // 見えない図形・パラメーター空間の曲線・部品の中の図形は、ここでは読まない
    if (d.status.slice(0, 2) === '01') continue;
    if (d.status.slice(4, 6) === '05') continue;
    // 複合曲線の中の曲線は、複合曲線から読む
    if (inSubfigure.has(d.de) || onSurface.has(d.de) || inComposite.has(d.de)) continue;
    emit(d.de, IDENT, 0);
  }

  if (!out.length) throw new Error($t`この IGES には、読める 2D の図形がありません（面・立体だけの IGES は読めません）`);
  warnings.push($t`単位は ${unit.name}（IGES の単位の番号 ${unitFlag}）。座標はそのままの値で読みました`);
  if (layers.size) warnings.push($t`レベル ${layers.size} 個を、レイヤーにしました`);
  for (const [what, n] of Object.entries(skipped)) warnings.push($t`${what} ${n} 個は読み込んでいません`);
  const report: ImportReport = {
    format: 'IGES',
    version: igesVer ? `${igesVer}${system ? ` / ${system}` : ''}` : system,
    encoding: 'Shift_JIS',
    counts,
    unsupported: skipped,
    warnings,
  };
  return { doc, report };
}
