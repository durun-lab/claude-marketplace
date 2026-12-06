// 一覧と履歴の差分の当て方。描画から分けて、素の TS で持つ。
import type { Conversation, ConversationsPatch, HistoryPatch, Item, Part } from '@durun-os/sdk';

/** 書き途中から確定への置き換えは同じ id の update で届く。無い id の update は末尾に足す。 */
export const applyHistory = (items: Item[], p: HistoryPatch): Item[] => {
  const removed = new Set(p.remove ?? []);
  const updates = new Map((p.update ?? []).map((i) => [i.id, i]));
  const next = items.filter((i) => !removed.has(i.id)).map((i) => updates.get(i.id) ?? i);
  const known = new Set(next.map((i) => i.id));
  const added = [...(p.update ?? []), ...(p.append ?? [])].filter((i) => !known.has(i.id));
  return [...next, ...new Map(added.map((i) => [i.id, i])).values()].sort((a, b) => a.seq - b.seq);
};

export const applyList = (list: Conversation[], p: ConversationsPatch): Conversation[] => {
  const gone = new Set([...p.remove, ...p.upsert.map((c) => c.id)]);
  return [...p.upsert, ...list.filter((c) => !gone.has(c.id))].sort((a, b) => b.updatedAt - a.updatedAt);
};

const STATE_LABEL: Record<Conversation['state'], string> = {
  starting: '起動中',
  idle: '待機',
  working: '作業中',
  waiting: '答え待ち',
  stopped: '停止',
  failed: '失敗',
  unknown: '不明',
};
export const stateLabel = (c: Conversation): string => STATE_LABEL[c.state];

/** 1 つの Part を、本文として出す文字にする。ツールは名前だけを出す。 */
export const partText = (p: Part): string => {
  if (p.type === 'text' || p.type === 'thinking') return p.text;
  if (p.type === 'toolUse') return `[${p.name}]`;
  if (p.type === 'toolResult') return p.text;
  return `[${p.label}]`;
};
