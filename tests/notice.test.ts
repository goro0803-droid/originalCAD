import { describe, expect, it } from 'vitest';
import { NOTICE_INTERVAL_MS, NoticeSchedule } from '../src/ui/notice.ts';

const MIN = 60 * 1000;

describe('お知らせの時刻', () => {
  it('起動して少したつと、手が止まっていれば出す', () => {
    const s = new NoticeSchedule(0, 30 * MIN, 5000, 1500);
    expect(s.due(1000, true, 0)).toBe(false); // まだ早い
    expect(s.due(1500, true, -Infinity)).toBe(true);
  });

  it('コマンドの途中・別の画面を開いているとき・操作の直後には出さない', () => {
    const s = new NoticeSchedule(0, 30 * MIN, 5000, 1500);
    expect(s.due(10_000, false, 0)).toBe(false); // コマンドの途中など
    expect(s.due(10_000, true, 8000)).toBe(false); // 2 秒前に操作した
    expect(s.due(13_000, true, 8000)).toBe(true); // 5 秒止まった
  });

  it('閉じてから 30 分たつまでは出さない', () => {
    const s = new NoticeSchedule(0, NOTICE_INTERVAL_MS, 5000, 1500);
    s.closed(2000);
    expect(NOTICE_INTERVAL_MS).toBe(30 * MIN);
    expect(s.due(2000 + 29 * MIN, true, 0)).toBe(false);
    expect(s.due(2000 + 30 * MIN, true, 0)).toBe(true);
  });
});
