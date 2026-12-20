/**
 * グリップ編集（AutoCAD と同じく、図形を選んで出た青い四角をクリックすると始まる）。
 * クリックしたグリップ（赤）を基点に、ストレッチ → 移動 → 回転 → 尺度変更 → 鏡像 を
 * Enter（スペース・右クリック）で切り替える。
 * B=基点を指定し直す / C=複写（何回でも）/ U=複写の取り消し / X=終了。
 * 回転・尺度変更では R=参照（今の角度・長さを指定してから、新しい角度・長さを指定）。
 *
 * Shift を押しながらグリップをクリックすると、複数のグリップを赤（ホット）にでき、
 * ストレッチではそれらをまとめて同じだけ動かす。
 * ポリラインのグリップ 1 つでは、AutoCAD の多機能グリップと同じく
 * 頂点を追加(A)・頂点を削除(D)・円弧に(AR)・直線に(L) もできる。
 */
import { cloneEntity, type Entity, type LineEntity, type PolylineEntity } from '../core/entities.ts';
import { angleOf, DEG, dist, mirrorAcross, rotateAbout, scaleAbout, sub, add, translate, type Mat, type Vec2 } from '../core/geometry.ts';
import { polyAddVertex, polyGripAt, polyRemoveVertex, polySegmentToArc, polySegmentToLine, stretchAt } from '../core/grips.ts';
import { transformEntity } from '../core/transform.ts';
import { parseNumber } from './input.ts';
import { Tool, type Host } from './tool.ts';
import { $t } from '../i18n/index.ts';

const PREVIEW_LIMIT = 300;

export type GripMode = 'stretch' | 'move' | 'rotate' | 'scale' | 'mirror';
export const GRIP_MODES: GripMode[] = ['stretch', 'move', 'rotate', 'scale', 'mirror'];

/**
 * グリップの操作で、図形を変えた結果（[元, 新しい] の組）を求める。
 * hot = つかんだグリップ（ストレッチでは、すべてを同じだけ動かす）。
 * ref = 参照（回転: 参照の角度〔ラジアン〕、尺度変更: 参照の長さ）
 */
export function gripResult(
  host: Pick<Host, 'doc' | 'settings'>,
  list: Entity[],
  mode: GripMode,
  hot: Vec2 | Vec2[],
  basePt: Vec2,
  p: Vec2,
  tol: number,
  value?: number,
  ref?: number,
): [Entity, Entity][] {
  let m: Mat | null = null;
  switch (mode) {
    case 'stretch': {
      // 基点からの動きだけ、グリップを動かす
      const d = sub(p, basePt);
      const hots = Array.isArray(hot) ? hot : [hot];
      const out: [Entity, Entity][] = [];
      for (const e of list) {
        let cur: Entity = e;
        let changed = false;
        for (const h of hots) {
          const r = stretchAt(cur, h, add(h, d), tol, host.doc, host.settings.dim);
          if (r) {
            cur = r;
            changed = true;
          }
        }
        if (changed) out.push([e, cur]);
      }
      return out;
    }
    case 'move':
      m = translate(p.x - basePt.x, p.y - basePt.y);
      break;
    case 'rotate': {
      const a = value !== undefined ? value * DEG : angleOf(basePt, p);
      m = rotateAbout(basePt, a - (ref ?? 0));
      break;
    }
    case 'scale': {
      // AutoCAD と同じく、基点からカーソルまでの距離が尺度（参照があれば、参照の長さとの比）
      const f = (value ?? dist(basePt, p)) / (ref ?? 1);
      if (!(f > 1e-12) || !Number.isFinite(f)) return [];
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

/** 参照（R）の途中: ref1 = 参照の角度・長さか 1 点目を待つ / ref2 = 2 点目を待つ / new = 新しい角度・長さを待つ */
interface RefState {
  stage: 'ref1' | 'ref2' | 'new';
  first?: Vec2;
  value?: number;
}

/** ポリラインの多機能グリップの対象（つかんだグリップを持つポリラインと、その頂点・区間の番号） */
interface PolyTarget {
  e: PolylineEntity;
  kind: 'vertex' | 'mid';
  i: number;
}

export class GripTool extends Tool {
  private mode = 0;
  private hots: Vec2[];
  private basePt: Vec2;
  private tol: number;
  private copy = false;
  private copies = 0;
  private askBase = false;
  private ref: RefState | null = null;
  /** ポリラインの頂点の追加・円弧にする操作の途中 */
  private polyOp: 'add' | 'arc' | null = null;

  /**
   * hot = クリックしたグリップの位置（基点）、tol = 同じグリップとみなす距離（図面単位）。
   * others = Shift で赤くしておいたほかのグリップ（ストレッチで一緒に動かす）
   */
  constructor(host: Host, hot: Vec2, tol: number, others: Vec2[] = []) {
    super(host);
    this.hots = [hot, ...others.filter((o) => Math.abs(o.x - hot.x) > tol || Math.abs(o.y - hot.y) > tol)];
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
    if (this.polyOp === 'add') return `** ${$t`頂点を追加`} **`;
    if (this.polyOp === 'arc') return `** ${$t`円弧に`} **`;
    return `** ${names[this.modeName]}${this.copy ? $t`（複写）` : ''} **`;
  }

  /** つかんだグリップの位置（赤く表示する）。初めのものが基点 */
  get hotPoints(): Vec2[] {
    return this.hots;
  }

  get modeName(): GripMode {
    return GRIP_MODES[this.mode];
  }

  /** つかんだグリップ 1 つを持つポリライン（ストレッチのときだけ。多機能グリップの対象） */
  private polyTargets(): PolyTarget[] {
    if (this.hots.length !== 1 || this.modeName !== 'stretch' || this.copy) return [];
    const out: PolyTarget[] = [];
    for (const e of this.host.selectedEntities()) {
      if (e.type !== 'polyline') continue;
      const g = polyGripAt(e, this.hots[0], this.tol);
      if (g) out.push({ e, ...g });
    }
    return out;
  }

  prompt(): string {
    if (this.askBase) return $t`基点を指定:`;
    if (this.polyOp === 'add') return $t`足す頂点の位置を指定:`;
    if (this.polyOp === 'arc') return $t`円弧が通る点を指定:`;
    const r = this.ref;
    if (r) {
      const rot = this.modeName === 'rotate';
      if (r.stage === 'ref1') return rot ? $t`参照の角度を指定（数値は度。または 1 点目を指定）<0>:` : $t`参照の長さを指定（数値。または 1 点目を指定）<1>:`;
      if (r.stage === 'ref2') return $t`2 点目を指定:`;
      return rot ? $t`新しい角度を指定（数値は度）:` : $t`新しい長さを指定（数値も可）:`;
    }
    const opts = this.optionText();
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

  /** プロンプトの [ ] の中 */
  private optionText(): string {
    const o: string[] = [$t`基点(B)`, $t`複写(C)`];
    if (this.copy) o.push($t`元に戻す(U)`);
    if (this.modeName === 'rotate' || this.modeName === 'scale') o.push($t`参照(R)`);
    const pt = this.polyTargets();
    if (pt.length) {
      o.push($t`頂点を追加(A)`);
      if (pt.some((t) => t.kind === 'vertex')) o.push($t`頂点を削除(D)`);
      const mids = pt.filter((t) => t.kind === 'mid');
      if (mids.some((t) => Math.abs(t.e.vertices[t.i].bulge) < 1e-12)) o.push($t`円弧に(AR)`);
      if (mids.some((t) => Math.abs(t.e.vertices[t.i].bulge) >= 1e-12)) o.push($t`直線に(L)`);
    }
    o.push($t`終了(X)`);
    return `[${o.join('/')}]`;
  }

  point(p: Vec2): void {
    if (this.askBase) {
      this.basePt = p;
      this.askBase = false;
      this.host.lastPoint = p;
      this.refresh();
      return;
    }
    if (this.polyOp) {
      this.applyPoly(p);
      return;
    }
    const r = this.ref;
    if (r && r.stage !== 'new') {
      if (r.stage === 'ref1') {
        this.ref = { stage: 'ref2', first: p };
        this.host.lastPoint = p;
      } else {
        const first = r.first!;
        if (this.modeName === 'rotate') this.ref = { stage: 'new', value: angleOf(first, p) };
        else {
          const d = dist(first, p);
          if (d < 1e-12) {
            this.host.log($t`参照の長さが 0 です。別の点を指定してください`);
            return;
          }
          this.ref = { stage: 'new', value: d };
        }
      }
      this.refresh();
      return;
    }
    this.apply(p);
  }

  input(text: string): boolean {
    const u = text.normalize('NFKC').trim().toUpperCase();
    if (u === 'X') {
      this.host.endTool();
      return true;
    }
    if (this.askBase || this.polyOp) return false;
    const r = this.ref;
    if (r) {
      if (r.stage === 'ref2') return false;
      const v = parseNumber(text);
      if (v === null) return false;
      if (r.stage === 'ref1') {
        if (this.modeName === 'scale' && !(v > 0)) {
          this.host.log($t`参照の長さは 0 より大きい数を入れてください`);
          return true;
        }
        this.ref = { stage: 'new', value: this.modeName === 'rotate' ? v * DEG : v };
        this.refresh();
        return true;
      }
      if (this.modeName === 'scale' && !(v > 0)) {
        this.host.log($t`新しい長さは 0 より大きい数を入れてください`);
        return true;
      }
      this.apply(this.basePt, v);
      return true;
    }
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
    if (u === 'R' && (this.modeName === 'rotate' || this.modeName === 'scale')) {
      this.ref = { stage: 'ref1' };
      this.refresh();
      return true;
    }
    if (u === 'A' || u === 'D' || u === 'AR' || u === 'L') {
      const targets = this.polyTargets();
      if (targets.length) return this.polyOption(u, targets);
    }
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

  /** ポリラインの多機能グリップの選択肢 */
  private polyOption(u: string, targets: PolyTarget[]): boolean {
    if (u === 'A') {
      this.polyOp = 'add';
      this.refresh();
      return true;
    }
    if (u === 'AR') {
      if (!targets.some((t) => t.kind === 'mid')) return false;
      this.polyOp = 'arc';
      this.refresh();
      return true;
    }
    const pairs: [Entity, Entity][] = [];
    let blocked = false;
    for (const t of targets) {
      if (u === 'D' && t.kind === 'vertex') {
        const r = polyRemoveVertex(t.e, t.i);
        if (r) pairs.push([t.e, r]);
        else blocked = true;
      } else if (u === 'L' && t.kind === 'mid') pairs.push([t.e, polySegmentToLine(t.e, t.i)]);
    }
    if (!pairs.length) {
      if (blocked) this.host.log($t`頂点が少ないので、これ以上消せません`);
      else return false;
      return true;
    }
    this.host.commit(u === 'D' ? $t`頂点を削除` : $t`直線に`, (ed) => ed.replace(pairs));
    this.host.endTool();
    return true;
  }

  private polyPairs(p: Vec2): [Entity, Entity][] {
    const out: [Entity, Entity][] = [];
    for (const t of this.polyTargets()) {
      if (this.polyOp === 'add') out.push([t.e, polyAddVertex(t.e, t.i, p)]);
      else if (this.polyOp === 'arc' && t.kind === 'mid') out.push([t.e, polySegmentToArc(t.e, t.i, p)]);
    }
    return out;
  }

  private applyPoly(p: Vec2): void {
    const pairs = this.polyPairs(p);
    if (!pairs.length) {
      this.host.log($t`その点では操作できません`);
      return;
    }
    this.host.commit(this.polyOp === 'add' ? $t`頂点を追加` : $t`円弧に`, (ed) => ed.replace(pairs));
    this.host.lastPoint = p;
    this.host.endTool();
  }

  /** Enter・スペース・右クリック: 次の操作へ。複写をしたあとなら終わる。参照・頂点の操作の途中ならやめる */
  enter(): void {
    const r = this.ref;
    if (r?.stage === 'ref1') {
      // 既定の参照（角度 0・長さ 1）
      this.ref = { stage: 'new', value: this.modeName === 'rotate' ? 0 : 1 };
      this.refresh();
      return;
    }
    if (r || this.polyOp) {
      this.ref = null;
      this.polyOp = null;
      this.refresh();
      return;
    }
    if (this.copies > 0) {
      this.host.endTool();
      return;
    }
    this.askBase = false;
    this.mode = (this.mode + 1) % GRIP_MODES.length;
    this.refresh();
  }

  base(): Vec2 | null {
    if (this.ref?.stage === 'ref2') return this.ref.first ?? null;
    return this.basePt;
  }

  preview(p: Vec2): Entity[] {
    if (this.askBase) return [];
    if (this.polyOp) return this.polyPairs(p).map(([, r]) => r);
    const r = this.ref;
    if (r && r.stage !== 'new') {
      if (r.stage === 'ref2' && r.first) return [{ ...this.host.newBase(), type: 'line', p1: r.first, p2: p } as LineEntity];
      return [];
    }
    const list = this.host.selectedEntities().slice(0, PREVIEW_LIMIT);
    const out = gripResult(this.host, list, this.modeName, this.hots, this.basePt, p, this.tol, undefined, r?.value).map(([, e]) => e);
    const rubber: LineEntity = { ...this.host.newBase(), type: 'line', p1: this.basePt, p2: p };
    return [...out, rubber];
  }

  private apply(p: Vec2, value?: number): void {
    // 同じ所をクリックしただけ（ストレッチ・移動で動きがない）なら、何もしないで終わる
    if (value === undefined && !this.copy && (this.modeName === 'stretch' || this.modeName === 'move') && dist(p, this.basePt) < this.tol) {
      this.host.endTool();
      return;
    }
    const ref = this.ref?.value;
    const pairs = gripResult(this.host, this.host.selectedEntities(), this.modeName, this.hots, this.basePt, p, this.tol, value, ref);
    if (!pairs.length) {
      this.host.log(this.modeName === 'stretch' ? $t`このグリップは動かせません` : $t`その点では操作できません`);
      return;
    }
    const label = $t`グリップ編集`;
    if (this.copy) {
      this.host.commit(label, (ed) => ed.add(...pairs.map(([, e]) => cloneEntity(e, false))));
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
