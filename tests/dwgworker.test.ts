import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LibreDwg, type LibreDwgEx } from '@mlightcad/libredwg-web';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { newId, type Entity } from '../src/core/entities.ts';
import {
  cancelDwgRead,
  DwgReadCancelled,
  dwgReadBusy,
  readDwgBackground,
  setDwgWorkerForTest,
  unpackDoc,
  type WorkerLike,
} from '../src/io/dwg/client.ts';
import { handleDwgRequest, type DwgRequest, type DwgResponse } from '../src/io/dwg/protocol.ts';
import { readDwg } from '../src/io/dwg/reader.ts';

const load = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/dwg/${name}`, import.meta.url)));

let lib: LibreDwgEx;

beforeAll(async () => {
  const wasmDir = fileURLToPath(new URL('../node_modules/@mlightcad/libredwg-web/wasm', import.meta.url));
  lib = await LibreDwg.create(wasmDir);
}, 60_000);

afterEach(() => setDwgWorkerForTest(null));

const read = async (bytes: Uint8Array, name: string) => readDwg(lib, bytes, name);

/** 図形の番号を除いた中身（比べる用） */
const withoutIds = (list: Entity[]) =>
  JSON.stringify(list, (k, v) => (k === 'id' ? undefined : v));

function allIds(doc: CadDocument): number[] {
  const out: number[] = [];
  const walk = (list: Entity[]) => {
    for (const e of list) {
      out.push(e.id);
      if (e.type === 'insert') for (const a of e.attribs) out.push(a.id);
    }
  };
  walk(doc.entities);
  for (const b of doc.blocks.values()) walk(b.entities);
  return out;
}

/** 本物の Worker の代わり。受け取った依頼を Worker と同じ処理で読み、値の写し（structuredClone）を返す */
class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  terminated = false;
  requests: DwgRequest[] = [];
  private behavior: 'read' | 'silent' | 'crash' | 'cannot-send';
  constructor(behavior: 'read' | 'silent' | 'crash' | 'cannot-send' = 'read') {
    this.behavior = behavior;
  }
  postMessage(req: DwgRequest): void {
    this.requests.push(req);
    if (this.behavior === 'silent') return;
    setTimeout(async () => {
      if (this.terminated) return;
      if (this.behavior === 'crash') {
        this.onerror?.(new Event('error'));
        return;
      }
      let res: DwgResponse = await handleDwgRequest(structuredClone(req), read);
      if (this.behavior === 'cannot-send') res = { id: req.id, ok: false, mainThread: true, message: 'DataCloneError' };
      this.onmessage?.({ data: structuredClone(res) } as MessageEvent<DwgResponse>);
    }, 0);
  }
  terminate(): void {
    this.terminated = true;
  }
}

describe('大きな DWG を裏（Web Worker）で読む', () => {
  it.each(['sample_2018.dwg', 'example_2000.dwg', 'example_2007.dwg'])('%s: Worker を通しても、そのまま読んだときと同じ図面になる', async (name) => {
    const direct = await read(load(name), name);
    const res = await handleDwgRequest({ id: 1, bytes: load(name), fileName: name, lang: 'ja' }, read);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const doc = unpackDoc(structuredClone(res.doc));
    expect(doc).toBeInstanceOf(CadDocument);
    expect(withoutIds(doc.entities)).toBe(withoutIds(direct.doc.entities));
    expect([...doc.blocks.keys()]).toEqual([...direct.doc.blocks.keys()]);
    expect([...doc.layers.keys()]).toEqual([...direct.doc.layers.keys()]);
    expect(doc.getLayer('0')).toBeDefined();
    expect(doc.header).toEqual(direct.doc.header);
    expect(doc.layouts).toEqual(direct.doc.layouts);
    expect(structuredClone(res.report)).toEqual(direct.report);
  });

  it('受け取った図形には、画面側の新しい番号を振り直す（今の図面の番号とぶつからない）', async () => {
    const res = await handleDwgRequest({ id: 1, bytes: load('example_2000.dwg'), fileName: 'x.dwg', lang: 'ja' }, read);
    if (!res.ok) throw new Error(res.message);
    const before = newId();
    const doc = unpackDoc(structuredClone(res.doc));
    const ids = allIds(doc);
    expect(ids.length).toBeGreaterThan(10);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.min(...ids)).toBeGreaterThan(before);
    expect(doc.findById(doc.entities[0].id)).toBe(doc.entities[0]);
  });

  it('窓口: Worker で読む。渡したバイト列は呼んだ側に残る。Worker は使い回す', async () => {
    const made: FakeWorker[] = [];
    setDwgWorkerForTest(() => {
      const w = new FakeWorker();
      made.push(w);
      return w;
    });
    const bytes = load('sample_2018.dwg');
    const p = readDwgBackground(bytes, 'a.dwg');
    expect(dwgReadBusy()).toBe(true);
    const { doc } = await p;
    expect(dwgReadBusy()).toBe(false);
    expect(doc.entities.length).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeGreaterThan(0);
    await readDwgBackground(load('example_2000.dwg'), 'b.dwg');
    expect(made).toHaveLength(1);
    expect(made[0].requests.map((r) => r.fileName)).toEqual(['a.dwg', 'b.dwg']);
  });

  it('窓口: やめると、読み込みは DwgReadCancelled で終わり、Worker を止める。次は作り直す', async () => {
    const made: FakeWorker[] = [];
    setDwgWorkerForTest(() => {
      const w = new FakeWorker(made.length ? 'read' : 'silent');
      made.push(w);
      return w;
    });
    const p = readDwgBackground(load('sample_2018.dwg'), 'a.dwg');
    expect(cancelDwgRead()).toBe(true);
    await expect(p).rejects.toBeInstanceOf(DwgReadCancelled);
    expect(made[0].terminated).toBe(true);
    expect(cancelDwgRead()).toBe(false);
    const { doc } = await readDwgBackground(load('sample_2018.dwg'), 'a.dwg');
    expect(doc.entities.length).toBeGreaterThan(0);
    expect(made).toHaveLength(2);
  });

  it('窓口: Worker が動かない・送れないときは画面側で読む。DWG が壊れているときはそのままエラー', async () => {
    const mainCalls: string[] = [];
    const main = async (b: Uint8Array, n: string) => {
      mainCalls.push(n);
      return read(b, n);
    };
    setDwgWorkerForTest(() => new FakeWorker('crash'), main);
    expect((await readDwgBackground(load('sample_2018.dwg'), 'crash.dwg')).doc.entities.length).toBeGreaterThan(0);
    setDwgWorkerForTest(() => new FakeWorker('cannot-send'), main);
    await readDwgBackground(load('sample_2018.dwg'), 'send.dwg');
    setDwgWorkerForTest(null, main);
    await readDwgBackground(load('sample_2018.dwg'), 'none.dwg');
    expect(mainCalls).toEqual(['crash.dwg', 'send.dwg', 'none.dwg']);

    setDwgWorkerForTest(() => new FakeWorker(), main);
    const broken = new TextEncoder().encode('これは DWG ではありません');
    await expect(readDwgBackground(broken, 'broken.dwg')).rejects.toThrow('DWG');
    expect(mainCalls).toHaveLength(3);
  });
});
