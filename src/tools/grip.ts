/**
 * グリップ編集（AutoCAD と同じく、図形を選んで出た青い四角をクリックすると始まる）。
 * クリックしたグリップ（赤）を基点に、ストレッチ → 移動 → 回転 → 尺度変更 → 鏡像 を
 * Enter（スペース・右クリック）で切り替える。
 * B=基点を指定し直す / C=複写（何回でも）/ U=複写の取り消し / X=終了。
 */
import { cloneEntity, type Entity, type LineEntity } from '../core/entities.ts';
import { angleOf, DEG, dist, mirrorAcross, rotateAbout, scaleAbout, sub, add, translate, type Mat, type Vec2 } from '../core/geometry.ts';
import { stretchAt } from '../core/grips.ts';
import { transformEntity } from '../core/transform.ts';
import { parseNumber } from './input.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

const PREVIEW_LIMIT = 300;

export type GripMode = 'stretch' | 'move' | 'rotate' | 'scale' | 'mirror';
export const GRIP_MODES: GripMode[] = ['stretch', 'move', 'rotate', 'scale', 'mirror'];

/** グリップの操作で、図形を変えた結果（[元, 新しい] の組）を求める */
export function gripResult(
  host: Pick<Host, 'doc' | 'settings'>,
  list: Entity[],
  mode: GripMode,
  hot: Vec2,
  basePt: Vec2,
  p: Vec2,
  tol: number,
  value?: number,
): [Entity, Entity][] {
  let m: Mat | null = null;
  switch (mode) {
    case 'stretch': {
      // 基点からの動きだけ、グリップを動かす
      const to = add(hot, sub(p, basePt));
      const out: [Entity, Entity][] = [];
      for (const e of list) {
        const r = stretchAt(e, hot, to, tol, host.doc, host.settings.dim);
        if (r) out.push([e, r]);
      }
      return out;
    }
    case 'move':
      m = translate(p.x - basePt.x, p.y - basePt.y);
      break;
    case 'rotate':
      m = rotateAbout(basePt, value !== undefined ? value * DEG : angleOf(basePt, p));
      break;
    case 'scale': {
      // AutoCAD と同じく、基点からカーソルまでの距離が尺度
      const f = value ?? dist(basePt, p);
      if (!(f > 1e-12)) return [];
      m = scaleAbout(basePt, f);
      break;
    }
    case 'mirror':
      if (dist(basePt, p) < 1e-12) return [];
      m = mirrorAcross(basePt, p);
      break;
  }
  const mm = m;
  return list.map((e) => [e, transformEntity(e, mm)]);
}

export class GripTool extends Tool {
  private mode = 0;
  private hot: Vec2;
  private basePt: Vec2;
  private tol: number;
  private copy = false;
  private copies = 0;
  private askBase = false;

  /** hot = クリックしたグリップの位置、tol = 同じグリップとみなす距離（図面単位） */
  constructor(host: Host, hot: Vec2, tol: number) {
    super(host);
    this.hot = hot;
    this.basePt = hot;
    this.tol = tol;
    host.lastPoint = hot;
  }

  get label(): string {
    const names: Record<GripMode, string> = {
      stretch: $t`ストレッチ`,
      move: $t`移動`,
      rotate: $t`回転`,
      scale: $t`尺度変更`,
      mirror: $t`鏡像`,
    };
    return `** ${names[this.modeName]}${this.copy ? $t`（複写）` : ''} **`;
  }

  /** つかんだグリップの位置（赤く表示する） */
  get hotPoint(): Vec2 {
    return this.hot;
  }

  get modeName(): GripMode {
    return GRIP_MODES[this.mode];
  }

  prompt(): string {
    if (this.askBase) return $t`基点を指定:`;
    const opts = this.copy ? $t`[基点(B)/複写(C)/元に戻す(U)/終了(X)]` : $t`[基点(B)/複写(C)/終了(X)]`;
    switch (this.modeName) {
      case 'stretch':
        return $t`ストレッチ先の点を指定 ${opts}（Enter で次の操作）:`;
      case 'move':
        return $t`移動先の点を指定 ${opts}（Enter で次の操作）:`;
      case 'rotate':
        return $t`回転角度を指定（数値は度） ${opts}（Enter で次の操作）:`;
      case 'scale':
        return $t`尺度を指定（数値も可） ${opts}（Enter で次の操作）:`;
      default:
        return $t`対称軸の 2 点目を指定 ${opts}（Enter で次の操作）:`;
    }
  }

  point(p: Vec2): void {
    if (this.askBase) {
      this.basePt = p;
      this.askBase = false;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    this.apply(p);
  }

  input(text: string): boolean {
    const u = text.normalize('NFKC').trim().toUpperCase();
    if (u === 'B') {
      this.askBase = true;
      this.refresh();
      return true;
    }
    if (u === 'C') {
      this.copy = true;
      this.refresh();
      return true;
    }
    if (u === 'U') {
      if (this.copies > 0) {
        this.host.undo();
        this.copies--;
      } else this.host.log($t`取り消す複写がありません`);
      this.refresh();
      return true;
    }
    if (u === 'X') {
      this.host.endTool();
      return true;
    }
    if (this.askBase) return false;
    // 回転角度・尺度は数だけでも入れられる（移動・ストレッチの数は、カーソルの向きの距離として扱う）
    if (this.modeName === 'rotate' || this.modeName === 'scale') {
      const v = parseNumber(text);
      if (v !== null) {
        if (this.modeName === 'scale' && !(v > 0)) {
          this.host.log($t`尺度は 0 より大きい数を入れてください`);
          return true;
        }
        this.apply(this.basePt, v);
        return true;
      }
    }
    return false;
  }

  /** Enter・スペース・右クリック: 次の操作へ。複写をしたあとなら終わる */
  enter(): void {
    if (this.copies > 0) {
      this.host.endTool();
      return;
    }
    this.askBase = false;
    this.mode = (this.mode + 1) % GRIP_MODES.length;
    this.refresh();
  }

  base(): Vec2 | null {
    return this.basePt;
  }

  preview(p: Vec2): Entity[] {
    if (this.askBase) return [];
    const list = this.host.selectedEntities().slice(0, PREVIEW_LIMIT);
    const out = gripResult(this.host, list, this.modeName, this.hot, this.basePt, p, this.tol).map(([, r]) => r);
    const rubber: LineEntity = { ...this.host.newBase(), type: 'line', p1: this.basePt, p2: p };
    return [...out, rubber];
  }

  private apply(p: Vec2, value?: number): void {
    // 同じ所をクリックしただけ（ストレッチ・移動で動きがない）なら、何もしないで終わる
    if (value === undefined && !this.copy && (this.modeName === 'stretch' || this.modeName === 'move') && dist(p, this.basePt) < this.tol) {
      this.host.endTool();
      return;
    }
    const pairs = gripResult(this.host, this.host.selectedEntities(), this.modeName, this.hot, this.basePt, p, this.tol, value);
    if (!pairs.length) {
      this.host.log(this.modeName === 'stretch' ? $t`このグリップは動かせません` : $t`その点では操作できません`);
      return;
    }
    const label = $t`グリップ編集`;
    if (this.copy) {
      this.host.commit(label, (ed) => ed.add(...pairs.map(([, r]) => cloneEntity(r, false))));
      this.copies++;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    this.host.commit(label, (ed) => ed.replace(pairs));
    this.host.lastPoint = p;
    this.host.endTool();
  }
}
