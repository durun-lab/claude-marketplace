// 資源 contexts と context/<id> の差分の当て方。素の TS で書き、画面から分けて試す。
import type { Context, ContextAbout, ContextNote, ContextNoteKind, ContextPatch, ContextRef, ContextsPatch, ContextSummary, ContextTask, ContextTaskState, ListPatch } from '@durun-os/sdk';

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
  tasks: applyRows(c.tasks, p.tasks, (t) => t.id),
  notes: p.notes ? [...c.notes, ...p.notes.append] : c.notes,
  handovers: p.handovers ? [...c.handovers, ...p.handovers.append] : c.handovers,
});

/** 欄の値から、変えた項目だけを返す。何も変えていなければ undefined。開いた後に会話が変えた項目は、触らなければ上書きしない。 */
export const aboutChange = (before: Required<ContextAbout>, after: Required<ContextAbout>): ContextAbout | undefined => {
  const change: ContextAbout = {
    ...(after.name.trim() === before.name.trim() ? {} : { name: after.name }),
    ...(after.goal.trim() === before.goal.trim() ? {} : { goal: after.goal }),
  };
  return Object.keys(change).length ? change : undefined;
};

/** 選ぶ欄の並び。閉じたコンテキストは後ろにまとめ、名前に印を添える。 */
export const contextOptions = (list: ContextSummary[], selected: string): { value: string; label: string }[] => [
  ...(selected ? [] : [{ value: '', label: '（選ぶ）' }]),
  ...list.filter((c) => c.state === 'open').map((c) => ({ value: c.id, label: c.name })),
  ...list.filter((c) => c.state === 'closed').map((c) => ({ value: c.id, label: `${c.name}（閉じています）` })),
];
/** 資料を、出すものと隠したものに分ける。差分は行をその場で置き換えるので、人間が並べ替えた順はここで当てる。 */
export const docsOf = (refs: ContextRef[]): { shown: ContextRef[]; hidden: ContextRef[] } => {
  const docs = refs.filter((r) => r.kind === 'doc').sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER));
  return { shown: docs.filter((r) => !r.hidden), hidden: docs.filter((r) => r.hidden) };
};

export const NOTE_KINDS: Record<ContextNoteKind, { label: string; icon: string }> = {
  decision: { label: '決めたこと', icon: '📌' },
  note: { label: 'メモ', icon: '📝' },
};

/** 決めたことを先に、メモを後にする。それぞれの中は書いた順のまま。 */
export const orderNotes = (notes: ContextNote[]): ContextNote[] => [...notes.filter((n) => n.kind === 'decision'), ...notes.filter((n) => n.kind === 'note')];

export const TASK_STATES: Record<ContextTaskState, { label: string; icon: string }> = {
  pending: { label: '未着手', icon: '⬜' },
  in_progress: { label: '進行中', icon: '▶' },
  completed: { label: '完了', icon: '✅' },
};

export type TaskBranch = { task: ContextTask; children: TaskBranch[] };

/** 親ごとに束ねて木にする。並びは足した順。親が列に無いタスクは根に置く。 */
export const taskTree = (tasks: ContextTask[]): TaskBranch[] => {
  const branches = new Map(tasks.map((task) => [task.id, { task, children: [] as TaskBranch[] }]));
  const roots: TaskBranch[] = [];
  for (const b of branches.values()) (branches.get(b.task.parent ?? '')?.children ?? roots).push(b);
  return roots;
};
