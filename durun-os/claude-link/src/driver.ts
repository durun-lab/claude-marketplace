// 持つセッションの起動と入出力。起動するのはここだけで、読む経路（transcript、platform）からは呼ばない。
// 約束は Driver と DriverEvent だけにする。プロセスの持ち主をサーバーの中から別プロセスの番人へ替えても、利用者は変わらない。
import { type Options, query as sdkQuery, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ConversationId } from '@durun-os/sdk/sessions';
import { currentPlatform, type PlatformEnv, resolveClaudeExecutable } from './platform.ts';
import { callbackHooks, factOfMessage, type HookFact } from './hookEvents.ts';
import { createStreamAssembler, type StreamEvent } from './stream.ts';

export type { StreamEvent } from './stream.ts';

/** ストリームから分かったことと、プロセスの終わり。どれも JSON にできる値だけで、別プロセスへも運べる。 */
export type { HookFact } from './hookEvents.ts';

export type DriverEvent = StreamEvent | HookFact | { kind: 'exit'; error?: string };

export type LaunchOptions = {
  conversation: ConversationId;
  /** 起動の前に durun-os が決めた id。resume が真なら、その会話ログを続ける。 */
  claudeSessionId: string;
  resume: boolean;
  cwd: string;
  model?: string;
  permissionMode?: Options['permissionMode'];
};

/** 発言は自分で振った uuid を付けて流す。届いたかはストリームの accepted と会話ログで決める。 */
export type OutgoingMessage = { uuid: string; text: string };

export type OwnedProcess = {
  send: (m: OutgoingMessage) => void;
  interrupt: () => Promise<void>;
  /** 入力を閉じ、プロセスを止める。止まり終えると exit が届く。 */
  close: () => void;
};

export type Driver = { launch: (opts: LaunchOptions, on: (e: DriverEvent) => void) => OwnedProcess };

/** SDK の query のうち、driver が使う分。テストは偽物を渡す。 */
export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage> & { interrupt: () => Promise<unknown>; close: () => void };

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
export const launchOptions = (opts: LaunchOptions, executable: string, env: Record<string, string | undefined>, hooks?: Options['hooks']): Options => ({
  cwd: opts.cwd,
  pathToClaudeCodeExecutable: executable,
  // 利用者の設定のフックをストリームに出させる。durun-os のフックはコールバックで渡し、環境には書かない。
  extraArgs: { 'replay-user-messages': null, 'include-hook-events': null },
  ...(hooks ? { hooks } : {}),
  settingSources: ['user', 'project', 'local'],
  includePartialMessages: true,
  env: { ...env, DURUN_OS_CONVERSATION: opts.conversation },
  ...(opts.resume ? { resume: opts.claudeSessionId } : { sessionId: opts.claudeSessionId }),
  ...(opts.model ? { model: opts.model } : {}),
  ...(opts.permissionMode ? { permissionMode: opts.permissionMode } : {}),
});

const userMessage = (m: OutgoingMessage): SDKUserMessage => ({ type: 'user', message: { role: 'user', content: m.text }, parent_tool_use_id: null, uuid: m.uuid as SDKUserMessage['uuid'] });

const pump = async (q: AsyncIterable<SDKMessage>, on: (e: DriverEvent) => void): Promise<void> => {
  const assembler = createStreamAssembler();
  try {
    for await (const m of q) {
      const fact = factOfMessage(m);
      if (fact) on(fact);
      for (const e of assembler.push(m)) on(e);
    }
    on({ kind: 'exit' });
  } catch (e) {
    on({ kind: 'exit', error: (e as Error).message });
  }
};

/** query と platform と exists はテストが差し替える。 */
export const createDriver = (deps: { query?: QueryFn; platform?: PlatformEnv; exists?: (path: string) => boolean } = {}): Driver => ({
  launch: (opts, on) => {
    const platform = deps.platform ?? currentPlatform();
    const executable = resolveClaudeExecutable(platform, deps.exists);
    if (!executable) {
      queueMicrotask(() => on({ kind: 'exit', error: 'PATH に claude が見つかりません' }));
      return { send: () => undefined, interrupt: async () => undefined, close: () => undefined };
    }
    const input = createInput();
    const q = (deps.query ?? (sdkQuery as QueryFn))({ prompt: input.iterable, options: launchOptions(opts, executable, platform.env, callbackHooks(on)) });
    void pump(q, on);
    return {
      send: (m) => input.push(userMessage(m)),
      interrupt: async () => void (await q.interrupt()),
      close: () => {
        input.close();
        q.close();
      },
    };
  },
});
