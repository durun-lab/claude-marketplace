// 範囲 os の、窓を動かす命令。呼べるのは durun-os が起動した会話だけで、してよい操作かはホストが木を見て決める。
// 置き場所は引数に取らず、アプリの名前と id だけを受ける。どこに開くかは木の openIntent の決まりに任せる。
import type { Intent } from '@durun-os/sdk';
import { OS_SCOPE } from './appCommands.ts';
import { type Caller, type Command, replyToResult, text, type ToolResult } from './commands.ts';
import { ownContext, str } from './contextCommands.ts';
import type { Contexts } from './contexts.ts';
import type { callHost } from './hostLink.ts';
import type { OsActor } from './protocol.ts';

const NOT_OWNED = 'durun-os が起動した会話からだけ呼べます。';

type Deps = {
  contexts: Pick<Contexts, 'contextOf' | 'read'>;
  call: typeof callHost;
  /** いま画面に載っているアプリの id。 */
  apps: () => string[];
};

/** 呼び手の会話とコンテキストを決めてから走らせる。決められない呼び手は断る。 */
const acting =
  ({ contexts }: Deps, run: (actor: OsActor, args: Record<string, unknown>, caller: Caller) => Promise<ToolResult>) =>
  async (caller: Caller, args: Record<string, unknown>): Promise<ToolResult> => {
    const context = ownContext(contexts, caller);
    return context && caller.conversation ? run({ conversation: caller.conversation, context }, args, caller) : text(NOT_OWNED, true);
  };

const open = (d: Deps) =>
  acting(d, async (actor, args) => {
    const app = str(args.app)?.trim();
    const known = d.apps();
    if (!known.length) return text('ネイティブ版が動いていないか、まだアプリの一覧を送ってきていません。', true);
    if (!app || !known.includes(app)) return text(`app には ${known.join('・')} のどれかを渡してください。`, true);
    // 人間が窓を片付けたコンテキストなので、断りなく窓を出さない。
    if (d.contexts.read(actor.context)?.state === 'closed') return text('コンテキストが閉じているので、窓は開けません。人間が開き直すと開けます。', true);
    const target = str(args.target);
    const title = str(args.title)?.trim();
    const intent: Intent = { action: 'view', type: app, context: actor.context, ...(target ? { target } : {}), ...(title ? { title } : {}) };
    return replyToResult(await d.call({ type: 'open', intent, by: actor.conversation, behind: true }));
  });

const close = (d: Deps) =>
  acting(d, async (actor, args, { sessionId }) => {
    const leaf = str(args.window);
    if (!leaf) return text('window（窓の id）を渡してください。durun-os os windows で読めます。', true);
    return replyToResult(await d.call({ type: 'os', sessionId, method: 'close', leaf, actor }));
  });

const switchDesktop = (d: Deps) =>
  acting(d, async (actor, args, { sessionId }) => {
    const desktop = str(args.desktop);
    if (!desktop) return text('desktop（デスクトップの id）を渡してください。durun-os os windows で読めます。', true);
    return replyToResult(await d.call({ type: 'os', sessionId, method: 'switch-desktop', desktop, actor }));
  });

export const osWindowCommands = (deps: Deps): Command[] => [
  {
    scope: OS_SCOPE,
    verb: 'open',
    summary: 'アプリの窓を、会話の窓の隣に開く。開いた窓の id を返す。会話の窓が今のデスクトップに無ければ、人間の手前の窓の奥に置く。文章を見せるときは durun-os context open を使う',
    args: {
      app: 'アプリの id（durun-os os apps で読める）。端末は開けない',
      target: '開くもの。ブラウザなら URL、エクスプローラーならフォルダの絶対パス、差分なら会話の id。省くと初めの画面',
      title: '窓の見出し。省くとアプリの名前。自分で見出しを付けるアプリ（エクスプローラーなど）では使われない',
    },
    run: open(deps),
  },
  {
    scope: OS_SCOPE,
    verb: 'close',
    summary: '窓を閉じる。閉じられるのは、自分が開いた窓と、自分のコンテキストの窓だけ。会話と端末の窓、自分が開いていないブラウザの窓は閉じられない。人間は「元に戻す」で戻せる',
    args: { window: '窓の id（durun-os os windows の leaves の id）' },
    run: close(deps),
  },
  {
    scope: OS_SCOPE,
    verb: 'switch-desktop',
    summary: '人間が見ているデスクトップを切り替える。毎回、人間に画面で確かめ、断られるか答えが無ければ切り替えない',
    args: { desktop: 'デスクトップの id（durun-os os windows の desktops の id）' },
    run: switchDesktop(deps),
  },
];
