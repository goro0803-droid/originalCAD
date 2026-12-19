/**
 * 用紙に置いた図面（PlotPage）を PDF にする。
 *  - 線・円弧・塗りつぶしは図形のまま（ベクター）で書くので、拡大してもぼやけない
 *  - 文字は日本語フォント（MS ゴシックなど）の使う字だけを埋め込む。どのパソコンでも同じ見た目になり、文字の検索・コピーもできる
 *  - フォントが使えないとき（Web 版など）は、フォントを埋め込まず「MS ゴシック」を指定する（表示はパソコンのフォントに任せる）
 */
import type { PaperPath } from './path.ts';
import type { PlotPage, RGB } from './plot.ts';
import type { TrueTypeFont } from './truetype.ts';
import { $t } from '../i18n/index.ts';

/** 1 mm を PDF の単位（1/72 インチ）で表した値 */
const PT = 72 / 25.4;

const num = (v: number): string => {
  const s = (Math.round(v * 1000) / 1000).toString();
  return s === '-0' ? '0' : s;
};

const ascii = (s: string): Uint8Array => {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
};

const hex4 = (v: number): string => v.toString(16).padStart(4, '0').toUpperCase();

/** UTF-16BE（BOM 付き）の 16 進文字列。PDF の題名など日本語を含む文字列に使う */
const utf16Hex = (s: string): string => {
  let h = 'FEFF';
  for (let i = 0; i < s.length; i++) h += hex4(s.charCodeAt(i));
  return `<${h}>`;
};

export async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function pathOps(p: PaperPath, out: string[]): void {
  for (let i = 0; i < p.length; ) {
    switch (p[i]) {
      case 0:
        out.push(`${num(p[i + 1])} ${num(p[i + 2])} m`);
        i += 3;
        break;
      case 1:
        out.push(`${num(p[i + 1])} ${num(p[i + 2])} l`);
        i += 3;
        break;
      case 2:
        out.push(`${num(p[i + 1])} ${num(p[i + 2])} ${num(p[i + 3])} ${num(p[i + 4])} ${num(p[i + 5])} ${num(p[i + 6])} c`);
        i += 7;
        break;
      default:
        out.push('h');
        i += 1;
    }
  }
}

const rgb = ([r, g, b]: RGB): string => `${num(r / 255)} ${num(g / 255)} ${num(b / 255)}`;

/** 文字を PDF の文字列にする方法（埋め込むフォントと、埋め込まないフォント） */
interface TextEncoderFn {
  encode(s: string): string;
}

class EmbeddedText implements TextEncoderFn {
  font: TrueTypeFont;
  /** 使った字の番号 → 文字（検索・コピー用の対応表に使う） */
  used = new Map<number, number>();
  constructor(font: TrueTypeFont) {
    this.font = font;
  }
  encode(s: string): string {
    let h = '';
    for (const ch of s) {
      let cp = ch.codePointAt(0)!;
      if (cp < 0x20) cp = 0x20;
      const g = this.font.glyphId(cp);
      if (!this.used.has(g)) this.used.set(g, cp);
      h += hex4(g);
    }
    return `<${h}>`;
  }
}

class SystemText implements TextEncoderFn {
  encode(s: string): string {
    let h = '';
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c < 0x20) c = 0x20;
      // UCS-2 で表せない字（サロゲートペア）は「〓」にする
      if (c >= 0xd800 && c <= 0xdfff) {
        if (c <= 0xdbff) i++;
        c = 0x3013;
      }
      h += hex4(c);
    }
    return `<${h}>`;
  }
}

function pageContent(page: PlotPage, text: TextEncoderFn): string {
  const out: string[] = [];
  out.push('q');
  // 以後の座標・線の太さはすべて mm。倍率は小数 3 桁に丸めると 0.0125% 大きくなるので、細かく書く
  const k = PT.toFixed(8);
  out.push(`${k} 0 0 ${k} 0 0 cm`);
  out.push('0 J 1 j');
  const c = page.clip;
  out.push(`${num(c.x)} ${num(c.y)} ${num(c.w)} ${num(c.h)} re W n`);
  for (const f of page.fills) {
    out.push(`${rgb(f.rgb)} rg`);
    pathOps(f.path, out);
    out.push('f*');
  }
  for (const s of page.strokes) {
    out.push(`${rgb(s.rgb)} RG ${num(s.width)} w [${s.dash ? s.dash.map(num).join(' ') : ''}] 0 d`);
    pathOps(s.path, out);
    out.push('S');
  }
  if (page.texts.length) {
    out.push('BT /F1 1 Tf');
    let last = '';
    for (const t of page.texts) {
      const col = rgb(t.rgb);
      if (col !== last) {
        out.push(`${col} rg`);
        last = col;
      }
      out.push(`${t.m.map(num).join(' ')} Tm ${text.encode(t.value)} Tj`);
    }
    out.push('ET');
  }
  for (const d of page.dots) {
    out.push(`${rgb(d.rgb)} rg ${num(d.x - d.size / 2)} ${num(d.y - d.size / 2)} ${num(d.size)} ${num(d.size)} re f`);
  }
  out.push('Q');
  return out.join('\n');
}

/** PDF のオブジェクトを並べて、最後に目次（xref）を付ける */
class PdfFile {
  private objs: Uint8Array[][] = [];

  alloc(): number {
    this.objs.push([]);
    return this.objs.length;
  }

  set(n: number, dict: string): void {
    this.objs[n - 1] = [ascii(dict)];
  }

  setStream(n: number, dict: string, data: Uint8Array): void {
    this.objs[n - 1] = [ascii(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, ascii('\nendstream')];
  }

  bytes(root: number, info: number): Uint8Array {
    const parts: Uint8Array[] = [ascii('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')];
    let pos = parts[0].length;
    const offsets: number[] = [];
    this.objs.forEach((body, i) => {
      offsets.push(pos);
      const head = ascii(`${i + 1} 0 obj\n`);
      const tail = ascii('\nendobj\n');
      parts.push(head, ...body, tail);
      pos += head.length + body.reduce((s, b) => s + b.length, 0) + tail.length;
    });
    let xref = `xref\n0 ${this.objs.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) xref += `${String(o).padStart(10, '0')} 00000 n \n`;
    xref += `trailer\n<< /Size ${this.objs.length + 1} /Root ${root} 0 R /Info ${info} 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
    parts.push(ascii(xref));
    const out = new Uint8Array(parts.reduce((s, b) => s + b.length, 0));
    let p = 0;
    for (const b of parts) {
      out.set(b, p);
      p += b.length;
    }
    return out;
  }
}

/** 埋め込むフォントの名前に付ける 6 文字（使った字の組み合わせから決める） */
function subsetTag(gids: number[]): string {
  let h = 2166136261;
  for (const g of gids) h = Math.imul(h ^ g, 16777619) >>> 0;
  let s = '';
  for (let i = 0; i < 6; i++) {
    s += String.fromCharCode(65 + (h % 26));
    h = Math.floor(h / 26) + i * 7919;
  }
  return s;
}

function pdfDate(d: Date): string {
  const p = (v: number) => String(v).padStart(2, '0');
  const tz = -d.getTimezoneOffset();
  const sign = tz >= 0 ? '+' : '-';
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${sign}${p(Math.floor(Math.abs(tz) / 60))}'${p(Math.abs(tz) % 60)}'`;
}

export interface PdfOptions {
  /** 作成日時（テストで固定するため） */
  date?: Date;
}

/**
 * PDF を作る。font は埋め込む日本語フォント（埋め込み禁止のフォントや null なら埋め込まない）
 */
export async function writePdf(pages: PlotPage[], font: TrueTypeFont | null, opts: PdfOptions = {}): Promise<Uint8Array> {
  if (!pages.length) throw new Error($t`PDF にするページがありません`);
  const embedded = font && font.canEmbed ? new EmbeddedText(font) : null;
  const text: TextEncoderFn = embedded ?? new SystemText();
  const pdf = new PdfFile();
  const catalog = pdf.alloc();
  const pagesObj = pdf.alloc();
  const info = pdf.alloc();
  const fontObj = pdf.alloc();

  const kids: number[] = [];
  for (const page of pages) {
    const pageObj = pdf.alloc();
    const contents = pdf.alloc();
    kids.push(pageObj);
    const data = await deflate(ascii(pageContent(page, text)));
    pdf.setStream(contents, '/Filter /FlateDecode', data);
    pdf.set(
      pageObj,
      `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${num(page.width * PT)} ${num(page.height * PT)}] ` +
        `/Resources << /Font << /F1 ${fontObj} 0 R >> >> /Contents ${contents} 0 R >>`,
    );
  }
  pdf.set(catalog, `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`);
  pdf.set(pagesObj, `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`);
  pdf.set(
    info,
    `<< /Title ${utf16Hex(pages[0].title)} /Producer (originalCAD) /Creator (originalCAD) /CreationDate (${pdfDate(opts.date ?? new Date())}) >>`,
  );

  if (embedded && font) {
    const gids = [...embedded.used.keys()].sort((a, b) => a - b);
    const name = `${subsetTag(gids)}+${font.postscriptName.replace(/[^A-Za-z0-9-]/g, '')}`;
    const upm = font.unitsPerEm;
    const s = (v: number) => Math.round((v * 1000) / upm);
    const cid = pdf.alloc();
    const desc = pdf.alloc();
    const file = pdf.alloc();
    const toUni = pdf.alloc();
    const raw = font.subset(gids);
    pdf.setStream(file, `/Filter /FlateDecode /Length1 ${raw.length}`, await deflate(raw));
    const [x0, y0, x1, y1] = font.bbox;
    pdf.set(
      desc,
      `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${s(x0)} ${s(y0)} ${s(x1)} ${s(y1)}] /ItalicAngle 0 ` +
        `/Ascent ${s(font.ascender)} /Descent ${s(font.descender)} /CapHeight ${s(font.capHeight)} /StemV 80 /FontFile2 ${file} 0 R >>`,
    );
    const w = gids.map((g) => `${g} [${s(font.advance(g))}]`).join(' ');
    pdf.set(
      cid,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
        `/FontDescriptor ${desc} 0 R /DW 1000 /W [${w}] /CIDToGIDMap /Identity >>`,
    );
    pdf.setStream(toUni, '/Filter /FlateDecode', await deflate(ascii(toUnicodeCMap(embedded.used))));
    pdf.set(
      fontObj,
      `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUni} 0 R >>`,
    );
  } else {
    // フォントを埋め込まない（PDF を開くパソコンの MS ゴシックで表示される）
    const cid = pdf.alloc();
    const desc = pdf.alloc();
    pdf.set(
      desc,
      '<< /Type /FontDescriptor /FontName /MS-Gothic /Flags 4 /FontBBox [0 -141 1000 859] /ItalicAngle 0 /Ascent 859 /Descent -141 /CapHeight 680 /StemV 80 >>',
    );
    pdf.set(
      cid,
      `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /MS-Gothic /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> ` +
        `/FontDescriptor ${desc} 0 R /DW 1000 /W [1 95 500 231 632 500] >>`,
    );
    pdf.set(fontObj, `<< /Type /Font /Subtype /Type0 /BaseFont /MS-Gothic /Encoding /UniJIS-UCS2-H /DescendantFonts [${cid} 0 R] >>`);
  }
  return pdf.bytes(catalog, info);
}

/** 字の番号 → 文字の対応表（PDF の文字を検索・コピーできるようにする） */
function toUnicodeCMap(used: Map<number, number>): string {
  const entries = [...used.entries()].sort((a, b) => a[0] - b[0]);
  const lines: string[] = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    lines.push(`${chunk.length} beginbfchar`);
    for (const [g, cp] of chunk) {
      let u = '';
      for (const unit of String.fromCodePoint(cp)) for (let j = 0; j < unit.length; j++) u += hex4(unit.charCodeAt(j));
      lines.push(`<${hex4(g)}> <${u}>`);
    }
    lines.push('endbfchar');
  }
  lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
  return lines.join('\n');
}
