import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, type Entity } from '../src/core/entities.ts';
import { detectFormat, openCadFile, SAVE_FORMATS } from '../src/io/formats.ts';
import { jwsBBox, parseJws, serializeJws } from '../src/io/jww/format.ts';
import { writeJww } from '../src/io/jww/writer.ts';
import { readSxfZip, writeSxf, writeSxfZip } from '../src/io/sxf/index.ts';
import { crc32, isZip, makeZip, readZip } from '../src/io/zip.ts';

function sampleDoc(): CadDocument {
  const doc = new CadDocument();
  doc.fileName = '試験.dxf';
  doc.ensureLayer('壁', 1);
  const P = () => baseProps('壁');
  const ents: Entity[] = [
    { ...P(), type: 'line', p1: { x: 1000, y: 1000 }, p2: { x: 3000, y: 1000 } },
    { ...P(), type: 'line', p1: { x: 3000, y: 1000 }, p2: { x: 3000, y: 2000 } },
    { ...P(), type: 'circle', c: { x: 2000, y: 1500 }, r: 300 },
    {
      ...P(),
      type: 'text',
      p: { x: 1100, y: 1100 },
      height: 250,
      rotation: 0,
      value: '便器',
      widthFactor: 1,
      oblique: 0,
      hAlign: 0,
      vAlign: 0,
      style: 'STANDARD',
    } as Entity,
  ];
  doc.entities.push(...ents);
  return doc;
}

const textOf = (b: Uint8Array, a: number, n: number): string => new TextDecoder('latin1').decode(b.subarray(a, a + n));

describe('JWS（Jw_cad の図形ファイル）', () => {
  it('書いたものは JwsData. で始まり、200 バイト目に版がある', () => {
    const { bytes } = writeJww(sampleDoc(), { scale: 50, jws: true, time: 0 });
    expect(textOf(bytes, 0, 8)).toBe('JwsData.');
    expect(textOf(bytes, 8, 192)).toBe('.'.repeat(192));
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(200, true)).toBe(600);
    expect(detectFormat('x.bin', bytes)).toBe('jws');
  });

  it('読み書きで中身が変わらない（バイト単位で同じ）', () => {
    const { bytes } = writeJww(sampleDoc(), { scale: 50, jws: true, time: 0 });
    const f = parseJws(bytes);
    expect(f.info.scales.every((s) => s === 50)).toBe(true);
    expect(f.entities.length).toBe(4);
    expect(serializeJws(f).bytes).toEqual(bytes);
  });

  it('中心を原点に移した図形は、原点が基準点で、範囲が図形を囲む', () => {
    const { bytes, warnings } = writeJww(sampleDoc(), { scale: 50, jws: true, time: 0 });
    const f = parseJws(bytes);
    expect(f.info.baseX).toBe(0);
    expect(f.info.baseY).toBe(0);
    // 図形は実寸 2000 × 1000（文字・円を含む）→ 1/50 で図寸 40 × 20 前後。中心が原点
    const [x0, y0, x1, y1] = f.info.bbox;
    expect(x0).toBeCloseTo(-20, 0);
    expect(x1).toBeCloseTo(20, 0);
    expect(y0).toBeCloseTo(-10, 0);
    expect(y1).toBeCloseTo(10, 0);
    expect(warnings.join()).toContain('基準点');
    expect(warnings.join()).not.toContain('用紙の中央');
  });

  it('開くと実寸に戻り、基準点を覚えていて、JWS で保存し直すと同じ基準点になる', async () => {
    const { bytes } = writeJww(sampleDoc(), { scale: 50, jws: true, time: 0 });
    const { doc, report } = await openCadFile('a.jws', bytes);
    expect(report.format).toContain('JWS');
    expect(doc.sourceExtras.jwsBase).toEqual({ x: 0, y: 0 });
    const line = doc.entities.find((e) => e.type === 'line')!;
    expect(line.type === 'line' && Math.abs(line.p2.x - line.p1.x)).toBeCloseTo(2000, 6);
    const again = parseJws(writeJww(doc, { jws: true, time: 0 }).bytes);
    expect(again.info.scales[0]).toBe(50);
    expect(again.info.baseX).toBe(0);
  });

  it('基準点のある JWS を開いて保存し直しても、基準点と座標が変わらない', async () => {
    const f = parseJws(writeJww(sampleDoc(), { scale: 50, jws: true, time: 0 }).bytes);
    f.info.baseX = 12.5;
    f.info.baseY = -7;
    f.info.bbox = jwsBBox(f.entities, f.blocks, { x: 12.5, y: -7 });
    const src = serializeJws(f).bytes;
    const { doc } = await openCadFile('b.jws', src);
    const g = parseJws(writeJww(doc, { jws: true, time: 0 }).bytes);
    expect([g.info.baseX, g.info.baseY]).toEqual([12.5, -7]);
    const sen = (x: typeof f) => x.entities.filter((e) => e.kind === 'sen').map((e) => e.kind === 'sen' && [e.x1, e.y1, e.x2, e.y2]);
    const a = sen(f).flat() as number[];
    const b = sen(g).flat() as number[];
    a.forEach((v, i) => expect(b[i]).toBeCloseTo(v, 9));
  });

  it('範囲は基準点も含む', () => {
    const f = parseJws(writeJww(sampleDoc(), { scale: 50, jws: true, time: 0 }).bytes);
    const b = jwsBBox(f.entities, f.blocks, { x: 100, y: 100 });
    expect(b[2]).toBe(100);
    expect(b[3]).toBe(100);
  });

  it('保存形式の一覧から JWS を選べる', async () => {
    const fmt = SAVE_FORMATS.find((f) => f.id === 'jws')!;
    expect(fmt.ext).toBe('jws');
    const { bytes } = await fmt.write(sampleDoc(), { jww: { scale: 20, center: true, time: 0 } });
    expect(parseJws(bytes).info.scales[0]).toBe(20);
  });
});

/** Jw_cad に付属の図形ファイル（《図形01》建築１ など）。リポジトリには含めず、あれば読んで確かめる */
const JW_DIR = [process.env.JWW_SAMPLE_DIR, join(homedir(), 'OneDrive/Documents/Tool/jwwPortable/App/jww')].find(
  (d): d is string => !!d && existsSync(d),
);
function findJws(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) findJws(p, out);
    else if (n.toLowerCase().endsWith('.jws')) out.push(p);
  }
  return out;
}
const JWS_FILES = JW_DIR ? findJws(JW_DIR) : [];
const withJws = JWS_FILES.length ? describe : describe.skip;

withJws('Jw_cad 付属の図形ファイル', () => {
  it('すべて最後まで読め、書き戻すとバイト単位で同じになる', () => {
    for (const p of JWS_FILES) {
      const b = new Uint8Array(readFileSync(p));
      const f = parseJws(b);
      expect(serializeJws(f).bytes, p).toEqual(b);
      // 自前で計算した範囲は、元の範囲を含む
      const m = jwsBBox(f.entities, f.blocks, { x: f.info.baseX, y: f.info.baseY });
      expect(m[0], p).toBeLessThanOrEqual(f.info.bbox[0] + 0.01);
      expect(m[1], p).toBeLessThanOrEqual(f.info.bbox[1] + 0.01);
      expect(m[2], p).toBeGreaterThanOrEqual(f.info.bbox[2] - 0.01);
      expect(m[3], p).toBeGreaterThanOrEqual(f.info.bbox[3] - 0.01);
    }
    // ファイルが多く、ほかの試験と並べて走らせると 5 秒を超えることがある
  }, 30_000);

  it('図面として開ける', async () => {
    for (const p of JWS_FILES.slice(0, 40)) {
      const { doc } = await openCadFile(p.replace(/^.*[\\/]/, ''), new Uint8Array(readFileSync(p)));
      expect(doc.entities.length, p).toBeGreaterThan(0);
    }
  });
});

describe('ZIP', () => {
  it('CRC-32 が正しい', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('作った ZIP を読み戻せる（日本語の名前・圧縮する／しない）', async () => {
    const big = new TextEncoder().encode('ABCDEFGH'.repeat(500));
    const tiny = new Uint8Array([1, 2, 3]);
    const z = await makeZip([
      { name: '図面.sfc', data: big },
      { name: 'img/a.jpg', data: tiny },
      { name: '😀.txt', data: tiny },
    ]);
    expect(isZip(z)).toBe(true);
    expect(z.length).toBeLessThan(big.length);
    const back = await readZip(z);
    expect(back.map((e) => e.name)).toEqual(['図面.sfc', 'img/a.jpg', '😀.txt']);
    expect(back[0].data).toEqual(big);
    expect(back[1].data).toEqual(tiny);
  });

  it('壊れた ZIP はわかりやすい言葉で失敗する', async () => {
    await expect(readZip(new Uint8Array(40))).rejects.toThrow(/ZIP/);
  });
});

describe('SFZ・P2Z（SXF を ZIP で圧縮したもの）', () => {
  it('P2Z を書いて開くと、中の P21 と同じ図面になる', async () => {
    const doc = sampleDoc();
    const z = await writeSxfZip(doc, 'p2z', { scale: 50, paperSize: 3, center: true });
    expect(detectFormat('a.p2z', z.bytes)).toBe('p2z');
    const files = await readZip(z.bytes);
    expect(files.map((f) => f.name)).toEqual(['試験.p21']);
    const plain = writeSxf(doc, 'p21', { scale: 50, paperSize: 3, center: true }, { fileName: '試験.p21' });
    expect(new TextDecoder().decode(files[0].data).replace(/\d{4}-\d\d-\d\dT[\d:]+/g, '')).toBe(
      new TextDecoder().decode(plain.bytes).replace(/\d{4}-\d\d-\d\dT[\d:]+/g, ''),
    );
    const { doc: back, report } = await openCadFile('a.p2z', z.bytes);
    expect(report.format).toContain('P2Z');
    expect(back.entities.filter((e) => e.type === 'line').length).toBe(2);
    expect(back.fileName).toBe('a.p2z');
  });

  it('SFZ を書いて開ける', async () => {
    const fmt = SAVE_FORMATS.find((f) => f.id === 'sfz')!;
    const { bytes } = await fmt.write(sampleDoc(), { sxf: { scale: 50, paperSize: 3, center: true } });
    expect((await readZip(bytes))[0].name).toBe('試験.sfc');
    const { doc, report } = await openCadFile('b.sfz', bytes);
    expect(report.format).toContain('SFZ');
    expect(doc.entities.some((e) => e.type === 'text')).toBe(true);
  });

  it('一緒に入っている画像などは読み込まないことを知らせる', async () => {
    const sfc = writeSxf(sampleDoc(), 'sfc', { scale: 50 }).bytes;
    const z = await makeZip([
      { name: 'DRAW.SFC', data: sfc },
      { name: 'PHOTO.JPG', data: new Uint8Array([0xff, 0xd8]) },
    ]);
    const { report } = await readSxfZip(z, 'draw.sfz', 'sfz');
    expect(report.warnings.join()).toContain('PHOTO.JPG');
  });

  it('図面の入っていない ZIP は開けない', async () => {
    const z = await makeZip([{ name: 'a.txt', data: new Uint8Array([1]) }]);
    await expect(openCadFile('a.sfz', z)).rejects.toThrow(/SFC・P21/);
  });
});
