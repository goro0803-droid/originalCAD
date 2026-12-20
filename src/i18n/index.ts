/**
 * 画面の言語（日本語・英語）。
 *
 * 文言は日本語で書き、`$t` の印を付ける（$t`図形 ${n} 個`）。英語のときは、
 * 日本語の文言（値の所を {} にしたもの）を鍵にして en.ts の対訳を引く。
 * 対訳の中の {} は前から順に、{0}・{1} は番号の値に置き換える。対訳がなければ日本語のまま出す。
 *
 * 言語は起動したときに決まる（切り替えたら画面を読み込み直す）。
 * 部品の読み込み時に作る一覧（コマンドの名前など）も、その時の言語で作られる。
 */
import { EN } from './en.ts';

export type Lang = 'ja' | 'en';

export const LANG_KEY = 'originalCAD.lang';

function initialLang(): Lang {
  try {
    // 紹介ページの英語版からは「?lang=en」付きで開く。覚えたうえで URL から外す
    // （外さないと、オプションで言語を変えて読み込み直したときにも効いてしまうため）
    const loc = globalThis.location;
    if (loc?.search) {
      const url = new URL(loc.href);
      const q = url.searchParams.get('lang');
      if (q === 'en' || q === 'ja') {
        globalThis.localStorage?.setItem(LANG_KEY, q);
        url.searchParams.delete('lang');
        globalThis.history?.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    }
  } catch {
    // URL を読めない（テストなど）
  }
  try {
    const v = globalThis.localStorage?.getItem(LANG_KEY);
    if (v === 'en' || v === 'ja') return v;
  } catch {
    // localStorage が使えない（テストなど）
  }
  return 'ja';
}

let lang: Lang = initialLang();

export const currentLang = (): Lang => lang;

/** 言語を変える（覚えておく）。画面の文言を変えるには読み込み直しが要る */
export function saveLang(l: Lang): void {
  try {
    globalThis.localStorage?.setItem(LANG_KEY, l);
  } catch {
    // 覚えられなくても続ける
  }
}

const REOPEN_KEY = 'originalCAD.reopen';

/** 言語を切り替えて読み込み直すとき、開き直すファイルの場所を覚える（'' = 開き直さない） */
export function rememberReopen(path: string): void {
  try {
    globalThis.sessionStorage?.setItem(REOPEN_KEY, path);
  } catch {
    // 覚えられなくても続ける
  }
}

/** 読み込み直したあとに開き直すファイル（null = 読み込み直しではない）。一度読んだら消す */
export function takeReopen(): string | null {
  try {
    const v = globalThis.sessionStorage?.getItem(REOPEN_KEY) ?? null;
    globalThis.sessionStorage?.removeItem(REOPEN_KEY);
    return v;
  } catch {
    return null;
  }
}

/** テスト用: 今の言語をその場で変える */
export function setLangForTest(l: Lang): void {
  lang = l;
}

/** Web Worker 用: 画面側の言語に合わせる（Worker では覚えた言語を読めないため） */
export function setLangInWorker(l: Lang): void {
  lang = l;
}

/** 日本語の文言の鍵（値の所を {} にしたもの） */
export const keyOf = (strings: readonly string[]): string => strings.join('{}');

function fill(text: string, vals: readonly unknown[]): string {
  let i = 0;
  return text.replace(/\{(\d*)\}/g, (_, n: string) => String(vals[n === '' ? i++ : Number(n)] ?? ''));
}

/** 文言を今の言語にする（タグ付きテンプレート） */
export function $t(strings: TemplateStringsArray, ...vals: unknown[]): string {
  if (lang === 'en') {
    const en = EN[keyOf(strings)];
    if (en !== undefined) return fill(en, vals);
  }
  let s = strings[0];
  for (let i = 0; i < vals.length; i++) s += String(vals[i]) + strings[i + 1];
  return s;
}

/** 鍵になっている日本語の文言（値を入れたあとのもの）を今の言語にする。HTML の固定の文言に使う */
export function tr(text: string): string {
  if (lang !== 'en') return text;
  return EN[text] ?? text;
}

/** HTML に書いた文言（文字・title・aria-label・placeholder）を今の言語にする */
export function translateDom(root: ParentNode): void {
  if (lang !== 'en') return;
  const doc = (root as Node).ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const raw = n.nodeValue ?? '';
    const s = raw.trim();
    if (!s) continue;
    const en = EN[s];
    if (en !== undefined) n.nodeValue = raw.replace(s, en);
  }
  // 左の列のボタンなど、狭い所は短い英語（data-en）を使う
  for (const el of Array.from((root as Element).querySelectorAll<HTMLElement>('[data-en]'))) {
    const label = Array.from(el.childNodes).find((c) => c.nodeType === 3 && (c.nodeValue ?? '').trim());
    if (label) label.nodeValue = el.dataset.en!;
  }
  for (const el of Array.from((root as Element).querySelectorAll('[title],[aria-label],[placeholder]'))) {
    for (const a of ['title', 'aria-label', 'placeholder']) {
      const v = el.getAttribute(a);
      if (v && EN[v] !== undefined) el.setAttribute(a, EN[v]);
    }
  }
}
