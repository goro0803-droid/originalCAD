import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { convertDrawing, freeName } from '../src/io/batch.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { openCadFile } from '../src/io/formats.ts';
import { readJww } from '../src/io/jww/reader.ts';
import { arcSweep, RecPath, toPaperPath } from '../src/plot/path.ts';
import { writePdf } from '../src/plot/pdf.ts';
import {
  cssToRgb,
  defaultPlotSettings,
  layoutPlot,
  MONO_METRICS,
  placeText,
  plotFrame,
  recordDrawing,
  type PlotPage,
  type PlotSettings,
} from '../src/plot/plot.ts';
import { plotToSvg } from '../src/plot/svg.ts';
import { TrueTypeFont } from '../src/plot/truetype.ts';
import type { TextItem } from '../src/view/renderer.ts';

const sampleR12 = () => new Uint8Array(readFileSync(new URL('../public/samples/sample-r12.dxf', import.meta.url)));
const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

/** Windows の MS ゴシック（なければフォントの試験は飛ばす） */
const FONT_FILE = 'C:/Windows/Fonts/msgothic.ttc';
const withFont = existsSync(FONT_FILE) ? describe : describe.skip;
const loadFont = () => TrueTypeFont.parse(new Uint8Array(readFileSync(FONT_FILE)));

const JWW_DIR = [process.env.JWW_SAMPLE_DIR, join(homedir(), 'OneDrive/Documents/Tool/jwwPortable/App/jww')].find(
  (d): d is string => !!d && existsSync(join(d, 'Test1.jww')),
);
const withJww = JWW_DIR ? describe : describe.skip;

/** PDF のオブジェクト（番号 → 中身）と、圧縮を戻したストリーム */
function parsePdf(bytes: Uint8Array): { objects: Map<number, string>; streams: Map<number, Uint8Array> } {
  const text = latin1(bytes);
  const objects = new Map<number, string>();
  const streams = new Map<number, Uint8Array>();
  // 目次（xref）の位置が、どれも「n 0 obj」を指しているか
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  const xref = text.slice(startxref);
  const offsets = [...xref.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offsets.forEach((off, i) => {
    const head = `${i + 1} 0 obj\n`;
    expect(text.slice(off, off + head.length)).toBe(head);
    const end = text.indexOf('\nendobj\n', off);
    const body = text.slice(off + head.length, end);
    objects.set(i + 1, body);
    const s = body.indexOf('\nstream\n');
    if (s >= 0) {
      const len = Number(/\/Length (\d+)/.exec(body)![1]);
      const start = off + head.length + s + 8;
      let data = bytes.slice(start, start + len);
      if (body.includes('/FlateDecode')) data = new Uint8Array(inflateSync(data));
      streams.set(i + 1, data);
    }
  });
  return { objects, streams };
}

describe('印刷・PDF の線', () => {
  it('円弧の回る角度は Canvas の arc と同じ決まり', () => {
    expect(arcSweep(0, Math.PI / 2, false)).toBeCloseTo(Math.PI / 2);
    expect(arcSweep(0, Math.PI / 2, true)).toBeCloseTo(-1.5 * Math.PI);
    expect(arcSweep(0, Math.PI * 2, false)).toBeCloseTo(Math.PI * 2);
    expect(arcSweep(1, 1, false)).toBe(0);
  });

  it('円はベジェ曲線 4 本になり、点は円の上にのる', () => {
    const p = new RecPath();
    p.moveTo(10, 0);
    p.arc(0, 0, 10, 0, Math.PI * 2);
    const out = toPaperPath(p.ops, (x, y) => [x, y]);
    expect(out[0]).toBe(0);
    let n = 0;
    for (let i = 3; i < out.length; i += 7) {
      expect(out[i]).toBe(2);
      expect(Math.hypot(out[i + 5], out[i + 6])).toBeCloseTo(10, 6);
      n++;
    }
    expect(n).toBe(4);
  });

  it('描く範囲に一部もかからない線は省く', () => {
    const p = new RecPath();
    p.moveTo(0, 0);
    p.lineTo(5, 5);
    p.moveTo(100, 100);
    p.lineTo(110, 110);
    const out = toPaperPath(p.ops, (x, y) => [x, y], { x: 0, y: 0, w: 20, h: 20 });
    expect(out).toEqual([0, 0, 0, 1, 5, 5]);
  });

  it('色は白い紙に重ねた色になり、白黒ではすべて黒', () => {
    expect(cssToRgb('#ff0000', false)).toEqual([255, 0, 0]);
    expect(cssToRgb('rgb(0,128,255)', false)).toEqual([0, 128, 255]);
    expect(cssToRgb('rgba(0,0,0,0.25)', false)).toEqual([191, 191, 191]);
    expect(cssToRgb('rgb(255,255,0)', true)).toEqual([0, 0, 0]);
  });

  it('文字の配置: 中央揃えは文字列の幅の半分だけ左に寄せ、回転も反映する', () => {
    const t: TextItem = {
      x: 100,
      y: 50,
      rot: 0,
      h: 10,
      wf: 1,
      oblique: 0,
      value: 'AB',
      align: 'center',
      baseline: 'alphabetic',
      css: '#000',
      aci: 7,
      ps: 'Normal',
      lw: -3,
      mirror: false,
      r: 30,
    };
    const id = (x: number, y: number): [number, number] => [x, y];
    const m = placeText(t, 1, id, MONO_METRICS)!;
    // 「AB」は半角 2 文字＝幅 1（文字の高さ 10 なら 10）。中央揃えなので 5 左へ
    expect(m).toEqual([10, 0, 0, 10, 95, 50]);
    const r = placeText({ ...t, rot: Math.PI / 2, align: 'left' }, 1, id, MONO_METRICS)!;
    expect(r[0]).toBeCloseTo(0);
    expect(r[1]).toBeCloseTo(10);
    expect(r[2]).toBeCloseTo(-10);
    expect(r[3]).toBeCloseTo(0);
  });
});

describe('用紙への配置', () => {
  const { doc } = readDxf(sampleR12(), 'sample-r12.dxf');
  const rec = recordDrawing(doc);

  it('初期設定は A3・図面全体を用紙に合わせる（横長の図面なので横向き）', () => {
    const s = defaultPlotSettings(rec);
    expect(s).toMatchObject({ paper: 'A3', landscape: true, area: 'extents', scale: 'fit', mono: true });
    const f = plotFrame(rec, s)!;
    expect(f.width).toBe(420);
    expect(f.height).toBe(297);
    const w = (rec.extents.maxX - rec.extents.minX) * f.k;
    const h = (rec.extents.maxY - rec.extents.minY) * f.k;
    // 余白 10 mm の内側に収まり、どちらかの向きはちょうど余白まで
    expect(w).toBeLessThanOrEqual(400 + 1e-6);
    expect(h).toBeLessThanOrEqual(277 + 1e-6);
    expect(Math.max(w / 400, h / 277)).toBeCloseTo(1, 6);
  });

  it('図形・文字が用紙の中に置かれ、白黒ではすべて黒になる', () => {
    const page = layoutPlot(rec, defaultPlotSettings(rec), MONO_METRICS)!;
    expect(page.strokes.length).toBeGreaterThan(0);
    expect(page.texts.length).toBeGreaterThan(5);
    for (const s of page.strokes) {
      expect(s.rgb).toEqual([0, 0, 0]);
      for (let i = 0; i < s.path.length; ) {
        const n = s.path[i] === 0 || s.path[i] === 1 ? 3 : s.path[i] === 2 ? 7 : 1;
        for (let j = i + 1; j < i + n; j += 2) {
          expect(s.path[j]).toBeGreaterThanOrEqual(-1);
          expect(s.path[j]).toBeLessThanOrEqual(421);
          expect(s.path[j + 1]).toBeGreaterThanOrEqual(-1);
          expect(s.path[j + 1]).toBeLessThanOrEqual(298);
        }
        i += n;
      }
    }
    expect(page.texts.map((t) => t.value)).toContain('取付プレート（サンプル）');
  });

  it('縮尺を指定すると、図面の 1 mm が用紙の 1/N mm になる', () => {
    const s: PlotSettings = { ...defaultPlotSettings(rec), scale: 2, paper: 'A4' };
    const f = plotFrame(rec, s)!;
    expect(f.k).toBe(0.5);
    expect(f.width).toBe(297);
  });

  it('窓で指定した範囲だけを描く', () => {
    const window = { minX: 20, minY: 60, maxX: 280, maxY: 250 };
    const s: PlotSettings = { ...defaultPlotSettings(rec), area: 'window', window, scale: 1 };
    const f = plotFrame(rec, s)!;
    expect(f.clip.w).toBeCloseTo(260);
    expect(f.clip.h).toBeCloseTo(190);
    expect(f.clip.x).toBeCloseTo((420 - 260) / 2);
    const page = layoutPlot(rec, s, MONO_METRICS)!;
    // 窓の外（表題欄の文字など）は入らない
    expect(page.texts.map((t) => t.value)).not.toContain('取付プレート（サンプル）');
  });

  it('SVG（印刷用）は用紙の大きさ（mm）で、文字も入る', () => {
    const page = layoutPlot(rec, defaultPlotSettings(rec), MONO_METRICS)!;
    const svg = plotToSvg(page);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="420mm" height="297mm" viewBox="0 0 420 297">/);
    expect(svg).toContain('取付プレート（サンプル）');
    expect(svg).toContain('<path d="M');
  });
});

describe('PDF', () => {
  const { doc } = readDxf(sampleR12(), 'sample-r12.dxf');
  const rec = recordDrawing(doc);
  const page = layoutPlot(rec, defaultPlotSettings(rec), MONO_METRICS) as PlotPage;

  it('フォントを埋め込まない PDF: 形が正しく、A3 横の大きさで、文字は Unicode で書く', async () => {
    const pdf = await writePdf([page], null, { date: new Date(2026, 0, 2, 3, 4, 5) });
    const text = latin1(pdf);
    expect(text.startsWith('%PDF-1.7\n')).toBe(true);
    expect(text.endsWith('%%EOF\n')).toBe(true);
    const { objects, streams } = parsePdf(pdf);
    const pageObj = [...objects.values()].find((o) => o.includes('/Type /Page '))!;
    expect(pageObj).toContain('/MediaBox [0 0 1190.551 841.89]');
    expect([...objects.values()].some((o) => o.includes('/Encoding /UniJIS-UCS2-H'))).toBe(true);
    const content = [...streams.values()].map(latin1).find((s) => s.includes(' Tj'))!;
    expect(content).toContain('0 J 1 j');
    // 「取」(U+53D6) を UCS-2 で書いている
    expect(content).toContain('53D6');
    expect(content).toMatch(/ re W n/);
  });

  withFont('日本語フォントを埋め込む', () => {
    it('MS ゴシックの字の番号と幅を読める', () => {
      const f = loadFont();
      expect(f.postscriptName).toBe('MS-Gothic');
      expect(f.canEmbed).toBe(true);
      expect(f.glyphId(0x41)).toBeGreaterThan(0);
      expect(f.measure('A')).toBe(0.5);
      expect(f.measure('あ')).toBe(1);
    });

    it('使った字だけのフォントを埋め込み、文字を検索・コピーできる対応表も付ける', async () => {
      const font = loadFont();
      const p2 = layoutPlot(rec, defaultPlotSettings(rec), font.metrics()) as PlotPage;
      const pdf = await writePdf([p2], font);
      const { objects, streams } = parsePdf(pdf);
      const all = [...objects.values()].join('\n');
      expect(all).toMatch(/\/BaseFont \/[A-Z]{6}\+MS-Gothic/);
      expect(all).toContain('/CIDToGIDMap /Identity');
      // 埋め込んだフォントは TrueType として読め、元と同じ字の数・幅を持つ
      const fileObj = [...objects.entries()].find(([, o]) => o.includes('/Length1'))![0];
      const sub = TrueTypeFont.parse(streams.get(fileObj)!);
      expect(sub.numGlyphs).toBe(font.numGlyphs);
      const g = font.glyphId('取'.codePointAt(0)!);
      expect(sub.advance(g)).toBe(font.advance(g));
      // 字の番号 → 文字の対応表に「取」がある
      const cmap = [...streams.values()].map(latin1).find((s) => s.includes('beginbfchar'))!;
      expect(cmap).toContain(`<${g.toString(16).padStart(4, '0').toUpperCase()}> <53D6>`);
      // 小さなフォントだけを入れるので、PDF 全体も小さい（MS ゴシックは 9 MB）
      expect(pdf.length).toBeLessThan(200_000);
    });
  });
});

describe('まとめて変換', () => {
  it('1 つの図面から DXF・JWW・PDF を作り、どれも読み直せる', async () => {
    const outs = await convertDrawing(
      'sample-r12.dxf',
      sampleR12(),
      { targets: ['pdf', 'dxf', 'jww'], jwwPaper: 3, pdf: { paper: 'A4', mono: true, lineWidth: 0.18 } },
      { font: null },
    );
    expect(outs.map((o) => o.ext)).toEqual(['dxf', 'jww', 'pdf']);
    const orig = readDxf(sampleR12(), 'a.dxf').doc;
    expect(readDxf(outs[0].bytes, 'a.dxf').doc.entities.length).toBe(orig.entities.length);
    expect(readJww(outs[1].bytes, 'a.jww').doc.entities.length).toBeGreaterThan(0);
    expect(latin1(outs[2].bytes)).toContain('/MediaBox [0 0 841.89 595.276]');
  });

  it('形式を選んでいないときは失敗として知らせる', async () => {
    await expect(convertDrawing('a.dxf', sampleR12(), { targets: [], jwwPaper: 3, pdf: { paper: 'A3', mono: true, lineWidth: 0.18 } }, { font: null })).rejects.toThrow(
      '変換先の形式',
    );
  });

  it('読めないファイルは失敗として知らせる', async () => {
    await expect(
      convertDrawing('a.dxf', new TextEncoder().encode('これは図面ではありません'), { targets: ['dxf'], jwwPaper: 3, pdf: { paper: 'A3', mono: true, lineWidth: 0.18 } }, { font: null }),
    ).rejects.toThrow('図形が 1 つもありません');
  });

  it('同じ名前のファイルがあれば「名前 (2)」「名前 (3)」…にする', async () => {
    const taken = new Set(['図面.dxf', '図面 (2).dxf']);
    expect(await freeName('図面', 'dxf', async (n) => taken.has(n))).toBe('図面 (3).dxf');
    expect(await freeName('図面', 'pdf', async (n) => taken.has(n))).toBe('図面.pdf');
  });

  withJww('Jw_cad の図面', () => {
    it('JWW の図面の PDF は、元の用紙・縮尺（A3・1/100）で出る', async () => {
      const name = readdirSync(JWW_DIR!).find((n) => n.normalize('NFKC').includes('マンション平面例'))!;
      const bytes = new Uint8Array(readFileSync(join(JWW_DIR!, name)));
      const { doc } = await openCadFile(name, bytes);
      const rec = recordDrawing(doc);
      expect(defaultPlotSettings(rec)).toMatchObject({ paper: 'A3', area: 'paper', scale: 100 });
      const [pdf] = await convertDrawing(name, bytes, { targets: ['pdf'], jwwPaper: 3, pdf: { paper: 'A4', mono: true, lineWidth: 0.18 } }, { font: null });
      expect(latin1(pdf.bytes)).toContain('/MediaBox [0 0 1190.551 841.89]');
    });
  });
});
