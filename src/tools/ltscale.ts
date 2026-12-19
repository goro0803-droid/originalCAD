/**
 * 線種の尺度（AutoCAD の LTSCALE）。図面全体の破線・一点鎖線などの間隔の倍率を変える。
 * 1/100 の図面を実寸（mm）で描いたときは 100 前後にすると、破線が見えるようになる。
 */
import { Tool } from './tool.ts';
import { $t } from '../i18n/index.ts';

export class LtScaleTool extends Tool {
  readonly label = $t`線種の尺度`;

  prompt(): string {
    return $t`新しい線種の尺度を入力 <${fmt(this.host.doc.header.ltScale || 1)}>`;
  }

  input(text: string): boolean {
    const v = parseFloat(text.normalize('NFKC'));
    if (!Number.isFinite(v) || v <= 0) {
      this.host.log($t`0 より大きい数を入れてください`);
      return true;
    }
    if (v !== (this.host.doc.header.ltScale || 1)) this.host.commit($t`線種の尺度`, (ed) => ed.setLtScale(v));
    this.host.log($t`線種の尺度: ${fmt(v)}`);
    this.host.endTool();
    return true;
  }
}

const fmt = (v: number): string => String(Number(v.toPrecision(10)));
