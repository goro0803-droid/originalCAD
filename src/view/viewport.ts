/**
 * 表示範囲（どこをどの倍率で見ているか）と、画面座標⇔図面座標の変換。
 * 画面は Y 軸が下向き、図面は Y 軸が上向き。
 */
import { boxValid, type BBox } from '../core/bbox.ts';
import type { Vec2 } from '../core/geometry.ts';

export class Viewport {
  /** 画面中央の図面座標 */
  cx = 210;
  cy = 148.5;
  /** 1図面単位あたりの画面ピクセル数 */
  scale = 2;
  /** 画面サイズ（CSS ピクセル） */
  width = 800;
  height = 600;

  toScreen(p: Vec2): Vec2 {
    return { x: (p.x - this.cx) * this.scale + this.width / 2, y: this.height / 2 - (p.y - this.cy) * this.scale };
  }

  toWorld(sx: number, sy: number): Vec2 {
    return { x: (sx - this.width / 2) / this.scale + this.cx, y: (this.height / 2 - sy) / this.scale + this.cy };
  }

  /** 画面上の点 (sx, sy) を中心に拡大縮小 */
  zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.toWorld(sx, sy);
    this.scale = Math.min(1e9, Math.max(1e-9, this.scale * factor));
    const after = this.toWorld(sx, sy);
    this.cx += before.x - after.x;
    this.cy += before.y - after.y;
  }

  /** 画面ピクセル単位で表示を動かす */
  pan(dx: number, dy: number): void {
    this.cx -= dx / this.scale;
    this.cy += dy / this.scale;
  }

  /** 指定範囲が画面いっぱいに入るようにする */
  fit(b: BBox, margin = 0.06): void {
    if (!boxValid(b)) return;
    const w = Math.max(b.maxX - b.minX, 1e-9);
    const h = Math.max(b.maxY - b.minY, 1e-9);
    this.cx = (b.minX + b.maxX) / 2;
    this.cy = (b.minY + b.maxY) / 2;
    const s = Math.min(this.width / w, this.height / h) * (1 - margin * 2);
    this.scale = Number.isFinite(s) && s > 0 ? s : 1;
  }

  /** 画面に見えている図面上の範囲 */
  visibleBox(): BBox {
    const a = this.toWorld(0, this.height);
    const b = this.toWorld(this.width, 0);
    return { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
  }
}
