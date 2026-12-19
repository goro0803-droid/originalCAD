/**
 * 用紙に置いた図面（PlotPage）を HPGL（HP-GL/2。プロッター用のファイル、.plt）にする。
 *
 *  - 1 単位 = 0.025 mm（1 mm = 40 単位）。PS で用紙の大きさ、IW で描く範囲を書く
 *  - 色と線の太さの組ごとにペンを決め、NP・PC（色）・PW（太さ mm）で書く
 *  - 線は PU・PD、曲線は BZ、破線は UL・LT（長さは mm）
 *  - 塗りつぶしは多角形（PM・FP）
 *  - 文字は LB（SI で大きさ、DI で向き、SL で傾き）。日本語は Shift_JIS で書く
 *    （日本語の字を描けるかはプロッター・ソフトによる）
 *  - originalCAD で読み直したときに元の位置・縮尺へ戻せるよう、CO（注記）に縮尺と位置を書く
 */
import { encodeShiftJis } from '../io/encoding.ts';
import type { PaperPath } from './path.ts';
import type { PlotPage, RGB } from './plot.ts';

/** 1 mm の単位の数 */
const U = 40;
const q = (v: number): string => String(Math.round(v * U));
const mm = (v: number): string => String(Math.round(v * 1000) / 1000);
const exact = (v: number): string => String(Number(v.toPrecision(15)));

export function writeHpgl(page: PlotPage): Uint8Array {
  const chunks: Uint8Array[] = [];
  let buf = '';
  const out = (s: string): void => {
    buf += s;
    if (buf.length > 65536) flushStr();
  };
  const flushStr = (): void => {
    if (!buf) return;
    const b = new Uint8Array(buf.length);
    for (let i = 0; i < buf.length; i++) b[i] = buf.charCodeAt(i) & 0xff;
    chunks.push(b);
    buf = '';
  };

  // ペン: 色と線の太さの組ごと
  const pens = new Map<string, number>();
  const penList: { rgb: RGB; width: number }[] = [];
  const penOf = (rgb: RGB, width: number): number => {
    const key = `${rgb.join(',')}/${mm(width)}`;
    let p = pens.get(key);
    if (p === undefined) {
      p = penList.length + 1;
      pens.set(key, p);
      penList.push({ rgb, width });
    }
    return p;
  };
  /** 塗りつぶしのペン（同じ色のペンがあればそれ） */
  const fillPen = (rgb: RGB): number => {
    const i = penList.findIndex((p) => p.rgb.join() === rgb.join());
    return i >= 0 ? i + 1 : penOf(rgb, 0.1);
  };
  for (const s of page.strokes) penOf(s.rgb, s.width);
  for (const f of page.fills) fillPen(f.rgb);
  for (const t of page.texts) fillPen(t.rgb);
  for (const d of page.dots) fillPen(d.rgb);

  out('IN;');
  const f = page.frame;
  if (f && f.k > 0) out(`CO"originalCAD sheet scale=${exact(1 / f.k)} cx=${exact(f.cx)} cy=${exact(f.cy)}";`);
  if (page.title) out(`CO"${page.title.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'")}";`);
  out(`PS${q(page.width)},${q(page.height)};`);
  const c = page.clip;
  out(`IW${q(c.x)},${q(c.y)},${q(c.x + c.w)},${q(c.y + c.h)};`);
  out(`WU0;NP${Math.max(2, penList.length + 1)};`);
  penList.forEach((p, i) => out(`PC${i + 1},${p.rgb[0]},${p.rgb[1]},${p.rgb[2]};PW${mm(p.width)},${i + 1};`));

  let curPen = -1;
  const sp = (p: number): void => {
    if (p !== curPen) out(`SP${p};`);
    curPen = p;
  };

  // 塗りつぶし（下に描く）
  if (page.fills.length) out('FT1;');
  for (const fl of page.fills) {
    const subs = splitPath(fl.path);
    if (!subs.length) continue;
    sp(fillPen(fl.rgb));
    subs.forEach((s, i) => {
      out(`PU${q(s.x)},${q(s.y)};`);
      out(i === 0 ? 'PM0;' : 'PM1;');
      writeSegs(s.segs, out, true);
    });
    out('PM2;FP0;');
  }

  // 線
  let curDash = '';
  for (const st of page.strokes) {
    sp(penOf(st.rgb, st.width));
    const dash = st.dash && st.dash.length && st.dash.some((v) => v > 0) ? st.dash : null;
    const key = dash ? dash.join(',') : '';
    if (key !== curDash) {
      if (dash) {
        const d = dash.length % 2 ? [...dash, ...dash] : dash;
        const total = d.reduce((a, b) => a + b, 0);
        out(`UL1,${d.map((v) => mm((v / total) * 100)).join(',')};LT1,${mm(total)},1;`);
      } else out('LT;');
      curDash = key;
    }
    for (const s of splitPath(st.path)) {
      out(`PU${q(s.x)},${q(s.y)};`);
      writeSegs(s.segs, out, false);
      if (s.closed) out(`PD${q(s.x)},${q(s.y)};`);
    }
  }
  if (curDash) out('LT;');

  // 点
  for (const d of page.dots) {
    sp(fillPen(d.rgb));
    out(`PU${q(d.x - d.size / 2)},${q(d.y - d.size / 2)};RA${q(d.x + d.size / 2)},${q(d.y + d.size / 2)};`);
  }

  // 文字
  if (page.texts.length) out('DT\x03;LO1;');
  for (const t of page.texts) {
    const value = t.value.replace(/[\u0000-\u001f\u007f]/g, '');
    if (!value.trim()) continue;
    const [a, b, cc, d, e, ff] = t.m;
    const la = Math.hypot(a, b);
    const ux = a / (la || 1);
    const uy = b / (la || 1);
    // 字の高さ（横方向に直角な成分）と傾き
    const perp = -uy * cc + ux * d;
    const along = ux * cc + uy * d;
    const h = Math.abs(perp);
    if (!(h > 0) || !(la > 0)) continue;
    const wf = la / h;
    sp(fillPen(t.rgb));
    out(`PU${q(e)},${q(ff)};`);
    // SI の字の幅 w は、字の間隔 1.5 w が半角 1 字（高さ × 0.5 × 幅の倍率）になるように
    out(`SI${mm((wf * h) / 3 / 10)},${mm(h / 10)};DI${mm(ux * 1000) },${mm(uy * 1000)};SL${mm(along / perp)};LB`);
    flushStr();
    chunks.push(encodeShiftJis(value));
    out('\x03');
  }
  out('PU;SP0;PG;\n');
  flushStr();
  const total = chunks.reduce((s, b) => s + b.length, 0);
  const res = new Uint8Array(total);
  let p = 0;
  for (const b of chunks) {
    res.set(b, p);
    p += b.length;
  }
  return res;
}

interface Seg {
  /** 0 = 線、1 = 曲線 */
  kind: 0 | 1;
  pts: number[];
}

interface Sub {
  x: number;
  y: number;
  segs: Seg[];
  closed: boolean;
}

/** 用紙の線をひと筆ずつに分ける */
function splitPath(p: PaperPath): Sub[] {
  const out: Sub[] = [];
  let cur: Sub | null = null;
  for (let i = 0; i < p.length; ) {
    switch (p[i]) {
      case 0:
        cur = { x: p[i + 1], y: p[i + 2], segs: [], closed: false };
        out.push(cur);
        i += 3;
        break;
      case 1:
        cur?.segs.push({ kind: 0, pts: [p[i + 1], p[i + 2]] });
        i += 3;
        break;
      case 2:
        cur?.segs.push({ kind: 1, pts: p.slice(i + 1, i + 7) });
        i += 7;
        break;
      default:
        if (cur) cur.closed = true;
        i += 1;
    }
  }
  return out.filter((s) => s.segs.length > 0);
}

/** 線と曲線を書く（線は PD でまとめる） */
function writeSegs(segs: Seg[], out: (s: string) => void, _poly: boolean): void {
  let line: string[] = [];
  const flushLine = (): void => {
    if (line.length) out(`PD${line.join(',')};`);
    line = [];
  };
  for (const s of segs) {
    if (s.kind === 0) line.push(`${q(s.pts[0])},${q(s.pts[1])}`);
    else {
      flushLine();
      out(`PD;BZ${s.pts.map(q).join(',')};`);
    }
  }
  flushLine();
}
