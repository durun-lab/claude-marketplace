// 範囲 context の命令。アプリ「コンテキスト」と同じ名前の範囲で、答えるのはサーバー。葉が起きていなくても呼べる。
// 読む命令はほかのコンテキストにも効き、書く命令は呼び手の会話のコンテキストにだけ効く（docs/context.md の「共有するもの」）。
import type { Intent } from '@durun-os/sdk';
import { type Caller, type Command, text, type ToolResult } from './commands.ts';
import type { Contexts } from './contexts.ts';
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
    // 人間が窓を片付けたコンテキストなので、葉は開かない。開き直したときに、アプリ「コンテキスト」の「資料」で見せる。
    if (contexts.read(id)?.state === 'closed') return text(`資料「${ref.title}」（${ref.id}）をコンテキストに足しました。コンテキストは閉じているので、葉は開いていません。人間が開き直すと「資料」に出ます。`);
    const reply = await openLeaf(ref.intent, caller.conversation);
    const opened = reply.error ? `葉は開けませんでした（${reply.error}）。アプリ「コンテキスト」の「資料」から開けます。` : '葉を開きました。';
    return text(`資料「${ref.title}」（${ref.id}）をコンテキストに足しました。${opened}`);
  };

export const contextCommands = (deps: Deps): Command[] => [
  {
    scope: CONTEXT_SCOPE,
    verb: 'show',
    summary: 'コンテキストの要約（名前、目的、会話、資料の題名）を JSON で返す。ほかのコンテキストも読める',
    args: { context: 'コンテキストの id。省くと自分の会話のコンテキスト' },
    run: show(deps),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'open',
    summary: '本文を資料としてコンテキストに足し、人間に見せる葉を会話の隣に開く。葉を閉じても資料は残る。閉じているコンテキストでは、足すだけで葉は開かない',
    args: { title: '資料の題名', body: '本文（Markdown のまま表示する）' },
    run: open(deps),
  },
];
