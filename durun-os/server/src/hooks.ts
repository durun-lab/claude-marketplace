// フックの 3 つの口のまとめと、来るはずの数との照合。状態の根拠はストリームと会話ログで、フックは早く知る手がかりにとどめる。
import type { DriverEvent } from '@durun-os/claude-link/driver';
import type { ConversationId, HookCount, HookEvent, HookHealth } from '@durun-os/sdk/sessions';

/** 来るはずのフックが、これだけ待っても届かなければ欠落とする。 */
const DEFAULT_GRACE_MS = 5000;
const MAX_ERROR_CHARS = 200;
const ALL = '*';

type Tracker = {
  counts: Map<string, HookCount>;
  /** 来るはずで、まだ届いていないフックの時刻。種類ごとに古い順。 */
  waiting: Map<string, number[]>;
  /** ストリームの事実より先に届いたフックの数。後から来る事実と相殺する。 */
  early: Map<string, number>;
  /** この起動で最後に見た init の id。同じ id の init は起動に数えない。 */
  initId?: string;
  /** 一度だけ数える対象（発言、ツールの呼び出しと結果）の目印。 */
  seen: Set<string>;
};

type Deps = { now?: () => number; graceMs?: number; setTimer?: (fn: () => void, ms: number) => { unref?: () => void } & object; clearTimer?: (t: object) => void };

export const createHooks = (deps: Deps = {}) => {
  const now = deps.now ?? Date.now;
  const graceMs = deps.graceMs ?? DEFAULT_GRACE_MS;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  const trackers = new Map<ConversationId, Tracker>();
  const lastState = new Map<ConversationId, string>();
  const timers = new Set<object>();
  const listeners = new Map<string, ((e: HookEvent) => void)[]>();
  let onChange: ((id: ConversationId) => void) | undefined;

  const countOf = (t: Tracker, name: string): HookCount => {
    let c = t.counts.get(name);
    if (!c) t.counts.set(name, (c = { expected: 0, received: 0, failed: 0 }));
    return c;
  };

  const overdue = (t: Tracker): number => {
    let n = 0;
    for (const q of t.waiting.values()) for (const at of q) if (at + graceMs <= now()) n++;
    return n;
  };

  /** 全部届いていれば ok、一部の欠けか失敗で degraded、期限を過ぎても 1 つも届かなければ silent。 */
  const health = (id: ConversationId): HookHealth => {
    const t = trackers.get(id);
    if (!t) return { state: 'off', byEvent: {} };
    const byEvent = Object.fromEntries([...t.counts].map(([k, v]) => [k, { ...v }]));
    const counts = [...t.counts.values()];
    const received = counts.reduce((n, c) => n + c.received, 0);
    const failed = counts.reduce((n, c) => n + c.failed, 0);
    const late = overdue(t);
    if (late > 0 && received === 0) return { state: 'silent', byEvent };
    return { state: late > 0 || failed > 0 ? 'degraded' : 'ok', byEvent };
  };

  const signature = (id: ConversationId): string => {
    const h = health(id);
    return `${h.state}/${Object.values(h.byEvent).reduce((n, c) => n + c.failed, 0)}`;
  };

  /** 状態か失敗の数が変わったときだけ知らせる。数が増えるたびに一覧を流さないため。 */
  const notifyIfChanged = (id: ConversationId): void => {
    const sig = signature(id);
    if (lastState.get(id) === sig) return;
    lastState.set(id, sig);
    onChange?.(id);
  };

  const scheduleCheck = (id: ConversationId): void => {
    const timer = setTimer(() => {
      timers.delete(timer);
      notifyIfChanged(id);
    }, graceMs + 1);
    timer.unref?.();
    timers.add(timer);
  };

  const expect = (id: ConversationId, t: Tracker, name: string): void => {
    countOf(t, name).expected++;
    const early = t.early.get(name) ?? 0;
    if (early > 0) return void t.early.set(name, early - 1);
    t.waiting.set(name, [...(t.waiting.get(name) ?? []), now()]);
    scheduleCheck(id);
  };

  const expectOnce = (id: ConversationId, t: Tracker, key: string, name: string): void => {
    if (t.seen.has(key)) return;
    t.seen.add(key);
    expect(id, t, name);
  };

  const receive = (t: Tracker, name: string, at: number): void => {
    const c = countOf(t, name);
    c.received++;
    c.lastAt = at;
    const q = t.waiting.get(name);
    if (q?.length) q.shift();
    else t.early.set(name, (t.early.get(name) ?? 0) + 1);
  };

  const fail = (t: Tracker, name: string, at: number, message: string): void => {
    const c = countOf(t, name);
    c.failed++;
    c.lastAt = at;
    c.lastError = message.slice(0, MAX_ERROR_CHARS);
  };

  const dispatch = (e: HookEvent): void => {
    for (const fn of [...(listeners.get(e.name) ?? []), ...(listeners.get(ALL) ?? [])]) {
      try {
        fn(e);
      } catch {
        // 受け手の失敗で、ほかの受け手と健全性の数えを止めない。
      }
    }
  };

  /** ストリームの項目から、来るはずのフックを数える。 */
  const expectFromItem = (id: ConversationId, t: Tracker, item: Extract<DriverEvent, { kind: 'item' }>['item']): void => {
    if (item.draft && item.kind !== 'assistant') return;
    if (item.kind === 'user') expectOnce(id, t, `user:${item.id}`, 'UserPromptSubmit');
    for (const p of item.parts) {
      if (p.type === 'toolUse') expectOnce(id, t, `use:${p.id}`, 'PreToolUse');
      if (p.type === 'toolResult') expectOnce(id, t, `res:${p.toolUseId}`, p.isError ? 'PostToolUseFailure' : 'PostToolUse');
    }
  };

  const onStreamHook = (id: ConversationId, t: Tracker, e: Extract<DriverEvent, { kind: 'hook'; from: 'stream' }>): void => {
    const p = e.payload;
    if (p.phase === 'response' && (p.outcome === 'error' || p.outcome === 'cancelled')) {
      const detail = p.stderr ?? (p.exitCode === undefined ? '' : `exit ${p.exitCode}`);
      fail(t, e.name, e.at, `${p.hookName}: ${p.outcome}${detail ? ` (${detail})` : ''}`);
    }
    dispatch({ conversation: id, name: e.name, at: e.at, payload: p, from: 'stream' });
  };

  const feed = (id: ConversationId, e: DriverEvent): void => {
    const t = trackers.get(id);
    if (!t) return;
    if (e.kind === 'init') {
      if (t.initId !== e.claudeSessionId) expect(id, t, 'SessionStart');
      t.initId = e.claudeSessionId;
    } else if (e.kind === 'item') expectFromItem(id, t, e.item);
    else if (e.kind === 'result') expect(id, t, 'Stop');
    else if (e.kind === 'compact') {
      expect(id, t, 'PreCompact');
      expect(id, t, 'PostCompact');
    } else if (e.kind === 'hook' && e.from === 'callback') {
      const agentId = e.payload.agentId;
      dispatch({ conversation: id, name: e.name, at: e.at, payload: e.payload, from: 'callback' });
      if (!agentId) receive(t, e.name, e.at);
    } else if (e.kind === 'hook') onStreamHook(id, t, e);
    else if (e.kind === 'exit') {
      // プロセスが終わると、届くはずだったものは確かめようがない。数から外す。
      for (const [name, q] of t.waiting) countOf(t, name).expected -= q.length;
      t.waiting.clear();
      t.early.clear();
      delete t.initId;
    }
    notifyIfChanged(id);
  };

  return {
    /** 持つセッションの起動のたびに呼ぶ。コールバックを置くので、この会話は off ではなくなる。 */
    begin: (id: ConversationId): void => {
      const t: Tracker = trackers.get(id) ?? { counts: new Map(), waiting: new Map(), early: new Map(), seen: new Set() };
      t.waiting.clear();
      t.early.clear();
      delete t.initId;
      trackers.set(id, t);
      lastState.set(id, signature(id));
    },
    feed,
    health,
    /** name は種類（'PreToolUse' など）か、すべてを受ける '*'。受けるだけで、Claude Code の動きは変えない。 */
    on: (name: string, fn: (e: HookEvent) => void): void => void listeners.set(name, [...(listeners.get(name) ?? []), fn]),
    /** 状態か失敗の数が変わったときに呼ぶ。会話の一覧を流し直す口。 */
    bindChange: (fn: (id: ConversationId) => void): void => void (onChange = fn),
    close: (): void => {
      for (const t of timers) clearTimer(t);
      timers.clear();
    },
  };
};

export type Hooks = ReturnType<typeof createHooks>;
