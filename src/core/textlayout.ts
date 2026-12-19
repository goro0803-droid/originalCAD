/**
 * 文字の配置計算。TEXT / MTEXT を「1行ずつの文字列（ラン）」に分解する。
 * 表示・選択判定・外接矩形の計算で共通に使う。
 */
import type { MTextEntity, TextEntity, VerticalKind } from './entities.ts';
import { add, angleOf, dist, rotation, applyVec, type Vec2 } from './geometry.ts';
import { mtextToPlain, textSpecials } from './textcodes.ts';

export type TextAlign = 'left' | 'center' | 'right';
export type TextBaseline = 'alphabetic' | 'bottom' | 'middle' | 'top';

export interface TextRun {
  /** この行の基準点 */
  p: Vec2;
  rot: number;
  h: number;
  wf: number;
  oblique: number;
  align: TextAlign;
  baseline: TextBaseline;
  value: string;
  /** 両端揃え・フィットのときの幅 */
  fitWidth?: number;
  fitMode?: 'fit' | 'aligned';
  /** 縦書き（1 文字ずつに分ける前の行だけが持つ。分けるのは verticalGlyphs） */
  vertical?: VerticalKind;
}

/** 全角の字か（縦書きで 90° 起こす字） */
export const isWide = (ch: string): boolean => {
  const c = ch.codePointAt(0)!;
  return !(c < 0x1100 || (c >= 0xff61 && c <= 0xff9f));
};

/** 縦書きで、向きをそのままにする全角の字（長音・波ダッシュなどは起こすと横線のままになるので回さない） */
const KEEP_SIDEWAYS = new Set([...'ー―‐～〜…‥（）「」『』【】〔〕［］｛｝〈〉《》－']);

/**
 * 縦書きの行を 1 文字ずつの行に分ける（表示・選択・印刷で使う）。縦書きでなければそのまま。
 * 字の位置は横書きと同じ並び（行の向きに字の幅ずつ）で、起こす字はそれぞれの字の枠の中心で 90° 回す
 */
export function verticalGlyphs(run: TextRun, measure: Measure = estimateWidth): TextRun[] {
  if (!run.vertical) return [run];
  const chars = [...run.value];
  if (!chars.length) return [];
  const all = run.vertical === 'style';
  // 'style'（縦に積む）はどの字も 1 字分の高さで進む
  const adv = chars.map((ch) => (all ? run.h : measure(ch, run.h) * run.wf));
  let total = adv.reduce((s, a) => s + a, 0);
  let k = 1;
  if (run.fitWidth !== undefined && total > 0) {
    k = run.fitWidth / total;
    total = run.fitWidth;
  }
  const x0 = run.fitWidth !== undefined || run.align === 'left' ? 0 : run.align === 'center' ? -total / 2 : -total;
  const h = run.h;
  // 字の枠の中心の高さ（行の基準線から）
  const yc = run.baseline === 'alphabetic' ? 0.45 * h : run.baseline === 'bottom' ? 0.6 * h : run.baseline === 'middle' ? 0 : -0.5 * h;
  const m = rotation(run.rot);
  const out: TextRun[] = [];
  let x = x0;
  chars.forEach((ch, i) => {
    const a = adv[i] * k;
    if (ch.trim()) {
      const up = all || (isWide(ch) && !KEEP_SIDEWAYS.has(ch));
      out.push({
        p: add(run.p, applyVec(m, { x: x + a / 2, y: yc })),
        rot: up ? run.rot + Math.PI / 2 : run.rot,
        h,
        wf: up && all ? 1 : run.wf,
        oblique: run.oblique,
        align: 'center',
        baseline: 'middle',
        value: ch,
      });
    }
    x += a;
  });
  return out;
}

/** 図形の文字を、表示・選択に使う行（縦書きは 1 文字ずつ）にする */
export function glyphRuns(e: TextEntity | MTextEntity, measure: Measure = estimateWidth): TextRun[] {
  return textRuns(e, measure).flatMap((r) => verticalGlyphs(r, measure));
}

/** 文字幅の目安（全角=高さと同じ、半角=0.62倍） */
export function estimateWidth(s: string, h: number): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const half = c < 0x1100 || (c >= 0xff61 && c <= 0xff9f);
    w += half ? 0.62 : 1.0;
  }
  return w * h;
}

export type Measure = (s: string, h: number) => number;

const H_ALIGN: TextAlign[] = ['left', 'center', 'right', 'left', 'center', 'left'];
const V_BASE: TextBaseline[] = ['alphabetic', 'bottom', 'middle', 'top'];

export function textRuns(e: TextEntity | MTextEntity, measure: Measure = estimateWidth): TextRun[] {
  if (e.type === 'text') {
    // 属性定義は、そのままではタグを表示する（AutoCAD と同じ）
    const value = textSpecials(e.attdef ? (e.tag ?? '') : e.value);
    const common = { h: e.height, wf: e.widthFactor || 1, oblique: e.oblique, value, ...(e.vertical ? { vertical: e.vertical } : {}) };
    if (e.vertical === 'style') {
      // 縦に積む文字: 挿入点から rotation の向きの下へ、字の列の中心を挿入点に合わせる
      const p = !(e.hAlign === 0 && e.vAlign === 0) && e.p2 ? e.p2 : e.p;
      return [{ ...common, p, rot: e.rotation - Math.PI / 2, align: 'left', baseline: 'middle' }];
    }
    if ((e.hAlign === 3 || e.hAlign === 5) && e.p2 && dist(e.p, e.p2) > 1e-9) {
      return [
        {
          ...common,
          p: e.p,
          rot: angleOf(e.p, e.p2),
          align: 'left',
          baseline: 'alphabetic',
          fitWidth: dist(e.p, e.p2),
          fitMode: e.hAlign === 3 ? 'aligned' : 'fit',
        },
      ];
    }
    const useP2 = !(e.hAlign === 0 && e.vAlign === 0) && e.p2;
    return [
      {
        ...common,
        p: useP2 ? e.p2! : e.p,
        rot: e.rotation,
        align: H_ALIGN[e.hAlign] ?? 'left',
        baseline: e.hAlign === 4 ? 'middle' : (V_BASE[e.vAlign] ?? 'alphabetic'),
      },
    ];
  }

  // 複数行文字
  const h = e.height;
  const lines: string[] = [];
  for (const para of mtextToPlain(e.value).split('\n')) {
    if (e.width > 0 && measure(para, h) > e.width * 1.02) lines.push(...wrap(para, h, e.width, measure));
    else lines.push(para);
  }
  const col = (e.attachment - 1) % 3;
  const row = Math.floor((e.attachment - 1) / 3);
  const step = h * (5 / 3) * (e.lineSpacing || 1);
  const total = h + (lines.length - 1) * step;
  const top = row === 0 ? 0 : row === 1 ? total / 2 : total;
  const rm = rotation(e.rotation);
  return lines.map((value, i) => ({
    p: add(e.p, applyVec(rm, { x: 0, y: top - i * step })),
    rot: e.rotation,
    h,
    wf: 1,
    oblique: 0,
    align: (['left', 'center', 'right'] as TextAlign[])[col] ?? 'left',
    baseline: 'top' as TextBaseline,
    value,
  }));
}

/** 指定幅で折り返す（空白があれば空白で、なければ1文字単位） */
function wrap(text: string, h: number, width: number, measure: Measure): string[] {
  const out: string[] = [];
  let line = '';
  for (const ch of text) {
    const next = line + ch;
    if (line && measure(next, h) > width) {
      const sp = line.lastIndexOf(' ');
      if (sp > 0 && ch !== ' ') {
        out.push(line.slice(0, sp));
        line = line.slice(sp + 1) + ch;
      } else {
        out.push(line);
        line = ch === ' ' ? '' : ch;
      }
    } else line = next;
  }
  out.push(line);
  return out;
}

/** 1行分の外形（4隅の点、ローカル→ワールド済み） */
export function runOutline(run: TextRun, measure: Measure = estimateWidth): Vec2[] {
  let w: number;
  let h = run.h;
  if (run.fitWidth !== undefined) {
    w = run.fitWidth;
    if (run.fitMode === 'aligned') {
      const natural = measure(run.value, 1) || 1;
      h = run.fitWidth / natural;
    }
  } else w = measure(run.value, run.h) * run.wf;
  const x0 = run.align === 'left' ? 0 : run.align === 'center' ? -w / 2 : -w;
  let y0: number;
  let y1: number;
  switch (run.baseline) {
    case 'alphabetic':
      y0 = -0.2 * h;
      y1 = h;
      break;
    case 'bottom':
      y0 = 0;
      y1 = h * 1.2;
      break;
    case 'middle':
      y0 = -h / 2;
      y1 = h / 2;
      break;
    default:
      y0 = -h;
      y1 = 0;
  }
  const m = rotation(run.rot);
  return [
    { x: x0, y: y0 },
    { x: x0 + w, y: y0 },
    { x: x0 + w, y: y1 },
    { x: x0, y: y1 },
  ].map((q) => add(run.p, applyVec(m, q)));
}
