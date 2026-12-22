// コンテキストの権威。変わるたびに表へ書き、資源 contexts と context/<id> の差分を流す。
// 資料の本文はデータディレクトリのファイルに置き、表には題名と開き直す Intent だけを持つ。
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context, ContextDoc, ContextId, ContextNote, ContextNoteKind, ContextPatch, ContextRef, ContextsPatch, ContextSummary, ContextTask, ContextTaskState, DocIntent, Handover } from '@durun-os/sdk/contexts';
import type { ConversationId, Sender } from '@durun-os/sdk/sessions';
import { type Bus, OS_SOURCE } from './bus.ts';
import { createContextDocs } from './contextDocs.ts';
import { createContextLinks, ownedElsewhere } from './contextLinks.ts';
import type { ContextRow, ContextStore, HandoverRow, MemberRow, RefRow, TaskRow } from './contextStore.ts';
import { planTasks, type TaskInput } from './contextTasks.ts';

export const CONTEXTS = 'contexts';
const CONTEXT_PREFIX = 'context/';
export const contextResource = (id: ContextId): string => `${CONTEXT_PREFIX}${id}`;
/** 中身が変わったことの知らせ。中身は資源で読み直させる。 */
export const CONTEXT_CHANGED = 'context.changed';

// 名前は窓の見出しに、目的は要約と会話の最初の発言に載るので、長さに限りを置く。
export const NAME_MAX = 100;
export const GOAL_MAX = 1000;

/** 命令と HTTP の引数は何が来るか分からないので、型を確かめてそろえる。名前は 1 行にし、目的は空にすると消える。 */
export const parseAbout = (args: Record<string, unknown>): { name?: string; goal?: string } => {
  const { name, goal } = args;
  if (name === undefined && goal === undefined) throw new Error('name か goal を渡してください。');
  if ((name !== undefined && typeof name !== 'string') || (goal !== undefined && typeof goal !== 'string')) throw new Error('name と goal は文字列で渡してください。');
  const about = { ...(name === undefined ? {} : { name: name.replace(/\s+/g, ' ').trim() }), ...(goal === undefined ? {} : { goal: goal.replace(/\r\n?/g, '\n').trim() }) };
  if (about.name === '') throw new Error('名前は空にできません。');
  if ((about.name?.length ?? 0) > NAME_MAX) throw new Error(`名前は ${NAME_MAX} 文字までです。`);
  if ((about.goal?.length ?? 0) > GOAL_MAX) throw new Error(`目的は ${GOAL_MAX} 文字までです。`);
  return about;
};

/** 資料の本文の置き場所。id は表に書いたものだけを渡す。 */
export type DocFiles = { write: (context: ContextId, ref: string, body: string) => void; read: (context: ContextId, ref: string) => string | undefined };

export const docFilesIn = (dir: string): DocFiles => ({
  write: (context, ref, body) => {
    mkdirSync(join(dir, context), { recursive: true });
    writeFileSync(join(dir, context, `${ref}.md`), body, 'utf8');
  },
  read: (context, ref) => {
    try {
      return readFileSync(join(dir, context, `${ref}.md`), 'utf8');
    } catch {
      return undefined;
    }
  },
});

/** ファイルを作らない置き場所（テスト用）。 */
export const memoryDocFiles = (): DocFiles => {
  const files = new Map<string, string>();
  return { write: (c, r, body) => void files.set(`${c}/${r}`, body), read: (c, r) => files.get(`${c}/${r}`) };
};

/** isAway は、アーカイブかゴミ箱にある会話か。働けないので、その担当はほかの会話が取れる。 */
type Options = { store: ContextStore; bus: Bus; docs: DocFiles; isAway?: (conversation: ConversationId) => boolean; now?: () => number; newId?: () => string };

const strip = <T extends { context: string }>({ context: _context, ...rest }: T): Omit<T, 'context'> => rest;

export const createContexts = (opts: Options) => {
  const { store, bus, docs } = opts;
  const now = opts.now ?? Date.now;
  const newId = opts.newId ?? randomUUID;
  const isAway = opts.isAway ?? (() => false);

  const progressOf = (tasks: ContextTask[]): ContextSummary['progress'] => ({ completed: tasks.filter((t) => t.state === 'completed').length, total: tasks.length });
  const summaryOf = (row: ContextRow): ContextSummary => ({ id: row.id, name: row.name, state: row.state, conversations: store.members(row.id).filter((m) => !m.replacedBy).map((m) => m.conversation), progress: progressOf(store.tasks(row.id)), updatedAt: row.updatedAt });
  const read = (id: ContextId): Context | undefined => {
    const row = store.get(id);
    if (!row) return undefined;
    return { ...summaryOf(row), goal: row.goal, members: store.members(id).map(strip), refs: store.refs(id).map(strip), tasks: store.tasks(id).map(strip), notes: store.notes(id).map(strip), handovers: store.handovers(id).map(strip) };
  };
  const list = (): ContextSummary[] => store.all().map(summaryOf);

  const define = (id: ContextId): void => bus.defineResource(contextResource(id), () => read(id));
  /** 一覧と中身の差分を流し、変わったことを知らせる。 */
  const publish = (id: ContextId, patch: Omit<ContextPatch, 'summary'>): void => {
    const row = store.get(id);
    if (!row) return;
    const summary = summaryOf(row);
    bus.publish(CONTEXTS, { upsert: [summary], remove: [] } satisfies ContextsPatch);
    bus.publish(contextResource(id), { summary, ...patch } satisfies ContextPatch);
    bus.emit(OS_SOURCE, CONTEXT_CHANGED, contextResource(id));
  };

  /** 会話 1 つだけのコンテキストを作る。資源の登録は表に書いた後にする。 */
  const createFor = (conversation: ConversationId, name: string, startedBy: Sender, at: number): ContextId => {
    const id = newId();
    store.create({ id, name, goal: '', state: 'open', createdAt: at, updatedAt: at }, { context: id, conversation, startedBy, joinedAt: at });
    define(id);
    return id;
  };

  // どこにも属さない会話（コンテキストより前に作った会話、加える前に落ちた会話）に、会話 1 つだけのコンテキストを作る。
  for (const o of store.orphans()) createFor(o.id, o.title, { kind: 'human' }, o.createdAt);
  bus.defineResource(CONTEXTS, list);
  for (const row of store.all()) if (!bus.snapshot(contextResource(row.id))) define(row.id);

  /**
   * 会話をコンテキストに加える。into を省くと、会話 1 つだけのコンテキストを作って名前を name にする。
   * すでに属していれば何もしない（会話は必ず 1 つのコンテキストに属する）。
   */
  const attach = (conversation: ConversationId, o: { name: string; startedBy: Sender; into?: ContextId; role?: string }): ContextId => {
    const known = store.memberOf(conversation);
    if (known) return known.context;
    const at = now();
    if (o.into && store.get(o.into)) {
      const m: MemberRow = { context: o.into, conversation, ...(o.role ? { role: o.role } : {}), startedBy: o.startedBy, joinedAt: at };
      store.join(m, at);
      publish(o.into, { members: { upsert: [strip(m)], remove: [] } });
      return o.into;
    }
    const id = createFor(conversation, o.name, o.startedBy, at);
    const row = store.get(id) as ContextRow;
    bus.publish(CONTEXTS, { upsert: [summaryOf(row)], remove: [] } satisfies ContextsPatch);
    bus.emit(OS_SOURCE, CONTEXT_CHANGED, contextResource(id));
    return id;
  };

  /** 本文をファイルに書いてから資料の列に足す。列が本文の無い資料を指す時間を作らない。 */
  const addDoc = (context: ContextId, d: { title: string; body: string; addedBy: Sender }): ContextRef => {
    if (!store.get(context)) throw new Error(`コンテキスト ${context} はありません`);
    const id = newId();
    const intent: DocIntent = { action: 'view', type: 'doc', target: id, context };
    const row: RefRow = { context, id, kind: 'doc', intent, title: d.title, addedBy: d.addedBy, addedAt: now() };
    docs.write(context, id, d.body);
    store.addRef(row);
    const ref = strip(row);
    publish(context, { refs: { upsert: [ref], remove: [] } });
    return ref;
  };

  /** 状態だけを変える。会話には触れない。すでにその状態なら、差分も知らせも流さない。無いコンテキストなら undefined。 */
  const setState = (id: ContextId, state: ContextSummary['state']): ContextSummary | undefined => {
    const row = store.get(id);
    if (!row) return undefined;
    if (row.state !== state) {
      store.setState(id, state, now());
      publish(id, {});
    }
    return summaryOf(store.get(id) as ContextRow);
  };

  /** 名前と目的を変える。渡した項目だけを変え、同じ値なら差分も知らせも流さない。無いコンテキストなら undefined。 */
  const update = (id: ContextId, args: Record<string, unknown>): ContextSummary | undefined => {
    const row = store.get(id);
    if (!row) return undefined;
    const { name = row.name, goal = row.goal } = parseAbout(args);
    if (name !== row.name || goal !== row.goal) {
      store.setAbout(id, name, goal, now());
      publish(id, { goal });
    }
    return summaryOf(store.get(id) as ContextRow);
  };

  const doc = (context: ContextId, refId: string): ContextDoc | undefined => {
    const row = store.ref(refId);
    if (row?.context !== context) return undefined;
    const body = docs.read(context, refId);
    return body === undefined ? undefined : { ref: strip(row), body };
  };

  const writeTasks = (context: ContextId, rows: TaskRow[]): ContextTask[] => {
    store.putTasks(context, rows, now());
    const tasks = rows.map(strip);
    publish(context, { tasks: { upsert: tasks, remove: [] } });
    return tasks;
  };

  /** 引き継いだ先の、今の会話。引き継いでいなければその会話のまま。 */
  const latestOf = (conversation: ConversationId): ConversationId => {
    let id = conversation;
    for (let next = store.memberOf(id)?.replacedBy; next; next = store.memberOf(id)?.replacedBy) id = next;
    return id;
  };

  /** 会話の列と担当を from から to へ付け替え、引き継ぎの記録を足す。alongside は同じ取引の中で会話の表へ書く。 */
  const handOver = (h: { from: ConversationId; to: ConversationId; note?: string; startedBy: Sender }, alongside: () => void): Handover => {
    const prev = store.memberOf(h.from);
    if (!prev || prev.replacedBy) throw new Error(`会話 ${h.from} は引き継げません`);
    const { context } = prev;
    const tasks = new Set(store.tasks(context).filter((t) => t.assignee === h.from).map((t) => t.id));
    const refs = new Set(store.refs(context).filter((r) => r.owner === h.from).map((r) => r.id));
    const row: HandoverRow = { context, id: newId(), from: h.from, to: h.to, ...(h.note ? { note: h.note } : {}), startedBy: h.startedBy, at: now() };
    store.handOver(row, prev, alongside);
    publish(context, {
      members: { upsert: store.members(context).map(strip), remove: [] },
      ...(tasks.size ? { tasks: { upsert: store.tasks(context).filter((t) => tasks.has(t.id)).map(strip), remove: [] } } : {}),
      ...(refs.size ? { refs: { upsert: store.refs(context).filter((r) => refs.has(r.id)).map(strip), remove: [] } } : {}),
      handovers: { append: [strip(row)] },
    });
    return strip(row);
  };

  /**
   * 破棄する会話を列から外し、担当を空にする。引き継ぎの途中の会話なら、前と次をつなぐ。資料・メモ・引き継ぎの記録とコンテキストは残す。
   * alongside は同じ取引の中で会話の表を消す。戻り値は、つなぎ替えた前と次の会話。
   */
  const forget = (conversation: ConversationId, alongside: () => void): ConversationId[] => {
    const gone = store.memberOf(conversation);
    if (!gone) throw new Error(`会話 ${conversation} はコンテキストにいません`);
    const { context } = gone;
    const tasks = new Set(store.tasks(context).filter((t) => t.assignee === conversation).map((t) => t.id));
    const refs = new Set(store.refs(context).filter((r) => r.owner === conversation).map((r) => r.id));
    const neighbors = [gone.replaces, gone.replacedBy].filter((c) => c !== undefined);
    store.removeMember(gone, now(), alongside);
    publish(context, {
      members: { upsert: store.members(context).filter((m) => neighbors.includes(m.conversation)).map(strip), remove: [conversation] },
      ...(tasks.size ? { tasks: { upsert: store.tasks(context).filter((t) => tasks.has(t.id)).map(strip), remove: [] } } : {}),
      ...(refs.size ? { refs: { upsert: store.refs(context).filter((r) => refs.has(r.id)).map(strip), remove: [] } } : {}),
    });
    return neighbors;
  };

  /** タスクを足す・変える。1 つでも断る理由があれば、どれも書かない。actor は書く会話で、人間の操作では省く。 */
  const setTasks = (context: ContextId, given: TaskInput[], actor?: ConversationId): ContextTask[] => {
    if (!store.get(context)) throw new Error(`コンテキスト ${context} はありません`);
    // 引き継ぎ済みの会話は働かないので、担当に指されたら引き継ぎ先を担当にする。
    const inputs = given.map((t) => (t.assignee ? { ...t, assignee: latestOf(t.assignee) } : t));
    const refs = store.refs(context);
    const members = store.members(context);
    const rows = planTasks({ inputs, context, current: store.tasks(context), refs: refs.map((r) => r.id), members: members.map((m) => m.conversation), actor, newId, isAway, heldBy: ownedElsewhere(refs, members, actor, isAway) });
    return writeTasks(context, rows);
  };

  /** 担当が空のタスクを取る。確かめてから書くまでを同期で済ませ、2 つの会話が同じタスクを取れないようにする。 */
  const claimTask = (context: ContextId, taskId: string, conversation: ConversationId): ContextTask => {
    const row = store.tasks(context).find((t) => t.id === taskId);
    if (!row) throw new Error(`このコンテキストにタスク ${taskId} はありません`);
    if (row.assignee === conversation) throw new Error(`タスク「${row.title}」は、すでにあなたが担当です`);
    if (row.assignee && !isAway(row.assignee)) throw new Error(`タスク「${row.title}」は会話 ${row.assignee} が担当しています。取れるのは担当が空のタスクだけです`);
    return writeTasks(context, [{ ...row, assignee: conversation }])[0] as ContextTask;
  };

  /** メモか決めたことを書き足す。 */
  const addNote = (context: ContextId, n: { kind: ContextNoteKind; text: string; by: Sender }): ContextNote => {
    if (!store.get(context)) throw new Error(`コンテキスト ${context} はありません`);
    const note: ContextNote = { id: newId(), kind: n.kind, text: n.text, by: n.by, at: now() };
    store.addNote({ context, ...note });
    publish(context, { notes: { append: [note] } });
    return note;
  };

  return {
    ...createContextLinks({ store, publish, now, newId, isAway }),
    ...createContextDocs({ store, publish, now }),
    addNote,
    setTasks,
    claimTask,
    list,
    read,
    attach,
    addDoc,
    setState,
    update,
    doc,
    handOver,
    forget,
    latestOf,
    /** 会話の列の 1 行。引き継ぎの前と次の会話をたどるのに読む。 */
    memberOf: (conversation: ConversationId): MemberRow | undefined => store.memberOf(conversation),
    contextOf: (conversation: ConversationId): ContextId | undefined => store.memberOf(conversation)?.context,
  };
};

export type Contexts = ReturnType<typeof createContexts>;
