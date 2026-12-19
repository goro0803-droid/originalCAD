import { describe, expect, it } from 'vitest';
import { printerHasPaper } from '../src/ui/printDialog.ts';

describe('プリンターの用紙', () => {
  // DeviceCapabilities の DC_PAPERSIZE は縦向きの 0.1 mm 単位。A4・A3・レター（215.9 × 279.4）
  const papers: [number, number][] = [
    [210, 297],
    [297, 420],
    [215.9, 279.4],
  ];
  it('向きを問わず、同じ大きさの用紙があれば true', () => {
    expect(printerHasPaper(papers, 420, 297)).toBe(true);
    expect(printerHasPaper(papers, 297, 420)).toBe(true);
    expect(printerHasPaper(papers, 297, 210)).toBe(true);
  });
  it('2 mm までの違いは同じ用紙とみる', () => {
    expect(printerHasPaper(papers, 421.5, 296)).toBe(true);
  });
  it('ない用紙は false（A2・B4）', () => {
    expect(printerHasPaper(papers, 594, 420)).toBe(false);
    expect(printerHasPaper(papers, 364, 257)).toBe(false);
  });
  it('用紙が分からないプリンターは true（注意を出さない）', () => {
    expect(printerHasPaper([], 594, 420)).toBe(true);
  });
});
