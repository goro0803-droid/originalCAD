/**
 * DXF 書き出し（2000 以降の形式 = AC1015〜AC1032）。
 *
 * R12 と違い、楕円・スプライン・複数行文字・ハッチング・軽量ポリラインをそのままの図形で書き、
 * 線の太さ（370）・印刷スタイル名（390）・トゥルーカラー（420、2004 以降）・すべてのレイアウトも残す。
 * 2000 以降の DXF では、すべての図形・表の項目にハンドル（5 番）と持ち主（330 番）が要るので、
 * 先に表やブロックのハンドルを決めてから図形を書き、最後にヘッダー（$HANDSEED）を書く。
 * 文字コードは、2004 までは Shift_JIS（$DWGCODEPAGE = ANSI_932）、2007 以降は UTF-8。
 */
import { nearestAci } from '../../core/aci.ts';
import { boxValid } from '../../core/bbox.ts';
import { fitSplineControl, splinePoints } from '../../core/curves.ts';
import { key, type CadDocument } from '../../core/document.ts';
import { isLineweight, type DimensionEntity, type Entity, type EntityBase, type HatchEntity, type TextEntity, type ViewportEntity } from '../../core/entities.ts';
import { normAngle, TAU, type Vec2 } from '../../core/geometry.ts';
import type { LayoutDef } from '../../core/layout.ts';
import { entitiesBBox } from '../../core/prims.ts';
import { glyphRuns } from '../../core/textlayout.ts';
import { toTextSpecials } from '../../core/textcodes.ts';
import { transformEntity } from '../../core/transform.ts';
import { isXrefDependent } from '../../core/xref.ts';
import { encodeShiftJis } from '../encoding.ts';
import { $t } from '../../i18n/index.ts';
import { fmt } from './writer.ts';

export type DxfVersion = 'AC1015' | 'AC1018' | 'AC1021' | 'AC1024' | 'AC1027' | 'AC1032';

/** 選べる版（AutoCAD の版の年） */
export const DXF_VERSIONS: { id: DxfVersion; year: string }[] = [
  { id: 'AC1015', year: '2000' },
  { id: 'AC1018', year: '2004' },
  { id: 'AC1021', year: '2007' },
  { id: 'AC1024', year: '2010' },
  { id: 'AC1027', year: '2013' },
  { id: 'AC1032', year: '2018' },
];

/** 既定の版（UTF-8 で書ける最初の版。AutoCAD 2007 以降・IJCAD で開ける） */
export const DEFAULT_DXF_VERSION: DxfVersion = 'AC1021';

/** 読み込んだ図面の版に合う、書き出しの版（2000 より前の図面なら null） */
export function dxfVersionFor(acadVer: string): DxfVersion | null {
  if (!/^AC10\d\d$/.test(acadVer) || acadVer < 'AC1015') return null;
  let best: DxfVersion = DXF_VERSIONS[0].id;
  for (const v of DXF_VERSIONS) if (v.id <= acadVer) best = v.id;
  return best;
}

export interface Dxf2000Options {
  version?: DxfVersion;
  /** 文字スタイルのフォント（既定: MS ゴシック） */
  font?: string;
}

/** 2000 以降の形式で書けないもの（縦書きの文字）の説明 */
export function dxf2000Notes(doc: CadDocument): string[] {
  let vt = 0;
  const count = (list: Entity[]): void => {
    for (const e of list) if (e.type === 'text' && e.vertical) vt++;
  };
  count(doc.entities);
  for (const b of doc.blocks.values()) count(b.entities);
  return vt ? [$t`縦書きの文字 ${vt} 個は、ほかの CAD でも縦に見えるよう、1 文字ずつの文字にして保存しました（見た目は同じです）`] : [];
}

export function writeDxf2000(doc: CadDocument, opts: Dxf2000Options = {}): Uint8Array {
  const version = opts.version ?? DEFAULT_DXF_VERSION;
  const text = new Dxf2000Writer(doc, version, opts.font ?? 'msgothic.ttc').build();
  if (version >= 'AC1021') return new TextEncoder().encode(text);
  return encodeShiftJis(text, (cp) => (cp <= 0xffff ? `\\U+${cp.toString(16).toUpperCase().padStart(4, '0')}` : '?'));
}

const deg = (rad: number): number => (normAngle(rad) * 180) / Math.PI;

type TableName = 'VPORT' | 'LTYPE' | 'LAYER' | 'STYLE' | 'VIEW' | 'UCS' | 'APPID' | 'DIMSTYLE' | 'BLOCK_RECORD';

/** 書き出すブロック（表の項目・BLOCK・ENDBLK のハンドル付き） */
interface OutBlock {
  name: string;
  base: Vec2;
  flags: number;
  entities: Entity[];
  xrefPath?: string;
  paper: boolean;
  rec: string;
  begin: string;
  end: string;
  /** レイアウトのブロックなら、その LAYOUT オブジェクトのハンドル */
  layout?: string;
}

/** 書き出すレイアウト */
interface OutLayout {
  def: LayoutDef;
  block: OutBlock;
  handle: string;
  entities: Entity[];
}

class Dxf2000Writer {
  private doc: CadDocument;
  private ver: DxfVersion;
  private font: string;
  private out: string[] = [];
  private seq = 0;
  private named: boolean;

  // 表・辞書のハンドル
  private readonly T: Record<TableName, string>;
  private readonly root: string;
  private readonly dGroup: string;
  private readonly dLayout: string;
  private readonly dMline: string;
  private readonly dPlot: string;
  private readonly mlineStd: string;
  private readonly styleH: string;
  private readonly appidH: string;
  private readonly vportH: string;
  private readonly modelLayout: string;

  private model: OutBlock;
  private layouts: OutLayout[] = [];
  private blocks: OutBlock[] = [];
  /** 移動・回転した寸法の、変換済みの無名ブロック名 */
  private dimBlocks = new Map<DimensionEntity, string>();

  // 名前 → ハンドル（使われたものを、書きながら集める）
  private layerH = new Map<string, { name: string; h: string }>();
  private ltypeH = new Map<string, { name: string; h: string }>();
  private plotH = new Map<string, { name: string; h: string }>();
  private dimStyleH = new Map<string, { name: string; h: string }>();

  constructor(doc: CadDocument, ver: DxfVersion, font: string) {
    this.doc = doc;
    this.ver = ver;
    this.font = font;
    this.named = !!doc.header.namedPlotStyles;
    this.T = {
      VPORT: this.hnd(),
      LTYPE: this.hnd(),
      LAYER: this.hnd(),
      STYLE: this.hnd(),
      VIEW: this.hnd(),
      UCS: this.hnd(),
      APPID: this.hnd(),
      DIMSTYLE: this.hnd(),
      BLOCK_RECORD: this.hnd(),
    };
    this.root = this.hnd();
    this.dGroup = this.hnd();
    this.dLayout = this.hnd();
    this.dMline = this.hnd();
    this.dPlot = this.hnd();
    this.mlineStd = this.hnd();
    this.styleH = this.hnd();
    this.appidH = this.hnd();
    this.vportH = this.hnd();
    this.modelLayout = this.hnd();
    // いつもある名前を先に登録（表の先頭に来る）
    this.plotStyle('Normal');
    this.layer('0');
    for (const n of ['ByBlock', 'ByLayer', 'Continuous']) this.ltype(n);
    this.dimStyle('Standard');

    this.model = this.newBlock('*Model_Space', [], false);
    this.model.layout = this.modelLayout;
    this.prepareLayouts();
    this.prepareBlocks();
  }

  private hnd(): string {
    return (++this.seq).toString(16).toUpperCase();
  }

  private newBlock(name: string, entities: Entity[], paper: boolean, base: Vec2 = { x: 0, y: 0 }, flags = 0): OutBlock {
    return { name, base, flags, entities, paper, rec: this.hnd(), begin: this.hnd(), end: this.hnd() };
  }

  // ---- 下ごしらえ（レイアウト・ブロック・ハンドル） --------------------------------

  private prepareLayouts(): void {
    const doc = this.doc;
    const defs: LayoutDef[] = doc.layouts.length ? doc.layouts : [{ name: 'Layout1', paperW: 420, paperH: 297, paperX: 0, paperY: 0, paperName: 'A3' }];
    this.layouts = defs.map((def, i) => {
      const block = this.newBlock(i === 0 ? '*Paper_Space' : `*Paper_Space${i - 1}`, [], true);
      const handle = this.hnd();
      block.layout = handle;
      return { def, block, handle, entities: [] };
    });
    for (const e of doc.entities) {
      if (!e.paperSpace) continue;
      const L = this.layouts.find((l) => key(l.def.name) === key(e.layout ?? '')) ?? this.layouts[0];
      L.entities.push(e);
    }
  }

  private prepareBlocks(): void {
    const doc = this.doc;
    const used = new Set<string>([...doc.blocks.keys()]);
    let seq = 0;
    for (const b of doc.blocks.values()) {
      // 外部参照に属するもの（参照先のブロック）は書かない。開いたときに参照先から読み込まれる
      if (isXrefDependent(doc, b.name)) continue;
      if (b.flags & 4) {
        const ob = this.newBlock(b.name, [], false, b.base, b.flags & (4 | 8));
        ob.xrefPath = b.xref?.path ?? '';
        this.blocks.push(ob);
        continue;
      }
      this.blocks.push(this.newBlock(b.name, b.entities, false, b.base, (b.name.startsWith('*') ? 1 : 0) | (b.flags & 2)));
    }
    // 移動・回転した寸法は、変換した見た目の無名ブロックを作る
    const visit = (list: Entity[]): void => {
      for (const e of list) {
        if (e.type !== 'dimension' || !e.blockTransform) continue;
        const blk = doc.getBlock(e.block);
        if (!blk) continue;
        let name: string;
        do name = `*D${++seq}`;
        while (used.has(key(name)));
        used.add(key(name));
        const m = e.blockTransform;
        this.blocks.push(this.newBlock(name, blk.entities.map((be) => transformEntity(be, m)), false, { x: 0, y: 0 }, 1));
        this.dimBlocks.set(e, name);
      }
    };
    visit(doc.entities);
    for (const b of doc.blocks.values()) if (!isXrefDependent(doc, b.name) && !(b.flags & 4)) visit(b.entities);
  }

  private named1(map: Map<string, { name: string; h: string }>, name: string): string {
    const k = key(name);
    let v = map.get(k);
    if (!v) {
      v = { name, h: this.hnd() };
      map.set(k, v);
    }
    return v.h;
  }
  private layer(name: string): string {
    return this.named1(this.layerH, name || '0');
  }
  private ltype(name: string): string {
    return this.named1(this.ltypeH, name);
  }
  private plotStyle(name: string): string {
    return this.named1(this.plotH, name);
  }
  private dimStyle(name: string): string {
    return this.named1(this.dimStyleH, name || 'Standard');
  }

  // ---- 組み立て ------------------------------------------------------------------

  build(): string {
    const entities = this.section(() => {
      for (const e of this.doc.entities) if (!e.paperSpace) this.entity(e, this.model.rec, false);
      const L0 = this.layouts[0];
      this.paperEntities(L0);
    });
    const blocks = this.section(() => {
      this.blockOut(this.model, () => {});
      this.layouts.forEach((L, i) => this.blockOut(L.block, () => i > 0 && this.paperEntities(L)));
      for (const b of this.blocks) this.blockOut(b, () => {
        for (const e of b.entities) this.entity(e, b.rec, false);
      });
    });
    const tables = this.section(() => this.tables());
    const objects = this.section(() => this.objects());
    const classes = this.section(() => this.classes());
    const header = this.section(() => this.header());
    return [
      ...this.wrap('HEADER', header),
      ...this.wrap('CLASSES', classes),
      ...this.wrap('TABLES', tables),
      ...this.wrap('BLOCKS', blocks),
      ...this.wrap('ENTITIES', entities),
      ...this.wrap('OBJECTS', objects),
      '  0',
      'EOF',
      '',
    ].join('\r\n');
  }

  private section(fn: () => void): string[] {
    const saved = this.out;
    this.out = [];
    fn();
    const r = this.out;
    this.out = saved;
    return r;
  }

  private wrap(name: string, body: string[]): string[] {
    return ['  0', 'SECTION', '  2', name, ...body, '  0', 'ENDSEC'];
  }

  private g(code: number, value: string | number): void {
    this.out.push(String(code).padStart(3, ' '), typeof value === 'number' ? fmt(value) : value.replace(/[\r\n]+/g, ' '));
  }

  private gi(code: number, value: number): void {
    this.out.push(String(code).padStart(3, ' '), String(Math.round(value)));
  }

  private xyz(code: number, p: Vec2, z = 0): void {
    this.g(code, p.x);
    this.g(code + 10, p.y);
    this.g(code + 20, z);
  }

  private xy(code: number, p: Vec2): void {
    this.g(code, p.x);
    this.g(code + 10, p.y);
  }

  // ---- HEADER・CLASSES ------------------------------------------------------------

  private header(): void {
    const doc = this.doc;
    const box = entitiesBBox(
      doc.entities.filter((e) => !e.paperSpace),
      doc,
    );
    const ok = boxValid(box);
    const v = (name: string): void => this.g(9, name);
    v('$ACADVER');
    this.g(1, this.ver);
    v('$DWGCODEPAGE');
    this.g(3, 'ANSI_932');
    v('$INSBASE');
    this.xyz(10, { x: 0, y: 0 });
    v('$EXTMIN');
    this.xyz(10, ok ? { x: box.minX, y: box.minY } : { x: 0, y: 0 });
    v('$EXTMAX');
    this.xyz(10, ok ? { x: box.maxX, y: box.maxY } : { x: 420, y: 297 });
    v('$LIMMIN');
    this.xy(10, { x: 0, y: 0 });
    v('$LIMMAX');
    this.xy(10, { x: 420, y: 297 });
    v('$LTSCALE');
    this.g(40, doc.header.ltScale || 1);
    v('$TEXTSTYLE');
    this.g(7, 'Standard');
    v('$CLAYER');
    this.g(8, this.layerH.get(key(doc.currentLayer || '0'))?.name ?? '0');
    v('$CELTYPE');
    this.g(6, 'ByLayer');
    v('$CECOLOR');
    this.gi(62, 256);
    v('$DIMSTYLE');
    this.g(2, 'Standard');
    v('$HANDSEED');
    this.g(5, (this.seq + 1).toString(16).toUpperCase());
    v('$TILEMODE');
    this.gi(70, 1);
    const L = this.layouts[0].def;
    v('$PLIMMIN');
    this.xy(10, { x: L.paperX, y: L.paperY });
    v('$PLIMMAX');
    this.xy(10, { x: L.paperX + L.paperW, y: L.paperY + L.paperH });
    v('$MEASUREMENT');
    this.gi(70, 1);
    v('$CELWEIGHT');
    this.gi(370, -1);
    v('$LWDISPLAY');
    this.gi(290, doc.header.lwDisplay ? 1 : 0);
    v('$INSUNITS');
    this.gi(70, doc.header.insUnits ?? 4);
    v('$PSTYLEMODE');
    this.gi(290, this.named ? 0 : 1);
  }

  private classes(): void {
    const list: [string, string][] = [
      ['ACDBDICTIONARYWDFLT', 'AcDbDictionaryWithDefault'],
      ['ACDBPLACEHOLDER', 'AcDbPlaceHolder'],
      ['LAYOUT', 'AcDbLayout'],
    ];
    for (const [dxf, cpp] of list) {
      this.g(0, 'CLASS');
      this.g(1, dxf);
      this.g(2, cpp);
      this.g(3, 'ObjectDBX Classes');
      this.gi(90, 0);
      if (this.ver >= 'AC1018') this.gi(91, 0);
      this.gi(280, 0);
      this.gi(281, 0);
    }
  }

  // ---- TABLES --------------------------------------------------------------------

  private table(name: TableName, count: number, body: () => void): void {
    this.g(0, 'TABLE');
    this.g(2, name);
    this.g(5, this.T[name]);
    this.g(330, '0');
    this.g(100, 'AcDbSymbolTable');
    this.gi(70, count);
    if (name === 'DIMSTYLE') {
      this.g(100, 'AcDbDimStyleTable');
      this.gi(71, count);
    }
    body();
    this.g(0, 'ENDTAB');
  }

  private record(type: string, h: string, owner: string, sub: string, code5 = 5): void {
    this.g(0, type);
    this.g(code5, h);
    this.g(330, owner);
    this.g(100, 'AcDbSymbolTableRecord');
    this.g(100, sub);
  }

  private tables(): void {
    const doc = this.doc;

    // VPORT（作図画面の表示）
    const box = entitiesBBox(
      doc.entities.filter((e) => !e.paperSpace),
      doc,
    );
    const ok = boxValid(box);
    this.table('VPORT', 1, () => {
      this.record('VPORT', this.vportH, this.T.VPORT, 'AcDbViewportTableRecord');
      this.g(2, '*Active');
      this.gi(70, 0);
      this.xy(10, { x: 0, y: 0 });
      this.xy(11, { x: 1, y: 1 });
      this.xy(12, ok ? { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 } : { x: 210, y: 148.5 });
      this.xy(13, { x: 0, y: 0 });
      this.xy(14, { x: 10, y: 10 });
      this.xy(15, { x: 10, y: 10 });
      this.xyz(16, { x: 0, y: 0 }, 1);
      this.xyz(17, { x: 0, y: 0 });
      this.g(40, ok ? Math.max(box.maxY - box.minY, (box.maxX - box.minX) / 1.5) * 1.1 || 297 : 297);
      this.g(41, 1.5);
      this.g(42, 50);
      this.g(43, 0);
      this.g(44, 0);
      this.g(50, 0);
      this.g(51, 0);
      this.gi(71, 0);
      this.gi(72, 1000);
      this.gi(73, 1);
      this.gi(74, 3);
      this.gi(75, 0);
      this.gi(76, 0);
      this.gi(77, 0);
      this.gi(78, 0);
    });

    // 線種（図面の線種と、使われた名前）
    const defs = new Map<string, { name: string; description: string; pattern: number[] }>();
    for (const lt of doc.lineTypes.values()) defs.set(key(lt.name), lt);
    for (const lt of doc.lineTypes.values()) this.ltype(lt.name);
    for (const l of doc.layers.values()) if (!isXrefDependent(doc, l.name)) this.ltype(l.lineType || 'Continuous');
    this.table('LTYPE', this.ltypeH.size, () => {
      for (const [k, { name, h }] of this.ltypeH) {
        const d = defs.get(k);
        const pattern = k === 'BYBLOCK' || k === 'BYLAYER' || k === 'CONTINUOUS' ? [] : (d?.pattern ?? []);
        this.record('LTYPE', h, this.T.LTYPE, 'AcDbLinetypeTableRecord');
        this.g(2, name);
        this.gi(70, 0);
        this.g(3, k === 'CONTINUOUS' ? (d?.description ?? 'Solid line') : (d?.description ?? ''));
        this.gi(72, 65);
        this.gi(73, pattern.length);
        this.g(40, pattern.reduce((s, v) => s + Math.abs(v), 0));
        for (const v of pattern) {
          this.g(49, v);
          this.gi(74, 0);
        }
      }
    });

    // レイヤー（図面のレイヤーと、図形が使っている名前）
    for (const l of doc.layers.values()) if (!isXrefDependent(doc, l.name)) this.layer(l.name);
    this.layer(doc.currentLayer || '0');
    for (const l of doc.layers.values()) if (l.plotStyle && !isXrefDependent(doc, l.name)) this.plotStyle(l.plotStyle);
    this.table('LAYER', this.layerH.size, () => {
      for (const [k, { name, h }] of this.layerH) {
        const l = doc.layers.get(k);
        this.record('LAYER', h, this.T.LAYER, 'AcDbLayerTableRecord');
        this.g(2, name);
        this.gi(70, l ? (l.frozen ? 1 : 0) | (l.locked ? 4 : 0) : 0);
        const c = l ? (l.trueColor !== undefined ? nearestAci(l.trueColor) : l.color || 7) : 7;
        this.gi(62, l && !l.visible ? -c : c);
        if (l?.trueColor !== undefined && this.ver >= 'AC1018') this.gi(420, l.trueColor & 0xffffff);
        this.g(6, this.ltypeName(l?.lineType || 'Continuous'));
        this.gi(370, l?.lineWeight !== undefined && isLineweight(l.lineWeight) ? l.lineWeight : -3);
        this.g(390, this.plotStyle(l?.plotStyle || 'Normal'));
      }
    });

    // 文字スタイル
    this.table('STYLE', 1, () => {
      this.record('STYLE', this.styleH, this.T.STYLE, 'AcDbTextStyleTableRecord');
      this.g(2, 'Standard');
      this.gi(70, 0);
      this.g(40, 0);
      this.g(41, 1);
      this.g(50, 0);
      this.gi(71, 0);
      this.g(42, 2.5);
      this.g(3, this.font);
      this.g(4, '');
    });

    this.table('VIEW', 0, () => {});
    this.table('UCS', 0, () => {});

    this.table('APPID', 1, () => {
      this.record('APPID', this.appidH, this.T.APPID, 'AcDbRegAppTableRecord');
      this.g(2, 'ACAD');
      this.gi(70, 0);
    });

    // 寸法スタイル（寸法が使っている名前。値は ISO-25 に近い mm の既定値）
    this.table('DIMSTYLE', this.dimStyleH.size, () => {
      for (const { name, h } of this.dimStyleH.values()) {
        this.record('DIMSTYLE', h, this.T.DIMSTYLE, 'AcDbDimStyleTableRecord', 105);
        this.g(2, name);
        this.gi(70, 0);
        this.g(41, 2.5);
        this.g(42, 0.625);
        this.g(43, 3.75);
        this.g(44, 1.25);
        this.gi(73, 0);
        this.gi(74, 0);
        this.gi(77, 1);
        this.gi(78, 8);
        this.g(140, 2.5);
        this.g(141, 2.5);
        this.g(147, 0.625);
        this.gi(172, 1);
        this.gi(271, 2);
        this.gi(272, 2);
        this.gi(278, 46);
        this.g(340, this.styleH);
      }
    });

    // ブロックの記録（モデル空間・各レイアウト・ブロック）
    const all = [this.model, ...this.layouts.map((L) => L.block), ...this.blocks];
    this.table('BLOCK_RECORD', all.length, () => {
      for (const b of all) {
        this.record('BLOCK_RECORD', b.rec, this.T.BLOCK_RECORD, 'AcDbBlockTableRecord');
        this.g(2, b.name);
        this.g(340, b.layout ?? '0');
      }
    });
  }

  /** 線種名（ByLayer などは決まった書き方に） */
  private ltypeName(name: string): string {
    const u = name.toUpperCase();
    if (u === 'BYLAYER') return 'ByLayer';
    if (u === 'BYBLOCK') return 'ByBlock';
    this.ltype(name);
    return this.ltypeH.get(key(name))!.name;
  }

  // ---- BLOCKS --------------------------------------------------------------------

  private blockOut(b: OutBlock, body: () => void): void {
    this.g(0, 'BLOCK');
    this.g(5, b.begin);
    this.g(330, b.rec);
    this.g(100, 'AcDbEntity');
    if (b.paper) this.gi(67, 1);
    this.g(8, '0');
    this.g(100, 'AcDbBlockBegin');
    this.g(2, b.name);
    this.gi(70, b.flags);
    this.xyz(10, b.base);
    this.g(3, b.name);
    this.g(1, b.xrefPath ?? '');
    body();
    this.g(0, 'ENDBLK');
    this.g(5, b.end);
    this.g(330, b.rec);
    this.g(100, 'AcDbEntity');
    if (b.paper) this.gi(67, 1);
    this.g(8, '0');
    this.g(100, 'AcDbBlockEnd');
  }

  /** レイアウトの図形（先頭に、用紙全体を表すビューポート 1 番を置く。AutoCAD の決まり） */
  private paperEntities(L: OutLayout): void {
    const d = L.def;
    const c = { x: d.paperX + d.paperW / 2, y: d.paperY + d.paperH / 2 };
    const overall: ViewportEntity = {
      id: 0,
      layer: '0',
      color: 256,
      lineType: 'BYLAYER',
      lineTypeScale: 1,
      paperSpace: true,
      type: 'viewport',
      c,
      w: d.paperW * 1.1,
      h: d.paperH * 1.1,
      viewCenter: c,
      viewHeight: d.paperH * 1.1,
      twist: 0,
      on: true,
    };
    this.vpSeq = 1;
    this.entity(overall, L.block.rec, true);
    for (const e of L.entities) this.entity(e, L.block.rec, true);
  }

  // ---- OBJECTS -------------------------------------------------------------------

  private dict(type: string, h: string, owner: string, entries: [string, string][], dflt?: string): void {
    this.g(0, type);
    this.g(5, h);
    this.g(330, owner);
    this.g(100, 'AcDbDictionary');
    this.gi(281, 1);
    for (const [name, ref] of entries) {
      this.g(3, name);
      this.g(350, ref);
    }
    if (dflt) {
      this.g(100, 'AcDbDictionaryWithDefault');
      this.g(340, dflt);
    }
  }

  private objects(): void {
    this.dict('DICTIONARY', this.root, '0', [
      ['ACAD_GROUP', this.dGroup],
      ['ACAD_LAYOUT', this.dLayout],
      ['ACAD_MLINESTYLE', this.dMline],
      ['ACAD_PLOTSTYLENAME', this.dPlot],
    ]);
    this.dict('DICTIONARY', this.dGroup, this.root, []);
    this.dict('DICTIONARY', this.dLayout, this.root, [['Model', this.modelLayout], ...this.layouts.map((L): [string, string] => [L.def.name, L.handle])]);
    this.dict('DICTIONARY', this.dMline, this.root, [['Standard', this.mlineStd]]);
    const plots = [...this.plotH.values()];
    this.dict(
      'ACDBDICTIONARYWDFLT',
      this.dPlot,
      this.root,
      plots.map((p) => [p.name, p.h]),
      this.plotH.get(key('Normal'))!.h,
    );
    for (const p of plots) {
      this.g(0, 'ACDBPLACEHOLDER');
      this.g(5, p.h);
      this.g(330, this.dPlot);
    }

    // 多重線スタイル（AutoCAD が求める既定のもの）
    this.g(0, 'MLINESTYLE');
    this.g(5, this.mlineStd);
    this.g(330, this.dMline);
    this.g(100, 'AcDbMlineStyle');
    this.g(2, 'Standard');
    this.gi(70, 0);
    this.g(3, '');
    this.gi(62, 256);
    this.g(51, 90);
    this.g(52, 90);
    this.gi(71, 2);
    this.g(49, 0.5);
    this.gi(62, 256);
    this.g(6, 'BYLAYER');
    this.g(49, -0.5);
    this.gi(62, 256);
    this.g(6, 'BYLAYER');

    // レイアウト（モデルと、各レイアウトの用紙）
    this.layoutObject('Model', this.modelLayout, this.model.rec, 0, { name: 'Model', paperW: 420, paperH: 297, paperX: 0, paperY: 0 }, true);
    this.layouts.forEach((L, i) => this.layoutObject(L.def.name, L.handle, L.block.rec, i + 1, L.def, false));
  }

  private layoutObject(name: string, h: string, rec: string, tab: number, d: LayoutDef, model: boolean): void {
    this.g(0, 'LAYOUT');
    this.g(5, h);
    this.g(330, this.dLayout);
    this.g(100, 'AcDbPlotSettings');
    this.g(1, '');
    this.g(2, 'none_device');
    const iso = d.paperName && /^[AB]\d$/.test(d.paperName);
    const W = Math.max(d.paperW, d.paperH);
    const H = Math.min(d.paperW, d.paperH);
    this.g(4, iso && !model ? `ISO_${d.paperName}_(${W.toFixed(2)}_x_${H.toFixed(2)}_MM)` : '');
    this.g(6, '');
    for (const c of [40, 41, 42, 43]) this.g(c, 0);
    this.g(44, d.paperW);
    this.g(45, d.paperH);
    for (const c of [46, 47, 48, 49, 140, 141]) this.g(c, 0);
    this.g(142, 1);
    this.g(143, 1);
    this.gi(70, model ? 1712 : 688);
    this.gi(72, 1);
    this.gi(73, 0);
    this.gi(74, model ? 0 : 5);
    this.g(7, '');
    this.gi(75, model ? 0 : 16);
    this.g(147, 1);
    this.g(148, 0);
    this.g(149, 0);
    this.g(100, 'AcDbLayout');
    this.g(1, name);
    this.gi(70, 1);
    this.gi(71, tab);
    this.xy(10, { x: d.paperX, y: d.paperY });
    this.xy(11, { x: d.paperX + d.paperW, y: d.paperY + d.paperH });
    this.xyz(12, { x: 0, y: 0 });
    this.xyz(14, { x: 0, y: 0 });
    this.xyz(15, { x: 0, y: 0 });
    this.g(146, 0);
    this.xyz(13, { x: 0, y: 0 });
    this.xyz(16, { x: 1, y: 0 });
    this.xyz(17, { x: 0, y: 1 });
    this.gi(76, 0);
    this.g(330, rec);
  }

  // ---- ENTITIES ------------------------------------------------------------------

  private vpSeq = 1;

  /** 図形の共通部分。書いた図形のハンドルを返す */
  private common(type: string, e: EntityBase, owner: string, paper: boolean): string {
    const h = this.hnd();
    this.g(0, type);
    this.g(5, h);
    this.g(330, owner);
    this.g(100, 'AcDbEntity');
    if (paper) this.gi(67, 1);
    const layer = e.layer || '0';
    this.layer(layer);
    this.g(8, this.layerH.get(key(layer))!.name);
    if (e.lineType && e.lineType.toUpperCase() !== 'BYLAYER') this.g(6, this.ltypeName(e.lineType));
    const color = e.trueColor !== undefined ? nearestAci(e.trueColor) : e.color;
    if (color !== 256) this.gi(62, color);
    if (e.lineWeight !== undefined && e.lineWeight !== -1 && isLineweight(e.lineWeight)) this.gi(370, e.lineWeight);
    if (e.lineTypeScale && Math.abs(e.lineTypeScale - 1) > 1e-12) this.g(48, e.lineTypeScale);
    if (e.trueColor !== undefined && this.ver >= 'AC1018') this.gi(420, e.trueColor & 0xffffff);
    if (this.named && e.plotStyle && e.plotStyle !== 'BYBLOCK') this.g(390, this.plotStyle(e.plotStyle));
    return h;
  }

  private lwpolyline(e: EntityBase, pts: { x: number; y: number; bulge?: number }[], closed: boolean, owner: string, paper: boolean, width = 0): void {
    if (pts.length < 2) return;
    this.common('LWPOLYLINE', e, owner, paper);
    this.g(100, 'AcDbPolyline');
    this.gi(90, pts.length);
    this.gi(70, closed ? 1 : 0);
    if (width > 0) this.g(43, width);
    for (const p of pts) {
      this.xy(10, p);
      if (p.bulge) this.g(42, p.bulge);
    }
  }

  private text(t: TextEntity, owner: string, paper: boolean, type: 'TEXT' | 'ATTRIB' | 'ATTDEF' = 'TEXT'): string {
    const h = this.common(type, t, owner, paper);
    this.g(100, 'AcDbText');
    this.xyz(10, t.p);
    this.g(40, t.height);
    this.g(1, t.value);
    if (t.rotation) this.g(50, deg(t.rotation));
    if (t.widthFactor !== 1) this.g(41, t.widthFactor);
    if (t.oblique) this.g(51, deg(t.oblique));
    this.g(7, 'Standard');
    if (t.hAlign) this.gi(72, t.hAlign);
    if ((t.hAlign || t.vAlign) && t.p2) this.xyz(11, t.p2);
    if (type === 'TEXT') {
      this.g(100, 'AcDbText');
      if (t.vAlign) this.gi(73, t.vAlign);
    } else if (type === 'ATTDEF') {
      this.g(100, 'AcDbAttributeDefinition');
      this.g(3, t.attdef?.prompt ?? '');
      this.g(2, t.tag || 'TAG');
      this.gi(70, t.attdef?.flags ?? 0);
      if (t.vAlign) this.gi(74, t.vAlign);
    } else {
      this.g(100, 'AcDbAttribute');
      this.g(2, t.tag || 'TAG');
      this.gi(70, t.invisible ? 1 : 0);
      if (t.vAlign) this.gi(74, t.vAlign);
    }
    return h;
  }

  private entity(e: Entity, owner: string, paper: boolean): void {
    switch (e.type) {
      case 'line':
        this.common('LINE', e, owner, paper);
        this.g(100, 'AcDbLine');
        this.xyz(10, e.p1);
        this.xyz(11, e.p2);
        break;
      case 'circle':
        this.common('CIRCLE', e, owner, paper);
        this.g(100, 'AcDbCircle');
        this.xyz(10, e.c);
        this.g(40, e.r);
        break;
      case 'arc':
        this.common('ARC', e, owner, paper);
        this.g(100, 'AcDbCircle');
        this.xyz(10, e.c);
        this.g(40, e.r);
        this.g(100, 'AcDbArc');
        this.g(50, deg(e.a0));
        this.g(51, deg(e.a1));
        break;
      case 'polyline':
        this.lwpolyline(e, e.vertices, e.closed, owner, paper, e.width);
        break;
      case 'ellipse': {
        if (!(e.ratio > 0)) break;
        // AutoCAD の楕円は 長径 ≥ 短径（比 ≤ 1）。比が 1 を超えるときは長径を 90° 回す
        let major = e.major;
        let ratio = e.ratio;
        let t0 = e.t0;
        let t1 = e.t1;
        if (ratio > 1) {
          major = { x: -e.major.y * e.ratio, y: e.major.x * e.ratio };
          ratio = 1 / e.ratio;
          // 角度（媒介変数）は 0〜2π に収める
          const full = Math.abs(e.t1 - e.t0) >= TAU - 1e-9;
          t0 = full ? 0 : normAngle(e.t0 - Math.PI / 2);
          t1 = full ? TAU : normAngle(e.t1 - Math.PI / 2);
        }
        this.common('ELLIPSE', e, owner, paper);
        this.g(100, 'AcDbEllipse');
        this.xyz(10, e.c);
        this.xyz(11, major);
        this.xyz(210, { x: 0, y: 0 }, 1);
        this.g(40, ratio);
        this.g(41, t0);
        this.g(42, t1);
        break;
      }
      case 'spline': {
        let sp = e;
        const valid = (s: typeof e): boolean =>
          s.degree >= 1 && s.controlPoints.length > s.degree && s.knots.length === s.controlPoints.length + s.degree + 1 && (s.weights.length === 0 || s.weights.length === s.controlPoints.length);
        if (!valid(sp)) {
          // 通る点（フィット点）だけのものは、制御点を求めて書く（AutoCAD は制御点で描く）
          const fit = fitSplineControl(e.fitPoints, e.degree || 3, e.closed);
          if (fit) sp = { ...e, degree: fit.degree, controlPoints: fit.controlPoints, knots: fit.knots, weights: [] };
        }
        if (!valid(sp)) {
          // それでも求められないものは、折れ線にする
          this.lwpolyline(e, splinePoints(e), e.closed, owner, paper);
          break;
        }
        const n = sp.controlPoints.length;
        const rational = sp.weights.some((w) => Math.abs(w - 1) > 1e-12);
        this.common('SPLINE', e, owner, paper);
        this.g(100, 'AcDbSpline');
        this.xyz(210, { x: 0, y: 0 }, 1);
        this.gi(70, 8 | (sp.closed ? 1 : 0) | (rational ? 4 : 0));
        this.gi(71, sp.degree);
        this.gi(72, sp.knots.length);
        this.gi(73, n);
        this.gi(74, sp.fitPoints.length);
        this.g(42, 1e-10);
        this.g(43, 1e-10);
        if (sp.fitPoints.length) this.g(44, 1e-10);
        for (const k of sp.knots) this.g(40, k);
        if (rational) for (const w of sp.weights) this.g(41, w);
        for (const p of sp.controlPoints) this.xyz(10, p);
        for (const p of sp.fitPoints) this.xyz(11, p);
        break;
      }
      case 'text':
        if (e.attdef) this.text(e, owner, paper, 'ATTDEF');
        else if (e.vertical) {
          // 縦書き: 1 文字ずつの文字にする（どの CAD でも縦に見える）
          for (const gl of glyphRuns(e)) {
            this.text(
              {
                ...e,
                vertical: undefined,
                p: gl.p,
                p2: gl.p,
                height: gl.h,
                rotation: gl.rot,
                value: toTextSpecials(gl.value),
                widthFactor: gl.wf,
                hAlign: 1,
                vAlign: 2,
                style: 'Standard',
              },
              owner,
              paper,
            );
          }
        } else this.text(e, owner, paper);
        break;
      case 'mtext': {
        this.common('MTEXT', e, owner, paper);
        this.g(100, 'AcDbMText');
        this.xyz(10, e.p);
        this.g(40, e.height);
        this.g(41, e.width);
        this.gi(71, e.attachment || 1);
        this.gi(72, 1);
        // 250 文字ずつに分ける（前の分は 3 番、最後は 1 番）
        const chars = Array.from(e.value.replace(/\r\n|\r|\n/g, '\\P'));
        for (let i = 0; i + 250 < chars.length; i += 250) this.g(3, chars.slice(i, i + 250).join(''));
        this.g(1, chars.slice(Math.max(0, Math.floor((chars.length - 1) / 250) * 250)).join(''));
        this.g(7, 'Standard');
        this.xyz(11, { x: Math.cos(e.rotation), y: Math.sin(e.rotation) });
        this.gi(73, 1);
        this.g(44, e.lineSpacing || 1);
        break;
      }
      case 'point':
        this.common('POINT', e, owner, paper);
        this.g(100, 'AcDbPoint');
        this.xyz(10, e.p);
        break;
      case 'solid':
        this.common('SOLID', e, owner, paper);
        this.g(100, 'AcDbTrace');
        this.xyz(10, e.pts[0]);
        this.xyz(11, e.pts[1]);
        this.xyz(12, e.pts[2]);
        this.xyz(13, e.pts[3] ?? e.pts[2]);
        break;
      case 'insert': {
        if (!this.doc.getBlock(e.block)) break;
        const h = this.common('INSERT', e, owner, paper);
        this.g(100, 'AcDbBlockReference');
        if (e.attribs.length) this.gi(66, 1);
        this.g(2, this.doc.getBlock(e.block)!.name);
        this.xyz(10, e.p);
        if (e.sx !== 1) this.g(41, e.sx);
        if (e.sy !== 1) this.g(42, e.sy);
        if (e.rotation) this.g(50, deg(e.rotation));
        if (e.cols > 1 || e.rows > 1) {
          this.gi(70, e.cols);
          this.gi(71, e.rows);
          this.g(44, e.colSpacing);
          this.g(45, e.rowSpacing);
        }
        if (e.attribs.length) {
          for (const a of e.attribs) this.text(a, h, paper, 'ATTRIB');
          this.g(0, 'SEQEND');
          this.g(5, this.hnd());
          this.g(330, h);
          this.g(100, 'AcDbEntity');
          if (paper) this.gi(67, 1);
          this.g(8, this.layerH.get(key(e.layer || '0'))!.name);
        }
        break;
      }
      case 'dimension':
        this.dimension(e, owner, paper);
        break;
      case 'viewport':
        this.viewport(e, owner);
        break;
      case 'hatch':
        this.hatch(e, owner, paper);
        break;
    }
  }

  private dimension(e: DimensionEntity, owner: string, paper: boolean): void {
    const blk = this.doc.getBlock(e.block);
    if (!blk) return;
    const name = this.dimBlocks.get(e) ?? blk.name;
    this.common('DIMENSION', e, owner, paper);
    this.g(100, 'AcDbDimension');
    this.g(2, name);
    this.xyz(10, e.defPoint);
    this.xyz(11, e.textPoint);
    this.gi(70, e.dimType);
    if (e.text) this.g(1, e.text);
    if (e.measurement) this.g(42, e.measurement);
    this.dimStyle(e.style);
    this.g(3, this.dimStyleH.get(key(e.style || 'Standard'))!.name);
    switch (e.dimType & 7) {
      case 0:
        this.g(100, 'AcDbAlignedDimension');
        this.xyz(13, e.p13);
        this.xyz(14, e.p14);
        this.g(50, deg(e.angle));
        this.g(100, 'AcDbRotatedDimension');
        break;
      case 1:
        this.g(100, 'AcDbAlignedDimension');
        this.xyz(13, e.p13);
        this.xyz(14, e.p14);
        break;
      case 2:
        this.g(100, 'AcDb2LineAngularDimension');
        this.xyz(13, e.p13);
        this.xyz(14, e.p14);
        this.xyz(15, e.p15);
        this.xyz(16, e.textPoint);
        break;
      case 3:
        this.g(100, 'AcDbDiametricDimension');
        this.xyz(15, e.p15);
        this.g(40, 0);
        break;
      case 4:
        this.g(100, 'AcDbRadialDimension');
        this.xyz(15, e.p15);
        this.g(40, 0);
        break;
      case 5:
        this.g(100, 'AcDb3PointAngularDimension');
        this.xyz(13, e.p13);
        this.xyz(14, e.p14);
        this.xyz(15, e.p15);
        break;
      case 6:
        this.g(100, 'AcDbOrdinateDimension');
        this.xyz(13, e.p13);
        this.xyz(14, e.p14);
        break;
    }
  }

  private viewport(v: ViewportEntity, owner: string): void {
    const id = this.vpSeq++;
    this.common('VIEWPORT', v, owner, true);
    this.g(100, 'AcDbViewport');
    this.xyz(10, v.c);
    this.g(40, v.w);
    this.g(41, v.h);
    this.gi(68, v.on ? id : 0);
    this.gi(69, id);
    this.xy(12, v.viewCenter);
    this.xy(13, { x: 0, y: 0 });
    this.xy(14, { x: 10, y: 10 });
    this.xy(15, { x: 10, y: 10 });
    this.xyz(16, { x: 0, y: 0 }, 1);
    this.xyz(17, { x: 0, y: 0 });
    this.g(42, 50);
    this.g(43, 0);
    this.g(44, 0);
    this.g(45, v.viewHeight);
    this.g(50, 0);
    this.g(51, deg(v.twist || 0));
    this.gi(72, 1000);
    for (const n of v.frozenLayers ?? []) this.g(331, this.layer(n));
    this.gi(90, 32800 | (v.locked ? 16384 : 0) | (v.on ? 0 : 131072));
    this.g(1, '');
    this.gi(281, 0);
    this.gi(71, 1);
    this.gi(74, 0);
    this.xyz(110, { x: 0, y: 0 });
    this.xyz(111, { x: 1, y: 0 });
    this.xyz(112, { x: 0, y: 1 });
    this.gi(79, 0);
    this.g(146, 0);
  }

  private hatch(e: HatchEntity, owner: string, paper: boolean): void {
    const loops = e.loops.filter((l) => l.length >= 3);
    if (!loops.length) return;
    this.common('HATCH', e, owner, paper);
    this.g(100, 'AcDbHatch');
    this.xyz(10, { x: 0, y: 0 });
    this.xyz(210, { x: 0, y: 0 }, 1);
    this.g(2, e.solid ? 'SOLID' : e.pattern || '_USER');
    this.gi(70, e.solid ? 1 : 0);
    this.gi(71, 0);
    this.gi(91, loops.length);
    loops.forEach((loop, i) => {
      // ポリラインの境界（1 = 外側、2 = ポリライン）
      this.gi(92, i === 0 ? 3 : 2);
      this.gi(72, 0);
      this.gi(73, 1);
      this.gi(93, loop.length);
      for (const p of loop) this.xy(10, p);
      this.gi(97, 0);
    });
    this.gi(75, 0);
    this.gi(76, e.solid || e.pattern ? 1 : 0);
    if (!e.solid) {
      this.g(52, deg(e.patternAngle || 0));
      this.g(41, e.patternScale || 1);
      this.gi(77, 0);
      this.gi(78, e.patternLines.length);
      for (const pl of e.patternLines) {
        this.g(53, deg(pl.angle));
        this.g(43, pl.base.x);
        this.g(44, pl.base.y);
        this.g(45, pl.offset.x);
        this.g(46, pl.offset.y);
        this.gi(79, pl.dashes.length);
        for (const d of pl.dashes) this.g(49, d);
      }
    }
    this.gi(98, 0);
  }
}

