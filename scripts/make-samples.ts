/**
 * 動作確認用のサンプル図面を public/samples/ に作る。
 *   node scripts/make-samples.ts
 *
 * 1. sample-r12.dxf  … このソフトの DXF 書き出し機能で作る部品図（R12・Shift_JIS）
 * 2. sample-2007.dxf … R2000 以降の図形（LWPOLYLINE・MTEXT・HATCH・ELLIPSE・SPLINE・属性付きブロック）を
 *                      含む平面図を手書きの DXF で作る（UTF-8）
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { CadDocument } from '../src/core/document.ts';
import { baseProps, BYBLOCK, type Entity, type EntityBase, type PolyVertex } from '../src/core/entities.ts';
import { DEG, type Vec2 } from '../src/core/geometry.ts';
import { ansi31 } from '../src/core/hatch.ts';
import { writeDxfR12 } from '../src/io/dxf/writer.ts';

const outDir = new URL('../public/samples/', import.meta.url);
mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------------------
// 1. 部品図（R12）
// ---------------------------------------------------------------------------
{
  const doc = new CadDocument();
  doc.fileName = 'sample-r12.dxf';
  const layer = (name: string, color: number, lineType = 'CONTINUOUS') =>
    doc.layers.set(name.toUpperCase(), { name, color, lineType, visible: true, frozen: false, locked: false });
  layer('図枠', 8);
  layer('外形線', 7);
  layer('中心線', 1, 'CENTER');
  layer('隠れ線', 4, 'HIDDEN');
  layer('寸法', 2);
  layer('文字', 3);
  layer('ハッチ', 6);

  const B = (l: string): EntityBase => baseProps(l);
  const add = (...e: Entity[]) => doc.entities.push(...e);
  const line = (l: string, a: Vec2, b: Vec2): Entity => ({ ...B(l), type: 'line', p1: a, p2: b });
  const rect = (l: string, x0: number, y0: number, x1: number, y1: number): Entity => ({
    ...B(l),
    type: 'polyline',
    vertices: [
      { x: x0, y: y0, bulge: 0 },
      { x: x1, y: y0, bulge: 0 },
      { x: x1, y: y1, bulge: 0 },
      { x: x0, y: y1, bulge: 0 },
    ],
    closed: true,
    width: 0,
  });
  const text = (l: string, p: Vec2, value: string, height = 3.5, hAlign = 0, vAlign = 0): Entity => ({
    ...B(l),
    type: 'text',
    p,
    p2: hAlign || vAlign ? p : undefined,
    height,
    rotation: 0,
    value,
    widthFactor: 1,
    oblique: 0,
    hAlign,
    vAlign,
    style: 'STANDARD',
  });

  // 図枠と表題欄
  add(rect('図枠', 0, 0, 420, 297), rect('図枠', 10, 10, 410, 287));
  add(rect('図枠', 250, 10, 410, 50), line('図枠', { x: 250, y: 30 }, { x: 410, y: 30 }));
  add(line('図枠', { x: 290, y: 10 }, { x: 290, y: 50 }), line('図枠', { x: 350, y: 10 }, { x: 350, y: 30 }));
  add(line('図枠', { x: 370, y: 10 }, { x: 370, y: 30 }));
  add(text('文字', { x: 270, y: 40 }, '図面名', 3, 4), text('文字', { x: 350, y: 40 }, '取付プレート（サンプル）', 5, 4));
  add(text('文字', { x: 270, y: 20 }, '縮尺', 3, 4), text('文字', { x: 320, y: 20 }, '1:1', 4, 4));
  add(text('文字', { x: 360, y: 20 }, '作成', 3, 4), text('文字', { x: 390, y: 20 }, 'originalCAD', 3, 4));

  // 外形（角R10 の長方形 = ふくらみ付きポリライン）
  const r = 10;
  const k = Math.tan(Math.PI / 8); // 90度の円弧のふくらみ
  const x0 = 60, y0 = 80, x1 = 260, y1 = 200;
  const outline: PolyVertex[] = [
    { x: x0 + r, y: y0, bulge: 0 },
    { x: x1 - r, y: y0, bulge: k },
    { x: x1, y: y0 + r, bulge: 0 },
    { x: x1, y: y1 - r, bulge: k },
    { x: x1 - r, y: y1, bulge: 0 },
    { x: x0 + r, y: y1, bulge: k },
    { x: x0, y: y1 - r, bulge: 0 },
    { x: x0, y: y0 + r, bulge: k },
  ];
  add({ ...B('外形線'), type: 'polyline', vertices: outline, closed: true, width: 0 });

  // 穴のブロック（円＋十字）を4か所に配置
  const inner = { ...baseProps('0'), color: BYBLOCK };
  doc.blocks.set('穴', {
    name: '穴',
    base: { x: 0, y: 0 },
    flags: 0,
    entities: [
      { ...inner, id: inner.id, type: 'circle', c: { x: 0, y: 0 }, r: 6 },
      { ...baseProps('中心線'), type: 'line', p1: { x: -10, y: 0 }, p2: { x: 10, y: 0 } },
      { ...baseProps('中心線'), type: 'line', p1: { x: 0, y: -10 }, p2: { x: 0, y: 10 } },
    ],
  });
  for (const [x, y] of [
    [80, 100],
    [240, 100],
    [80, 180],
    [240, 180],
  ]) {
    add({
      ...B('外形線'),
      type: 'insert',
      block: '穴',
      p: { x, y },
      sx: 1,
      sy: 1,
      rotation: 0,
      cols: 1,
      rows: 1,
      colSpacing: 0,
      rowSpacing: 0,
      attribs: [],
    });
  }

  // 中央の穴と長穴
  add({ ...B('外形線'), type: 'circle', c: { x: 160, y: 140 }, r: 30 });
  add(line('中心線', { x: 120, y: 140 }, { x: 200, y: 140 }), line('中心線', { x: 160, y: 100 }, { x: 160, y: 180 }));
  add({
    ...B('外形線'),
    type: 'polyline',
    vertices: [
      { x: 110, y: 185, bulge: 0 },
      { x: 210, y: 185, bulge: 1 },
      { x: 210, y: 195, bulge: 0 },
      { x: 110, y: 195, bulge: 1 },
    ],
    closed: true,
    width: 0,
  });
  add(text('寸法', { x: 185, y: 162 }, '%%c60', 3.5));
  // 裏側のザグリ（隠れ線）
  add({ ...B('隠れ線'), type: 'circle', c: { x: 160, y: 140 }, r: 40 });

  // 寸法（幅 200）: 寸法の見た目をブロック *D1 に持つ
  const dimInner = (e: Omit<Entity, keyof EntityBase>): Entity => ({ ...baseProps('0'), color: BYBLOCK, ...e }) as Entity;
  const arrow = (tip: Vec2, dir: number): Entity =>
    dimInner({
      type: 'solid',
      pts: [tip, { x: tip.x + 3 * dir, y: tip.y + 0.7 }, { x: tip.x + 3 * dir, y: tip.y - 0.7 }, { x: tip.x + 3 * dir, y: tip.y - 0.7 }],
    } as never);
  doc.blocks.set('*D1', {
    name: '*D1',
    base: { x: 0, y: 0 },
    flags: 1,
    entities: [
      dimInner({ type: 'line', p1: { x: 60, y: 77 }, p2: { x: 60, y: 58 } } as never),
      dimInner({ type: 'line', p1: { x: 260, y: 77 }, p2: { x: 260, y: 58 } } as never),
      dimInner({ type: 'line', p1: { x: 60, y: 60 }, p2: { x: 260, y: 60 } } as never),
      arrow({ x: 60, y: 60 }, 1),
      arrow({ x: 260, y: 60 }, -1),
      dimInner({
        type: 'text',
        p: { x: 160, y: 61.5 },
        p2: { x: 160, y: 61.5 },
        height: 3.5,
        rotation: 0,
        value: '200',
        widthFactor: 1,
        oblique: 0,
        hAlign: 1,
        vAlign: 0,
        style: 'STANDARD',
      } as never),
    ],
  });
  add({
    ...B('寸法'),
    type: 'dimension',
    block: '*D1',
    dimType: 32,
    defPoint: { x: 260, y: 60 },
    textPoint: { x: 160, y: 61.5 },
    p13: { x: 60, y: 80 },
    p14: { x: 260, y: 80 },
    p15: { x: 0, y: 0 },
    angle: 0,
    text: '',
    measurement: 200,
    style: 'STANDARD',
  });

  // 断面図（ハッチング）
  add(rect('外形線', 300, 80, 330, 200));
  add({
    ...B('ハッチ'),
    type: 'hatch',
    pattern: 'ANSI31',
    solid: false,
    loops: [
      [
        { x: 300, y: 80 },
        { x: 330, y: 80 },
        { x: 330, y: 200 },
        { x: 300, y: 200 },
      ],
    ],
    patternLines: ansi31(1),
    patternAngle: 0,
    patternScale: 1,
  });
  add(text('文字', { x: 315, y: 70 }, '断面 A-A', 3.5, 1));

  // 楕円と注記（複数行文字）
  add({ ...B('外形線'), type: 'ellipse', c: { x: 370, y: 140 }, major: { x: 25, y: 0 }, ratio: 0.5, t0: 0, t1: Math.PI * 2 });
  add({
    ...B('文字'),
    type: 'mtext',
    p: { x: 30, y: 270 },
    height: 4,
    rotation: 0,
    width: 0,
    value: '注記\\P1. 材質: SS400  板厚 t=9\\P2. 指示なき角部は R10 とする\\P3. 穴 4-%%c12 貫通',
    attachment: 1,
    lineSpacing: 1,
    style: 'STANDARD',
  });

  writeFileSync(new URL('sample-r12.dxf', outDir), writeDxfR12(doc));
  console.log('作成: public/samples/sample-r12.dxf');
}

// ---------------------------------------------------------------------------
// 2. 平面図（DXF 2007 形式・UTF-8、R2000 以降の図形を含む）
// ---------------------------------------------------------------------------
{
  const P: [number, string | number][] = [];
  const g = (code: number, v: string | number) => P.push([code, v]);
  const ent = (type: string, layer: string, more: () => void) => {
    g(0, type);
    g(8, layer);
    more();
  };
  const lw = (layer: string, pts: [number, number, number?][], closed: boolean, width = 0) =>
    ent('LWPOLYLINE', layer, () => {
      g(90, pts.length);
      g(70, closed ? 1 : 0);
      if (width) g(43, width);
      for (const [x, y, b] of pts) {
        g(10, x);
        g(20, y);
        if (b) g(42, b);
      }
    });

  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1021');
  g(9, '$INSUNITS'); g(70, 4);
  g(0, 'ENDSEC');

  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 2);
  g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0);
  g(0, 'LTYPE'); g(2, 'CENTER'); g(70, 0); g(3, 'Center ____ _ ____'); g(72, 65); g(73, 4); g(40, 1500);
  g(49, 1000); g(49, -200); g(49, 100); g(49, -200);
  g(0, 'ENDTAB');
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, 6);
  for (const [name, color, lt] of [
    ['0', 7, 'CONTINUOUS'],
    ['壁', 7, 'CONTINUOUS'],
    ['柱', 8, 'CONTINUOUS'],
    ['建具', 4, 'CONTINUOUS'],
    ['通り芯', 1, 'CENTER'],
    ['室名', 3, 'CONTINUOUS'],
    ['外構', 94, 'CONTINUOUS'],
  ] as const) {
    g(0, 'LAYER'); g(2, name); g(70, 0); g(62, color); g(6, lt);
  }
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');

  // ブロック: 表題（属性付き）
  g(0, 'SECTION'); g(2, 'BLOCKS');
  g(0, 'BLOCK'); g(8, '0'); g(2, '表題'); g(70, 2); g(10, 0); g(20, 0); g(30, 0); g(3, '表題');
  lw('0', [[0, 0], [6000, 0], [6000, 1500], [0, 1500]], true);
  ent('LINE', '0', () => { g(10, 0); g(20, 750); g(11, 6000); g(21, 750); });
  ent('ATTDEF', '0', () => { g(10, 300); g(20, 1000); g(40, 300); g(1, ''); g(3, '図面名'); g(2, 'TITLE'); g(70, 0); });
  g(0, 'ENDBLK'); g(8, '0');
  g(0, 'ENDSEC');

  g(0, 'SECTION'); g(2, 'ENTITIES');
  // 通り芯
  for (const x of [0, 7280]) ent('LINE', '通り芯', () => { g(10, x); g(20, -1500); g(11, x); g(21, 6960); });
  for (const y of [0, 5460]) ent('LINE', '通り芯', () => { g(10, -1500); g(20, y); g(11, 8780); g(21, y); });
  // 壁（外周と間仕切り）
  lw('壁', [[-75, -75], [7355, -75], [7355, 5535], [-75, 5535]], true, 150);
  lw('壁', [[3640, 0], [3640, 2400]], false, 100);
  lw('壁', [[3640, 3300], [3640, 5460]], false, 100);
  // 柱（塗りつぶしハッチング）
  for (const [x, y] of [[0, 0], [7280, 0], [7280, 5460], [0, 5460]]) {
    ent('HATCH', '柱', () => {
      g(10, 0); g(20, 0); g(30, 0); g(210, 0); g(220, 0); g(230, 1);
      g(2, 'SOLID'); g(70, 1); g(71, 0); g(91, 1);
      g(92, 2); g(72, 0); g(73, 1); g(93, 4);
      for (const [dx, dy] of [[-200, -200], [200, -200], [200, 200], [-200, 200]]) { g(10, x + dx); g(20, y + dy); }
      g(97, 0); g(75, 0); g(76, 1); g(98, 0);
    });
  }
  // ドア（扉の線と開き勝手の円弧）
  ent('LINE', '建具', () => { g(10, 3640); g(20, 2400); g(11, 4440); g(21, 2400); });
  ent('ARC', '建具', () => { g(10, 3640); g(20, 2400); g(40, 800); g(50, 0); g(51, 90); });
  // 鏡像コピーされたドア（押し出し方向 -Z）
  ent('LINE', '建具', () => { g(10, 3640); g(20, 3300); g(11, 2840); g(21, 3300); });
  ent('ARC', '建具', () => { g(10, -3640); g(20, 3300); g(40, 800); g(50, 270); g(51, 0); g(210, 0); g(220, 0); g(230, -1); });
  // 窓（ハッチング ANSI31 の模様データ付き）
  ent('HATCH', '建具', () => {
    g(10, 0); g(20, 0); g(30, 0); g(210, 0); g(220, 0); g(230, 1);
    g(2, 'ANSI31'); g(70, 0); g(71, 0); g(91, 1);
    g(92, 1); g(93, 4);
    for (const [a, b] of [[[1200, -75], [2800, -75]], [[2800, -75], [2800, 75]], [[2800, 75], [1200, 75]], [[1200, 75], [1200, -75]]]) {
      g(72, 1); g(10, a[0]); g(20, a[1]); g(11, b[0]); g(21, b[1]);
    }
    g(97, 0); g(75, 0); g(76, 1); g(52, 0); g(41, 10); g(77, 0); g(78, 1);
    g(53, 45); g(43, 0); g(44, 0); g(45, -22.45); g(46, 22.45); g(79, 0);
    g(98, 0);
  });
  // 室名（複数行文字）
  ent('MTEXT', '室名', () => { g(10, 1820); g(20, 2730); g(40, 250); g(71, 5); g(1, '{\\fMS Gothic|b1;洋室}\\P8.0帖'); });
  ent('MTEXT', '室名', () => { g(10, 5460); g(20, 2730); g(40, 250); g(71, 5); g(1, 'リビング\\P(LDK 8.0帖)'); });
  // テーブル（楕円・RGB 指定色）
  ent('ELLIPSE', '0', () => { g(420, 0x8b5a2b); g(10, 5460); g(20, 1500); g(11, 600); g(21, 0); g(40, 0.6); g(41, 0); g(42, Math.PI * 2); });
  // 庭の小道（スプライン）
  ent('SPLINE', '外構', () => {
    g(70, 8); g(71, 3); g(72, 8); g(73, 4);
    for (const k of [0, 0, 0, 0, 1, 1, 1, 1]) g(40, k);
    for (const [x, y] of [[-1500, -1200], [1500, -2500], [5000, -300], [8500, -1500]]) { g(10, x); g(20, y); g(30, 0); }
  });
  // 表題（属性付きブロック参照）
  ent('INSERT', '0', () => { g(66, 1); g(2, '表題'); g(10, 1280); g(20, -3600); g(41, 1); g(42, 1); g(50, 0); });
  ent('ATTRIB', '0', () => { g(10, 1580); g(20, -2600); g(40, 300); g(1, 'サンプル平面図 S=1:100'); g(2, 'TITLE'); g(70, 0); });
  g(0, 'SEQEND'); g(8, '0');
  // 方位記号（回転した文字）
  ent('TEXT', '室名', () => { g(10, 8300); g(20, 6200); g(40, 300); g(1, 'N'); g(50, 15); g(72, 1); g(11, 8300); g(21, 6200); });
  ent('LINE', '室名', () => {
    const a = 105 * DEG;
    g(10, 8300); g(20, 5200); g(11, 8300 + Math.cos(a) * 900); g(21, 5200 + Math.sin(a) * 900);
  });
  g(0, 'ENDSEC');
  g(0, 'EOF');

  const text = P.map(([c, v]) => `${String(c).padStart(3, ' ')}\r\n${v}`).join('\r\n') + '\r\n';
  writeFileSync(new URL('sample-2007.dxf', outDir), new TextEncoder().encode(text));
  console.log('作成: public/samples/sample-2007.dxf');
}
