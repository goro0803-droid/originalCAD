/**
 * 範囲を窓で指定する（印刷する範囲など）。2 つの角を指定すると、その範囲を返す
 */
import { boxFromPoints, type BBox } from '../core/bbox.ts';
import type { Entity } from '../core/entities.ts';
import type { Vec2 } from '../core/geometry.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

export class PickWindowTool extends Tool {
  readonly label: string;
  private p1: Vec2 | null = null;
  private done: (box: BBox | null | 'abandon') => void;

  /** done: 指定した範囲。Esc なら null、ほかのコマンドに切り替わったら 'abandon' */
  constructor(host: Host, label: string, done: (box: BBox | null | 'abandon') => void) {
    super(host);
    this.label = label;
    this.done = done;
  }

  prompt(): string {
    return this.p1 ? $t`もう一方の角を指定:` : $t`範囲の 1 つ目の角を指定:`;
  }

  point(p: Vec2): void {
    if (!this.p1) {
      this.p1 = p;
      this.refresh();
      return;
    }
    if (Math.abs(p.x - this.p1.x) < 1e-9 || Math.abs(p.y - this.p1.y) < 1e-9) return;
    const box = boxFromPoints(this.p1, p);
    this.host.endTool();
    this.done(box);
  }

  preview(p: Vec2): Entity[] {
    if (!this.p1) return [];
    const a = this.p1;
    const vertices = [
      { x: a.x, y: a.y, bulge: 0 },
      { x: p.x, y: a.y, bulge: 0 },
      { x: p.x, y: p.y, bulge: 0 },
      { x: a.x, y: p.y, bulge: 0 },
    ];
    return [{ ...this.host.newBase(), type: 'polyline', vertices, closed: true, width: 0 }];
  }

  base(): Vec2 | null {
    return this.p1;
  }

  cancel(): void {
    this.host.endTool();
    this.done(null);
  }

  enter(): void {
    this.cancel();
  }

  abandon(): void {
    this.done('abandon');
  }
}
