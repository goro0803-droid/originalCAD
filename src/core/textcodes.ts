/**
 * 文字列の特殊コードを表示用に変換する。
 *  - TEXT の %%c（直径記号）, %%d（度）, %%p（±）など
 *  - MTEXT の書式コード（\P 改行、{\fArial;…} フォント指定 など）
 */

/** TEXT の %% コードを表示用の文字に変換 */
export function textSpecials(s: string): string {
  if (s.indexOf('%%') < 0) return s;
  return s.replace(/%%(\d{3}|[\s\S])/g, (_m, c: string) => {
    if (c.length === 3) return String.fromCharCode(parseInt(c, 10));
    switch (c.toLowerCase()) {
      case 'c':
        return 'Ø';
      case 'd':
        return '°';
      case 'p':
        return '±';
      case '%':
        return '%';
      case 'u': // 下線の切替
      case 'o': // 上線の切替
      case 'k': // 取消線の切替
        return '';
      default:
        return c;
    }
  });
}

/** 表示用の文字を TEXT の %% コードに戻す（書き出し用） */
export function toTextSpecials(s: string): string {
  return s.replace(/Ø/g, '%%c').replace(/°/g, '%%d').replace(/±/g, '%%p');
}

/** MTEXT の書式コードを取り除き、改行を \n にした文字列を返す */
export function mtextToPlain(raw: string): string {
  let out = '';
  let i = 0;
  const n = raw.length;
  const skipToSemicolon = () => {
    const j = raw.indexOf(';', i);
    i = j < 0 ? n : j + 1;
  };
  while (i < n) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < n) {
      const c = raw[i + 1];
      switch (c) {
        case 'P':
        case 'X':
        case 'N':
          out += '\n';
          i += 2;
          break;
        case '~':
          out += ' ';
          i += 2;
          break;
        case '\\':
        case '{':
        case '}':
          out += c;
          i += 2;
          break;
        case 'L':
        case 'l':
        case 'O':
        case 'o':
        case 'K':
        case 'k':
          i += 2;
          break;
        case 'S': {
          // 分数・公差の積み重ね表記 \S1^2; → 1/2
          i += 2;
          const j = raw.indexOf(';', i);
          const body = raw.slice(i, j < 0 ? n : j);
          out += body.replace(/[\^#]/g, '/').replace(/\s+/g, '');
          i = j < 0 ? n : j + 1;
          break;
        }
        case 'f':
        case 'F':
        case 'H':
        case 'W':
        case 'Q':
        case 'T':
        case 'A':
        case 'C':
        case 'c':
        case 'p':
          i += 2;
          skipToSemicolon();
          break;
        default:
          out += c;
          i += 2;
      }
    } else if (ch === '{' || ch === '}') {
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return textSpecials(out);
}
