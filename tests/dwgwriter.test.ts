import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LibreDwg } from '@mlightcad/libredwg-web';
import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, type LineEntity, type TextEntity } from '../src/core/entities.ts';
import { convertDrawing } from '../src/io/batch.ts';
import { readDwg } from '../src/io/dwg/reader.ts';
import { looksLikeDwgBytes, ODA_VERSION, writeDwgVia, type DwgConverter } from '../src/io/dwgwriter.ts';
import { SAVE_FORMATS } from '../src/io/formats.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';

const drawing = (): CadDocument => {
  const doc = new CadDocument();
  doc.fileName = 'test.dxf';
  const l: LineEntity = { ...baseProps(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 50 } };
  const t: TextEntity = {
    ...baseProps(),
    type: 'text',
    p: { x: 10, y: 10 },
    height: 5,
    rotation: 0,
    value: '図面名 平面図',
    widthFactor: 1,
    oblique: 0,
    hAlign: 0,
    vAlign: 0,
    style: 'STANDARD',
  };
  doc.entities.push(l, t);
  return doc;
};

/** 変換の代わり: 受け取った DXF と版を覚えて、DWG らしい先頭のバイト列を返す */
const fake = (): { calls: { dxf: string; ver: string }[]; convert: DwgConverter } => {
  const calls: { dxf: string; ver: string }[] = [];
  return {
    calls,
    convert: async (dxf, ver) => {
      calls.push({ dxf: new TextDecoder().decode(dxf), ver });
      return new TextEncoder().encode('AC1032' + '\0'.repeat(20));
    },
  };
};

describe('DWG の保存（ODA File Converter に渡す）', () => {
  it('DXF 2000 以降の形式で書き、選んだ版の名前で変換に渡す', async () => {
    const f = fake();
    const r = await writeDwgVia(drawing(), 'AC1027', f.convert);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].ver).toBe('ACAD2013');
    expect(f.calls[0].dxf).toContain('AC1027');
    expect(f.calls[0].dxf).toContain('図面名 平面図');
    expect(looksLikeDwgBytes(r.bytes)).toBe(true);
    expect(Object.values(ODA_VERSION)).toEqual(['ACAD2000', 'ACAD2004', 'ACAD2007', 'ACAD2010', 'ACAD2013', 'ACAD2018']);
  });

  it('変換の結果が DWG でなければ失敗にする', async () => {
    await expect(writeDwgVia(drawing(), 'AC1032', async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).rejects.toThrow('DWG ではありません');
  });

  it('保存の形式: 変換がない（Web 版）ときは保存できない。あれば選んだ版で変換する', async () => {
    const dwg = SAVE_FORMATS.find((x) => x.id === 'dwg')!;
    expect(dwg.ext).toBe('dwg');
    await expect(Promise.resolve(dwg.write(drawing(), {}))).rejects.toThrow('Windows 版だけ');
    const f = fake();
    await dwg.write(drawing(), { dxfVersion: 'AC1015', toDwg: f.convert });
    expect(f.calls[0].ver).toBe('ACAD2000');
  });

  it('まとめて変換: DWG 2007 形式にする（変換がないときは失敗）', async () => {
    const src = writeDxfR12(drawing(), { encoding: 'shift_jis' });
    const opts = { targets: ['dwg' as const], jwwPaper: 3, pdf: { paper: 'A3', mono: true, lineWidth: 0.25 } };
    await expect(convertDrawing('a.dxf', src, opts, { font: null })).rejects.toThrow('Windows 版だけ');
    const f = fake();
    const out = await convertDrawing('a.dxf', src, opts, { font: null, toDwg: f.convert });
    expect(out.map((o) => o.ext)).toEqual(['dwg']);
    expect(f.calls[0].ver).toBe('ACAD2007');
  });
});

// このパソコンに ODA File Converter があるときだけ、実際に変換して読み直す
const odaExe = ((): string | null => {
  const root = join(process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files', 'ODA');
  if (!existsSync(root)) return null;
  const dir = readdirSync(root)
    .filter((n) => n.toLowerCase().startsWith('odafileconverter'))
    .sort()
    .pop();
  const exe = dir ? join(root, dir, 'ODAFileConverter.exe') : '';
  return exe && existsSync(exe) ? exe : null;
})();

describe.skipIf(!odaExe)('ODA File Converter で実際に変換する（入っているパソコンだけ）', () => {
  it('変換した DWG を読み直すと、線と日本語の文字が残っている', async () => {
    const real: DwgConverter = async (dxf, ver) => {
      const work = mkdtempSync(join(tmpdir(), 'ocad-dwg-'));
      try {
        const [i, o] = [join(work, 'in'), join(work, 'out')];
        mkdirSync(i);
        mkdirSync(o);
        writeFileSync(join(i, 'drawing.dxf'), dxf);
        spawnSync(odaExe!, [i, o, ver, 'DWG', '0', '1', '*.DXF'], { windowsHide: true, timeout: 120_000 });
        return new Uint8Array(readFileSync(join(o, 'drawing.dwg')));
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    };
    const { bytes } = await writeDwgVia(drawing(), 'AC1032', real);
    const lib = await LibreDwg.create(fileURLToPath(new URL('../node_modules/@mlightcad/libredwg-web/wasm', import.meta.url)));
    const { doc } = readDwg(lib, bytes, 'x.dwg');
    expect(doc.entities.map((e) => e.type).sort()).toEqual(['line', 'text']);
    expect(doc.entities.find((e) => e.type === 'text')).toMatchObject({ value: '図面名 平面図' });
  }, 60_000);
});
