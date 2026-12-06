// ホスト（Electron のメイン）との道。ホストは SSE でつなぎ、サーバーが送った呼び出しに reply の POST で答える。
// ペイン、アプリのコマンド、OS の問いは、どれもこの 1 本の道で中継する。
import crypto from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { HostCall, HostReply } from './protocol.ts';

const CALL_TIMEOUT_MS = 30_000;
const KEEPALIVE_MS = 15_000;

let host: ServerResponse | undefined;
const pending = new Map<string, { resolve: (r: HostReply) => void; timer: NodeJS.Timeout }>();
const closeFns: (() => void)[] = [];

const settle = (id: string, reply: HostReply): boolean => {
  const p = pending.get(id);
  if (!p) return false;
  clearTimeout(p.timer);
  pending.delete(id);
  p.resolve(reply);
  return true;
};

export const hostConnected = (): boolean => host !== undefined;

/** ホストが切れたときに、ホストから受け取った写し（貸し出し、コマンドの表）を捨てる。 */
export const onHostClosed = (fn: () => void): void => void closeFns.push(fn);

/** ホストからの接続。ホストは 1 つなので、つなぎ直したら前の接続を捨てる。 */
export const streamHost = (res: ServerResponse): void => {
  host?.end();
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  // 本文を書くまで応答の頭が送られず、ホストはつながったと分からない。
  res.write(': connected\n\n');
  host = res;
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), KEEPALIVE_MS);
  res.on('close', () => {
    clearInterval(keepalive);
    if (host !== res) return;
    host = undefined;
    for (const fn of closeFns) fn();
    for (const id of [...pending.keys()]) settle(id, { error: 'ネイティブ版のウィンドウが閉じました。' });
  });
};

export const answerCall = (id: string, body: unknown): boolean => {
  const b = body as HostReply;
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  return settle(id, { text: str(b?.text), image: str(b?.image), error: str(b?.error) });
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** ホストへ呼び出しを送り、答えを待つ。ホストがいなければすぐ断る。 */
export const callHost = (call: DistributiveOmit<HostCall, 'id'>): Promise<HostReply> => {
  const res = host;
  if (!res) return Promise.resolve({ error: 'ネイティブ版が動いていません。' });
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => settle(id, { error: `ネイティブ版が ${CALL_TIMEOUT_MS / 1000} 秒以内に答えませんでした。` }), CALL_TIMEOUT_MS);
    pending.set(id, { resolve, timer });
    res.write(`data: ${JSON.stringify({ ...call, id })}\n\n`);
  });
};
