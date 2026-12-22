// サーバーとの道。起動ごとのトークンをファイルから読み、SSE でエージェントの呼び出し（ペイン、アプリのコマンド、OS の問い）を受け、HTTP で答える。
import { readFileSync } from 'node:fs';
import type { BrokeredResponse, SessionLite } from '@durun-os/sdk';
import { type AppCommands, AUTH_PATHS, type AuthFetchBody, type AuthState, type ContextLimits, type HostCall, type HostReply, type LiveSession, type PaneLease, PATHS, TOKEN_HEADER } from '@durun-os/server/protocol';
import type { ServerStatus } from '@durun-os/system/types';
import { readSse } from './sse.ts';

const RECONNECT_MS = 3000;
const FETCH_TIMEOUT_MS = 3000;
/** 会話ログが大きいと履歴の読みに時間がかかるので、ほかの問いより長く待つ。 */
const CONVERSATION_TIMEOUT_MS = 15_000;
/** 仲介した先の応答を待つので、サーバーの待ち（20 秒）より少し長くする。 */
const AUTH_TIMEOUT_MS = 25_000;

type Options = {
  base: string;
  tokenFile: string;
  onCall: (call: HostCall) => Promise<HostReply>;
  onStatus: (s: ServerStatus) => void;
  /** つながるたびに呼ぶ。サーバーが持つ写し（秘密など）を送り直す。 */
  onConnected: () => void;
};

export const linkServer = (opts: Options) => {
  let token = '';
  let leases: PaneLease[] = [];
  let apps: AppCommands[] | undefined;
  let osc: { port: number; scope: 'local' | 'lan' } = { port: 0, scope: 'local' };
  let oscOut: { to: string; states: { address: string; value: number }[] } = { to: '', states: [] };
  let contextLimits: ContextLimits | undefined;
  const headers = (): Record<string, string> => ({ [TOKEN_HEADER]: token, 'content-type': 'application/json' });

  const post = (path: string, body: unknown): Promise<Response | undefined> => fetch(`${opts.base}${path}`, { method: 'POST', headers: headers(), body: JSON.stringify(body) }).catch(() => undefined);

  const pushLeases = (): void => {
    if (token) void post(PATHS.leases, { leases });
  };

  // サーバーは切れると表の写しを捨てるので、つなぐたびに送り直す。
  const pushCommands = (): void => {
    if (token && apps) void post(PATHS.commands, { apps });
  };

  /** サーバーの答えをそのまま返し、失敗は理由つきで reject する。 */
  const json = async (method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<unknown> => {
    const res = await fetch(`${opts.base}${path}`, { method, headers: headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(timeoutMs) });
    const value = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(value.error ?? `${path} ${res.status}`);
    return value;
  };

  // OSC の受信口はサーバーが持つ。サーバーは切れると忘れるので、つなぐたびに送り直す。
  const pushOsc = (): void => {
    if (token) void post(PATHS.osc, osc);
  };

  // 上限はサーバーが会話を足すときに使う。サーバーは切れると忘れるので、つなぐたびに送り直す。
  const pushContextLimits = (): void => {
    if (token && contextLimits) void post(PATHS.contextLimits, contextLimits);
  };

  // つまみを動かす間は続けて届く。追い越して古い値が残らないよう、前の送信が終わってから最新を送る。
  let oscQueue: Promise<unknown> = Promise.resolve();
  const pushOscStates = (): void => {
    if (token) oscQueue = oscQueue.then(() => post(PATHS.oscStates, oscOut));
  };

  const status = (state: ServerStatus['state']): void => opts.onStatus({ base: opts.base, state });

  const handle = (data: string): void => {
    const call = JSON.parse(data) as HostCall;
    void opts
      .onCall(call)
      .catch((e: unknown): HostReply => ({ error: (e as Error).message }))
      .then((reply) => post(`${PATHS.reply}${call.id}`, reply));
  };

  // サーバーは起動し直すたびにトークンを作り直すので、つなぐたびに読み直す。
  const connect = async (): Promise<void> => {
    try {
      token = readFileSync(opts.tokenFile, 'utf8').trim();
    } catch {
      status('no-token');
      return void setTimeout(connect, RECONNECT_MS);
    }
    try {
      const res = await fetch(`${opts.base}${PATHS.events}`, { headers: headers() });
      if (!res.ok || !res.body) {
        status(res.status === 401 ? 'no-token' : 'unsupported');
        return void setTimeout(connect, RECONNECT_MS);
      }
      status('connected');
      pushLeases();
      pushCommands();
      pushOsc();
      pushOscStates();
      pushContextLimits();
      opts.onConnected();
      await readSse(res.body, handle);
    } catch {
      // 落ちたら下でつなぎ直す。
    }
    status('offline');
    setTimeout(connect, RECONNECT_MS);
  };

  void connect();
  return {
    setCommands: (rows: AppCommands[]): void => {
      apps = rows;
      pushCommands();
    },
    setOsc: (port: number, scope: 'local' | 'lan'): void => {
      osc = { port, scope };
      pushOsc();
    },
    /** 送り返す状態の全量と送り先。変わった分だけを送るのはサーバーがする。 */
    setOscStates: (next: Partial<typeof oscOut>): void => {
      oscOut = { ...oscOut, ...next };
      pushOscStates();
    },
    setContextLimits: (next: ContextLimits): void => {
      contextLimits = next;
      pushContextLimits();
    },
    setLeases: (rows: PaneLease[]): void => {
      leases = rows;
      pushLeases();
    },
    /** 会話の口。サーバーの答えをそのまま返し、失敗は理由つきで reject する。 */
    conversations: (method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = CONVERSATION_TIMEOUT_MS): Promise<unknown> => json(method, path, body, timeoutMs),
    /** 秘密と許可の全量を渡す。サーバーはメモリにだけ置く。届かなくても、つなぎ直しのときに onConnected で送り直す。 */
    pushAuth: async (state: AuthState): Promise<void> => void (token && (await post(AUTH_PATHS.state, state))),
    authFetch: (body: AuthFetchBody): Promise<BrokeredResponse> => json('POST', AUTH_PATHS.fetch, body, AUTH_TIMEOUT_MS) as Promise<BrokeredResponse>,
    sessions: async (): Promise<SessionLite[]> => {
      try {
        const res = await fetch(`${opts.base}${PATHS.sessions}`, { headers: headers(), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        return res.ok ? ((await res.json()) as LiveSession[]) : [];
      } catch {
        return [];
      }
    },
  };
};
