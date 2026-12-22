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
/** noHandover は、今引き継げない理由。 */
export type ConversationRow = { id: string; title: string; state: string; remaining?: Remaining; noHandover?: string };
/** 引き継ぎ済みの会話。at は引き継いだ時刻。 */
export type HandedOverRow = { id: string; title: string; at: string };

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

/** アーカイブかゴミ箱にある会話は、引き継ぎ済みかを問わず出さない。戻すのはアプリ「セッション」でする。 */
const away = (c: Conversation | undefined): boolean => c?.place !== undefined;

/** 並びは会話がコンテキストに加わった順。一覧にまだ届いていない会話は出さない。引き継ぎ済みの会話は handedOverRows で分けて出す。 */
export const rowsOf = (members: ContextMember[], list: Conversation[]): ConversationRow[] => {
  const byId = new Map(list.map((c) => [c.id, c]));
  return members.flatMap((m) => {
    const c = byId.get(m.conversation);
    if (!c || m.replacedBy || away(c)) return [];
    const remaining = remainingOf(c.contextWindow);
    const can = c.can.handover;
    return [{ id: c.id, title: c.title, state: STATE_LABEL[c.state], ...(remaining ? { remaining } : {}), ...(can === true ? {} : { noHandover: can.no }) }];
  });
};

/** 新しく引き継いだものを上にする。 */
export const handedOverRows = (members: ContextMember[], list: Conversation[]): HandedOverRow[] => {
  const byId = new Map(list.map((c) => [c.id, c]));
  return members
    .filter((m) => m.replacedBy && !away(byId.get(m.conversation)))
    .sort((a, b) => (b.leftAt ?? 0) - (a.leftAt ?? 0))
    .map((m) => ({ id: m.conversation, title: byId.get(m.conversation)?.title ?? m.conversation, at: new Date(m.leftAt ?? 0).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }));
};
