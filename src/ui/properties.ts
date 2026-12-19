/** プロパティパネル（選択した図形のレイヤー・色・線種・線の太さ・寸法などを表示・変更） */
import { ACI_NAMES } from '../core/aci.ts';
import { setVertical } from '../core/textstyle.ts';
import { LINEWEIGHTS, LW_BYLAYER, TYPE_LABELS, type Entity } from '../core/entities.ts';
import { DEG, dist, angleOf, normAngle, sweepAngle } from '../core/geometry.ts';
import type { App } from './app.ts';
import { key } from '../core/document.ts';
import { measuredTextOf, setDimText } from '../core/dimension.ts';
import { isXrefDependent, XREF_STATUS_LABEL, xrefInfoOf } from '../core/xref.ts';
import { fitViewport, parseScale, scaleText, STANDARD_VP_SCALES, viewportScaleDenom, withScale } from '../core/layout.ts';
import { editInsertAttribs } from '../tools/attdef.ts';
import { $t } from '../i18n/index.ts';

const MIXED = '__mixed__';

export class PropertiesPanel {
  private el: HTMLElement;
  private app: App;

  constructor(el: HTMLElement, app: App) {
    this.el = el;
    this.app = app;
  }

  render(): void {
    const el = this.el;
    el.replaceChildren();
    const head = document.createElement('div');
    head.className = 'panel-head';
    head.innerHTML = $t`<span>プロパティ</span>`;
    el.appendChild(head);

    const sel = this.app.selectedEntities();
    const body = document.createElement('div');
    body.className = 'props';
    el.appendChild(body);

    if (!sel.length) {
      body.appendChild(note($t`図形が選択されていません。クリックまたは窓で囲んで選択します。`));
      body.appendChild(this.row($t`現在のレイヤー`, this.layerSelect(this.app.doc.currentLayer, (v) => this.app.setCurrentLayer(v))));
      return;
    }

    // 種類ごとの数
    const byType = new Map<string, number>();
    for (const e of sel) byType.set(TYPE_LABELS[e.type], (byType.get(TYPE_LABELS[e.type]) ?? 0) + 1);
    body.appendChild(
      note($t`${sel.length} 個選択: ` + [...byType].map(([k, v]) => `${k} ${v}`).join('、')),
    );

    const same = <T,>(f: (e: Entity) => T): T | typeof MIXED => {
      const v = f(sel[0]);
      return sel.every((e) => f(e) === v) ? v : MIXED;
    };

    body.appendChild(
      this.row(
        $t`レイヤー`,
        this.layerSelect(same((e) => e.layer), (v) => this.change($t`レイヤー変更`, (e) => ({ ...e, layer: v }))),
      ),
    );
    body.appendChild(this.row($t`色`, this.colorSelect(same((e) => (e.trueColor !== undefined ? -1 : e.color)))));
    body.appendChild(this.row($t`線種`, this.ltypeSelect(same((e) => e.lineType.toUpperCase()))));
    body.appendChild(this.row($t`線の太さ`, this.lweightSelect(same((e) => e.lineWeight ?? LW_BYLAYER))));

    if (sel.length === 1) this.details(body, sel[0]);
  }

  /** 選択中の図形すべてに変更を適用（元に戻せる） */
  private change(label: string, f: (e: Entity) => Entity): void {
    const sel = this.app.selectedEntities();
    this.app.commit(label, (ed) => ed.replace(sel.map((e) => [e, f(structuredClone(e))])));
    this.app.focusCommand();
  }

  private details(body: HTMLElement, e: Entity): void {
    const info = (k: string, v: string) => body.appendChild(this.row(k, text(v)));
    const n = (v: number) => (Math.round(v * 1000) / 1000).toString();
    const pt = (p: { x: number; y: number }) => `${n(p.x)}, ${n(p.y)}`;
    switch (e.type) {
      case 'line':
        info($t`始点`, pt(e.p1));
        info($t`終点`, pt(e.p2));
        info($t`長さ`, n(dist(e.p1, e.p2)));
        info($t`角度`, `${n(normAngle(angleOf(e.p1, e.p2)) / DEG)}°`);
        break;
      case 'circle':
        info($t`中心`, pt(e.c));
        body.appendChild(
          this.row($t`半径`, this.numInput(e.r, (v) => v > 0 && this.change($t`半径変更`, (x) => ({ ...x, r: v }) as Entity))),
        );
        info($t`直径`, n(e.r * 2));
        break;
      case 'arc':
        info($t`中心`, pt(e.c));
        body.appendChild(
          this.row($t`半径`, this.numInput(e.r, (v) => v > 0 && this.change($t`半径変更`, (x) => ({ ...x, r: v }) as Entity))),
        );
        info($t`開始角度`, `${n(normAngle(e.a0) / DEG)}°`);
        info($t`終了角度`, `${n(normAngle(e.a1) / DEG)}°`);
        info($t`弧の長さ`, n(e.r * sweepAngle(e.a0, e.a1)));
        break;
      case 'polyline':
        info($t`頂点数`, String(e.vertices.length));
        info($t`閉じる`, e.closed ? $t`はい` : $t`いいえ`);
        break;
      case 'text': {
        if (e.attdef) {
          // 属性定義: タグ・プロンプト・既定値
          info($t`種類`, $t`属性定義`);
          const tag = document.createElement('input');
          tag.value = e.tag ?? '';
          tag.addEventListener('change', () => {
            const v = tag.value.trim().toUpperCase();
            if (v && !/\s/.test(v)) this.change($t`属性定義の編集`, (x) => ({ ...x, tag: v }) as Entity);
            else tag.value = e.tag ?? '';
          });
          body.appendChild(this.row($t`タグ`, tag));
          const pr = document.createElement('input');
          pr.value = e.attdef.prompt;
          pr.addEventListener('change', () =>
            this.change($t`属性定義の編集`, (x) => (x.type === 'text' && x.attdef ? { ...x, attdef: { ...x.attdef, prompt: pr.value } } : x)),
          );
          body.appendChild(this.row($t`プロンプト`, pr));
        }
        const t = document.createElement('input');
        t.value = e.value;
        t.addEventListener('change', () => this.change($t`文字変更`, (x) => ({ ...x, value: t.value }) as Entity));
        body.appendChild(this.row(e.attdef ? $t`既定値` : $t`文字列`, t));
        body.appendChild(
          this.row($t`高さ`, this.numInput(e.height, (v) => v > 0 && this.change($t`文字高さ変更`, (x) => ({ ...x, height: v }) as Entity))),
        );
        info($t`角度`, `${n(normAngle(e.rotation) / DEG)}°`);
        const vt = document.createElement('input');
        vt.type = 'checkbox';
        vt.checked = !!e.vertical;
        vt.title = $t`縦書き（上から下へ。全角の字は起こして、半角の字は横に寝かせて並べます）`;
        vt.addEventListener('change', () => this.change(vt.checked ? $t`縦書きに` : $t`横書きに`, (x) => setVertical(x, vt.checked)));
        body.appendChild(this.row($t`縦書き`, vt));
        info($t`文字スタイル`, e.style);
        break;
      }
      case 'mtext':
        info($t`高さ`, n(e.height));
        info($t`内容`, e.value.slice(0, 80));
        break;
      case 'insert': {
        const blk = this.app.doc.getBlock(e.block);
        if (blk && blk.flags & 4) {
          const xi = xrefInfoOf(blk);
          info($t`外部参照`, $t`${e.block}（${XREF_STATUS_LABEL[xi.status]}）`);
          info($t`参照先`, xi.foundAt ?? xi.path);
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = $t`外部参照の管理…`;
          b.addEventListener('click', () => void this.app.xrefManager());
          body.appendChild(b);
        } else info($t`ブロック名`, e.block);
        info($t`挿入点`, pt(e.p));
        info($t`尺度`, `${n(e.sx)} × ${n(e.sy)}`);
        info($t`回転`, `${n(normAngle(e.rotation) / DEG)}°`);
        if (e.attribs.length) {
          info($t`属性`, e.attribs.map((a) => `${a.tag}=${a.value}`).join(' / '));
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = $t`属性の編集…`;
          b.addEventListener('click', () => void editInsertAttribs(this.app, e));
          body.appendChild(b);
        }
        break;
      }
      case 'dimension':
      {
        const t = document.createElement('input');
        t.value = e.text && e.text !== '<>' ? e.text : '';
        const measured = measuredTextOf(this.app.doc, e, this.app.settings.dim);
        t.placeholder = measured;
        t.title = $t`空にすると測った値に戻ります。<> と書いた所に測った値が入ります`;
        t.addEventListener('change', () => {
          const sel = this.app.selectedEntities();
          const pairs: [Entity, Entity][] = [];
          for (const x of sel) {
            if (x.type !== 'dimension') continue;
            const r = setDimText(this.app.doc, x, t.value.trim(), this.app.settings.dim);
            if (typeof r !== 'string') pairs.push([x, r]);
          }
          if (pairs.length) this.app.commit($t`寸法値の編集`, (ed) => ed.replace(pairs));
          this.app.focusCommand();
        });
        body.appendChild(this.row($t`寸法値の書き換え`, t));
        info($t`測った値`, measured);
        break;
      }
      case 'hatch':
        info($t`模様`, e.solid ? $t`塗りつぶし` : e.pattern);
        info($t`境界の数`, String(e.loops.length));
        if (!e.solid) {
          info($t`尺度`, n(e.patternScale));
          info($t`角度`, `${n(normAngle(e.patternAngle) / DEG)}°`);
        }
        {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = $t`模様・尺度・角度を変える…`;
          b.addEventListener('click', () => {
            const hs = this.app.selectedEntities().filter((x) => x.type === 'hatch');
            void this.app.editHatches(hs);
          });
          body.appendChild(b);
        }
        break;
      case 'viewport': {
        info($t`中心`, pt(e.c));
        info($t`大きさ`, `${n(e.w)} × ${n(e.h)}`);
        // 縮尺（1:100 など。100・1/100 でも入れられる）
        const sc = document.createElement('input');
        sc.value = scaleText(viewportScaleDenom(e));
        const listId = 'vp-scales';
        if (!document.getElementById(listId)) {
          const dl = document.createElement('datalist');
          dl.id = listId;
          for (const s of STANDARD_VP_SCALES) dl.appendChild(new Option(scaleText(s)));
          document.body.appendChild(dl);
        }
        sc.setAttribute('list', listId);
        sc.title = $t`1:100、1/100、100 のどれでも入れられます（拡大は 2:1）`;
        sc.addEventListener('change', () => {
          const d = parseScale(sc.value);
          if (!d) {
            this.app.log($t`縮尺が読めません（例: 1:100）`, 'error');
            return this.render();
          }
          this.change($t`ビューポートの縮尺`, (x) => (x.type === 'viewport' ? withScale(x, d) : x));
        });
        body.appendChild(this.row($t`縮尺`, sc));
        const check = (label: string, value: boolean, f: (v: boolean) => void): void => {
          const c = document.createElement('input');
          c.type = 'checkbox';
          c.checked = value;
          c.addEventListener('change', () => f(c.checked));
          body.appendChild(this.row(label, c));
        };
        check($t`中身を表示`, e.on, (v) => this.change(v ? $t`ビューポートを表示` : $t`ビューポートを非表示`, (x) => (x.type === 'viewport' ? { ...x, on: v } : x)));
        check($t`表示のロック`, !!e.locked, (v) => this.change(v ? $t`表示のロック` : $t`表示のロックの解除`, (x) => (x.type === 'viewport' ? { ...x, locked: v || undefined } : x)));
        if (e.twist) info($t`回転`, `${n(normAngle(e.twist) / DEG)}°`);
        if (e.frozenLayers?.length) info($t`非表示のレイヤー`, e.frozenLayers.join(', '));
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = $t`モデル全体を表示`;
        b.title = $t`モデルの図形がすべて入る、いちばん大きな標準の縮尺にします`;
        b.addEventListener('click', () => {
          const m = this.app.modelExtents();
          if (m) this.change($t`ビューポートをモデル全体に`, (x) => (x.type === 'viewport' ? fitViewport(x, m) : x));
        });
        const b2 = document.createElement('button');
        b2.type = 'button';
        b2.textContent = $t`中に入って動かす`;
        b2.title = $t`ホイールで拡大縮小、中ボタンのドラッグで移動（MS。ビューポートの中をダブルクリックでも）`;
        b2.addEventListener('click', () => this.app.enterViewport(e));
        const wrap = document.createElement('div');
        wrap.className = 'prop-buttons';
        wrap.append(b, b2);
        body.appendChild(wrap);
        break;
      }
    }
  }

  private row(label: string, control: HTMLElement): HTMLElement {
    const r = document.createElement('label');
    r.className = 'prop-row';
    const l = document.createElement('span');
    l.textContent = label;
    r.append(l, control);
    return r;
  }

  private layerSelect(value: string, onChange: (v: string) => void): HTMLSelectElement {
    const s = document.createElement('select');
    if (value === MIXED) s.appendChild(new Option($t`（混在）`, MIXED));
    // 外部参照のレイヤーには図形を置けない（AutoCAD と同じ）
    for (const L of this.app.doc.layers.values()) {
      if (isXrefDependent(this.app.doc, L.name) && key(L.name) !== key(value)) continue;
      s.appendChild(new Option(L.name, L.name));
    }
    s.value = value === MIXED ? MIXED : (this.app.doc.getLayer(value)?.name ?? value);
    s.addEventListener('change', () => s.value !== MIXED && onChange(s.value));
    return s;
  }

  private colorSelect(value: number | typeof MIXED): HTMLSelectElement {
    const s = document.createElement('select');
    if (value === MIXED) s.appendChild(new Option($t`（混在）`, MIXED));
    if (value === -1) s.appendChild(new Option($t`RGB 指定色`, '-1'));
    s.appendChild(new Option($t`ByLayer（レイヤー色）`, '256'));
    s.appendChild(new Option($t`ByBlock（ブロック色）`, '0'));
    for (let i = 1; i <= 9; i++) s.appendChild(new Option(`${i}: ${ACI_NAMES[i]}`, String(i)));
    if (typeof value === 'number' && value > 9 && value < 256) s.appendChild(new Option(`${value}`, String(value)));
    s.appendChild(new Option($t`その他の番号…`, 'other'));
    s.value = String(value);
    s.addEventListener('change', () => {
      let v = s.value;
      if (v === MIXED || v === '-1') return;
      if (v === 'other') {
        const r = prompt($t`色番号（1〜255）`);
        if (!r) return this.render();
        v = String(parseInt(r.normalize('NFKC'), 10));
      }
      const c = parseInt(v, 10);
      if (!(c >= 0 && c <= 256)) return this.render();
      this.change($t`色変更`, (e) => ({ ...e, color: c, trueColor: undefined }));
    });
    return s;
  }

  private ltypeSelect(value: string): HTMLSelectElement {
    const s = document.createElement('select');
    if (value === MIXED) s.appendChild(new Option($t`（混在）`, MIXED));
    s.appendChild(new Option('ByLayer', 'BYLAYER'));
    s.appendChild(new Option('ByBlock', 'BYBLOCK'));
    for (const lt of this.app.doc.lineTypes.values()) {
      s.appendChild(new Option(`${lt.name}${lt.description ? ' ' + lt.description : ''}`, lt.name.toUpperCase()));
    }
    s.value = value;
    if (s.value !== value) {
      s.appendChild(new Option(value, value));
      s.value = value;
    }
    s.addEventListener('change', () => {
      if (s.value === MIXED) return;
      const lt = this.app.doc.getLineType(s.value);
      const name = lt?.name ?? s.value;
      this.change($t`線種変更`, (e) => ({ ...e, lineType: name }));
    });
    return s;
  }

  /** 線の太さ（ByLayer・ByBlock・既定・0.00〜2.11 mm） */
  private lweightSelect(value: number | typeof MIXED): HTMLSelectElement {
    const s = document.createElement('select');
    if (value === MIXED) s.appendChild(new Option($t`（混在）`, MIXED));
    s.appendChild(new Option($t`ByLayer（レイヤーの太さ）`, '-1'));
    s.appendChild(new Option($t`ByBlock（ブロックの太さ）`, '-2'));
    s.appendChild(new Option($t`既定`, '-3'));
    for (const w of LINEWEIGHTS) s.appendChild(new Option(`${(w / 100).toFixed(2)} mm`, String(w)));
    s.value = String(value);
    if (s.value !== String(value)) {
      // 表にない値（読み込んだ図面の珍しい太さ）もそのまま見せる
      s.appendChild(new Option(`${((value as number) / 100).toFixed(2)} mm`, String(value)));
      s.value = String(value);
    }
    s.addEventListener('change', () => {
      if (s.value === MIXED) return;
      const v = parseInt(s.value, 10);
      this.change($t`線の太さ変更`, (e) => {
        const x = { ...e };
        if (v === LW_BYLAYER) delete x.lineWeight;
        else x.lineWeight = v;
        return x;
      });
    });
    return s;
  }

  private numInput(value: number, onChange: (v: number) => void): HTMLInputElement {
    const i = document.createElement('input');
    i.value = String(Math.round(value * 1e6) / 1e6);
    i.addEventListener('change', () => {
      const v = parseFloat(i.value.normalize('NFKC'));
      if (Number.isFinite(v)) onChange(v);
    });
    return i;
  }
}

function note(t: string): HTMLElement {
  const p = document.createElement('div');
  p.className = 'note';
  p.textContent = t;
  return p;
}

function text(t: string): HTMLElement {
  const s = document.createElement('span');
  s.className = 'value';
  s.textContent = t;
  return s;
}
