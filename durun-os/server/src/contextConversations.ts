// 範囲 context の命令のうち、会話を足す start と、会話へ発言を送る tell。どちらも呼び手の会話のコンテキストの中だけで効く。
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { Delivery, Sender } from '@durun-os/sdk/sessions';
import type { Command } from './commands.ts';
import { CONTEXT_SCOPE, str, write } from './contextCommands.ts';
import { checkContextLimits, DEFAULT_LIMITS } from './contextLimits.ts';
import type { Contexts } from './contexts.ts';
import { type Look, nameOf, READ_MORE, sharingWith, summarize, type Summary, summaryText } from './contextSummary.ts';
import type { ConversationsControl } from './conversationsControl.ts';
import { isDir } from './conversationsHttp.ts';
import { unverified } from './conversationsRead.ts';
import type { ContextLimits } from './protocol.ts';

const TITLE_CHARS = 40;

type Deps = Look & { contexts: Contexts; control: Pick<ConversationsControl, 'start' | 'send' | 'deliveryOf' | 'launchOf' | 'hasUnsent' | 'isMismatched'>; limits?: () => ContextLimits; newId?: () => string };
type Own = { context: string; conversation: string };

// 確認なしで通す範囲の狭い順。名前は Claude Code の --permission-mode と同じ。
const MODES = ['plan', 'dontAsk', 'default', 'acceptEdits', 'auto', 'bypassPermissions'];

/**
 * 足す会話の権限。省くと呼び手と同じ。呼び手より広い権限は、人間の確認なしに権限を広げる道になるので断る。
 * 呼び手に指定が無いときの default は、利用者の設定の既定に任せるため渡さない。
 */
const modeFor = (asked: string | undefined, own: string | undefined): string | undefined => {
  if (!asked) return own;
  if (!MODES.includes(asked)) throw new Error(`permissionMode は ${MODES.join('・')} のどれかです。`);
  if (MODES.indexOf(asked) > MODES.indexOf(own ?? 'default')) throw new Error(`自分の会話より広い権限（${asked}）では始められません。自分の権限は ${own ?? 'default'} です。`);
  return asked === 'default' && !own ? undefined : asked;
};

const summaryFor = (deps: Deps, context: string, you: string): Summary => {
  const c = deps.contexts.read(context);
  if (!c) throw new Error(`コンテキスト ${context} はありません。`);
  return summarize(c, deps, you);
};

const agent = (id: string): Sender => ({ kind: 'agent', id });

/** 送って、待たせたか失敗したかまでを返す。 */
const deliver = (deps: Deps, to: string, text: string, from: string): Delivery => {
  const clientId = (deps.newId ?? randomUUID)();
  const sent = deps.control.send(to, { clientId, text }, agent(from));
  return deps.control.deliveryOf(clientId) ?? sent;
};

const deliveryResult = (d: Delivery) => (d.state === 'held' ? { delivery: 'held', reason: `${d.reason ?? '送れるようになるのを待っています'}。済むと届きます` } : { delivery: 'sent' });

/**
 * 依頼を先に置き、送り手と要約を後ろに付ける。Claude Code が最初の発言の頭から会話の題名を作るため。
 * 依頼が / で始まるとスラッシュコマンドとして動き、後ろの要約が引数になるので、前に 1 行を足す。
 */
const firstMessage = (prompt: string, from: string, summary: Summary): string =>
  [
    ...(prompt.startsWith('/') ? ['依頼:'] : []),
    prompt,
    '',
    '---',
    `[durun-os] この依頼は、人間ではなく会話${from}のエージェントが送りました。`,
    summaryText(summary),
    `${READ_MORE}依頼した会話への報告や相談は context tell で送ってください。`,
    'context start で会話を足すときは、深さと同時に動く数に上限があります。',
  ].join('\n');

const start = (deps: Deps, own: Own, args: Record<string, unknown>) => {
  const prompt = str(args.prompt)?.trim();
  if (!prompt) throw new Error('prompt（足す会話への依頼）を渡してください。');
  const role = str(args.role)?.trim();
  const mine = deps.conversationOf(own.conversation);
  if (!mine) throw new Error(`会話 ${own.conversation} はありません。`);
  const cwd = resolve(mine.cwd, str(args.cwd) ?? '.');
  if (!isDir(cwd)) throw new Error(`作業フォルダ ${cwd} はありません。`);
  const context = deps.contexts.read(own.context);
  if (!context) throw new Error(`コンテキスト ${own.context} はありません。`);
  checkContextLimits(context, own.conversation, deps.limits?.() ?? DEFAULT_LIMITS, { conversationOf: deps.conversationOf, hasUnsent: deps.control.hasUnsent });
  // 足した会話は同じアカウントで起動し、身元の違いを知らないまま依頼と要約を送る。
  if (deps.control.isMismatched(own.conversation)) throw new Error(`${unverified('会話を足せます')}。人間に確かめてもらってください。`);
  const launch = deps.control.launchOf(own.conversation);
  const model = str(args.model)?.trim() ?? launch.model;
  const permissionMode = modeFor(str(args.permissionMode)?.trim(), launch.permissionMode);
  const title = prompt.replace(/\s+/g, ' ').slice(0, TITLE_CHARS);
  // 要約には足した会話自身も載るので、発言なしで加えてから、要約を組み立てて送る。
  const added = deps.control.start({ cwd, ...(model ? { model } : {}), ...(permissionMode ? { permissionMode } : {}), ...(launch.account ? { account: launch.account } : {}) }, { context: own.context, sender: agent(own.conversation), title, ...(role ? { role } : {}) });
  const summary = summaryFor(deps, own.context, added.id);
  const d = deliver(deps, added.id, firstMessage(prompt, nameOf(mine.title, own.conversation), summary), own.conversation);
  if (d.state === 'failed') throw new Error(`会話 ${added.id} をコンテキストに足しましたが、起動できませんでした: ${d.reason ?? '理由は分かりません'}`);
  const sharing = sharingWith(summary, added.id);
  return {
    conversation: added.id,
    title,
    ...(role ? { role } : {}),
    context: own.context,
    cwd,
    ...deliveryResult(d),
    ...(sharing.length ? { sharedCwd: sharing, notice: '同じ作業フォルダで動く会話があります（sharedCwd）。同じファイルを同時に書くと上書きになるので、書くファイルを分けてください。' } : {}),
  };
};

const tell = (deps: Deps, own: Own, args: Record<string, unknown>) => {
  const asked = str(args.conversation)?.trim();
  // 引き継ぎ済みの会話は発言を受けないので、同じ仕事を続けている次の会話へ送る。
  const to = asked && deps.contexts.latestOf(asked);
  const body = str(args.text)?.trim();
  if (!to || !body) throw new Error('conversation（送る先の会話の id）と text（発言）を渡してください。');
  if (to === own.conversation) throw new Error('自分の会話には送れません。');
  if (deps.contexts.contextOf(to) !== own.context) throw new Error(`会話 ${to} は自分のコンテキストにいません。送れるのは同じコンテキストの会話だけです。`);
  if (deps.conversationOf(to)?.place) throw new Error(`会話 ${to} は人間が一覧から外しているので、発言を受けません。続けて任せるなら context start で会話を足してください。`);
  // 送り手を頭に添える。受け手が人間の指示と見分けられ、/ で始まる発言もスラッシュコマンドとして動かない。
  const d = deliver(deps, to, `[durun-os 会話${nameOf(deps.titleOf(own.conversation), own.conversation)}のエージェントからの発言]\n${body}`, own.conversation);
  if (d.state === 'failed') throw new Error(`会話 ${to} へ送れませんでした: ${d.reason ?? '理由は分かりません'}`);
  return { conversation: to, title: deps.titleOf(to), ...(asked === to ? {} : { notice: `会話 ${asked} は引き継ぎ済みなので、次の会話へ送りました` }), ...deliveryResult(d) };
};

export const contextConversationCommands = (deps: Deps): Command[] => [
  {
    scope: CONTEXT_SCOPE,
    verb: 'start',
    summary: '自分のコンテキストに会話を足して始め、仕事を任せる。最初の発言にコンテキストの要約が付く。足した会話の id と、同じ作業フォルダで動く会話があればその id を JSON で返す。足せる深さと、コンテキストで同時に動く数には上限があり、超えると理由を返して断る',
    args: {
      prompt: '足す会話への依頼。自分の会話の履歴は渡らないので、要ることを書く',
      role: '役割の名前（例: レビュー）。省ける',
      cwd: '作業フォルダ。相対パスは自分の作業フォルダから。省くと自分と同じ。同じファイルを書くなら、git worktree などで分けたフォルダを渡す',
      model: 'モデル（opus や sonnet などの別名かモデル名）。省くと自分と同じ',
      permissionMode: `権限（${MODES.join('・')}）。省くと自分と同じ。自分より広い権限は断る`,
    },
    run: write(deps.contexts, (own, args) => start(deps, own, args)),
  },
  {
    scope: CONTEXT_SCOPE,
    verb: 'tell',
    summary: '同じコンテキストの会話へ発言を送る。作業中なら作業を止めずに渡し、止まっていれば起こす。確認待ちなら答えの後に届く（delivery: held）。引き継ぎ済みの会話なら次の会話へ送る。人間が端末で続けている会話と、アーカイブかゴミ箱にある会話（show の place）には送れない',
    args: { conversation: '送る先の会話の id（show で分かる）', text: '発言' },
    run: write(deps.contexts, (own, args) => tell(deps, own, args)),
  },
];
