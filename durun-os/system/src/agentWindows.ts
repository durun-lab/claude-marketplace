// エージェントが動かしてよい窓の決まり。閉じた窓は undo で戻るが、保存値に入らない入力は戻らないので、アプリごとに分ける。
import { CONVERSATION_APP } from './attention.ts';
import { PTY_APP } from './pty.ts';
import type { LayoutDoc } from './types.ts';

/** 窓を動かす会話と、その会話のコンテキスト。 */
export type Actor = { conversation: string; context: string };

const BROWSER_APP = 'browser';
/** 人間が文字を打つ葉。書きかけの発言や端末の行は保存値に入らない。 */
const TYPED_APPS: readonly string[] = [CONVERSATION_APP, PTY_APP];

/** エージェントが開けないアプリなら、その理由。端末は開いた瞬間にキーの送り先を取るため。 */
export const openProblem = (app: string): string | undefined => (app === PTY_APP ? '端末は、開くと人間のキーの送り先を取るため、エージェントからは開けません。' : undefined);

/** エージェントが閉じられない葉なら、その理由。閉じられるのは、自分が開いた葉と、自分のコンテキストの葉だけ。 */
export const closeProblem = (doc: LayoutDoc, id: string, who: Actor): string | undefined => {
  const n = doc.nodes[id];
  if (n?.kind !== 'leaf') return `葉 ${id} はありません。durun-os os windows で id を読んでください。`;
  if (TYPED_APPS.includes(n.app)) return '会話と端末の葉は、人間の書きかけの入力が失われるため、エージェントからは閉じられません。';
  if (n.by === who.conversation) return undefined;
  if (n.intent.context !== who.context) return '閉じられるのは、自分が開いた葉と、自分のコンテキストの葉だけです。';
  // ページの入力欄に書いた文字は、開き直しても戻らない。
  return n.app === BROWSER_APP ? '自分が開いていないブラウザの葉は、ページへの入力が失われるため、エージェントからは閉じられません。' : undefined;
};
