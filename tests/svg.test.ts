import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { CadDocument, key } from '../src/core/document.ts';
import { baseProps, type Entity, type TextEntity } from '../src/core/entities.ts';
import { convertDrawing } from '../src/io/batch.ts';
import { detectFormat, openCadFile } from '../src/io/formats.ts';
import { suggestJwwLayout, writeJww } from '../src/io/jww/writer.ts';
import { parseColor, parseTransform } from '../src/io/svg/style.ts';
import { readSvg, SvgSource } from '../src/io/svg/reader.ts';
import { parseXml, textOf } from '../src/io/svg/xml.ts';
import { defaultPlotSettings, jwwPaperFrame, layoutPlot, MONO_METRICS, recordDrawing } from '../src/plot/plot.ts';
import { plotToSvg, writeSvg } from '../src/plot/svg.ts';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol;
const of = <T extends Entity['type']>(es: Entity[], type: T): Extract<Entity, { type: T }>[] =>
  es.filter((e) => e.type === type) as Extract<Entity, { type: T }>[];
const texts = (es: Entity[]): TextEntity[] => of(es, 'text');

/** 100 × 50 mm の用紙、1 単位 = 1 mm の SVG */
const svg = (body: string, extra = ''): Uint8Array =>
  enc(`<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50"${extra}>${body}</svg>`);

const read = (b: Uint8Array, scale = 1) => readSvg(b, 'test.svg', { scale });

describe('SVG の読み込み', () => {
  it('形式を見分ける（XML の宣言・コメント・DOCTYPE のあとの <svg>、圧縮した SVGZ）', () => {
    expect(detectFormat('a.dat', svg(''))).toBe('svg');
    const illustrator = enc(
      '<?xml version="1.0"?>\n<!-- Generator: Adobe Illustrator -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x" [\n<!ENTITY ns_svg "http://www.w3.org/2000/svg">\n]>\n<svg xmlns="&ns_svg;" width="10mm" height="10mm"><line x1="0" y1="0" x2="10" y2="0" stroke="#000"/></svg>',
    );
    expect(detectFormat('b.svg', illustrator)).toBe('svg');
    const gz = new Uint8Array(gzipSync(Buffer.from(svg('<line x1="0" y1="0" x2="10" y2="0" stroke="black"/>'))));
    expect(detectFormat('c.svgz', gz)).toBe('svg');
    expect(of(read(gz).doc.entities, 'line')).toHaveLength(1);
    // HTML や DXF は SVG にしない
    expect(detectFormat('d.dat', enc('<html><body><svg></svg></body></html>'))).toBe('unknown');
  });

  it('単位と viewBox: 用紙の mm にして、上向きの座標にする', () => {
    // 1000 × 500 の利用者単位を 100 × 50 mm に（1 単位 = 0.1 mm）
    const b = enc('<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 1000 500"><line x1="0" y1="0" x2="1000" y2="0" stroke="#000"/></svg>');
    const src = new SvgSource(b);
    expect(near(src.info().widthMm, 100) && near(src.info().heightMm, 50)).toBe(true);
    const [l] = of(read(b).doc.entities, 'line');
    // SVG の上端（y = 0）は、用紙の上端（50 mm）
    expect(near(l.p1.x, 0) && near(l.p1.y, 50) && near(l.p2.x, 100) && near(l.p2.y, 50)).toBe(true);
    // px（96 dpi）と縮尺
    const px = enc('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><line x1="0" y1="96" x2="96" y2="96" stroke="#000"/></svg>');
    const [l2] = of(read(px, 100).doc.entities, 'line');
    expect(near(l2.p2.x - l2.p1.x, 2540) && near(l2.p1.y, 0)).toBe(true);
    // 大きさの書いてない SVG は図形の範囲を用紙にする
    const auto = new SvgSource(enc('<svg xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="96" height="48" fill="#000"/></svg>'));
    expect(near(auto.info().widthMm, 25.4) && near(auto.info().heightMm, 12.7)).toBe(true);
  });

  it('形: 線・四角（角の丸み）・円・楕円・多角形・path の各命令', () => {
    const { doc } = read(
      svg(
        '<g fill="none" stroke="#000">' +
          '<line x1="10" y1="10" x2="20" y2="10"/>' +
          '<rect x="10" y="20" width="20" height="10"/>' +
          '<rect x="40" y="20" width="20" height="10" rx="2"/>' +
          '<circle cx="80" cy="25" r="5"/>' +
          '<ellipse cx="80" cy="40" rx="8" ry="3"/>' +
          '<polyline points="0,0 5,5 10,0"/>' +
          // 円弧（A）・相対の命令・数のつめた書き方（フラグの 0 1 の間に区切りなし）
          '<path d="M60,45a5,5 0 0110,0"/>' +
          '<path d="M0 49l5-5h5v-5Q15 34 20 39T30 39c5 0 5 5 10 5s5-5 10-5"/>' +
          '</g>' +
          '<polygon points="90,5 95,5 95,10" fill="#ff0000"/>',
      ),
    );
    const es = doc.entities;
    expect(of(es, 'line').length).toBeGreaterThanOrEqual(1);
    const circles = of(es, 'circle');
    expect(circles).toHaveLength(1);
    expect(near(circles[0].c.x, 80, 1e-6) && near(circles[0].c.y, 25, 1e-6) && near(circles[0].r, 5, 1e-6)).toBe(true);
    const arcs = of(es, 'arc');
    expect(arcs.some((a) => near(a.r, 5, 1e-6) && near(a.c.x, 65, 1e-6) && near(a.c.y, 5, 1e-6))).toBe(true);
    const polys = of(es, 'polyline');
    // 角の丸い四角: ふくらみ付きの閉じたポリライン
    const rounded = polys.find((p) => p.closed && p.vertices.some((v) => Math.abs(v.bulge) > 0.1))!;
    expect(rounded.vertices.filter((v) => near(Math.abs(v.bulge), Math.tan(Math.PI / 8), 1e-3))).toHaveLength(4);
    // 楕円は細かい折れ線（円ではない）
    expect(polys.some((p) => p.closed && p.vertices.length > 8)).toBe(true);
    // 塗った三角形はソリッド（赤）
    const solid = of(es, 'solid')[0];
    expect(solid.color).toBe(1);
  });

  it('見た目: CSS のクラス・style 属性・色・線の太さ・破線・非表示・不透明度', () => {
    const { doc } = read(
      svg(
        '<style>/* 注 */ .w{stroke:rgb(0,0,255);stroke-width:0.5} line.d{stroke-dasharray:4 2} #big{stroke-width:1}</style>' +
          '<line class="w" x1="0" y1="1" x2="10" y2="1"/>' +
          '<line class="w d" x1="0" y1="2" x2="10" y2="2"/>' +
          '<line class="w" id="big" x1="0" y1="3" x2="10" y2="3" style="stroke:#0f0"/>' +
          '<line x1="0" y1="4" x2="10" y2="4" stroke="crimson"/>' +
          '<line x1="0" y1="5" x2="10" y2="5" stroke="#000" display="none"/>' +
          '<line x1="0" y1="6" x2="10" y2="6" stroke="#000" visibility="hidden"/>' +
          '<line x1="0" y1="7" x2="10" y2="7" stroke="#000" opacity="0"/>' +
          '<line x1="0" y1="8" x2="10" y2="8" stroke="#fff"/>',
      ),
    );
    const ls = of(doc.entities, 'line').sort((a, b) => b.p1.y - a.p1.y);
    expect(ls).toHaveLength(4);
    expect(ls[0]).toMatchObject({ color: 5, lineWeight: 50 });
    expect(ls[1].lineType).toBe('SVG_1');
    expect(doc.lineTypes.get(key('SVG_1'))?.pattern).toEqual([4, -2]);
    expect(ls[2]).toMatchObject({ color: 3, lineWeight: 100 });
    expect(ls[3].trueColor).toBe(0xdc143c);
    expect(parseColor('hsl(120, 100%, 25%)')).toEqual({ rgb: 0x008000, alpha: 1 });
    expect(parseColor('#f008')).toMatchObject({ rgb: 0xff0000 });
  });

  it('変換（transform）・入れ子の svg・use と symbol', () => {
    const m = parseTransform('translate(10 20) rotate(90)');
    // 点 (1, 0) は、回してから動かす → (10, 21)
    expect(near(m[0] * 1 + m[4], 10) && near(m[1] * 1 + m[5], 21)).toBe(true);
    const { doc } = read(
      svg(
        '<defs><symbol id="s" viewBox="0 0 10 10"><line x1="0" y1="0" x2="10" y2="0" stroke="#000"/></symbol>' +
          '<line id="l" x1="0" y1="0" x2="5" y2="0" stroke="#000"/></defs>' +
          '<use href="#s" x="10" y="10" width="20" height="20"/>' +
          '<use xlink:href="#l" transform="translate(50 10) scale(2)"/>' +
          '<g transform="translate(0 30)"><svg x="5" y="5" width="10" height="10" viewBox="0 0 1 1"><line x1="0" y1="0" x2="1" y2="0" stroke="#000"/></svg></g>',
      ),
    );
    const ls = of(doc.entities, 'line').map((l) => [l.p1.x, l.p1.y, l.p2.x, l.p2.y].map((v) => Math.round(v * 1000) / 1000));
    expect(ls).toContainEqual([10, 40, 30, 40]);
    expect(ls).toContainEqual([50, 40, 60, 40]);
    expect(ls).toContainEqual([5, 15, 15, 15]);
    // 定義の中の線そのものは描かない
    expect(ls).toHaveLength(3);
  });

  it('文字: 大きさ・揃え・回転・tspan の行・縦書き・空白・日本語', () => {
    const { doc } = read(
      svg(
        '<text x="10" y="10" font-size="5">平面図  S=1/50</text>' +
          '<text x="50" y="20" font-size="4" text-anchor="middle" fill="#00f">中央</text>' +
          '<text x="0" y="0" font-size="3" transform="translate(80 40) rotate(-90)">回転</text>' +
          '<text font-size="2"><tspan x="10" y="30">1 行目</tspan>\n  <tspan x="10" y="33">2 行目</tspan></text>' +
          '<text x="90" y="5" font-size="4" writing-mode="tb">縦書き</text>' +
          '<text x="0" y="45" font-size="2" fill="none">見えない</text>',
      ),
    );
    const ts = texts(doc.entities);
    const by = (v: string): TextEntity => ts.find((t) => t.value === v)!;
    const plan = by('平面図 S=1/50');
    expect(near(plan.height, 5) && near(plan.p.x, 10) && near(plan.p.y, 40)).toBe(true);
    const mid = by('中央');
    expect(mid.hAlign).toBe(1);
    expect(near(mid.p2!.x, 50) && near(mid.p2!.y, 30)).toBe(true);
    expect(mid.color).toBe(5);
    // SVG の -90°（画面で反時計回り）は、上向きの座標では +90°
    expect(near(by('回転').rotation, Math.PI / 2, 1e-9)).toBe(true);
    expect(by('1 行目')).toBeTruthy();
    expect(near(by('2 行目').p.y, 50 - 33)).toBe(true);
    const v = by('縦書き');
    expect(v.vertical).toBe('font');
    expect(ts.some((t) => t.value === '見えない')).toBe(false);
  });

  it('レイヤー: Inkscape のレイヤー（非表示も）と、名前の付いたいちばん外のグループ', () => {
    const ink = read(
      svg(
        '<g inkscape:groupmode="layer" inkscape:label="壁"><line x1="0" y1="0" x2="10" y2="0" stroke="#000"/></g>' +
          '<g inkscape:groupmode="layer" inkscape:label="寸法" style="display:none"><line x1="0" y1="5" x2="10" y2="5" stroke="#000"/></g>',
        ' xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"',
      ),
    );
    const ls = of(ink.doc.entities, 'line');
    expect(ls.map((l) => l.layer).sort()).toEqual(['壁', '寸法']);
    expect(ink.doc.layers.get('寸法')?.visible).toBe(false);
    expect(ink.report.warnings.some((w) => w.includes('レイヤー（グループ）2 個'))).toBe(true);
    const ai = read(svg('<g id="Layer_1" data-name="基準線"><line x1="0" y1="0" x2="10" y2="0" stroke="#000"/></g><g id="g12"><line x1="0" y1="2" x2="10" y2="2" stroke="#000"/></g>'));
    expect(of(ai.doc.entities, 'line').map((l) => l.layer).sort()).toEqual(['SVG_線', '基準線']);
  });

  it('読まないもの（グラデーション・画像・矢印の印）を知らせる。画像だけなら読まない', () => {
    const { doc, report } = read(
      svg(
        '<defs><linearGradient id="gr"><stop offset="0" stop-color="#f00"/></linearGradient><marker id="ar"/></defs>' +
          '<rect x="0" y="0" width="10" height="10" fill="url(#gr)" stroke="#000"/>' +
          '<image x="20" y="0" width="10" height="10" href="a.png"/>' +
          '<line x1="0" y1="20" x2="10" y2="20" stroke="#000" marker-end="url(#ar)"/>',
      ),
    );
    expect(of(doc.entities, 'polyline')).toHaveLength(1);
    const w = report.warnings.join('\n');
    expect(w).toContain('グラデーション');
    expect(w).toContain('画像 1 個');
    expect(w).toContain('マーカー');
    expect(() => read(svg('<image x="0" y="0" width="10" height="10" href="a.png"/>'))).toThrow(/画像だけ/);
    expect(() => read(enc('<html/>'))).toThrow(/SVG ではありません/);
  });

  it('縮尺を図面の表記から選ぶ。Shift_JIS の SVG も読む', () => {
    const src = new SvgSource(svg('<text x="1" y="40" font-size="3">配置図 S=1/200</text><line x1="0" y1="0" x2="10" y2="0" stroke="#000"/>'));
    expect(src.guessScale()).toEqual({ scale: 200, found: 'S=1/200' });
    const { doc } = readSvg(svg('<text x="1" y="40" font-size="3">配置図 S=1/200</text><line x1="0" y1="0" x2="10" y2="0" stroke="#000"/>'), 'a.svg');
    const [l] = of(doc.entities, 'line');
    expect(near(l.p2.x - l.p1.x, 2000)).toBe(true);
    expect(doc.header.ltScale).toBe(200);
    // Shift_JIS（「図」= 0x907D）
    const head = enc('<?xml version="1.0" encoding="Shift_JIS"?><svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"><text x="0" y="5">');
    const tail = enc('</text></svg>');
    const sj = new Uint8Array([...head, 0x90, 0x7d, ...tail]);
    expect(texts(readSvg(sj, 'sj.svg').doc.entities)[0].value).toBe('図');
  });

  it('このソフトで書いた SVG を読み戻すと、元の位置・大きさ・文字に戻る', async () => {
    const doc = new CadDocument();
    doc.entities.push(
      { ...baseProps(), type: 'line', p1: { x: 1000, y: 2000 }, p2: { x: 6000, y: 2000 } },
      { ...baseProps(), type: 'circle', c: { x: 3000, y: 4000 }, r: 500 },
      { ...baseProps(), type: 'arc', c: { x: 8000, y: 4000 }, r: 800, a0: 0, a1: Math.PI / 2 },
      {
        ...baseProps(),
        type: 'text',
        p: { x: 1000, y: 6000 },
        height: 250,
        rotation: 0,
        value: '平面図 <A&B>',
        widthFactor: 1,
        oblique: 0,
        hAlign: 0,
        vAlign: 0,
        style: 'STANDARD',
      },
    );
    doc.fileName = '試験 & 図面.dxf';
    const rec = recordDrawing(doc);
    const settings = { ...defaultPlotSettings(rec), paper: 'A3', landscape: true, scale: 50 as const };
    const page = layoutPlot(rec, settings, MONO_METRICS)!;
    const text = plotToSvg(page, { standalone: true });
    expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(text).toContain('<title>試験 &amp; 図面.dxf</title>');
    expect(text).toContain('urn:x-originalcad:sheet');
    const bytes = writeSvg(page);
    const src = new SvgSource(bytes);
    expect(src.guessScale()).toMatchObject({ scale: 50, fromFile: true });
    expect(src.info()).toMatchObject({ paper: 'A3', landscape: true });
    const { doc: back, report } = await openCadFile('back.svg', bytes, { svg: { source: src } });
    expect(report.format).toBe('SVG');
    expect(report.warnings[0]).toContain('書き出したときの縮尺・位置に戻しました');
    // SVG の座標は用紙の 0.001 mm まで書くので、1/50 では図面の 0.05 まで
    const tol = 0.05;
    const [l] = of(back.entities, 'line');
    expect(near(l.p1.x, 1000, tol) && near(l.p1.y, 2000, tol) && near(l.p2.x, 6000, tol)).toBe(true);
    const [c] = of(back.entities, 'circle');
    expect(near(c.c.x, 3000, tol) && near(c.c.y, 4000, tol) && near(c.r, 500, tol)).toBe(true);
    const [a] = of(back.entities, 'arc');
    const sameAngle = (x: number, y: number): boolean => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y))) < 1e-4;
    expect(near(a.r, 800, tol) && sameAngle(a.a0, 0) && sameAngle(a.a1, Math.PI / 2)).toBe(true);
    const [t] = texts(back.entities);
    expect(t.value).toBe('平面図 <A&B>');
    expect(near(t.height, 250, tol) && near(t.p.x, 1000, tol) && near(t.p.y, 6000, tol)).toBe(true);
    // 保存・印刷で元の用紙・縮尺を引き継ぐ
    expect(suggestJwwLayout(back)).toMatchObject({ scale: 50, paperSize: 3 });
    expect(writeJww(back).warnings.some((w) => w.includes('SVG の用紙の中心'))).toBe(true);
    const f = jwwPaperFrame(back)!;
    expect(f).toMatchObject({ paper: 'A3', scale: 50, source: 'svg', landscape: true });
    // 用紙枠の中心は、書き出したときの範囲の中心
    expect(near((f.frame.minX + f.frame.maxX) / 2, page.frame!.cx, 1e-6) && near((f.frame.minY + f.frame.maxY) / 2, page.frame!.cy, 1e-6)).toBe(true);
    // 縮尺を変えて読むと、用紙の左下を原点にする
    const { doc: other } = readSvg(bytes, 'back.svg', { scale: 100 });
    const [l3] = of(other.entities, 'line');
    expect(near(l3.p2.x - l3.p1.x, 10000, 0.1)).toBe(true);
  });

  it('まとめて変換: SVG に書き出し、SVG を読んで DXF にする', async () => {
    const doc = new CadDocument();
    doc.entities.push({ ...baseProps(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } });
    const dxf = (await import('../src/io/dxf/writer.ts')).writeDxfR12(doc, { encoding: 'shift_jis' });
    const opts = { targets: ['svg' as const], jwwPaper: 3, pdf: { paper: 'A4', mono: true, lineWidth: 0.18 } };
    const [out] = await convertDrawing('a.dxf', dxf, opts, { font: null });
    expect(out.ext).toBe('svg');
    const s = new TextDecoder().decode(out.bytes);
    expect(s).toContain('<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="297mm" height="210mm"');
    const [back] = await convertDrawing('a.svg', out.bytes, { ...opts, targets: ['dxf'] }, { font: null });
    const { doc: d2 } = await openCadFile('b.dxf', back.bytes);
    const [l] = of(d2.entities, 'line');
    expect(near(l.p2.x - l.p1.x, 100, 1e-3)).toBe(true);
  });

  it('XML: 実体・CDATA・コメント・閉じ忘れ', () => {
    const r = parseXml('<!DOCTYPE x [<!ENTITY a "あ&amp;">]><r k=\'1 &lt; 2\'><!-- c --><![CDATA[<b>]]>&a;&#x3044;<i>x</r>');
    expect(r.name).toBe('r');
    expect(r.attrs.get('k')).toBe('1 < 2');
    expect(textOf(r)).toBe('<b>あ&いx');
    const long = 'M0 0' + ' L1 1'.repeat(30000);
    expect(parseXml(`<path d="${long}"/>`).attrs.get('d')).toHaveLength(long.length);
  });
});
