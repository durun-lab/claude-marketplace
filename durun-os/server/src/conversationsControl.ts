// 会話の書く経路。持つセッションを始め、発言を送る。claude を起動するのはここから driver を呼ぶときだけ。
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Driver, DriverEvent, IdentityFact, LaunchOptions, OwnedProcess } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import { sessionInfo } from '@durun-os/claude-link/transcript';
import type { Conversation, Delivery, PendingAnswer, Sender, SendMessage, StartOptions, SwitchAccountResult } from '@durun-os/sdk/sessions';
import { type Accounts, crossesGroup } from './accounts.ts';
import type { Bus } from './bus.ts';
import type { Hooks } from './hooks.ts';
import type { ConversationStore } from './conversationStore.ts';
import { createDeliveryQueue, toDelivery } from './deliveryQueue.ts';
import { type ConversationList, type History, type Live, toConversation, transcriptOf } from './conversationsRead.ts';

const TITLE_CHARS = 40;

type Running = Live & { proc: OwnedProcess; exited: Promise<void>; markExited: () => void };

/** 止まり終えるのを待つ上限。過ぎたら別のアカウントで続けるのを断る。 */
const STOP_WAIT_MS = 10_000;

type Deps = {
  store: ConversationStore;
  bus: Bus;
  driver: Driver;
  history: History;
  platform: PlatformEnv;
  accounts: Accounts;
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
/** 起動に使えないアカウント。 */
export class BadAccount extends Error {}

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
  let list: ConversationList | undefined;

  /** 覚えている身元と違う身元が届いた会話。人間が確かめるまで送信を止める。 */
  const mismatched = new Map<string, Omit<IdentityFact, 'kind'>>();

  /** 確認待ちのある会話か。確認待ちに自由文を流すと、答えとして使われてしまう。 */
  const isAwaitingAnswer = (id: string): boolean => (running.get(id)?.pending?.length ?? 0) > 0;
  const holdReason =
    deps.holdReason ??
    ((id: string) => {
      if (isAwaitingAnswer(id)) return '確認への答えを待っています';
      if (mismatched.has(id)) return 'アカウントの身元が覚えているものと違います';
      return deps.accounts.holdReason(deps.accounts.accountOf(id));
    });

  const changed = (id: string, live?: Partial<Live>): void => {
    const r = running.get(id);
    if (r && live) Object.assign(r, live);
    deps.store.touch(id, { updatedAt: now() });
    list?.publish(id);
  };

  const onEvent = (id: string, e: DriverEvent): void => {
    deps.hooks?.feed(id, e);
    if (e.kind === 'hook' || e.kind === 'compact' || e.kind === 'authFailed') return;
    if (e.kind === 'identity' || e.kind === 'rateLimit') return onAccountFact(id, e);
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
      changed(id, { state: 'idle', ...(e.error ? { reason: e.error } : {}) });
      void queue.verify(id).catch(() => undefined);
      return void refreshTitle(id);
    }
    running.get(id)?.markExited();
    running.delete(id);
    lastExit.set(id, e.error);
    changed(id);
    // サーバーを止めるときの exit は送信の失敗ではない。次の起動の突き合わせが拾う。
    if (!closing) void settleAfterExit(id, e.error ?? 'claude が起動しないまま終了しました');
  };

  /** 身元と上限は会話ではなくアカウントに覚える。上限が戻ったら、止めていた送信を流す。 */
  const onAccountFact = (id: string, e: Extract<DriverEvent, { kind: 'identity' | 'rateLimit' }>): void => {
    const account = deps.accounts.accountOf(id);
    if (e.kind === 'rateLimit') {
      deps.accounts.observeLimit(account, e);
      if (!holdReason(id)) flush(id);
      return changed(id);
    }
    const { kind: _kind, ...fact } = e;
    if (deps.accounts.observeIdentity(account, fact) !== 'mismatch') return;
    mismatched.set(id, fact);
    changed(id, { reason: 'アカウントの身元が覚えているものと違います' });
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

  /** 止まっていれば起動する。会話ログがあれば resume、無ければ表の id で新しく始める。 */
  const ensureRunning = (id: string): OwnedProcess => {
    const r = running.get(id);
    if (r) return r.proc;
    const row = deps.store.get(id);
    if (!row) throw new NotFound(id);
    const account = deps.accounts.launchEnv(deps.accounts.accountOf(id));
    // 選んだアカウントで起動できなければ失敗として返し、既定のアカウントで代わりに起動しない。
    if ('error' in account) throw new BadAccount(account.error);
    const resume = transcriptOf(deps.store, deps.platform, row) !== undefined;
    const proc = deps.driver.launch({ conversation: id, claudeSessionId: row.claudeSessionId, resume, cwd: row.cwd, account, ...launchExtrasOf(id) }, (e) => onEvent(id, e));
    deps.hooks?.begin(id);
    let markExited: () => void = () => undefined;
    const exited = new Promise<void>((r) => (markExited = r));
    running.set(id, { state: 'starting', proc, exited, markExited });
    lastExit.delete(id);
    return proc;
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

  const start = (opts: StartOptions): Conversation => {
    if (opts.account && !deps.accounts.get(opts.account)) throw new BadAccount('そのアカウントはありません');
    const id = newId();
    const at = now();
    const title = opts.prompt?.trim().slice(0, TITLE_CHARS) || basename(opts.cwd) || opts.cwd;
    const row = { id, claudeSessionId: newId(), cwd: opts.cwd, title, createdAt: at, updatedAt: at, labels: {} };
    // 起動の前に id を決めて表に書く。後から id を追わないため。
    deps.store.insert(row);
    deps.store.addSegment({ conversation: id, claudeSessionId: row.claudeSessionId, startedBy: 'start', startedAt: at });
    if (opts.account) deps.accounts.assign(id, opts.account, 'start');
    if (opts.model || opts.permissionMode) launchExtras.set(id, { model: opts.model, permissionMode: opts.permissionMode });
    list?.publish(id);
    if (opts.prompt?.trim()) send(id, { clientId: newId(), text: opts.prompt });
    return toConversation(deps.store.get(id) ?? row, liveOf(id), deps.accounts.accountOf(id));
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

  /** プロセスを止め、止まり終えるまで待つ。上限を過ぎたら false。 */
  const stopAndWait = async (r: Running): Promise<boolean> => {
    r.proc.close();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<false>((res) => (timer = setTimeout(() => res(false), STOP_WAIT_MS)));
    const done = await Promise.race([r.exited.then(() => true as const), late]);
    clearTimeout(timer);
    return done;
  };

  /**
   * 別のアカウントで続ける。人間の操作でだけ呼ばれる。止まり終えてから、次の送信で同じ id を新しいアカウントで resume する。
   * 同じアカウントを confirm 付きで渡すと、違っていた身元を人間が確かめたことにする。
   */
  const switchAccount = async (id: string, account: string, opts: { confirm?: boolean } = {}): Promise<SwitchAccountResult> => {
    if (!deps.store.get(id)) throw new NotFound(id);
    const to = deps.accounts.get(account);
    if (!to) return { ok: false, reason: 'そのアカウントはありません' };
    const currentId = deps.accounts.accountOf(id);
    const seen = mismatched.get(id);
    if (account === currentId) {
      if (!seen) return { ok: true };
      if (!opts.confirm) return { ok: false, reason: 'アカウントの身元が覚えているものと違います', confirm: 'identity' };
      deps.accounts.acceptIdentity(account, seen);
      mismatched.delete(id);
      changed(id, { reason: undefined });
      flush(id);
      return { ok: true };
    }
    const r = running.get(id);
    if (r && (r.state === 'working' || r.state === 'waiting')) return { ok: false, reason: 'ターンの終わりを待つか、中断してください' };
    const from = deps.accounts.get(currentId);
    if (from && crossesGroup(from, to) && !opts.confirm) return { ok: false, reason: `区分が変わります（${from.group ?? '区分なし'} → ${to.group ?? '区分なし'}）`, confirm: 'crossGroup' };
    const env = deps.accounts.launchEnv(account);
    if ('error' in env) return { ok: false, reason: env.error };
    // 動いたままのプロセスは前の組織の設定を持ち続けるので、必ず止めてから移す。
    if (r && !(await stopAndWait(r))) return { ok: false, reason: 'プロセスが止まり終えませんでした' };
    deps.accounts.assign(id, account, 'switch');
    mismatched.delete(id);
    lastExit.delete(id);
    deps.history.apply(id, { id: newId(), kind: 'account', at: now(), parts: [{ type: 'text', text: `アカウントを ${to.label} に替えました` }] });
    changed(id);
    flush(id);
    return { ok: true };
  };

  return {
    start,
    switchAccount,
    send,
    answer,
    interrupt,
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
