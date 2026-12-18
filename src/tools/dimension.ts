/**
 * 寸法記入のコマンド: 長さ（DLI）・平行（DAL）・半径（DRA）・直径（DDI）・角度（DAN）・直列（DCO）
 */
import {
  inferDimStyle,
  angularDim,
  autoLinearAngle,
  continueBase,
  linearDim,
  makeDimension,
  radialDim,
  type DimShape,
} from '../core/dimension.ts';
import { BYLAYER, type DimensionEntity, type Entity, type LineEntity } from '../core/entities.ts';
import { add, dot, mul, perp, polar, sub, type Vec2 } from '../core/geometry.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

/** 直前に作った長さ・平行寸法（直列寸法の続き） */
let lastLinear: DimensionEntity | null = null;

/** 寸法の形を、仮表示用の図形にする（ByBlock を今の色に） */
export function previewOf(h: Host, shape: DimShape | null | string): Entity[] {
  if (!shape || typeof shape === 'string') return [];
  const b = h.newBase();
  return shape.parts.map((p) => ({ ...p, layer: b.layer, color: b.color === BYLAYER ? BYLAYER : b.color, lineType: 'BYLAYER', lineWeight: undefined }) as Entity);
}

function commitDim(h: Host, shape: DimShape, label: string): DimensionEntity {
  const d = makeDimension(h.doc, h.newBase(), shape);
  h.commit(label, (ed) => ed.add(d));
  return d;
}

/** 長さ寸法・平行寸法 */
export class DimLinearTool extends Tool {
  readonly label: string;
  private aligned: boolean;
  private p1: Vec2 | null = null;
  private p2: Vec2 | null = null;
  private picking = false;
  /** 水平・垂直を固定（null は寸法線の位置で決める） */
  private fixed: number | null = null;

  constructor(host: Host, aligned: boolean) {
    super(host);
    this.aligned = aligned;
    this.label = aligned ? $t`平行寸法` : $t`長さ寸法`;
  }

  prompt(): string {
    if (this.picking) return $t`寸法を記入する線を選択:`;
    if (!this.p1) return $t`1本目の補助線の起点を指定 <線を選ぶ=Enter>:`;
    if (!this.p2) return $t`2本目の補助線の起点を指定:`;
    return this.aligned ? $t`寸法線の位置を指定:` : $t`寸法線の位置を指定 [水平(H)/垂直(V)]:`;
  }

  private shape(loc: Vec2): DimShape | null {
    if (!this.p1 || !this.p2) return null;
    const ang = this.fixed ?? autoLinearAngle(this.p1, this.p2, loc);
    return linearDim(this.p1, this.p2, loc, ang, this.host.settings.dim, this.aligned);
  }

  point(p: Vec2): void {
    if (this.picking) {
      const e = this.host.pick(p);
      if (!e) return;
      if (e.type !== 'line') {
        this.host.log($t`線（LINE）を選んでください`);
        return;
      }
      this.p1 = e.p1;
      this.p2 = e.p2;
      this.picking = false;
      this.host.setSelection([e.id]);
    } else if (!this.p1) this.p1 = p;
    else if (!this.p2) {
      if (Math.hypot(p.x - this.p1.x, p.y - this.p1.y) < 1e-9) return;
      this.p2 = p;
    } else {
      const s = this.shape(p);
      if (!s) {
        this.host.log($t`長さが 0 のため、寸法を記入できません`);
        return;
      }
      lastLinear = commitDim(this.host, s, this.label);
      this.host.setSelection([]);
      this.host.endTool();
      return;
    }
    this.host.lastPoint = p;
    this.refresh();
  }

  input(text: string): boolean {
    const u = text.trim().toUpperCase();
    if (this.p2 && !this.aligned && (u === 'H' || u === 'V')) {
      this.fixed = u === 'H' ? 0 : Math.PI / 2;
      this.refresh();
      return true;
    }
    return false;
  }

  enter(): void {
    if (!this.p1 && !this.picking) {
      this.picking = true;
      this.refresh();
    } else this.host.endTool();
  }

  cancel(): void {
    this.host.setSelection([]);
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (this.p1 && !this.p2) return [{ ...this.host.newBase(), type: 'line', p1: this.p1, p2: p }];
    return this.p2 ? previewOf(this.host, this.shape(p)) : [];
  }

  base(): Vec2 | null {
    return this.p2 ? null : this.p1;
  }

  wantsPoint(): boolean {
    return !this.picking;
  }
}

/** 半径寸法・直径寸法 */
export class DimRadialTool extends Tool {
  readonly label: string;
  private diameter: boolean;
  private circle: { c: Vec2; r: number } | null = null;

  constructor(host: Host, diameter: boolean) {
    super(host);
    this.diameter = diameter;
    this.label = diameter ? $t`直径寸法` : $t`半径寸法`;
  }

  prompt(): string {
    return this.circle ? $t`寸法値の位置を指定:` : $t`円・円弧を選択:`;
  }

  point(p: Vec2): void {
    if (!this.circle) {
      const e = this.host.pick(p);
      if (!e) return;
      if (e.type !== 'circle' && e.type !== 'arc') {
        this.host.log($t`円・円弧を選んでください`);
        return;
      }
      this.circle = { c: e.c, r: e.r };
      this.host.setSelection([e.id]);
      this.refresh();
      return;
    }
    const s = radialDim(this.circle.c, this.circle.r, p, this.diameter, this.host.settings.dim);
    if (s) commitDim(this.host, s, this.label);
    this.host.setSelection([]);
    this.host.endTool();
  }

  cancel(): void {
    this.host.setSelection([]);
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    return this.circle ? previewOf(this.host, radialDim(this.circle.c, this.circle.r, p, this.diameter, this.host.settings.dim)) : [];
  }

  wantsPoint(): boolean {
    return this.circle !== null;
  }
}

/** 角度寸法（2本の線） */
export class DimAngularTool extends Tool {
  readonly label = $t`角度寸法`;
  private a: LineEntity | null = null;
  private b: LineEntity | null = null;

  prompt(): string {
    if (!this.a) return $t`1本目の線を選択:`;
    if (!this.b) return $t`2本目の線を選択:`;
    return $t`寸法線（円弧）の位置を指定:`;
  }

  point(p: Vec2): void {
    if (!this.a || !this.b) {
      const e = this.host.pick(p);
      if (!e) return;
      if (e.type !== 'line') {
        this.host.log($t`線（LINE）を選んでください`);
        return;
      }
      if (!this.a) this.a = e;
      else if (e.id !== this.a.id) this.b = e;
      this.host.setSelection([this.a.id, ...(this.b ? [this.b.id] : [])]);
      this.refresh();
      return;
    }
    const s = angularDim([this.a.p1, this.a.p2], [this.b.p1, this.b.p2], p, this.host.settings.dim);
    if (typeof s === 'string') {
      this.host.log(s);
      return;
    }
    commitDim(this.host, s, this.label);
    this.host.setSelection([]);
    this.host.endTool();
  }

  cancel(): void {
    this.host.setSelection([]);
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (!this.a || !this.b) return [];
    return previewOf(this.host, angularDim([this.a.p1, this.a.p2], [this.b.p1, this.b.p2], p, this.host.settings.dim));
  }

  wantsPoint(): boolean {
    return this.a !== null && this.b !== null;
  }
}

/** 並列寸法（前の寸法の 1 本目の補助線を基準に、寸法線を外側へずらして重ねる） */
export class DimBaselineTool extends Tool {
  readonly label = $t`並列寸法`;
  private from: DimensionEntity | null = null;
  private selectingDim = false;

  start(): void {
    const last = lastLinear && this.host.doc.entities.includes(lastLinear) ? lastLinear : null;
    if (last) this.from = last;
    else this.selectingDim = true;
    super.start();
  }

  prompt(): string {
    if (this.selectingDim) return $t`基準にする長さ寸法・平行寸法を選択:`;
    return $t`次の補助線の起点を指定 [寸法を選び直す(S)] <終了=Enter>:`;
  }

  private shape(p: Vec2): DimShape | null {
    if (!this.from) return null;
    const b = continueBase(this.from);
    if (!b) return null;
    const st = inferDimStyle(this.host.doc, this.from, this.host.settings.dim);
    const n = perp(polar({ x: 0, y: 0 }, 1, b.ang));
    // 測る点から寸法線へ向かう側に、寸法線の間隔（用紙の上で 7 mm）だけずらす
    const side = Math.sign(dot(sub(b.loc, this.from.p13), n)) || 1;
    const gap = 7 * st.scale * side;
    const loc0 = add(b.loc, mul(n, gap));
    const loc = add(p, mul(n, dot(sub(loc0, p), n)));
    return linearDim(this.from.p13, p, loc, b.ang, st, false);
  }

  point(p: Vec2): void {
    if (this.selectingDim) {
      const e = this.host.pick(p);
      if (!e) return;
      if (e.type !== 'dimension' || !continueBase(e)) {
        this.host.log($t`長さ寸法・平行寸法を選んでください`);
        return;
      }
      this.from = e;
      this.selectingDim = false;
      this.refresh();
      return;
    }
    const s = this.shape(p);
    if (!s) {
      this.host.log($t`長さが 0 のため、寸法を記入できません`);
      return;
    }
    this.from = commitDim(this.host, s, this.label);
    lastLinear = this.from;
    this.host.lastPoint = p;
  }

  input(text: string): boolean {
    if (text.trim().toUpperCase() === 'S') {
      this.selectingDim = true;
      this.refresh();
      return true;
    }
    return false;
  }

  preview(p: Vec2): Entity[] {
    return this.selectingDim ? [] : previewOf(this.host, this.shape(p));
  }

  base(): Vec2 | null {
    return this.from ? this.from.p13 : null;
  }

  wantsPoint(): boolean {
    return !this.selectingDim;
  }
}

/** 直列寸法（前の寸法の 2本目の補助線から続ける） */
export class DimContinueTool extends Tool {
  readonly label = $t`直列寸法`;
  private from: DimensionEntity | null = null;
  private selectingDim = false;

  start(): void {
    const last = lastLinear && this.host.doc.entities.includes(lastLinear) ? lastLinear : null;
    if (last) this.from = last;
    else this.selectingDim = true;
    super.start();
  }

  prompt(): string {
    if (this.selectingDim) return $t`続ける長さ寸法・平行寸法を選択:`;
    return $t`次の補助線の起点を指定 [寸法を選び直す(S)] <終了=Enter>:`;
  }

  private shape(p: Vec2): DimShape | null {
    if (!this.from) return null;
    const b = continueBase(this.from);
    if (!b) return null;
    // 寸法線は前の寸法と同じ線上
    const n = perp(polar({ x: 0, y: 0 }, 1, b.ang));
    const loc = add(p, mul(n, dot(sub(b.loc, p), n)));
    return linearDim(b.p, p, loc, b.ang, this.host.settings.dim, false);
  }

  point(p: Vec2): void {
    if (this.selectingDim) {
      const e = this.host.pick(p);
      if (!e) return;
      if (e.type !== 'dimension' || !continueBase(e)) {
        this.host.log($t`長さ寸法・平行寸法を選んでください`);
        return;
      }
      this.from = e;
      this.selectingDim = false;
      this.refresh();
      return;
    }
    const s = this.shape(p);
    if (!s) {
      this.host.log($t`長さが 0 のため、寸法を記入できません`);
      return;
    }
    this.from = commitDim(this.host, s, this.label);
    lastLinear = this.from;
    this.host.lastPoint = p;
  }

  input(text: string): boolean {
    if (text.trim().toUpperCase() === 'S') {
      this.selectingDim = true;
      this.refresh();
      return true;
    }
    return false;
  }

  preview(p: Vec2): Entity[] {
    return this.selectingDim ? [] : previewOf(this.host, this.shape(p));
  }

  base(): Vec2 | null {
    return this.from ? (continueBase(this.from)?.p ?? null) : null;
  }

  wantsPoint(): boolean {
    return !this.selectingDim;
  }
}
