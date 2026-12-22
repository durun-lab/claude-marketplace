// 要対応の一覧に出す値。何を数えるかはホストの知らせと印が決めているので、ここでは並べ方と絞り込みだけを決める。
import type { AttentionItem, AttentionKind, AttentionList, ContextId, ContextSummary } from '@durun-os/sdk';

/** 並び順でもある。会話が止まって待っているものを先にする。 */
export const KINDS: readonly { kind: AttentionKind; label: string; icon: string }[] = [
  { kind: 'waiting', label: '答え待ち', icon: '❗' },
  { kind: 'undelivered', label: '送信失敗', icon: '⚠️' },
  { kind: 'failed', label: 'エラー', icon: '❌' },
  { kind: 'review', label: 'レビュー', icon: '🔍' },
  { kind: 'done', label: '返答', icon: '💬' },
];

export type Row = { id: string; icon: string; kind: string; title: string; body: string; context: string; at: string };
export type Option = { value: string; label: string };

/** 絞り込みの「すべて」の値。コンテキストの id は空にならない。 */
export const ALL = '';

/** コンテキストと会話の一覧の差分を、id ごとに当てる。 */
export const applyPatch = <T extends { id: string }>(list: T[], p: { upsert: T[]; remove: string[] }): T[] => {
  const gone = new Set([...p.remove, ...p.upsert.map((x) => x.id)]);
  return [...list.filter((x) => !gone.has(x.id)), ...p.upsert];
};

const nameOf = (contexts: ContextSummary[], id: ContextId | undefined): string => {
  const c = contexts.find((x) => x.id === id);
  if (!c) return '';
  return c.state === 'closed' ? `${c.name}（閉じています）` : c.name;
};

/** 今日のものは時刻だけ、前の日までのものは日付を付ける。 */
export const timeText = (at: number, now: number): string => {
  const d = new Date(at);
  const time = d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
};

const rank = (n: AttentionItem): number => KINDS.findIndex((k) => k.kind === n.kind);

/** 種類の順に並べ、同じ種類では新しいものを上にする。 */
export const rowsOf = (list: AttentionList, contexts: ContextSummary[], context: string, now: number): Row[] =>
  list.needs
    .filter((n) => context === ALL || n.context === context)
    .sort((a, b) => rank(a) - rank(b) || b.at - a.at)
    .map((n) => {
      const { icon = '', label = '' } = KINDS[rank(n)] ?? {};
      return { id: n.conversation, icon, kind: label, title: n.title, body: n.body, context: nameOf(contexts, n.context), at: timeText(n.at, now) };
    });

/** コンテキストごとの件数を添えた選択肢。件数のあるコンテキストだけを並べ、選んでいるものは 0 件になっても残す。 */
export const optionsOf = (list: AttentionList, contexts: ContextSummary[], selected: string): Option[] => {
  const count = (id: string): string => {
    const inside = (x: { context?: ContextId }): boolean => id === ALL || x.context === id;
    return `（作業中 ${list.working.filter(inside).length}・要対応 ${list.needs.filter(inside).length}）`;
  };
  const busy = new Set([...list.needs, ...list.working].map((x) => x.context));
  return [
    { value: ALL, label: `すべて${count(ALL)}` },
    ...contexts
      .filter((c) => busy.has(c.id) || c.id === selected)
      .sort((a, b) => a.name.localeCompare(b.name, 'ja'))
      .map((c) => ({ value: c.id, label: `${nameOf(contexts, c.id)}${count(c.id)}` })),
  ];
};
