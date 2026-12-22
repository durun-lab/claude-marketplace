// 範囲 context の命令。アプリ「コンテキスト」と同じ名前の範囲で、答えるのはサーバー。葉が起きていなくても呼べる。
// 読む命令はほかのコンテキストにも効き、書く命令は呼び手の会話のコンテキストにだけ効く（docs/context.md の「共有するもの」）。
import type { Intent } from '@durun-os/sdk';
import { type Caller, type Command, text, type ToolResult } from './commands.ts';
import type { Contexts } from './contexts.ts';
import { parseTasks } from './contextTasks.ts';
import type { HostReply } from './protocol.ts';

export const CONTEXT_SCOPE = 'context';

const NOT_OWNED = 'durun-os が起動した会話からだけ呼べます。この会話はコンテキストに属していません。';

type Deps = {
  contexts: Contexts;
  /** 葉を開く。by は Intent を出した会話で、その会話を出す葉の隣を先に探させる。ホストがいなければ error を返す。 */
  open: (intent: Intent, by: string) => Promise<HostReply>;
  /** 会話の題名。show で会話を並べるのに使う。 */
  titleOf: (conversation: string) => string | undefined;
};

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** 呼び手の会話が属するコンテキスト。 */
const ownContext = (contexts: Contexts, caller: Caller): string | undefined => (caller.conversation ? contexts.contextOf(caller.conversation) : undefined);

const show =
  ({ contexts, titleOf }: Deps) =>
  async (caller: Caller, args: Record<string, unknown>): Promise<ToolResult> => {
    const id = str(args.context) ?? ownContext(contexts, caller);
    if (!id) return text(`context を渡してください。${NOT_OWNED}`, true);
    const c = contexts.read(id);
    if (!c) return text(`コンテキスト ${id} はありません。`, true);
    const summary = {
      id: c.id,
      name: c.name,
      goal: c.goal,
      state: c.state,
      conversations: c.members.map((m) => ({ id: m.conversation, title: titleOf(m.conversation), ...(m.role ? { role: m.role } : {}), ...(m.conversation === caller.conversation ? { you: true } : {}) })),
      docs: c.refs.map((r) => ({ id: r.id, title: r.title })),
      progress: c.progress,
      tasks: c.tasks,
    };
    return text(JSON.stringify(summary, null, 2));
  };

const open =
  ({ contexts, open: openLeaf }: Deps) =>
  async (caller: Caller, args: Record<string, unknown>): Promise<ToolResult> => {
    const id = ownContext(contexts, caller);
    if (!id || !caller.conversation) return text(NOT_OWNED, true);
    const title = str(args.title);
    const body = typeof args.body === 'string' ? args.body : undefined;
    if (!title || body === undefined) return text('title と body（本文）を渡してください。', true);
    // 資料の列に足してから葉を開く。葉を開けなくても資料は残り、アプリ「コンテキスト」から開き直せる。
    const ref = contexts.addDoc(id, { title: title.trim(), body, addedBy: { kind: 'agent', id: caller.conversation } });
    const reply = await openLeaf(ref.intent, caller.conversation);
    const opened = reply.error ? `葉は開けませんでした（${reply.error}）。アプリ「コンテキスト」の「資料」から開けます。` : '葉を開きました。';
    return text(`資料「${ref.title}」（${ref.id}）をコンテキストに足しました。${opened}`);
  };

/** 書く命令の口。呼び手の会話のコンテキストに書き、権威が断る理由はそのまま返す。 */
const write =
  (contexts: Contexts, run: (own: { context: string; conversation: string }, args: Record<string, unknown>) => unknown) =>
  async (caller: Caller, args: Record<string, unknown>): Promise<ToolResult> => {
    const context = ownContext(contexts, caller);
    if (!context || !caller.conversation) return text(NOT_OWNED, true);
    if (args.context !== undefined && args.context !== context) return text('書けるのは自分の会話のコンテキストだけです。context を外してください。', true);
    try {
      return text(JSON.stringify(run({ context, conversation: caller.conversation }, args), null, 2));
    } catch (e) {
      return text((e as Error).message, true);
    }
  };

const setTasks = ({ contexts }: Deps) => write(contexts, (own, args) => contexts.setTasks(own.context, parseTasks(args.tasks), own.conversation));

const claimTask = ({ contexts }: Deps) =>
  write(contexts, (own, args) => {
    const task = str(args.task);
    if (!task) throw new Error('task（タスクの id）を渡してください。');
    return contexts.claimTask(own.context, task, own.conversation);
  });

export const contextCommands = (deps: Deps): Command[] => [
  {
    scope: CONTEXT_SCOPE,
    verb: 'show',
    summary: 'コンテキストの要約（名前、目的、会話、資料の題名、タスク）を JSON で返す。ほかのコンテキストも読める',
    args: { context: 'コンテキストの id。省くと自分の会話のコンテキスト' },
    run: show(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'open',
    summary: '本文を資料としてコンテキストに足し、人間に見せる葉を会話の隣に開く。葉を閉じても資料は残る',
    args: { title: '資料の題名', body: '本文（Markdown のまま表示する）' },
    run: open(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'set-tasks',
    summary: '自分のコンテキストのタスクを足す・変える。書いたタスクを id つきの JSON で返す',
    args: {
      tasks:
        'タスクの配列。id が無ければ足し（title が要る）、あれば渡した項目だけを変える。項目は title、state（pending・in_progress・completed）、parent（親のタスクの id）、blockedBy（先に終わるのを待つタスクの id の配列）、ref（資料の id）、assignee（担当の会話の id。ほかの会話の担当は変えられない）。parent・ref・assignee は空文字、blockedBy は空の配列で外す',
    },
    run: setTasks(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'claim-task',
    summary: '担当が空のタスクを自分の担当にする。ほかに担当がいれば断る',
    args: { task: 'タスクの id' },
    run: claimTask(deps),
  },
];
