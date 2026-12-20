/**
 * JWW（Jw_cad）読み込み: JWW の図形を共通の図形データに変換する。
 *
 * - 座標: JWW は用紙上の mm（図寸）で持っているので、レイヤグループの縮尺を掛けて実寸（mm）にする。
 *   ブロック定義の中身は図面の主な縮尺で実寸にする（縮尺の違うグループに置いたブロック参照は倍率で調整する）
 * - レイヤー: グループ・レイヤの番号から「0-2_壁」のような名前を付ける（16進数、名前は Jw_cad のレイヤ名）
 * - 色: 線色 1〜8 は AutoCAD の色番号に、SXF 拡張線色・ソリッドの任意色は RGB 色にする
 * - 線種: 図面に保存されている線種パターンから破線を作る
 * - 線の太さ: 線色ごとの印刷線幅（図形の線幅があればそれ）を、いちばん近い線の太さにする（線・円・円弧・楕円）
 * - 寸法: 寸法線と寸法値をまとめた寸法として読む
 * - 円のソリッド（扇形・円環など）: 塗りつぶしのハッチングにする
 */
import { nearestAci } from '../../core/aci.ts';
import { CadDocument, key } from '../../core/document.ts';
import { newId, type Entity, type EntityBase, type HatchEntity } from '../../core/entities.ts';
import { angleOf, DEG, dist, lineLineIntersect, normAngle, TAU, type Vec2 } from '../../core/geometry.ts';
import type { ImportReport } from '../dxf/reader.ts';
import {
  AUX_RGB,
  bitsToPattern,
  colorrefToRgb,
  JW_LINETYPES,
  jwLayerName,
  jwPenWidthMm,
  jwTextSpan,
  jwwEntityKey,
  PEN_TO_ACI,
  sxfLineTypeName,
  textCells,
} from './common.ts';
import { defaultJwwHeader } from './defaults.ts';
import { parseJwc } from './jwc.ts';
import {
  parseJws,
  parseJww,
  type JwsFile,
  type JwwBase,
  type JwwEntity,
  type JwwFile,
  type JwwHeader,
  type JwwMoji,
  type JwwSen,
  type JwwSolid,
  type JwwTen,
} from './format.ts';
import { $t } from '../../i18n/index.ts';
import { lineweightOf } from '../pdf/convert.ts';

/**
 * Jw_cad の図形ファイル（JWS）を開く。JWS には用紙・レイヤ名などの設定がないので、
 * 既定の設定にレイヤグループの縮尺だけを入れて、JWW と同じように変換する。
 * 基準点は doc.sourceExtras.jwsBase（図寸 mm）に残し、JWS で保存し直すときに使う
 */
export function readJws(bytes: Uint8Array, fileName: string): { doc: CadDocument; report: ImportReport } {
  let f: JwsFile;
  try {
    f = parseJws(bytes);
  } catch (e) {
    throw new Error($t`JWS を読めませんでした（${(e as Error).message}）`);
  }
  const header = defaultJwwHeader();
  header.version = f.info.version;
  header.groups.forEach((g, i) => {
    const s = f.info.scales[i];
    g.scale = Number.isFinite(s) && s > 0 ? s : 1;
  });
  // 図形が一番多いレイヤグループを書込みグループにする（JWW で保存し直すときの縮尺になる）
  const per = new Array<number>(16).fill(0);
  for (const e of f.entities) per[e.base.gLayer & 15]++;
  header.writeGroup = per.indexOf(Math.max(...per));
  const r = convertJww({ header, entities: f.entities, blocks: f.blocks, images: [], warnings: f.warnings }, fileName);
  const v = f.info.version;
  r.report.format = $t`JWS（Jw_cad の図形）`;
  r.report.version = $t`版 ${v}（Jw_cad Ver.${(v / 100).toFixed(2)} の形式）`;
  r.doc.sourceExtras.jwsBase = { x: f.info.baseX, y: f.info.baseY };
  return r;
}

/** Jw_cad の DOS 版の図面（JWC）を開く。JWW と同じ形にしてから変換する */
export function readJwc(bytes: Uint8Array, fileName: string): { doc: CadDocument; report: ImportReport } {
  let f: JwwFile;
  try {
    f = parseJwc(bytes);
  } catch (e) {
    throw new Error($t`JWC を読めませんでした（${(e as Error).message}）`);
  }
  const r = convertJww(f, fileName);
  r.report.format = $t`JWC（Jw_cad の DOS 版）`;
  r.report.version = $t`DOS 版の形式`;
  r.report.warnings.push($t`JWC は、保存すると JWW など別の形式になります（JWC での保存には対応していません）`);
  return r;
}

export function readJww(bytes: Uint8Array, fileName: string): { doc: CadDocument; report: ImportReport } {
  let file: JwwFile;
  try {
    file = parseJww(bytes);
  } catch (e) {
    throw new Error($t`JWW を読めませんでした（${(e as Error).message}）`);
  }
  return convertJww(file, fileName);
}

const LABEL: Record<JwwEntity['kind'], string> = {
  sen: $t`線`,
  enko: $t`円・円弧`,
  ten: $t`点`,
  moji: $t`文字`,
  sunpou: $t`寸法`,
  solid: $t`ソリッド`,
  block: $t`ブロック`,
};

export function convertJww(file: JwwFile, fileName: string): { doc: CadDocument; report: ImportReport } {
  return new JwwConverter(file, fileName).run();
}

class JwwConverter {
  private file: JwwFile;
  private h: JwwHeader;
  doc = new CadDocument(false);
  report: ImportReport;
  private ltScale = 1;
  /** ブロック定義の中身に掛ける倍率（図面の主な縮尺。ブロック参照の倍率はその分だけ割る） */
  private blockScale = 1;
  private blockNames = new Map<number, string>();
  private dimCount = 0;

  constructor(file: JwwFile, fileName: string) {
    this.file = file;
    this.h = file.header;
    const v = this.h.version;
    this.report = {
      format: 'JWW',
      version: $t`版 ${v}（Jw_cad Ver.${(v / 100).toFixed(2)} の形式）`,
      encoding: 'shift_jis',
      counts: {},
      unsupported: {},
      warnings: [...file.warnings],
    };
    this.doc.fileName = fileName;
  }

  run(): { doc: CadDocument; report: ImportReport } {
    const { doc, h, file } = this;

    // 線種の尺度: 図形の多いレイヤグループの縮尺を図面全体の線種尺度にする
    const perGroup = new Array<number>(16).fill(0);
    for (const e of file.entities) perGroup[e.base.gLayer & 15]++;
    let main = h.writeGroup & 15;
    for (let g = 0; g < 16; g++) if (perGroup[g] > perGroup[main]) main = g;
    this.ltScale = this.scaleOf(main);
    this.blockScale = this.ltScale;
    doc.header = { acadVer: 'AC1009', codePage: 'ANSI_932', ltScale: this.ltScale, insUnits: 4 };

    // ブロック定義（名前を先に決めてから中身を変換する。ブロックの中のブロック参照があるため）
    for (const d of file.blocks) {
      let name = (d.name.split('@@SfigorgFlag@@')[0] ?? '').trim().replace(/[<>/\\":;?*|,=`]/g, '_');
      if (!name) name = `JWBLOCK${d.number}`;
      let unique = name;
      for (let i = 2; doc.blocks.has(key(unique)) || [...this.blockNames.values()].some((n) => key(n) === key(unique)); i++) {
        unique = `${name}(${i})`;
      }
      this.blockNames.set(d.number, unique);
    }
    for (const d of file.blocks) {
      const name = this.blockNames.get(d.number)!;
      const entities = d.entities.flatMap((e) => this.convert(e, this.blockScale, false));
      doc.blocks.set(key(name), { name, base: { x: 0, y: 0 }, flags: 0, entities });
    }

    for (const e of file.entities) doc.entities.push(...this.convert(e, this.scaleOf(e.base.gLayer), true));

    this.setupLayers();
    doc.sourceExtras.jwwHeader = h;
    doc.sourceExtras.jwwBlockScale = this.blockScale;

    const r = this.report;
    const used = [...new Set(file.entities.map((e) => e.base.gLayer & 15))].sort((a, b) => a - b);
    const scales = [...new Set(used.map((g) => this.scaleOf(g)))];
    if (scales.length === 1 && scales[0] !== 1) {
      r.warnings.push($t`縮尺 1/${fmtScale(scales[0])} の図面です。座標・文字の大きさは実寸（mm）に換算しています`);
    } else if (scales.length > 1) {
      r.warnings.push(
        $t`レイヤグループごとに縮尺が違います（${scales.map((s) => '1/' + fmtScale(s)).join('、')}）。それぞれの縮尺で実寸（mm）に換算しています`,
      );
    }
    const memo = h.memo.replace(/\r?\n/g, ' / ').trim();
    if (memo) r.warnings.push($t`図面のメモ: ${memo}`);
    return { doc, report: r };
  }

  private scaleOf(g: number): number {
    const s = this.h.groups[g & 15]?.scale;
    return s && Number.isFinite(s) && s > 0 ? s : 1;
  }

  private layerOf(b: JwwBase): string {
    const g = b.gLayer & 15;
    const l = b.layer & 15;
    const name = jwLayerName(g, l, this.h.groups[g].layers[l].name);
    this.doc.ensureLayer(name, 7);
    return name;
  }

  /** レイヤーの表示・ロックと、現在のレイヤー */
  private setupLayers(): void {
    const { doc, h } = this;
    const cg = h.writeGroup & 15;
    const cl = h.groups[cg].writeLayer & 15;
    const current = jwLayerName(cg, cl, h.groups[cg].layers[cl].name);
    doc.ensureLayer(current, 7);
    doc.currentLayer = current;
    for (let g = 0; g < 16; g++) {
      const G = h.groups[g];
      for (let l = 0; l < 16; l++) {
        const L = G.layers[l];
        const layer = doc.getLayer(jwLayerName(g, l, L.name));
        if (!layer) continue;
        layer.visible = G.state !== 0 && L.state !== 0;
        layer.locked = G.state === 1 || L.state === 1 || G.protect > 0 || L.protect > 0;
      }
    }
  }

  private colorOf(pen: number): { color: number; trueColor?: number } {
    if (pen === 9) return { color: nearestAci(AUX_RGB), trueColor: AUX_RGB };
    if (pen >= 1 && pen <= 8) return { color: PEN_TO_ACI[pen] };
    if (pen >= 100 && pen <= 356) {
      const c = this.h.sxfPens[pen - 100]?.color;
      if (c !== undefined) return rgbColor(colorrefToRgb(c));
    }
    return { color: 7 };
  }

  /** 線種番号 → 線種名（初めて使うときに線種を登録する） */
  private lineTypeOf(style: number): string {
    const { doc, h } = this;
    let name: string;
    let description: string;
    let pattern: number[];
    if (style >= 2 && style <= 9) {
      ({ name, description } = JW_LINETYPES[style]);
      pattern = bitsToPattern(h.lineTypes[style - 2]);
    } else if (style >= 11 && style <= 15) {
      ({ name, description } = JW_LINETYPES[style]);
      pattern = [];
    } else if (style >= 16 && style <= 19) {
      ({ name, description } = JW_LINETYPES[style]);
      pattern = bitsToPattern(h.doubleLines[style - 16]);
    } else if (style >= 30 && style <= 62 && h.sxfLineParams[style - 30]?.name) {
      const p = h.sxfLineParams[style - 30];
      if (p.segments <= 0 || p.name === 'continuous') return 'CONTINUOUS';
      name = sxfLineTypeName(p.name);
      description = `${p.name}（SXF 線種）`;
      pattern = p.pitch.slice(0, Math.min(10, p.segments)).map((v, i) => (i % 2 === 0 ? v : -v));
    } else return 'CONTINUOUS';
    if (pattern.length === 0) {
      if (style < 11 || style > 15) return 'CONTINUOUS';
    }
    if (!doc.getLineType(name)) doc.lineTypes.set(key(name), { name, description, pattern });
    return name;
  }

  private base(b: JwwBase, s: number, lineType = true): EntityBase {
    const out: EntityBase = {
      id: newId(),
      layer: this.layerOf(b),
      ...this.colorOf(b.penColor),
      lineType: lineType ? this.lineTypeOf(b.penStyle) : 'CONTINUOUS',
      lineTypeScale: s / this.ltScale,
    };
    // 線の太さは線・円・円弧・楕円だけ（文字・点・寸法・ソリッドには付けない）
    if (lineType) {
      const mm = jwPenWidthMm(this.h, b.penColor, b.penWidth);
      if (mm !== undefined) out.lineWeight = lineweightOf(mm);
    }
    return out;
  }

  private count(label: string): void {
    this.report.counts[label] = (this.report.counts[label] ?? 0) + 1;
  }

  /**
   * JWW の図形 1 個 → 共通の図形（0 個以上）。
   * @param s 座標に掛ける倍率（図面の図形ならそのグループの縮尺、ブロック定義の中なら図面の主な縮尺）
   */
  private convert(e: JwwEntity, s: number, top: boolean): Entity[] {
    const P = (x: number, y: number): Vec2 => ({ x: x * s, y: y * s });
    const out = this.convertInner(e, s, P);
    if (top && out.length) this.count(LABEL[e.kind]);
    // 元の記録を残す（JWW に保存し直すとき、変わっていなければそのまま書き戻す）
    if (out.length === 1) out[0].jwwSource = { record: e, key: jwwEntityKey(out[0]) };
    return out;
  }

  private convertInner(e: JwwEntity, s: number, P: (x: number, y: number) => Vec2): Entity[] {
    switch (e.kind) {
      case 'sen':
        return [this.line(e, s, P)];
      case 'enko': {
        const base = this.base(e.base, s);
        const c = P(e.cx, e.cy);
        const r = Math.abs(e.r) * s;
        const full = e.full !== 0 || Math.abs(e.sweep) >= TAU - 1e-9;
        const f = e.flatness > 0 ? e.flatness : 1;
        if (Math.abs(f - 1) < 1e-9) {
          if (full) return [{ ...base, type: 'circle', c, r }];
          let a0 = e.tilt + e.start;
          let a1 = a0 + e.sweep;
          if (e.sweep < 0) [a0, a1] = [a1, a0];
          return [{ ...base, type: 'arc', c, r, a0: normAngle(a0), a1: normAngle(a1) }];
        }
        // 楕円: 横半径 r、縦半径 r×扁平率 の楕円を傾き角だけ回したもの。開始角・円弧角は楕円の媒介変数の角度
        let major: Vec2 = { x: r * Math.cos(e.tilt), y: r * Math.sin(e.tilt) };
        let ratio = f;
        let t0 = e.start;
        if (f > 1) {
          // 縦のほうが長いときは、長軸を 90° 回した向きに取り直す
          major = { x: r * f * Math.cos(e.tilt + Math.PI / 2), y: r * f * Math.sin(e.tilt + Math.PI / 2) };
          ratio = 1 / f;
          t0 -= Math.PI / 2;
        }
        let t1 = t0 + e.sweep;
        if (e.sweep < 0) [t0, t1] = [t1, t0];
        if (full) [t0, t1] = [0, TAU];
        return [{ ...base, type: 'ellipse', c, major, ratio, t0, t1 }];
      }
      case 'ten':
        return [this.point(e, s, P)];
      case 'moji': {
        const t = this.text(e, s, P);
        return t ? [t] : [];
      }
      case 'sunpou':
        return this.dimension(e, s, P);
      case 'solid':
        return this.solid(e, s, P);
      case 'block': {
        const name = this.blockNames.get(e.number);
        if (!name) {
          this.report.unsupported[$t`定義のないブロック`] = (this.report.unsupported[$t`定義のないブロック`] ?? 0) + 1;
          return [];
        }
        return [
          {
            ...this.base(e.base, s, false),
            type: 'insert',
            block: name,
            p: P(e.x, e.y),
            sx: (e.scaleX * s) / this.blockScale,
            sy: (e.scaleY * s) / this.blockScale,
            rotation: e.rotation,
            cols: 1,
            rows: 1,
            colSpacing: 0,
            rowSpacing: 0,
            attribs: [],
          },
        ];
      }
    }
  }

  private line(e: JwwSen, s: number, P: (x: number, y: number) => Vec2): Entity {
    return { ...this.base(e.base, s), type: 'line', p1: P(e.x1, e.y1), p2: P(e.x2, e.y2) };
  }

  private point(e: JwwTen, s: number, P: (x: number, y: number) => Vec2): Entity {
    return { ...this.base(e.base, s, false), type: 'point', p: P(e.x, e.y) };
  }

  private text(e: JwwMoji, s: number, P: (x: number, y: number) => Vec2): Entity | null {
    if (e.text.startsWith('^@')) {
      // 画像の貼り付けなど、Jw_cad の特別な文字
      this.report.unsupported[$t`画像など`] = (this.report.unsupported[$t`画像など`] ?? 0) + 1;
      return null;
    }
    const p = P(e.x1, e.y1);
    const height = e.sizeY * s;
    // 文字の幅: Jw_cad の始点〜終点の長さ（文字間隔を含む）に合うように幅の比率を決める
    let wf = e.sizeY > 0 ? e.sizeX / e.sizeY : 1;
    const cells = textCells(e.text);
    const span = dist({ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 });
    if (cells > 0 && e.sizeY > 0 && span > 1e-9) {
      const fit = span / (e.sizeY * cells);
      if (fit > 0.05 && fit < 20) wf = fit;
    } else if (cells > 0 && e.sizeY > 0) {
      wf = jwTextSpan(e.text, e.sizeX, e.spacing) / (e.sizeY * cells) || wf;
    }
    const italic = Math.floor(e.type / 10000) % 2 === 1;
    return {
      ...this.base(e.base, s, false),
      type: 'text',
      p,
      height,
      rotation: normAngle(e.angle * DEG),
      // 縦字（Jw_cad は角度 -90° で、始点から終点へ下向きに保存する。@ 付きフォントと同じ形）
      ...(e.base.flag & 0x20 ? { vertical: 'font' as const } : {}),
      value: e.text,
      widthFactor: wf,
      oblique: italic ? 15 * DEG : 0,
      hAlign: 0,
      vAlign: 0,
      // 文字スタイル名に Jw_cad のフォント名を入れておく（JWW に保存し直すときに使う）
      style: e.font || 'STANDARD',
    };
  }

  /** 寸法: 寸法線と寸法値（SXF 形式なら補助線と点も）を無名ブロックにまとめた寸法にする */
  private dimension(e: Extract<JwwEntity, { kind: 'sunpou' }>, s: number, P: (x: number, y: number) => Vec2): Entity[] {
    const parts: Entity[] = [this.line(e.sen, s, P)];
    const t = this.text(e.moji, s, P);
    if (t) parts.push(t);
    if (e.sxfMode) {
      for (const aux of [e.senHo1, e.senHo2]) {
        if (aux && (aux.x1 !== aux.x2 || aux.y1 !== aux.y2)) parts.push(this.line(aux, s, P));
      }
      for (const pt of [e.ten1, e.ten2, e.tenHo1, e.tenHo2]) if (pt) parts.push(this.point(pt, s, P));
    }
    let name: string;
    do name = `*D${++this.dimCount}`;
    while (this.doc.blocks.has(key(name)));
    this.doc.blocks.set(key(name), { name, base: { x: 0, y: 0 }, flags: 1, entities: parts });
    const p1 = P(e.sen.x1, e.sen.y1);
    const p2 = P(e.sen.x2, e.sen.y2);
    return [
      {
        ...this.base(e.sen.base, s, false),
        type: 'dimension',
        block: name,
        dimType: 0,
        defPoint: p2,
        textPoint: t && t.type === 'text' ? t.p : p2,
        p13: p1,
        p14: p2,
        p15: { x: 0, y: 0 },
        angle: angleOf(p1, p2),
        text: e.moji.text,
        measurement: dist(p1, p2),
        style: 'STANDARD',
      },
    ];
  }

  private solid(e: JwwSolid, s: number, P: (x: number, y: number) => Vec2): Entity[] {
    const color = e.base.penColor === 10 && e.color !== undefined ? rgbColor(colorrefToRgb(e.color)) : this.colorOf(e.base.penColor);
    const base = { ...this.base(e.base, s, false), ...color };
    if (e.base.penStyle >= 101) {
      const loops = circleSolidLoops(e).map((loop) => loop.map((q) => P(q.x, q.y)));
      if (!loops.length) {
        this.report.unsupported[$t`円周ソリッド`] = (this.report.unsupported[$t`円周ソリッド`] ?? 0) + 1;
        return [];
      }
      const hatch: HatchEntity = {
        ...base,
        type: 'hatch',
        pattern: 'SOLID',
        solid: true,
        loops,
        patternLines: [],
        patternAngle: 0,
        patternScale: 1,
      };
      return [hatch];
    }
    // 四角形は「始点→終点→第2点→第3点」の順に囲む。共通データは DXF の SOLID と同じ 1-2-4-3 の順で描くので並べ替える
    return [{ ...base, type: 'solid', pts: [P(e.x1, e.y1), P(e.x4, e.y4), P(e.x3, e.y3), P(e.x2, e.y2)] }];
  }
}

const fmtScale = (s: number): string => (Number.isInteger(s) ? String(s) : s.toFixed(3).replace(/\.?0+$/, ''));

/** RGB 色。白と黒は背景に合わせて白黒が入れ替わる 7 番にする */
function rgbColor(rgb: number): { color: number; trueColor?: number } {
  if (rgb === 0 || rgb === 0xffffff) return { color: 7 };
  return { color: nearestAci(rgb), trueColor: rgb };
}

/**
 * 円のソリッド（線種番号 101 以上）の塗りつぶし範囲（用紙上の座標）。
 * 101: 円・扇形・弓形・外側円弧、105/106: 円環、111: 円周（未対応で空を返す）
 */
export function circleSolidLoops(e: JwwSolid): Vec2[][] {
  const cx = e.x1, cy = e.y1;
  const r = Math.abs(e.x4);
  const f = e.y4 > 0 ? e.y4 : 1;
  const tilt = e.x2, start = e.y2, sweep = e.x3, mode = e.y3;
  const style = e.base.penStyle;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const pt = (rx: number, ry: number, t: number): Vec2 => {
    const x = rx * Math.cos(t), y = ry * Math.sin(t);
    return { x: cx + x * ct - y * st, y: cy + x * st + y * ct };
  };
  const full = Math.abs(sweep) >= TAU - 1e-9;
  const arc = (rx: number, ry: number, t0: number, sw: number): Vec2[] => {
    const n = Math.max(8, Math.ceil((Math.abs(sw) / TAU) * 96));
    return Array.from({ length: n + 1 }, (_, i) => pt(rx, ry, t0 + (sw * i) / n));
  };
  const ring = (rx: number, ry: number) => arc(rx, ry, 0, TAU).slice(0, -1);
  switch (style) {
    case 101: {
      if (mode === 100 || full) return [ring(r, r * f)];
      const a = arc(r, r * f, start, sweep);
      if (mode === 0) return [[{ x: cx, y: cy }, ...a]];
      if (mode === -1) {
        // 外側円弧: 円弧と、両端の接線で囲まれた部分
        const d = (t: number): Vec2 => {
          const x = -r * Math.sin(t), y = r * f * Math.cos(t);
          return { x: x * ct - y * st, y: x * st + y * ct };
        };
        const p0 = a[0], p1 = a[a.length - 1];
        const d0 = d(start), d1 = d(start + sweep);
        const X = lineLineIntersect(p0, { x: p0.x + d0.x, y: p0.y + d0.y }, p1, { x: p1.x + d1.x, y: p1.y + d1.y });
        return [X ? [...a, X] : a];
      }
      return [a];
    }
    case 105:
    case 106: {
      const ri = Math.abs(mode);
      const rxi = ri;
      const ryi = style === 105 ? ri * f : Math.max(0, r * f - (r - ri));
      if (full) return [ring(r, r * f), ring(rxi, ryi)];
      return [[...arc(r, r * f, start, sweep), ...arc(rxi, ryi, start, sweep).reverse()]];
    }
    default:
      return [];
  }
}
