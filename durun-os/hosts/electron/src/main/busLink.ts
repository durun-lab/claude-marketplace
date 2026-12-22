// サーバーのバスとの道。SSE でイベントと差分を受けて画面へ中継し、宣言・発行・全量の読みを HTTP で渡す。
// 再接続のときは、画面へ渡した最後の版を ?since= に載せて、続きを受け取る。
import { readFileSync } from 'node:fs';
import { BUS_PATHS, type BusMessage, type BusSince, type ResourceSnapshot, TOKEN_HEADER } from '@durun-os/server/protocol';
import type { BusDecl } from '@durun-os/system/types';
import { readSse } from './sse.ts';

const RECONNECT_MS = 3000;
const FETCH_TIMEOUT_MS = 3000;

type Options = { base: string; tokenFile: string; onMessage: (m: BusMessage) => void };

export const linkBus = (opts: Options) => {
  let token = '';
  let apps: BusDecl[] = [];
  const since: BusSince = { epoch: '', revs: {} };
  const headers = (): Record<string, string> => ({ [TOKEN_HEADER]: token, 'content-type': 'application/json' });

  /** まだ画面から届いていなければ undefined。サーバーはそれまで全部のアプリへ配る。 */
  let awake: string[] | undefined;
  const postApps = (): void => {
    if (token) void fetch(`${opts.base}${BUS_PATHS.apps}`, { method: 'POST', headers: headers(), body: JSON.stringify({ apps }) }).catch(() => undefined);
  };
  const postAwake = (): void => {
    if (token && awake) void fetch(`${opts.base}${BUS_PATHS.awake}`, { method: 'POST', headers: headers(), body: JSON.stringify({ apps: awake }) }).catch(() => undefined);
  };

  // 画面へ渡した版を覚える。epoch が変わったら、前の版は意味を失う。
  const remember = (m: BusMessage): void => {
    if (m.kind === 'hello') {
      if (m.epoch !== since.epoch) since.revs = {};
      since.epoch = m.epoch;
    } else if (m.kind === 'delta') since.revs[m.resource] = m.to;
    else if (m.kind === 'reset') since.revs[m.resource] = m.rev;
  };

  const connect = async (): Promise<void> => {
    try {
      token = readFileSync(opts.tokenFile, 'utf8').trim();
      const q = since.epoch ? `?since=${encodeURIComponent(JSON.stringify(since))}` : '';
      const res = await fetch(`${opts.base}${BUS_PATHS.stream}${q}`, { headers: headers() });
      if (res.ok && res.body) {
        // サーバーは宣言を覚えているが、起き直すと消える。つなぐたびに送り直す。
        postApps();
        postAwake();
        await readSse(res.body, (data) => {
          const m = JSON.parse(data) as BusMessage;
          remember(m);
          opts.onMessage(m);
        });
      }
    } catch {
      // 落ちたら下でつなぎ直す。
    }
    setTimeout(connect, RECONNECT_MS);
  };

  void connect();
  return {
    declare: (list: BusDecl[]): void => {
      apps = list;
      postApps();
    },
    awake: (list: string[]): void => {
      awake = list;
      postAwake();
    },
    emit: async (app: string, name: string, resource?: string): Promise<void> => {
      const res = await fetch(`${opts.base}${BUS_PATHS.emit}`, { method: 'POST', headers: headers(), body: JSON.stringify({ app, name, resource }), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `emit ${res.status}`);
    },
    read: async (resource: string): Promise<ResourceSnapshot | undefined> => {
      try {
        const res = await fetch(`${opts.base}${BUS_PATHS.resource}${encodeURIComponent(resource)}`, { headers: headers(), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) return undefined;
        const snap = (await res.json()) as ResourceSnapshot;
        // 前からの受け手はまだ古い版にいるかもしれないので、覚えた版は上げない。余分に届く差分は、受け手ごとの版が読み捨てる。
        since.revs[resource] ??= snap.rev;
        return snap;
      } catch {
        return undefined;
      }
    },
  };
};
