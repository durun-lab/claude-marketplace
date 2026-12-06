// 会話の書く経路。持つセッションを始め、発言を送る。claude を起動するのはここから driver を呼ぶときだけ。
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Driver, DriverEvent, OwnedProcess } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import { sessionInfo } from '@durun-os/claude-link/transcript';
import type { Conversation, Delivery, PendingAnswer, SendMessage, StartOptions } from '@durun-os/sdk/sessions';
import type { ConversationStore } from './conversationStore.ts';
import { type ConversationList, type History, type Live, toConversation, transcriptOf } from './conversationsRead.ts';

const TITLE_CHARS = 40;

type Running = Live & { proc: OwnedProcess };

type Deps = {
  store: ConversationStore;
  driver: Driver;
  history: History;
  platform: PlatformEnv;
  now?: () => number;
  newId?: () => string;
  /** 題名を会話ログから読み直す。テストは差し替える。 */
  titleOf?: (claudeSessionId: string) => Promise<string | undefined>;
};

const defaultTitle = async (claudeSessionId: string): Promise<string | undefined> => {
  const info = await sessionInfo(claudeSessionId).catch(() => undefined);
  return info?.customTitle ?? info?.summary;
};

export class NotFound extends Error {}
/** 答える相手の待ちが無い（もう答えた、またはプロセスが止まった）。 */
export class NoPending extends Error {}

export const createConversationsControl = (deps: Deps) => {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const titleOf = deps.titleOf ?? defaultTitle;
  const running = new Map<string, Running>();
  const deliveries = new Map<string, Delivery>();
  /** 止まった会話の理由。プロセスが無いので running には残らない。 */
  const lastExit = new Map<string, string | undefined>();
  let list: ConversationList | undefined;

  const changed = (id: string, live?: Partial<Live>): void => {
    const r = running.get(id);
    if (r && live) Object.assign(r, live);
    deps.store.touch(id, { updatedAt: now() });
    list?.publish(id);
  };

  const onEvent = (id: string, e: DriverEvent): void => {
    if (e.kind === 'item') return deps.history.apply(id, e.item);
    // 流し込む入力では、init は最初の発言を受け取った後に届く。ターンの途中なので、起動中のときだけ入力待ちにする。
    if (e.kind === 'init') return changed(id, running.get(id)?.state === 'starting' ? { state: 'idle' } : undefined);
    if (e.kind === 'ask') {
      const r = running.get(id);
      if (!r || r.pending?.some((p) => p.id === e.pending.id)) return;
      return changed(id, { state: 'waiting', pending: [...(r.pending ?? []), e.pending] });
    }
    if (e.kind === 'askEnd') {
      const r = running.get(id);
      if (!r) return;
      const pending = (r.pending ?? []).filter((p) => p.id !== e.id);
      return changed(id, { pending, ...(pending.length === 0 && r.state === 'waiting' ? { state: 'working' as const } : {}) });
    }
    if (e.kind === 'accepted') {
      for (const d of deliveries.values()) if (d.item === e.uuid && d.state !== 'recorded') d.state = 'accepted';
      return;
    }
    if (e.kind === 'result') {
      changed(id, { state: 'idle', ...(e.error ? { reason: e.error } : {}) });
      return void refreshTitle(id);
    }
    running.delete(id);
    lastExit.set(id, e.error);
    changed(id);
  };

  const refreshTitle = async (id: string): Promise<void> => {
    const row = deps.store.get(id);
    const title = row && (await titleOf(row.claudeSessionId));
    if (!row || !title || title === row.title) return;
    deps.store.touch(id, { title, updatedAt: now() });
    list?.publish(id);
  };

  /** 止まっていれば起動する。会話ログがあれば resume、無ければ表の id で新しく始める。 */
  const ensureRunning = (id: string): OwnedProcess => {
    const r = running.get(id);
    if (r) return r.proc;
    const row = deps.store.get(id);
    if (!row) throw new NotFound(id);
    const resume = transcriptOf(deps.store, deps.platform, row) !== undefined;
    const proc = deps.driver.launch({ conversation: id, claudeSessionId: row.claudeSessionId, resume, cwd: row.cwd }, (e) => onEvent(id, e));
    running.set(id, { state: 'starting', proc });
    lastExit.delete(id);
    return proc;
  };

  const send = (id: string, msg: SendMessage): Delivery => {
    const known = deliveries.get(msg.clientId);
    if (known) return known;
    if (!deps.store.get(id)) throw new NotFound(id);
    const uuid = newId();
    deps.history.apply(id, { id: uuid, kind: 'user', at: now(), sender: { kind: 'human' }, parts: [{ type: 'text', text: msg.text }] });
    const delivery: Delivery = { clientId: msg.clientId, state: 'queued', item: uuid };
    deliveries.set(msg.clientId, delivery);
    ensureRunning(id).send({ uuid, text: msg.text });
    changed(id, { state: 'working' });
    return { ...delivery };
  };

  const start = (opts: StartOptions): Conversation => {
    const id = newId();
    const at = now();
    const title = opts.prompt?.trim().slice(0, TITLE_CHARS) || basename(opts.cwd) || opts.cwd;
    const row = { id, claudeSessionId: newId(), cwd: opts.cwd, title, createdAt: at, updatedAt: at, labels: {} };
    // 起動の前に id を決めて表に書く。後から id を追わないため。
    deps.store.insert(row);
    deps.store.addSegment({ conversation: id, claudeSessionId: row.claudeSessionId, startedBy: 'start', startedAt: at });
    list?.publish(id);
    if (opts.prompt?.trim()) send(id, { clientId: newId(), text: opts.prompt });
    return toConversation(deps.store.get(id) ?? row, liveOf(id));
  };

  const liveOf = (id: string): Live | undefined => {
    const r = running.get(id);
    if (r) return { state: r.state, ...(r.reason ? { reason: r.reason } : {}), ...(r.pending?.length ? { pending: r.pending } : {}) };
    const error = lastExit.get(id);
    return error ? { state: 'failed', reason: error } : undefined;
  };

  /** 人間の答えを渡す。askEnd が届いて待ちが消える。 */
  const answer = (id: string, pendingId: string, a: PendingAnswer): void => {
    const r = running.get(id);
    if (!r?.pending?.some((p) => p.id === pendingId) || !r.proc.answer(pendingId, a)) throw new NoPending(pendingId);
  };

  return {
    start,
    send,
    answer,
    /** 確認待ちのある会話か。送信を held にする側が問う。 */
    isAwaitingAnswer: (id: string): boolean => (running.get(id)?.pending?.length ?? 0) > 0,
    liveOf,
    /** 一覧の資源は動いている状態を読むので、互いに参照する。一覧は後から結ぶ。 */
    bindList: (l: ConversationList): void => void (list = l),
    /** サーバーを止めるとき。プロセスは止め、次の送信で resume する。 */
    closeAll: (): void => {
      for (const r of running.values()) r.proc.close();
    },
  };
};

export type ConversationsControl = ReturnType<typeof createConversationsControl>;
