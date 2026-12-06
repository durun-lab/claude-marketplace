// サーバーとの道。起動ごとのトークンをファイルから読み、SSE でエージェントの呼び出し（ペイン、アプリのコマンド、OS の問い）を受け、HTTP で答える。
import { readFileSync } from 'node:fs';
import type { SessionLite } from '@durun-os/sdk';
import { type AppCommands, type HostCall, type HostReply, type LiveSession, type PaneLease, PATHS, TOKEN_HEADER } from '@durun-os/server/protocol';
import type { ServerStatus } from '@durun-os/system/types';
import { readSse } from './sse.ts';

const RECONNECT_MS = 3000;
const FETCH_TIMEOUT_MS = 3000;
/** 会話ログが大きいと履歴の読みに時間がかかるので、ほかの問いより長く待つ。 */
const CONVERSATION_TIMEOUT_MS = 15_000;

type Options = {
  base: string;
  tokenFile: string;
  onCall: (call: HostCall) => Promise<HostReply>;
  onStatus: (s: ServerStatus) => void;
};

export const linkServer = (opts: Options) => {
  let token = '';
  let leases: PaneLease[] = [];
  let apps: AppCommands[] | undefined;
  let osc: { port: number; scope: 'local' | 'lan' } = { port: 0, scope: 'local' };
  const headers = (): Record<string, string> => ({ [TOKEN_HEADER]: token, 'content-type': 'application/json' });

  const post = (path: string, body: unknown): Promise<Response | undefined> => fetch(`${opts.base}${path}`, { method: 'POST', headers: headers(), body: JSON.stringify(body) }).catch(() => undefined);

  const pushLeases = (): void => {
    if (token) void post(PATHS.leases, { leases });
  };

  // サーバーは切れると表の写しを捨てるので、つなぐたびに送り直す。
  const pushCommands = (): void => {
    if (token && apps) void post(PATHS.commands, { apps });
  };

  // OSC の受信口はサーバーが持つ。サーバーは切れると忘れるので、つなぐたびに送り直す。
  const pushOsc = (): void => {
    if (token) void post(PATHS.osc, osc);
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
    setLeases: (rows: PaneLease[]): void => {
      leases = rows;
      pushLeases();
    },
    /** 会話の口。サーバーの答えをそのまま返し、失敗は理由つきで reject する。 */
    conversations: async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> => {
      const res = await fetch(`${opts.base}${path}`, { method, headers: headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(CONVERSATION_TIMEOUT_MS) });
      const value = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(value.error ?? `${path} ${res.status}`);
      return value;
    },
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
