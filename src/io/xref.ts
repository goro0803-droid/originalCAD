/**
 * 外部参照の読み込み: 参照先のファイルを探して開き、外部参照のブロックの中身にする。
 * ファイルの読み方（アプリ版はファイルの場所から読む）は呼ぶ側が渡す。
 */
import { key, type BlockDef, type CadDocument } from '../core/document.ts';
import { clearXref, directChanger, mergeXref, xrefBlocks, xrefInfoOf, type DocChanger } from '../core/xref.ts';
import { openCadFile } from './formats.ts';
import { $t } from '../i18n/index.ts';

/** 場所からファイルを読む（無ければ null） */
export type ReadBytes = (path: string) => Promise<Uint8Array | null>;

/** 入れ子の外部参照をたどる深さ */
const MAX_DEPTH = 8;

const isAbsolute = (p: string): boolean => /^[a-zA-Z]:[\\/]/.test(p) || /^[\\/]{2}/.test(p) || p.startsWith('/');
const dirOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '');
export const baseNameOf = (p: string): string => p.split(/[\\/]/).pop() ?? p;

/** 「.」「..」を整理してつなぐ（Windows の区切りに揃える） */
function joinPath(dir: string, rel: string): string {
  const parts = `${dir}\\${rel}`.split(/[\\/]+/);
  const out: string[] = [];
  for (const s of parts) {
    if (s === '.' || s === '') continue;
    if (s === '..' && out.length > 1) out.pop();
    else out.push(s);
  }
  const lead = /^[\\/]{2}/.test(dir) ? '\\\\' : '';
  return lead + out.join('\\');
}

/**
 * 参照先を探す場所の候補（AutoCAD と同じ順）:
 * 保存されている場所 → 図面のフォルダーからの相対 → 図面と同じフォルダーの同じ名前のファイル
 */
export function xrefCandidates(path: string, hostPath: string | null): string[] {
  const out: string[] = [];
  const p = path.trim();
  if (!p) return out;
  const hostDir = hostPath ? dirOf(hostPath) : null;
  if (isAbsolute(p)) out.push(p);
  else if (hostDir) out.push(joinPath(hostDir, p));
  if (hostDir) out.push(joinPath(hostDir, baseNameOf(p)));
  const seen = new Set<string>();
  return out.filter((x) => {
    const k = x.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export interface XrefLoadResult {
  name: string;
  ok: boolean;
  message: string;
}

/**
 * 読み込んだバイト列から、外部参照の中身を作る。入れ子の外部参照は、読めれば一緒に読む（オーバーレイは読まない）
 */
export async function loadXrefBytes(
  doc: CadDocument,
  ch: DocChanger,
  blk: BlockDef,
  fileName: string,
  bytes: Uint8Array,
  foundAt: string,
  read: ReadBytes | null,
  chain: string[] = [],
): Promise<XrefLoadResult> {
  try {
    const { doc: src } = await openCadFile(fileName, bytes);
    if (read && chain.length < MAX_DEPTH) await resolveXrefs(src, foundAt, read, { nested: true, chain: [...chain, foundAt.toLowerCase()] });
    mergeXref(doc, ch, blk, src, foundAt);
    return { name: blk.name, ok: true, message: $t`外部参照「${blk.name}」を読み込みました: ${foundAt}` };
  } catch (err) {
    clearXref(doc, ch, blk, 'error', (err as Error).message);
    return { name: blk.name, ok: false, message: $t`外部参照「${blk.name}」を読めませんでした: ${foundAt} — ${(err as Error).message}` };
  }
}

/** 1 つの外部参照を、参照先を探して読み込む */
export async function loadXref(
  doc: CadDocument,
  ch: DocChanger,
  blk: BlockDef,
  hostPath: string | null,
  read: ReadBytes,
  chain: string[] = [],
): Promise<XrefLoadResult> {
  const info = xrefInfoOf(blk);
  const cands = xrefCandidates(info.path, hostPath);
  for (const c of cands) {
    if (chain.includes(c.toLowerCase()) || (hostPath && c.toLowerCase() === hostPath.toLowerCase())) {
      clearXref(doc, ch, blk, 'error', $t`自分自身を参照しています（循環参照）`);
      return { name: blk.name, ok: false, message: $t`外部参照「${blk.name}」は循環参照なので読み込みません` };
    }
    let bytes: Uint8Array | null = null;
    try {
      bytes = await read(c);
    } catch {
      bytes = null;
    }
    if (bytes) return loadXrefBytes(doc, ch, blk, baseNameOf(c), bytes, c, read, chain);
  }
  clearXref(doc, ch, blk, 'notfound');
  return {
    name: blk.name,
    ok: false,
    message: $t`外部参照「${blk.name}」の参照先が見つかりません: ${info.path || $t`（場所の記録なし）`}`,
  };
}

/**
 * 図面の外部参照のうち、まだ読み込んでいないものを読み込む（開いたとき）。
 * nested は入れ子の読み込みで、オーバーレイは読まない
 */
export async function resolveXrefs(
  doc: CadDocument,
  hostPath: string | null,
  read: ReadBytes,
  opts: { nested?: boolean; chain?: string[]; ch?: DocChanger } = {},
): Promise<XrefLoadResult[]> {
  const ch = opts.ch ?? directChanger(doc);
  const out: XrefLoadResult[] = [];
  for (const b of xrefBlocks(doc)) {
    const info = xrefInfoOf(b);
    if (info.status === 'loaded' || info.status === 'unloaded') continue;
    if (opts.nested && info.overlay) continue;
    // 途中で変わっているかもしれないので、今の定義を使う
    const cur = doc.blocks.get(key(b.name)) ?? b;
    out.push(await loadXref(doc, ch, cur, hostPath, read, opts.chain ?? []));
  }
  return out;
}
