/**
 * ハッチング作成（AutoCAD の HATCH）。
 * 内側の点をクリックして領域を足していき、Enter で 1 つのハッチングにする。O で「閉じた図形を選ぶ」方法に切り替える。
 */
import type { Entity } from '../core/entities.ts';
import type { Vec2 } from '../core/geometry.ts';
import { pointInPolygon } from '../core/geometry.ts';
import { findBoundary, loopOfEntity, makeHatch, mergeLoops } from '../core/hatchmake.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

export class HatchTool extends Tool {
  readonly label = $t`ハッチング`;
  private byObject = false;
  /** 足した領域ごとの境界（元に戻す U のため、区切って持つ） */
  private groups: Vec2[][][] = [];
  private picked = new Set<number>();

  constructor(host: Host) {
    super(host);
  }

  prompt(): string {
    const n = this.groups.length ? $t`（${this.groups.length} 個の領域） ` : '';
    return this.byObject
      ? $t`${n}境界にする閉じた図形を選択 [内側の点(P)/元に戻す(U)] <確定=Enter>:`
      : $t`${n}内側の点をクリック [図形を選ぶ(O)/元に戻す(U)] <確定=Enter>:`;
  }

  private loops(): Vec2[][] {
    return mergeLoops(this.groups.flat());
  }

  point(p: Vec2): void {
    if (this.byObject) {
      const e = this.host.pick(p);
      if (!e || this.picked.has(e.id)) return;
      const loop = loopOfEntity(e);
      if (!loop) {
        this.host.log($t`閉じた図形（閉じたポリライン・円・楕円・閉じたスプライン）を選んでください`);
        return;
      }
      this.picked.add(e.id);
      this.host.setSelection(this.picked);
      this.groups.push([loop]);
      this.refresh();
      return;
    }
    // すでにハッチングする領域の中なら、もう足さない
    let inside = false;
    for (const l of this.loops()) if (pointInPolygon(p, l)) inside = !inside;
    if (inside) {
      this.host.log($t`その領域はもう選んであります`);
      return;
    }
    const r = findBoundary(p, this.host.boundaryEntities(), this.host.doc);
    if (typeof r === 'string') {
      this.host.log(r);
      return;
    }
    this.groups.push(r.loops);
    if (r.islands) this.host.log($t`領域の中に島が ${r.islands} 個あります（島はハッチングしません）`);
    this.refresh();
  }

  input(text: string): boolean {
    const u = text.trim().toUpperCase();
    if (u === 'O' || u === 'P') {
      this.byObject = u === 'O';
      this.refresh();
      return true;
    }
    if (u === 'U') {
      if (this.groups.length) this.groups.pop();
      this.refresh();
      return true;
    }
    return false;
  }

  enter(): void {
    const loops = this.loops();
    if (loops.length) {
      const h = makeHatch(this.host.newBase(), loops, this.host.settings.hatch);
      this.host.commit($t`ハッチング`, (ed) => ed.add(h));
      this.host.log($t`ハッチングを作りました（境界 ${loops.length} 個）`);
    }
    this.host.setSelection([]);
    this.host.endTool();
  }

  cancel(): void {
    this.host.setSelection([]);
    this.host.endTool();
  }

  preview(): Entity[] {
    const loops = this.loops();
    return loops.length ? [makeHatch(this.host.newBase(), loops, this.host.settings.hatch)] : [];
  }

  /** 内側の点もスナップさせない（境界の上の点になってしまうため） */
  wantsPoint(): boolean {
    return false;
  }
}
