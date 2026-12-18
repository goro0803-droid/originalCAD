/**
 * 外部参照を図面に置く操作（XA で参照先を読み込んだあと）
 */
import type { Entity, InsertEntity } from '../core/entities.ts';
import type { Vec2 } from '../core/geometry.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

const DEG = Math.PI / 180;

export class XrefInsertTool extends Tool {
  readonly label = $t`外部参照の挿入`;
  private block: string;
  private scale = 1;
  private rotation = 0;
  private mode: 'point' | 'scale' | 'rotation' = 'point';

  constructor(host: Host, block: string) {
    super(host);
    this.block = block;
  }

  prompt(): string {
    if (this.mode === 'scale') return $t`尺度を入力 <${this.scale}>:`;
    if (this.mode === 'rotation') return $t`回転角度を入力（度） <${Math.round((this.rotation / DEG) * 1e6) / 1e6}>:`;
    return $t`「${this.block}」の挿入点を指定 [尺度(S)/回転(R)]:`;
  }

  private make(p: Vec2): InsertEntity {
    return {
      ...this.host.newBase(),
      type: 'insert',
      block: this.block,
      p,
      sx: this.scale,
      sy: this.scale,
      rotation: this.rotation,
      cols: 1,
      rows: 1,
      colSpacing: 0,
      rowSpacing: 0,
      attribs: [],
    };
  }

  input(text: string): boolean {
    const t = text.normalize('NFKC').trim();
    if (this.mode === 'point') {
      const u = t.toUpperCase();
      if (u === 'S') this.mode = 'scale';
      else if (u === 'R') this.mode = 'rotation';
      else return false;
      this.refresh();
      return true;
    }
    const v = Number(t);
    if (!Number.isFinite(v) || (this.mode === 'scale' && v <= 0)) {
      this.host.log(this.mode === 'scale' ? $t`0 より大きい数を入力してください` : $t`数を入力してください`);
      return true;
    }
    if (this.mode === 'scale') this.scale = v;
    else this.rotation = v * DEG;
    this.mode = 'point';
    this.refresh();
    return true;
  }

  point(p: Vec2): void {
    if (this.mode !== 'point') return;
    const e = this.make(p);
    this.host.commit($t`外部参照の挿入`, (ed) => ed.add(e));
    this.host.log($t`外部参照「${this.block}」を置きました`);
    this.host.endTool();
  }

  preview(p: Vec2): Entity[] {
    return this.mode === 'point' ? [this.make(p)] : [];
  }

  enter(): void {
    if (this.mode !== 'point') {
      this.mode = 'point';
      this.refresh();
    } else this.host.endTool();
  }
}
