// 持つセッションの起動と入出力。起動するのはここだけで、読む経路（transcript、platform）からは呼ばない。
// 約束は Driver と DriverEvent だけにする。プロセスの持ち主をサーバーの中から別プロセスの番人へ替えても、利用者は変わらない。
import {
  type AccountInfo,
  type CanUseTool,
  type ForkSessionOptions,
  forkSession as sdkForkSession,
  type Options,
  type PermissionResult,
  query as sdkQuery,
  type RewindFilesResult,
  type SDKMessage,
  type SDKUserMessage,
  type SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';
import type { Attachment, ConversationId, Pending, PendingAnswer, Question } from '@durun-os/sdk/sessions';
import { contentOf } from './attachments.ts';
import { type CommandsFact, commandsFact, commandsOfMessage } from './commandList.ts';
import { createWindowTracker, type UsageReport, type WindowFact } from './contextWindow.ts';
import { claudeEnvValue, currentPlatform, type PlatformEnv, resolveClaudeExecutable, stripParentSessionEnv } from './platform.ts';
import { callbackHooks, factOfMessage, type HookFact } from './hookEvents.ts';
import { createStreamAssembler, type StreamEvent } from './stream.ts';

export { isAttachable, sentParts } from './attachments.ts';
export type { StreamEvent } from './stream.ts';

/** ストリームから分かったことと、プロセスの終わり。どれも JSON にできる値だけで、別プロセスへも運べる。 */
export type { HookFact } from './hookEvents.ts';

/** accountInfo() で聞いた身元。トークンの出どころなどは持たない。 */
export type IdentityFact = { kind: 'identity'; email?: string; organization?: string; plan?: string };

export type DriverEvent = StreamEvent | HookFact | IdentityFact | WindowFact | CommandsFact | { kind: 'ask'; pending: Pending } | { kind: 'askEnd'; id: string } | { kind: 'exit'; error?: string };

/** 起動に使うアカウント。default は何も足さない。profile は置き場所を、apiKey は保管庫の鍵を渡す。 */
export type AccountEnv = { kind: 'default' } | { kind: 'profile'; dir: string } | { kind: 'apiKey'; key: string };

// 環境変数のトークンは資格情報の項目より優先されるので、選んだアカウント以外の分を先に外す。
const ACCOUNT_VARS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_SECURESTORAGE_CONFIG_DIR'];

/** 起動の環境変数を作る唯一の関数。親のセッションの値とアカウントの値を外してから、選んだアカウントの分だけを足す。 */
export const launchEnv = (env: Record<string, string | undefined>, account: AccountEnv = { kind: 'default' }): Record<string, string | undefined> => {
  const rest = Object.fromEntries(Object.entries(stripParentSessionEnv(env)).filter(([key]) => !ACCOUNT_VARS.includes(key)));
  if (account.kind === 'profile') return { ...rest, CLAUDE_SECURESTORAGE_CONFIG_DIR: account.dir };
  if (account.kind === 'apiKey') return { ...rest, ANTHROPIC_API_KEY: account.key };
  return rest;
};

export type LaunchOptions = {
  conversation: ConversationId;
  /** 起動の前に durun-os が決めた id。resume が真なら、その会話ログを続ける。 */
  claudeSessionId: string;
  resume: boolean;
  cwd: string;
  model?: string;
  permissionMode?: Options['permissionMode'];
  /** その場の rewind。resume のとき、会話ログのこの行までを続きの元にする。 */
  resumeAt?: string;
  /** 省くと既定のアカウント。 */
  account?: AccountEnv;
  /** 起動のときに渡す MCP サーバー。設定ファイルに書かないので、環境に何も残らない。 */
  mcpServers?: Options['mcpServers'];
  /** 確認なしで使わせるツール。渡した MCP サーバーのツールに使う。 */
  allowedTools?: string[];
};

export type RewindFilesOutcome = { ok: boolean; error?: string; filesChanged?: string[] };

/** 発言は自分で振った uuid を付けて流す。届いたかはストリームの accepted と会話ログで決める。 */
export type OutgoingMessage = { uuid: string; text: string; attachments?: Attachment[] };

export type OwnedProcess = {
  send: (m: OutgoingMessage) => void;
  interrupt: () => Promise<void>;
  /** 次の応答から使うモデル。省くと Claude Code の既定に戻す。 */
  setModel: (model?: string) => Promise<void>;
  /** 確認待ちに答える。その id の待ちが無ければ false。 */
  answer: (pendingId: string, answer: PendingAnswer) => boolean;
  /** ファイルを、その発言を送った時点に戻す。チェックポイントは起動のたびに有効にしている。 */
  rewindFiles: (userMessageId: string) => Promise<RewindFilesOutcome>;
  /** 入力を閉じ、プロセスを止める。止まり終えると exit が届く。 */
  close: () => void;
};

/** fork は会話ログを写すだけで起動しない。upTo は元の会話ログの行の uuid で、その行までを写す。戻り値は新しい id。 */
export type ForkOptions = { upTo?: string; title?: string };

export type Driver = {
  launch: (opts: LaunchOptions, on: (e: DriverEvent) => void) => OwnedProcess;
  fork: (claudeSessionId: string, opts: ForkOptions) => Promise<string>;
};

/** SDK の query のうち、driver が使う分。テストは偽物を渡す。 */
export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage> & {
  interrupt: () => Promise<unknown>;
  setModel?: (model?: string) => Promise<void>;
  rewindFiles: (userMessageId: string) => Promise<RewindFilesResult>;
  close: () => void;
  accountInfo?: () => Promise<AccountInfo>;
  supportedCommands?: () => Promise<SlashCommand[]>;
  getContextUsage?: (opts: { detail: 'summary' }) => Promise<UsageReport>;
};
export type ForkFn = (sessionId: string, options: ForkSessionOptions) => Promise<{ sessionId: string }>;

/** 入力の列。push した発言を、query が読みに来た順に渡す。 */
const createInput = () => {
  const queue: SDKUserMessage[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  const iterable: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: async function* () {
      while (!closed || queue.length) {
        const next = queue.shift();
        if (next) yield next;
        else await new Promise<void>((r) => (wake = r));
      }
    },
  };
  const poke = (): void => {
    wake?.();
    wake = undefined;
  };
  return {
    iterable,
    push: (m: SDKUserMessage): void => void (queue.push(m), poke()),
    close: (): void => void ((closed = true), poke()),
  };
};

/** 起動の引数。利用者の設定を読み、発言をストリームに返させ、書き途中も流させる。 */
export const launchOptions = (opts: LaunchOptions, executable: string, env: Record<string, string | undefined>, canUseTool?: CanUseTool, hooks?: Options['hooks']): Options => ({
  cwd: opts.cwd,
  pathToClaudeCodeExecutable: executable,
  // 利用者の設定のフックをストリームに出させる。durun-os のフックはコールバックで渡し、環境には書かない。
  extraArgs: { 'replay-user-messages': null, 'include-hook-events': null },
  ...(hooks ? { hooks } : {}),
  settingSources: ['user', 'project', 'local'],
  includePartialMessages: true,
  // ファイルの rewind は、変更の前に取ったチェックポイントでしか戻せない。後から有効にしても遡れないので、いつも有効にする。
  enableFileCheckpointing: true,
  ...(canUseTool ? { canUseTool } : {}),
  env: { ...env, DURUN_OS_CONVERSATION: opts.conversation },
  ...(opts.resume ? { resume: opts.claudeSessionId, ...(opts.resumeAt ? { resumeSessionAt: opts.resumeAt } : {}) } : { sessionId: opts.claudeSessionId }),
  ...(opts.model ? { model: opts.model } : {}),
  ...(opts.permissionMode ? { permissionMode: opts.permissionMode } : {}),
  // ヘッダーに会話のトークンが入る。引数に載せるとほかのプロセスから読めるので、標準入力で渡させる。
  ...(opts.mcpServers ? { mcpServers: opts.mcpServers, mcpServersDelivery: 'initialize' as const } : {}),
  ...(opts.allowedTools?.length ? { allowedTools: opts.allowedTools } : {}),
});

/** 持つセッションと端末の TUI に共通の環境。同じ関数で作り、端末へ移ってもアカウントと会話の id を変えない。 */
export const claudeEnv = (platform: PlatformEnv, conversation: ConversationId, account?: AccountEnv): Record<string, string | undefined> => ({
  ...launchEnv(platform.env, account),
  DURUN_OS_CONVERSATION: conversation,
});

export type TerminalLaunchOptions = {
  conversation: ConversationId;
  claudeSessionId: string;
  cwd: string;
  /** 省くと既定のアカウント。持つセッションと同じアカウントを渡す。 */
  account?: AccountEnv;
  /** --settings と --mcp-config に JSON の文字列で渡す値。ファイルを作らないので環境に残らない。 */
  settings?: unknown;
  mcpConfig?: unknown;
};

export type TerminalCommand = { file: string; args: string[]; cwd: string; env: Record<string, string | undefined> };

/** durun-os の端末で `claude --resume <id>` を起動するコマンド。起動そのものは端末のプロセスの持ち主（サーバー）がする。 */
export const terminalCommand = (opts: TerminalLaunchOptions, deps: { platform?: PlatformEnv; exists?: (path: string) => boolean } = {}): TerminalCommand | undefined => {
  const platform = deps.platform ?? currentPlatform();
  const file = resolveClaudeExecutable(platform, deps.exists);
  if (!file) return undefined;
  const args = ['--resume', opts.claudeSessionId, ...(opts.settings === undefined ? [] : ['--settings', JSON.stringify(opts.settings)]), ...(opts.mcpConfig === undefined ? [] : ['--mcp-config', JSON.stringify(opts.mcpConfig)])];
  return { file, args, cwd: opts.cwd, env: claudeEnv(platform, opts.conversation, opts.account) };
};

/** アカウントの置き場所を指した対話の claude。人間がこの中で /login か /logout をする。会話ではないので、会話の id は渡さない。 */
export const loginCommand = (account: AccountEnv, deps: { platform?: PlatformEnv; exists?: (path: string) => boolean } = {}): TerminalCommand | undefined => {
  const platform = deps.platform ?? currentPlatform();
  const file = resolveClaudeExecutable(platform, deps.exists);
  return file ? { file, args: [], cwd: platform.home, env: launchEnv(platform.env, account) } : undefined;
};

const userMessage = (m: OutgoingMessage): SDKUserMessage => ({ type: 'user', message: { role: 'user', content: contentOf(m.text, m.attachments) }, parent_tool_use_id: null, uuid: m.uuid as SDKUserMessage['uuid'] });

/** AskUserQuestion の入力から質問を取る。形が違えば空にする。 */
const questionsOf = (input: Record<string, unknown>): Question[] => (Array.isArray(input.questions) ? (input.questions as Question[]) : []);

type Ask = { input: Record<string, unknown>; settle: (r: PermissionResult) => void; promise: Promise<PermissionResult> };

/** canUseTool の待ちを toolUseID の 1 つで照合する。同じ id の再呼び出しは同じ待ちを返し、二重に配らない。 */
const createAsks = (on: (e: DriverEvent) => void) => {
  const open = new Map<string, Ask>();
  const finish = (id: string, result: PermissionResult): boolean => {
    const ask = open.get(id);
    if (!ask) return false;
    open.delete(id);
    ask.settle(result);
    on({ kind: 'askEnd', id });
    return true;
  };
  const canUseTool: CanUseTool = (tool, input, { toolUseID, signal }) => {
    const known = open.get(toolUseID);
    if (known) return known.promise;
    let settle: (r: PermissionResult) => void = () => undefined;
    const promise = new Promise<PermissionResult>((r) => (settle = r));
    const pending: Pending = tool === 'AskUserQuestion' ? { id: toolUseID, kind: 'question', questions: questionsOf(input) } : { id: toolUseID, kind: 'permission', tool, input };
    open.set(toolUseID, { input, settle, promise });
    signal.addEventListener('abort', () => finish(toolUseID, { behavior: 'deny', message: '中断されました' }), { once: true });
    on({ kind: 'ask', pending });
    return promise;
  };
  const answer = (id: string, a: PendingAnswer): boolean => {
    const ask = open.get(id);
    if (!ask) return false;
    if (a.kind === 'question') return finish(id, { behavior: 'allow', updatedInput: { ...ask.input, answers: a.answers } });
    return finish(id, a.allow ? { behavior: 'allow', updatedInput: ask.input } : { behavior: 'deny', message: a.message ?? '人間が許可しませんでした' });
  };
  const abortAll = (message: string): void => {
    for (const id of [...open.keys()]) finish(id, { behavior: 'deny', message });
  };
  return { canUseTool, answer, abortAll };
};

const pump = async (q: AsyncIterable<SDKMessage>, on: (e: DriverEvent) => void, seen: (m: SDKMessage) => void): Promise<void> => {
  const assembler = createStreamAssembler();
  try {
    for await (const m of q) {
      const fact = factOfMessage(m) ?? commandsOfMessage(m);
      if (fact) on(fact);
      for (const e of assembler.push(m)) on(e);
      seen(m);
    }
    on({ kind: 'exit' });
  } catch (e) {
    on({ kind: 'exit', error: (e as Error).message });
  }
};

const NOT_STARTED: RewindFilesOutcome = { ok: false, error: 'claude が起動していません' };

const rewindOutcome = (r: RewindFilesResult): RewindFilesOutcome => ({ ok: r.canRewind, ...(r.error ? { error: r.error } : {}), ...(r.filesChanged ? { filesChanged: r.filesChanged } : {}) });

const identityOf = (a: AccountInfo): IdentityFact => ({ kind: 'identity', ...(a.email ? { email: a.email } : {}), ...(a.organization ? { organization: a.organization } : {}), ...(a.subscriptionType ? { plan: a.subscriptionType } : {}) });

/** query、fork、platform、exists はテストが差し替える。 */
export const createDriver = (deps: { query?: QueryFn; fork?: ForkFn; platform?: PlatformEnv; exists?: (path: string) => boolean } = {}): Driver => ({
  // dir を渡すと git を 1 回起動するので渡さない。全部のプロジェクトのディレクトリから元を探させる。
  fork: async (claudeSessionId, opts) =>
    (await (deps.fork ?? sdkForkSession)(claudeSessionId, { ...(opts.upTo ? { upToMessageId: opts.upTo } : {}), ...(opts.title ? { title: opts.title } : {}) })).sessionId,
  launch: (opts, on) => {
    const platform = deps.platform ?? currentPlatform();
    const executable = resolveClaudeExecutable(platform, deps.exists);
    if (!executable) {
      queueMicrotask(() => on({ kind: 'exit', error: 'PATH に claude が見つかりません' }));
      return { send: () => undefined, interrupt: async () => undefined, setModel: async () => undefined, answer: () => false, rewindFiles: async () => NOT_STARTED, close: () => undefined };
    }
    const input = createInput();
    const asks = createAsks(on);
    const q = (deps.query ?? (sdkQuery as QueryFn))({ prompt: input.iterable, options: launchOptions(opts, executable, claudeEnv(platform, opts.conversation, opts.account), asks.canUseTool, callbackHooks(on)) });
    let exited = false;
    // 身元を読むためだけの起動はしないので、起動・上限の知らせ・認証の失敗のついでに聞き直す。
    const askIdentity = (): void => {
      void q.accountInfo?.().then(
        (a) => !exited && on(identityOf(a)),
        () => undefined,
      );
    };
    askIdentity();
    void q.supportedCommands?.().then(
      (list) => !exited && on(commandsFact(list)),
      () => undefined,
    );
    // summary は最後の応答の usage と手元の見積もりで答え、トークンを数える API を呼ばない。
    // CLAUDE_AUTOCOMPACT_PCT_OVERRIDE は走る位置を早めるが、答えの autoCompactThreshold には入らないので、その間は尋ねない。
    const windows = createWindowTracker(() => (claudeEnvValue(platform, 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE') ? undefined : q.getContextUsage?.({ detail: 'summary' })), on);
    const onEvent = (e: DriverEvent): void => {
      // 待ちを先に片付けてから exit を流す。受け手が exit の後に askEnd を見ないため。
      if (e.kind === 'exit') {
        exited = true;
        windows.stop();
        asks.abortAll(e.error ?? 'プロセスが止まりました');
      }
      on(e);
      if (e.kind === 'rateLimit' || e.kind === 'authFailed') askIdentity();
    };
    void pump(q, onEvent, windows.push);
    return {
      send: (m) => input.push(userMessage(m)),
      interrupt: async () => void (await q.interrupt()),
      setModel: async (model) => void (await q.setModel?.(model)),
      answer: asks.answer,
      rewindFiles: async (userMessageId) => {
        try {
          return rewindOutcome(await q.rewindFiles(userMessageId));
        } catch (e) {
          return { ok: false, error: (e as Error).message };
        }
      },
      close: () => {
        input.close();
        q.close();
      },
    };
  },
});
