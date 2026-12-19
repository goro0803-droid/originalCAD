/**
 * 図面（ドキュメント）: レイヤー・線種・ブロック定義・図形を持つ。
 */
import type { Entity } from './entities.ts';
import type { Vec2 } from './geometry.ts';
import type { XrefInfo } from './xref.ts';
import type { LayoutDef } from './layout.ts';
import { $t } from '../i18n/index.ts';

export interface Layer {
  name: string;
  color: number;
  trueColor?: number;
  lineType: string;
  visible: boolean;
  frozen: boolean;
  locked: boolean;
  /** 印刷スタイル名（STB 用）。省略時は「Normal」 */
  plotStyle?: string;
  /** 線の太さ（1/100 mm）。省略時と -3 は既定 */
  lineWeight?: number;
}

export interface LineTypeDef {
  name: string;
  description: string;
  /** 正=線, 負=空白, 0=点（図面単位） */
  pattern: number[];
}

export interface BlockDef {
  name: string;
  base: Vec2;
  flags: number;
  entities: Entity[];
  /** 外部参照のとき（flags に 4）の、参照先と読み込みの状態 */
  xref?: XrefInfo;
}

export interface DocHeader {
  /** 読み込んだ DXF のバージョン（AC1009=R12, AC1015=2000 …） */
  acadVer: string;
  codePage: string;
  ltScale: number;
  /** 単位（4=mm） */
  insUnits: number;
  /** 名前の印刷スタイル（STB）を使う図面か（DXF・DWG の $PSTYLEMODE = 0） */
  namedPlotStyles?: boolean;
  /** 画面に線の太さを表示する図面か（DXF・DWG の $LWDISPLAY）。分からなければ undefined */
  lwDisplay?: boolean;
}

/** 日本の図面でよく使う線種（acadiso.lin 相当、mm） */
export const STANDARD_LINETYPES: LineTypeDef[] = [
  { name: 'CONTINUOUS', description: '実線', pattern: [] },
  { name: 'DASHED', description: '破線 __ __ __', pattern: [12.7, -6.35] },
  { name: 'HIDDEN', description: '隠れ線 _ _ _', pattern: [6.35, -3.175] },
  { name: 'CENTER', description: '一点鎖線 ____ _ ____', pattern: [31.75, -6.35, 6.35, -6.35] },
  { name: 'PHANTOM', description: '二点鎖線 ____ _ _ ____', pattern: [31.75, -6.35, 6.35, -6.35, 6.35, -6.35] },
  { name: 'DOT', description: '点線 . . . .', pattern: [0, -6.35] },
];

export const key = (name: string): string => name.toUpperCase();

export class CadDocument {
  layers = new Map<string, Layer>();
  lineTypes = new Map<string, LineTypeDef>();
  blocks = new Map<string, BlockDef>();
  entities: Entity[] = [];
  /** レイアウト（タブの順）。ペーパー空間の図形は、図形の layout でどれかを指す */
  layouts: LayoutDef[] = [];
  header: DocHeader = { acadVer: 'AC1009', codePage: 'ANSI_932', ltScale: 1, insUnits: 4 };
  currentLayer = '0';
  fileName = $t`無題.dxf`;
  /**
   * 読み込んだ形式ごとの追加情報。同じ形式で保存し直すときに使う
   * （例: jwwHeader = JWW の用紙・縮尺・レイヤ名などの設定）
   */
  sourceExtras: Record<string, unknown> = {};
  /** 変更のたびに増える番号（表示の作り直し判定に使う） */
  version = 0;

  private idCache: Map<number, Entity> | null = null;
  private idCacheVersion = -1;

  constructor(withDefaults = true) {
    this.ensureLayer('0', 7);
    if (withDefaults) for (const lt of STANDARD_LINETYPES) this.lineTypes.set(key(lt.name), { ...lt });
    else this.lineTypes.set('CONTINUOUS', { ...STANDARD_LINETYPES[0] });
  }

  getLayer(name: string): Layer | undefined {
    return this.layers.get(key(name));
  }

  ensureLayer(name: string, color = 7): Layer {
    let l = this.layers.get(key(name));
    if (!l) {
      l = { name, color, lineType: 'CONTINUOUS', visible: true, frozen: false, locked: false };
      this.layers.set(key(name), l);
    }
    return l;
  }

  getBlock(name: string): BlockDef | undefined {
    return this.blocks.get(key(name));
  }

  getLineType(name: string): LineTypeDef | undefined {
    return this.lineTypes.get(key(name));
  }

  touch(): void {
    this.version++;
  }

  findById(id: number): Entity | undefined {
    if (!this.idCache || this.idCacheVersion !== this.version) {
      this.idCache = new Map(this.entities.map((e) => [e.id, e]));
      this.idCacheVersion = this.version;
    }
    return this.idCache.get(id);
  }
}
