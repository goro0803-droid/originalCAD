/** 作図ツール: 線・ポリライン・矩形・円・円弧・文字 */
import type { Entity, LineEntity, PolyVertex } from '../core/entities.ts';
import { add, applyVec, arcFrom3, DEG, dist, rotation, samePoint, type Vec2 } from '../core/geometry.ts';
import { parseNumber } from './input.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

const lineEnt = (h: Host, p1: Vec2, p2: Vec2): LineEntity => ({ ...h.newBase(), type: 'line', p1, p2 });

export class LineTool extends Tool {
  readonly label = $t`線`;
  private pts: Vec2[] = [];

  prompt(): string {
    if (!this.pts.length) return $t`始点を指定:`;
    return this.pts.length >= 3
      ? $t`次の点を指定 [閉じる(C)/元に戻す(U)] <終了=Enter>:`
      : $t`次の点を指定 [元に戻す(U)] <終了=Enter>:`;
  }

  point(p: Vec2): void {
    const last = this.pts[this.pts.length - 1];
    if (last) {
      if (samePoint(last, p)) return;
      this.host.commit($t`線`, (ed) => ed.add(lineEnt(this.host, last, p)));
    }
    this.pts.push(p);
    this.host.lastPoint = p;
    this.refresh();
  }

  input(text: string): boolean {
    const u = text.trim().toUpperCase();
    if (u === 'C' && this.pts.length >= 3) {
      this.point(this.pts[0]);
      this.host.endTool();
      return true;
    }
    if (u === 'U') {
      if (this.pts.length >= 2) this.host.undo();
      this.pts.pop();
      this.host.lastPoint = this.pts[this.pts.length - 1] ?? null;
      this.refresh();
      return true;
    }
    return false;
  }

  preview(p: Vec2): Entity[] {
    const last = this.pts[this.pts.length - 1];
    return last ? [lineEnt(this.host, last, p)] : [];
  }

  base(): Vec2 | null {
    return this.pts[this.pts.length - 1] ?? null;
  }
}

export class PolylineTool extends Tool {
  readonly label = $t`ポリライン`;
  private pts: Vec2[] = [];

  prompt(): string {
    if (!this.pts.length) return $t`始点を指定:`;
    return $t`次の点を指定 [閉じる(C)/元に戻す(U)] <確定=Enter>:`;
  }

  point(p: Vec2): void {
    const last = this.pts[this.pts.length - 1];
    if (last && samePoint(last, p)) return;
    this.pts.push(p);
    this.host.lastPoint = p;
    this.refresh();
  }

  input(text: string): boolean {
    const u = text.trim().toUpperCase();
    if (u === 'C' && this.pts.length >= 3) {
      this.finish(true);
      return true;
    }
    if (u === 'U') {
      this.pts.pop();
      this.host.lastPoint = this.pts[this.pts.length - 1] ?? null;
      this.refresh();
      return true;
    }
    return false;
  }

  enter(): void {
    this.finish(false);
  }

  private finish(closed: boolean): void {
    if (this.pts.length >= 2) {
      const vertices: PolyVertex[] = this.pts.map((p) => ({ x: p.x, y: p.y, bulge: 0 }));
      this.host.commit($t`ポリライン`, (ed) => ed.add({ ...this.host.newBase(), type: 'polyline', vertices, closed, width: 0 }));
    }
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (!this.pts.length) return [];
    const pts = [...this.pts, p];
    return [{ ...this.host.newBase(), type: 'polyline', vertices: pts.map((q) => ({ ...q, bulge: 0 })), closed: false, width: 0 }];
  }

  base(): Vec2 | null {
    return this.pts[this.pts.length - 1] ?? null;
  }
}

export class RectTool extends Tool {
  readonly label = $t`矩形`;
  private p1: Vec2 | null = null;

  prompt(): string {
    return this.p1 ? $t`もう一方の角を指定（@幅,高さ も可）:` : $t`1つ目の角を指定:`;
  }

  private rect(a: Vec2, b: Vec2): Entity {
    const vertices = [
      { x: a.x, y: a.y, bulge: 0 },
      { x: b.x, y: a.y, bulge: 0 },
      { x: b.x, y: b.y, bulge: 0 },
      { x: a.x, y: b.y, bulge: 0 },
    ];
    return { ...this.host.newBase(), type: 'polyline', vertices, closed: true, width: 0 };
  }

  point(p: Vec2): void {
    if (!this.p1) {
      this.p1 = p;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    if (Math.abs(p.x - this.p1.x) < 1e-12 || Math.abs(p.y - this.p1.y) < 1e-12) return;
    const r = this.rect(this.p1, p);
    this.host.commit($t`矩形`, (ed) => ed.add(r));
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    return this.p1 ? [this.rect(this.p1, p)] : [];
  }

  base(): Vec2 | null {
    return this.p1;
  }
}

export class CircleTool extends Tool {
  readonly label = $t`円`;
  private c: Vec2 | null = null;

  prompt(): string {
    return this.c ? $t`半径を指定（数値または点）:` : $t`中心点を指定:`;
  }

  point(p: Vec2): void {
    if (!this.c) {
      this.c = p;
      this.host.lastPoint = p;
      this.refresh();
    } else this.make(dist(this.c, p));
  }

  input(text: string): boolean {
    if (!this.c) return false;
    const v = parseNumber(text);
    if (v === null || v <= 0) return false;
    this.make(v);
    return true;
  }

  private make(r: number): void {
    if (!this.c || r <= 0) return;
    const c = this.c;
    this.host.commit($t`円`, (ed) => ed.add({ ...this.host.newBase(), type: 'circle', c, r }));
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    if (!this.c) return [];
    return [{ ...this.host.newBase(), type: 'circle', c: this.c, r: dist(this.c, p) }, lineEnt(this.host, this.c, p)];
  }

  base(): Vec2 | null {
    return this.c;
  }
}

export class ArcTool extends Tool {
  readonly label = $t`円弧`;
  private pts: Vec2[] = [];

  prompt(): string {
    return [$t`始点を指定:`, $t`通過点を指定:`, $t`終点を指定:`][this.pts.length];
  }

  point(p: Vec2): void {
    this.pts.push(p);
    this.host.lastPoint = p;
    if (this.pts.length === 3) {
      const a = arcFrom3(this.pts[0], this.pts[1], this.pts[2]);
      if (a) this.host.commit($t`円弧`, (ed) => ed.add({ ...this.host.newBase(), type: 'arc', ...a }));
      else this.host.log($t`3点が一直線上にあるため円弧を作れません`);
      this.host.endTool();
      return;
    }
    this.refresh();
  }

  preview(p: Vec2): Entity[] {
    if (this.pts.length === 1) return [lineEnt(this.host, this.pts[0], p)];
    if (this.pts.length === 2) {
      const a = arcFrom3(this.pts[0], this.pts[1], p);
      if (a) return [{ ...this.host.newBase(), type: 'arc', ...a }];
    }
    return [];
  }

  base(): Vec2 | null {
    return this.pts[this.pts.length - 1] ?? null;
  }
}

/** 文字（1行文字を続けて入力できる。AutoCAD の DTEXT 相当） */
export class TextTool extends Tool {
  readonly label = $t`文字`;
  private p: Vec2 | null = null;
  private height = 0;
  private angle = 0;
  private phase: 'point' | 'height' | 'angle' | 'text' = 'point';
  /** 縦書き（V で切り替え。次の文字の作図でも覚えておく） */
  private static vertical = false;

  start(): void {
    this.height = this.host.settings.textHeight;
    super.start();
  }

  prompt(): string {
    switch (this.phase) {
      case 'point':
        return $t`文字の始点を指定（${TextTool.vertical ? $t`縦書き。始点は 1 文字目の左上` : $t`横書き`}） [${TextTool.vertical ? $t`横書き(H)` : $t`縦書き(V)`}]:`;
      case 'height':
        return $t`文字の高さを指定 <${this.height}>:`;
      case 'angle':
        return $t`文字の角度を指定 <${Math.round((this.angle / DEG) * 1000) / 1000}>:`;
      default:
        return $t`文字を入力（空のまま Enter で終了）:`;
    }
  }

  point(p: Vec2): void {
    if (this.phase === 'point') {
      this.p = p;
      this.host.lastPoint = p;
      this.phase = 'height';
    } else if (this.phase === 'height' && this.p) {
      const h = dist(this.p, p);
      if (h > 0) this.height = h;
      this.phase = 'angle';
    } else if (this.phase === 'angle' && this.p) {
      this.angle = Math.atan2(p.y - this.p.y, p.x - this.p.x);
      this.phase = 'text';
      this.acceptsSpace = true;
    }
    this.refresh();
  }

  input(text: string): boolean {
    if (this.phase === 'point') {
      const u = text.normalize('NFKC').trim().toUpperCase();
      if (u === 'V' || u === 'H') {
        TextTool.vertical = u === 'V';
        this.refresh();
        return true;
      }
    }
    if (this.phase === 'text') {
      if (!text || !this.p) {
        this.host.endTool();
        return true;
      }
      const p = this.p;
      this.host.commit($t`文字`, (ed) =>
        ed.add({
          ...this.host.newBase(),
          type: 'text',
          p,
          height: this.height,
          rotation: TextTool.vertical ? this.angle - Math.PI / 2 : this.angle,
          ...(TextTool.vertical ? { vertical: 'font' as const } : {}),
          value: text,
          widthFactor: 1,
          oblique: 0,
          hAlign: 0,
          vAlign: 0,
          style: 'STANDARD',
        }),
      );
      this.host.settings.textHeight = this.height;
      // 次の行の位置へ（縦書きは左の列へ）
      this.p = add(p, applyVec(rotation(this.angle), TextTool.vertical ? { x: -this.height * 1.6, y: 0 } : { x: 0, y: -this.height * 1.6 }));
      this.refresh();
      return true;
    }
    const v = parseNumber(text);
    if (v === null) return false;
    if (this.phase === 'height' && v > 0) {
      this.height = v;
      this.phase = 'angle';
    } else if (this.phase === 'angle') {
      this.angle = v * DEG;
      this.phase = 'text';
      this.acceptsSpace = true;
    } else return false;
    this.refresh();
    return true;
  }

  enter(): void {
    if (this.phase === 'height') this.phase = 'angle';
    else if (this.phase === 'angle') {
      this.phase = 'text';
      this.acceptsSpace = true;
    } else {
      this.host.endTool();
      return;
    }
    this.refresh();
  }

  wantsPoint(): boolean {
    return this.phase !== 'text';
  }

  base(): Vec2 | null {
    return this.phase === 'point' ? null : this.p;
  }
}
