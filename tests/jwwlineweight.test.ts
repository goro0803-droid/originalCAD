import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, type Entity, type LineEntity } from '../src/core/entities.ts';
import { jwPenWidthMm, jwWidthUnitMm } from '../src/io/jww/common.ts';
import { defaultJwwHeader } from '../src/io/jww/defaults.ts';
import { parseJww, serializeJww, type JwwBase, type JwwEntity, type JwwFile } from '../src/io/jww/format.ts';
import { readJww } from '../src/io/jww/reader.ts';
import { writeJww } from '../src/io/jww/writer.ts';

const base = (penColor: number, penWidth = 0): JwwBase => ({ group: 0, penStyle: 1, penColor, penWidth, layer: 0, gLayer: 0, flag: 0 });
const sen = (b: JwwBase, y: number): JwwEntity => ({ kind: 'sen', base: b, x1: 0, y1: y, x2: 10, y2: y });

function jww(entities: JwwEntity[], tweak?: (f: JwwFile) => void): Uint8Array {
  const file: JwwFile = { header: defaultJwwHeader(), entities, blocks: [], images: [], warnings: [] };
  tweak?.(file);
  return serializeJww(file).bytes;
}

const lines = (doc: CadDocument) => doc.entities.filter((e): e is LineEntity => e.type === 'line');

describe('JWW の線の太さ', () => {
  it('線色ごとの印刷線幅（ドット = 600 dpi）を、いちばん近い線の太さにする', () => {
    // 既定の印刷線幅: 線色 1〜8 は 1〜8 ドット
    const bytes = jww([1, 2, 3, 4, 5, 6, 7, 8].map((c, i) => sen(base(c), i)));
    const lw = lines(readJww(bytes, 'a.jww').doc).map((e) => e.lineWeight);
    expect(lw).toEqual([5, 9, 13, 18, 20, 25, 30, 35]);
  });

  it('図形の線幅・SXF 拡張線色・1/100 mm 単位の図面', () => {
    const a = readJww(jww([sen(base(2, 12), 0), sen(base(101), 1)]), 'b.jww').doc;
    // 図形の線幅 12 ドット ≒ 0.51 mm、SXF 拡張線色の線幅 18 = 0.18 mm
    expect(lines(a).map((e) => e.lineWeight)).toEqual([50, 18]);
    // 線描画の最大幅が -1 なら 1/100 mm 単位
    const b = readJww(
      jww([sen(base(3), 0)], (f) => {
        f.header.maxDrawWidth = -1;
        f.header.prtPens[3].width = 35;
      }),
      'c.jww',
    ).doc;
    expect(lines(b)[0].lineWeight).toBe(35);
    expect(jwWidthUnitMm(defaultJwwHeader())).toBeCloseTo(25.4 / 600, 12);
  });

  it('文字・点には線の太さを付けない', () => {
    const bytes = jww([{ kind: 'ten', base: base(8), x: 0, y: 0, temporary: 0, code: 0, angle: 0, scale: 0 }]);
    const doc = readJww(bytes, 'd.jww').doc;
    expect(doc.entities[0].type).toBe('point');
    expect(doc.entities[0].lineWeight).toBeUndefined();
  });

  it('保存: 線の太さを図形の線幅に書き、読み直すと同じ太さ（線色と同じ太さ・既定は 0）', () => {
    const doc = new CadDocument();
    doc.getLayer('0')!.lineWeight = 70;
    const L = (lineWeight: number | undefined, y: number): Entity => ({
      ...baseProps(),
      color: 7,
      ...(lineWeight === undefined ? {} : { lineWeight }),
      type: 'line',
      p1: { x: 0, y },
      p2: { x: 100, y },
    });
    doc.entities.push(L(50, 0), L(-3, 10), L(undefined, 20), L(100, 30), L(0, 40));
    const file = parseJww(writeJww(doc, { time: 0 }).bytes);
    const out = file.entities.filter((e) => e.kind === 'sen');
    const pen = out[0].base.penColor;
    // 黒（線色 2 ほか）の既定の太さと同じ太さなら 0
    const same = jwPenWidthMm(file.header, pen, 0)!;
    expect(out.map((e) => e.base.penWidth)).toEqual([12, 0, 17, 24, 1]);
    expect(same).toBeGreaterThan(0);
    const back = lines(readJww(writeJww(doc, { time: 0 }).bytes, 'e.jww').doc).map((e) => e.lineWeight);
    expect(back.slice(0, 4)).toEqual([50, back[1], 70, 100]);
    expect(back[4]).toBe(5);
  });

  it('JWW から読んだ図形は、動かしても線色の線幅のまま（図形の線幅 0）', () => {
    const { doc } = readJww(jww([sen(base(5), 0)]), 'f.jww');
    const e = lines(doc)[0];
    e.p2 = { x: e.p2.x + 5, y: e.p2.y };
    const out = parseJww(writeJww(doc, { time: 0 }).bytes).entities[0];
    expect(out.base.penColor).toBe(5);
    expect(out.base.penWidth).toBe(0);
    // 太さを変えると、その太さを書く
    e.lineWeight = 100;
    const out2 = parseJww(writeJww(doc, { time: 0 }).bytes).entities[0];
    expect(out2.base.penWidth).toBe(24);
  });
});
