// エージェントが動かしてよい窓の決まり。閉じた窓は undo で戻るが、保存値に入らない入力は戻らないので、アプリごとに分ける。
import { CONVERSATION_APP } from './attention.ts';
import { PTY_APP } from './pty.ts';
import type { LayoutDoc } from './types.ts';

/** 窓を動かす会話と、その会話のコンテキスト。 */
export type Actor = { conversation: string; context: string };

/** 開き直しても戻らない人間の書きかけを持ちうるアプリと、その中身。自分が開いた葉なら閉じてよい。 */
const HELD_INPUTS: Readonly<Record<string, { title: string; what: string }>> = {
  browser: { title: 'ブラウザ', what: 'ページへの入力' },
  review: { title: '「差分」', what: '書きかけの指摘' },
};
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
  const held = HELD_INPUTS[n.app];
  return held && `自分が開いていない${held.title}の葉は、${held.what}が失われるため、エージェントからは閉じられません。`;
};
