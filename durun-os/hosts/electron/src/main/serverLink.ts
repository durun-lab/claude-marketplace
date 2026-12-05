// サーバーとの道。起動ごとのトークンをファイルから読み、SSE でエージェントの呼び出しを受け、HTTP で答える。
import { readFileSync } from 'node:fs';
import type { SessionLite } from '@durun-os/sdk';
import { type LiveSession, type PaneCall, type PaneLease, type PaneReply, PATHS, TOKEN_HEADER } from '@durun-os/server/protocol';
import type { ServerStatus } from '@durun-os/system/types';

const RECONNECT_MS = 3000;
const FETCH_TIMEOUT_MS = 3000;

type Options = {
  base: string;
  tokenFile: string;
  onCall: (call: PaneCall) => Promise<PaneReply>;
  onStatus: (s: ServerStatus) => void;
};

export const linkServer = (opts: Options) => {
  let token = '';
  let leases: PaneLease[] = [];
  const headers = (): Record<string, string> => ({ [TOKEN_HEADER]: token, 'content-type': 'application/json' });

  const post = (path: string, body: unknown): Promise<Response | undefined> => fetch(`${opts.base}${path}`, { method: 'POST', headers: headers(), body: JSON.stringify(body) }).catch(() => undefined);

  const pushLeases = (): void => {
    if (token) void post(PATHS.leases, { leases });
  };

  const status = (state: ServerStatus['state']): void => opts.onStatus({ base: opts.base, state });

  const handle = (block: string): void => {
    const data = block
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => l.slice(6))
      .join('\n');
    if (!data) return;
    const call = JSON.parse(data) as PaneCall;
    void opts.onCall(call).then((reply) => post(`${PATHS.reply}${call.id}`, reply));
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
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk as Uint8Array, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          handle(buf.slice(0, i));
          buf = buf.slice(i + 2);
        }
      }
    } catch {
      // 落ちたら下でつなぎ直す。
    }
    status('offline');
    setTimeout(connect, RECONNECT_MS);
  };

  void connect();
  return {
    setLeases: (rows: PaneLease[]): void => {
      leases = rows;
      pushLeases();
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
