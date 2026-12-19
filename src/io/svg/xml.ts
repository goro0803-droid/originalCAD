/**
 * 小さな XML の読み取り（SVG を読むため。ブラウザーの DOMParser に頼らず、テストでも同じに動くように自作）。
 *
 *  - 要素・属性・文字・CDATA を読む。コメント・処理命令（<?xml …?>）は読み飛ばす
 *  - 文字参照（&amp; &#x3042; など）と、DOCTYPE の中で定義した実体（Illustrator の &ns_svg; など）を展開する
 *  - 閉じ忘れなどの崩れたファイルも、なるべく読み進める
 */
import { $t } from '../../i18n/index.ts';

export interface XmlElement {
  /** 名前空間の接頭辞を除いた名前（svg:path → path） */
  name: string;
  /** 書かれたままの属性名（inkscape:label など）→ 値 */
  attrs: Map<string, string>;
  children: XmlNode[];
  parent: XmlElement | null;
}

export type XmlNode = XmlElement | string;

const BUILTIN: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const localName = (q: string): string => {
  const i = q.indexOf(':');
  return i >= 0 ? q.slice(i + 1) : q;
};

export function parseXml(text: string): XmlElement {
  const entities = new Map<string, string>();
  const len = text.length;
  let pos = 0;
  let root: XmlElement | null = null;
  const stack: XmlElement[] = [];

  const decode = (s: string, depth = 0): string => {
    if (!s.includes('&')) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z_][\w.-]*);/g, (all, ref: string) => {
      if (ref[0] === '#') {
        const cp = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      }
      if (ref in BUILTIN) return BUILTIN[ref];
      const v = entities.get(ref);
      // 実体の中の実体も展開する（入れ子は 8 段まで）
      return v !== undefined && depth < 8 ? decode(v, depth + 1) : all;
    });
  };

  const addText = (s: string): void => {
    const cur = stack[stack.length - 1];
    if (cur && s) cur.children.push(s);
  };

  /** DOCTYPE の中の <!ENTITY 名前 "値"> を覚える */
  const readDoctype = (): void => {
    const start = pos;
    let depth = 0;
    let quote = '';
    for (; pos < len; pos++) {
      const c = text[pos];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '[') depth++;
      else if (c === ']') depth--;
      else if (c === '>' && depth <= 0) break;
    }
    const body = text.slice(start, pos);
    pos++;
    const re = /<!ENTITY\s+([A-Za-z_][\w.-]*)\s+(?:"([^"]*)"|'([^']*)')/g;
    for (let m = re.exec(body); m; m = re.exec(body)) entities.set(m[1], m[2] ?? m[3] ?? '');
  };

  while (pos < len) {
    const lt = text.indexOf('<', pos);
    if (lt < 0) {
      addText(decode(text.slice(pos)));
      break;
    }
    if (lt > pos) addText(decode(text.slice(pos, lt)));
    pos = lt;
    if (text.startsWith('<!--', pos)) {
      const e = text.indexOf('-->', pos + 4);
      pos = e < 0 ? len : e + 3;
    } else if (text.startsWith('<![CDATA[', pos)) {
      const e = text.indexOf(']]>', pos + 9);
      addText(text.slice(pos + 9, e < 0 ? len : e));
      pos = e < 0 ? len : e + 3;
    } else if (text.startsWith('<?', pos)) {
      const e = text.indexOf('?>', pos + 2);
      pos = e < 0 ? len : e + 2;
    } else if (/^<!DOCTYPE/i.test(text.slice(pos, pos + 9))) {
      pos += 9;
      readDoctype();
    } else if (text.startsWith('<!', pos)) {
      const e = text.indexOf('>', pos);
      pos = e < 0 ? len : e + 1;
    } else if (text[pos + 1] === '/') {
      // 閉じタグ: 同じ名前の開いている要素まで閉じる（閉じ忘れを許す）
      const e = text.indexOf('>', pos);
      const q = text.slice(pos + 2, e < 0 ? len : e).trim();
      pos = e < 0 ? len : e + 1;
      const name = localName(q);
      const i = stack.map((s) => s.name).lastIndexOf(name);
      if (i >= 0) stack.length = i;
    } else {
      // 開きタグ
      const m = /^<([A-Za-z_][\w.:-]*)/.exec(text.slice(pos, pos + 256));
      if (!m) {
        addText('<');
        pos++;
        continue;
      }
      pos += m[0].length;
      const el: XmlElement = { name: localName(m[1]), attrs: new Map(), children: [], parent: stack[stack.length - 1] ?? null };
      let selfClose = false;
      for (;;) {
        while (pos < len && /\s/.test(text[pos])) pos++;
        if (pos >= len) break;
        if (text[pos] === '>') {
          pos++;
          break;
        }
        if (text.startsWith('/>', pos)) {
          pos += 2;
          selfClose = true;
          break;
        }
        // 属性名
        const n0 = pos;
        while (pos < len && !/[\s=/>]/.test(text[pos])) pos++;
        if (pos === n0) {
          pos++;
          continue;
        }
        const name = text.slice(n0, pos);
        while (pos < len && /\s/.test(text[pos])) pos++;
        let value = '';
        if (text[pos] === '=') {
          pos++;
          while (pos < len && /\s/.test(text[pos])) pos++;
          const q = text[pos];
          if (q === '"' || q === "'") {
            // 値はとても長いことがある（path の d）ので、閉じる引用符を探す
            const e = text.indexOf(q, pos + 1);
            value = text.slice(pos + 1, e < 0 ? len : e);
            pos = e < 0 ? len : e + 1;
          } else {
            const v0 = pos;
            while (pos < len && !/[\s>]/.test(text[pos])) pos++;
            value = text.slice(v0, pos);
          }
        }
        el.attrs.set(name, decode(value));
      }
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(el);
      else if (!root) root = el;
      if (!selfClose && (parent || root === el)) stack.push(el);
    }
  }
  if (!root) throw new Error($t`XML の要素がありません`);
  return root;
}

/** 要素の中の文字を、子の要素の分もまとめて返す */
export function textOf(el: XmlElement): string {
  let s = '';
  for (const c of el.children) s += typeof c === 'string' ? c : textOf(c);
  return s;
}
