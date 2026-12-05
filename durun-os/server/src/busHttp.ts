// バスの HTTP の口。画面への経路は、ホストの道と同じ SSE と POST にそろえる。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type Bus, OS_SOURCE } from './bus.ts';
import { type AppEvents, BUS_PATHS, type BusSince, type LiveSession } from './protocol.ts';
import { diffSessions } from './sessions.ts';

const KEEPALIVE_MS = 15_000;
const SESSIONS_POLL_MS = 2000;
export const SESSIONS_RESOURCE = 'sessions';
export const SESSION_CHANGED = 'session.changed';

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** 宣言の本文を読む。形の合わない行は捨てる。 */
export const parseDeclarations = (body: unknown): AppEvents[] => {
  const list = (body as { apps?: unknown })?.apps;
  if (!Array.isArray(list)) return [];
  return list.flatMap((a: { id?: unknown; emits?: unknown; subscribes?: unknown }) => (typeof a?.id === 'string' ? [{ id: a.id, emits: strings(a.emits), subscribes: strings(a.subscribes) }] : []));
};

/** 起きている葉を持つアプリの一覧を受け、そこにだけイベントを配る。休んだアプリは戻ったときに resources.read で読み直す。 */
export const setAwake = (bus: Bus, body: unknown): void => {
  const awake = new Set(strings((body as { apps?: unknown })?.apps));
  bus.setDeliverable((id) => awake.has(id));
};

/** ?since= の JSON。読めなければ、続きを求めない接続として扱う。 */
export const parseSince = (raw: string | null): BusSince | undefined => {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { epoch?: unknown; revs?: unknown };
    if (typeof v.epoch !== 'string' || typeof v.revs !== 'object' || v.revs === null) return undefined;
    const revs = Object.fromEntries(Object.entries(v.revs).filter((e): e is [string, number] => Number.isInteger(e[1])));
    return { epoch: v.epoch, revs };
  } catch {
    return undefined;
  }
};

export const streamBus = (bus: Bus, req: IncomingMessage, res: ServerResponse, since: BusSince | undefined): void => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const disconnect = bus.connect((m) => res.write(`data: ${JSON.stringify(m)}\n\n`), since);
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), KEEPALIVE_MS);
  req.on('close', () => {
    clearInterval(keepalive);
    disconnect();
  });
};

/** イベントを出す。成否と理由を HTTP の状態にする。 */
export const emitFromBody = (bus: Bus, body: unknown): { status: number; error?: string } => {
  const b = body as { app?: unknown; name?: unknown; resource?: unknown };
  // OS の送り手は画面から名乗れない。サーバー内のコードだけが使う。
  if (typeof b?.app !== 'string' || b.app === OS_SOURCE || typeof b.name !== 'string') return { status: 400, error: 'app と name が要ります' };
  const r = bus.emit(b.app, b.name, typeof b.resource === 'string' ? b.resource : undefined);
  return r.ok ? { status: 204 } : { status: r.status, error: r.error };
};

/** sessions 資源を登録し、変わったら差分とイベントを流す。 */
export const watchSessions = (bus: Bus, read: () => LiveSession[]): NodeJS.Timeout => {
  let last = read();
  bus.defineResource(SESSIONS_RESOURCE, () => last);
  const timer = setInterval(() => {
    const next = read();
    const patch = diffSessions(last, next);
    last = next;
    if (!patch) return;
    bus.publish(SESSIONS_RESOURCE, patch);
    bus.emit(OS_SOURCE, SESSION_CHANGED, SESSIONS_RESOURCE);
  }, SESSIONS_POLL_MS);
  timer.unref();
  return timer;
};

export const resourceName = (path: string): string => decodeURIComponent(path.slice(BUS_PATHS.resource.length));
