/**
 * レイアウト（ペーパー空間）の道具: ビューポートを作る（MVIEW）。
 */
import type { Entity, ViewportEntity } from '../core/entities.ts';
import type { BBox } from '../core/bbox.ts';
import type { Vec2 } from '../core/geometry.ts';
import { fitViewport } from '../core/layout.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

export interface LayoutHost extends Host {
  /** モデル空間の図形の範囲（表示しているもの） */
  modelExtents(): BBox | null;
}

/** 2 つの角を指定してビューポートを作る。中身はモデル全体が入る標準の縮尺にする */
export class ViewportTool extends Tool {
  readonly label = $t`ビューポート作成`;
  private p1: Vec2 | null = null;
  private lh: LayoutHost;

  constructor(host: LayoutHost) {
    super(host);
    this.lh = host;
  }

  prompt(): string {
    return this.p1 ? $t`もう一方の角を指定（@幅,高さ も可）:` : $t`ビューポートの 1 つ目の角を指定:`;
  }

  private make(a: Vec2, b: Vec2): ViewportEntity {
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    const v: ViewportEntity = {
      ...this.host.newBase(),
      type: 'viewport',
      c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      w,
      h,
      viewCenter: { x: 0, y: 0 },
      viewHeight: h,
      twist: 0,
      on: true,
    };
    const m = this.lh.modelExtents();
    return m ? fitViewport(v, m) : v;
  }

  point(p: Vec2): void {
    if (!this.p1) {
      this.p1 = p;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    if (Math.abs(p.x - this.p1.x) < 1e-9 || Math.abs(p.y - this.p1.y) < 1e-9) return;
    const v = this.make(this.p1, p);
    this.host.commit($t`ビューポート作成`, (ed) => ed.add(v));
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    return this.p1 && Math.abs(p.x - this.p1.x) > 1e-9 && Math.abs(p.y - this.p1.y) > 1e-9 ? [{ ...this.make(this.p1, p), on: false }] : [];
  }

  base(): Vec2 | null {
    return this.p1;
  }
}
