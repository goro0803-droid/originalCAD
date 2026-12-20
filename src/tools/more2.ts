/**
 * 0.14.0 で足したコマンド。
 * 編集: 部分削除・点で分割・ストレッチ・結合・長さ変更・重複の削除 /
 * 作図: 等分割・計測・ドーナツ・ブロック作成・ブロック挿入 /
 * レイヤー: 非表示・フリーズ・ロック・ロック解除・現在に・選んだもの以外を非表示・すべて表示・すべて解凍・現在のレイヤーへ /
 * 選択: 類似オブジェクトの選択 / クリップボード: コピー・貼り付け
 */
import { boxFromPoints, boxValid, type BBox } from '../core/bbox.ts';
import type { BlockDef, CadDocument, Layer } from '../core/document.ts';
import { key } from '../core/document.ts';
import { ATT_VERIFY, cloneEntity, type Entity, type InsertEntity } from '../core/entities.ts';
import { dist, sub, translate, type Vec2 } from '../core/geometry.ts';
import {
  breakEntity,
  dividePoints,
  donutVertices,
  joinEntities,
  lengthenEntity,
  measurePoints,
  overkill,
  pathOf,
  pointAtLength,
  stretchEntities,
  type LengthenMode,
} from '../core/modify2.ts';
import { entitiesBBox } from '../core/prims.ts';
import { transformEntity } from '../core/transform.ts';
import { askedAttDefs, attDefsOf, makeAttribs, promptOf } from '../core/attdef.ts';
import { parseNumber } from './input.ts';
import { num, SelectFirstTool } from './more.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

const PREVIEW_LIMIT = 300;

// ===========================================================================
// 部分削除（BREAK）・点で分割（BREAKATPOINT）
// ===========================================================================

export class BreakTool extends Tool {
  readonly label: string;
  private atPoint: boolean;
  private phase: 'select' | 'first' | 'second' = 'select';
  private target: Entity | null = null;
  private p1: Vec2 | null = null;

  constructor(host: Host, atPoint: boolean) {
    super(host);
    this.atPoint = atPoint;
    this.label = atPoint ? $t`点で分割` : $t`部分削除`;
  }

  prompt(): string {
    if (this.phase === 'select') return this.atPoint ? $t`分ける図形を選択:` : $t`部分削除する図形を選択（選んだ位置が 1 点目）:`;
    if (this.phase === 'first') return this.atPoint ? $t`分ける点を指定:` : $t`1 点目を指定:`;
    return $t`2 点目を指定 [1 点目を指定し直す(F)]（同じ点なら 2 つに分けます）:`;
  }

  point(p: Vec2): void {
    if (this.phase === 'select') {
      const e = this.host.pick(p);
      if (!e) return;
      if (!pathOf(e) || e.type === 'ellipse' || e.type === 'spline') {
        this.host.log($t`部分削除できるのは線・円弧・円・ポリラインです`);
        return;
      }
      this.target = e;
      this.host.setSelection([e.id]);
      if (this.atPoint) this.phase = 'first';
      else {
        this.p1 = p;
        this.phase = 'second';
      }
      this.refresh();
      return;
    }
    if (this.phase === 'first') {
      this.p1 = p;
      if (this.atPoint) {
        this.finish(p, p);
        return;
      }
      this.phase = 'second';
      this.refresh();
      return;
    }
    this.finish(this.p1!, p);
  }

  private finish(a: Vec2, b: Vec2): void {
    const e = this.target!;
    const r = breakEntity(e, a, b);
    if (typeof r === 'string') {
      this.host.log(r);
      return;
    }
    this.host.commit(this.label, (ed) => {
      if (r.length) ed.replace([[e, r[0]]]);
      else ed.remove(e);
      if (r.length > 1) ed.add(...r.slice(1));
    });
    this.host.setSelection([]);
    this.host.lastPoint = b;
    this.host.endTool();
  }

  input(text: string): boolean {
    if (this.phase === 'second' && text.trim().toUpperCase() === 'F') {
      this.phase = 'first';
      this.refresh();
      return true;
    }
    return false;
  }

  base(): Vec2 | null {
    return this.phase === 'second' ? this.p1 : null;
  }

  wantsPoint(): boolean {
    return this.phase !== 'select';
  }
}

// ===========================================================================
// ストレッチ（STRETCH）
// ===========================================================================

export class StretchTool extends Tool {
  readonly label = $t`ストレッチ`;
  private c1: Vec2 | null = null;
  private box: BBox | null = null;
  private targets: Entity[] = [];
  private basePt: Vec2 | null = null;

  prompt(): string {
    if (!this.c1) return $t`伸ばす部分を交差窓で囲む: 1 つ目の角を指定:`;
    if (!this.box) return $t`もう一方の角を指定:`;
    if (!this.basePt) return $t`基点を指定:`;
    return $t`目的点を指定:`;
  }

  point(p: Vec2): void {
    if (!this.c1) {
      this.c1 = p;
      this.refresh();
      return;
    }
    if (!this.box) {
      if (Math.abs(p.x - this.c1.x) < 1e-9 || Math.abs(p.y - this.c1.y) < 1e-9) return;
      const box = boxFromPoints(this.c1, p);
      const list = stretchEntities(this.host.selectableEntities(), box, { x: 0, y: 0 }, this.host.doc, this.host.settings.dim);
      this.targets = list.map(([e]) => e);
      if (!this.targets.length) {
        this.host.log($t`窓にかかる図形がありません`);
        this.c1 = null;
        this.refresh();
        return;
      }
      this.box = box;
      this.host.setSelection(this.targets.map((e) => e.id));
      this.host.log($t`${this.targets.length} 個の図形が窓にかかっています`);
      this.refresh();
      return;
    }
    if (!this.basePt) {
      this.basePt = p;
      this.refresh();
      return;
    }
    const d = sub(p, this.basePt);
    const pairs = stretchEntities(this.targets, this.box, d, this.host.doc, this.host.settings.dim);
    if (pairs.length) this.host.commit($t`ストレッチ`, (ed) => ed.replace(pairs));
    this.host.setSelection([]);
    this.host.lastPoint = p;
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (this.c1 && !this.box) {
      const a = this.c1;
      const vertices = [
        { x: a.x, y: a.y, bulge: 0 },
        { x: p.x, y: a.y, bulge: 0 },
        { x: p.x, y: p.y, bulge: 0 },
        { x: a.x, y: p.y, bulge: 0 },
      ];
      return [{ ...this.host.newBase(), type: 'polyline', vertices, closed: true, width: 0, lineType: 'DASHED' }];
    }
    if (this.box && this.basePt) {
      const d = sub(p, this.basePt);
      return stretchEntities(this.targets.slice(0, PREVIEW_LIMIT), this.box, d, this.host.doc, this.host.settings.dim).map(([, n]) => n);
    }
    return [];
  }

  base(): Vec2 | null {
    return this.basePt ?? (this.box ? null : this.c1);
  }

  cancel(): void {
    this.host.setSelection([]);
    this.host.endTool();
  }
}

// ===========================================================================
// 結合（JOIN）
// ===========================================================================

export class JoinTool extends SelectFirstTool {
  readonly label = $t`結合`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const r = joinEntities(this.host.selectedEntities());
    if (typeof r === 'string') this.host.log(r);
    else {
      this.host.commit($t`結合`, (ed) => {
        ed.remove(...r.remove);
        ed.add(...r.add);
      });
      this.host.setSelection(r.add.map((e) => e.id));
      this.host.log($t`${r.remove.length} 個の図形を ${r.add.length} 個にまとめました${r.skipped ? $t`（つなげなかった図形 ${r.skipped} 個はそのまま）` : ''}`);
    }
    this.host.endTool();
  }
}

// ===========================================================================
// 長さ変更（LENGTHEN）
// ===========================================================================

export class LengthenTool extends Tool {
  readonly label = $t`長さ変更`;
  private static mode: LengthenMode = { k: 'delta', v: 10 };
  private asking: LengthenMode['k'] | null = null;

  prompt(): string {
    if (this.asking === 'delta') return $t`増やす長さを入力（マイナスで縮める） <${num(LengthenTool.modeValue('delta'))}>:`;
    if (this.asking === 'total') return $t`全体の長さを入力 <${num(LengthenTool.modeValue('total'))}>:`;
    if (this.asking === 'percent') return $t`元の長さに対するパーセントを入力 <${num(LengthenTool.modeValue('percent'))}>:`;
    const m = LengthenTool.mode;
    const now = m.k === 'delta' ? $t`増分 ${num(m.v)}` : m.k === 'total' ? $t`全体 ${num(m.v)}` : `${num(m.v)} %`;
    return $t`長さを変える線・円弧の端の近くをクリック [増分(DE)/全体(T)/パーセント(P)] <今: ${now}> <終了=Enter>:`;
  }

  private static modeValue(k: LengthenMode['k']): number {
    const m = LengthenTool.mode;
    if (m.k === k) return m.v;
    return k === 'delta' ? 10 : k === 'total' ? 100 : 100;
  }

  input(text: string): boolean {
    const t = text.normalize('NFKC').trim().toUpperCase();
    if (!this.asking) {
      const k = t === 'DE' ? 'delta' : t === 'T' ? 'total' : t === 'P' ? 'percent' : null;
      if (!k) return false;
      this.asking = k;
      this.refresh();
      return true;
    }
    const v = parseNumber(text);
    if (v === null || (this.asking !== 'delta' && v <= 0)) {
      this.host.log(this.asking === 'delta' ? $t`数を入力してください` : $t`0 より大きい数を入力してください`);
      return true;
    }
    LengthenTool.mode = { k: this.asking, v };
    this.asking = null;
    this.refresh();
    return true;
  }

  enter(): void {
    if (this.asking) {
      LengthenTool.mode = { k: this.asking, v: LengthenTool.modeValue(this.asking) };
      this.asking = null;
      this.refresh();
    } else this.host.endTool();
  }

  point(p: Vec2): void {
    if (this.asking) return;
    const e = this.host.pick(p);
    if (!e) return;
    const r = lengthenEntity(e, p, LengthenTool.mode);
    if (typeof r === 'string') this.host.log(r);
    else this.host.commit($t`長さ変更`, (ed) => ed.replace([[e, r]]));
  }

  wantsPoint(): boolean {
    return false;
  }
}

// ===========================================================================
// 等分割（DIVIDE）・計測（MEASURE）
// ===========================================================================

export class DivideTool extends Tool {
  readonly label: string;
  private measure: boolean;
  private target: Entity | null = null;
  private pickAt: Vec2 | null = null;
  private static count = 5;
  private static step = 100;

  constructor(host: Host, measure: boolean) {
    super(host);
    this.measure = measure;
    this.label = measure ? $t`計測` : $t`等分割`;
  }

  prompt(): string {
    if (!this.target) return this.measure ? $t`計測する図形を、測り始める端の近くで選択:` : $t`等分割する図形を選択:`;
    return this.measure ? $t`間隔を入力 <${num(DivideTool.step)}>:` : $t`分ける数を入力 <${DivideTool.count}>:`;
  }

  point(p: Vec2): void {
    if (this.target) return;
    const e = this.host.pick(p);
    if (!e) return;
    if (!pathOf(e, true)) {
      this.host.log($t`線・円弧・円・ポリライン・楕円・スプラインを選んでください`);
      return;
    }
    this.target = e;
    this.pickAt = p;
    this.host.setSelection([e.id]);
    this.refresh();
  }

  input(text: string): boolean {
    if (!this.target) return false;
    const v = parseNumber(text);
    if (this.measure) {
      if (v === null || v <= 0) {
        this.host.log($t`0 より大きい数を入力してください`);
        return true;
      }
      DivideTool.step = v;
    } else {
      if (v === null || !Number.isInteger(v) || v < 2 || v > 32767) {
        this.host.log($t`2 〜 32767 の整数を入力してください`);
        return true;
      }
      DivideTool.count = v;
    }
    this.finish();
    return true;
  }

  enter(): void {
    if (this.target) this.finish();
    else this.host.endTool();
  }

  private finish(): void {
    const e = this.target!;
    const path = pathOf(e, true)!;
    let marks;
    if (this.measure) {
      // 選んだ位置に近い方の端から測る
      const start = pointAtLength(path, 0).p;
      const end = pointAtLength(path, path.length).p;
      const fromEnd = !path.closed && dist(this.pickAt!, end) < dist(this.pickAt!, start);
      marks = measurePoints(path, DivideTool.step, fromEnd);
    } else marks = dividePoints(path, DivideTool.count);
    if (!marks.length) {
      this.host.log($t`置く点がありません（間隔が図形の長さより長い）`);
      this.host.endTool();
      return;
    }
    const made: Entity[] = marks.map((m) => ({ ...this.host.newBase(), type: 'point', p: m.p }));
    this.host.commit(this.label, (ed) => ed.add(...made));
    this.host.setSelection(made.map((x) => x.id));
    this.host.log($t`${made.length} 個の点を置きました（点は PO と同じ図形。スナップの「点」で使えます）`);
    this.host.endTool();
  }

  wantsPoint(): boolean {
    return false;
  }
}

// ===========================================================================
// ドーナツ（DONUT）
// ===========================================================================

export class DonutTool extends Tool {
  readonly label = $t`ドーナツ`;
  private static inner = 0.5;
  private static outer = 1;
  private phase: 'inner' | 'outer' | 'center' = 'inner';

  prompt(): string {
    if (this.phase === 'inner') return $t`内側の直径を入力 <${num(DonutTool.inner)}>:`;
    if (this.phase === 'outer') return $t`外側の直径を入力 <${num(DonutTool.outer)}>:`;
    return $t`中心を指定 <終了=Enter>:`;
  }

  input(text: string): boolean {
    if (this.phase === 'center') return false;
    const v = parseNumber(text);
    if (v === null || v < 0 || (this.phase === 'outer' && v <= DonutTool.inner)) {
      this.host.log(this.phase === 'outer' ? $t`内側の直径より大きい数を入力してください` : $t`0 以上の数を入力してください`);
      return true;
    }
    if (this.phase === 'inner') DonutTool.inner = v;
    else DonutTool.outer = v;
    this.next();
    return true;
  }

  private next(): void {
    if (this.phase === 'inner') this.phase = 'outer';
    else if (this.phase === 'outer') {
      if (DonutTool.outer <= DonutTool.inner) {
        this.host.log($t`外側の直径は内側より大きくしてください`);
        return;
      }
      this.phase = 'center';
    }
    this.refresh();
  }

  enter(): void {
    if (this.phase === 'center') this.host.endTool();
    else this.next();
  }

  private make(c: Vec2): Entity {
    const { vertices, width } = donutVertices(c, DonutTool.inner, DonutTool.outer);
    return { ...this.host.newBase(), type: 'polyline', vertices, closed: true, width };
  }

  point(p: Vec2): void {
    if (this.phase !== 'center') return;
    const e = this.make(p);
    this.host.commit($t`ドーナツ`, (ed) => ed.add(e));
    this.host.lastPoint = p;
  }

  preview(p: Vec2): Entity[] {
    return this.phase === 'center' ? [this.make(p)] : [];
  }

  wantsPoint(): boolean {
    return this.phase === 'center';
  }
}

// ===========================================================================
// ブロック作成（BLOCK）・挿入（INSERT）
// ===========================================================================

const BAD_NAME = /[<>/\\":;?*|,=`]/;

/** 図面の中の、挿入に使えるブロック（無名・外部参照・レイアウト用を除く） */
export function userBlocks(doc: CadDocument): BlockDef[] {
  return [...doc.blocks.values()].filter((b) => !b.name.startsWith('*') && !b.xref && !(b.flags & 4) && !b.name.includes('|')).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}

/** ブロックの中身にする図形（空間の印を外し、新しい ID） */
function forBlock(e: Entity): Entity {
  const c = cloneEntity(e, false);
  delete c.paperSpace;
  delete c.layout;
  return c;
}

export class BlockTool extends Tool {
  readonly label = $t`ブロック作成`;
  private phase: 'name' | 'base' | 'objects' = 'name';
  private name = '';
  private basePt: Vec2 | null = null;
  acceptsSpace = true;

  prompt(): string {
    if (this.phase === 'name') return $t`ブロック名を入力:`;
    if (this.phase === 'base') return $t`「${this.name}」の基点を指定:`;
    return '';
  }

  start(): void {
    this.refresh();
  }

  input(text: string): boolean {
    if (this.phase !== 'name') return false;
    const n = text.normalize('NFKC').trim();
    if (!n || BAD_NAME.test(n) || n.startsWith('*') || n.length > 255) {
      this.host.log($t`ブロック名に使えない文字があります（< > / \\ " : ; ? * | , = \` は使えません）`);
      return true;
    }
    if (this.host.doc.getBlock(n)) {
      this.host.log($t`「${n}」という名前のブロックはもうあります。別の名前を入力してください`);
      return true;
    }
    this.name = n;
    this.phase = 'base';
    this.acceptsSpace = false;
    this.refresh();
    return true;
  }

  point(p: Vec2): void {
    if (this.phase !== 'base') return;
    this.basePt = p;
    this.phase = 'objects';
    if (this.host.selection.size) this.finish();
    else {
      this.selecting = true;
      this.host.setPrompt($t`${this.label}: ブロックにする図形を選択（Enter で確定）:`);
    }
  }

  selectionDone(): void {
    if (!this.host.selection.size) {
      this.host.log($t`図形が選択されていません`);
      this.host.endTool();
      return;
    }
    this.selecting = false;
    this.finish();
  }

  enter(): void {
    if (this.selecting) this.selectionDone();
    else this.host.endTool();
  }

  private finish(): void {
    const sel = this.host.selectedEntities().filter((e) => e.type !== 'viewport');
    if (!sel.length) {
      this.host.log($t`ブロックにできる図形がありません`);
      this.host.endTool();
      return;
    }
    const blk: BlockDef = { name: this.name, base: this.basePt!, flags: 0, entities: sel.map(forBlock) };
    const ins: InsertEntity = { ...insertOf(this.host, this.name, this.basePt!, 1, 0), layer: sel[0].layer };
    // 属性定義があれば、置き換えたブロック参照には既定値の属性を付ける
    ins.attribs = makeAttribs(this.host.doc, ins, undefined, blk);
    this.host.commit($t`ブロック作成`, (ed) => {
      ed.setBlock(this.name, blk);
      ed.remove(...sel);
      ed.add(ins);
    });
    this.host.setSelection([ins.id]);
    this.host.log($t`ブロック「${this.name}」を作り、選んだ ${sel.length} 個の図形をブロック参照に置き換えました（I で挿入できます）`);
    this.host.endTool();
  }
}

function insertOf(h: Host, block: string, p: Vec2, scale: number, rotation: number): InsertEntity {
  return {
    ...h.newBase(),
    type: 'insert',
    block,
    p,
    sx: scale,
    sy: scale,
    rotation,
    cols: 1,
    rows: 1,
    colSpacing: 0,
    rowSpacing: 0,
    attribs: [],
  };
}

const DEG = Math.PI / 180;

export class InsertTool extends Tool {
  readonly label = $t`ブロック挿入`;
  private block: string | null = null;
  private static scale = 1;
  private static rotation = 0;
  private mode: 'point' | 'scale' | 'rotation' = 'point';
  /** 属性の値を入れる画面を開いている */
  private busy = false;
  /** 打ち切られた（別のコマンドなど）。画面を閉じたあとに挿入しない */
  private gone = false;
  acceptsSpace = true;

  abandon(): void {
    this.gone = true;
  }

  start(): void {
    const list = userBlocks(this.host.doc);
    if (!list.length) {
      this.host.log($t`この図面にはブロックがありません。B（ブロック作成）で作れます`);
      this.host.endTool();
      return;
    }
    this.host.log($t`ブロック: ${list.map((b) => b.name).join('、')}`);
    if (list.length === 1) this.block = list[0].name;
    this.acceptsSpace = !this.block;
    this.refresh();
  }

  prompt(): string {
    if (!this.block) return $t`ブロック名を入力:`;
    if (this.mode === 'scale') return $t`尺度を入力 <${num(InsertTool.scale)}>:`;
    if (this.mode === 'rotation') return $t`回転角度を入力（度） <${num(InsertTool.rotation / DEG)}>:`;
    return $t`「${this.block}」の挿入点を指定 [尺度(S)/回転(R)/ブロック名(N)] <終了=Enter>:`;
  }

  input(text: string): boolean {
    const t = text.normalize('NFKC').trim();
    if (!this.block) {
      const b = this.host.doc.getBlock(t);
      if (!b || !userBlocks(this.host.doc).includes(b)) {
        this.host.log($t`「${t}」というブロックはありません`);
        return true;
      }
      this.block = b.name;
      this.acceptsSpace = false;
      this.refresh();
      return true;
    }
    if (this.mode === 'point') {
      const u = t.toUpperCase();
      if (u === 'S') this.mode = 'scale';
      else if (u === 'R') this.mode = 'rotation';
      else if (u === 'N') {
        this.block = null;
        this.acceptsSpace = true;
      } else return false;
      this.refresh();
      return true;
    }
    const v = parseNumber(t);
    if (v === null || (this.mode === 'scale' && v <= 0)) {
      this.host.log(this.mode === 'scale' ? $t`0 より大きい数を入力してください` : $t`数を入力してください`);
      return true;
    }
    if (this.mode === 'scale') InsertTool.scale = v;
    else InsertTool.rotation = v * DEG;
    this.mode = 'point';
    this.refresh();
    return true;
  }

  point(p: Vec2): void {
    if (!this.block || this.mode !== 'point' || this.busy) return;
    const block = this.block;
    const e = insertOf(this.host, block, p, InsertTool.scale, InsertTool.rotation);
    const put = (): void => {
      this.host.commit($t`ブロック挿入`, (ed) => ed.add(e));
      this.host.lastPoint = p;
    };
    const defs = attDefsOf(this.host.doc, block);
    const asked = askedAttDefs(defs);
    if (!asked.length || !this.host.attribDialog) {
      // 属性がない・聞く属性がない（プリセット・画面なし）ときは既定値
      e.attribs = makeAttribs(this.host.doc, e);
      put();
      return;
    }
    this.busy = true;
    const dialog = this.host.attribDialog.bind(this.host);
    void (async () => {
      let vals = await dialog(
        $t`属性の値（ブロック「${block}」）`,
        asked.map((d) => ({ tag: d.tag ?? '', prompt: promptOf(d), value: d.value })),
      );
      // 確認（VERIFY）の属性は、入れた値をもう一度確かめる（AutoCAD と同じ）
      const verify = vals ? asked.map((d, i) => [d, i] as const).filter(([d]) => d.attdef.flags & ATT_VERIFY) : [];
      if (vals && verify.length && !this.gone) {
        const again = await dialog(
          $t`属性の値の確認（ブロック「${block}」）`,
          verify.map(([d, i]) => ({ tag: d.tag ?? '', prompt: $t`${promptOf(d)}（確認）`, value: vals![i] })),
        );
        if (again) {
          const next = [...vals];
          verify.forEach(([, i], k) => (next[i] = again[k]));
          vals = next;
        } else vals = null;
      }
      this.busy = false;
      if (this.gone) return;
      if (!vals) {
        this.host.log($t`挿入を取り消しました`);
        return;
      }
      const byId = new Map(asked.map((d, i) => [d.id, vals![i]]));
      e.attribs = makeAttribs(this.host.doc, e, (d) => byId.get(d.id));
      put();
    })();
  }

  preview(p: Vec2): Entity[] {
    if (!this.block || this.mode !== 'point' || this.busy) return [];
    const e = insertOf(this.host, this.block, p, InsertTool.scale, InsertTool.rotation);
    e.attribs = makeAttribs(this.host.doc, e);
    return [e];
  }

  enter(): void {
    if (this.block && this.mode !== 'point') {
      this.mode = 'point';
      this.refresh();
    } else this.host.endTool();
  }

  wantsPoint(): boolean {
    return !!this.block && this.mode === 'point';
  }
}

// ===========================================================================
// レイヤーの操作
// ===========================================================================

type LayerPick = 'off' | 'freeze' | 'lock' | 'unlock' | 'current';

const LAYER_PICK_LABEL: Record<LayerPick, string> = {
  off: $t`レイヤー非表示`,
  freeze: $t`レイヤーフリーズ`,
  lock: $t`レイヤーロック`,
  unlock: $t`レイヤーロック解除`,
  current: $t`図形のレイヤーを現在に`,
};

/** 図形をクリックして、そのレイヤーを非表示・フリーズ・ロック・ロック解除・現在にする */
export class LayerPickTool extends Tool {
  readonly label: string;
  private kind: LayerPick;

  constructor(host: Host, kind: LayerPick) {
    super(host);
    this.kind = kind;
    this.label = LAYER_PICK_LABEL[kind];
  }

  start(): void {
    // 先に図形を選んであれば、それらのレイヤーに使う
    const sel = this.host.selectedEntities();
    if (sel.length) {
      for (const n of new Set(sel.map((e) => e.layer))) this.apply(n);
      this.host.setSelection([]);
      this.host.endTool();
      return;
    }
    this.refresh();
  }

  prompt(): string {
    return this.kind === 'current' ? $t`現在のレイヤーにする図形を選択:` : this.kind === 'unlock' ? $t`ロックを解除するレイヤーの図形を選択 <終了=Enter>:` : $t`対象のレイヤーの図形を選択 <終了=Enter>:`;
  }

  point(p: Vec2): void {
    const e = this.kind === 'unlock' ? this.host.pickVisible(p) : this.host.pick(p);
    if (!e) return;
    this.apply(e.layer);
    if (this.kind === 'current') this.host.endTool();
  }

  private apply(name: string): void {
    const doc = this.host.doc;
    const L = doc.getLayer(name);
    if (!L) return;
    const isCur = key(L.name) === key(doc.currentLayer);
    if (this.kind === 'current') {
      this.host.setCurrentLayer(L.name);
      this.host.log($t`現在のレイヤーを「${L.name}」にしました`);
      return;
    }
    if (this.kind === 'freeze' && isCur) {
      this.host.log($t`「${L.name}」は現在のレイヤーなのでフリーズできません`);
      return;
    }
    const after: Layer =
      this.kind === 'off' ? { ...L, visible: false } : this.kind === 'freeze' ? { ...L, frozen: true } : this.kind === 'lock' ? { ...L, locked: true } : { ...L, locked: false };
    this.host.commit(this.label, (ed) => ed.setLayer(L.name, after));
    const n = L.name;
    const done = this.kind === 'off' ? $t`レイヤー「${n}」を非表示にしました` : this.kind === 'freeze' ? $t`レイヤー「${n}」をフリーズしました` : this.kind === 'lock' ? $t`レイヤー「${n}」をロックしました` : $t`レイヤー「${n}」をロック解除しました`;
    this.host.log(done + (this.kind === 'off' && isCur ? $t`（現在のレイヤーです）` : ''));
  }

  wantsPoint(): boolean {
    return false;
  }
}

/** 選んだ図形のレイヤーだけを表示する（LAYISO） */
export class LayerIsolateTool extends SelectFirstTool {
  readonly label = $t`レイヤー選択表示`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const doc = this.host.doc;
    const keep = new Set(this.host.selectedEntities().map((e) => key(e.layer)));
    const changes: Layer[] = [];
    for (const L of doc.layers.values()) {
      const on = keep.has(key(L.name));
      if (on && (!L.visible || L.frozen)) changes.push({ ...L, visible: true, frozen: false });
      else if (!on && L.visible) changes.push({ ...L, visible: false });
    }
    const first = [...keep][0];
    this.host.commit($t`レイヤー選択表示`, (ed) => {
      for (const L of changes) ed.setLayer(L.name, L);
    });
    if (!keep.has(key(doc.currentLayer)) && first) this.host.setCurrentLayer(doc.getLayer(first)!.name);
    this.host.setSelection([]);
    this.host.log($t`${keep.size} 個のレイヤーだけを表示しました（LAYON ですべて表示に戻せます）`);
    this.host.endTool();
  }
}

/** すべてのレイヤーを表示する（LAYON）・解凍する（LAYTHW） */
export function allLayers(h: Host, what: 'on' | 'thaw'): void {
  const changes: Layer[] = [];
  for (const L of h.doc.layers.values()) {
    if (what === 'on' && !L.visible) changes.push({ ...L, visible: true });
    if (what === 'thaw' && L.frozen) changes.push({ ...L, frozen: false });
  }
  if (!changes.length) {
    h.log(what === 'on' ? $t`非表示のレイヤーはありません` : $t`フリーズしたレイヤーはありません`);
    return;
  }
  h.commit(what === 'on' ? $t`すべてのレイヤーを表示` : $t`すべてのレイヤーを解凍`, (ed) => {
    for (const L of changes) ed.setLayer(L.name, L);
  });
  h.log(what === 'on' ? $t`${changes.length} 個のレイヤーを表示しました` : $t`${changes.length} 個のレイヤーを解凍しました`);
}

/** 選んだ図形を現在のレイヤーに移す（LAYCUR） */
export class LayerToCurrentTool extends SelectFirstTool {
  readonly label = $t`現在のレイヤーへ移動`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const cur = this.host.doc.getLayer(this.host.doc.currentLayer)?.name ?? this.host.doc.currentLayer;
    const pairs: [Entity, Entity][] = this.host
      .selectedEntities()
      .filter((e) => key(e.layer) !== key(cur))
      .map((e) => [e, { ...e, layer: cur }]);
    if (pairs.length) this.host.commit($t`現在のレイヤーへ移動`, (ed) => ed.replace(pairs));
    this.host.log($t`${pairs.length} 個の図形をレイヤー「${cur}」に移しました`);
    this.host.endTool();
  }
}

// ===========================================================================
// 選択
// ===========================================================================

/** 選んだ図形と同じ種類・同じレイヤーの図形をすべて選ぶ（SELECTSIMILAR） */
export class SelectSimilarTool extends SelectFirstTool {
  readonly label = $t`類似オブジェクトを選択`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const kinds = new Set(this.host.selectedEntities().map(similarKey));
    const ids = this.host
      .selectableEntities()
      .filter((e) => kinds.has(similarKey(e)))
      .map((e) => e.id);
    this.host.setSelection(ids);
    this.host.log($t`${ids.length} 個の図形を選択しました（同じ種類・同じレイヤー）`);
    this.host.endTool();
  }
}

function similarKey(e: Entity): string {
  const extra = e.type === 'insert' ? key(e.block) : '';
  return `${e.type}|${key(e.layer)}|${extra}`;
}

// ===========================================================================
// 重複の削除（OVERKILL）
// ===========================================================================

export class OverkillTool extends SelectFirstTool {
  readonly label = $t`重複オブジェクトを削除`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const r = overkill(this.host.selectedEntities());
    if (!r.remove.length && !r.replace.length) this.host.log($t`重なった図形はありませんでした`);
    else {
      this.host.commit($t`重複オブジェクトを削除`, (ed) => {
        if (r.replace.length) ed.replace(r.replace);
        ed.remove(...r.remove);
      });
      this.host.log($t`同じ図形 ${r.dup} 個を消し、重なる・つながる線 ${r.merged} 本をまとめました`);
    }
    this.host.setSelection([]);
    this.host.endTool();
  }
}

// ===========================================================================
// クリップボード（Ctrl+C・Ctrl+V）
// ===========================================================================

interface Clip {
  entities: Entity[];
  blocks: BlockDef[];
  layers: Layer[];
  base: Vec2;
}

let clip: Clip | null = null;

/** 図形が使うブロック定義を、入れ子もたどって集める */
function usedBlocks(doc: CadDocument, list: Entity[]): BlockDef[] {
  const out = new Map<string, BlockDef>();
  const visit = (es: Entity[]): void => {
    for (const e of es) {
      if (e.type !== 'insert' && e.type !== 'dimension') continue;
      const b = doc.getBlock(e.block);
      if (!b || out.has(key(b.name))) continue;
      out.set(key(b.name), b);
      visit(b.entities);
    }
  };
  visit(list);
  return [...out.values()];
}

/** 選んだ図形を、アプリの中のクリップボードに写す（COPYCLIP） */
export function copyClip(h: Host): void {
  const sel = h.selectedEntities().filter((e) => e.type !== 'viewport');
  if (!sel.length) {
    h.log($t`コピーする図形を先に選んでください`);
    return;
  }
  const doc = h.doc;
  const b = entitiesBBox(sel, doc);
  const layers = [...new Set(sel.map((e) => key(e.layer)))].map((k) => doc.layers.get(k)).filter((l): l is Layer => !!l);
  clip = {
    entities: sel.map((e) => structuredClone(e)),
    blocks: usedBlocks(doc, sel).map((x) => structuredClone(x)),
    layers: layers.map((l) => ({ ...l })),
    base: boxValid(b) ? { x: b.minX, y: b.minY } : { x: 0, y: 0 },
  };
  h.log($t`${sel.length} 個の図形をコピーしました（Ctrl+V で貼り付け）`);
}

export const hasClip = (): boolean => !!clip;

function pasteEntities(h: Host, at: Vec2): Entity[] {
  const c = clip!;
  const m = translate(at.x - c.base.x, at.y - c.base.y);
  const b = h.newBase();
  return c.entities.map((e) => {
    const n = cloneEntity(transformEntity(e, m), false);
    if (b.paperSpace) {
      n.paperSpace = true;
      n.layout = b.layout;
    } else {
      delete n.paperSpace;
      delete n.layout;
    }
    return n;
  });
}

/** 貼り付け（PASTECLIP）。original=true なら元と同じ座標に（PASTEORIG） */
export class PasteTool extends Tool {
  readonly label: string;
  private original: boolean;

  constructor(host: Host, original: boolean) {
    super(host);
    this.original = original;
    this.label = original ? $t`元の座標に貼り付け` : $t`貼り付け`;
  }

  start(): void {
    if (!clip) {
      this.host.log($t`クリップボードに図形がありません（図形を選んで Ctrl+C でコピーします）`);
      this.host.endTool();
      return;
    }
    if (this.original) {
      this.paste(clip.base);
      return;
    }
    this.refresh();
  }

  prompt(): string {
    return $t`挿入点を指定（コピーした図形の左下の角）:`;
  }

  private paste(p: Vec2): void {
    const c = clip!;
    const doc = this.host.doc;
    const made = pasteEntities(this.host, p);
    this.host.commit(this.label, (ed) => {
      for (const L of c.layers) if (!doc.getLayer(L.name)) ed.setLayer(L.name, { ...L });
      for (const B of c.blocks) if (!doc.getBlock(B.name)) ed.setBlock(B.name, structuredClone(B));
      ed.add(...made);
    });
    this.host.setSelection(made.map((e) => e.id));
    this.host.log($t`${made.length} 個の図形を貼り付けました`);
    this.host.lastPoint = p;
    this.host.endTool();
  }

  point(p: Vec2): void {
    this.paste(p);
  }

  preview(p: Vec2): Entity[] {
    return clip ? pasteEntities(this.host, p).slice(0, PREVIEW_LIMIT) : [];
  }
}
