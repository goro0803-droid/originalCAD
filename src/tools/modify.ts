/** 編集ツール: 削除・移動・複写・回転・鏡像・尺度変更・オフセット */
import { cloneEntity, type Entity, type LineEntity } from '../core/entities.ts';
import {
  angleOf,
  cross,
  DEG,
  dist,
  distToSegment,
  lineLineIntersect,
  mirrorAcross,
  mul,
  normalize,
  perp,
  rotateAbout,
  scaleAbout,
  sub,
  translate,
  add,
  type Mat,
  type Vec2,
} from '../core/geometry.ts';
import { transformEntity } from '../core/transform.ts';
import { parseNumber } from './input.ts';
import { Tool } from './tool.ts';
import { $t } from '../i18n/index.ts';

const PREVIEW_LIMIT = 300;

/** 先に図形を選んでから操作するツール */
abstract class ModifyTool extends Tool {
  start(): void {
    if (this.host.selection.size === 0) {
      this.selecting = true;
      this.host.setPrompt($t`${this.label}: 図形を選択（Enter で確定）:`);
    } else this.begin();
  }

  selectionDone(): void {
    if (this.host.selection.size === 0) {
      this.host.log($t`図形が選択されていません`);
      this.host.endTool();
      return;
    }
    this.selecting = false;
    this.begin();
  }

  enter(): void {
    if (this.selecting) this.selectionDone();
    else this.host.endTool();
  }

  protected begin(): void {
    this.refresh();
  }

  protected transformSelection(label: string, m: Mat, copy: boolean): void {
    const sel = this.host.selectedEntities();
    if (copy) this.host.commit(label, (ed) => ed.add(...sel.map((e) => cloneEntity(transformEntity(e, m), false))));
    else this.host.commit(label, (ed) => ed.replace(sel.map((e) => [e, transformEntity(e, m)])));
  }

  protected previewTransform(m: Mat): Entity[] {
    return this.host
      .selectedEntities()
      .slice(0, PREVIEW_LIMIT)
      .map((e) => transformEntity(e, m));
  }

  protected rubber(a: Vec2, b: Vec2): LineEntity {
    return { ...this.host.newBase(), type: 'line', p1: a, p2: b };
  }
}

export class EraseTool extends ModifyTool {
  readonly label = $t`削除`;
  prompt(): string {
    return '';
  }
  protected begin(): void {
    const sel = this.host.selectedEntities();
    this.host.commit($t`削除`, (ed) => ed.remove(...sel));
    this.host.log($t`${sel.length} 個の図形を削除しました`);
    this.host.setSelection([]);
    this.host.endTool();
  }
}

export class MoveTool extends ModifyTool {
  readonly label: string = $t`移動`;
  protected b: Vec2 | null = null;
  protected copy = false;

  prompt(): string {
    return this.b ? $t`移動先の点を指定（@距離<角度 なども可）:` : $t`基点を指定:`;
  }

  point(p: Vec2): void {
    if (!this.b) {
      this.b = p;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    this.transformSelection(this.label, translate(p.x - this.b.x, p.y - this.b.y), this.copy);
    if (!this.copy) this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (!this.b) return [];
    return [...this.previewTransform(translate(p.x - this.b.x, p.y - this.b.y)), this.rubber(this.b, p)];
  }

  base(): Vec2 | null {
    return this.b;
  }
}

/** 複写（Enter を押すまで何回でも複写できる） */
export class CopyTool extends MoveTool {
  readonly label: string = $t`複写`;
  protected copy = true;
  prompt(): string {
    return this.b ? $t`複写先の点を指定 <終了=Enter>:` : $t`基点を指定:`;
  }
}

export class RotateTool extends ModifyTool {
  readonly label = $t`回転`;
  private b: Vec2 | null = null;

  prompt(): string {
    return this.b ? $t`回転角度を指定（度、または点）:` : $t`基点を指定:`;
  }

  point(p: Vec2): void {
    if (!this.b) {
      this.b = p;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    this.apply(angleOf(this.b, p));
  }

  input(text: string): boolean {
    if (!this.b) return false;
    const v = parseNumber(text);
    if (v === null) return false;
    this.apply(v * DEG);
    return true;
  }

  private apply(ang: number): void {
    this.transformSelection($t`回転`, rotateAbout(this.b!, ang), false);
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (!this.b) return [];
    return [...this.previewTransform(rotateAbout(this.b, angleOf(this.b, p))), this.rubber(this.b, p)];
  }

  base(): Vec2 | null {
    return this.b;
  }
}

export class ScaleTool extends ModifyTool {
  readonly label = $t`尺度変更`;
  private b: Vec2 | null = null;

  prompt(): string {
    return this.b ? $t`尺度（倍率）を指定:` : $t`基点を指定:`;
  }

  point(p: Vec2): void {
    if (!this.b) {
      this.b = p;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    const f = dist(this.b, p);
    if (f > 0) this.apply(f);
  }

  input(text: string): boolean {
    if (!this.b) return false;
    const v = parseNumber(text);
    if (v === null || v <= 0) return false;
    this.apply(v);
    return true;
  }

  private apply(f: number): void {
    this.transformSelection($t`尺度変更`, scaleAbout(this.b!, f), false);
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (!this.b) return [];
    const f = dist(this.b, p);
    return f > 0 ? [...this.previewTransform(scaleAbout(this.b, f)), this.rubber(this.b, p)] : [];
  }

  base(): Vec2 | null {
    return this.b;
  }
}

export class MirrorTool extends ModifyTool {
  readonly label = $t`鏡像`;
  private p1: Vec2 | null = null;
  private p2: Vec2 | null = null;

  prompt(): string {
    if (!this.p1) return $t`対称軸の1点目を指定:`;
    if (!this.p2) return $t`対称軸の2点目を指定:`;
    return $t`元の図形を削除しますか？ [はい(Y)/いいえ(N)] <N>:`;
  }

  point(p: Vec2): void {
    if (!this.p1) this.p1 = p;
    else if (!this.p2 && dist(this.p1, p) > 1e-12) this.p2 = p;
    this.host.lastPoint = p;
    this.refresh();
  }

  input(text: string): boolean {
    if (!this.p2) return false;
    const u = text.trim().toUpperCase();
    if (u === 'Y' || u === 'N') {
      this.apply(u === 'N');
      return true;
    }
    return false;
  }

  enter(): void {
    if (this.selecting) this.selectionDone();
    else if (this.p2) this.apply(true);
    else this.host.endTool();
  }

  private apply(keep: boolean): void {
    this.transformSelection($t`鏡像`, mirrorAcross(this.p1!, this.p2!), keep);
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (!this.p1) return [];
    const p2 = this.p2 ?? p;
    if (dist(this.p1, p2) < 1e-12) return [];
    return [...this.previewTransform(mirrorAcross(this.p1, p2)), this.rubber(this.p1, p2)];
  }

  base(): Vec2 | null {
    return this.p1;
  }

  wantsPoint(): boolean {
    return !this.selecting && !this.p2;
  }
}

/** 平行な線・同心円を作る（オフセット） */
export class OffsetTool extends Tool {
  readonly label = $t`オフセット`;
  private phase: 'dist' | 'pick' | 'side' = 'dist';
  private d = 10;
  private target: Entity | null = null;

  start(): void {
    this.d = this.host.settings.offsetDist;
    super.start();
  }

  prompt(): string {
    if (this.phase === 'dist') return $t`オフセット距離を指定 <${this.d}>:`;
    if (this.phase === 'pick') return $t`オフセットする図形を選択 <終了=Enter>:`;
    return $t`オフセットする側の点を指定:`;
  }

  input(text: string): boolean {
    if (this.phase !== 'dist') return false;
    const v = parseNumber(text);
    if (v === null || v <= 0) return false;
    this.d = v;
    this.host.settings.offsetDist = v;
    this.phase = 'pick';
    this.refresh();
    return true;
  }

  enter(): void {
    if (this.phase === 'dist') {
      this.phase = 'pick';
      this.refresh();
    } else this.host.endTool();
  }

  point(p: Vec2): void {
    if (this.phase === 'pick') {
      const e = this.host.pick(p);
      if (!e) return;
      if (!offsetEntity(e, this.d, p)) {
        this.host.log($t`この図形はオフセットできません（線・円・円弧・直線のみのポリラインに対応）`);
        return;
      }
      this.target = e;
      this.host.setSelection([e.id]);
      this.phase = 'side';
    } else if (this.phase === 'side' && this.target) {
      const r = offsetEntity(this.target, this.d, p);
      if (r) this.host.commit($t`オフセット`, (ed) => ed.add(r));
      this.host.setSelection([]);
      this.target = null;
      this.phase = 'pick';
    }
    this.refresh();
  }

  preview(p: Vec2): Entity[] {
    if (this.phase !== 'side' || !this.target) return [];
    const r = offsetEntity(this.target, this.d, p);
    return r ? [r] : [];
  }

  wantsPoint(): boolean {
    return this.phase === 'side';
  }
}

export function offsetEntity(e: Entity, d: number, side: Vec2): Entity | null {
  switch (e.type) {
    case 'line': {
      const dir = sub(e.p2, e.p1);
      const n = normalize(perp(dir));
      const s = cross(dir, sub(side, e.p1)) > 0 ? 1 : -1;
      const off = mul(n, d * s);
      return cloneEntity({ ...e, p1: add(e.p1, off), p2: add(e.p2, off) }, false);
    }
    case 'circle':
    case 'arc': {
      const r = dist(side, e.c) > e.r ? e.r + d : e.r - d;
      if (r <= 0) return null;
      return cloneEntity({ ...e, r }, false);
    }
    case 'polyline': {
      const v = e.vertices;
      if (v.length < 2 || v.some((q, i) => Math.abs(q.bulge) > 1e-12 && (e.closed || i < v.length - 1))) return null;
      // 一番近い辺で、どちら側かを決める
      const nSeg = e.closed ? v.length : v.length - 1;
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < nSeg; i++) {
        const dd = distToSegment(side, v[i], v[(i + 1) % v.length]);
        if (dd < bestD) {
          bestD = dd;
          best = i;
        }
      }
      const sgn = cross(sub(v[(best + 1) % v.length], v[best]), sub(side, v[best])) > 0 ? 1 : -1;
      const segs: [Vec2, Vec2][] = [];
      for (let i = 0; i < nSeg; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        const off = mul(normalize(perp(sub(b, a))), d * sgn);
        segs.push([add(a, off), add(b, off)]);
      }
      const pts: Vec2[] = [];
      for (let i = 0; i < v.length; i++) {
        const prev = e.closed ? segs[(i - 1 + nSeg) % nSeg] : segs[i - 1];
        const next = segs[i] ?? null;
        if (prev && next) pts.push(lineLineIntersect(prev[0], prev[1], next[0], next[1]) ?? next[0]);
        else if (next) pts.push(next[0]);
        else if (prev) pts.push(prev[1]);
      }
      return cloneEntity({ ...e, vertices: pts.map((q) => ({ x: q.x, y: q.y, bulge: 0 })) }, false);
    }
    default:
      return null;
  }
}
