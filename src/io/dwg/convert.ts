/**
 * DWG 読み込み（変換部分）。
 *
 * DWG の解読そのものは LibreDWG（WebAssembly 版 @mlightcad/libredwg-web）が行い、
 * ここでは、その結果（DwgDatabase）をこのアプリ共通の図形データ（CadDocument）に変換する。
 *
 * - 角度はラジアンのまま受け取れる（DXF と違い「度」ではない）
 * - 押し出し方向が (0,0,-1) の図形（鏡像コピーでよく発生）は、DXF と同じく X を反転して直す
 * - 文字列は LibreDWG が図面のコードページ（日本語なら Shift_JIS）に合わせて変換済み。
 *   \U+XXXX などの書き方が残っていることがあるので、DXF と同じ方法で元の文字に戻す
 */
import type {
  Dwg3dFaceEntity,
  DwgArcEntity,
  DwgAttdefEntity,
  DwgAttribEntity,
  DwgBlockRecordTableEntry,
  DwgCircleEntity,
  DwgDatabase,
  DwgDimensionEntity,
  DwgEllipseEntity,
  DwgEntity,
  DwgGradientHatchEntity,
  DwgHatchEntity,
  DwgInsertEntity,
  DwgLeaderEntity,
  DwgLineEntity,
  DwgLWPolylineEntity,
  DwgMLineEntity,
  DwgMTextEntity,
  DwgMultiLeaderEntity,
  DwgPointEntity,
  DwgPolyline2dEntity,
  DwgPolyline3dEntity,
  DwgSolidEntity,
  DwgSplineEntity,
  DwgTableEntity,
  DwgTextBase,
  DwgViewportEntity,
} from '@mlightcad/libredwg-web';
import { paperNameOf, type LayoutDef } from '../../core/layout.ts';
import { nearestAci } from '../../core/aci.ts';
import { CadDocument, key } from '../../core/document.ts';
import { markVerticalTexts, verticalOfStyle } from '../../core/textstyle.ts';
import type { VerticalKind } from '../../core/entities.ts';
import {
  LINEWEIGHTS,
  newId,
  type Entity,
  type EntityBase,
  type HatchEntity,
  type InsertEntity,
  type PolyVertex,
  type PolylineEntity,
  type TextEntity,
  type ViewportEntity,
} from '../../core/entities.ts';
import type { Vec2 } from '../../core/geometry.ts';
import { LoopBuilder } from '../boundary.ts';
import { decodeDxfString, VERSION_NAMES, type ImportReport } from '../dxf/reader.ts';
import { $t } from '../../i18n/index.ts';

export interface DwgSourceInfo {
  fileName: string;
  /** AC1015 などの版 */
  acadVer: string;
  /** ANSI_932 などのコードページ名（分かる場合） */
  codePage: string;
  /** 文字コードの表示用の名前 */
  encoding: string;
  /** LibreDWG が報告した警告など */
  warnings?: string[];
  /** ライブラリの変換機能が捨ててしまう図形を、別に拾い出したもの（弧長寸法など） */
  extraEntities?: ExtraEntity[];
  /** 印刷スタイル（STB 用。ライブラリの変換機能が読まないので、別に読み出したもの） */
  plotStyles?: DwgPlotStyles;
  /** 外部参照のブロック名 → 参照先の場所（ライブラリの変換機能が読まないので、別に読み出したもの） */
  xrefPaths?: Map<string, string>;
}

export interface DwgPlotStyles {
  /** 名前の印刷スタイル（STB）を使う図面か（$PSTYLEMODE = 0） */
  named: boolean;
  /** 図形のハンドル → 印刷スタイル名（'BYBLOCK' を含む。ByLayer の図形は入れない） */
  entities: Map<string, string>;
  /** レイヤーのハンドル → 印刷スタイル名 */
  layers: Map<string, string>;
}

export interface ExtraEntity {
  /** 所属するブロック定義（モデル空間を含む）のハンドル */
  owner: string;
  entity: DwgEntity;
}

interface XY {
  x: number;
  y: number;
}

/** 表示しない（または他の図形の一部として読む）図形 */
const IGNORED = new Set(['ATTRIB', 'SEQEND', 'VERTEX', 'VERTEX_2D', 'VERTEX_3D', 'ENDBLK']);

const xy = (p: XY | undefined | null): Vec2 => ({ x: p?.x ?? 0, y: p?.y ?? 0 });
const str = (s: string | undefined | null): string => decodeDxfString(s ?? '');
const isModel = (name: string) => /^\*model_space$/i.test(name);
const isPaper = (name: string) => /^\*paper_space$/i.test(name);
/** 2つ目以降のレイアウト（*Paper_Space0 など） */
const isOtherLayout = (name: string) => /^\*paper_space\d+$/i.test(name);

export function convertDwgDatabase(db: DwgDatabase, info: DwgSourceInfo): { doc: CadDocument; report: ImportReport } {
  const c = new DwgConverter(db, info);
  c.run();
  return { doc: c.doc, report: c.report };
}

class DwgConverter {
  doc = new CadDocument(false);
  report: ImportReport;
  private db: DwgDatabase;
  private info: DwgSourceInfo;
  /** ブロック定義のハンドル → 名前（表 ACAD_TABLE が使う） */
  private blockNames = new Map<string, string>();
  /** レイヤーのハンドル → 名前（ビューポートだけで非表示のレイヤー） */
  private layerHandles = new Map<string, string>();
  /** ビューポートの番号と、元のハンドル */
  private vpInfo = new Map<ViewportEntity, { id: number; handle: string }>();

  constructor(db: DwgDatabase, info: DwgSourceInfo) {
    this.db = db;
    this.info = info;
    this.doc.fileName = info.fileName;
    const h = this.doc.header;
    h.acadVer = info.acadVer;
    h.codePage = info.codePage;
    h.ltScale = db.header?.LTSCALE || 1;
    h.insUnits = db.header?.INSUNITS ?? 0;
    if (info.plotStyles) h.namedPlotStyles = info.plotStyles.named;
    const lwd = db.header?.LWDISPLAY;
    if (typeof lwd === 'number') h.lwDisplay = lwd !== 0;
    this.report = {
      format: 'DWG',
      version: `${info.acadVer} (${VERSION_NAMES[info.acadVer] ?? $t`不明`})`,
      encoding: info.encoding,
      counts: {},
      unsupported: {},
      warnings: [...(info.warnings ?? [])],
    };
  }

  run(): void {
    this.layers();
    this.lineTypes();
    const records: DwgBlockRecordTableEntry[] = this.db.tables?.BLOCK_RECORD?.entries ?? [];
    for (const br of records) this.blockNames.set(br.handle, br.name);
    // 所属先が分からない図形は、ライブラリと同じくモデル空間に入れる
    const modelHandle = records.find((br) => isModel(br.name || ''))?.handle ?? '';
    const extras = new Map<string, DwgEntity[]>();
    for (const x of this.info.extraEntities ?? []) {
      const owner = this.blockNames.has(x.owner) ? x.owner : modelHandle;
      const list = extras.get(owner) ?? [];
      list.push(x.entity);
      extras.set(owner, list);
    }
    for (const br of records) {
      const name = br.name || '';
      const ents = [...(br.entities ?? []), ...(extras.get(br.handle) ?? [])];
      if (isModel(name)) this.doc.entities.push(...this.list(ents, false));
      else if (isPaper(name) || isOtherLayout(name)) {
        const L = this.layoutFor(br.handle, name);
        for (const e of this.list(ents, true)) this.doc.entities.push(Object.assign(e, { layout: L }));
      } else if (!name) continue;
      else {
        const flags = (br.flags ?? 0) & 0x0f; // 1=無名 2=属性あり 4=外部参照 8=オーバーレイ
        this.doc.blocks.set(key(name), {
          name,
          base: xy(br.basePoint),
          flags,
          entities: flags & 4 ? [] : this.list(ents, false),
          ...(flags & 4 ? { xref: { path: this.info.xrefPaths?.get(key(name)) ?? '', overlay: (flags & 8) !== 0, status: 'pending' as const } } : {}),
        });
      }
    }
    this.markVertical();
    this.finishLayouts();
    this.finish();
  }

  /** 縦書きの文字スタイル（@ 付きの書体・縦書きのフラグ）の文字に印を付ける */
  private markVertical(): void {
    const styles = new Map<string, VerticalKind>();
    for (const s of (this.db.tables?.STYLE?.entries ?? []) as { name?: string; standardFlag?: number; font?: string; bigFont?: string; extendedFont?: string }[]) {
      const v = verticalOfStyle(s.standardFlag ?? 0, s.font, s.bigFont, s.extendedFont);
      if (s.name && v) styles.set(key(s.name), v);
    }
    markVerticalTexts(this.doc, styles);
  }

  // ---- レイアウト ----------------------------------------------------------

  private layoutDefs = new Map<string, LayoutDef & { tab: number; viewportId: string }>();

  /** ブロックの記録（*Paper_Space…）のハンドルから、そのレイアウトの名前を決める（なければ作る） */
  private layoutFor(handle: string, recName: string): string {
    const got = this.layoutDefs.get(handle);
    if (got) return got.name;
    const lo = (this.db.objects?.LAYOUT ?? []).find((l) => l.paperSpaceTableId === handle);
    const name = str(lo?.layoutName) || (isPaper(recName) ? $t`レイアウト1` : $t`レイアウト${this.layoutDefs.size + 1}`);
    let W = (lo?.maxLimit?.x ?? 0) - (lo?.minLimit?.x ?? 0);
    let H = (lo?.maxLimit?.y ?? 0) - (lo?.minLimit?.y ?? 0);
    let x = lo?.minLimit?.x ?? 0;
    let y = lo?.minLimit?.y ?? 0;
    if (!(W > 1 && H > 1 && W < 1e5 && H < 1e5)) {
      W = 420;
      H = 297;
      x = 0;
      y = 0;
    }
    const def = { name, paperW: W, paperH: H, paperX: x, paperY: y, paperName: paperNameOf(W, H), tab: lo?.tabOrder ?? 99, viewportId: lo?.viewportId ?? '' };
    this.layoutDefs.set(handle, def);
    return name;
  }

  private viewport(e: DwgViewportEntity, b: EntityBase): ViewportEntity | null {
    const w = e.width;
    const h = e.height;
    if (!(w > 0 && h > 0)) return null;
    const flags = e.statusBitFlags ?? 0;
    const t = e.targetPoint;
    const v: ViewportEntity = {
      ...b,
      paperSpace: true,
      type: 'viewport',
      c: xy(e.viewportCenter),
      w,
      h,
      viewCenter: { x: (e.displayCenter?.x ?? 0) + (t?.x ?? 0), y: (e.displayCenter?.y ?? 0) + (t?.y ?? 0) },
      viewHeight: e.viewHeight > 0 ? e.viewHeight : h,
      twist: e.viewTwistAngle || 0,
      on: e.status !== 0 && !(flags & 131072),
    };
    if (flags & 16384) v.locked = true;
    const frozen = (e.frozenLayerIds ?? []).map((id) => this.layerHandles.get(id)).filter((n): n is string => !!n);
    if (frozen.length) v.frozenLayers = frozen;
    this.vpInfo.set(v, { id: e.viewportId ?? 0, handle: e.handle ?? '' });
    return v;
  }

  private finishLayouts(): void {
    const doc = this.doc;
    // ペーパー空間の図形がなくても、図面にあるレイアウトは並べる
    for (const lo of this.db.objects?.LAYOUT ?? []) {
      const rec = this.blockNames.get(lo.paperSpaceTableId) ?? '';
      if (isPaper(rec) || isOtherLayout(rec)) this.layoutFor(lo.paperSpaceTableId, rec);
    }
    const defs = [...this.layoutDefs.values()].sort((a, b) => a.tab - b.tab);
    doc.layouts = defs.map(({ name, paperW, paperH, paperX, paperY, paperName }) => ({ name, paperW, paperH, paperX, paperY, paperName }));
    // 用紙全体を表すビューポートは除く
    const drop = new Set<Entity>();
    for (const L of defs) {
      const vps = doc.entities.filter((e): e is ViewportEntity => e.type === 'viewport' && e.layout === L.name);
      vps.forEach((v, i) => {
        const info = this.vpInfo.get(v);
        const big = v.w * v.h >= 0.8 * L.paperW * L.paperH;
        if (info?.id === 1 || (L.viewportId && info?.handle === L.viewportId) || (i === 0 && big)) drop.add(v);
      });
    }
    if (drop.size) doc.entities = doc.entities.filter((e) => !drop.has(e));
  }

  // ---- 表（レイヤー・線種） ---------------------------------------------------

  private layers(): void {
    for (const l of this.db.tables?.LAYER?.entries ?? []) {
      const name = str(l.name) || '0';
      if (l.handle) this.layerHandles.set(l.handle, name);
      let color = Math.abs(l.colorIndex ?? 7) || 7;
      let trueColor: number | undefined;
      if (color === 256) {
        // RGB 指定のレイヤー（0xFFFFFF は「色が読めなかった」場合の既定値なので白＝7番として扱う）
        const rgb = (l.color ?? 0xffffff) & 0xffffff;
        if (rgb === 0xffffff) color = 7;
        else {
          trueColor = rgb;
          color = nearestAci(rgb);
        }
      }
      this.doc.layers.set(key(name), {
        name,
        color,
        trueColor,
        lineType: str(l.lineType) || 'CONTINUOUS',
        visible: !l.off && (l.colorIndex ?? 7) >= 0,
        frozen: !!l.frozen,
        locked: !!l.locked,
        plotStyle: this.info.plotStyles?.layers.get(l.handle),
        lineWeight: dwgLineweight(l.lineweight) ?? undefined,
      });
    }
  }

  private lineTypes(): void {
    for (const lt of this.db.tables?.LTYPE?.entries ?? []) {
      const name = str(lt.name);
      const u = name.toUpperCase();
      if (!name || u === 'BYLAYER' || u === 'BYBLOCK') continue;
      const pattern = (lt.pattern ?? []).map((p) => p.elementLength || 0);
      this.doc.lineTypes.set(key(name), { name, description: str(lt.description), pattern });
    }
  }

  // ---- 図形 ----------------------------------------------------------------

  private list(src: DwgEntity[] | undefined, paper: boolean): Entity[] {
    const out: Entity[] = [];
    for (const e of src ?? []) {
      if (!e || IGNORED.has(e.type)) continue;
      if (e.isVisible === false) continue;
      let r: Entity | Entity[] | null;
      try {
        r = e.type === 'VIEWPORT' ? this.viewport(e as DwgViewportEntity, this.base(e, paper)) : this.convert(e, paper);
      } catch {
        r = null;
      }
      if (r === null || (Array.isArray(r) && r.length === 0)) {
        this.report.unsupported[e.type] = (this.report.unsupported[e.type] ?? 0) + 1;
        continue;
      }
      this.report.counts[e.type] = (this.report.counts[e.type] ?? 0) + 1;
      if (Array.isArray(r)) out.push(...r);
      else out.push(r);
    }
    return out;
  }

  private base(e: DwgEntity, paper: boolean): EntityBase {
    let lt = str(e.lineType).trim();
    const u = lt.toUpperCase();
    if (!lt || u === 'BYLAYER') lt = 'BYLAYER';
    else if (u === 'BYBLOCK') lt = 'BYBLOCK';
    let color = e.colorIndex ?? 256;
    if (!(color >= 0 && color <= 256)) color = 256;
    const b: EntityBase = {
      id: newId(),
      layer: str(e.layer) || '0',
      color,
      lineType: lt,
      lineTypeScale: e.lineTypeScale || 1,
    };
    if (typeof e.color === 'number') b.trueColor = e.color & 0xffffff;
    if (paper) b.paperSpace = true;
    const lw = dwgLineweight((e as { lineweight?: number }).lineweight);
    if (lw !== null && lw !== -1) b.lineWeight = lw;
    const ps = e.handle ? this.info.plotStyles?.entities.get(e.handle) : undefined;
    if (ps) b.plotStyle = ps;
    return b;
  }

  /** 押し出し方向が -Z か */
  private flipped(e: { extrusionDirection?: { z: number } | null }): boolean {
    return (e.extrusionDirection?.z ?? 1) < 0;
  }

  private convert(e: DwgEntity, paper: boolean): Entity | Entity[] | null {
    const b = this.base(e, paper);
    const flip = this.flipped(e as { extrusionDirection?: { z: number } });
    const fx = (p: XY | undefined): Vec2 => {
      const q = xy(p);
      return flip ? { x: -q.x, y: q.y } : q;
    };
    switch (e.type) {
      case 'LINE': {
        const x = e as DwgLineEntity;
        return { ...b, type: 'line', p1: xy(x.startPoint), p2: xy(x.endPoint) };
      }
      case 'POINT':
        return { ...b, type: 'point', p: xy((e as DwgPointEntity).position) };
      case 'CIRCLE': {
        const x = e as DwgCircleEntity;
        return { ...b, type: 'circle', c: fx(x.center), r: x.radius };
      }
      case 'ARC': {
        const x = e as DwgArcEntity;
        let a0 = x.startAngle;
        let a1 = x.endAngle;
        if (flip) [a0, a1] = [Math.PI - a1, Math.PI - a0];
        return { ...b, type: 'arc', c: fx(x.center), r: x.radius, a0, a1 };
      }
      case 'LWPOLYLINE': {
        const x = e as DwgLWPolylineEntity;
        const vs: PolyVertex[] = (x.vertices ?? []).map((v) => ({
          x: flip ? -v.x : v.x,
          y: v.y,
          bulge: (flip ? -1 : 1) * (v.bulge || 0),
        }));
        // DWG の LWPOLYLINE の flag は DXF と番号が違う（512 = 閉じている）
        const closed = ((x.flag ?? 0) & 512) !== 0;
        const width = x.constantWidth || uniformWidth(x.vertices ?? []);
        return { ...b, type: 'polyline', vertices: vs, closed, width };
      }
      case 'POLYLINE2D': {
        const x = e as DwgPolyline2dEntity;
        if ((x.flag ?? 0) & (16 | 64)) return null; // 3Dメッシュ・ポリフェイスメッシュは未対応
        const vs: PolyVertex[] = [];
        for (const v of x.vertices ?? []) {
          if ((v.flag ?? 0) & 16) continue; // スプラインのフレーム制御点
          vs.push({ x: flip ? -v.x : v.x, y: v.y, bulge: (flip ? -1 : 1) * (v.bulge || 0) });
        }
        const width = x.startWidth || uniformWidth(x.vertices ?? []);
        return { ...b, type: 'polyline', vertices: vs, closed: ((x.flag ?? 0) & 1) !== 0, width };
      }
      case 'POLYLINE3D': {
        const x = e as DwgPolyline3dEntity;
        const vs: PolyVertex[] = (x.vertices ?? [])
          .filter((v) => !((v.flag ?? 0) & 16))
          .map((v) => ({ x: v.x, y: v.y, bulge: 0 }));
        return { ...b, type: 'polyline', vertices: vs, closed: ((x.flag ?? 0) & 1) !== 0, width: 0 };
      }
      case 'TEXT':
        return this.text(e as unknown as DwgTextBase, b, flip);
      case 'ATTDEF': {
        // 属性定義: text.text = 既定値、tag = タグ、prompt = プロンプト、flags = モード
        const x = e as DwgAttdefEntity;
        if (!x.text) return null;
        const t = this.text(x.text, b, flip, x as unknown as DwgAttribEntity);
        delete t.invisible;
        t.attdef = { prompt: str(x.prompt), flags: x.flags ?? 0 };
        return t;
      }
      case 'MTEXT': {
        const x = e as DwgMTextEntity;
        const d = x.direction;
        const rotation = d && (d.x !== 0 || d.y !== 0) ? Math.atan2(d.y, d.x) : x.rotation || 0;
        return {
          ...b,
          type: 'mtext',
          p: fx(x.insertionPoint),
          height: x.textHeight || 2.5,
          rotation,
          width: x.rectWidth || 0,
          value: str(x.text),
          attachment: x.attachmentPoint || 1,
          lineSpacing: x.lineSpacing || 1,
          style: str(x.styleName) || 'STANDARD',
        };
      }
      case 'ELLIPSE': {
        const x = e as DwgEllipseEntity;
        let t0 = x.startAngle ?? 0;
        let t1 = x.endAngle ?? Math.PI * 2;
        if (flip) [t0, t1] = [-t1, -t0];
        return { ...b, type: 'ellipse', c: xy(x.center), major: xy(x.majorAxisEndPoint), ratio: x.axisRatio || 1, t0, t1 };
      }
      case 'SPLINE': {
        const x = e as DwgSplineEntity;
        return {
          ...b,
          type: 'spline',
          degree: x.degree || 3,
          controlPoints: (x.controlPoints ?? []).map(xy),
          knots: x.knots ?? [],
          weights: x.weights ?? [],
          fitPoints: (x.fitPoints ?? []).map(xy),
          closed: false,
        };
      }
      case 'SOLID':
      case 'TRACE': {
        const x = e as DwgSolidEntity;
        const pts = [x.corner1, x.corner2, x.corner3, x.corner4 ?? x.corner3].map(fx);
        return { ...b, type: 'solid', pts };
      }
      case '3DFACE': {
        const x = e as Dwg3dFaceEntity;
        const pts = [x.corner1, x.corner2, x.corner3, x.corner4 ?? x.corner3].map(xy);
        return { ...b, type: 'polyline', vertices: pts.map((p) => ({ ...p, bulge: 0 })), closed: true, width: 0 };
      }
      case 'LEADER': {
        const x = e as DwgLeaderEntity;
        const vs = (x.vertices ?? []).map((p) => ({ ...xy(p), bulge: 0 }));
        return vs.length >= 2 ? { ...b, type: 'polyline', vertices: vs, closed: false, width: 0 } : null;
      }
      case 'INSERT':
        return this.insert(e as DwgInsertEntity, b, flip, paper);
      case 'DIMENSION': {
        const x = e as DwgDimensionEntity;
        const p15 = 'centerPoint' in x ? x.centerPoint : 'arcPoint' in x ? x.arcPoint : undefined;
        return {
          ...b,
          type: 'dimension',
          block: str(x.name),
          dimType: x.dimensionType ?? 0,
          defPoint: xy(x.definitionPoint),
          textPoint: fx(x.textPoint),
          p13: xy('subDefinitionPoint1' in x ? x.subDefinitionPoint1 : undefined),
          p14: xy('subDefinitionPoint2' in x ? x.subDefinitionPoint2 : undefined),
          p15: xy(p15),
          angle: ('rotationAngle' in x ? x.rotationAngle : 0) ?? 0,
          text: str(x.text),
          measurement: x.measurement ?? 0,
          style: str(x.styleName) || 'STANDARD',
        };
      }
      case 'HATCH':
        return this.hatch(e as DwgHatchEntity, b, flip);
      case 'ACAD_TABLE':
        return this.table(e as DwgTableEntity, b);
      case 'MULTILEADER':
        return this.multiLeader(e as DwgMultiLeaderEntity, b);
      case 'MLINE':
        return this.mline(e as DwgMLineEntity, b);
      default:
        return null;
    }
  }

  private text(t: DwgTextBase, b: EntityBase, flip: boolean, attrib?: DwgAttribEntity): TextEntity {
    const fx = (p: XY | undefined): Vec2 => {
      const q = xy(p);
      return flip ? { x: -q.x, y: q.y } : q;
    };
    const te: TextEntity = {
      ...b,
      type: 'text',
      p: fx(t.startPoint),
      height: t.textHeight || 2.5,
      rotation: t.rotation || 0,
      value: str(t.text),
      widthFactor: t.xScale || 1,
      oblique: t.obliqueAngle || 0,
      hAlign: t.halign || 0,
      vAlign: t.valign || 0,
      style: str(t.styleName) || 'STANDARD',
    };
    // 左揃え・ベースライン以外では、2つ目の点（位置合わせ点）が基準になる
    if (te.hAlign !== 0 || te.vAlign !== 0) te.p2 = fx(t.endPoint);
    if (attrib) {
      te.tag = str(attrib.tag);
      if ((attrib.flags ?? 0) & 1) te.invisible = true;
    }
    return te;
  }

  private insert(x: DwgInsertEntity, b: EntityBase, flip: boolean, paper: boolean): InsertEntity {
    const p = xy(x.insertionPoint);
    const ins: InsertEntity = {
      ...b,
      type: 'insert',
      block: str(x.name),
      p: flip ? { x: -p.x, y: p.y } : p,
      sx: x.xScale || 1,
      sy: x.yScale || 1,
      rotation: x.rotation || 0,
      cols: Math.max(1, x.columnCount || 1),
      rows: Math.max(1, x.rowCount || 1),
      colSpacing: x.columnSpacing || 0,
      rowSpacing: x.rowSpacing || 0,
      attribs: [],
    };
    if (flip) {
      ins.rotation = -ins.rotation;
      ins.sx = -ins.sx;
      ins.colSpacing = -ins.colSpacing;
    }
    for (const a of x.attribs ?? []) {
      if (!a?.text || a.isVisible === false) continue;
      ins.attribs.push(this.text(a.text, this.base(a, paper), this.flipped(a.text), a));
    }
    return ins;
  }

  private hatch(x: DwgHatchEntity, b: EntityBase, flip: boolean): HatchEntity {
    const h: HatchEntity = {
      ...b,
      type: 'hatch',
      pattern: str(x.patternName),
      solid: x.solidFill === 1,
      loops: [],
      patternLines: [],
      patternAngle: x.patternAngle || 0,
      patternScale: x.patternScale || 1,
    };
    for (const path of x.boundaryPaths ?? []) {
      const lb = new LoopBuilder();
      if ('vertices' in path) {
        lb.polyline((path.vertices ?? []).map((v) => ({ x: v.x, y: v.y, bulge: v.bulge || 0 })));
      } else {
        for (const ed of path.edges ?? []) {
          const ccw = !('isCCW' in ed) || ed.isCCW === undefined ? true : !!ed.isCCW;
          if (ed.type === 1 && 'start' in ed) {
            lb.push(xy(ed.start));
            lb.push(xy(ed.end));
          } else if (ed.type === 2 && 'radius' in ed) {
            lb.arc(xy(ed.center), ed.radius, ed.startAngle, ed.endAngle, ccw);
          } else if (ed.type === 3 && 'lengthOfMinorAxis' in ed) {
            lb.ellipse(xy(ed.center), xy(ed.end), ed.lengthOfMinorAxis || 1, ed.startAngle, ed.endAngle, ccw);
          } else if (ed.type === 4 && 'knots' in ed) {
            const cps = (ed.controlPoints ?? []) as (XY & { weight?: number; w?: number })[];
            const weights = cps.map((q) => q.weight ?? q.w ?? 1);
            lb.spline(ed.degree || 3, ed.knots ?? [], cps.map(xy), weights, (ed.fitDatum ?? []).map(xy));
          }
        }
      }
      const loop = lb.finish();
      if (loop) h.loops.push(loop);
    }
    for (const dl of x.definitionLines ?? []) {
      h.patternLines.push({ angle: dl.angle || 0, base: xy(dl.base), offset: xy(dl.offset), dashes: dl.dashLengths ?? [] });
    }
    // グラデーションは、1色目で塗りつぶす（近似）
    const g = x as DwgGradientHatchEntity;
    if (g.gradientFlag === 1) {
      h.solid = true;
      const rgb = g.gradientColors?.[0]?.rgb;
      if (typeof rgb === 'number') h.trueColor = rgb & 0xffffff;
    }
    if (flip) {
      h.loops = h.loops.map((l) => l.map((q) => ({ x: -q.x, y: q.y })));
      h.patternLines = h.patternLines.map((pl) => ({
        angle: Math.PI - pl.angle,
        base: { x: -pl.base.x, y: pl.base.y },
        offset: { x: -pl.offset.x, y: pl.offset.y },
        dashes: pl.dashes,
      }));
    }
    if (!h.solid && h.patternLines.length === 0 && /^SOLID$/i.test(h.pattern)) h.solid = true;
    return h;
  }

  /** 表（ACAD_TABLE）は、見た目を持つ無名ブロック（*T…）の参照として扱う */
  private table(x: DwgTableEntity, b: EntityBase): InsertEntity | null {
    const block = this.blockNames.get(x.blockRecordHandle ?? '');
    if (!block) return null;
    const d = x.directionVector;
    return {
      ...b,
      type: 'insert',
      block,
      p: xy(x.startPoint),
      sx: 1,
      sy: 1,
      rotation: d && (d.x !== 0 || d.y !== 0) ? Math.atan2(d.y, d.x) : 0,
      cols: 1,
      rows: 1,
      colSpacing: 0,
      rowSpacing: 0,
      attribs: [],
    };
  }

  /** マルチ引出線は「引出線の折れ線 + 矢印 + 文字」に分けて読む（近似） */
  private multiLeader(x: DwgMultiLeaderEntity, b: EntityBase): Entity[] {
    const out: Entity[] = [];
    const part = (): EntityBase => ({ ...b, id: newId() });
    const arrow = Math.abs(x.arrowheadSize ?? 0) * (x.contentScale || 1);
    for (const sec of x.leaderSections ?? []) {
      const last = sec.lastLeaderLinePoint ? xy(sec.lastLeaderLinePoint) : null;
      for (const ll of sec.leaderLines ?? []) {
        const pts = (ll.vertices ?? []).map(xy);
        if (last) pts.push(last);
        if (pts.length < 2) continue;
        const pl: PolylineEntity = {
          ...part(),
          type: 'polyline',
          vertices: pts.map((p) => ({ ...p, bulge: 0 })),
          closed: false,
          width: 0,
        };
        out.push(pl);
        if (arrow > 0) {
          const [tip, next] = pts;
          const len = Math.hypot(next.x - tip.x, next.y - tip.y);
          if (len > 1e-9) {
            const u = { x: (next.x - tip.x) / len, y: (next.y - tip.y) / len };
            const back = { x: tip.x + u.x * arrow, y: tip.y + u.y * arrow };
            const w = arrow / 6;
            const p1 = { x: back.x - u.y * w, y: back.y + u.x * w };
            const p2 = { x: back.x + u.y * w, y: back.y - u.x * w };
            out.push({ ...part(), type: 'solid', pts: [tip, p1, p2, p2] });
          }
        }
      }
      const dv = sec.doglegVector;
      const dl = (sec.doglegLength ?? x.doglegLength ?? 0) * (x.contentScale || 1);
      if (last && x.doglegEnabled && dv && dl > 0) {
        out.push({ ...part(), type: 'line', p1: last, p2: { x: last.x + dv.x * dl, y: last.y + dv.y * dl } });
      }
    }
    if (x.hasMText && x.textContent) {
      // 2004 以前の図面では、この文字列だけ 1バイト文字の列が UTF-16 として読まれて化けるので読み直す
      const value = this.info.acadVer < 'AC1021' ? redecodeWide(x.textContent, this.info.encoding) : x.textContent;
      const d = x.textDirection;
      out.push({
        ...part(),
        type: 'mtext',
        p: xy(x.textAnchor ?? x.contentBasePosition),
        height: x.textHeight || 2.5,
        rotation: d && (d.x !== 0 || d.y !== 0) ? Math.atan2(d.y, d.x) : x.textRotation || 0,
        width: 0,
        value: str(value),
        attachment: x.textAttachmentPoint || 1,
        lineSpacing: x.textLineSpacingFactor || 1,
        style: 'STANDARD',
      });
    }
    return out;
  }

  /** マルチライン：要素線ごとに、頂点から留め継ぎ方向へずらした折れ線にする */
  private mline(x: DwgMLineEntity, b: EntityBase): Entity[] {
    const vs = x.vertices ?? [];
    const n = x.numberOfLines || vs[0]?.lines?.length || 0;
    const closed = ((x.flags ?? 0) & 2) !== 0;
    const out: Entity[] = [];
    for (let i = 0; i < n; i++) {
      const pts: PolyVertex[] = vs.map((v) => {
        const d = v.lines?.[i]?.segmentParams?.[0] ?? 0;
        return { x: v.vertex.x + v.miterDirection.x * d, y: v.vertex.y + v.miterDirection.y * d, bulge: 0 };
      });
      if (pts.length >= 2) out.push({ ...b, id: newId(), type: 'polyline', vertices: pts, closed, width: 0 });
    }
    return out;
  }

  // ---- 仕上げ --------------------------------------------------------------

  private finish(): void {
    const doc = this.doc;
    const addLayers = (list: Entity[]) => {
      for (const e of list) {
        if (!doc.getLayer(e.layer)) doc.ensureLayer(e.layer);
        if (e.type === 'insert') for (const a of e.attribs) if (!doc.getLayer(a.layer)) doc.ensureLayer(a.layer);
      }
    };
    addLayers(doc.entities);
    for (const blk of doc.blocks.values()) addLayers(blk.entities);
    if (!doc.getLineType('CONTINUOUS')) doc.lineTypes.set('CONTINUOUS', { name: 'CONTINUOUS', description: '実線', pattern: [] });
    const missing = new Set<string>();
    for (const e of doc.entities) if (e.type === 'insert' && !doc.getBlock(e.block)) missing.add(e.block);
    if (missing.size) this.report.warnings.push($t`定義が見つからないブロック: ${[...missing].slice(0, 5).join(', ')}`);
  }
}

/**
 * 1バイト文字の列を UTF-16 として読んでしまった文字列（例: "xx" → "硸"）を、
 * 元のバイト列に戻してから図面のコードページで読み直す。読み直せないときは元のまま返す。
 */
export function redecodeWide(s: string, encoding: string): string {
  let wide = false;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xff) wide = true;
  if (!wide) return s;
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    bytes.push(c & 0xff, c >> 8);
  }
  while (bytes.length && bytes[bytes.length - 1] === 0) bytes.pop();
  try {
    const t = new TextDecoder(encoding, { fatal: true }).decode(new Uint8Array(bytes));
    // 制御文字（改行・タブ以外）が混じるなら、読み直しは誤り
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i);
      if (c < 0x20 && c !== 9 && c !== 10 && c !== 13) return s;
    }
    return t;
  } catch {
    return s;
  }
}

/**
 * DWG の線の太さ（LibreDWG は番号で返す: 0〜23 = 太さの表の番号、29 = ByLayer、30 = ByBlock、31 = 既定）を、
 * DXF と同じ値（1/100 mm、-1・-2・-3）にする。分からない値は null
 */
export function dwgLineweight(v: number | undefined): number | null {
  if (v === undefined || !Number.isInteger(v)) return null;
  if (v === 29) return -1;
  if (v === 30) return -2;
  if (v === 31) return -3;
  return LINEWEIGHTS[v] ?? null;
}

/** 頂点ごとの線幅がすべて同じなら、その幅を返す（テーパーは未対応なので 0） */
function uniformWidth(vs: { startWidth?: number; endWidth?: number }[]): number {
  if (!vs.length) return 0;
  const w = vs[0].startWidth ?? 0;
  for (const v of vs) if ((v.startWidth ?? 0) !== w || (v.endWidth ?? 0) !== w) return 0;
  return w;
}
