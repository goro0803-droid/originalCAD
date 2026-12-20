/**
 * 公開用のサイトを site-dist/ に作る。
 *  - トップ（紹介ページ・日本語 index.html／英語 en.html）、プライバシーポリシー：site/ の下のページ
 *  - ブラウザ版の CAD：site-dist/app/（ふだんの画面と同じもの。広告は出さない）
 *  - LICENSE.txt（GPL-3.0 の全文）と THIRD-PARTY-NOTICES.txt（使っている部品のライセンス）
 *
 * 設定は site/config.json：
 *   repo          ソースコードの公開場所（例 https://github.com/名前/originalCAD）。Windows 版の配布もここの Releases
 *   operator      運営者の名前（プライバシーポリシーに出す）
 *   policyUpdated プライバシーポリシーの最終更新日
 *   adsenseClient Google AdSense の「ca-pub-…」。空なら広告を入れない
 *   adSlotTop / adSlotBottom  紹介ページの広告ユニットの番号。空なら自動広告だけ
 *   adSlotApp     ブラウザ版の右下の広告ユニット（300×250）の番号。空なら出さない
 *   siteUrl・sponsorUrl  お知らせの画面のリンク（src/ui/notice.ts が読む）
 *   goatcounter   アクセス数を数える GoatCounter の送り先（例 https://名前.goatcounter.com/count）。空なら数えない
 *   googleSiteVerification  Google Search Console の確認用の HTML タグの content の値。空なら入れない
 *
 * siteUrl があれば、検索エンジンに知らせるページの一覧 sitemap.xml も作る（Search Console の「サイトマップ」に出す）
 *
 * 使い方: npm run site（できたものの確認は npm run site:preview）
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeNotices } from './notices.ts';

interface Config {
  repo: string;
  operator: string;
  policyUpdated: string;
  adsenseClient: string;
  adSlotTop: string;
  adSlotBottom: string;
  adSlotApp: string;
  goatcounter?: string;
  siteUrl?: string;
  googleSiteVerification?: string;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'site-dist');
const cfg = JSON.parse(readFileSync(join(root, 'site', 'config.json'), 'utf8')) as Config;
const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;

const warnings: string[] = [];
if (!/^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(cfg.repo)) {
  warnings.push('site/config.json の repo（ソースコードの公開場所）が未設定です。リンクが仮のものになります');
}
const repo = cfg.repo || 'https://github.com/OWNER/originalCAD';
const client = cfg.adsenseClient.trim();
if (client && !/^ca-pub-\d+$/.test(client)) throw new Error(`adsenseClient は「ca-pub-数字」の形にしてください: ${client}`);
const counter = (cfg.goatcounter ?? '').trim();
if (counter && !/^https:\/\/[a-z0-9-]+\.goatcounter\.com\/count$/.test(counter)) {
  throw new Error(`goatcounter は「https://名前.goatcounter.com/count」の形にしてください: ${counter}`);
}
// Google Search Console の確認用のタグ（トップの紹介ページだけに入れる）。
// タグをまるごと貼ったときは content の値だけを取り出す
const gsvRaw = (cfg.googleSiteVerification ?? '').trim();
const gsv = gsvRaw.match(/content\s*=\s*"([^"]*)"/)?.[1] ?? gsvRaw;
if (gsv && !/^[A-Za-z0-9_-]{10,100}$/.test(gsv)) throw new Error(`googleSiteVerification の値が正しくありません: ${gsv}`);
const gsvHead = gsv ? `<meta name="google-site-verification" content="${gsv}" />` : '';
const siteUrl = (cfg.siteUrl ?? '').trim();
if (siteUrl && !/^https:\/\/[^\s"<>]+\/$/.test(siteUrl)) throw new Error(`siteUrl は「https://…/」の形（最後に /）にしてください: ${siteUrl}`);
// アクセス数を数える部品（Cookie を使わない GoatCounter）。紹介ページとブラウザ版に入れる。Windows 版には入れない
const counterHead = counter
  ? `<script data-goatcounter="${counter}" async src="https://gc.zgo.at/count.js"></script>`
  : '';
const analyticsJa =
  'このサイトとブラウザ版では、見られたページの数を知るために <a href="https://www.goatcounter.com/" rel="noopener">GoatCounter</a> を使っています。' +
  'GoatCounter は Cookie を使わず、IP アドレスも保存しません。数えるのは、開かれたページ、どこから来たか、ブラウザの種類、画面の大きさ、おおよその国だけで、一人ひとりを見分けることはしません。' +
  '開いた図面の中身が送られることはありません。';
const noAnalyticsJa = '運営者が、アクセス解析のための仕組みを別に入れることはしていません。';
const analyticsEn =
  'This site and the browser version use <a href="https://www.goatcounter.com/" rel="noopener">GoatCounter</a> to count page views. ' +
  'It uses no cookies and does not store IP addresses; it records only the page, referrer, browser, screen size and approximate country. Your drawings are never sent.';
const noAnalyticsEn = 'No analytics tool is used.';

// 1. ブラウザ版の CAD（相対パスで作り、app/ の下に置く）
rmSync(out, { recursive: true, force: true });
const vite = join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const r = spawnSync(process.execPath, [vite, 'build', '--base', './', '--outDir', join(out, 'app'), '--emptyOutDir'], {
  cwd: root,
  stdio: 'inherit',
});
if (r.status !== 0) process.exit(r.status ?? 1);

// 1b. ブラウザ版の右下の広告（adsenseClient と adSlotApp があるときだけ。大きさは 300×250 に固定）
if (client && cfg.adSlotApp) {
  const appHtml = join(out, 'app', 'index.html');
  const before = readFileSync(appHtml, 'utf8');
  const slot = '<div id="ad-slot" hidden><span class="ad-label">広告</span></div>';
  if (!before.includes(slot)) throw new Error('ブラウザ版の index.html に広告の枠が見つかりません');
  const after = before
    .replace('</head>', `  ${adsHeadOf(client)}\n  </head>`)
    .replace(
      slot,
      `<div id="ad-slot"><span class="ad-label">広告</span><ins class="adsbygoogle" style="display:inline-block;width:300px;height:250px" data-ad-client="${client}" data-ad-slot="${cfg.adSlotApp}"></ins><script>(adsbygoogle = window.adsbygoogle || []).push({});</script></div>`,
    );
  writeFileSync(appHtml, after);
}

// 1c. ブラウザ版のアクセス数
if (counterHead) {
  const appHtml = join(out, 'app', 'index.html');
  const before = readFileSync(appHtml, 'utf8');
  if (!before.includes('</head>')) throw new Error('ブラウザ版の index.html に </head> がありません');
  writeFileSync(appHtml, before.replace('</head>', `  ${counterHead}\n  </head>`));
}

// 2. 紹介ページ
const adsHead = client ? adsHeadOf(client) : '';
const adBlock = (slot: string): string =>
  client && slot
    ? `<div class="ad"><ins class="adsbygoogle" style="display:block" data-ad-client="${client}" data-ad-slot="${slot}" data-ad-format="auto" data-full-width-responsive="true"></ins><script>(adsbygoogle = window.adsbygoogle || []).push({});</script></div>`
    : '';
for (const page of ['index.html', 'en.html', 'privacy.html']) {
  const html = readFileSync(join(root, 'site', page), 'utf8')
    .replaceAll('{{ADS_HEAD}}', adsHead)
    .replace('</head>', counterHead ? `  ${counterHead}\n  </head>` : '</head>')
    .replace('</head>', page === 'index.html' && gsvHead ? `  ${gsvHead}\n  </head>` : '</head>')
    .replaceAll('{{ANALYTICS_JA}}', counter ? analyticsJa : noAnalyticsJa)
    .replaceAll('{{ANALYTICS_EN}}', counter ? analyticsEn : noAnalyticsEn)
    .replaceAll('<!--AD:top-->', adBlock(cfg.adSlotTop))
    .replaceAll('<!--AD:bottom-->', adBlock(cfg.adSlotBottom))
    .replaceAll('{{REPO}}', repo)
    .replaceAll('{{VERSION}}', version)
    .replaceAll('{{OPERATOR}}', escapeHtml(cfg.operator || 'originalCAD 開発者'))
    .replaceAll('{{UPDATED}}', escapeHtml(cfg.policyUpdated));
  const left = html.match(/\{\{[A-Z_]+\}\}/);
  if (left) throw new Error(`${page} に置き換えていない印があります: ${left[0]}`);
  writeFileSync(join(out, page), html);
}
copyFileSync(join(root, 'site', 'site.css'), join(out, 'site.css'));
copyFileSync(join(root, 'src-tauri', 'app-icon.svg'), join(out, 'icon.svg'));

// 3. ライセンス
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE.txt'));
writeFileSync(join(out, 'THIRD-PARTY-NOTICES.txt'), `﻿${makeNotices(root, false)}`);

// 4. 広告の ads.txt（AdSense を使うとき）と、GitHub Pages 用の印
//    （GitHub Pages は、名前が _ で始まるファイルを既定で公開しない。.nojekyll でそれを止める）
if (client) writeFileSync(join(out, 'ads.txt'), `google.com, ${client.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0\n`);
writeFileSync(join(out, '.nojekyll'), '');

// 5. 検索エンジンに知らせるページの一覧（日本語と英語の紹介ページは、互いに言語違いのページとして結ぶ）
if (siteUrl) {
  const today = new Date().toISOString().slice(0, 10);
  const langs = `<xhtml:link rel="alternate" hreflang="ja" href="${siteUrl}" /><xhtml:link rel="alternate" hreflang="en" href="${siteUrl}en.html" />`;
  const urls: [string, string][] = [
    ['', langs],
    ['en.html', langs],
    ['app/', ''],
    ['privacy.html', ''],
  ];
  const body = urls.map(([p, alt]) => `  <url><loc>${siteUrl}${p}</loc><lastmod>${today}</lastmod>${alt}</url>`).join('\n');
  writeFileSync(
    join(out, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${body}\n</urlset>\n`,
  );
}

console.log(`サイト: ${out}`);
for (const w of warnings) console.warn(`注意: ${w}`);

function adsHeadOf(client: string): string {
  return `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${client}" crossorigin="anonymous"></script>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
