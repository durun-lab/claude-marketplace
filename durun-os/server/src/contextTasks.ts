// タスクの書き込みの決まり。表に触れず、今の列と書きたい内容から、書く行を作る。
import type { ContextTaskState } from '@durun-os/sdk/contexts';
import type { TaskRow } from './contextStore.ts';

/** 省いた項目は変えない。parent・ref・assignee の空文字と、blockedBy の空の配列は外す。 */
export type TaskInput = { id?: string; title?: string; state?: ContextTaskState; parent?: string; blockedBy?: string[]; ref?: string; assignee?: string };

const STATES: ContextTaskState[] = ['pending', 'in_progress', 'completed'];
const STRINGS = ['id', 'title', 'state', 'parent', 'ref', 'assignee'] as const;

/** 命令の引数は何が来るか分からないので、型を確かめてから権威へ渡す。 */
export const parseTasks = (value: unknown): TaskInput[] => {
  if (!Array.isArray(value) || !value.length) throw new Error('tasks にタスクの配列を渡してください。');
  return value.map((v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('タスクはオブジェクトで渡してください。');
    const o = v as Record<string, unknown>;
    const unknownKey = Object.keys(o).find((k) => k !== 'blockedBy' && !(STRINGS as readonly string[]).includes(k));
    if (unknownKey) throw new Error(`タスクに ${unknownKey} という項目はありません。`);
    const wrong = STRINGS.find((k) => o[k] !== undefined && typeof o[k] !== 'string');
    if (wrong) throw new Error(`${wrong} は文字列で渡してください。`);
    if (o.blockedBy !== undefined && !(Array.isArray(o.blockedBy) && o.blockedBy.every((b) => typeof b === 'string'))) throw new Error('blockedBy はタスクの id の配列で渡してください。');
    if (o.state !== undefined && !STATES.includes(o.state as ContextTaskState)) throw new Error(`state は ${STATES.join('・')} のどれかです。`);
    return o as TaskInput;
  });
};

type Plan = { inputs: TaskInput[]; context: string; current: TaskRow[]; refs: string[]; members: string[]; actor: string | undefined; newId: () => string; isAway: (conversation: string) => boolean; /** 参照の担当がほかの会話なら、その会話。 */ heldBy: (ref: string) => string | undefined };

/** 親か待ち先をたどって自分に戻る並びは、木に描けず、いつまでも始められないので断る。 */
const loops = (rows: Map<string, TaskRow>, from: string, next: (t: TaskRow) => string[]): boolean => {
  const seen = new Set<string>();
  const queue = next(rows.get(from) as TaskRow);
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (id === from) return true;
    const row = rows.get(id);
    if (!row || seen.has(id)) continue;
    seen.add(id);
    queue.push(...next(row));
  }
  return false;
};

const merge = (base: TaskRow, input: TaskInput): TaskRow => {
  const row: TaskRow = { ...base, ...input, id: base.id, context: base.context, title: (input.title ?? base.title).trim() };
  if (!row.title) throw new Error('title を渡してください。');
  if (!row.parent) delete row.parent;
  if (!row.blockedBy?.length) delete row.blockedBy;
  if (!row.ref) delete row.ref;
  if (!row.assignee) delete row.assignee;
  return row;
};

/** 書く行を作る。指す先の確かめは、同じ呼び出しで変える分を当てた後の列に対してする。 */
export const planTasks = ({ inputs, context, current, refs, members, actor, newId, isAway, heldBy }: Plan): TaskRow[] => {
  const rows = new Map(current.map((t) => [t.id, t]));
  const changed = new Set<string>();
  for (const input of inputs) {
    const known = input.id ? rows.get(input.id) : undefined;
    if (input.id && !known) throw new Error(`このコンテキストにタスク ${input.id} はありません`);
    const row = merge(known ?? { context, id: newId(), title: '', state: 'pending' }, input);
    if (actor && known?.assignee && known.assignee !== actor && row.assignee !== known.assignee && !isAway(known.assignee)) throw new Error(`タスク「${known.title}」は会話 ${known.assignee} が担当しています。担当は変えられません`);
    if (row.assignee && row.assignee !== known?.assignee && !members.includes(row.assignee)) throw new Error(`会話 ${row.assignee} はこのコンテキストにいません`);
    if (row.ref && row.ref !== known?.ref && !refs.includes(row.ref)) throw new Error(`このコンテキストに資料 ${row.ref} はありません`);
    const starts = row.state === 'in_progress' && (known?.state !== 'in_progress' || known.ref !== row.ref);
    const holder = starts && row.ref ? heldBy(row.ref) : undefined;
    if (holder) throw new Error(`タスク「${row.title}」の外の参照は会話 ${holder} が担当しています。進行中にはせず、担当の会話へ context tell で伝えてください`);
    rows.set(row.id, row);
    changed.add(row.id);
  }
  return [...changed].map((id) => {
    const row = rows.get(id) as TaskRow;
    const missing = [row.parent, ...(row.blockedBy ?? [])].find((t) => t !== undefined && !rows.has(t));
    if (missing) throw new Error(`このコンテキストにタスク ${missing} はありません`);
    if (loops(rows, id, (t) => (t.parent ? [t.parent] : []))) throw new Error(`タスク「${row.title}」の親をたどると自分に戻ります`);
    if (loops(rows, id, (t) => [...(t.blockedBy ?? [])])) throw new Error(`タスク「${row.title}」の待ち先をたどると自分に戻ります`);
    return row;
  });
};
