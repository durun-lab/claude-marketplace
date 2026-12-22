// メモと決めたことの決まり。書き足すだけで、変えたり消したりしない（docs/context.md の「属するもの」）。表と権威には触れない。
import type { ContextNote, ContextNoteKind } from '@durun-os/sdk/contexts';

const KINDS: ContextNoteKind[] = ['note', 'decision'];

/** 持つセッションにだけ、MCP の initialize で渡す指示。引き継ぎ書が書けないときも次の会話に伝わるよう、ふだんから書かせる。 */
export const NOTE_INSTRUCTIONS = `決めたことは durun-os context note で kind を decision にして、後の会話に残したい気づきは kind を省いてメモとして、その場でコンテキストに書いてください。引き継いだ会話や加わった会話が読みます。`;

/** 命令の引数は何が来るか分からないので、型を確かめてから権威へ渡す。 */
export const parseNote = (args: Record<string, unknown>): { kind: ContextNoteKind; text: string } => {
  const text = typeof args.text === 'string' ? args.text.trim() : '';
  if (!text) throw new Error('text（本文）を渡してください。');
  const kind = args.kind ?? 'note';
  if (!KINDS.includes(kind as ContextNoteKind)) throw new Error(`kind は ${KINDS.join('・')} のどれかです。`);
  return { kind: kind as ContextNoteKind, text };
};

/** show の要約に載せる形。決めたことを先に、メモを後にし、それぞれ書いた順に並べる。 */
export const notesSummary = (notes: ContextNote[]) => {
  const of = (kind: ContextNoteKind) => notes.filter((n) => n.kind === kind).map((n) => ({ text: n.text, by: n.by, at: new Date(n.at).toISOString() }));
  return { decisions: of('decision'), notes: of('note') };
};
