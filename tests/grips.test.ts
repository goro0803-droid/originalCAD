import { describe, expect, it } from 'vitest';
import { CadDocument } from '../src/core/document.ts';
import { History } from '../src/core/history.ts';
import { baseProps, type ArcEntity, type CircleEntity, type DimensionEntity, type EllipseEntity, type Entity, type LineEntity, type PolylineEntity, type SplineEntity, type TextEntity } from '../src/core/entities.ts';
import { bulgeFrom3, entityGrips, stretchAt } from '../src/core/grips.ts';
import { DEFAULT_DIM_STYLE, linearDim, makeDimension } from '../src/core/dimension.ts';
import { dist, polar, sweepAngle } from '../src/core/geometry.ts';
import { GripTool, gripResult } from '../src/tools/grip.ts';
import type { Host } from '../src/tools/tool.ts';

const doc = new CadDocument();
const dim = DEFAULT_DIM_STYLE;
const grips = (e: Entity) => entityGrips(e, doc, dim);
const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};
const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({ ...baseProps(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });

describe('グリップの位置と動かし方', () => {
  it('線: 両端はその端だけ、中点は線ごと動く', () => {
    const l = line(0, 0, 10, 0);
    const g = grips(l);
    expect(g.map((x) => x.p)).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }]);
    expect((g[0].stretch({ x: 0, y: 5 }) as LineEntity).p1).toEqual({ x: 0, y: 5 });
    const m = g[1].stretch({ x: 5, y: 3 }) as LineEntity;
    expect(m.p1).toEqual({ x: 0, y: 3 });
    expect(m.p2).toEqual({ x: 10, y: 3 });
    expect(m.id).toBe(l.id);
  });

  it('円: 中心で移動、四半円点で半径', () => {
    const c: CircleEntity = { ...baseProps(), type: 'circle', c: { x: 0, y: 0 }, r: 5 };
    const g = grips(c);
    expect(g).toHaveLength(5);
    close(g[2].p, { x: 0, y: 5 });
    expect((g[1].stretch({ x: 8, y: 0 }) as CircleEntity).r).toBe(8);
    expect((g[0].stretch({ x: 1, y: 2 }) as CircleEntity).c).toEqual({ x: 1, y: 2 });
  });

  it('円弧: 端を動かすと、もう一方の端と弧の中点を通る円弧になる', () => {
    const a: ArcEntity = { ...baseProps(), type: 'arc', c: { x: 0, y: 0 }, r: 10, a0: 0, a1: Math.PI / 2 };
    const g = grips(a);
    const s = g[1].p;
    const m = g[2].p;
    const t = g[3].p;
    close(m, polar({ x: 0, y: 0 }, 10, Math.PI / 4));
    const to = { x: 12, y: -3 };
    const r = g[1].stretch(to) as ArcEntity;
    for (const q of [to, m, t]) expect(dist(r.c, q)).toBeCloseTo(r.r, 6);
    close(polar(r.c, r.r, r.a0), to);
    close(polar(r.c, r.r, r.a1), t);
    // 中点を外へ引くと、両端はそのままで半径が変わる
    const r2 = g[2].stretch(polar({ x: 0, y: 0 }, 12, Math.PI / 4)) as ArcEntity;
    close(polar(r2.c, r2.r, r2.a0), s);
    close(polar(r2.c, r2.r, r2.a1), t);
    expect(sweepAngle(r2.a0, r2.a1)).toBeLessThan(Math.PI);
  });

  it('ポリライン: 頂点、直線の区間の中点（区間ごと）、円弧の区間の中点（ふくらみ）', () => {
    const pl: PolylineEntity = {
      ...baseProps(),
      type: 'polyline',
      closed: false,
      width: 0,
      vertices: [
        { x: 0, y: 0, bulge: 0 },
        { x: 10, y: 0, bulge: 1 },
        { x: 20, y: 0, bulge: 0 },
      ],
    };
    const g = grips(pl);
    // 頂点 3 つ + 区間の中点 2 つ
    expect(g).toHaveLength(5);
    close(g[1].p, { x: 5, y: 0 });
    // bulge 1 は半円（10→20 を反時計回り）なので、中点は下側
    close(g[3].p, { x: 15, y: -5 });
    const seg = g[1].stretch({ x: 5, y: 2 }) as PolylineEntity;
    expect(seg.vertices.slice(0, 2).map((v) => [v.x, v.y])).toEqual([
      [0, 2],
      [10, 2],
    ]);
    const arc = g[3].stretch({ x: 15, y: 5 }) as PolylineEntity;
    expect(arc.vertices[1].bulge).toBeCloseTo(-1, 9);
    const v = g[4].stretch({ x: 25, y: 1 }) as PolylineEntity;
    expect(v.vertices[2]).toEqual({ x: 25, y: 1, bulge: 0 });
    expect(bulgeFrom3({ x: 0, y: 0 }, { x: 5, y: 1 }, { x: 10, y: 0 })).toBeLessThan(0);
    expect(bulgeFrom3({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 })).toBe(0);
  });

  it('閉じたポリラインは、最後の頂点から最初の頂点への区間にも中点がある', () => {
    const sq: PolylineEntity = {
      ...baseProps(),
      type: 'polyline',
      closed: true,
      width: 0,
      vertices: [
        { x: 0, y: 0, bulge: 0 },
        { x: 10, y: 0, bulge: 0 },
        { x: 10, y: 10, bulge: 0 },
        { x: 0, y: 10, bulge: 0 },
      ],
    };
    const g = grips(sq);
    expect(g).toHaveLength(8);
    close(g[7].p, { x: 0, y: 5 });
    // 左の辺を左へ引くと、幅が広がる
    const r = g[7].stretch({ x: -5, y: 5 }) as PolylineEntity;
    expect(r.vertices.map((v) => v.x)).toEqual([-5, 10, 10, -5]);
  });

  it('楕円: 軸の端で軸の長さを変え、短軸のほうが長くなれば軸を入れ替える', () => {
    const el: EllipseEntity = { ...baseProps(), type: 'ellipse', c: { x: 0, y: 0 }, major: { x: 10, y: 0 }, ratio: 0.5, t0: 0, t1: Math.PI * 2 };
    const g = grips(el);
    expect(g).toHaveLength(5);
    close(g[2].p, { x: 0, y: 5 });
    const a = g[1].stretch({ x: 20, y: 0 }) as EllipseEntity;
    expect(a.major).toEqual({ x: 20, y: 0 });
    expect(a.ratio).toBeCloseTo(0.25, 9);
    const b = g[2].stretch({ x: 0, y: 8 }) as EllipseEntity;
    expect(b.ratio).toBeCloseTo(0.8, 9);
    const c = g[2].stretch({ x: 0, y: 20 }) as EllipseEntity;
    close(c.major, { x: 0, y: 20 });
    expect(c.ratio).toBeCloseTo(0.5, 9);
  });

  it('スプライン: 通過点があれば通過点を動かして作り直す', () => {
    const sp: SplineEntity = {
      ...baseProps(),
      type: 'spline',
      degree: 3,
      controlPoints: [],
      knots: [],
      weights: [],
      closed: false,
      fitPoints: [
        { x: 0, y: 0 },
        { x: 10, y: 5 },
        { x: 20, y: 0 },
        { x: 30, y: 5 },
      ],
    };
    const g = grips(sp);
    expect(g).toHaveLength(4);
    const r = g[1].stretch({ x: 10, y: 10 }) as SplineEntity;
    expect(r.fitPoints[1]).toEqual({ x: 10, y: 10 });
    expect(r.controlPoints.length).toBeGreaterThan(0);
    expect(r.knots.length).toBe(r.controlPoints.length + r.degree + 1);
  });

  it('文字: ふつうは挿入点で移動、フィットの文字は両端をそれぞれ動かす', () => {
    const t: TextEntity = { ...baseProps(), type: 'text', p: { x: 0, y: 0 }, height: 2.5, rotation: 0, value: 'ABC', widthFactor: 1, oblique: 0, hAlign: 0, vAlign: 0, style: 'Standard' };
    expect(grips(t)).toHaveLength(1);
    expect((grips(t)[0].stretch({ x: 3, y: 4 }) as TextEntity).p).toEqual({ x: 3, y: 4 });
    const fit: TextEntity = { ...t, hAlign: 5, p2: { x: 10, y: 0 } };
    const g = grips(fit);
    expect(g).toHaveLength(2);
    const r = g[1].stretch({ x: 20, y: 0 }) as TextEntity;
    expect(r.p).toEqual({ x: 0, y: 0 });
    expect(r.p2).toEqual({ x: 20, y: 0 });
  });

  it('長さ寸法: 補助線の起点を動かすと測り直し、寸法線のグリップで位置を変える', () => {
    const d = new CadDocument();
    const shape = linearDim({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 20 }, 0, dim)!;
    const de = makeDimension(d, baseProps(), shape);
    const g = entityGrips(de, d, dim);
    expect(g).toHaveLength(4);
    const longer = g[1].stretch({ x: 150, y: 0 }) as DimensionEntity;
    expect(longer.measurement).toBeCloseTo(150, 6);
    expect(longer.defPoint.y).toBeCloseTo(20, 6);
    const moved = g[2].stretch({ x: 50, y: 40 }) as DimensionEntity;
    expect(moved.measurement).toBeCloseTo(100, 6);
    expect(moved.defPoint.y).toBeCloseTo(40, 6);
  });
});

describe('グリップ編集の操作', () => {
  it('同じ位置のグリップは、選んだ図形すべてでそろって動く（2 本の線の角）', () => {
    const a = line(0, 0, 10, 0);
    const b = line(10, 0, 10, 10);
    const c = line(50, 50, 60, 50);
    const pairs = gripResult({ doc, settings: { dim } as never }, [a, b, c], 'stretch', { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 12, y: 3 }, 1e-9);
    expect(pairs).toHaveLength(2);
    expect((pairs[0][1] as LineEntity).p2).toEqual({ x: 12, y: 3 });
    expect((pairs[1][1] as LineEntity).p1).toEqual({ x: 12, y: 3 });
    // 基点を指定し直したときは、基点からの動きだけグリップを動かす
    const viaBase = gripResult({ doc, settings: { dim } as never }, [a], 'stretch', { x: 10, y: 0 }, { x: 100, y: 100 }, { x: 101, y: 100 }, 1e-9);
    expect((viaBase[0][1] as LineEntity).p2).toEqual({ x: 11, y: 0 });
    expect(stretchAt(a, { x: 3, y: 3 }, { x: 0, y: 0 }, 1e-9, doc, dim)).toBeNull();
  });

  it('移動・回転・尺度変更・鏡像は、つかんだグリップ（基点）を中心に選んだ図形すべてを変える', () => {
    const a = line(10, 0, 20, 0);
    const host = { doc, settings: { dim } as never };
    const base = { x: 10, y: 0 };
    const mv = gripResult(host, [a], 'move', base, base, { x: 10, y: 5 }, 1e-9)[0][1] as LineEntity;
    expect(mv.p2).toEqual({ x: 20, y: 5 });
    const rot = gripResult(host, [a], 'rotate', base, base, { x: 10, y: 50 }, 1e-9)[0][1] as LineEntity;
    close(rot.p2, { x: 10, y: 10 });
    const rot30 = gripResult(host, [a], 'rotate', base, base, base, 1e-9, 180)[0][1] as LineEntity;
    close(rot30.p2, { x: 0, y: 0 });
    const sc = gripResult(host, [a], 'scale', base, base, { x: 13, y: 0 }, 1e-9)[0][1] as LineEntity;
    close(sc.p2, { x: 40, y: 0 });
    const mi = gripResult(host, [a], 'mirror', base, base, { x: 10, y: 10 }, 1e-9)[0][1] as LineEntity;
    close(mi.p2, { x: 0, y: 0 });
    expect(gripResult(host, [a], 'scale', base, base, base, 1e-9)).toEqual([]);
  });

  it('グリップの道具: Enter で操作が切り替わり、クリックで決まって元に戻せる。複写は何回でもできる', () => {
    const d = new CadDocument();
    const h = new History(d);
    const l = line(0, 0, 10, 0);
    d.entities.push(l);
    let ended = 0;
    const logs: string[] = [];
    const host = {
      doc: d,
      selection: new Set([l.id]),
      settings: { dim } as never,
      lastPoint: null,
      newBase: () => baseProps(),
      commit: (label: string, fn: (ed: never) => void) => h.run(label, fn as never),
      selectedEntities: () => d.entities.filter((e) => e.id === l.id),
      setSelection: () => {},
      setPrompt: () => {},
      log: (t: string) => logs.push(t),
      endTool: () => ended++,
      undo: () => h.undo(),
    } as unknown as Host;

    const t = new GripTool(host, { x: 10, y: 0 }, 1e-9);
    expect(t.modeName).toBe('stretch');
    expect(t.preview({ x: 10, y: 5 }).length).toBe(2);
    t.point({ x: 10, y: 5 });
    expect(ended).toBe(1);
    expect((d.entities[0] as LineEntity).p2).toEqual({ x: 10, y: 5 });
    h.undo();
    expect((d.entities[0] as LineEntity).p2).toEqual({ x: 10, y: 0 });

    // Enter で 移動 → 回転、数を入れて回す
    const t2 = new GripTool(host, { x: 0, y: 0 }, 1e-9);
    t2.enter();
    expect(t2.modeName).toBe('move');
    t2.enter();
    expect(t2.modeName).toBe('rotate');
    expect(t2.input('90')).toBe(true);
    close((d.entities[0] as LineEntity).p2, { x: 0, y: 10 });
    h.undo();

    // 複写: 2 回置いて、U で 1 つ取り消し、Enter で終わる
    const t3 = new GripTool(host, { x: 0, y: 0 }, 1e-9);
    t3.enter(); // 移動
    t3.input('C');
    t3.point({ x: 0, y: 10 });
    t3.point({ x: 0, y: 20 });
    expect(d.entities).toHaveLength(3);
    t3.input('U');
    expect(d.entities).toHaveLength(2);
    const before = ended;
    t3.enter();
    expect(ended).toBe(before + 1);
    expect(d.entities[1].id).not.toBe(l.id);

    // 同じ所をクリックしただけなら、何も変えずに終わる
    const t4 = new GripTool(host, { x: 10, y: 0 }, 1e-9);
    const v = d.version;
    t4.point({ x: 10, y: 0 });
    expect(d.version).toBe(v);
  });
});

describe('グリップ編集の残り（0.42.0）', () => {
  /** 図面 d の中で、ids を選んだ偽のホスト */
  function makeHost(d: CadDocument, ids: () => number[]) {
    const h = new History(d);
    const logs: string[] = [];
    let ended = 0;
    const host = {
      doc: d,
      settings: { dim } as never,
      lastPoint: null,
      newBase: () => baseProps(),
      commit: (label: string, fn: (ed: never) => void) => h.run(label, fn as never),
      selectedEntities: () => d.entities.filter((e) => ids().includes(e.id)),
      setSelection: () => {},
      setPrompt: () => {},
      log: (t: string) => logs.push(t),
      endTool: () => ended++,
      undo: () => h.undo(),
    } as unknown as Host;
    return { host, h, logs, ended: () => ended };
  }
  const poly = (pts: [number, number, number?][], closed = false): PolylineEntity => ({
    ...baseProps(),
    type: 'polyline',
    vertices: pts.map(([x, y, b]) => ({ x, y, bulge: b ?? 0 })),
    closed,
    width: 0,
  } as PolylineEntity);

  it('複数のグリップ: Shift で赤くした 2 つの頂点を、同じだけ動かす', () => {
    const d = new CadDocument();
    const r = poly([[0, 0], [10, 0], [10, 10], [0, 10]], true);
    d.entities.push(r);
    const { host } = makeHost(d, () => [r.id]);
    const t = new GripTool(host, { x: 10, y: 0 }, 1e-9, [{ x: 10, y: 10 }, { x: 10, y: 0 }]);
    expect(t.hotPoints).toHaveLength(2);
    t.point({ x: 15, y: 0 });
    expect((d.entities[0] as PolylineEntity).vertices.map((v) => [v.x, v.y])).toEqual([[0, 0], [15, 0], [15, 10], [0, 10]]);
  });

  it('回転・尺度変更の参照（R）: 今の角度・長さから、新しい角度・長さにする', () => {
    const d = new CadDocument();
    const l = line(0, 0, 10, 10);
    d.entities.push(l);
    const { host, h } = makeHost(d, () => [l.id]);
    // 回転: 参照は線の 2 点（45°）、新しい角度 90° → 45° 回す
    const t = new GripTool(host, { x: 0, y: 0 }, 1e-9);
    t.enter();
    t.enter();
    expect(t.modeName).toBe('rotate');
    expect(t.prompt()).toContain('参照(R)');
    expect(t.input('R')).toBe(true);
    t.point({ x: 0, y: 0 });
    t.point({ x: 10, y: 10 });
    expect(t.input('90')).toBe(true);
    close((d.entities[0] as LineEntity).p2, { x: 0, y: Math.SQRT2 * 10 });
    h.undo();
    // 尺度変更: 参照の長さ 5（数）、新しい長さ 10 → 2 倍
    const t2 = new GripTool(host, { x: 0, y: 0 }, 1e-9);
    for (let i = 0; i < 3; i++) t2.enter();
    expect(t2.modeName).toBe('scale');
    t2.input('R');
    t2.input('5');
    t2.input('10');
    close((d.entities[0] as LineEntity).p2, { x: 20, y: 20 });
    h.undo();
    // 参照の途中の Enter: 1 回目は既定（長さ 1）、もう一度でやめて元の操作へ
    const t3 = new GripTool(host, { x: 0, y: 0 }, 1e-9);
    for (let i = 0; i < 3; i++) t3.enter();
    t3.input('R');
    t3.enter();
    expect(t3.prompt()).toContain('新しい長さ');
    t3.enter();
    expect(t3.modeName).toBe('scale');
    expect(t3.prompt()).toContain('尺度を指定');
    // 回転の参照は数（度）でも入れられる
    const pairs = gripResult(host, [l], 'rotate', l.p1, l.p1, l.p1, 1e-9, 90, Math.PI / 4);
    close((pairs[0][1] as LineEntity).p2, { x: 0, y: Math.SQRT2 * 10 });
  });

  it('多機能グリップ: 頂点を追加・削除、区間を円弧に・直線に', () => {
    const d = new CadDocument();
    const p = poly([[0, 0], [10, 0], [10, 10]]);
    d.entities.push(p);
    const { host, h, logs } = makeHost(d, () => [p.id]);
    const verts = () => (d.entities[0] as PolylineEntity).vertices.map((v) => [v.x, v.y, Math.round(v.bulge * 1000) / 1000]);

    // 頂点 (10,0) のあとに頂点を足す
    const t = new GripTool(host, { x: 10, y: 0 }, 1e-9);
    expect(t.prompt()).toContain('頂点を追加(A)');
    expect(t.prompt()).toContain('頂点を削除(D)');
    t.input('A');
    expect(t.preview({ x: 12, y: 5 })).toHaveLength(1);
    t.point({ x: 12, y: 5 });
    expect(verts()).toEqual([[0, 0, 0], [10, 0, 0], [12, 5, 0], [10, 10, 0]]);
    h.undo();

    // 区間の中点 (5,0) で頂点を足すと、その区間の途中に入る
    const tm = new GripTool(host, { x: 5, y: 0 }, 1e-9);
    tm.input('A');
    tm.point({ x: 5, y: -2 });
    expect(verts()).toEqual([[0, 0, 0], [5, -2, 0], [10, 0, 0], [10, 10, 0]]);
    h.undo();

    // 頂点を削除
    new GripTool(host, { x: 10, y: 0 }, 1e-9).input('D');
    expect(verts()).toEqual([[0, 0, 0], [10, 10, 0]]);
    // 2 点しかないので、もう消せない
    new GripTool(host, { x: 10, y: 10 }, 1e-9).input('D');
    expect(logs.at(-1)).toContain('消せません');
    h.undo();

    // 直線の区間を円弧に（中点のグリップで AR）→ 直線に（L）
    const ta = new GripTool(host, { x: 5, y: 0 }, 1e-9);
    expect(ta.prompt()).toContain('円弧に(AR)');
    expect(ta.prompt()).not.toContain('直線に(L)');
    ta.input('AR');
    ta.point({ x: 5, y: -5 });
    expect(verts()[0][2]).toBeCloseTo(1, 6); // 半円（ふくらみ 1）
    const tl = new GripTool(host, entityGrips(d.entities[0], d, dim)[1].p, 1e-9);
    expect(tl.prompt()).toContain('直線に(L)');
    tl.input('L');
    expect(verts()[0][2]).toBe(0);
  });

  it('ビューポートの角: 向かいの角を止めて大きさを変える。縮尺と、用紙の上の図面の位置は変わらない', () => {
    const vp = {
      ...baseProps(),
      type: 'viewport',
      c: { x: 100, y: 100 },
      w: 40,
      h: 20,
      viewCenter: { x: 500, y: 500 },
      viewHeight: 200,
      twist: 0,
      on: true,
    } as Entity;
    const g = grips(vp);
    expect(g).toHaveLength(5);
    close(g[3].p, { x: 120, y: 110 });
    const r = g[3].stretch({ x: 140, y: 130 }) as Extract<Entity, { type: 'viewport' }>;
    expect(r.w).toBeCloseTo(60, 9);
    expect(r.h).toBeCloseTo(40, 9);
    close(r.c, { x: 110, y: 110 });
    expect(r.viewHeight / r.h).toBeCloseTo(10, 9);
    // 用紙の (100,100) には、前も後もモデルの (500,500) が見える
    close({ x: r.viewCenter.x + (100 - r.c.x) * 10, y: r.viewCenter.y + (100 - r.c.y) * 10 }, { x: 500, y: 500 });
    expect(g[3].stretch({ x: 80, y: 130 })).toBeNull();
  });

  it('ブロック参照の属性: 属性ごとのグリップで、その属性だけ動かす。見えない属性は出さない', () => {
    const att = (tag: string, x: number, invisible = false): TextEntity => ({
      ...baseProps(),
      type: 'text',
      p: { x, y: 0 },
      height: 2.5,
      rotation: 0,
      value: 'v',
      widthFactor: 1,
      oblique: 0,
      hAlign: 0,
      vAlign: 0,
      style: 'STANDARD',
      tag,
      ...(invisible ? { invisible: true } : {}),
    });
    const ins = {
      ...baseProps(),
      type: 'insert',
      block: 'B',
      p: { x: 0, y: 0 },
      sx: 1,
      sy: 1,
      rotation: 0,
      cols: 1,
      rows: 1,
      colSpacing: 0,
      rowSpacing: 0,
      attribs: [att('A', 5), att('B', 10, true)],
    } as Entity;
    const g = grips(ins);
    expect(g.map((x) => x.p)).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }]);
    const r = g[1].stretch({ x: 7, y: 3 }) as Extract<Entity, { type: 'insert' }>;
    expect(r.p).toEqual({ x: 0, y: 0 });
    expect(r.attribs[0].p).toEqual({ x: 7, y: 3 });
    expect(r.attribs[1].p).toEqual({ x: 10, y: 0 });
  });
});
