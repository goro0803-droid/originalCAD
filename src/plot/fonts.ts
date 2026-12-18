/**
 * PDF に埋め込む日本語フォントを用意する。
 * アプリ版では Windows のフォント（MS ゴシック → 游ゴシック → メイリオの順）を読む。
 * Web 版では読めないので null（PDF にはフォントを埋め込まない）
 */
import { readSystemFont } from '../ui/files.ts';
import { TrueTypeFont } from './truetype.ts';

const CANDIDATES = ['msgothic.ttc', 'YuGothR.ttc', 'meiryo.ttc'];

let cached: Promise<TrueTypeFont | null> | null = null;

export function loadPdfFont(): Promise<TrueTypeFont | null> {
  cached ??= (async () => {
    for (const name of CANDIDATES) {
      try {
        const bytes = await readSystemFont(name);
        if (!bytes) continue;
        const font = TrueTypeFont.parse(bytes);
        if (font.canEmbed) return font;
      } catch {
        // 次の候補を試す
      }
    }
    return null;
  })();
  return cached;
}
