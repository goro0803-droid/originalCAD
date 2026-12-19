/**
 * DXF 書き出し（R12 形式 = AC1009）。
 *
 * R12 は最も互換性が高く、AutoCAD・IJCAD・Jw_cad など、ほぼすべての CAD で読める。
 * R12 にない図形は、見た目が同じになるよう R12 の図形に置き換えて出力する。
 *   - 楕円・スプライン → ポリライン（折れ線近似）
 *   - 複数行文字 → 1行文字の集まり
 *   - ハッチング → 線分（塗りつぶしは三角形のソリッド）をまとめた無名ブロック
 * 日本語は Shift_JIS（$DWGCODEPAGE = ANSI_932）で書き出す。
 */
import { nearestAci } from '../../core/aci.ts';
import { boxValid } from '../../core/bbox.ts';
import { ellipsePoints, ellipseSweep, splinePoints } from '../../core/curves.ts';
import { key, type CadDocument, type BlockDef } from '../../core/document.ts';
import { isXrefDependent } from '../../core/xref.ts';
import { BYBLOCK, newId, type Entity, type EntityBase, type TextEntity, type ViewportEntity } from '../../core/entities.ts';
import { inSpace, type LayoutDef } from '../../core/layout.ts';
import { normAngle, TAU, type Vec2 } from '../../core/geometry.ts';
import { hatchSegments, triangulate } from '../../core/hatch.ts';
import { entitiesBBox } from '../../core/prims.ts';
import { glyphRuns, textRuns } from '../../core/textlayout.ts';
import { toTextSpecials } from '../../core/textcodes.ts';
import { transformEntity } from '../../core/transform.ts';
import { encodeShiftJis } from '../encoding.ts';
import { $t } from '../../i18n/index.ts';

export interface DxfWriteOptions {
  /** 文字コード（既定: shift_jis） */
  encoding?: 'shift_jis' | 'utf-8';
  /** 文字スタイルのフォント（既定: MS ゴシック） */
  font?: string;
}

/**
 * R12 で書けないもの（2 つ目以降のレイアウト）の説明。R12 のペーパー空間は 1 つだけなので、最初のレイアウトだけを書く
 */
export function dxfR12LayoutNotes(doc: CadDocument): string[] {
  const out: string[] = [];
  let vt = 0;
  const count = (list: Entity[]): void => {
    for (const e of list) if (e.type === 'text' && e.vertical) vt++;
  };
  count(doc.entities);
  for (const b of doc.blocks.values()) count(b.entities);
  if (vt) out.push($t`縦書きの文字 ${vt} 個は、DXF R12 では縦書きを確実に伝えられないため、1 文字ずつの文字にして保存しました（見た目は同じです）`);
  return [...out, ...r12LayoutNote(doc)];
}

function r12LayoutNote(doc: CadDocument): string[] {
  const rest = doc.layouts.slice(1).filter((L) => doc.entities.some((e) => inSpace(e, L.name)));
  if (!rest.length) return [];
  const n = doc.entities.filter((e) => e.paperSpace && rest.some((L) => inSpace(e, L.name))).length;
  return [$t`DXF R12 にはレイアウトを 1 つしか入れられないため、「${doc.layouts[0].name}」だけを保存しました（${rest.map((L) => L.name).join('、')} の図形 ${n} 個は入っていません）`];
}

/** R12 で書くレイアウト（最初のもの。図形がなければ書かない） */
function r12Layout(doc: CadDocument): { layout: LayoutDef; entities: Entity[] } | null {
  const L = doc.layouts[0];
  if (!L) return null;
  const entities = doc.entities.filter((e) => inSpace(e, L.name));
  return entities.length ? { layout: L, entities } : null;
}

export function writeDxfR12(doc: CadDocument, opts: DxfWriteOptions = {}): Uint8Array {
  const text = new R12Writer(doc, opts).build();
  if (opts.encoding === 'utf-8') return new TextEncoder().encode(text);
  return encodeShiftJis(text, (cp) => (cp <= 0xffff ? `\\U+${cp.toString(16).toUpperCase().padStart(4, '0')}` : '?'));
}

/** 実数を DXF 用の文字列に */
export function fmt(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-12) return '0.0';
  let s = v.toFixed(10).replace(/0+$/, '');
  if (s.endsWith('.')) s += '0';
  return s === '-0.0' ? '0.0' : s;
}

const deg = (rad: number) => (normAngle(rad) * 180) / Math.PI;

class R12Writer {
  private doc: CadDocument;
  private opts: DxfWriteOptions;
  private out: string[] = [];
  private usedLayers = new Set<string>();
  private usedLtypes = new Set<string>();
  /** 書き出し中に作った無名ブロック（ハッチング・変形済み寸法） */
  private pending: { name: string; entities: Entity[] }[] = [];
  private anonNames = new Set<string>();
  private anonSeq = 0;

  constructor(doc: CadDocument, opts: DxfWriteOptions) {
    this.doc = doc;
    this.opts = opts;
    for (const b of doc.blocks.values()) this.anonNames.add(key(b.name));
  }

  build(): string {
    const doc = this.doc;
    // 先に図形とブロックを書き、使われたレイヤー・線種を集めてから表を書く
    const paper = r12Layout(doc);
    const entities = this.section(() => {
      for (const e of doc.entities) if (!e.paperSpace) this.entity(e);
      if (paper) {
        // 用紙全体を表すビューポート（番号 1）を先に書く（AutoCAD の決まり）
        this.overallViewport(paper.layout);
        for (const e of paper.entities) this.entity(e);
      }
    });
    const blocks = this.section(() => {
      for (const b of doc.blocks.values()) {
        // 外部参照は参照先の場所だけを書く（中身・依存のブロックは書かない。開いたときに読み込まれる）
        if (isXrefDependent(doc, b.name)) continue;
        if (b.flags & 4) {
          this.xrefBlock(b);
          continue;
        }
        this.block(b.name, b.base, b.flags, b.entities);
      }
      while (this.pending.length) {
        const p = this.pending.shift()!;
        this.block(p.name, { x: 0, y: 0 }, 1, p.entities);
      }
    });
    const header = this.section(() => this.header());
    const tables = this.section(() => this.tables());
    return [
      ...header,
      ...tables,
      ...this.wrapSection('BLOCKS', blocks),
      ...this.wrapSection('ENTITIES', entities),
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

  private wrapSection(name: string, body: string[]): string[] {
    return ['  0', 'SECTION', '  2', name, ...body, '  0', 'ENDSEC'];
  }

  private g(code: number, value: string | number): void {
    this.out.push(String(code).padStart(3, ' '), typeof value === 'number' ? fmt(value) : value.replace(/[\r\n]+/g, ' '));
  }

  private gi(code: number, value: number): void {
    this.out.push(String(code).padStart(3, ' '), String(Math.round(value)));
  }

  private xy(code: number, p: Vec2): void {
    this.g(code, p.x);
    this.g(code + 10, p.y);
    this.g(code + 20, 0);
  }

  // ---- HEADER / TABLES -------------------------------------------------------

  private header(): void {
    const doc = this.doc;
    const box = entitiesBBox(
      doc.entities.filter((e) => !e.paperSpace),
      doc,
    );
    const ok = boxValid(box);
    this.out.push('  0', 'SECTION', '  2', 'HEADER');
    this.g(9, '$ACADVER');
    this.g(1, 'AC1009');
    if (this.opts.encoding !== 'utf-8') {
      this.g(9, '$DWGCODEPAGE');
      this.g(3, 'ANSI_932');
    }
    this.g(9, '$INSBASE');
    this.xy(10, { x: 0, y: 0 });
    this.g(9, '$EXTMIN');
    this.xy(10, ok ? { x: box.minX, y: box.minY } : { x: 0, y: 0 });
    this.g(9, '$EXTMAX');
    this.xy(10, ok ? { x: box.maxX, y: box.maxY } : { x: 420, y: 297 });
    const L = r12Layout(doc)?.layout;
    if (L) {
      this.g(9, '$PLIMMIN');
      this.g(10, L.paperX);
      this.g(20, L.paperY);
      this.g(9, '$PLIMMAX');
      this.g(10, L.paperX + L.paperW);
      this.g(20, L.paperY + L.paperH);
    }
    this.g(9, '$LTSCALE');
    this.g(40, doc.header.ltScale || 1);
    this.g(9, '$TEXTSTYLE');
    this.g(7, 'STANDARD');
    this.g(9, '$CLAYER');
    this.g(8, doc.currentLayer || '0');
    this.out.push('  0', 'ENDSEC');
  }

  private tables(): void {
    const doc = this.doc;
    this.out.push('  0', 'SECTION', '  2', 'TABLES');

    // 線種
    const ltypes = new Map<string, { name: string; description: string; pattern: number[] }>();
    ltypes.set('CONTINUOUS', { name: 'CONTINUOUS', description: 'Solid line', pattern: [] });
    for (const lt of doc.lineTypes.values()) ltypes.set(key(lt.name), lt);
    for (const l of doc.layers.values()) this.usedLtypes.add(l.lineType);
    for (const name of this.usedLtypes) {
      const u = name.toUpperCase();
      if (u === 'BYLAYER' || u === 'BYBLOCK' || ltypes.has(u)) continue;
      ltypes.set(u, { name, description: '', pattern: [] });
    }
    this.table('LTYPE', ltypes.size, () => {
      for (const lt of ltypes.values()) {
        this.g(0, 'LTYPE');
        this.g(2, lt.name);
        this.gi(70, 0);
        this.g(3, lt.description);
        this.gi(72, 65);
        this.gi(73, lt.pattern.length);
        this.g(40, lt.pattern.reduce((s, v) => s + Math.abs(v), 0));
        for (const v of lt.pattern) this.g(49, v);
      }
    });

    // レイヤー
    const layers = new Map([...doc.layers].filter(([, l]) => !isXrefDependent(doc, l.name)));
    for (const name of this.usedLayers) {
      if (!layers.has(key(name)))
        layers.set(key(name), { name, color: 7, lineType: 'CONTINUOUS', visible: true, frozen: false, locked: false });
    }
    this.table('LAYER', layers.size, () => {
      for (const l of layers.values()) {
        this.g(0, 'LAYER');
        this.g(2, l.name);
        this.gi(70, (l.frozen ? 1 : 0) | (l.locked ? 4 : 0));
        const c = l.trueColor !== undefined ? nearestAci(l.trueColor) : l.color || 7;
        this.gi(62, l.visible ? c : -c);
        this.g(6, l.lineType || 'CONTINUOUS');
      }
    });

    // 拡張データの登録（ビューポートの MVIEW に使う）
    this.table('APPID', 1, () => {
      this.g(0, 'APPID');
      this.g(2, 'ACAD');
      this.gi(70, 0);
    });

    // 文字スタイル
    this.table('STYLE', 1, () => {
      this.g(0, 'STYLE');
      this.g(2, 'STANDARD');
      this.gi(70, 0);
      this.g(40, 0);
      this.g(41, 1);
      this.g(50, 0);
      this.gi(71, 0);
      this.g(42, 2.5);
      this.g(3, this.opts.font ?? 'msgothic.ttc');
      this.g(4, '');
    });

    this.out.push('  0', 'ENDSEC');
  }

  private table(name: string, count: number, body: () => void): void {
    this.g(0, 'TABLE');
    this.g(2, name);
    this.gi(70, count);
    body();
    this.g(0, 'ENDTAB');
  }

  // ---- ビューポート（R12 は表示の情報を拡張データ MVIEW に書く） --------------------

  private vpSeq = 2;

  private overallViewport(L: LayoutDef): void {
    const c = { x: L.paperX + L.paperW / 2, y: L.paperY + L.paperH / 2 };
    const v: ViewportEntity = {
      id: 0,
      layer: '0',
      color: 256,
      lineType: 'BYLAYER',
      lineTypeScale: 1,
      paperSpace: true,
      type: 'viewport',
      c,
      w: L.paperW * 1.1,
      h: L.paperH * 1.1,
      viewCenter: c,
      viewHeight: L.paperH * 1.1,
      twist: 0,
      on: true,
    };
    this.viewport(v, 1);
  }

  private viewport(v: ViewportEntity, id: number): void {
    this.common('VIEWPORT', v);
    if (!v.paperSpace) this.gi(67, 1);
    this.xy(10, v.c);
    this.g(40, v.w);
    this.g(41, v.h);
    this.gi(68, v.on ? id : 0);
    this.gi(69, id);
    this.g(1001, 'ACAD');
    this.g(1000, 'MVIEW');
    this.g(1002, '{');
    this.gi(1070, 16);
    this.xy(1010, { x: 0, y: 0 });
    this.g(1010, 0);
    this.g(1020, 0);
    this.g(1030, 1);
    this.g(1040, deg(v.twist || 0));
    this.g(1040, v.viewHeight);
    this.g(1040, v.viewCenter.x);
    this.g(1040, v.viewCenter.y);
    this.g(1040, 50);
    this.g(1040, 0);
    this.g(1040, 0);
    this.gi(1070, v.locked ? 16384 : 0);
    this.gi(1070, 1000);
    this.gi(1070, 1);
    this.gi(1070, 3);
    this.gi(1070, 0);
    this.gi(1070, 0);
    this.gi(1070, 0);
    this.gi(1070, 0);
    this.g(1040, 0);
    this.g(1040, 0);
    this.g(1040, 0);
    this.g(1040, 10);
    this.g(1040, 10);
    this.g(1040, 10);
    this.g(1040, 10);
    this.gi(1070, 0);
    this.g(1002, '{');
    for (const n of v.frozenLayers ?? []) this.g(1003, n);
    this.g(1002, '}');
    this.g(1002, '}');
  }

  // ---- BLOCKS ----------------------------------------------------------------

  private block(name: string, base: Vec2, flags: number, entities: Entity[]): void {
    this.g(0, 'BLOCK');
    this.g(8, '0');
    this.g(2, name);
    this.gi(70, (name.startsWith('*') ? 1 : 0) | (flags & 2));
    this.xy(10, base);
    this.g(3, name);
    for (const e of entities) this.entity(e);
    this.g(0, 'ENDBLK');
    this.g(8, '0');
  }

  private xrefBlock(b: BlockDef): void {
    this.g(0, 'BLOCK');
    this.g(8, '0');
    this.g(2, b.name);
    this.gi(70, b.flags & (4 | 8));
    this.xy(10, b.base);
    this.g(3, b.name);
    this.g(1, b.xref?.path ?? '');
    this.g(0, 'ENDBLK');
    this.g(8, '0');
  }

  private newAnonBlock(prefix: string, entities: Entity[]): string {
    let name: string;
    do name = `*${prefix}${++this.anonSeq}`;
    while (this.anonNames.has(key(name)));
    this.anonNames.add(key(name));
    this.pending.push({ name, entities });
    return name;
  }

  // ---- ENTITIES --------------------------------------------------------------

  private common(type: string, e: EntityBase): void {
    this.g(0, type);
    this.g(8, e.layer || '0');
    this.usedLayers.add(e.layer || '0');
    if (e.lineType && e.lineType !== 'BYLAYER') {
      this.g(6, e.lineType);
      this.usedLtypes.add(e.lineType);
    }
    const color = e.trueColor !== undefined ? nearestAci(e.trueColor) : e.color;
    if (color !== 256) this.gi(62, color);
    if (e.paperSpace) this.gi(67, 1);
  }

  private polyline(e: EntityBase, pts: { x: number; y: number; bulge?: number }[], closed: boolean, width = 0): void {
    if (pts.length < 2) return;
    this.common('POLYLINE', e);
    this.gi(66, 1);
    this.xy(10, { x: 0, y: 0 });
    this.gi(70, closed ? 1 : 0);
    if (width > 0) {
      this.g(40, width);
      this.g(41, width);
    }
    for (const p of pts) {
      this.g(0, 'VERTEX');
      this.g(8, e.layer || '0');
      this.xy(10, p);
      if (p.bulge) this.g(42, p.bulge);
    }
    this.g(0, 'SEQEND');
    this.g(8, e.layer || '0');
  }

  private text(t: TextEntity, type = 'TEXT'): void {
    this.common(type, t);
    this.xy(10, t.p);
    this.g(40, t.height);
    this.g(1, t.value);
    if (type === 'ATTRIB') {
      this.g(2, t.tag || 'TAG');
      this.gi(70, t.invisible ? 1 : 0);
    } else if (type === 'ATTDEF') {
      this.g(3, t.attdef?.prompt ?? '');
      this.g(2, t.tag || 'TAG');
      this.gi(70, t.attdef?.flags ?? 0);
    }
    if (t.rotation) this.g(50, deg(t.rotation));
    if (t.widthFactor !== 1) this.g(41, t.widthFactor);
    if (t.oblique) this.g(51, deg(t.oblique));
    this.g(7, 'STANDARD');
    if (t.hAlign) this.gi(72, t.hAlign);
    if ((t.hAlign || t.vAlign) && t.p2) this.xy(11, t.p2);
    if (t.vAlign) this.gi(type === 'TEXT' ? 73 : 74, t.vAlign);
  }

  private entity(e: Entity): void {
    switch (e.type) {
      case 'line':
        this.common('LINE', e);
        this.xy(10, e.p1);
        this.xy(11, e.p2);
        break;
      case 'circle':
        this.common('CIRCLE', e);
        this.xy(10, e.c);
        this.g(40, e.r);
        break;
      case 'arc':
        this.common('ARC', e);
        this.xy(10, e.c);
        this.g(40, e.r);
        this.g(50, deg(e.a0));
        this.g(51, deg(e.a1));
        break;
      case 'polyline':
        this.polyline(e, e.vertices, e.closed, e.width);
        break;
      case 'ellipse': {
        const full = ellipseSweep(e) >= TAU - 1e-9;
        const pts = ellipsePoints(e, 128);
        if (full) pts.pop();
        this.polyline(e, pts, full);
        break;
      }
      case 'spline':
        this.polyline(e, splinePoints(e), e.closed);
        break;
      case 'text':
        if (e.attdef) this.text(e, 'ATTDEF');
        else if (e.vertical) {
          // 縦書き: R12 では TrueType の縦書きを確実に伝えられないので、1 文字ずつの文字にする（どの CAD でも縦に見える）
          for (const g of glyphRuns(e)) {
            this.text({
              ...e,
              vertical: undefined,
              p: g.p,
              p2: g.p,
              height: g.h,
              rotation: g.rot,
              value: toTextSpecials(g.value),
              widthFactor: g.wf,
              hAlign: 1,
              vAlign: 2,
              style: 'STANDARD',
            });
          }
        } else this.text(e);
        break;
      case 'mtext':
        for (const run of textRuns(e)) {
          const align = run.align === 'left' ? 0 : run.align === 'center' ? 1 : 2;
          this.text({
            ...e,
            type: 'text',
            p: run.p,
            p2: run.p,
            height: run.h,
            rotation: run.rot,
            value: toTextSpecials(run.value),
            widthFactor: 1,
            oblique: 0,
            hAlign: align,
            vAlign: 3,
            style: 'STANDARD',
          });
        }
        break;
      case 'point':
        this.common('POINT', e);
        this.xy(10, e.p);
        break;
      case 'solid':
        this.common('SOLID', e);
        this.xy(10, e.pts[0]);
        this.xy(11, e.pts[1]);
        this.xy(12, e.pts[2]);
        this.xy(13, e.pts[3] ?? e.pts[2]);
        break;
      case 'insert': {
        if (!this.doc.getBlock(e.block)) break;
        this.common('INSERT', e);
        if (e.attribs.length) this.gi(66, 1);
        this.g(2, e.block);
        this.xy(10, e.p);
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
          for (const a of e.attribs) this.text(a, 'ATTRIB');
          this.g(0, 'SEQEND');
          this.g(8, e.layer || '0');
        }
        break;
      }
      case 'dimension': {
        const blk = this.doc.getBlock(e.block);
        if (!blk) break;
        let name = blk.name;
        if (e.blockTransform) {
          const m = e.blockTransform;
          name = this.newAnonBlock('D', blk.entities.map((be) => transformEntity(be, m)));
        }
        this.common('DIMENSION', e);
        this.g(2, name);
        this.xy(10, e.defPoint);
        this.xy(11, e.textPoint);
        this.gi(70, e.dimType);
        if (e.text) this.g(1, e.text);
        this.xy(13, e.p13);
        this.xy(14, e.p14);
        if (e.p15.x || e.p15.y) this.xy(15, e.p15);
        if (e.angle) this.g(50, deg(e.angle));
        break;
      }
      case 'viewport':
        this.viewport(e, this.vpSeq++);
        break;
      case 'hatch': {
        // ハッチングは「線（またはソリッド）をまとめた無名ブロック」として出力
        const inner = { id: 0, layer: '0', color: BYBLOCK, lineType: 'BYBLOCK', lineTypeScale: 1 };
        const parts: Entity[] = [];
        if (e.solid) {
          for (const loop of e.loops) {
            for (const [a, b, c] of triangulate(loop)) parts.push({ ...inner, id: newId(), type: 'solid', pts: [a, b, c, c] });
          }
        } else {
          for (const [a, b] of hatchSegments(e.loops, e.patternLines) ?? []) {
            parts.push({ ...inner, id: newId(), type: 'line', p1: a, p2: b });
          }
        }
        if (!parts.length) break;
        const name = this.newAnonBlock('X', parts);
        this.common('INSERT', e);
        this.g(2, name);
        this.xy(10, { x: 0, y: 0 });
        break;
      }
    }
  }
}
