// 信頼できない文を人間に見せるときの、見えない文字の扱い。許可の確認やリンクの文で、並びや改行を偽らせないために使う。

/** 改行として読むソフトがある文字。PowerShell は \r だけでも行を分ける。 */
const BREAKS = /\r\n?|[\u2028\u2029]/g;
/** 制御文字、書式の文字（双方向の制御を含む）、幅の無い文字。改行とタブは文の形なので残す。 */
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** 絵文字の形を決めるだけの文字。前後の絵文字につながるときに限り、そのまま出す。 */
const EMOJI_JOIN = /(?<=\p{Extended_Pictographic})\uFE0F|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})/uy;

const CODE_DIGITS = 4;
const escaped = (c: string): string => {
  const hex = (c.codePointAt(0) as number).toString(16).toUpperCase();
  return hex.length > CODE_DIGITS ? `\\u{${hex}}` : `\\u${hex.padStart(CODE_DIGITS, '0')}`;
};

/** 見えない文字を \u202E のような形に替え、改行を \n にそろえる。 */
export const visibleText = (text: string): string =>
  text.replace(BREAKS, '\n').replace(HIDDEN, (c, at: number, all: string) => {
    EMOJI_JOIN.lastIndex = at;
    return EMOJI_JOIN.test(all) ? c : escaped(c);
  });
