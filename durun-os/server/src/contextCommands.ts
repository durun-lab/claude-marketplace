// 範囲 context の命令。アプリ「コンテキスト」と同じ名前の範囲で、答えるのはサーバー。葉が起きていなくても呼べる。
// 読む命令はほかのコンテキストにも効き、書く命令は呼び手の会話のコンテキストにだけ効く（docs/context.md の「共有するもの」）。
import type { Conversation, HistoryPage, Item, PageOptions } from '@durun-os/sdk/sessions';
import { type Caller, type Command, text, type ToolResult } from './commands.ts';
import { DOC_TITLE_MAX } from './contextDocs.ts';
import { parseLink } from './contextLinks.ts';
import { type Contexts, GOAL_MAX, NAME_MAX } from './contexts.ts';
import { parseNote } from './contextNotes.ts';
import { summarize } from './contextSummary.ts';
import { parseTasks } from './contextTasks.ts';
import type { HostReply, OpenCall } from './protocol.ts';

export const CONTEXT_SCOPE = 'context';

const NOT_OWNED = 'durun-os が起動した会話からだけ呼べます。この会話はコンテキストに属していません。';
// 1 回の答えがコンテキストウィンドウを大きく埋めないように、件数を絞る。
const HISTORY_LIMIT = 30;
const HISTORY_MAX = 200;
// 資料の本文の 1 回分の文字数。日本語は 1 文字が約 1 トークンなので、上限は Claude Code の MCP の答えの上限（25,000 トークン）に収める。
const DOC_LIMIT = 10_000;
const DOC_MAX = 20_000;

type Deps = {
  contexts: Contexts;
  /** 葉を開く。引数の意味は OpenCall と同じ。ホストがいなければ error を返す。 */
  open: (call: Pick<OpenCall, 'intent' | 'by' | 'behind'>) => Promise<HostReply>;
  /** 会話の題名。show で会話を並べるのと、history に使う。 */
  titleOf: (conversation: string) => string | undefined;
  /** 会話の今の値。show で状態と作業フォルダを出す。 */
  conversationOf: (conversation: string) => Conversation | undefined;
  /** 作業フォルダを比べるキー。 */
  dirKey: (dir: string) => string;
  /** 会話の履歴の 1 ページ。読む経路だけを通り、claude を起動しない。 */
  history: (conversation: string, opts: PageOptions) => Promise<HistoryPage | undefined>;
};

export const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** 呼び手の会話が属するコンテキスト。 */
export const ownContext = (contexts: Pick<Contexts, 'contextOf'>, caller: Caller): string | undefined => (caller.conversation ? contexts.contextOf(caller.conversation) : undefined);

/** 省いた引数は fallback。数か数の文字列で、min 以上の整数でなければ null。 */
const int = (v: unknown, fallback: number | undefined, min: number): number | undefined | null => {
  if (v === undefined) return fallback;
  const n = typeof v === 'number' || str(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= min ? n : null;
};

/** エージェントが読む分だけにする。ツールの呼び出しと結果、考えた内容、内部の記録は量が多いので省く。 */
const messagesOf = (items: Item[]) =>
  items.flatMap((i) => {
    if (i.kind !== 'user' && i.kind !== 'assistant' && i.kind !== 'compact') return [];
    const body = i.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').trim();
    if (!body) return [];
    // 多くの発言は human なので、それ以外のときだけ from を出す。
    const from = i.sender && i.sender.kind !== 'human' ? { from: i.sender } : {};
    return [{ who: i.kind, ...from, at: new Date(i.at).toISOString(), text: body }];
  });

const list =
  ({ contexts }: Deps) =>
  async (): Promise<ToolResult> =>
    text(JSON.stringify(contexts.list(), null, 2));

const history =
  ({ contexts, titleOf, history: page }: Deps) =>
  async (caller: Caller, args: Record<string, unknown>): Promise<ToolResult> => {
    const id = str(args.conversation) ?? caller.conversation;
    if (!id) return text(`conversation を渡してください。${NOT_OWNED}`, true);
    const limit = int(args.limit, HISTORY_LIMIT, 1);
    const before = int(args.before, undefined, 0);
    if (limit === null || before === null) return text('limit は 1 以上、before は 0 以上の整数で渡してください。', true);
    // コンテキストに属さない会話（外の端末の見るだけのセッション）は、読ませる範囲の外。
    const read = contexts.contextOf(id) ? await page(id, { limit: Math.min(limit ?? HISTORY_LIMIT, HISTORY_MAX), ...(before === undefined ? {} : { before }) }) : undefined;
    if (!read) return text(`会話 ${id} はありません。`, true);
    const next = read.hasMore ? read.items[0]?.seq : undefined;
    const m = contexts.memberOf(id);
    return text(JSON.stringify({ conversation: id, title: titleOf(id), ...(m?.replaces ? { replaces: m.replaces } : {}), ...(m?.replacedBy ? { replacedBy: m.replacedBy } : {}), messages: messagesOf(read.items), ...(next === undefined ? {} : { before: next }) }, null, 2));
  };

/** offset から limit 文字までの終わりの位置。2 つの符号単位で表す文字は分けない。 */
const sliceEnd = (body: string, offset: number, limit: number): number => {
  const end = Math.min(offset + limit, body.length);
  if (end === body.length || (body.codePointAt(end - 1) ?? 0) <= 0xffff) return end;
  return end - 1 > offset ? end - 1 : end + 1;
};

const readDoc =
  ({ contexts }: Deps) =>
  async (caller: Caller, args: Record<string, unknown>): Promise<ToolResult> => {
    const context = str(args.context) ?? ownContext(contexts, caller);
    if (!context) return text(`context を渡してください。${NOT_OWNED}`, true);
    const id = str(args.doc);
    if (!id) return text('doc（資料の id）を渡してください。context show の docs で分かります。', true);
    const offset = int(args.offset, 0, 0);
    const limit = int(args.limit, DOC_LIMIT, 1);
    if (offset === null || limit === null) return text('offset は 0 以上、limit は 1 以上の整数で渡してください。', true);
    const found = contexts.doc(context, id);
    if (!found) return text(`コンテキスト ${context} に資料 ${id} はありません。context show の docs で id を確かめてください。`, true);
    const { body } = found;
    const from = offset ?? 0;
    if (from > 0 && from >= body.length) return text(`offset は本文の長さ ${body.length} より小さくしてください。`, true);
    const end = sliceEnd(body, from, Math.min(limit ?? DOC_LIMIT, DOC_MAX));
    return text(JSON.stringify({ doc: id, title: found.ref.title, length: body.length, text: body.slice(from, end), ...(end < body.length ? { offset: end } : {}) }, null, 2));
  };

const show =
  ({ contexts, ...look }: Deps) =>
  async (caller: Caller, args: Record<string, unknown>): Promise<ToolResult> => {
    const id = str(args.context) ?? ownContext(contexts, caller);
    if (!id) return text(`context を渡してください。${NOT_OWNED}`, true);
    const c = contexts.read(id);
    if (!c) return text(`コンテキスト ${id} はありません。`, true);
    return text(JSON.stringify(summarize(c, look, caller.conversation), null, 2));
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
    // 人間が窓を片付けたコンテキストなので、葉は開かない。開き直したときに、アプリ「コンテキスト」の「資料」で見せる。
    if (contexts.read(id)?.state === 'closed') return text(`資料「${ref.title}」（${ref.id}）をコンテキストに足しました。コンテキストは閉じているので、葉は開いていません。人間が開き直すと「資料」に出ます。`);
    // 会話の葉が今のデスクトップに無いときに、人間の手前の窓とキーの送り先を奪わない（durun-os os open と同じ）。
    const reply = await openLeaf({ intent: ref.intent, by: caller.conversation, behind: true });
    const opened = reply.error ? `葉は開けませんでした（${reply.error}）。アプリ「コンテキスト」の「資料」から開けます。` : (reply.text ?? '葉を開きました。');
    return text(`資料「${ref.title}」（${ref.id}）をコンテキストに足しました。${opened}`);
  };

/** 書く命令の口。呼び手の会話のコンテキストに書き、権威が断る理由はそのまま返す。 */
export const write =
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

const link = ({ contexts }: Deps) =>
  write(contexts, (own, args) => {
    const { ref, added } = contexts.link(own.context, { ...parseLink(args), conversation: own.conversation });
    return { id: ref.id, title: ref.title, url: ref.intent.target, ...(ref.owner ? { owner: ref.owner } : {}), added };
  });
const rename = ({ contexts }: Deps) =>
  write(contexts, (own, args) => {
    contexts.update(own.context, args);
    const c = contexts.read(own.context);
    return { id: own.context, name: c?.name, goal: c?.goal };
  });
const renameDoc = ({ contexts }: Deps) =>
  write(contexts, (own, args) => {
    const doc = str(args.doc);
    if (!doc || args.title === undefined) throw new Error('doc（資料の id）と title を渡してください。');
    const ref = contexts.updateDoc(own.context, doc, { title: args.title });
    return { doc: ref.id, title: ref.title };
  });
const note = ({ contexts }: Deps) => write(contexts, (own, args) => contexts.addNote(own.context, { ...parseNote(args), by: { kind: 'agent', id: own.conversation } }));

export const contextCommands = (deps: Deps): Command[] => [
  {
    scope: CONTEXT_SCOPE,
    verb: 'list',
    summary: 'すべてのコンテキストの一覧（id、名前、状態、会話の id、更新時刻）を JSON で返す',
    run: list(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'show',
    summary: 'コンテキストの要約（名前、目的、会話、同じ作業フォルダで動く会話、資料の題名、外の参照の題名と URL と担当、タスク、決めたこと、メモ）を JSON で返す。ほかのコンテキストも読める',
    args: { context: 'コンテキストの id。省くと自分の会話のコンテキスト' },
    run: show(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'read-doc',
    summary: '資料の本文を JSON で返す。ほかのコンテキストの資料も読める。長い本文は分けて返し、続きがあれば次の位置（offset）も返す',
    args: {
      doc: '資料の id（show の docs で分かる）',
      context: '資料があるコンテキストの id。省くと自分の会話のコンテキスト',
      offset: '読み始める位置（文字数）。続きを読むときは、前の答えの offset を渡す。省くと先頭から',
      limit: `読む文字数の上限。省くと ${DOC_LIMIT}、最大 ${DOC_MAX}`,
    },
    run: readDoc(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'history',
    summary: '会話の発言（誰か、本文、時刻）を古い順の JSON で返す。ほかのコンテキストの会話も読める。引き継いだ会話なら前の会話の id（replaces）、引き継ぎ済みの会話なら次の会話の id（replacedBy）も返し、その id で続けて読める。ツールの呼び出しと結果は省く',
    args: {
      conversation: '会話の id（list か show で分かる）。省くと自分の会話',
      limit: `読む項目の数の上限。省くと ${HISTORY_LIMIT}、最大 ${HISTORY_MAX}。省く項目も数える`,
      before: '続き（より古い分）を読む位置。前の答えの before を渡す。省くと末尾から',
    },
    run: history(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'open',
    summary: '本文を資料としてコンテキストに足し、人間に見せる葉を会話の隣に開く。会話の窓が今のデスクトップに無ければ、人間の手前の窓の奥に置く。葉を閉じても資料は残る。閉じているコンテキストでは、足すだけで葉は開かない',
    args: { title: '資料の題名', body: '本文（Markdown のまま表示する）' },
    run: open(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'rename',
    summary: '自分のコンテキストの名前と目的を変える。名前は人間の窓の見出しに出る。変えた後の値を JSON で返す',
    args: {
      name: `名前。${NAME_MAX} 文字まで。省くと変えない`,
      goal: `目的。${GOAL_MAX} 文字まで。省くと変えない。空文字で消す`,
    },
    run: rename(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'rename-doc',
    summary: '自分のコンテキストの資料の題名を変える。変えた後の値を JSON で返す',
    args: { doc: '資料の id（show の docs で分かる）', title: `題名。${DOC_TITLE_MAX} 文字まで` },
    run: renameDoc(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'link',
    summary: '外の参照（PR・JIRA・URL）をコンテキストに足し、担当を取る。同じ URL がすでにあれば、担当が空のときだけ取り、ほかの会話が担当なら断る。担当でない会話は、その参照のタスクを進行中にできない（担当が始めた会話はできる）',
    args: {
      url: 'http か https の URL',
      title: '題名。新しく足すときは要る。すでにある URL では変えない',
      claim: '担当を取るか。省くと取る。false なら参照を足すだけ',
    },
    run: link(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'set-tasks',
    summary: '自分のコンテキストのタスクを足す・変える。書いたタスクを id つきの JSON で返す',
    args: {
      tasks:
        'タスクの配列。id が無ければ足し（title が要る）、あれば渡した項目だけを変える。項目は title、state（pending・in_progress・completed）、parent（親のタスクの id）、blockedBy（先に終わるのを待つタスクの id の配列）、ref（資料か外の参照の id）、assignee（担当の会話の id。ほかの会話の担当は変えられない）。parent・ref・assignee は空文字、blockedBy は空の配列で外す',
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
  {
    scope: CONTEXT_SCOPE,
    verb: 'note',
    summary: '自分のコンテキストにメモか決めたことを書き足す。書いた後は変えたり消したりできない',
    args: { text: '本文', kind: 'note（メモ）か decision（決めたこと）。省くと note' },
    run: note(deps),
  },
];
