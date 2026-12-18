/**
 * お知らせの画面（起動したときと、そのあと 30 分ごと）。
 * 広告の会社の広告ではなく、自前の案内（応援のお願い・サイトへのリンク）を出す。
 *  - 作図の途中（コマンドの途中・別の画面を開いている・直前まで操作していた）には出さず、手が止まったときに出す
 *  - 閉じるボタンですぐ消せる。待ち時間は付けない
 * リンク先は site/config.json（siteUrl・sponsorUrl）
 */
import siteConfig from '../../site/config.json';
import { el } from './dom.ts';
import { $t } from '../i18n/index.ts';

/** お知らせを出す間隔 */
export const NOTICE_INTERVAL_MS = 30 * 60 * 1000;
/** 最後の操作から、これだけ手が止まっていたら出してよい */
export const NOTICE_QUIET_MS = 5 * 1000;
/** 起動してから最初のお知らせまで（画面の準備ができるのを待つ） */
export const NOTICE_FIRST_MS = 1500;

/** いつお知らせを出すかを決める（時刻は ms。画面に関わらないので自動テストできる） */
export class NoticeSchedule {
  private next: number;
  private readonly interval: number;
  private readonly quiet: number;

  constructor(now: number, interval = NOTICE_INTERVAL_MS, quiet = NOTICE_QUIET_MS, first = NOTICE_FIRST_MS) {
    this.next = now + first;
    this.interval = interval;
    this.quiet = quiet;
  }

  /** 今出してよいか。idle = コマンドの途中でも別の画面を開いてもいない、lastActivity = 最後に操作した時刻 */
  due(now: number, idle: boolean, lastActivity: number): boolean {
    return now >= this.next && idle && now - lastActivity >= this.quiet;
  }

  /** お知らせを閉じた（次は閉じた時刻から数える） */
  closed(now: number): void {
    this.next = now + this.interval;
  }
}

export interface NoticeHost {
  /** コマンドの途中でも、別の画面を開いてもいない */
  isIdle(): boolean;
  /** リンクを開く（ブラウザ版は新しいタブ、アプリ版はふだんのブラウザ） */
  openUrl(url: string): void;
}

/** お知らせを始める。起動したときに 1 回、そのあと 30 分ごと */
export function startNotices(host: NoticeHost): void {
  let lastActivity = 0;
  const touch = (): void => {
    lastActivity = Date.now();
  };
  for (const ev of ['pointerdown', 'keydown', 'wheel'] as const) window.addEventListener(ev, touch, { capture: true, passive: true });

  const schedule = new NoticeSchedule(Date.now(), NOTICE_INTERVAL_MS, NOTICE_QUIET_MS, NOTICE_FIRST_MS);
  // 起動したときは、まだ操作していないので「手が止まっている」とみなす
  let open = false;
  const check = (): void => {
    if (open || !schedule.due(Date.now(), host.isIdle(), lastActivity)) return;
    open = true;
    void showNotice(host).then(() => {
      open = false;
      schedule.closed(Date.now());
    });
  };
  window.setTimeout(check, NOTICE_FIRST_MS);
  window.setInterval(check, 5000);
}

/** お知らせの画面を出し、閉じるまで待つ */
export function showNotice(host: NoticeHost): Promise<void> {
  const dlg = el('dialog', 'dlg dlg-notice');
  const form = el('form');
  form.method = 'dialog';
  dlg.appendChild(form);
  form.appendChild(el('h2', undefined, $t`originalCAD をお使いいただき、ありがとうございます`));
  form.appendChild(el('p', undefined, $t`originalCAD は無料のソフトです。サイトの広告と、皆さまの応援で開発を続けています。`));
  form.appendChild(
    el('p', 'dlg-hint', $t`使い方・新しい版のお知らせ・不具合の連絡先は、originalCAD のサイトにあります。`),
  );

  const buttons = el('div', 'dlg-buttons');
  const link = (label: string, url: string): HTMLButtonElement => {
    const b = el('button', undefined, label);
    b.type = 'button';
    b.addEventListener('click', () => {
      host.openUrl(url);
      dlg.close();
    });
    return b;
  };
  if (siteConfig.siteUrl) buttons.appendChild(link($t`サイトを見る`, siteConfig.siteUrl));
  if (siteConfig.sponsorUrl) buttons.appendChild(link($t`応援する`, siteConfig.sponsorUrl));
  const close = el('button', 'primary', $t`閉じる`);
  close.type = 'submit';
  buttons.appendChild(close);
  form.appendChild(buttons);

  document.body.appendChild(dlg);
  dlg.showModal();
  close.focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve();
    });
  });
}
