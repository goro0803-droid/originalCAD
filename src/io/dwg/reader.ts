/**
 * DWG 読み込み（解読部分）。LibreDWG（WebAssembly）で DWG を解読し、共通の図形データに変換する。
 *
 * LibreDWG の本体はブラウザと Node（自動テスト）で読み込み方が違うため、
 * ここでは読み込み済みの LibreDWG を引数で受け取る（ブラウザ用の読み込みは loader.ts）。
 */
import { DwgCodePage, type DwgDatabase, type DwgEntity, type LibreDwgEx } from '@mlightcad/libredwg-web';
import type { CadDocument } from '../../core/document.ts';
import type { ImportReport } from '../dxf/reader.ts';
import { codePageToEncoding } from '../encoding.ts';
import { convertDwgDatabase, type DwgPlotStyles, type ExtraEntity } from './convert.ts';
import { $t } from '../../i18n/index.ts';

type DynGet = (entity: unknown, name: string) => unknown;

/**
 * LibreDWG（libredwg-web）の変換で、属性定義（ATTDEF）の既定値が抜ける不具合を避ける。
 * 変換は既定値（default_value）を読んだあと、文字の共通部分で text_value（属性定義にはない）を読み直して空にしてしまう。
 * 変換している間だけ、同じ図形の text_value が空なら、直前に読んだ default_value を返す
 */
export function withAttdefDefaults<T>(lib: LibreDwgEx, fn: () => T): T {
  const target = lib as unknown as { dwg_dynapi_entity_data: DynGet };
  const orig = target.dwg_dynapi_entity_data;
  let last: { entity: unknown; value: unknown } | null = null;
  target.dwg_dynapi_entity_data = function (this: unknown, entity: unknown, name: string): unknown {
    const v = orig.call(this, entity, name);
    if (name === 'default_value') last = { entity, value: v };
    else if (name === 'text_value' && last && last.entity === entity && (v === undefined || v === null || v === '')) return last.value;
    return v;
  };
  try {
    return fn();
  } finally {
    delete (target as Partial<typeof target>).dwg_dynapi_entity_data;
    if (target.dwg_dynapi_entity_data !== orig) target.dwg_dynapi_entity_data = orig;
  }
}

/** LibreDWG のエラー番号（128 以上は「続行できない」重大なエラー） */
const ERR_CRITICAL = 128;
const ERR_OUTOFMEM = 8192;

const ERR_NAMES: [number, string][] = [
  [1, $t`CRC の不一致`],
  [2, $t`未対応の機能`],
  [4, $t`未対応のクラス`],
  [8, $t`不正な種類`],
  [16, $t`不正なハンドル`],
  [32, $t`不正な拡張データ`],
  [64, $t`範囲外の値`],
  [128, $t`クラス情報なし`],
  [256, $t`セクションなし`],
  [512, $t`ページなし`],
  [1024, $t`内部エラー`],
  [2048, $t`DWG として不正`],
  [4096, $t`入出力エラー`],
  [8192, $t`メモリ不足`],
];

function errorText(code: number): string {
  return ERR_NAMES.filter(([bit]) => code & bit)
    .map(([, s]) => s)
    .join($t`・`);
}

interface ReadResult {
  error: number;
  data: number;
}

export function readDwg(lib: LibreDwgEx, bytes: Uint8Array, fileName: string): { doc: CadDocument; report: ImportReport } {
  const tmp = '/input.dwg';
  let res: ReadResult;
  lib.FS.writeFile(tmp, bytes);
  try {
    res = lib.dwg_read_file(tmp) as ReadResult;
  } finally {
    try {
      lib.FS.unlink(tmp);
    } catch {
      // 一時ファイルが無くても問題ない
    }
  }
  const warnings: string[] = [];
  if (res.error & ERR_OUTOFMEM) {
    if (res.data) lib.dwg_free(res.data);
    throw new Error($t`図面が大きすぎて、メモリが足りませんでした`);
  }
  if (!res.data) {
    throw new Error($t`DWG を解読できませんでした（${errorText(res.error) || $t`原因不明`}）。壊れているか、未対応の版の可能性があります`);
  }
  if (res.error >= ERR_CRITICAL) {
    warnings.push($t`DWG の一部を読めませんでした（${errorText(res.error)}）。表示が欠けている可能性があります`);
  }

  try {
    const ver = lib.dwg_get_version_type(res.data);
    const acadVer = ver?.hdr ?? '';
    const cpNum = lib.dwg_get_codepage(res.data) as number;
    const cpName = (DwgCodePage[cpNum] ?? '').replace(/^CP_/, '');
    // 2007 以降の DWG は文字列を UTF-16 で持つ。それより前はコードページ（日本語は ANSI_932 = Shift_JIS）
    const encoding = acadVer >= 'AC1021' ? 'utf-16' : (codePageToEncoding(cpName) ?? (cpName || $t`不明`));
    const { database, stats } = withAttdefDefaults(lib, () => lib.convertEx(res.data));
    if (stats?.unknownEntityCount) warnings.push($t`種類が分からない図形 ${stats.unknownEntityCount} 個を読み飛ばしました`);
    let extraEntities: ExtraEntity[] = [];
    try {
      extraEntities = collectExtraDimensions(lib, res.data, database);
    } catch {
      warnings.push($t`弧長寸法などの一部の寸法を読み込めませんでした`);
    }
    let plotStyles: DwgPlotStyles | undefined;
    try {
      plotStyles = collectPlotStyles(lib, res.data, acadVer >= 'AC1021' ? null : (codePageToEncoding(cpName) ?? 'shift_jis'));
    } catch {
      warnings.push($t`印刷スタイル名（STB 用）を読み込めませんでした`);
    }
    let xrefPaths: Map<string, string> | undefined;
    try {
      xrefPaths = collectXrefPaths(lib, res.data);
    } catch {
      warnings.push($t`外部参照の参照先の場所を読み込めませんでした`);
    }
    const result = convertDwgDatabase(database, {
      fileName,
      acadVer,
      codePage: cpName.startsWith('ANSI_') ? cpName : 'ANSI_932',
      encoding,
      warnings,
      extraEntities,
      plotStyles,
      xrefPaths,
    });
    // 壊れたファイルでも空のデータが返ってくるので、重大なエラーで何も読めなかったらエラーにする
    if (res.error >= ERR_CRITICAL && result.doc.entities.length === 0 && result.doc.blocks.size === 0) {
      throw new Error($t`DWG を解読できませんでした（${errorText(res.error)}）。壊れているか、未対応の版の可能性があります`);
    }
    return result;
  } finally {
    lib.dwg_free(res.data);
  }
}

/** オブジェクトの種類番号（LibreDWG の Dwg_Object_Type） */
const TYPE_BLOCK_HEADER = 49;

/** 外部参照のブロック名（大文字）→ 参照先の場所。ブロックの記録（BLOCK_HEADER）の xref_pname を読む */
function collectXrefPaths(lib: LibreDwgEx, data: number): Map<string, string> {
  const out = new Map<string, string>();
  const n = lib.dwg_get_num_objects(data);
  for (let i = 0; i < n; i++) {
    const obj = lib.dwg_get_object(data, i);
    if (!obj || lib.dwg_object_get_fixedtype(obj) !== TYPE_BLOCK_HEADER) continue;
    const tio = lib.dwg_object_to_object_tio(obj);
    const flags = lib.dwg_dynapi_entity_data<number>(tio, 'flag');
    if (!(Number(flags) & 4)) continue;
    const name = lib.dwg_dynapi_entity_data<string>(tio, 'name');
    const path = lib.dwg_dynapi_entity_data<string>(tio, 'xref_pname');
    if (typeof name === 'string' && name && typeof path === 'string') out.set(name.toUpperCase(), path);
  }
  return out;
}

const TYPE_ARC_DIMENSION = 527;
const TYPE_LARGE_RADIAL_DIMENSION = 653;

const hex = (n: number | bigint | undefined): string => (n ?? 0).toString(16).toUpperCase();

interface Ref {
  handleref?: { value: number };
  absolute_ref?: number;
}

/**
 * 弧長寸法（ARC_DIMENSION）と大きい半径の寸法（LARGE_RADIAL_DIMENSION）は、
 * ライブラリの変換機能が対応しておらず捨てられてしまうため、ここで直接拾い出す。
 * 見た目は寸法ブロック（*D…）にあるので、ブロック名・レイヤー・色が分かれば表示できる。
 */
function collectExtraDimensions(lib: LibreDwgEx, data: number, db: DwgDatabase): ExtraEntity[] {
  const layers = new Map(db.tables.LAYER.entries.map((l) => [l.handle, l.name]));
  const ltypes = new Map(db.tables.LTYPE.entries.map((l) => [l.handle, l.name]));
  const out: ExtraEntity[] = [];
  const n = lib.dwg_get_num_objects(data);
  for (let i = 0; i < n; i++) {
    const obj = lib.dwg_get_object(data, i);
    if (!obj) continue;
    const ft = lib.dwg_object_get_fixedtype(obj);
    if (ft !== TYPE_ARC_DIMENSION && ft !== TYPE_LARGE_RADIAL_DIMENSION) continue;
    const ent = lib.dwg_object_to_entity(obj);
    const tio = lib.dwg_object_to_entity_tio(obj);
    if (!ent || !tio) continue;
    const get = (field: string): unknown => lib.dwg_dynapi_entity_data(tio, field);
    const color = lib.dwg_object_entity_get_color_object(ent) as { index: number; rgb: number; method: number };
    const layerRef = lib.dwg_object_entity_get_layer_object_ref(ent) as Ref;
    const ltypeRef = lib.dwg_object_entity_get_ltype_object_ref(ent) as Ref;
    const owner = lib.dwg_object_entity_get_ownerhandle_object(ent) as Ref;
    const rgb = color.method === 0xc2 || ((color.rgb >>> 24) & 0xff) === 0xc2 ? color.rgb & 0xffffff : undefined;
    const entity = {
      type: 'DIMENSION',
      layer: layers.get(hex(layerRef?.handleref?.value)) ?? '0',
      lineType: ltypes.get(hex(ltypeRef?.handleref?.value)) ?? '',
      colorIndex: color.index,
      color: rgb,
      lineTypeScale: lib.dwg_object_entity_get_ltype_scale(ent),
      isVisible: !lib.dwg_object_entity_get_invisible(ent),
      name: lib.dwg_entity_get_block_name(tio, 'block'),
      definitionPoint: get('def_pt'),
      textPoint: get('text_midpt'),
      dimensionType: get('flag'),
      measurement: get('act_measurement'),
      text: get('user_text'),
      styleName: lib.dwg_entity_get_dimstyle_name(tio),
      extrusionDirection: get('extrusion'),
    } as unknown as DwgEntity;
    out.push({ owner: hex(owner?.absolute_ref), entity });
  }
  return out;
}

const TYPE_LAYER = 51;
const TYPE_DICTIONARY = 42;
const TYPE_DICTIONARYWDFLT = 626;

interface FieldValue<T> {
  success: boolean;
  data: T;
}

/**
 * 印刷スタイル名（STB 用）を読む。
 * 名前は辞書 ACAD_PLOTSTYLENAME（ACDBDICTIONARYWDFLT）の項目名で、図形・レイヤーはその項目（ACDBPLACEHOLDER）を指している。
 * 図形の plotstyle_flags: 0 = ByLayer・1 = ByBlock・2 = 辞書の既定・3 = 名前で指定
 */
function collectPlotStyles(lib: LibreDwgEx, data: number, narrow: string | null): DwgPlotStyles {
  const L = lib as unknown as {
    dwg_dynapi_header_value(d: number, f: string): FieldValue<number>;
    dwg_dynapi_common_value(o: unknown, f: string): FieldValue<number>;
    dwg_dynapi_entity_value(o: unknown, f: string): FieldValue<number>;
    dwg_ref_get_absref(p: number): number | null;
  };
  const mode = L.dwg_dynapi_header_value(data, 'PSTYLEMODE');
  const named = mode.success && mode.data === 0;
  const absref = (v: FieldValue<number>): string | null => {
    if (!v.success || !v.data) return null;
    const r = L.dwg_ref_get_absref(v.data);
    return r ? hex(r) : null;
  };
  const n = lib.dwg_get_num_objects(data);
  // 項目のハンドル → 名前（印刷スタイルの辞書は ACDBDICTIONARYWDFLT。古い図面では DICTIONARY のこともある）
  const names = new Map<string, string>();
  const entityRefs: [string, string][] = [];
  const layerRefs: [string, string][] = [];
  const entities = new Map<string, string>();
  for (let i = 0; i < n; i++) {
    const obj = lib.dwg_get_object(data, i);
    if (!obj) continue;
    const ft = lib.dwg_object_get_fixedtype(obj);
    const handle = hex(lib.dwg_object_get_handle_object(obj)?.value);
    const ent = lib.dwg_object_to_entity(obj);
    if (ent) {
      const tio = lib.dwg_object_to_entity_tio(obj);
      const flags = L.dwg_dynapi_common_value(tio, 'plotstyle_flags');
      if (!flags.success) continue;
      if (flags.data === 1) entities.set(handle, 'BYBLOCK');
      else if (flags.data === 3) {
        const ref = absref(L.dwg_dynapi_common_value(tio, 'plotstyle'));
        if (ref) entityRefs.push([handle, ref]);
      }
      continue;
    }
    if (ft === TYPE_LAYER) {
      const ref = absref(L.dwg_dynapi_entity_value(lib.dwg_object_to_object_tio(obj), 'plotstyle'));
      if (ref) layerRefs.push([handle, ref]);
    } else if (ft === TYPE_DICTIONARYWDFLT || ft === TYPE_DICTIONARY) {
      const tio = lib.dwg_object_to_object_tio(obj);
      const count = lib.dwg_dynapi_entity_data<number>(tio, 'numitems');
      if (!count) continue;
      const refs = lib.dwg_ptr_to_object_ref_array(lib.dwg_dynapi_entity_data(tio, 'itemhandles'), count) as Ref[];
      const texts = ft === TYPE_DICTIONARY ? lib.dwg_object_dictionary_get_texts(obj) : dictionaryTexts(lib, tio, count, narrow);
      // 印刷スタイルの辞書には必ず「Normal」がある。ほかの辞書の項目と取り違えないよう、それがある辞書だけ使う
      if (ft === TYPE_DICTIONARY && !texts.some((t) => t.toUpperCase() === 'NORMAL')) continue;
      refs.forEach((r, k) => {
        if (texts[k] && r?.absolute_ref) names.set(hex(r.absolute_ref), texts[k]);
      });
    }
  }
  for (const [h, ref] of entityRefs) {
    const name = names.get(ref);
    if (name) entities.set(h, name);
  }
  const layers = new Map<string, string>();
  for (const [h, ref] of layerRefs) {
    const name = names.get(ref);
    if (name) layers.set(h, name);
  }
  return { named, entities, layers };
}

/**
 * ACDBDICTIONARYWDFLT の項目名（ライブラリの関数は DICTIONARY にしか対応していないので、項目名の配列を直接読む）。
 * 読み出し関数は UTF-16 の文字列として読むので、2007 より前の図面（1 バイト文字）はバイト列に戻して、
 * 最初の 0 で切ってから図面のコードページで読み直す
 */
function dictionaryTexts(lib: LibreDwgEx, tio: unknown, count: number, narrow: string | null): string[] {
  const ptr = (lib as unknown as { dwg_dynapi_entity_value(o: unknown, f: string): FieldValue<number> }).dwg_dynapi_entity_value(tio, 'texts');
  if (!ptr.success || !ptr.data) return [];
  const wide = lib.dwg_ptr_to_wchar_string_array(ptr.data, count) as string[];
  if (!narrow) return wide;
  return wide.map((w) => {
    const bytes: number[] = [];
    for (let i = 0; i < (w ?? '').length; i++) {
      const c = w.charCodeAt(i);
      bytes.push(c & 0xff, c >> 8);
    }
    const end = bytes.indexOf(0);
    const body = new Uint8Array(end >= 0 ? bytes.slice(0, end) : bytes);
    try {
      return new TextDecoder(narrow).decode(body);
    } catch {
      return new TextDecoder('latin1').decode(body);
    }
  });
}
