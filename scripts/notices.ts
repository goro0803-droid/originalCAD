/**
 * 配布物に入れる「使っている部品とライセンス」（THIRD-PARTY-NOTICES.txt）の中身を作る。
 *  - JavaScript の部品：package.json の dependencies（画面に組み込まれるもの）
 *  - Rust の部品：Windows アプリ版の exe に組み込まれるもの（cargo metadata で調べる）
 * 部品に入っているライセンスの文書をそのまま写す（同じ文書は 2 回目から「〜と同じ」とする）
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface Part {
  name: string;
  version: string;
  license: string;
  url?: string;
  dir: string;
  /** 部品にライセンスの文書がないときに添える説明 */
  note?: string;
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)/i;

/** rust = false のときは画面の部品だけ（ブラウザ版のサイト用。Rust の部品はブラウザ版に入らない） */
export function makeNotices(root: string, rust = true): string {
  const js = jsParts(root);
  const rs = rust ? rustParts(root) : [];
  const out: string[] = [];
  out.push(
    'originalCAD が使っている部品とライセンス',
    '========================================',
    '',
    'originalCAD 本体は GPL-3.0-or-later です（LICENSE.txt）。',
    '中に組み込んでいる部品と、そのライセンスは次のとおりです。',
    '',
    `■ 画面（JavaScript）の部品 ${js.length} 個`,
    ...js.map((p) => `  ${p.name} ${p.version}  ${p.license}`),
    ...(rust
      ? ['', `■ Windows アプリ版（Rust）の部品 ${rs.length} 個`, ...rs.map((p) => `  ${p.name} ${p.version}  ${p.license}`)]
      : []),
    '',
    '■ 参考にした資料（部品としては組み込んでいません）',
    '  ezjww（MIT License, Copyright (c) 2026 k-tanaka）https://github.com/monozukuri-ai/ezjww',
    '    Jw_cad の DOS 版の図面（JWC）のファイルの作りを、この資料とソースコードを読んで調べました。',
    '    読み込みの処理は originalCAD で独自に書いたもので、ezjww のコードは含みません。',
    '',
    '',
    '各部品のライセンスの文書',
    '========================',
  );
  const seen = new Map<string, string>();
  for (const p of [...js, ...rs]) {
    out.push('', '----------------------------------------', `${p.name} ${p.version}（${p.license}）`);
    if (p.url) out.push(p.url);
    if (p.note) out.push('', p.note);
    const files = licenseFiles(p.dir);
    if (!files.length && !p.note) {
      out.push('', `この部品にはライセンスの文書が入っていません。${p.license} の条件で使っています（詳しくは上の公開場所をご覧ください）。`);
    }
    for (const f of files) {
      const text = readFileSync(join(p.dir, f), 'utf8').replace(/\r\n/g, '\n').trim();
      const first = seen.get(text);
      if (first) {
        out.push('', `${f}: ${first} と同じ文書`);
      } else {
        seen.set(text, `${p.name} ${p.version} の ${f}`);
        out.push('', `${f}:`, '', text);
      }
    }
  }
  return `${out.join('\n')}\n`;
}

function jsParts(root: string): Part[] {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  return Object.keys(pkg.dependencies ?? {})
    .sort()
    .map((name) => {
      const dir = join(root, 'node_modules', ...name.split('/'));
      const q = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
        version: string;
        license?: string;
        repository?: string | { url?: string };
      };
      const repo = typeof q.repository === 'string' ? q.repository : q.repository?.url;
      const part: Part = { name, version: q.version, license: q.license ?? '不明', url: repo?.replace(/^git\+/, ''), dir };
      if (name === '@mlightcad/libredwg-web') {
        part.note =
          'DWG の読み込みに使っています。GNU LibreDWG（Copyright (C) Free Software Foundation, Inc.）を WebAssembly にしたもので、\n' +
          'GPL-3.0 です。ライセンスの全文は LICENSE.txt（originalCAD 本体と同じ GNU GPL 第 3 版）をご覧ください。\n' +
          'LibreDWG のソースコード: https://www.gnu.org/software/libredwg/';
      }
      return part;
    });
}

interface CargoMeta {
  packages: { id: string; name: string; version: string; license?: string | null; repository?: string | null; manifest_path: string }[];
  resolve: { root: string; nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[] };
}

/** exe に組み込まれる Rust の部品（ビルド用・テスト用の部品は除く） */
function rustParts(root: string): Part[] {
  const r = spawnSync(
    'cargo',
    ['metadata', '--format-version', '1', '--offline', '--filter-platform', 'x86_64-pc-windows-msvc'],
    {
      cwd: join(root, 'src-tauri'),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, RUSTUP_TOOLCHAIN: process.env.RUSTUP_TOOLCHAIN ?? 'stable-x86_64-pc-windows-msvc' },
    },
  );
  if (r.status !== 0) throw new Error(`cargo metadata に失敗しました: ${r.stderr}`);
  const meta = JSON.parse(r.stdout) as CargoMeta;
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const used = new Set<string>();
  const stack = [meta.resolve.root];
  while (stack.length) {
    const id = stack.pop()!;
    if (used.has(id)) continue;
    used.add(id);
    for (const d of nodes.get(id)?.deps ?? []) {
      if (d.dep_kinds.some((k) => k.kind === null)) stack.push(d.pkg);
    }
  }
  used.delete(meta.resolve.root);
  return meta.packages
    .filter((p) => used.has(p.id))
    .map((p) => ({
      name: p.name,
      version: p.version,
      license: p.license ?? '不明',
      url: p.repository ?? undefined,
      dir: dirname(p.manifest_path),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function licenseFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f) && !/\.(json|rs|toml|ts|js)$/i.test(f))
    .sort();
}
