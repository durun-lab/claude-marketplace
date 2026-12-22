// 資源 contexts と context/<id> の差分の当て方。素の TS で書き、画面から分けて試す。
import type { Context, ContextPatch, ContextsPatch, ContextSummary, ListPatch } from '@durun-os/sdk';

/** 今ある行はその場で置き換え、新しい行は後ろに足す。並びは足された順のまま。 */
const applyRows = <T, K>(rows: T[], p: ListPatch<T, K> | undefined, key: (t: T) => K): T[] => {
  if (!p) return rows;
  const next = new Map(p.upsert.map((u) => [key(u), u]));
  const kept = rows.filter((r) => !p.remove.includes(key(r))).map((r) => next.get(key(r)) ?? r);
  const known = new Set(kept.map(key));
  return [...kept, ...p.upsert.filter((u) => !known.has(key(u)))];
};

/** 一覧は新しく変わったものを上にする。 */
export const applyContexts = (list: ContextSummary[], p: ContextsPatch): ContextSummary[] => applyRows(list, p, (c) => c.id).sort((a, b) => b.updatedAt - a.updatedAt);

export const applyContext = (c: Context, p: ContextPatch): Context => ({
  ...c,
  ...p.summary,
  ...(p.goal === undefined ? {} : { goal: p.goal }),
  members: applyRows(c.members, p.members, (m) => m.conversation),
  refs: applyRows(c.refs, p.refs, (r) => r.id),
});

/** 選ぶ欄の並び。閉じたコンテキストは後ろにまとめ、名前に印を添える。 */
export const contextOptions = (list: ContextSummary[], selected: string): { value: string; label: string }[] => [
  ...(selected ? [] : [{ value: '', label: '（選ぶ）' }]),
  ...list.filter((c) => c.state === 'open').map((c) => ({ value: c.id, label: c.name })),
  ...list.filter((c) => c.state === 'closed').map((c) => ({ value: c.id, label: `${c.name}（閉じています）` })),
];
