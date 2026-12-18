import { describe, expect, it } from 'vitest';
import { aciToRgb } from '../src/core/aci.ts';
import type { ArcEntity, HatchEntity, MTextEntity, PolylineEntity, TextEntity } from '../src/core/entities.ts';
import { bulgeToArc, mirrorAcross, sweepAngle } from '../src/core/geometry.ts';
import { ansi31, hatchSegments } from '../src/core/hatch.ts';
import { mtextToPlain, textSpecials } from '../src/core/textcodes.ts';
import { transformEntity } from '../src/core/transform.ts';
import { readDxf } from '../src/io/dxf/reader.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';
import { encodeShiftJis } from '../src/io/encoding.ts';

/** [コード, 値] の並びから DXF の文字列を作る */
const dxf = (pairs: [number, string | number][]) => pairs.map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';

const SAMPLE = dxf([
  [0, 'SECTION'], [2, 'HEADER'],
  [9, '$ACADVER'], [1, 'AC1015'],
  [9, '$DWGCODEPAGE'], [3, 'ANSI_932'],
  [0, 'ENDSEC'],
  [0, 'SECTION'], [2, 'TABLES'],
  [0, 'TABLE'], [2, 'LAYER'], [70, 2],
  [0, 'LAYER'], [2, '0'], [70, 0], [62, 7], [6, 'CONTINUOUS'],
  [0, 'LAYER'], [2, '壁'], [70, 0], [62, -1], [6, 'DASHED'],
  [0, 'ENDTAB'],
  [0, 'ENDSEC'],
  [0, 'SECTION'], [2, 'BLOCKS'],
  [0, 'BLOCK'], [8, '0'], [2, 'BOLT'], [70, 0], [10, 0], [20, 0],
  [0, 'CIRCLE'], [8, '0'], [10, 0], [20, 0], [40, 5],
  [0, 'ENDBLK'],
  [0, 'ENDSEC'],
  [0, 'SECTION'], [2, 'ENTITIES'],
  [0, 'LINE'], [8, '壁'], [10, 0], [20, 0], [11, 100], [21, 0],
  [0, 'LWPOLYLINE'], [8, '0'], [90, 3], [70, 1],
  [10, 0], [20, 0], [42, 1], [10, 10], [20, 0], [10, 10], [20, 10],
  [0, 'MTEXT'], [8, '0'], [10, 5], [20, 5], [40, 2.5], [71, 1], [1, '{\\fMS Gothic|b0;第1行}\\P第2行'],
  [0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [40, 3], [1, '%%c50'],
  [0, 'INSERT'], [8, '0'], [2, 'BOLT'], [10, 50], [20, 50], [41, 2], [42, 2],
  [0, 'HATCH'], [8, '0'], [2, 'SOLID'], [70, 1], [71, 0], [91, 1], [92, 1], [93, 4],
  [72, 1], [10, 0], [20, 0], [11, 10], [21, 0],
  [72, 1], [10, 10], [20, 0], [11, 10], [21, 10],
  [72, 1], [10, 10], [20, 10], [11, 0], [21, 10],
  [72, 1], [10, 0], [20, 10], [11, 0], [21, 0],
  [97, 0], [75, 0], [76, 1], [98, 0],
  [0, 'ARC'], [8, '0'], [10, 0], [20, 0], [40, 10], [50, 0], [51, 90], [210, 0], [220, 0], [230, -1],
  [0, 'ENDSEC'],
  [0, 'EOF'],
]);

describe('DXF 読み込み', () => {
  it('図形の種類と数を正しく読む', () => {
    const { doc, report } = readDxf(SAMPLE);
    // ブロック定義の中の図形（CIRCLE）も数に含む
    expect(report.counts).toEqual({ CIRCLE: 1, LINE: 1, LWPOLYLINE: 1, MTEXT: 1, TEXT: 1, INSERT: 1, HATCH: 1, ARC: 1 });
    expect(doc.entities.length).toBe(7);
    expect(doc.getBlock('BOLT')?.entities.length).toBe(1);
  });

  it('レイヤーの色・表示状態・線種を読む', () => {
    const { doc } = readDxf(SAMPLE);
    const wall = doc.getLayer('壁')!;
    expect(wall.visible).toBe(false);
    expect(wall.color).toBe(1);
    expect(wall.lineType).toBe('DASHED');
  });

  it('ポリラインのふくらみ（円弧）と閉じを読む', () => {
    const pl = readDxf(SAMPLE).doc.entities[1] as PolylineEntity;
    expect(pl.closed).toBe(true);
    expect(pl.vertices.map((v) => v.bulge)).toEqual([1, 0, 0]);
  });

  it('複数行文字の書式コードを取り除く', () => {
    const mt = readDxf(SAMPLE).doc.entities[2] as MTextEntity;
    expect(mtextToPlain(mt.value)).toBe('第1行\n第2行');
  });

  it('押し出し方向が -Z の円弧を正しい向きに直す', () => {
    const arc = readDxf(SAMPLE).doc.entities[6] as ArcEntity;
    expect(arc.a0).toBeCloseTo(Math.PI / 2);
    expect(arc.a1).toBeCloseTo(Math.PI);
  });

  it('ハッチングの境界を読む', () => {
    const h = readDxf(SAMPLE).doc.entities[5] as HatchEntity;
    expect(h.solid).toBe(true);
    expect(h.loops.length).toBe(1);
    expect(h.loops[0].length).toBe(4);
  });

  it('Shift_JIS のバイト列を正しく読む', () => {
    const bytes = encodeShiftJis(SAMPLE);
    const { doc, report } = readDxf(bytes);
    expect(report.encoding).toBe('shift_jis');
    expect(doc.getLayer('壁')).toBeTruthy();
    expect((doc.entities[2] as MTextEntity).value).toContain('第2行');
  });

  it('UTF-8 の 2007 以降の DXF を読む', () => {
    const text = SAMPLE.replace('AC1015', 'AC1021');
    const { doc, report } = readDxf(new TextEncoder().encode(text));
    expect(report.encoding).toBe('utf-8');
    expect(doc.getLayer('壁')).toBeTruthy();
  });

  it('\\U+ 形式の Unicode 文字を戻す', () => {
    const text = SAMPLE.replace('%%c50', '\\U+5B57\\U+4F53');
    const t = readDxf(text).doc.entities[3] as TextEntity;
    expect(t.value).toBe('字体');
  });
});

describe('DXF 書き出し（R12）', () => {
  it('書き出して読み直しても内容が保たれる', () => {
    const { doc } = readDxf(SAMPLE);
    const bytes = writeDxfR12(doc);
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
    expect(head).toContain('AC1009');
    const back = readDxf(bytes).doc;
    const types = back.entities.map((e) => e.type);
    expect(types.filter((t) => t === 'line').length).toBe(1);
    expect(types.filter((t) => t === 'polyline').length).toBe(1);
    // 複数行文字は2行の文字に分かれる
    const texts = back.entities.filter((e): e is TextEntity => e.type === 'text').map((t) => t.value);
    expect(texts).toEqual(['第1行', '第2行', '%%c50']);
    // ハッチングはブロック参照になる
    expect(types.filter((t) => t === 'insert').length).toBe(2);
    expect(back.getLayer('壁')?.visible).toBe(false);
    expect(back.getLayer('壁')?.lineType).toBe('DASHED');
  });

  it('Shift_JIS にない文字は \\U+ 形式で書き出す', () => {
    const { doc } = readDxf(SAMPLE);
    (doc.entities[3] as TextEntity).value = '😀A🙂';
    (doc.entities[3] as TextEntity).value = 'Ⅻ①🀄';
    const back = readDxf(writeDxfR12(doc)).doc;
    const t = back.entities.find((e) => e.type === 'text' && e.value.includes('①')) as TextEntity;
    expect(t.value.startsWith('Ⅻ①')).toBe(true);
  });
});

describe('幾何計算', () => {
  it('ふくらみ 1 は半円になる', () => {
    const { arc, ccw } = bulgeToArc({ x: 0, y: 0 }, { x: 2, y: 0 }, 1);
    expect(ccw).toBe(true);
    expect(arc.r).toBeCloseTo(1);
    expect(arc.c.x).toBeCloseTo(1);
    expect(sweepAngle(arc.a0, arc.a1)).toBeCloseTo(Math.PI);
  });

  it('AutoCAD の色番号を RGB にする', () => {
    expect(aciToRgb(1)).toEqual([255, 0, 0]);
    expect(aciToRgb(10)).toEqual([255, 0, 0]);
    expect(aciToRgb(11)).toEqual([255, 127, 127]);
    expect(aciToRgb(12)).toEqual([165, 0, 0]);
    expect(aciToRgb(20)).toEqual([255, 63, 0]);
  });

  it('円弧を鏡像反転すると向きが正しく入れ替わる', () => {
    const { doc } = readDxf(SAMPLE);
    const arc: ArcEntity = { ...(doc.entities[6] as ArcEntity), a0: 0, a1: Math.PI / 2 };
    const m = transformEntity(arc, mirrorAcross({ x: 0, y: 0 }, { x: 0, y: 1 }));
    expect(m.a0).toBeCloseTo(Math.PI / 2);
    expect(Math.abs(m.a1)).toBeCloseTo(Math.PI);
  });

  it('ハッチングの線は境界の内側だけに引かれる', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const segs = hatchSegments([square], ansi31(1))!;
    expect(segs.length).toBeGreaterThan(40);
    for (const [a, b] of segs) {
      for (const p of [a, b]) {
        expect(p.x).toBeGreaterThanOrEqual(-1e-6);
        expect(p.x).toBeLessThanOrEqual(100 + 1e-6);
        expect(p.y).toBeGreaterThanOrEqual(-1e-6);
        expect(p.y).toBeLessThanOrEqual(100 + 1e-6);
      }
    }
  });

  it('%%c などの特殊コードを変換する', () => {
    expect(textSpecials('%%c50 %%d %%p0.1 100%%%')).toBe('Ø50 ° ±0.1 100%');
  });
});
