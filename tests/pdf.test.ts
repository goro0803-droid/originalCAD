import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, type Entity, type TextEntity } from '../src/core/entities.ts';
import { detectFormat, openCadFile } from '../src/io/formats.ts';
import { suggestJwwLayout, writeJww } from '../src/io/jww/writer.ts';
import { decodeStream } from '../src/io/pdf/filters.ts';
import { inflate } from '../src/io/pdf/inflate.ts';
import { detectScale, PdfSource, readPdf } from '../src/io/pdf/index.ts';
import { PName } from '../src/io/pdf/objects.ts';
import { suggestSxfLayout } from '../src/io/sxf/index.ts';
import { writePdf } from '../src/plot/pdf.ts';
import { defaultPlotSettings, jwwPaperFrame, layoutPlot, MONO_METRICS, recordDrawing } from '../src/plot/plot.ts';

const MM = 25.4 / 72;
const enc = (s: string): Uint8Array => {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
};
const cat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let p = 0;
  for (const b of parts) {
    out.set(b, p);
    p += b.length;
  }
  return out;
};

type Obj = string | { dict: string; data: Uint8Array | string };

/** 番号 1 からのオブジェクトを並べ、表の形の目次（xref）を付けた PDF を作る */
function buildPdf(objs: Obj[], trailerExtra = ''): Uint8Array {
  const parts: Uint8Array[] = [enc('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')];
  let pos = parts[0].length;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(pos);
    let body: Uint8Array;
    if (typeof o === 'string') body = enc(`${i + 1} 0 obj\n${o}\nendobj\n`);
    else {
      const data = typeof o.data === 'string' ? enc(o.data) : o.data;
      body = cat([enc(`${i + 1} 0 obj\n<< ${o.dict} /Length ${data.length} >>\nstream\n`), data, enc('\nendstream\nendobj\n')]);
    }
    parts.push(body);
    pos += body.length;
  });
  let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) x += `${String(o).padStart(10, '0')} 00000 n \n`;
  x += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${pos}\n%%EOF\n`;
  parts.push(enc(x));
  return cat(parts);
}

/** 4 本のベジェ曲線の円（PDF でよく使う形） */
const circlePath = (cx: number, cy: number, r: number): string => {
  const k = 0.5523 * r;
  return (
    `${cx + r} ${cy} m ${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r} c ` +
    `${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy} c ${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r} c ` +
    `${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy} c`
  );
};

const TO_UNICODE = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
3 beginbfchar <0010> <5E73> <0011> <9762> <0012> <56F3> endbfchar
1 beginbfrange <0001> <0003> <0041> endbfrange
endcmap CMapName currentdict /CMap defineresource pop end end`;

/** いろいろな描き方を入れた A4 縦のページ */
function richPdf(): Uint8Array {
  const content = [
    'q',
    '1 0 0 RG 2 w',
    '/OC /oc1 BDC 72 72 m 144 72 l S EMC',
    '/OC /oc2 BDC 0 0 1 RG [6 3] 0 d 72 144 m 216 144 l S EMC',
    '[] 0 d 0 G 0.5 w',
    `${circlePath(300, 500, 36)} S`,
    '400 600 100 50 re S',
    '0 g 100 300 m 120 300 l 110 320 l h f',
    `0.5 g ${circlePath(300, 400, 36)} f`,
    '1 g 0 0 50 50 re f',
    // 角の丸い四角（線 + 90° の円弧）
    '0 G 400 400 m 480 400 l 491.05 400 500 408.95 500 420 c 500 460 l S',
    'Q',
    'BT /F1 10 Tf 72 700 Td (Hello) Tj ( World) Tj ET',
    'BT /F1 12 Tf 1 0 0 1 72 680 Tm [(AB) -3000 (C)] TJ ET',
    'BT /F2 20 Tf 0 1 -1 0 500 100 Tm <001000110012> Tj ET',
    'q BT 3 Tr /F1 10 Tf 72 650 Td (hidden) Tj ET Q',
    'BT /F3 10 Tf 550 800 Td <001000110012> Tj ET',
    '/Fm1 Do',
    'q 100 0 0 100 400 100 cm /Im1 Do Q',
    'BT /F2 8 Tf 72 60 Td <000100020003> Tj ET',
    'BT /F1 9 Tf 300 60 Td (S=1/50) Tj ET',
  ].join('\n');
  return buildPdf([
    /* 1 */ '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [7 0 R 8 0 R] /D << /OFF [8 0 R] >> >> >>',
    /* 2 */ '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 595.28 841.89] >>',
    /* 3 */ '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 9 0 R >> /Properties << /oc1 7 0 R /oc2 8 0 R >> /XObject << /Fm1 10 0 R /Im1 11 0 R >> >> /Contents 6 0 R >>',
    /* 4 */ '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [65 /Alpha /uni3042] >> >>',
    /* 5 */ '<< /Type /Font /Subtype /Type0 /BaseFont /MSGothic /Encoding /Identity-H /DescendantFonts [12 0 R] /ToUnicode 13 0 R >>',
    /* 6 */ { dict: '/Filter /FlateDecode', data: new Uint8Array(deflateSync(enc(content))) },
    /* 7 */ '<< /Type /OCG /Name (Walls) >>',
    /* 8 */ '<< /Type /OCG /Name <FEFF5BF86CD5> >>',
    /* 9 */ '<< /Type /Font /Subtype /Type0 /BaseFont /MSGothic /Encoding /Identity-V /DescendantFonts [12 0 R] /ToUnicode 13 0 R >>',
    /* 10 */ { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Matrix [1 0 0 1 300 300]', data: '0 0 m 50 0 l S' },
    /* 11 */ { dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', data: '\xff' },
    /* 12 */ '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /MSGothic /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /W [1 [500 500 500]] >>',
    /* 13 */ { dict: '', data: TO_UNICODE },
  ]);
}

const texts = (es: Entity[]): TextEntity[] => es.filter((e): e is TextEntity => e.type === 'text');
const near = (a: number, b: number, tol = 1e-3): boolean => Math.abs(a - b) <= tol;

describe('PDF の読み込み', () => {
  it('形式を見分ける（先頭に余分なバイトがあっても）', () => {
    expect(detectFormat('a.pdf', enc('%PDF-1.7\n'))).toBe('pdf');
    expect(detectFormat('a.bin', enc('\n\n  %PDF-1.4\n'))).toBe('pdf');
  });

  it('線・円・四角・塗りつぶし・色・線の太さ・破線・レイヤー', () => {
    const { doc, report } = readPdf(richPdf(), 'rich.pdf', { scale: 1 });
    const es = doc.entities;
    // 赤い線（レイヤー Walls、2 pt = 0.71 mm → 0.70）
    const red = es.find((e) => e.type === 'line' && e.color === 1)!;
    expect(red.layer).toBe('Walls');
    expect(red.lineWeight).toBe(70);
    if (red.type !== 'line') throw new Error();
    expect(near(red.p1.x, 72 * MM) && near(red.p1.y, 72 * MM) && near(red.p2.x, 144 * MM)).toBe(true);
    // 破線（レイヤー 寸法 は初めは非表示）
    const dash = es.find((e) => e.type === 'line' && e.color === 5)!;
    expect(dash.layer).toBe('寸法');
    expect(doc.getLayer('寸法')!.visible).toBe(false);
    const lt = doc.getLineType(dash.lineType)!;
    expect(lt.pattern.map((v) => Math.round(v * 1000) / 1000)).toEqual([Math.round(6 * MM * 1000) / 1000, -Math.round(3 * MM * 1000) / 1000]);
    // 円（4 本のベジェ曲線）
    const c = es.find((e) => e.type === 'circle')!;
    if (c.type !== 'circle') throw new Error();
    expect(near(c.c.x, 300 * MM, 0.01) && near(c.c.y, 500 * MM, 0.01) && near(c.r, 36 * MM, 0.01)).toBe(true);
    // 四角は閉じたポリライン
    expect(es.some((e) => e.type === 'polyline' && e.closed && e.vertices.length === 4)).toBe(true);
    // 線と円弧がつながった形は、ふくらみのあるポリライン
    const rounded = es.find((e) => e.type === 'polyline' && !e.closed)!;
    if (rounded.type !== 'polyline') throw new Error();
    expect(rounded.vertices.map((v) => Math.round(v.bulge * 1000) / 1000)).toEqual([0, 0.414, 0, 0]);
    // 三角形の塗りつぶしはソリッド、円の塗りつぶしはハッチング。白い塗りつぶしは読まない
    expect(es.filter((e) => e.type === 'solid')).toHaveLength(1);
    expect(es.filter((e) => e.type === 'hatch')).toHaveLength(1);
    expect(report.warnings.some((w) => w.includes('白い'))).toBe(true);
    // 入れ子の図形（Form XObject）の線は、行列で動かした位置
    const form = es.find((e) => e.type === 'line' && e.layer === 'PDF_線' && near((e as { p1: { y: number } }).p1.y, 300 * MM));
    expect(form).toBeTruthy();
    // 画像は数えて知らせる
    expect(report.warnings.some((w) => w.includes('画像 1 個'))).toBe(true);
    expect(report.warnings.some((w) => w.includes('PDF のレイヤー 2 個'))).toBe(true);
  });

  it('文字: つなぎ合わせ・字の名前・ToUnicode・回転・縦書き・見えない文字', () => {
    const { doc, report } = readPdf(richPdf(), 'rich.pdf', { scale: 1 });
    const ts = texts(doc.entities);
    const by = (v: string): TextEntity => {
      const t = ts.find((x) => x.value === v);
      if (!t) throw new Error(`${v} がない: ${ts.map((x) => x.value).join(' / ')}`);
      return t;
    };
    const hello = by('Hello World');
    expect(near(hello.p.x, 72 * MM) && near(hello.p.y, 700 * MM) && near(hello.height, 10 * MM)).toBe(true);
    expect(hello.layer).toBe('PDF_文字');
    // Differences の字の名前（Alpha・uni3042）。TJ の大きなすき間で分かれる
    by('Αあ');
    const C = by('C');
    expect(C.p.x).toBeGreaterThan(72 * MM + 3 * 12 * MM);
    // Identity-H + ToUnicode、90° 回転
    const plan = ts.find((t) => t.value === '平面図' && !t.vertical)!;
    expect(near(plan.rotation, Math.PI / 2)).toBe(true);
    expect(near(plan.height, 20 * MM)).toBe(true);
    // Identity-V は縦書き
    const v = ts.find((t) => t.value === '平面図' && t.vertical)!;
    expect(v.vertical).toBe('font');
    expect(near(v.rotation, (3 * Math.PI) / 2)).toBe(true);
    // 幅の表（W）で並ぶ半角
    by('ABC');
    // 見えない文字は読まない
    expect(ts.some((t) => t.value === 'hidden')).toBe(false);
    expect(report.warnings.some((w) => w.includes('見えない文字 1 個'))).toBe(true);
  });

  it('縮尺を図面の表記から選び、実寸にする', () => {
    const src = new PdfSource(richPdf());
    expect(src.info(0).paper).toBe('A4');
    expect(src.info(0).landscape).toBe(false);
    expect(src.guessScale(0)).toEqual({ scale: 50, found: 'S=1/50' });
    const { doc, report } = readPdf(richPdf(), 'rich.pdf', { source: src });
    const c = doc.entities.find((e) => e.type === 'circle')!;
    if (c.type !== 'circle') throw new Error();
    expect(near(c.r, 36 * MM * 50, 0.5)).toBe(true);
    expect(doc.header.ltScale).toBe(50);
    expect(report.warnings[0]).toContain('1/50');
  });

  it('縮尺の表記の見つけ方', () => {
    expect(detectScale(['平面図 S=1/100'], 'A3')?.scale).toBe(100);
    expect(detectScale(['縮尺 １：５０'], null)?.scale).toBe(50);
    // 用紙ごとの縮尺は、このページの用紙に合うほう
    expect(detectScale(['A1:1/100 A3:1/200'], 'A3')?.scale).toBe(200);
    expect(detectScale(['A1:1/100 A3:1/200'], 'A1')?.scale).toBe(100);
    // 日付や分数の一部は縮尺としない
    expect(detectScale(['2026/1/15', '11/100'], null)).toBeNull();
  });

  it('xref ストリーム・オブジェクトストリーム・PNG 予測・ページの回転と切り抜き', () => {
    const content = enc('0 0 1 RG 10 10 m 110 10 l S');
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /CropBox [10 10 190 90] /Rotate 90 /Contents 4 0 R >>'];
    let head = '';
    let body = '';
    for (let i = 0; i < objs.length; i++) {
      head += `${i + 1} ${body.length} `;
      body += objs[i] + '\n';
    }
    const stm = enc(head + body);
    const parts: Uint8Array[] = [enc('%PDF-1.5\n')];
    let pos = parts[0].length;
    const off4 = pos;
    const o4 = cat([enc(`4 0 obj\n<< /Length ${content.length} >>\nstream\n`), content, enc('\nendstream\nendobj\n')]);
    parts.push(o4);
    pos += o4.length;
    const off5 = pos;
    const z5 = new Uint8Array(deflateSync(stm));
    const o5 = cat([enc(`5 0 obj\n<< /Type /ObjStm /N 3 /First ${head.length} /Filter /FlateDecode /Length ${z5.length} >>\nstream\n`), z5, enc('\nendstream\nendobj\n')]);
    parts.push(o5);
    pos += o5.length;
    const off6 = pos;
    // 目次の行（種類 1 バイト・位置 4 バイト・番号 2 バイト）を PNG の「上」予測で圧縮
    const rows = [
      [0, 0, 0],
      [2, 5, 0],
      [2, 5, 1],
      [2, 5, 2],
      [1, off4, 0],
      [1, off5, 0],
      [1, off6, 0],
    ].map(([t, a, b]) => [t, (a >>> 24) & 255, (a >>> 16) & 255, (a >>> 8) & 255, a & 255, (b >> 8) & 255, b & 255]);
    const raw: number[] = [];
    let prev = new Array(7).fill(0);
    for (const r of rows) {
      raw.push(2, ...r.map((v, i) => (v - prev[i]) & 255));
      prev = r;
    }
    const z6 = new Uint8Array(deflateSync(new Uint8Array(raw)));
    parts.push(
      cat([
        enc(`6 0 obj\n<< /Type /XRef /Size 7 /W [1 4 2] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 7 >> /Length ${z6.length} >>\nstream\n`),
        z6,
        enc(`\nendstream\nendobj\nstartxref\n${off6}\n%%EOF\n`),
      ]),
    );
    const { doc, report } = readPdf(cat(parts), 'x.pdf', { scale: 1 });
    expect(report.version).toBe('1.5');
    expect(report.warnings.some((w) => w.includes('目次が壊れて'))).toBe(false);
    const l = doc.entities[0];
    if (l.type !== 'line') throw new Error();
    // 切り抜いた 180 × 80 pt を時計回りに 90° 回して、80 × 180 pt の縦長に
    expect(near(l.p1.x, 0) && near(l.p1.y, 180 * MM) && near(l.p2.x, 0) && near(l.p2.y, 80 * MM)).toBe(true);
    expect(new PdfSource(cat(parts)).info(0)).toMatchObject({ landscape: false });
  });

  it('目次が壊れていても、ファイル全体を調べて読む', () => {
    const good = richPdf();
    // 先頭に余分な行を入れて、目次の位置をすべてずらす
    const bad = cat([good.subarray(0, 9), enc('% 余分な行がずれの元\n'), good.subarray(9)]);
    const { doc, report } = readPdf(bad, 'bad.pdf', { scale: 1 });
    expect(texts(doc.entities).some((t) => t.value === 'Hello World')).toBe(true);
    expect(report.warnings.some((w) => w.includes('目次が壊れて'))).toBe(true);
  });

  it('暗号化された PDF・画像だけの PDF は、理由を知らせて読まない', async () => {
    const encrypted = buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>', '<< /Filter /Standard /V 1 /R 2 >>'], '/Encrypt 4 0 R ');
    await expect(openCadFile('e.pdf', encrypted)).rejects.toThrow(/暗号化/);
    const scanned = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Im 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', data: 'q 100 0 0 100 0 0 cm /Im Do Q' },
      { dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', data: '\x00' },
    ]);
    await expect(openCadFile('s.pdf', scanned)).rejects.toThrow(/画像だけ/);
  });

  it('このソフトで書いた PDF を読み戻すと、大きさ・文字が同じ', async () => {
    const doc = new CadDocument();
    doc.entities.push(
      { ...baseProps(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...baseProps(), type: 'circle', c: { x: 50, y: 50 }, r: 20 },
      { ...baseProps(), type: 'arc', c: { x: 150, y: 50 }, r: 30, a0: 0, a1: Math.PI / 2 },
      {
        ...baseProps(),
        type: 'text',
        p: { x: 0, y: 120 },
        height: 5,
        rotation: 0,
        value: '平面図 S=1/1',
        widthFactor: 1,
        oblique: 0,
        hAlign: 0,
        vAlign: 0,
        style: 'STANDARD',
      },
    );
    const rec = recordDrawing(doc);
    const settings = { ...defaultPlotSettings(rec), scale: 1 as const };
    const page = layoutPlot(rec, settings, MONO_METRICS)!;
    const { doc: back } = readPdf(await writePdf([page], null), 'back.pdf');
    const line = back.entities.find((e) => e.type === 'line')!;
    if (line.type !== 'line') throw new Error();
    expect(near(Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y), 100, 0.01)).toBe(true);
    const c = back.entities.find((e) => e.type === 'circle')!;
    if (c.type !== 'circle') throw new Error();
    expect(near(c.r, 20, 0.01)).toBe(true);
    const a = back.entities.find((e) => e.type === 'arc')!;
    if (a.type !== 'arc') throw new Error();
    // 角度は 2π を法として比べる（座標の丸めで 0° が 359.999° になることがある）
    const sameAngle = (x: number, y: number): boolean => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y))) < 0.001;
    expect(near(a.r, 30, 0.01) && sameAngle(a.a0, 0) && sameAngle(a.a1, Math.PI / 2)).toBe(true);
    expect(near(a.c.x - c.c.x, 100, 0.01) && near(a.c.y - c.c.y, 0, 0.01)).toBe(true);
    const t = texts(back.entities);
    expect(t.map((x) => x.value).join('|')).toContain('平面図');
    expect(near(t[0].height, 5, 0.01)).toBe(true);
  });

  it('PDF から読んだ図面は、保存・印刷で元の用紙・縮尺を引き継ぐ', () => {
    const { doc } = readPdf(richPdf(), 'rich.pdf', { scale: 50 });
    expect(suggestJwwLayout(doc)).toMatchObject({ scale: 50, paperSize: 4 });
    expect(suggestSxfLayout(doc)).toMatchObject({ scale: 50, paperSize: 4 });
    const r = writeJww(doc);
    expect(r.warnings.some((w) => w.includes('PDF の用紙の中心'))).toBe(true);
    const f = jwwPaperFrame(doc)!;
    expect(f).toMatchObject({ paper: 'A4', scale: 50, source: 'pdf', landscape: false });
    expect(near(f.frame.maxX, 595.28 * MM * 50, 0.1)).toBe(true);
  });

  it('すべてのページを左から並べる', () => {
    const p = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 100 100] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>',
      '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>',
      { dict: '', data: '0 0 m 10 0 l S' },
    ]);
    const { doc, report } = readPdf(p, 'p.pdf', { scale: 1 });
    const xs = doc.entities.map((e) => (e.type === 'line' ? e.p1.x : NaN));
    expect(xs.length).toBe(2);
    expect(near(xs[1] - xs[0], 100 * MM * 1.1)).toBe(true);
    expect(report.warnings[0]).toContain('2 ページ');
  });
});

describe('PDF の圧縮・フィルター', () => {
  it('zlib を展開する。途中で切れていても、そこまでを返す', () => {
    const data = new Uint8Array(20000);
    for (let i = 0; i < data.length; i++) data[i] = (i * 7 + (i >> 5)) & 255;
    const z = new Uint8Array(deflateSync(data));
    const r = inflate(z);
    expect(r.ok).toBe(true);
    expect(r.data).toEqual(data);
    const cut = inflate(z.subarray(0, Math.floor(z.length / 2)));
    expect(cut.ok).toBe(false);
    expect(cut.data.length).toBeGreaterThan(1000);
    expect(cut.data).toEqual(data.subarray(0, cut.data.length));
  });

  it('LZW・ASCIIHex・ASCII85・RunLength', () => {
    const id = (v: unknown) => v as never;
    const dec = (filter: string, raw: string): string => {
      const r = decodeStream(new Map([['Filter', PName.of(filter)]]), enc(raw), id)!;
      return new TextDecoder('latin1').decode(r.data);
    };
    // PDF の仕様書の LZW の例
    expect(dec('LZWDecode', '\x80\x0b\x60\x50\x22\x0c\x0c\x85\x01')).toBe('\x2d\x2d\x2d\x2d\x2d\x41\x2d\x2d\x2d\x42');
    expect(dec('ASCIIHexDecode', '48 65 6C6C 6F>')).toBe('Hello');
    expect(dec('ASCII85Decode', '<~87cURD]i,"Ebo7~>')).toBe('Hello World');
    expect(dec('ASCII85Decode', 'z!<N~>')).toBe('\x00\x00\x00\x00\x01\x02');
    expect(dec('RunLengthDecode', '\x02abc\xfdz\x80')).toBe('abczzzz');
  });
});
