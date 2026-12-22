// 会話の欄に出す値。素の TS で書き、画面から分けて試す。
import type { ContextMember, Conversation, ConversationsPatch } from '@durun-os/sdk';

const STATE_LABEL: Record<Conversation['state'], string> = {
  starting: '起動中',
  idle: '待機',
  working: '作業中',
  waiting: '答え待ち',
  stopped: '停止',
  failed: '失敗',
  unknown: '不明',
};

/** percent は自動 compact までの残りの割合、detail はそのトークン数。 */
export type Remaining = { percent: string; detail: string };
export type ConversationRow = { id: string; title: string; state: string; remaining?: Remaining };

export const applyConversations = (list: Conversation[], p: ConversationsPatch): Conversation[] => {
  const gone = new Set([...p.remove, ...p.upsert.map((c) => c.id)]);
  return [...list.filter((c) => !gone.has(c.id)), ...p.upsert];
};

/** 割合の丸め方は、Claude Code の remaining_percentage（100 から、丸めた使用率を引く）に揃える。 */
export const remainingOf = (w: Conversation['contextWindow']): Remaining | undefined => {
  if (!w) return undefined;
  const percent = Math.max(0, 100 - Math.round((w.used / w.size) * 100));
  const left = Math.max(0, w.size - w.used);
  return { percent: `${percent}%`, detail: `自動 compact まで ${left.toLocaleString('ja-JP')} / ${w.size.toLocaleString('ja-JP')} トークン` };
};

/** 並びは会話がコンテキストに加わった順。一覧にまだ届いていない会話は出さない。 */
export const rowsOf = (members: ContextMember[], list: Conversation[]): ConversationRow[] => {
  const byId = new Map(list.map((c) => [c.id, c]));
  return members.flatMap((m) => {
    const c = byId.get(m.conversation);
    if (!c) return [];
    const remaining = remainingOf(c.contextWindow);
    return [{ id: c.id, title: c.title, state: STATE_LABEL[c.state], ...(remaining ? { remaining } : {}) }];
  });
};
