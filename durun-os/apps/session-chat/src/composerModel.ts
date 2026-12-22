// 送信欄の補完の計算。描画から分けて、素の TS で持つ。
import type { Command } from '@durun-os/sdk';

/** カーソルの前が、文頭の / で始まる 1 語なら、/ を除いた語。Claude Code と同じく、文の途中の / では出さない。 */
export const slashWord = (text: string, caret: number): string | undefined => {
  const before = text.slice(0, caret);
  return /^\/\S*$/.test(before) ? before.slice(1) : undefined;
};

/** 名前の一致の近さ。頭からの一致、プラグイン名（plugin:）の後ろの一致、途中の一致の順で、小さいほど近い。 */
const rank = (name: string, word: string): number => {
  const n = name.toLowerCase();
  if (n.startsWith(word)) return 0;
  if (n.slice(n.indexOf(':') + 1).startsWith(word)) return 1;
  return n.includes(word) ? 2 : 3;
};

/** 語に合うコマンド。同じ近さの中は、Claude Code が返した順のまま。 */
export const matchCommands = (all: Command[], word: string): Command[] => {
  const w = word.toLowerCase();
  const ranked = all.map((c) => ({ c, r: Math.min(...[c.name, ...(c.aliases ?? [])].map((n) => rank(n, w))) }));
  return ranked.filter((x) => x.r < 3).sort((a, b) => a.r - b.r).map((x) => x.c);
};

/** 打ちかけの語を選んだコマンドに替え、引数を続けて書けるよう空白を足す。 */
export const acceptCommand = (text: string, name: string): { text: string; caret: number } => {
  const rest = text.replace(/^\/\S*\s?/, '');
  const head = `/${name} `;
  return { text: head + rest, caret: head.length };
};

/** 上下で選ぶ項目を 1 つ動かす。端からは反対の端へ回る。 */
export const moveActive = (active: number, by: 1 | -1, count: number): number => (active + by + count) % count;
