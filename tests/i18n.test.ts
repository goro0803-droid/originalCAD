import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAst } from 'rolldown/parseAst';
import { $t, keyOf, setLangForTest, tr } from '../src/i18n/index.ts';
import { EN } from '../src/i18n/en.ts';

const root = path.resolve(import.meta.dirname, '..');
const JP = /[぀-ヿ㐀-鿿＀-￯]/;

function walk(d: string): string[] {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : [],
  );
}

/** ソースの $t`…` の鍵と、HTML に書いた日本語の文言 */
function usedKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  for (const file of walk(path.join(root, 'src'))) {
    const rel = path.relative(root, file).replaceAll('\\', '/');
    if (rel.startsWith('src/i18n/')) continue;
    const ast = parseAst(fs.readFileSync(file, 'utf8'), { lang: 'ts' });
    const visit = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(visit);
      const o = n as Record<string, unknown> & { type?: string; tag?: { name?: string }; quasi?: { quasis: { value: { cooked: string } }[] } };
      if (o.type === 'TaggedTemplateExpression' && o.tag?.name === '$t') keys.set(keyOf(o.quasi!.quasis.map((q) => q.value.cooked)), rel);
      for (const k of Object.keys(o)) if (typeof o[k] === 'object') visit(o[k]);
    };
    visit(ast);
  }
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const m of html.matchAll(/>([^<]+)</g)) {
    const s = m[1].trim();
    if (s && JP.test(s)) keys.set(s, 'index.html');
  }
  for (const m of html.matchAll(/(?:title|aria-label|placeholder)="([^"]+)"/g)) if (JP.test(m[1])) keys.set(m[1], 'index.html');
  return keys;
}

const holes = (s: string): number => (s.match(/\{\d*\}/g) ?? []).length;

describe('画面の言語', () => {
  afterEach(() => setLangForTest('ja'));

  it('日本語のときは文言をそのまま出す', () => {
    const n = 3;
    expect($t`${n} 個の図形を選択しました`).toBe('3 個の図形を選択しました');
    expect(tr('保存')).toBe('保存');
  });

  it('英語のときは対訳に値を入れて出す。対訳のない文言は日本語のまま', () => {
    setLangForTest('en');
    const n = 3;
    expect($t`${n} 個の図形を選択しました`).toBe('Selected 3 objects');
    expect($t`距離 = ${1}、角度 = ${2}°、X 増分 = ${3}、Y 増分 = ${4}`).toBe('Distance = 1, Angle = 2°, Delta X = 3, Delta Y = 4');
    expect($t`対訳のない文言 ${n}`).toBe('対訳のない文言 3');
    expect(tr('保存')).toBe('Save');
  });

  it('使っている文言すべてに英語の対訳がある', () => {
    const missing = [...usedKeys()].filter(([k]) => EN[k] === undefined).map(([k, f]) => `${f}: ${k}`);
    expect(missing).toEqual([]);
  });

  it('対訳の値の数（{}）が日本語と同じで、日本語の字が残っていない', () => {
    const used = usedKeys();
    const bad: string[] = [];
    for (const [k, v] of Object.entries(EN)) {
      if (holes(k) !== holes(v)) bad.push(`{} の数が違う: ${k} → ${v}`);
      if (JP.test(v.replace(/[＋×・―]/g, ''))) bad.push(`日本語が残っている: ${k} → ${v}`);
      if (!used.has(k)) bad.push(`使っていない対訳: ${k}`);
    }
    expect(bad).toEqual([]);
  });
});
