/**
 * JWW（Jw_cad）書き出し: 共通の図形データから JWW ファイルを作る。
 *
 * - 版: Jw_cad Ver.6.00 の形式（版番号 600）。Jw_cad 6 以降のすべての版で開ける
 * - 座標: 実寸（mm）をレイヤグループの縮尺で割って、用紙上の mm（図寸）にする
 *   JWW から読んだ図面は元の縮尺・用紙・レイヤ名をそのまま使う。
 *   それ以外（DXF・DWG・新規）は縮尺と用紙を指定でき（省略時は図面の大きさから自動）、図面を用紙の中央に移動できる
 * - レイヤー: 「0-2_壁」のような名前はそのグループ・レイヤへ、それ以外は空いているレイヤへ順に割り当てる
 * - 色: AutoCAD の色番号を Jw_cad の線色 1〜8 の近い色にする。ソリッドは RGB の任意色
 * - JWW にない図形は置き換える
 *   楕円 → 楕円（JWW の円弧は扁平率を持てる）、ポリライン・スプライン → 線と円弧、
 *   複数行文字 → 1行ずつの文字、塗りつぶし → 台形のソリッド、ハッチング模様 → 線、
 *   AutoCAD の寸法 → 線・文字などに分解（このソフトで JWW から読んだ寸法は JWW の寸法に戻す）
 */
import { aciToRgb } from '../../core/aci.ts';
import { blockEntities } from '../../core/attdef.ts';
import { boxValid } from '../../core/bbox.ts';
import { ellipseSweep, splinePoints } from '../../core/curves.ts';
import { key, type CadDocument } from '../../core/document.ts';
import { BYBLOCK, BYLAYER, type Entity, type TextEntity } from '../../core/entities.ts';
import { add, applyVec, bulgeToArc, DEG, IDENTITY, len, normAngle, rotation, sweepAngle, TAU, type Vec2 } from '../../core/geometry.ts';
import { fillTrapezoids, hatchSegments } from '../../core/hatch.ts';
import { widePolylineQuads } from '../../core/wideline.ts';
import { entitiesBBox } from '../../core/prims.ts';
import { estimateWidth, textRuns, type TextRun } from '../../core/textlayout.ts';
import { transformEntity } from '../../core/transform.ts';
import {
  AUX_RGB,
  aciToPen,
  colorrefToRgb,
  jwLayerName,
  jwPenWidthMm,
  jwTextSpan,
  jwWidthUnitMm,
  jwwEntityKey,
  lineTypeToPenStyle,
  paperOf,
  parseJwLayerName,
  rgbToColorref,
  rgbToPen,
  STANDARD_SCALES,
  textCells,
} from './common.ts';
import { defaultJwwHeader } from './defaults.ts';
import {
  JWW_WRITE_VERSION,
  serializeJww,
  serializeJws,
  jwsBBox,
  type JwwBase,
  type JwwBlockDef,
  type JwwEntity,
  type JwwHeader,
  type JwwMoji,
  type JwwSen,
  type JwwTen,
} from './format.ts';
import { lineweightOf } from '../pdf/convert.ts';
import { pdfSheetOf, sheetLabel } from '../pdf/sheet.ts';
import { $t } from '../../i18n/index.ts';

export interface JwwWriteOptions {
  /** 縮尺の分母（JWW 以外から作った図面のとき。省略時は図面の大きさから自動で決める） */
  scale?: number;
  /** 用紙サイズ（0〜4=A0〜A4 など。省略時は元の JWW の用紙か A3） */
  paperSize?: number;
  /** 図面を用紙の中央に移動する（JWW 以外から作った図面のとき。既定: する） */
  center?: boolean;
  /** ブロック定義の作成日時（UNIX 時刻の秒。テスト用） */
  time?: number;
  /** Jw_cad の図形ファイル（JWS）として書く */
  jws?: boolean;
}

export interface JwwLayout {
  /** JWW から読んだ図面か（そのときは元の縮尺・用紙を使う） */
  fromJww: boolean;
  scale: number;
  paperSize: number;
  center: boolean;
}

export interface JwwWriteResult {
  bytes: Uint8Array;
  warnings: string[];
  layout: JwwLayout;
}

/** 文字のフォント（このソフトで JWW から読んだ文字は、文字スタイル名に元のフォント名が入っている） */
const DEFAULT_FONT = 'ＭＳ ゴシック';

const sourceHeader = (doc: CadDocument): JwwHeader | undefined => doc.sourceExtras.jwwHeader as JwwHeader | undefined;

const modelEntities = (doc: CadDocument): Entity[] => doc.entities.filter((e) => !e.paperSpace);

/** 保存画面に出す、縮尺・用紙の初期値 */
export function suggestJwwLayout(doc: CadDocument, paperSize?: number): JwwLayout {
  const src = sourceHeader(doc);
  if (src) {
    const g = src.groups[src.writeGroup & 15];
    return { fromJww: true, scale: g?.scale || 1, paperSize: paperSize ?? src.paperSize, center: false };
  }
  // PDF から読んだ図面は、元の用紙・縮尺（Jw_cad にある縮尺なら）を初めに選ぶ
  const pdf = pdfSheetOf(doc);
  if (pdf?.code !== null && pdf && (paperSize === undefined || paperSize === pdf.code) && STANDARD_SCALES.includes(pdf.scale)) {
    return { fromJww: false, scale: pdf.scale, paperSize: pdf.code, center: true };
  }
  const paper = paperOf(paperSize ?? 3);
  const b = entitiesBBox(modelEntities(doc), doc);
  let scale = 1;
  if (boxValid(b)) {
    const need = Math.max((b.maxX - b.minX) / (paper.w * 0.85), (b.maxY - b.minY) / (paper.h * 0.85));
    scale = STANDARD_SCALES.find((s) => s >= need) ?? STANDARD_SCALES[STANDARD_SCALES.length - 1];
  }
  return { fromJww: false, scale, paperSize: paper.code, center: true };
}

export function writeJww(doc: CadDocument, opts: JwwWriteOptions = {}): JwwWriteResult {
  return new JwwBuilder(doc, opts).build();
}

interface Slot {
  g: number;
  l: number;
}

/** 分解したブロックの中身が受け継ぐ、親の図形の属性（レイヤー 0・ByBlock の色と線種） */
interface Inherit {
  layer: string;
  color: number;
  trueColor?: number;
  lineType: string;
  lineWeight?: number;
}

interface Resolved {
  layer: string;
  aci: number;
  rgb?: number;
  lineType: string;
  /** 線の太さ（1/100 mm）。既定のときは undefined */
  lineWeight?: number;
}

interface Ctx {
  /** 図面の図形か（false ならブロック定義の中） */
  top: boolean;
  /** 原点の移動量（実寸。図面の図形では用紙中央への移動、ブロック定義では基点） */
  ox: number;
  oy: number;
  out: JwwEntity[];
}

class JwwBuilder {
  private doc: CadDocument;
  private opts: JwwWriteOptions;
  private h: JwwHeader;
  private src: JwwHeader | undefined;
  private layout: JwwLayout;
  private warnings: string[] = [];
  private slots = new Map<string, Slot>();
  private taken = new Set<number>();
  private overflow = 0;
  private entities: JwwEntity[] = [];
  private blocks: JwwBlockDef[] = [];
  private blockNumbers = new Map<string, number>();
  /** ブロック定義の中身を割る値（DXF などのブロックは実寸なので図面の縮尺で割る） */
  private blockScale: number;
  private skippedPaper = 0;
  private skippedHatch = 0;
  /** ソリッドで書いた、線幅のあるポリラインの数 */
  private widePolylines = 0;
  private time: number;

  constructor(doc: CadDocument, opts: JwwWriteOptions) {
    this.doc = doc;
    this.opts = opts;
    this.src = sourceHeader(doc);
    const suggested = suggestJwwLayout(doc, opts.paperSize);
    this.layout = {
      fromJww: suggested.fromJww,
      scale: suggested.fromJww ? suggested.scale : opts.scale && opts.scale > 0 ? opts.scale : suggested.scale,
      paperSize: suggested.paperSize,
      center: suggested.fromJww ? false : (opts.center ?? true),
    };
    const def = defaultJwwHeader();
    if (this.src) {
      this.h = structuredClone(this.src);
      if (this.src.version < 420 || !this.h.sxfPens.length) {
        this.h.sxfPens = def.sxfPens;
        this.h.sxfPrtPens = def.sxfPrtPens;
        this.h.sxfLineTypes = def.sxfLineTypes;
        this.h.sxfLineParams = def.sxfLineParams;
      }
      if (!this.h.textDraw?.length) this.h.textDraw = def.textDraw;
    } else {
      this.h = def;
      for (const g of this.h.groups) g.scale = this.layout.scale;
      const paper = paperOf(this.layout.paperSize);
      this.h.memoriBaseX = -paper.w / 2;
      this.h.memoriBaseY = -paper.h / 2;
    }
    this.h.version = JWW_WRITE_VERSION;
    this.h.paperSize = this.layout.paperSize;
    const bs = doc.sourceExtras.jwwBlockScale;
    this.blockScale = this.layout.fromJww ? (typeof bs === 'number' && bs > 0 ? bs : 1) : this.layout.scale;
    this.time = opts.time ?? Math.floor(Date.now() / 1000);

    // 「0-2_壁」のような名前のレイヤーは、先にその場所を押さえておく
    for (const L of doc.layers.values()) {
      const p = parseJwLayerName(L.name);
      if (!p) continue;
      const id = p.group * 16 + p.layer;
      if (this.taken.has(id)) continue;
      this.taken.add(id);
      this.slots.set(key(L.name), { g: p.group, l: p.layer });
    }
  }

  /**
   * JWS（図形ファイル）として書く。基準点は、JWS から開いた図面ならその基準点、
   * JWW から開いた図面なら図形の範囲の中心、それ以外は原点（中心を原点に移したときは図形の中心）
   */
  private serializeAsJws(): { bytes: Uint8Array; wideStrings: number } {
    const src = this.doc.sourceExtras.jwsBase as { x: number; y: number } | undefined;
    let base: { x: number; y: number };
    if (src && this.layout.fromJww) base = src;
    else if (!this.layout.fromJww) {
      // 中心を原点に移したときは原点＝図形の中心。移さないときは図面の原点のまま
      base = { x: 0, y: 0 };
      if (this.layout.center) this.warnings.push($t`図形の中心を基準点にしました`);
    } else {
      // JWW から開いた図面（座標はそのまま）は、図形の範囲の中心を基準点にする
      const b = jwsBBox(this.entities, this.blocks);
      base = { x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 };
      this.warnings.push($t`図形の中心を基準点にしました`);
    }
    return serializeJws({
      info: {
        version: this.h.version,
        baseX: base.x,
        baseY: base.y,
        scales: this.h.groups.map((g) => g.scale),
        bbox: jwsBBox(this.entities, this.blocks, base),
      },
      entities: this.entities,
      blocks: this.blocks,
    });
  }

  build(): JwwWriteResult {
    const { doc, warnings } = this;
    let ox = 0;
    let oy = 0;
    const pdf = this.opts.jws ? null : pdfSheetOf(doc);
    if (this.layout.center && pdf) {
      // PDF・SVG から読んだ図面は、元の用紙の中心を Jw_cad の用紙の中心（原点）に合わせる
      ox = pdf.cx;
      oy = pdf.cy;
      warnings.push($t`${sheetLabel(pdf.kind)} の用紙の中心を、用紙の中央に合わせました`);
    } else if (this.layout.center) {
      const b = entitiesBBox(modelEntities(doc), doc);
      if (boxValid(b)) {
        ox = (b.minX + b.maxX) / 2;
        oy = (b.minY + b.maxY) / 2;
        if (!this.opts.jws && (Math.abs(ox) > 1e-9 || Math.abs(oy) > 1e-9)) {
          warnings.push($t`図面を用紙の中央に移動しました（実寸で X ${fmt(-ox)}、Y ${fmt(-oy)} mm）`);
        }
      }
    }
    const ctx: Ctx = { top: true, ox, oy, out: this.entities };
    for (const e of doc.entities) {
      if (e.paperSpace) {
        this.skippedPaper++;
        continue;
      }
      this.emit(e, ctx);
    }
    this.finishHeader();

    if (this.skippedPaper) warnings.push($t`レイアウト（ペーパー空間）の図形 ${this.skippedPaper} 個は、JWW にないため書き出していません`);
    if (this.overflow) warnings.push($t`JWW のレイヤー（16 グループ × 16 レイヤ）が足りないため、${this.overflow} 個のレイヤーを F-F にまとめました`);
    if (this.skippedHatch) warnings.push($t`模様が細かすぎるハッチング ${this.skippedHatch} 個は書き出していません`);
    if (this.widePolylines) warnings.push($t`線幅のあるポリライン ${this.widePolylines} 個は、太さが見えるようにソリッド（塗りつぶし）で書き出しました`);

    const { bytes, wideStrings } = this.opts.jws
      ? this.serializeAsJws()
      : serializeJww({ header: this.h, entities: this.entities, blocks: this.blocks, images: [] });
    if (wideStrings) warnings.push($t`Shift_JIS で表せない文字を含む文字列 ${wideStrings} 個は、UTF-16 で書き出しました`);
    return { bytes, warnings, layout: this.layout };
  }

  // ------------------------------------------------------------ レイヤー・ヘッダー

  private slotOf(layer: string): Slot {
    const k = key(layer);
    let s = this.slots.get(k);
    if (s) return s;
    let id = -1;
    for (let i = 0; i < 256; i++) {
      if (!this.taken.has(i)) {
        id = i;
        break;
      }
    }
    if (id < 0) {
      this.overflow++;
      s = { g: 15, l: 15 };
    } else {
      this.taken.add(id);
      s = { g: id >> 4, l: id & 15 };
    }
    this.slots.set(k, s);
    return s;
  }

  private groupScale(g: number): number {
    const s = this.h.groups[g & 15].scale;
    return s > 0 && Number.isFinite(s) ? s : 1;
  }

  private finishHeader(): void {
    const { h, doc, src } = this;
    const cur = this.slotOf(doc.currentLayer || '0');
    const assigned = new Map<number, string>();
    for (const L of doc.layers.values()) {
      const s = this.slots.get(key(L.name));
      if (s && !assigned.has(s.g * 16 + s.l)) assigned.set(s.g * 16 + s.l, L.name);
    }
    for (const [id, name] of assigned) {
      const g = id >> 4;
      const l = id & 15;
      const L = doc.getLayer(name)!;
      const hl = h.groups[g].layers[l];
      const parsed = parseJwLayerName(name);
      const srcL = src?.groups[g].layers[l];
      const srcG = src?.groups[g];
      // レイヤ名: JWW から読んだ名前がそのまま残っていれば元の表記（全角空白など）を使う
      if (srcL && parsed && jwLayerName(g, l, srcL.name) === name) hl.name = srcL.name;
      else hl.name = parsed ? parsed.name : name;
      // 表示・ロック: 元と同じなら元の設定をそのまま使う
      const srcVisible = srcL && srcG ? srcG.state !== 0 && srcL.state !== 0 : undefined;
      const srcLocked = srcL && srcG ? srcG.state === 1 || srcL.state === 1 || srcG.protect > 0 || srcL.protect > 0 : undefined;
      if (!(srcL && srcVisible === L.visible && srcLocked === L.locked)) {
        hl.state = L.visible ? (L.locked ? 1 : 2) : 0;
        hl.protect = 0;
        if (L.visible && h.groups[g].state === 0) h.groups[g].state = 2;
      }
    }
    // 書込レイヤ: 現在のレイヤー。どのグループも、書込レイヤだけを状態 3 にする
    h.writeGroup = cur.g;
    h.groups[cur.g].writeLayer = cur.l;
    for (let g = 0; g < 16; g++) {
      const G = h.groups[g];
      if (g === cur.g) G.state = 3;
      else if (G.state === 3) G.state = 2;
      for (let l = 0; l < 16; l++) {
        const hl = G.layers[l];
        if (l === G.writeLayer) hl.state = 3;
        else if (hl.state === 3) hl.state = 2;
      }
    }
  }

  // ------------------------------------------------------------ 属性

  private resolve(e: Entity, parent?: Inherit): Resolved {
    const layer = parent && e.layer === '0' ? parent.layer : e.layer;
    const L = this.doc.getLayer(layer);
    let aci = e.color;
    let rgb = e.trueColor;
    if (rgb === undefined) {
      if (aci === BYBLOCK && parent) {
        aci = parent.color;
        rgb = parent.trueColor;
      }
      if (aci === BYLAYER) {
        aci = L?.color ?? 7;
        rgb = L?.trueColor;
      }
      if (aci === BYBLOCK || aci === BYLAYER) aci = 7;
    }
    let lineType = e.lineType || 'CONTINUOUS';
    if (lineType.toUpperCase() === 'BYBLOCK') lineType = parent?.lineType ?? 'CONTINUOUS';
    if (lineType.toUpperCase() === 'BYLAYER') lineType = L?.lineType ?? 'CONTINUOUS';
    let lw = e.lineWeight;
    if (lw === undefined || lw === -1) lw = L?.lineWeight;
    if (lw === -2) lw = parent?.lineWeight;
    const lineWeight = lw !== undefined && lw >= 0 ? lw : undefined;
    return { layer, aci, rgb, lineType, lineWeight };
  }

  private penOf(r: Resolved): number {
    if (r.rgb !== undefined) {
      if (r.rgb === AUX_RGB) return 9;
      if (this.src) {
        // JWW から読んだ SXF 拡張線色は、同じ色の番号に戻す
        const i = this.h.sxfPens.findIndex((p, k) => k > 0 && this.h.sxfPrtPens[k]?.name && colorrefToRgb(p.color) === r.rgb);
        if (i > 0) return 100 + i;
      }
      return rgbToPen(r.rgb);
    }
    return aciToPen(r.aci);
  }

  private rgbOf(r: Resolved): number {
    if (r.rgb !== undefined) return r.rgb;
    if (r.aci === 7 || r.aci === 255) return 0;
    const [R, G, B] = aciToRgb(r.aci);
    return (R << 16) | (G << 8) | B;
  }

  private jwBase(slot: Slot, penStyle: number, penColor: number): JwwBase {
    return { group: 0, penStyle, penColor, penWidth: 0, layer: slot.l, gLayer: slot.g, flag: 0 };
  }

  private lineBase(r: Resolved): { base: JwwBase } {
    const slot = this.slotOf(r.layer);
    const style = lineTypeToPenStyle(r.lineType, this.doc.getLineType(r.lineType)?.pattern, this.h);
    const pen = this.penOf(r);
    const base = this.jwBase(slot, style, pen);
    base.penWidth = this.penWidthOf(r, pen);
    return { base };
  }

  /**
   * 図形の線幅（Jw_cad の単位）。線の太さが既定か、線色の印刷線幅と同じ太さなら 0（線色の線幅のまま）。
   * ほかは図面の単位（ドットか 1/100 mm）に直す
   */
  private penWidthOf(r: Resolved, pen: number): number {
    if (r.lineWeight === undefined) return 0;
    const def = jwPenWidthMm(this.h, pen, 0);
    if (def !== undefined && lineweightOf(def) === r.lineWeight) return 0;
    return Math.min(0xffff, Math.max(1, Math.round(r.lineWeight / 100 / jwWidthUnitMm(this.h))));
  }

  // ------------------------------------------------------------ 図形

  /** 座標の変換（実寸 → 用紙上の mm） */
  private tf(ctx: Ctx, g: number): { T: (p: Vec2) => Vec2; s: number } {
    const s = ctx.top ? this.groupScale(g) : this.blockScale;
    return { T: (p: Vec2) => ({ x: (p.x - ctx.ox) / s, y: (p.y - ctx.oy) / s }), s };
  }

  private sen(r: Resolved, a: Vec2, b: Vec2, ctx: Ctx): JwwSen {
    const { base } = this.lineBase(r);
    const { T } = this.tf(ctx, base.gLayer);
    const p = T(a);
    const q = T(b);
    return { kind: 'sen', base, x1: p.x, y1: p.y, x2: q.x, y2: q.y };
  }

  private arc(r: Resolved, c: Vec2, radius: number, a0: number, sweep: number, ctx: Ctx, full: boolean): void {
    const { base } = this.lineBase(r);
    const { T, s } = this.tf(ctx, base.gLayer);
    const C = T(c);
    ctx.out.push({
      kind: 'enko',
      base,
      cx: C.x,
      cy: C.y,
      r: radius / s,
      start: full ? 0 : normAngle(a0),
      sweep: full ? TAU : sweep,
      tilt: 0,
      flatness: 1,
      full: full ? 1 : 0,
    });
  }

  private ten(r: Resolved, p: Vec2, ctx: Ctx): JwwTen {
    const slot = this.slotOf(r.layer);
    const { T } = this.tf(ctx, slot.g);
    const q = T(p);
    return { kind: 'ten', base: this.jwBase(slot, 1, this.penOf(r)), x: q.x, y: q.y, temporary: 0, code: 0, angle: 0, scale: 0 };
  }

  private moji(r: Resolved, run: TextRun, font: string, italic: boolean, ctx: Ctx): JwwMoji | null {
    const value = run.value.replace(/[\x00-\x1f\x7f]/g, ' ');
    // 全角スペースだけの文字は Jw_cad の図面に実際にあるので残す（空文字だけ捨てる）
    if (value === '') return null;
    const slot = this.slotOf(r.layer);
    const { T, s } = this.tf(ctx, slot.g);
    const cells = textCells(value) || 1;
    const rm = rotation(run.rot);
    let sizeY: number;
    let span: number;
    let start: Vec2;
    if (run.fitWidth !== undefined) {
      span = run.fitWidth;
      sizeY = run.fitMode === 'aligned' ? run.fitWidth / (estimateWidth(value, 1) || 1) : run.h;
      start = run.p;
    } else {
      sizeY = run.h;
      span = cells * run.h * run.wf;
      const xo = run.align === 'left' ? 0 : run.align === 'center' ? -span / 2 : -span;
      const yo = run.baseline === 'middle' ? -sizeY / 2 : run.baseline === 'top' ? -sizeY : 0;
      start = add(run.p, applyVec(rm, { x: xo, y: yo }));
    }
    const end = add(start, applyVec(rm, { x: span, y: 0 }));
    const a = T(start);
    const b = T(end);
    // 用紙上の大きさ。文字種 1〜10 の大きさ・間隔とちょうど合えば、その文字種にする
    const sy = sizeY / s;
    const spanP = span / s;
    let type = 0;
    let sizeX = spanP / cells;
    let spacing = 0;
    this.h.textTypes.forEach((t, i) => {
      if (type) return;
      if (Math.abs(t.sizeY - sy) < 1e-6 && Math.abs(jwTextSpan(value, t.sizeX, t.spacing) - spanP) < 1e-6) {
        type = i + 1;
        sizeX = t.sizeX;
        spacing = t.spacing;
      }
    });
    return {
      kind: 'moji',
      base: this.jwBase(slot, 1, this.penOf(r)),
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      type: type + (italic ? 10000 : 0),
      sizeX,
      sizeY: sy,
      spacing,
      angle: normAngle(run.rot) / DEG,
      font,
      text: value,
    };
  }

  private texts(e: Entity & { type: 'text' | 'mtext' }, r: Resolved, ctx: Ctx): JwwMoji[] {
    const font = e.style && e.style.toUpperCase() !== 'STANDARD' ? e.style : DEFAULT_FONT;
    const italic = e.type === 'text' && Math.abs(e.oblique) > 1e-9;
    const out: JwwMoji[] = [];
    for (const run of textRuns(e)) {
      const m = this.moji(r, run, font, italic, ctx);
      if (!m) continue;
      // 縦字（Jw_cad の文字の属性 0x20）
      if (run.vertical) m.base.flag |= 0x20;
      out.push(m);
    }
    return out;
  }

  private inheritFrom(e: Entity, parent?: Inherit): Inherit {
    const r = this.resolve(e, parent);
    return { layer: r.layer, color: r.rgb !== undefined ? 7 : r.aci, trueColor: r.rgb, lineType: r.lineType, lineWeight: r.lineWeight };
  }

  private emit(e: Entity, ctx: Ctx, parent?: Inherit): void {
    const start = ctx.out.length;
    this.emitShape(e, ctx, parent);
    if (e.jwwSource && this.layout.fromJww) this.restoreJww(e, e.jwwSource, ctx.out, start);
  }

  /**
   * JWW から読んだ図形（元の縮尺のまま保存し直すとき）。
   * 図形が読んだときのままでレイヤーも同じなら、元の記録をそのまま書き戻す（仮点・属性フラグ・文字種・角度の表し方まで元どおり）。
   * 変わっていれば、作り直した記録に Jw_cad だけが使う情報を引き継ぐ
   */
  private restoreJww(e: Entity, src: { record: unknown; key: number }, out: JwwEntity[], start: number): void {
    const x = src.record as JwwEntity;
    const made = out.slice(start);
    if (!made.length) return;
    const sameSlot = made.every((m) => m.base.layer === x.base.layer && m.base.gLayer === x.base.gLayer);
    if (sameSlot && jwwEntityKey(e) === src.key) {
      const first = made[0];
      // ブロックの番号は書き出すときに振り直すので、新しい番号にする
      out.splice(start, made.length, x.kind === 'block' && first.kind === 'block' ? { ...x, number: first.number } : x);
      return;
    }
    for (const m of made) keepJwwAttrs(m, x);
  }

  private emitShape(e: Entity, ctx: Ctx, parent?: Inherit): void {
    const r = this.resolve(e, parent);
    const out = ctx.out;
    switch (e.type) {
      case 'line':
        out.push(this.sen(r, e.p1, e.p2, ctx));
        break;
      case 'circle':
        this.arc(r, e.c, e.r, 0, TAU, ctx, true);
        break;
      case 'arc':
        this.arc(r, e.c, e.r, e.a0, sweepAngle(e.a0, e.a1), ctx, false);
        break;
      case 'polyline': {
        const v = e.vertices;
        if (v.length === 1) {
          out.push(this.ten(r, v[0], ctx));
          break;
        }
        // 線幅のあるポリライン（壁など）は、太さが見えるようにソリッドで塗る。
        // 用紙上で 0.1 mm 未満の細さなら、普通の線のほうが見やすいので線で書く
        if (e.width > 0 && e.width / this.tf(ctx, this.slotOf(r.layer).g).s >= 0.1) {
          const quads = widePolylineQuads(v, e.closed, e.width);
          if (quads.length) {
            for (const q of quads) this.solidQuad(r, q, ctx);
            this.widePolylines++;
            break;
          }
        }
        const n = e.closed ? v.length : v.length - 1;
        for (let i = 0; i < n; i++) {
          const a = v[i];
          const b = v[(i + 1) % v.length];
          if (Math.abs(a.bulge) < 1e-12) out.push(this.sen(r, a, b, ctx));
          else {
            const { arc } = bulgeToArc(a, b, a.bulge);
            this.arc(r, arc.c, arc.r, arc.a0, sweepAngle(arc.a0, arc.a1), ctx, false);
          }
        }
        break;
      }
      case 'ellipse': {
        const { base } = this.lineBase(r);
        const { T, s } = this.tf(ctx, base.gLayer);
        const C = T(e.c);
        const sw = ellipseSweep(e);
        const full = sw >= TAU - 1e-9;
        out.push({
          kind: 'enko',
          base,
          cx: C.x,
          cy: C.y,
          r: len(e.major) / s,
          start: full ? 0 : normAngle(e.t0),
          sweep: full ? TAU : sw,
          tilt: Math.atan2(e.major.y, e.major.x),
          flatness: e.ratio,
          full: full ? 1 : 0,
        });
        break;
      }
      case 'spline': {
        const pts = splinePoints(e);
        for (let i = 0; i + 1 < pts.length; i++) out.push(this.sen(r, pts[i], pts[i + 1], ctx));
        if (e.closed && pts.length > 2) out.push(this.sen(r, pts[pts.length - 1], pts[0], ctx));
        break;
      }
      case 'text':
        if (e.invisible) break;
        out.push(...this.texts(e, r, ctx));
        break;
      case 'mtext':
        out.push(...this.texts(e, r, ctx));
        break;
      case 'point':
        out.push(this.ten(r, e.p, ctx));
        break;
      case 'solid': {
        const q = e.pts;
        this.solidQuad(r, [q[0], q[1], q[3] ?? q[2], q[2]], ctx);
        break;
      }
      case 'hatch': {
        if (e.solid) {
          for (const quad of fillTrapezoids(e.loops)) this.solidQuad(r, quad, ctx);
        } else {
          const segs = hatchSegments(e.loops, e.patternLines);
          if (!segs) this.skippedHatch++;
          else for (const [a, b] of segs) out.push(this.sen(r, a, b, ctx));
        }
        break;
      }
      case 'insert': {
        const blk = this.doc.getBlock(e.block);
        const num = blk ? this.ensureBlock(blk.name) : -1;
        if (num > 0) {
          const slot = this.slotOf(r.layer);
          const { T, s } = this.tf(ctx, slot.g);
          const rm = rotation(e.rotation);
          for (let row = 0; row < Math.max(1, e.rows); row++) {
            for (let col = 0; col < Math.max(1, e.cols); col++) {
              const p = T(add(e.p, applyVec(rm, { x: col * e.colSpacing, y: row * e.rowSpacing })));
              out.push({
                kind: 'block',
                base: this.jwBase(slot, 1, this.penOf(r)),
                x: p.x,
                y: p.y,
                scaleX: (e.sx * this.blockScale) / s,
                scaleY: (e.sy * this.blockScale) / s,
                rotation: e.rotation,
                number: num,
              });
            }
          }
        }
        // 属性は普通の文字として書く
        const inh = this.inheritFrom(e, parent);
        for (const a of e.attribs) this.emit(a, ctx, inh);
        break;
      }
      case 'dimension': {
        const blk = this.doc.getBlock(e.block);
        if (!blk) break;
        const m = e.blockTransform ?? IDENTITY;
        const parts = blk.entities.map((be) => (m === IDENTITY ? be : transformEntity(be, m)));
        const inh = this.inheritFrom(e, parent);
        if (!this.jwDimension(parts, ctx, inh)) for (const p of parts) this.emit(p, ctx, inh);
        break;
      }
    }
  }

  private solidQuad(r: Resolved, q: [Vec2, Vec2, Vec2, Vec2], ctx: Ctx): void {
    const slot = this.slotOf(r.layer);
    const { T } = this.tf(ctx, slot.g);
    const [a, b, c, d] = q.map(T);
    ctx.out.push({
      kind: 'solid',
      base: this.jwBase(slot, 1, 10),
      x1: a.x,
      y1: a.y,
      x4: b.x,
      y4: b.y,
      x2: c.x,
      y2: c.y,
      x3: d.x,
      y3: d.y,
      color: rgbToColorref(this.rgbOf(r)),
    });
  }

  /**
   * このソフトで JWW から読んだ寸法（寸法線・寸法値の順に並んだ線と文字だけの寸法）なら、JWW の寸法として書く。
   * AutoCAD の寸法（矢印のソリッドなどを含む）は false を返し、呼び出し側で分解する。
   */
  private jwDimension(parts: Entity[], ctx: Ctx, inh: Inherit): boolean {
    if (parts.length < 2 || parts[0].type !== 'line' || parts[1].type !== 'text') return false;
    if (!parts.slice(2).every((p) => p.type === 'line' || p.type === 'point')) return false;
    const line = parts[0];
    const text = parts[1] as TextEntity;
    const lines = parts.slice(2).filter((p) => p.type === 'line');
    const points = parts.slice(2).filter((p) => p.type === 'point');
    if (lines.length > 2 || points.length > 4) return false;
    const sen = this.sen(this.resolve(line, inh), line.p1, line.p2, ctx);
    const moji = this.texts(text, this.resolve(text, inh), ctx)[0];
    if (!moji) return false;
    const aux = lines.map((l) => this.sen(this.resolve(l, inh), l.p1, l.p2, ctx));
    const pts = points.map((p) => this.ten(this.resolve(p, inh), p.p, ctx));
    const sxf = aux.length > 0 || pts.length > 0;
    ctx.out.push({
      kind: 'sunpou',
      base: { ...sen.base },
      sen,
      moji,
      sxfMode: sxf ? 1 : 0,
      senHo1: aux[0],
      senHo2: aux[1],
      ten1: pts[0],
      ten2: pts[1],
      tenHo1: pts[2],
      tenHo2: pts[3],
    });
    return true;
  }

  /** ブロック定義を書き出し（中のブロックを先に）、通し番号を返す。循環しているときは -1 */
  private ensureBlock(name: string): number {
    const k = key(name);
    const known = this.blockNumbers.get(k);
    if (known !== undefined) return known;
    const blk = this.doc.getBlock(name)!;
    this.blockNumbers.set(k, -1);
    const ctx: Ctx = { top: false, ox: blk.base.x, oy: blk.base.y, out: [] };
    for (const e of blockEntities(blk)) this.emit(e, ctx);
    const number = this.blocks.length + 1;
    this.blocks.push({
      base: { group: 0, penStyle: 1, penColor: 1, penWidth: 0, layer: 0, gLayer: 0, flag: 0 },
      number,
      referred: 1,
      time: this.time >>> 0,
      name: blk.name,
      entities: ctx.out,
    });
    this.blockNumbers.set(k, number);
    return number;
  }
}

const fmt = (v: number): string => (Math.abs(v) < 1e-9 ? '0' : v.toFixed(3).replace(/\.?0+$/, ''));

/** 文字の角度（度）が 360° の倍数だけ違うだけか */
const sameDegrees = (a: number, b: number): boolean => {
  const d = (((a - b) % 360) + 360) % 360;
  return d < 1e-9 || 360 - d < 1e-9;
};

const mojiSpan = (t: JwwMoji): number => Math.hypot(t.x2 - t.x1, t.y2 - t.y1);

/**
 * 作り直した JWW の記録に、元の記録から Jw_cad だけが使う情報を移す（図形を動かしたときなど）。
 *  - 曲線属性・属性フラグ・線幅（文字では寸法値の設定。線・円弧は今の線の太さから決めたものを使う）
 *  - 文字: 基点の位置。文字と大きさが同じなら文字種・文字幅・間隔も（特殊記号入りの文字の幅を保つ）
 *  - 点: 仮点（印刷しない点）と、矢印などの点の種類
 */
function keepJwwAttrs(m: JwwEntity, x: JwwEntity): void {
  if (m.kind !== x.kind) return;
  m.base.group = x.base.group;
  // 縦字かどうか（0x20）は今の図形に合わせ、ほかの属性は元のものを引き継ぐ
  m.base.flag = m.kind === 'moji' ? (x.base.flag & ~0x20) | (m.base.flag & 0x20) : x.base.flag;
  if (m.kind !== 'sen' && m.kind !== 'enko') m.base.penWidth = x.base.penWidth;
  if (m.kind === 'moji' && x.kind === 'moji') {
    m.base.penStyle = x.base.penStyle;
    const italic = (t: JwwMoji) => Math.floor(t.type / 10000) % 2;
    if (m.text === x.text && Math.abs(m.sizeY - x.sizeY) < 1e-9 && Math.abs(mojiSpan(m) - mojiSpan(x)) < 1e-6 && italic(m) === italic(x)) {
      m.type = x.type;
      m.sizeX = x.sizeX;
      m.spacing = x.spacing;
    }
    if (sameDegrees(m.angle, x.angle)) m.angle = x.angle;
  } else if (m.kind === 'ten' && x.kind === 'ten') {
    m.base.penStyle = x.base.penStyle;
    m.temporary = x.temporary;
    m.code = x.code;
    m.angle = x.angle;
    m.scale = x.scale;
  } else if (m.kind === 'sunpou' && x.kind === 'sunpou') {
    keepJwwAttrs(m.sen, x.sen);
    m.sen.base.penWidth = x.sen.base.penWidth;
    keepJwwAttrs(m.moji, x.moji);
    if (m.senHo1 && x.senHo1) keepJwwAttrs(m.senHo1, x.senHo1);
    if (m.senHo2 && x.senHo2) keepJwwAttrs(m.senHo2, x.senHo2);
    if (m.ten1 && x.ten1) keepJwwAttrs(m.ten1, x.ten1);
    if (m.ten2 && x.ten2) keepJwwAttrs(m.ten2, x.ten2);
    if (m.tenHo1 && x.tenHo1) keepJwwAttrs(m.tenHo1, x.tenHo1);
    if (m.tenHo2 && x.tenHo2) keepJwwAttrs(m.tenHo2, x.tenHo2);
  }
}
