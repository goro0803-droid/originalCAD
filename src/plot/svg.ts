/**
 * 用紙に置いた図面（PlotPage）を SVG にする。印刷と、印刷画面の下見に使う。
 * 線も文字も図形のまま（ベクター）なので、印刷してもぼやけない。
 */
import { FONT_FAMILY } from '../view/renderer.ts';
import type { PaperPath } from './path.ts';
import type { GlyphMetrics, PlotPage, RGB } from './plot.ts';

const n = (v: number): string => {
  const s = (Math.round(v * 1000) / 1000).toString();
  return s === '-0' ? '0' : s;
};

const color = ([r, g, b]: RGB): string => `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 用紙の線（上向き +Y）を SVG の path（下向き +Y）にする */
function svgPath(p: PaperPath, H: number): string {
  const out: string[] = [];
  for (let i = 0; i < p.length; ) {
    switch (p[i]) {
      case 0:
        out.push(`M${n(p[i + 1])} ${n(H - p[i + 2])}`);
        i += 3;
        break;
      case 1:
        out.push(`L${n(p[i + 1])} ${n(H - p[i + 2])}`);
        i += 3;
        break;
      case 2:
        out.push(`C${n(p[i + 1])} ${n(H - p[i + 2])} ${n(p[i + 3])} ${n(H - p[i + 4])} ${n(p[i + 5])} ${n(H - p[i + 6])}`);
        i += 7;
        break;
      default:
        out.push('Z');
        i += 1;
    }
  }
  return out.join('');
}

export interface SvgOptions {
  /** 用紙の白い背景と影を付ける（下見用） */
  sheet?: boolean;
  /** SVG ファイルとして保存する（XML の宣言・題名と、元の図面の縮尺・位置の記録を付ける） */
  standalone?: boolean;
}

/** SVG ファイルに書く、元の図面の縮尺・位置の記録の名前空間 */
export const SHEET_NS = 'urn:x-originalcad:sheet';

/** 小数の桁を落とさずに書く（記録用） */
const exact = (v: number): string => String(Number(v.toPrecision(15)));

export function plotToSvg(page: PlotPage, opts: SvgOptions = {}): string {
  const W = page.width;
  const H = page.height;
  const parts: string[] = [];
  if (opts.standalone) parts.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg"${opts.standalone ? ' version="1.1"' : ''} width="${n(W)}mm" height="${n(H)}mm" viewBox="0 0 ${n(W)} ${n(H)}">`,
  );
  if (opts.standalone) {
    if (page.title) parts.push(`<title>${esc(page.title)}</title>`);
    // 用紙の 1 mm = 図面の 1/k。用紙の中心に図面の (cx, cy) がある（originalCAD で開き直すと元の位置・縮尺に戻す）
    const f = page.frame;
    if (f && f.k > 0) {
      parts.push(`<metadata><ocad:sheet xmlns:ocad="${SHEET_NS}" scale="${exact(1 / f.k)}" cx="${exact(f.cx)}" cy="${exact(f.cy)}"/></metadata>`);
    }
  }
  if (opts.sheet) parts.push(`<rect x="0" y="0" width="${n(W)}" height="${n(H)}" fill="#ffffff"/>`);
  const c = page.clip;
  parts.push(`<defs><clipPath id="plot-clip"><rect x="${n(c.x)}" y="${n(H - c.y - c.h)}" width="${n(c.w)}" height="${n(c.h)}"/></clipPath></defs>`);
  parts.push(`<g clip-path="url(#plot-clip)">`);
  for (const f of page.fills) parts.push(`<path d="${svgPath(f.path, H)}" fill="${color(f.rgb)}" fill-rule="evenodd"/>`);
  parts.push(`<g fill="none" stroke-linecap="butt" stroke-linejoin="round">`);
  for (const s of page.strokes) {
    const dash = s.dash ? ` stroke-dasharray="${s.dash.map(n).join(' ')}"` : '';
    parts.push(`<path d="${svgPath(s.path, H)}" stroke="${color(s.rgb)}" stroke-width="${n(s.width)}"${dash}/>`);
  }
  parts.push('</g>');
  // 文字: 字の大きさを 100 にして、変換で縮める（小さすぎる字の大きさを避けるため）
  const family = FONT_FAMILY.replace(/"/g, "'");
  parts.push(`<g font-family="${esc(family)}" font-size="100" style="white-space:pre">`);
  for (const t of page.texts) {
    const [a, b, cc, d, e, f] = t.m;
    const m = [a / 100, -b / 100, -cc / 100, d / 100, e, H - f].map(n).join(' ');
    parts.push(`<text transform="matrix(${m})" fill="${color(t.rgb)}">${esc(t.value)}</text>`);
  }
  parts.push('</g>');
  for (const d of page.dots) {
    parts.push(`<rect x="${n(d.x - d.size / 2)}" y="${n(H - d.y - d.size / 2)}" width="${n(d.size)}" height="${n(d.size)}" fill="${color(d.rgb)}"/>`);
  }
  parts.push('</g></svg>');
  return parts.join('');
}

/** 用紙に置いた図面を SVG ファイル（UTF-8）にする */
export function writeSvg(page: PlotPage): Uint8Array {
  return new TextEncoder().encode(plotToSvg(page, { standalone: true }) + '\n');
}

/** 画面のフォント（MS ゴシックなど）の寸法を Canvas で測る（ブラウザーの中だけで使える） */
export function canvasGlyphMetrics(): GlyphMetrics {
  const g = document.createElement('canvas').getContext('2d')!;
  g.font = `100px ${FONT_FAMILY}`;
  const m = g.measureText('M');
  const asc = (m.fontBoundingBoxAscent ?? 85.9) / 100;
  const desc = (m.fontBoundingBoxDescent ?? 14.1) / 100;
  const cache = new Map<string, number>();
  return {
    width(s: string): number {
      let w = cache.get(s);
      if (w === undefined) {
        w = g.measureText(s).width / 100;
        if (cache.size < 50000) cache.set(s, w);
      }
      return w;
    },
    ascent: asc,
    descent: desc,
  };
}
