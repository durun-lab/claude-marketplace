// 会話の書く経路。持つセッションを始め、発言を送る。claude を起動するのはここから driver を呼ぶときだけ。
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Driver, DriverEvent, LaunchOptions, OwnedProcess } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import { sessionInfo } from '@durun-os/claude-link/transcript';
import type { Conversation, Delivery, Op, PendingAnswer, Sender, SendMessage, StartOptions } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import type { Hooks } from './hooks.ts';
import type { ConversationStore } from './conversationStore.ts';
import { createDeliveryQueue, toDelivery } from './deliveryQueue.ts';
import { clearItem, type ConversationList, factsOf, type History, type Live, pendingLeaf, toConversation, transcriptOf } from './conversationsRead.ts';

const TITLE_CHARS = 40;

/** resumedAt は、その場の rewind の戻った先から起動したときの行の uuid。 */
type Running = Live & { proc: OwnedProcess; resumedAt?: string };

type Deps = {
  store: ConversationStore;
  bus: Bus;
  driver: Driver;
  history: History;
  platform: PlatformEnv;
  /** フックの照合。無ければ数えない。 */
  hooks?: Hooks;
  now?: () => number;
  newId?: () => string;
  /** 自由文を流してはいけない理由。無ければ undefined。省くと、確認待ちの間は流さない。 */
  holdReason?: (id: string) => string | undefined;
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
/** 動いていない会話には割り込めない。 */
export class NotRunning extends Error {}
/** 今はできない操作。message は can の理由と同じく、画面がそのまま出せる文。 */
export class Refused extends Error {}

export const createConversationsControl = (deps: Deps) => {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const titleOf = deps.titleOf ?? defaultTitle;
  const running = new Map<string, Running>();
  const queue = createDeliveryQueue({ store: deps.store, bus: deps.bus, platform: deps.platform, now });
  let closing = false;
  /** 止まった会話の理由。プロセスが無いので running には残らない。 */
  /** 起動の口で渡された model と permissionMode。再起動（resume）でも同じ値で起こす。 */
  const launchExtras = new Map<string, Pick<StartOptions, 'model' | 'permissionMode'>>();
  const lastExit = new Map<string, string | undefined>();
  /** conversation_reset の理由。次に届く新しい id の init を、この理由で列に足す。 */
  const resets = new Map<string, string>();
  let list: ConversationList | undefined;

  /** 確認待ちのある会話か。確認待ちに自由文を流すと、答えとして使われてしまう。 */
  const isAwaitingAnswer = (id: string): boolean => (running.get(id)?.pending?.length ?? 0) > 0;
  const holdReason = deps.holdReason ?? ((id: string) => (isAwaitingAnswer(id) ? '確認への答えを待っています' : undefined));

  const changed = (id: string, live?: Partial<Live>): void => {
    const r = running.get(id);
    if (r && live) Object.assign(r, live);
    deps.store.touch(id, { updatedAt: now() });
    list?.publish(id);
  };

  /** id が替わったら、同じ会話の id の列に足し、履歴に区切りを入れる。替わっていなければ何もしない（compact と resume）。 */
  const followSession = (id: string, claudeSessionId: string): void => {
    const row = deps.store.get(id);
    if (!row || row.claudeSessionId === claudeSessionId) return;
    const by = resets.get(id) ?? 'init';
    resets.delete(id);
    const seg = { conversation: id, claudeSessionId, startedBy: by, startedAt: now() };
    deps.store.nextSegment(id, seg, by);
    deps.store.clearRewind(id);
    deps.history.apply(id, clearItem(seg));
  };

  const onEvent = (id: string, e: DriverEvent): void => {
    deps.hooks?.feed(id, e);
    if (e.kind === 'hook' || e.kind === 'compact') return;
    if (e.kind === 'item') return deps.history.apply(id, e.item);
    if (e.kind === 'reset') return void resets.set(id, e.trigger ?? 'reset');
    if (e.kind === 'init') {
      followSession(id, e.claudeSessionId);
      // 流し込む入力では、init は最初の発言を受け取った後に届く。ターンの途中なので、起動中のときだけ入力待ちにする。
      return changed(id, running.get(id)?.state === 'starting' ? { state: 'idle' } : {});
    }
    if (e.kind === 'ask') {
      const r = running.get(id);
      if (!r || r.pending?.some((p) => p.id === e.pending.id)) return;
      return changed(id, { state: 'waiting', pending: [...(r.pending ?? []), e.pending] });
    }
    if (e.kind === 'askEnd') {
      const r = running.get(id);
      if (!r) return;
      const pending = (r.pending ?? []).filter((p) => p.id !== e.id);
      changed(id, { pending, ...(pending.length === 0 && r.state === 'waiting' ? { state: 'working' as const } : {}) });
      // 確認が済んだら、待たせていた送信を流す。
      return pending.length === 0 ? flush(id) : undefined;
    }
    if (e.kind === 'accepted') {
      const d = queue.find(id, e.uuid);
      if (d && (d.state === 'writing' || d.state === 'queued')) queue.set(d, 'accepted');
      return void queue.verify(id).catch(() => undefined);
    }
    if (e.kind === 'result') {
      // 戻った先からの続きが会話ログに書かれたので、次からは今の葉で読めばよい。
      if (running.get(id)?.resumedAt) deps.store.clearRewind(id);
      changed(id, { state: 'idle', ...(e.error ? { reason: e.error } : {}) });
      void queue.verify(id).catch(() => undefined);
      return void refreshTitle(id);
    }
    running.delete(id);
    lastExit.set(id, e.error);
    changed(id);
    // サーバーを止めるときの exit は送信の失敗ではない。次の起動の突き合わせが拾う。
    if (!closing) void settleAfterExit(id, e.error ?? 'claude が起動しないまま終了しました');
  };

  /** 会話ログに載ったものは recorded にしてから、まだ流している最中だったものを failed にする。 */
  const settleAfterExit = async (id: string, reason: string): Promise<void> => {
    await queue.verify(id).catch(() => undefined);
    if (!closing) queue.failWriting(id, reason);
  };

  const refreshTitle = async (id: string): Promise<void> => {
    const row = deps.store.get(id);
    const title = row && (await titleOf(row.claudeSessionId));
    if (!row || !title || title === row.title) return;
    deps.store.touch(id, { title, updatedAt: now() });
    list?.publish(id);
  };

  const launchExtrasOf = (id: string): Pick<LaunchOptions, 'model' | 'permissionMode'> => {
    const x = launchExtras.get(id);
    return { ...(x?.model ? { model: x.model } : {}), ...(x?.permissionMode ? { permissionMode: x.permissionMode as LaunchOptions['permissionMode'] } : {}) };
  };

  /** 止まっていれば起動する。会話ログがあれば resume、無ければ表の id で新しく始める。その場の rewind の後なら、戻った先から続ける。 */
  const ensureRunning = (id: string): OwnedProcess => {
    const r = running.get(id);
    if (r) return r.proc;
    const row = deps.store.get(id);
    if (!row) throw new NotFound(id);
    const resume = transcriptOf(deps.store, deps.platform, row) !== undefined;
    const resumeAt = resume ? pendingLeaf(deps.store, row) : undefined;
    let proc: OwnedProcess | undefined;
    // 止めたプロセスの事実は捨てる。止めた直後に起こし直した新しいプロセスの状態を、古い exit で消さないため。
    const on = (e: DriverEvent): void => {
      if (proc && running.get(id)?.proc !== proc) return;
      onEvent(id, e);
    };
    proc = deps.driver.launch({ conversation: id, claudeSessionId: row.claudeSessionId, resume, cwd: row.cwd, ...launchExtrasOf(id), ...(resumeAt ? { resumeAt } : {}) }, on);
    deps.hooks?.begin(id);
    running.set(id, { state: 'starting', proc, ...(resumeAt ? { resumedAt: resumeAt } : {}) });
    lastExit.delete(id);
    return proc;
  };

  /** プロセスを止める。表から先に外すので、止まり終えるのを待たずに次の起動ができる。 */
  const stopProcess = (id: string): boolean => {
    const r = running.get(id);
    if (!r) return false;
    running.delete(id);
    r.proc.close();
    changed(id);
    return true;
  };

  /** 列の先頭から流す。答え待ちなら held のまま待たせ、止まっていれば起こす。起動に失敗したら failed にして本文は表に残す。 */
  const flush = (id: string): void => {
    const hold = holdReason(id);
    for (const row of queue.unsent(id)) {
      if (hold) {
        queue.set(row, 'held', hold);
        continue;
      }
      try {
        queue.set(row, 'writing');
        ensureRunning(id).send({ uuid: row.uuid, text: row.text });
      } catch (e) {
        queue.set(row, 'failed', e instanceof Error ? e.message : String(e));
        continue;
      }
      changed(id, { state: 'working' });
    }
  };

  const send = (id: string, msg: SendMessage, sender: Sender = { kind: 'human' }): Delivery => {
    if (!deps.store.get(id)) throw new NotFound(id);
    const { row, fresh } = queue.enqueue(id, msg.clientId, newId(), msg.text, sender);
    if (!fresh) return toDelivery(row);
    deps.history.apply(id, { id: row.uuid, kind: 'user', at: now(), sender, parts: [{ type: 'text', text: msg.text }] });
    flush(id);
    return { ...toDelivery(row), ...(row.state === 'failed' ? {} : { state: 'queued' as const }) };
  };

  /** 起動のたびに、終わっていない送信を会話ログと照らす。あれば recorded、無ければ列に戻して同じ uuid で流し直す。 */
  const reconcile = async (): Promise<void> => {
    const open = queue.open();
    for (const d of open) {
      if (d.state !== 'writing' && d.state !== 'accepted') continue;
      if (await queue.inTranscript(d.conversation, d.uuid)) queue.set(d, 'recorded');
      else queue.set(d, 'queued');
    }
    for (const id of new Set(open.map((d) => d.conversation))) flush(id);
  };

  /** 会話の表に 1 行と、最初の id を書く。起動はしない。extrasFrom を渡すと、その会話の model と permissionMode を写す。 */
  const insert = (c: { claudeSessionId: string; cwd: string; title: string; labels: Record<string, string>; startedBy: string; extrasFrom?: string }): string => {
    const id = newId();
    const at = now();
    deps.store.insert({ id, claudeSessionId: c.claudeSessionId, cwd: c.cwd, title: c.title, createdAt: at, updatedAt: at, labels: c.labels });
    deps.store.addSegment({ conversation: id, claudeSessionId: c.claudeSessionId, startedBy: c.startedBy, startedAt: at });
    const extras = c.extrasFrom && launchExtras.get(c.extrasFrom);
    if (extras) launchExtras.set(id, extras);
    return id;
  };

  const conversation = (id: string): Conversation => {
    const row = deps.store.get(id);
    if (!row) throw new NotFound(id);
    return toConversation(row, liveOf(id), factsOf(deps.store, deps.platform, row));
  };

  const start = (opts: StartOptions): Conversation => {
    const title = opts.prompt?.trim().slice(0, TITLE_CHARS) || basename(opts.cwd) || opts.cwd;
    // 起動の前に id を決めて表に書く。後から id を追わないため。
    const id = insert({ claudeSessionId: newId(), cwd: opts.cwd, title, labels: {}, startedBy: 'start' });
    if (opts.model || opts.permissionMode) launchExtras.set(id, { model: opts.model, permissionMode: opts.permissionMode });
    list?.publish(id);
    if (opts.prompt?.trim()) send(id, { clientId: newId(), text: opts.prompt });
    return conversation(id);
  };

  /** できない操作なら、can の理由で断る。 */
  const requireCan = (id: string, op: Op): void => {
    const can = conversation(id).can[op];
    if (can !== true) throw new Refused(can.no);
  };

  /** スラッシュコマンドは、発言の先頭に /名前 を書いて送信の列に載せる。確認待ちの間は held で待つのも発言と同じ。 */
  const command = (id: string, name: string, args?: string, sender: Sender = { kind: 'human' }): Delivery => {
    requireCan(id, 'command');
    const text = `/${name.replace(/^\//, '')}${args?.trim() ? ` ${args.trim()}` : ''}`;
    return send(id, { clientId: newId(), text }, sender);
  };

  const resume = (id: string): void => {
    requireCan(id, 'resume');
    ensureRunning(id);
    changed(id);
  };

  const stateOf = (id: string): Live | undefined => {
    const r = running.get(id);
    if (r) return { state: r.state, ...(r.reason ? { reason: r.reason } : {}), ...(r.pending?.length ? { pending: r.pending } : {}) };
    const error = lastExit.get(id);
    return error ? { state: 'failed', reason: error } : undefined;
  };

  const liveOf = (id: string): Live | undefined => {
    const live = stateOf(id);
    const hooks = deps.hooks?.health(id);
    return hooks && hooks.state !== 'off' ? { state: 'stopped', ...live, hooks } : live;
  };

  /** 人間の答えを渡す。askEnd が届いて待ちが消える。 */
  const answer = (id: string, pendingId: string, a: PendingAnswer): void => {
    const r = running.get(id);
    if (!r?.pending?.some((p) => p.id === pendingId) || !r.proc.answer(pendingId, a)) throw new NoPending(pendingId);
  };

  /** ターンを止める。動いている（working か waiting）ときだけ。 */
  const interrupt = async (id: string): Promise<void> => {
    const r = running.get(id);
    if (!r || (r.state !== 'working' && r.state !== 'waiting')) throw new NotRunning(id);
    await r.proc.interrupt();
  };

  return {
    start,
    send,
    answer,
    interrupt,
    command,
    resume,
    /** 止める。動いていなければ何もしない。 */
    stop: (id: string): void => {
      if (!deps.store.get(id)) throw new NotFound(id);
      stopProcess(id);
    },
    insert,
    conversation,
    requireCan,
    ensureRunning,
    stopProcess,
    isRunning: (id: string): boolean => running.has(id),
    /** 一覧に変わったことを流す。 */
    publish: (id: string): void => list?.publish(id),
    isAwaitingAnswer,
    reconcile,
    /** 答え待ちが済んだときなど、止めていた送信を流し直す。 */
    flush,
    ensureDeliveries: queue.ensureResource,
    liveOf,
    /** 一覧の資源は動いている状態を読むので、互いに参照する。一覧は後から結ぶ。 */
    bindList: (l: ConversationList): void => {
      list = l;
      deps.hooks?.bindChange((id) => l.publish(id));
    },
    /** サーバーを止めるとき。プロセスは止め、次の送信で resume する。 */
    closeAll: (): void => {
      closing = true;
      for (const r of running.values()) r.proc.close();
      deps.hooks?.close();
    },
  };
};

export type ConversationsControl = ReturnType<typeof createConversationsControl>;
