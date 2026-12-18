/**
 * Windows アプリ版（Tauri）のコマンドを、このパソコン用の設定をつけて実行する。
 *  - Rust は MSVC 版を使う（このパソコンの Rust の既定は GNU 版で、Tauri は MSVC 版が必要なため）
 *  - 作る途中のファイル（数 GB になる）は OneDrive の外（%LOCALAPPDATA%\originalCAD-build）に置く
 *  - build のあとは、できたアプリ（exe）・ZIP 版・インストーラーを release フォルダーに置く
 *
 * 使い方: node scripts/tauri.ts dev / node scripts/tauri.ts build [--no-bundle] / node scripts/tauri.ts icon <画像>
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeNotices } from './notices.ts';
import { makeZip } from './zip.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
const target = process.env.CARGO_TARGET_DIR ?? join(local, 'originalCAD-build', 'target');
const env = {
  ...process.env,
  CARGO_TARGET_DIR: target,
  RUSTUP_TOOLCHAIN: process.env.RUSTUP_TOOLCHAIN ?? 'stable-x86_64-pc-windows-msvc',
};

const args = process.argv.slice(2);
const cli = join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
// 作り始めた時刻（これより後にできたインストーラーだけを写すため。ファイルの時刻の誤差を見込んで 2 秒前にする）
const startedAt = Date.now() - 2000;
const r = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit', env, cwd: root });
if (r.status !== 0) process.exit(r.status ?? 1);

if (args[0] === 'build') {
  const out = join(root, 'release');
  mkdirSync(out, { recursive: true });
  const exe = join(target, 'release', 'originalCAD.exe');
  if (existsSync(exe)) {
    copyFileSync(exe, join(out, 'originalCAD.exe'));
    console.log(`アプリ: ${join(out, 'originalCAD.exe')}`);
    console.log(`ZIP 版: ${writeZip(exe, out)}`);
  }
  // 今回作ったインストーラーだけを写す（前の版や、作り直す前のものは写さない）。
  // exe はインストーラーを作ったあとにも書き直されるので、exe の時刻ではなく作り始めた時刻と比べる
  const nsis = join(target, 'release', 'bundle', 'nsis');
  if (existsSync(nsis)) {
    for (const f of readdirSync(nsis)) {
      if (!f.endsWith(`_${appVersion()}_x64-setup.exe`) || statSync(join(nsis, f)).mtimeMs < startedAt) continue;
      copyFileSync(join(nsis, f), join(out, f));
      console.log(`インストーラー: ${join(out, f)}`);
    }
  }
}

/** アプリの版（src-tauri/tauri.conf.json の version） */
function appVersion(): string {
  return (JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')) as { version: string }).version;
}

/** ソースコードの公開場所（site/config.json の repo。未設定なら、その旨を書く） */
function sourceUrl(): string {
  const repo = (JSON.parse(readFileSync(join(root, 'site', 'config.json'), 'utf8')) as { repo?: string }).repo;
  if (repo) return repo;
  console.warn('注意: site/config.json の repo（ソースコードの公開場所）が未設定です。ZIP の説明書には「準備中」と書きます');
  return '（公開の準備中）';
}

/** exe と説明書を「originalCAD-版」フォルダーに入れた ZIP を作る */
function writeZip(exe: string, out: string): string {
  const conf = { version: appVersion() };
  const folder = `originalCAD-${conf.version}`;
  const date = statSync(exe).mtime;
  // メモ帳などで文字化けしないよう、BOM 付き UTF-8・改行 CRLF にする
  const readme = readFileSync(join(root, 'src-tauri', 'zip-readme.txt'), 'utf8')
    .replaceAll('{version}', conf.version)
    .replaceAll('{repo}', sourceUrl())
    .replace(/\r?\n/g, '\r\n');
  const zip = makeZip([
    { name: `${folder}/originalCAD.exe`, data: readFileSync(exe), date },
    { name: `${folder}/はじめにお読みください.txt`, data: new TextEncoder().encode(`﻿${readme}`), date },
    // ライセンス（GPL-3.0 の全文と、組み込んでいる部品のライセンス）
    { name: `${folder}/LICENSE.txt`, data: readFileSync(join(root, 'LICENSE')), date },
    { name: `${folder}/THIRD-PARTY-NOTICES.txt`, data: new TextEncoder().encode(`﻿${makeNotices(root)}`), date },
  ]);
  const file = join(out, `${folder}-windows-x64.zip`);
  writeFileSync(file, zip);
  return file;
}
