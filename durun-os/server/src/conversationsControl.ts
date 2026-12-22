// 会話の書く経路。持つセッションを始め、発言を送る。claude を起動するのはここから driver を呼ぶときだけ。
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { type Driver, type DriverEvent, type LaunchOptions, type OwnedProcess, sentParts, terminalCommand, type TerminalCommand, type TerminalLaunchOptions } from '@durun-os/claude-link/driver';
import { createLivenessJudge, dirKey, type LivenessJudge, openOsTerminal, type OsTerminalLaunch, osTerminalCommand, type PlatformEnv, type RecordLiveness, readSessionRecordsDetailed, resumingPids, type SessionRecord, waitForExit } from '@durun-os/claude-link/platform';
import { sessionInfo } from '@durun-os/claude-link/transcript';
import type { Command, Conversation, Delivery, Op, PendingAnswer, PtyInfo, SeenIdentity, Sender, SendMessage, StartOptions, SwitchAccountOptions, SwitchAccountResult } from '@durun-os/sdk/sessions';
import { type Accounts, type AssignedBy, crossesGroup } from './accounts.ts';
import type { Bus } from './bus.ts';
import type { Contexts } from './contexts.ts';
import type { Terminals } from './terminals.ts';
import { markOf, type TurnMark, turnsAfter } from './turns.ts';
import { createWriters, WriterBusy } from './writers.ts';
import type { Hooks } from './hooks.ts';
import { placedReason } from './conversationPlaces.ts';
import { NotFound, Refused } from './refusals.ts';
import type { ConversationStore } from './conversationStore.ts';
import type { Observed } from './conversationsObserved.ts';
import { createDeliveryQueue, opens, toDelivery } from './deliveryQueue.ts';
import { createUndeliveredReport, isReport, REPORT_WAITS } from './undelivered.ts';
import { AWAITING_TERMINAL, clearItem, type ConversationList, factsOf, handedOver, HANDING_OVER, type HandoverState, type History, isBusy, isReleased, type Live, MISMATCHED, pendingLeaf, toConversation, transcriptOf } from './conversationsRead.ts';

const TITLE_CHARS = 40;
/** 止まり終えを待つ上限。端末で /exit した直後の引き取りも、この間に止まり終えれば通す。 */
const EXIT_WAIT_MS = 5_000;

/** OS の端末へ渡してから、端末の claude の記録が現れるまで待つ上限。過ぎたら端末は開かなかったとみなす。 */
const TERMINAL_START_MS = 3_600_000;
const MOVING = 'ほかの操作（引き取り、端末への受け渡し、アカウントの切り替え、発言の時点へ戻す操作、一覧から外す操作）の途中です';
const CLOSING = 'プロセスが止まり終えるのを待っています';
const STOPPED_BY_HUMAN = '止めました';
/** 読めないセッション記録を読み直すまでの間。Claude Code が書き直し終えるのを待つ。 */
const RECORD_REREAD_MS = 200;
/** 止まったのを見てから探し直すまでの間。同じ会話を開き直すプロセスが起動し終えるのを待つ。 */
const RESCAN_MS = 1_500;
/** 探しては待つ回数の上限。開き直しが続くなら断る。 */
const SCAN_ROUNDS = 4;

/** 端末のプロセスを探した 1 回分の材料。records には記録と --resume で見つけたプロセスの両方の判定が入る。 */
export type TerminalScan = { claudeSessionId: string; at: number; resumers: number[]; records: RecordLiveness[] };

/** 引き取りと端末で続けるが使う OS の手続き。テストは偽物を渡す。 */
export type Handover = {
  /** セッション記録と、読めなかった記録の数。 */
  records: () => { records: SessionRecord[]; unreadable: number };
  /** その session id を --resume で開いている claude の PID。問い合わせに失敗したら undefined。 */
  resumers: (claudeSessionId: string) => Promise<number[] | undefined>;
  /** 記録かプロセスの生死。一覧の「端末で動いている」と同じ判定を渡す。 */
  liveness: (r: Pick<SessionRecord, 'pid' | 'startedAtMs'>) => Promise<RecordLiveness>;
  waitForExit: (r: Pick<SessionRecord, 'pid' | 'startedAtMs'>, timeoutMs: number) => Promise<boolean>;
  /** サーバー自身が OS の端末を開く（呼び手が起動しないとき。session-check など）。 */
  openTerminal: (opts: { cwd: string; claudeSessionId: string }) => Promise<void>;
  /** OS の端末を開く起動の中身。扱えない OS なら undefined。 */
  terminalCommand: (opts: { cwd: string; claudeSessionId: string }) => OsTerminalLaunch | undefined;
};

export const defaultHandover = (platform: PlatformEnv, liveness: LivenessJudge = createLivenessJudge(platform)): Handover => ({
  records: () => readSessionRecordsDetailed(platform),
  resumers: (id) => resumingPids(platform, id),
  liveness,
  waitForExit: (r, ms) => waitForExit(platform, r, ms),
  openTerminal: (opts) => openOsTerminal(platform, opts),
  terminalCommand: (opts) => osTerminalCommand(platform, opts),
});

/** 次の会話への引き継ぎの手続き（contextHandover.ts）。会話の出来事を受けて進む。 */
export type HandoverFlow = {
  /** 引き継ぎの途中の会話か。 */
  pending: (id: string) => boolean;
  /** ターンが終わったか、プロセスが止まった。途中の会話なら次の会話へ切り替える。 */
  turnEnded: (id: string) => void;
};

/** 会話を既にあるコンテキストに加えて始めるときの値。sender は始めた送り手。 */
export type JoinOptions = { context: string; sender: Sender; title: string; role?: string };

/** resumedAt は、その場の rewind の戻った先から起動したときの行の uuid。closing は止めるよう頼み、止まり終えるのを待っている間。 */
type Running = Live & { proc: OwnedProcess; resumedAt?: string; closing?: true };

type Deps = {
  store: ConversationStore;
  bus: Bus;
  driver: Driver;
  history: History;
  platform: PlatformEnv;
  accounts: Accounts;
  /** 会話を表に書いたら、コンテキストに加える。 */
  contexts: Pick<Contexts, 'attach' | 'contextOf' | 'latestOf'>;
  /** 持つセッションに起動の引数で渡す MCP サーバーと、確認なしで使わせるそのツール。会話ごとに URL を変え、呼び手をその会話に決める。 */
  mcp?: (conversation: string) => Pick<LaunchOptions, 'mcpServers' | 'allowedTools'>;
  /** フックの照合。無ければ数えない。 */
  hooks?: Hooks;
  now?: () => number;
  newId?: () => string;
  /** 自由文を流してはいけない理由。無ければ undefined。省くと、確認待ちの間は流さない。 */
  holdReason?: (id: string) => string | undefined;
  /** 題名を会話ログから読み直す。renamedOnly なら、利用者が付けた題名だけを返す。テストは差し替える。 */
  titleOf?: (claudeSessionId: string, renamedOnly?: boolean) => Promise<string | undefined>;
  /** 見るだけの会話の一覧。引き取る相手を探す。 */
  observed?: Observed;
  handover?: Handover;
  /** OS の端末へ渡してから、端末の claude の記録を待つ上限（ミリ秒）。テストは縮める。 */
  terminalStartMs?: number;
  /** 止まったのを見てから探し直すまでの間（ミリ秒）。テストは縮める。 */
  rescanMs?: number;
  /** durun-os の端末。無ければ「durun-os の端末で続ける」を断る。 */
  terminals?: Terminals;
  /** 端末で claude を起動するコマンド。テストは差し替える。 */
  terminalCommand?: (opts: TerminalLaunchOptions) => TerminalCommand | undefined;
};

/** 端末の大きさ。開く側が知らなければ、この大きさで開いて葉がつないだときに直す。 */
const DEFAULT_SIZE = { cols: 120, rows: 30 };

const defaultTitle = async (claudeSessionId: string, renamedOnly?: boolean): Promise<string | undefined> => {
  const info = await sessionInfo(claudeSessionId).catch(() => undefined);
  return info?.customTitle ?? (renamedOnly ? undefined : info?.summary);
};

export { NotFound, Refused };
/** 答える相手の待ちが無い（もう答えた、またはプロセスが止まった）。 */
export class NoPending extends Error {}
/** 動いていない会話には割り込めない。 */
export class NotRunning extends Error {}
const IDENTITY_CHANGED = '確かめている間に、届いた身元が変わりました。もう一度確かめてください';
/** 画面に出した身元と、今届いている身元が同じか。片方だけが持つ項目も違いとみなす。 */
const isShown = (shown: SeenIdentity, seen: SeenIdentity): boolean => shown.email === seen.email && shown.organization === seen.organization;

/** 起動に使えないアカウント。 */
export class BadAccount extends Error {}

export const createConversationsControl = (deps: Deps) => {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const titleOf = deps.titleOf ?? defaultTitle;
  const running = new Map<string, Running>();
  /** 今 send の中にいて、呼び手が答えを読む送信。その場の失敗は答えで伝わるので、届かなかった送信に数えない。 */
  const answering = new Set<string>();
  const queue = createDeliveryQueue({
    store: deps.store,
    bus: deps.bus,
    platform: deps.platform,
    now,
    onDelivered: (id) => list?.publish(id),
    onFailed: (row) => report(row),
    isAnswered: (clientId) => answering.has(clientId),
  });
  const report = createUndeliveredReport({ delivery: deps.store.delivery, dismiss: queue.dismiss, send: (id, msg, sender) => send(id, msg, sender), latestOf: deps.contexts.latestOf, titleOf: (id) => deps.store.get(id)?.title });
  const writers = createWriters(deps.store);
  /** durun-os の端末へ移す直前の会話ログの項目。端末を終えたとき、その後のターンだけを数える。 */
  const turnMarks = new Map<string, TurnMark>();
  let closing = false;
  /** 止まった会話の理由。プロセスが無いので running には残らない。 */
  /** 最後のターンが実際に使ったモデル名。 */
  const usedModels = new Map<string, string>();
  const lastExit = new Map<string, string | undefined>();
  /** conversation_reset の理由。次に届く新しい id の init を、この理由で列に足す。 */
  const resets = new Map<string, string>();
  /** ターンの途中で compact_boundary が届いた会話。ターンの終わりに履歴を会話ログから読み直す。 */
  const compacted = new Set<string>();
  let list: ConversationList | undefined;
  /** プロセスが止まり終えるのを待っている手続き（端末で続ける）。 */
  const exitWaiters = new Map<string, (() => void)[]>();
  const exited = (id: string): void => {
    for (const wake of exitWaiters.get(id) ?? []) wake();
    exitWaiters.delete(id);
  };

  /** 確認待ちのある会話か。確認待ちに自由文を流すと、答えとして使われてしまう。 */
  const isAwaitingAnswer = (id: string): boolean => (running.get(id)?.pending?.length ?? 0) > 0;
  const blockedBy =
    deps.holdReason ??
    ((id: string) => {
      if (isAwaitingAnswer(id)) return '確認への答えを待っています';
      if (deps.store.mismatch(id)) return MISMATCHED;
      return deps.accounts.holdReason(deps.accounts.accountOf(id));
    });

  /** 組み立ての後に結ぶ。結ぶまでは引き継ぎの途中の会話は無い。 */
  let flow: HandoverFlow = { pending: () => false, turnEnded: () => undefined };
  /** 引き取り、端末で続ける、アカウントの切り替え、一覧から外す操作の最中の会話。同じ会話への 2 つ目の手続きは断る。値は、届いた送信を列で待たせるなら holds、断るなら refuses。 */
  const handing = new Map<string, 'holds' | 'refuses'>();
  // 止める会話へ流すと次の会話に渡らないので、引き継ぎの途中の発言は列で待たせ、次の会話の列へ移す。
  // 手続きの途中と止まり終える前に流すと、閉じかけのプロセスへ渡して失うか、手放した会話ログの書き手が 2 つになる。
  const holdReason = (id: string): string | undefined =>
    placedReason(deps.store, id) ?? (flow.pending(id) ? `${HANDING_OVER}。次の会話に届きます` : handing.has(id) ? MOVING : running.get(id)?.closing ? CLOSING : blockedBy(id));

  const handoverOf = (id: string): HandoverState | undefined => {
    const next = deps.contexts.latestOf(id);
    if (next !== id) return { next: deps.store.get(next)?.title ?? next };
    return flow.pending(id) ? { pending: true } : undefined;
  };
  /** 一覧から外してあるか、引き継ぎの途中か引き継ぎ済みなら、断る理由。 */
  const parkedRefusal = (id: string): string | undefined => {
    const placed = placedReason(deps.store, id);
    if (placed) return placed;
    const h = handoverOf(id);
    return h && ('next' in h ? handedOver(h.next) : HANDING_OVER);
  };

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
    // サーバーを止めた後に届く事実は、閉じた表に書けないので捨てる。次の起動の突き合わせが拾う。
    if (closing) return;
    deps.hooks?.feed(id, e);
    if (e.kind === 'compact') return void compacted.add(id);
    if (e.kind === 'hook' || e.kind === 'authFailed') return;
    if (e.kind === 'identity' || e.kind === 'rateLimit') return onAccountFact(id, e);
    if (e.kind === 'contextWindow') {
      const r = running.get(id);
      if (r) r.contextWindow = e.value;
      // 使用量だけの変化では、一覧の並び（updatedAt）を動かさない。
      return list?.publish(id);
    }
    if (e.kind === 'commands') {
      const row = deps.store.get(id);
      return row && deps.store.putCommands(id, dirKey(deps.platform, row.cwd), e.commands, now());
    }
    if (e.kind === 'item') return deps.history.apply(id, e.item);
    if (e.kind === 'reset') return void resets.set(id, e.trigger ?? 'reset');
    if (e.kind === 'init') {
      const cleared = deps.store.get(id)?.claudeSessionId !== e.claudeSessionId;
      followSession(id, e.claudeSessionId);
      if (e.model) usedModels.set(id, e.model);
      const state = running.get(id)?.state;
      if (state === 'starting') return changed(id, { state: 'idle' });
      // init はターンの始まりごとに届く。前の result で待機に戻した後に始まるターン（作業中に送った発言や裏の作業の知らせ）は、これで知る。
      // clear の後に新しい id を知らせる init だけは、ターンの始まりとは限らない。
      return changed(id, state === 'idle' && (!cleared || deps.store.hasWriting(id)) ? { state: 'working' } : {});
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
      const finish = (): void => {
        const handing = flow.pending(id);
        // 引き継ぎの途中のターンの終わりは仕事の終わりではないので、待機に戻さず、終わった知らせも出させない。
        changed(id, { ...(handing ? {} : { state: 'idle' as const }), ...(e.error ? { reason: e.error } : {}) });
        void queue.verify(id).catch(() => undefined);
        void refreshTitle(id);
        if (handing) flow.turnEnded(id);
      };
      // compact の境界と要約はストリームの項目にならず、会話ログにだけ載る。入力待ちを知らせる前に、手元の履歴を会話ログから読み直す。
      if (compacted.delete(id)) return void deps.history.reload(id).catch(() => undefined).then(finish);
      return finish();
    }
    const asked = running.get(id)?.closing === true;
    running.delete(id);
    // exit はプロセスが止まり終えた知らせなので、ここで書き手を none に戻す。
    writers.release(id, 'sdk');
    const handing = flow.pending(id);
    lastExit.set(id, handing ? undefined : e.error);
    changed(id);
    exited(id);
    // 流している途中だった発言は、引き継ぎの手続きが次の会話へ移すので、ここで failed にしない。
    if (handing) return flow.turnEnded(id);
    // サーバーを止めるときの exit は送信の失敗ではない。次の起動の突き合わせが拾う。
    const settled = settleAfterExit(id, e.error ?? 'claude が起動しないまま終了しました');
    // 頼んで止めた会話は、止まり終えるのを待たせていた送信で起こし直す。落ちた会話は、次の送信まで起こさない。
    if (asked) void settled.then(() => !closing && flush(id));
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
    const known = deps.store.mismatch(id);
    if (deps.accounts.observeIdentity(account, fact) !== 'mismatch') {
      // 覚えている身元でログインし直したのなら、人間が確かめることは残っていない。違っていた項目を聞けていなければ、まだ止めておく。
      if (!known || !(['email', 'organization'] as const).every((k) => known[k] === undefined || fact[k] !== undefined)) return;
      deps.store.setMismatch(id);
      changed(id, { reason: undefined });
      return flush(id);
    }
    deps.store.setMismatch(id, fact);
    changed(id, { reason: MISMATCHED });
  };

  /** 会話ログに載ったものは recorded にしてから、まだ流している最中だったものを failed にする。 */
  const settleAfterExit = async (id: string, reason: string): Promise<void> => {
    // 照らす間に起こし直したプロセスへ流した分を巻き込まないよう、相手は今の時点で決める。
    const lost = queue.writing(id);
    await queue.verify(id).catch(() => undefined);
    if (!closing) queue.failWriting(id, lost, reason);
  };

  const refreshTitle = async (id: string): Promise<void> => {
    const row = deps.store.get(id);
    // 引き継いだ会話は前の会話の題名で通す。最初の発言は durun-os が組み立てた文で、そこから作られる題名は仕事を表さない。
    const title = row && (await titleOf(row.claudeSessionId, deps.store.origin(id)?.kind === 'handover'));
    if (!row || !title || title === row.title) return;
    deps.store.touch(id, { title, updatedAt: now() });
    list?.publish(id);
  };

  /** 止まっていれば起動する。会話ログがあれば resume、無ければ表の id で新しく始める。その場の rewind の後なら、戻った先から続ける。 */
  const ensureRunning = (id: string): OwnedProcess => {
    const r = running.get(id);
    if (r) return r.proc;
    const row = deps.store.get(id);
    if (!row) throw new NotFound(id);
    // 起こし直しの突き合わせなど、can を見ない道もここで止める。引き継ぎ済みの会話を起こすと、同じ仕事を持つ会話が 2 つになる。
    const placed = placedReason(deps.store, id);
    if (placed) throw new Refused(placed);
    const next = handoverOf(id);
    if (next && 'next' in next) throw new Refused(handedOver(next.next));
    const account = deps.accounts.launchEnv(deps.accounts.accountOf(id));
    // 選んだアカウントで起動できなければ失敗として返し、既定のアカウントで代わりに起動しない。
    if ('error' in account) throw new BadAccount(account.error);
    const resume = transcriptOf(deps.store, deps.platform, row) !== undefined;
    const resumeAt = resume ? pendingLeaf(deps.store, row) : undefined;
    try {
      writers.claim(id, { kind: 'sdk', startedAt: now() });
    } catch (e) {
      throw e instanceof WriterBusy ? new Refused(e.message) : e;
    }
    let proc: OwnedProcess | undefined;
    // 止めたプロセスの事実は捨てる。止めた直後に起こし直した新しいプロセスの状態を、古い exit で消さないため。
    const on = (e: DriverEvent): void => {
      if (proc && running.get(id)?.proc !== proc) return e.kind === 'exit' ? dropped.get(proc)?.() : undefined;
      onEvent(id, e);
    };
    try {
      proc = deps.driver.launch({ conversation: id, claudeSessionId: row.claudeSessionId, resume, cwd: row.cwd, account, ...(deps.store.launch(id) as Pick<LaunchOptions, 'model' | 'permissionMode'>), ...(resumeAt ? { resumeAt } : {}), ...deps.mcp?.(id) }, on);
    } catch (e) {
      writers.release(id, 'sdk');
      throw e;
    }
    deps.hooks?.begin(id);
    running.set(id, { state: 'starting', proc, ...(resumeAt ? { resumedAt: resumeAt } : {}) });
    lastExit.delete(id);
    return proc;
  };

  /** 表から外したプロセスが止まり終えたら呼ぶ後始末。 */
  const dropped = new Map<OwnedProcess, () => void>();

  /** 人間が止めた送信を後から流さないよう、止めた時点で流している途中だったものを failed にする。止まる前に会話ログへ書かれることがあるので、止まり終えてから照らす。 */
  const settleStopped = (id: string, proc: OwnedProcess): void => {
    const lost = queue.writing(id);
    if (!lost.length) return;
    const settle = (): void => {
      clearTimeout(timer);
      dropped.delete(proc);
      if (closing) return;
      void queue
        .verify(id)
        .catch(() => undefined)
        .then(() => !closing && queue.failWriting(id, lost, STOPPED_BY_HUMAN));
    };
    const timer = setTimeout(settle, EXIT_WAIT_MS);
    timer.unref();
    dropped.set(proc, settle);
  };

  /** プロセスを止める。表から先に外すので、止まり終えるのを待たずに次の起動ができる。 */
  const stopProcess = (id: string): boolean => {
    const r = running.get(id);
    if (!r) return false;
    running.delete(id);
    settleStopped(id, r.proc);
    r.proc.close();
    // 止めたプロセスの exit は捨てるので、書き手はここで外す。次に起こすのも durun-os の SDK なので枝は分かれない。
    writers.release(id, 'sdk');
    changed(id);
    return true;
  };

  /** 列の先頭から流す。答え待ちなら held のまま待たせ、止まっていれば起こす。起動に失敗したら failed にして本文は表に残す。 */
  const flush = (id: string): void => {
    const hold = holdReason(id);
    // 知らせは、ほかの発言が会話を起こしてから流せるよう最後に置く。
    const rows = queue.unsent(id).sort((a, b) => Number(isReport(a)) - Number(isReport(b)));
    for (const [i, row] of rows.entries()) {
      const wait = hold ?? (isReport(row) && !running.has(id) ? REPORT_WAITS : undefined);
      if (wait) {
        queue.set(row, 'held', wait);
        continue;
      }
      try {
        queue.set(row, 'writing');
        const attachments = row.files ? deps.store.attachments(row.clientId) : [];
        ensureRunning(id).send({ uuid: row.uuid, text: row.text, ...(attachments.length ? { attachments } : {}) });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (opens(row)) {
          // 引き継ぎを受け取っていない会話に後の発言だけを届けないよう、全部を列に残し、次の起動で流し直す。
          for (const r of rows.slice(i)) queue.set(r, 'held', reason);
          lastExit.set(id, reason);
          return changed(id);
        }
        queue.set(row, 'failed', reason);
        continue;
      }
      changed(id, { state: 'working' });
    }
  };

  /**
   * 列に入れて流す。その場で失敗したら failed と理由を返し、ほかは列に入れた時点の値を返す。
   * answers は、呼び手が答えを読むか。読まないなら、失敗は届かなかった送信に残す。
   */
  const send = (id: string, msg: SendMessage, sender: Sender = { kind: 'human' }, answers = true): Delivery => {
    const conv = deps.store.get(id);
    if (!conv && deps.observed?.get(id)) throw new Refused('見るだけのセッションです。引き取ると送れます');
    if (!conv) throw new NotFound(id);
    const placed = placedReason(deps.store, id);
    if (placed) throw new Refused(placed);
    if (isReleased(deps.store, conv)) throw new Refused('端末で続けている会話です。引き取ると送れます');
    // 手放した後の会話の列に残すと、引き取るまで届かない。
    if (handing.get(id) === 'refuses') throw new Refused(MOVING);
    const next = handoverOf(id);
    if (next && 'next' in next) throw new Refused(handedOver(next.next));
    const { row, fresh } = queue.enqueue(id, msg.clientId, newId(), msg.text, sender, msg.attachments);
    if (!fresh) return toDelivery(row);
    deps.history.apply(id, { id: row.uuid, kind: 'user', at: now(), sender, parts: sentParts(msg.text, msg.attachments) });
    // durun-os 自身の発言は答えを返す相手がいないので、失敗を人間に見せる。
    if (answers && (sender.kind === 'human' || sender.kind === 'agent')) answering.add(row.clientId);
    try {
      flush(id);
    } finally {
      answering.delete(row.clientId);
    }
    const after = deps.store.delivery(row.clientId);
    if (after?.state !== 'failed') return toDelivery(row);
    // 呼び手が送れなかったと知る発言は、送ったものとして履歴に残さない。
    if (after.dismissed) deps.history.reviseUnsent(id, row.uuid);
    return toDelivery(after);
  };

  /** 待たせている送信の本文を直す。text を省くと取り消し、届かなかった送信なら消す。行は残し、同じ clientId の送り直しで届かないようにする。 */
  const changeUnsent = (id: string, clientId: string, text?: string): Delivery => {
    if (!deps.store.get(id)) throw new NotFound(id);
    const lost = text === undefined ? deps.store.delivery(clientId) : undefined;
    if (lost?.conversation === id && lost.state === 'failed') {
      queue.dismiss(lost);
      return toDelivery(lost);
    }
    const row = queue.pick(id, clientId, text === undefined ? 'cancel' : 'edit');
    if ('no' in row) throw new Refused(row.no);
    if (text === undefined) queue.set(row, 'cancelled');
    else queue.setText(row, text);
    deps.history.reviseUnsent(id, row.uuid, text);
    return toDelivery(row);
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

  /**
   * 会話の表に 1 行と最初の id を書き、コンテキストに加える。起動はしない。extrasFrom を渡すと、その会話の model と permissionMode を写す。
   * context を省くと、会話 1 つだけのコンテキストを作る。account を省くと既定のアカウントになる。
   */
  const insert = (c: { account?: { id: string; by: AssignedBy }; claudeSessionId: string; cwd: string; title: string; labels: Record<string, string>; startedBy: string; extrasFrom?: string; context?: string; role?: string; sender?: Sender }): string => {
    const id = newId();
    const at = now();
    // アカウントの表は別のファイルで、同じ取引に入らない。先に書けば、途中で落ちても、選んだアカウントを失った会話が既定で動くことは無い。
    if (c.account) deps.accounts.assign(id, c.account.id, c.account.by);
    deps.store.insert({ id, claudeSessionId: c.claudeSessionId, cwd: c.cwd, title: c.title, createdAt: at, updatedAt: at, labels: c.labels });
    deps.store.addSegment({ conversation: id, claudeSessionId: c.claudeSessionId, startedBy: c.startedBy, startedAt: at });
    deps.contexts.attach(id, { name: c.title, startedBy: c.sender ?? { kind: 'human' }, ...(c.context ? { into: c.context } : {}), ...(c.role ? { role: c.role } : {}) });
    if (c.extrasFrom) deps.store.setLaunch(id, deps.store.launch(c.extrasFrom));
    return id;
  };

  const conversation = (id: string): Conversation => {
    const row = deps.store.get(id);
    if (!row) throw new NotFound(id);
    return toConversation(row, liveOf(id), factsOf(deps.store, deps.platform, row), deps.accounts.accountOf(id), deps.contexts.contextOf(id), handoverOf(id));
  };

  /** join を渡すと、会話 1 つだけのコンテキストを作らず、そのコンテキストに加える。 */
  const start = (opts: StartOptions, join?: JoinOptions): Conversation => {
    if (opts.account && !deps.accounts.get(opts.account)) throw new BadAccount('そのアカウントはありません');
    const title = join?.title || opts.prompt?.trim().slice(0, TITLE_CHARS) || basename(opts.cwd) || opts.cwd;
    // 起動の前に id を決めて表に書く。後から id を追わないため。
    const id = insert({ claudeSessionId: newId(), cwd: opts.cwd, title, labels: {}, startedBy: 'start', ...(opts.account ? { account: { id: opts.account, by: 'start' as const } } : {}), ...(join ? { context: join.context, sender: join.sender, ...(join.role ? { role: join.role } : {}) } : {}) });
    deps.store.setLaunch(id, { model: opts.model, permissionMode: opts.permissionMode });
    list?.publish(id);
    if (opts.prompt?.trim()) send(id, { clientId: newId(), text: opts.prompt }, { kind: 'human' }, false);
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

  /** 覚えた一覧。起動はしない。見るだけの会話でも、同じ作業フォルダで覚えたものを返す。 */
  const commands = (id: string): Command[] => {
    const row = deps.store.get(id) ?? deps.observed?.get(id);
    if (!row) throw new NotFound(id);
    return deps.store.commands(id, dirKey(deps.platform, row.cwd));
  };

  const resume = (id: string): void => {
    if (handing.has(id)) throw new Refused(MOVING);
    requireCan(id, 'resume');
    ensureRunning(id);
    changed(id);
    // 起動できずに列に残った、引き継ぎの最初の発言を流し直す。
    flush(id);
  };

  const stateOf = (id: string): Live | undefined => {
    const r = running.get(id);
    if (r) return { state: r.state, writer: 'sdk', ...(r.reason ? { reason: r.reason } : {}), ...(r.pending?.length ? { pending: r.pending } : {}), ...(r.contextWindow ? { contextWindow: r.contextWindow } : {}) };
    const error = lastExit.get(id);
    return error ? { state: 'failed', reason: error } : undefined;
  };

  const liveOf = (id: string): Live | undefined => {
    const live = stateOf(id);
    const hooks = deps.hooks?.health(id);
    const picked = deps.store.launch(id).model;
    const used = usedModels.get(id);
    const extra: Partial<Live> = { ...(hooks && hooks.state !== 'off' ? { hooks } : {}), ...(picked || used ? { model: { ...(picked ? { picked } : {}), ...(used ? { used } : {}) } } : {}) };
    return Object.keys(extra).length ? { state: 'stopped', ...live, ...extra } : live;
  };

  /** モデルを替える。動いていれば次の応答から、止まっていれば次の起動から使う。空文字は Claude Code の既定。 */
  const setModel = async (id: string, model: string): Promise<void> => {
    const row = deps.store.get(id);
    if (!row) throw new NotFound(id);
    if (isReleased(deps.store, row)) throw new Refused('端末で続けている会話です。引き取ると替えられます');
    requireCan(id, 'setModel');
    try {
      await running.get(id)?.proc.setModel(model || undefined);
    } catch (e) {
      throw new Refused(`モデルを替えられませんでした: ${e instanceof Error ? e.message : String(e)}`);
    }
    deps.store.setLaunch(id, { ...deps.store.launch(id), model: model || undefined });
    // 前のモデル名を、替えた後のものとして見せない。次のターンの init で分かる。
    usedModels.delete(id);
    list?.publish(id);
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

  /**
   * 別のアカウントで続ける。人間の操作でだけ呼ばれる。止まり終えてから、次の送信で同じ id を新しいアカウントで resume する。
   * 同じアカウントを confirm 付きで渡すと、違っていた身元を人間が確かめたことにする。
   */
  const switchAccount = async (id: string, account: string, opts: SwitchAccountOptions = {}): Promise<SwitchAccountResult> => {
    if (!deps.store.get(id)) throw new NotFound(id);
    if (handing.has(id)) return { ok: false, reason: MOVING };
    // 切り替えた後も同じ会話で続くので、途中に届いた送信は断らずに待たせる。
    const result = await once(id, () => replaceAccount(id, account, opts), 'holds');
    if (result.ok) flush(id);
    return result;
  };

  const replaceAccount = async (id: string, account: string, opts: SwitchAccountOptions): Promise<SwitchAccountResult> => {
    const refusal = parkedRefusal(id);
    if (refusal) return { ok: false, reason: refusal };
    const to = deps.accounts.get(account);
    if (!to) return { ok: false, reason: 'そのアカウントはありません' };
    const currentId = deps.accounts.accountOf(id);
    const seen = deps.store.mismatch(id);
    if (account === currentId) {
      if (!seen) return { ok: true };
      if (!opts.confirm) return { ok: false, reason: MISMATCHED, confirm: 'identity' };
      if (opts.identity && !isShown(opts.identity, seen)) return { ok: false, reason: IDENTITY_CHANGED, confirm: 'identity' };
      deps.accounts.acceptIdentity(account, seen);
      deps.store.setMismatch(id);
      changed(id, { reason: undefined });
      return { ok: true };
    }
    const r = running.get(id);
    if (r && (r.state === 'working' || r.state === 'waiting')) return { ok: false, reason: 'ターンの終わりを待つか、中断してください' };
    if (deps.store.hasWriting(id)) return { ok: false, reason: '送った発言がまだ届いていません。届くのを待つか、会話を止めてください' };
    const from = deps.accounts.get(currentId);
    // 外したアカウントは区分が分からないので、またぐものとして確かめる。
    if ((!from || crossesGroup(from, to)) && !opts.confirm) return { ok: false, reason: `区分が変わります（${from ? (from.group ?? '区分なし') : '外したアカウント'} → ${to.group ?? '区分なし'}）`, confirm: 'crossGroup' };
    const env = deps.accounts.launchEnv(account);
    if ('error' in env) return { ok: false, reason: env.error };
    // 動いたままのプロセスは前の組織の設定を持ち続けるので、必ず止めてから移す。
    if (r && !(await stopOwned(id))) return { ok: false, reason: 'プロセスが止まり終えませんでした' };
    deps.accounts.assign(id, account, 'switch');
    deps.store.setMismatch(id);
    lastExit.delete(id);
    deps.history.apply(id, { id: newId(), kind: 'account', at: now(), parts: [{ type: 'text', text: `アカウントを ${to.label} に替えました` }] });
    changed(id);
    return { ok: true };
  };

  const handover = deps.handover ?? defaultHandover(deps.platform);
  const once = async <T>(id: string, run: () => Promise<T>, sends: 'holds' | 'refuses' = 'refuses'): Promise<T> => {
    if (handing.has(id)) throw new Refused(MOVING);
    handing.set(id, sends);
    try {
      return await run();
    } finally {
      handing.delete(id);
      if (!closing && queue.unsent(id).some((d) => d.reason === MOVING)) flush(id);
    }
  };

  /** 記録を読む。書き途中で読めないものがあれば 1 度だけ読み直し、それでも読めなければ断る（止まったとみなさない）。 */
  const readRecords = async (): Promise<SessionRecord[]> => {
    let read = handover.records();
    if (read.unreadable) {
      await new Promise((r) => setTimeout(r, RECORD_REREAD_MS));
      read = handover.records();
    }
    if (read.unreadable) throw new Refused('読めないセッション記録があります。少し待ってから引き取ってください');
    return read.records;
  };

  /**
   * その session id を動かしている端末のプロセスが、全部止まり終えるのを待つ。1 つでも残れば false。
   * 記録に加えて --resume の引数からもプロセスを探す。端末の claude は記録を書く前や書き直す間があり、記録だけでは見落とすため。
   */
  /** 今その session id を動かしているプロセスを探し、判定の材料を返す。待たない。 */
  const scanTerminal = async (claudeSessionId: string): Promise<TerminalScan> => {
    const pids = await handover.resumers(claudeSessionId);
    if (!pids) throw new Refused('端末のプロセスを確かめられませんでした');
    const records = (await readRecords()).filter((x) => x.sessionId === claudeSessionId);
    const targets: Pick<SessionRecord, 'pid' | 'startedAtMs'>[] = [...records, ...pids.filter((pid) => !records.some((r) => r.pid === pid)).map((pid) => ({ pid }))];
    const judged = await Promise.all(targets.map((t) => handover.liveness(t)));
    return { claudeSessionId, at: now(), resumers: pids, records: judged };
  };

  /** 引き取りと端末で続けるが最後に見た材料。session-check が、断った・通した理由を結果に出すために読む。 */
  const lastScan = new Map<string, TerminalScan[]>();

  /**
   * その session id を動かしている端末のプロセスが、全部止まり終えるのを待つ。1 つでも残れば false。
   * 記録に加えて --resume の引数からもプロセスを探す。端末の claude は記録を書く前や書き直す間があり、記録だけでは見落とすため。
   * 止まったのを見たら、少し置いてから探し直す。止まった直後に別のプロセスが同じ会話を開き直していることがある（信頼の確認の後など）。
   */
  const terminalGone = async (claudeSessionId: string, id: string): Promise<boolean> => {
    const scans: TerminalScan[] = [];
    lastScan.set(id, scans);
    let exited = false;
    for (let round = 0; round < SCAN_ROUNDS; round++) {
      const scan = await scanTerminal(claudeSessionId);
      scans.push(scan);
      const alive = scan.records.filter((r) => r.alive);
      if (!alive.length) {
        if (!exited) return true;
        exited = false;
        await new Promise((r) => setTimeout(r, rescanMs));
        continue;
      }
      terminalSeen(claudeSessionId);
      for (const t of alive) if (!(await handover.waitForExit(t, EXIT_WAIT_MS))) return false;
      exited = true;
    }
    return false;
  };

  /** OS の端末へ渡し、端末の claude をまだ見ていない会話。記録が無くても止まったとはみなさない。 */
  const opening = new Map<string, NodeJS.Timeout>();
  const terminalStartMs = deps.terminalStartMs ?? TERMINAL_START_MS;
  const rescanMs = deps.rescanMs ?? RESCAN_MS;
  const stopOpening = (id: string): void => {
    clearTimeout(opening.get(id));
    opening.delete(id);
  };
  const startOpening = (id: string): void => {
    stopOpening(id);
    const timer = setTimeout(() => {
      opening.delete(id);
      list?.publish(id);
    }, terminalStartMs);
    timer.unref();
    opening.set(id, timer);
  };
  /** 端末の claude の記録かプロセスを見た。以後は記録が無ければ止まったとみなす。 */
  const terminalSeen = (claudeSessionId: string): void => {
    for (const row of deps.store.all()) if (row.claudeSessionId === claudeSessionId && opening.has(row.id)) stopOpening(row.id);
  };

  /** 持つセッションのプロセスを止め、exit が届くまで待つ。 */
  const stopOwned = (id: string): Promise<boolean> => {
    const r = running.get(id);
    if (!r) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), EXIT_WAIT_MS);
      exitWaiters.set(id, [...(exitWaiters.get(id) ?? []), () => (clearTimeout(timer), resolve(true))]);
      r.closing = true;
      r.proc.close();
    });
  };

  /** 見るだけの会話を引き取る。端末のプロセスが止まり終えたことを確かめてから、同じ id を resume して持つ。 */
  const adopt = (id: string): Promise<Conversation> =>
    once(id, async () => {
      const table = deps.store.get(id);
      const placed = placedReason(deps.store, id);
      if (placed) throw new Refused(placed);
      if (table && !isReleased(deps.store, table)) throw new Refused('持つセッションです');
      const row = table ?? deps.observed?.get(id);
      if (!row) throw new NotFound(id);
      if (!transcriptOf(deps.store, deps.platform, row)) throw new Refused('会話ログが見つかりません');
      if (!(await durunTerminalGone(id))) throw new Refused(new WriterBusy('terminal').message);
      if (!(await terminalGone(row.claudeSessionId, id))) throw new Refused('端末で動いています。終了すると引き取れます');
      if (opening.has(id)) throw new Refused(AWAITING_TERMINAL);
      if (table) deps.store.endSegment(id, row.claudeSessionId);
      else {
        deps.store.insert({ ...row, updatedAt: now() });
        deps.store.addSegment({ conversation: id, claudeSessionId: row.claudeSessionId, startedBy: 'adopt', startedAt: now() });
        // 見るだけの会話はコンテキストを持たないので、引き取ったときに会話 1 つだけのコンテキストを作る。
        deps.contexts.attach(id, { name: row.title, startedBy: { kind: 'human' } });
        deps.observed?.drop(id);
      }
      ensureRunning(id);
      // 流し込む入力では init が最初の発言の後に届くので、起動した時点で入力待ちとして出す。
      changed(id, { state: 'idle' });
      return conversation(id);
    });

  /**
   * 書き手が durun-os の端末なら、その端末が止まり終えたかを確かめて none に戻す。
   * サーバーを起こし直して端末を失ったときは、表の PID の終わりを OS に待たせる。
   */
  const durunTerminalGone = async (id: string): Promise<boolean> => {
    const w = writers.row(id);
    if (w?.kind !== 'terminal') return true;
    if (w.terminal && deps.terminals?.get(w.terminal)?.alive) return false;
    if (w.pid !== undefined && !(await handover.waitForExit({ pid: w.pid }, EXIT_WAIT_MS))) return false;
    writers.release(id, 'terminal');
    return true;
  };

  const runTerminalCommand = deps.terminalCommand ?? ((o: TerminalLaunchOptions) => terminalCommand(o, { platform: deps.platform }));

  /** 書き手が none の会話を、durun-os の端末の claude --resume で続ける。確かめから書き手を置くまで await を挟まない。 */
  const openInTerminal = (id: string, size: { cols: number; rows: number }, mark: TurnMark): PtyInfo => {
    const terminals = deps.terminals;
    const row = deps.store.get(id);
    if (!terminals || !row) throw new Refused('durun-os の端末がありません');
    const holder = writers.of(id);
    if (holder !== 'none') throw new Refused(new WriterBusy(holder).message);
    const account = deps.accounts.launchEnv(deps.accounts.accountOf(id));
    // 持つセッションと同じアカウントで開く。起動できなければ既定のアカウントで代わりに開かない。
    if ('error' in account) throw new BadAccount(account.error);
    const cmd = runTerminalCommand({ conversation: id, claudeSessionId: row.claudeSessionId, cwd: row.cwd, account });
    if (!cmd) throw new Refused('PATH に claude が見つかりません');
    const info = terminals.open({ ...cmd, ...size, title: row.title, conversation: id });
    writers.claim(id, { kind: 'terminal', startedAt: now(), terminal: info.id, ...(terminals.pidOf(info.id) === undefined ? {} : { pid: terminals.pidOf(info.id) }) });
    turnMarks.set(id, mark);
    return info;
  };

  /** durun-os の端末の TUI が終わった。書き手を none に戻し、持つ会話へ戻す。その時点では SDK を起動しない。 */
  const terminalExited = async (info: PtyInfo): Promise<void> => {
    const id = info.conversation;
    const w = id === undefined ? undefined : writers.row(id);
    const row = id === undefined ? undefined : deps.store.get(id);
    if (!id || !row || w?.kind !== 'terminal' || w.terminal !== info.id) return;
    // まだ見るだけとして読む間に、会話ログを読み直してターンを数える。
    const mark = turnMarks.get(id);
    turnMarks.delete(id);
    const after = mark ? await deps.history.page(id).catch(() => undefined) : undefined;
    writers.release(id, 'terminal');
    deps.store.endSegment(id, row.claudeSessionId);
    const turns = after && mark ? turnsAfter(after.items, mark) : 0;
    // 開いて閉じただけなら一覧の並びを動かさない。
    if (turns > 0) {
      deps.store.touch(id, { updatedAt: now() });
      void refreshTitle(id);
    }
    await deps.history.reload(id).catch(() => undefined);
    list?.publish(id);
  };
  deps.terminals?.onExit((info) => void terminalExited(info).catch(() => undefined));

  /** 端末で続ける。持つセッションを止め、止まり終えてから durun-os の端末か OS の端末で claude --resume を開く。 */
  /** 呼び手が OS の端末を起動できなかった。端末へ渡す前に戻す。 */
  const abortRelease = (id: string): void => {
    const row = deps.store.get(id);
    if (!row) throw new NotFound(id);
    if (!isReleased(deps.store, row) || !opening.has(id)) throw new Refused('端末へ渡している途中ではありません');
    stopOpening(id);
    deps.store.endSegment(id, row.claudeSessionId);
    changed(id);
  };

  /** launcher が caller なら OS の端末を起動せず、起動の中身を返す（前面にいるホストが起動する）。 */
  const release = (id: string, to: 'terminal' | 'external', size: { cols: number; rows: number } = DEFAULT_SIZE, launcher: 'server' | 'caller' = 'server'): Promise<PtyInfo | { launch: OsTerminalLaunch } | undefined> =>
    once(id, async () => {
      if (to === 'terminal' && !deps.terminals) throw new Refused('durun-os の端末がありません。OS の端末で続けてください');
      const row = deps.store.get(id);
      if (!row && deps.observed?.get(id)) throw new Refused('持つセッションではありません');
      if (!row) throw new NotFound(id);
      if (isReleased(deps.store, row)) throw new Refused('もう端末で続けています');
      const refusal = parkedRefusal(id);
      if (refusal) throw new Refused(refusal);
      if (isBusy(running.get(id)?.state)) throw new Refused('作業中です。ターンが終わると端末で続けられます');
      if (queue.unsent(id).length || deps.store.hasWriting(id)) throw new Refused('届いていない発言があります。届くのを待つか、取り消すか、会話を止めてください');
      if (!(await stopOwned(id)) || !(await terminalGone(row.claudeSessionId, id))) throw new Refused('プロセスが止まり終えませんでした');
      if (to === 'terminal') {
        const mark = markOf((await deps.history.page(id).catch(() => undefined))?.items ?? []);
        const info = openInTerminal(id, size, mark);
        deps.store.endSegment(id, row.claudeSessionId, 'release');
        changed(id);
        return info;
      }
      // 待つ間に起動した書き手がいれば開かない。ここから端末を開くまで await を挟まない。
      const holder = writers.of(id);
      if (holder !== 'none') throw new Refused(new WriterBusy(holder).message);
      if (launcher === 'caller') {
        // 前面にいる呼び手（ホスト）が起動すると、端末の窓が前に出る。サーバーは裏のプロセスなので、ここで起動すると裏に開く。
        const launch = handover.terminalCommand({ cwd: row.cwd, claudeSessionId: row.claudeSessionId });
        if (!launch) throw new Refused('この OS の端末はまだ扱えません');
        deps.store.endSegment(id, row.claudeSessionId, 'release');
        startOpening(id);
        changed(id);
        return { launch };
      }
      deps.store.endSegment(id, row.claudeSessionId, 'release');
      // 端末の窓が開き、claude が記録を書くまでには間がある（信頼の確認で止まることもある）。その間の引き取りを断る。
      startOpening(id);
      try {
        await handover.openTerminal({ cwd: row.cwd, claudeSessionId: row.claudeSessionId });
      } catch (e) {
        stopOpening(id);
        deps.store.endSegment(id, row.claudeSessionId);
        throw new Refused(`端末を開けませんでした: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        changed(id);
      }
      return undefined;
    });

  return {
    /** OS の端末へ渡し、端末の claude をまだ見ていない会話か。 */
    openingTerminal: (id: string): boolean => opening.has(id),
    terminalSeen,
    abortRelease,
    /** 引き取りの判定の材料。now は今探した結果（待たない）、last は最後の引き取りか端末で続けるが見た結果。 */
    liveness: async (id: string): Promise<{ opening: boolean; now: TerminalScan; last: TerminalScan[] }> => {
      const row = deps.store.get(id) ?? deps.observed?.get(id);
      if (!row) throw new NotFound(id);
      return { opening: opening.has(id), now: await scanTerminal(row.claudeSessionId), last: lastScan.get(id) ?? [] };
    },
    /** durun-os の端末で続けている会話の端末の id。サーバーを起こし直して端末を失っていても、書き手が残る間は返す。 */
    terminalOf: (id: string): string | undefined => {
      const w = writers.row(id);
      return w?.kind === 'terminal' ? (w.terminal ?? '') : undefined;
    },
    /** 起こし直したとき、表の書き手のプロセスの生死を確かめ、いなければ none に戻す。 */
    recoverWriters: async (alive: (pid: number) => Promise<boolean>): Promise<string[]> => {
      const inTerminal = new Set(deps.store.writers().filter((w) => w.kind === 'terminal').map((w) => w.conversation));
      const freed = await writers.recover((w) => (w.pid === undefined ? Promise.resolve(false) : alive(w.pid)));
      // durun-os の端末で続けていた会話は、端末が止まり終えていれば持つ会話へ戻す。
      for (const id of freed.filter((x) => inTerminal.has(x))) {
        const row = deps.store.get(id);
        if (row) deps.store.endSegment(id, row.claudeSessionId);
        list?.publish(id);
      }
      return freed;
    },
    start,
    /** 会話を起動するときの値。足した会話へ同じ値を渡すのに使う。 */
    launchOf: (id: string): Pick<StartOptions, 'model' | 'permissionMode' | 'account'> => ({ ...deps.store.launch(id), account: deps.accounts.accountOf(id) }),
    /** アカウントの身元が覚えているものと違い、人間がまだ確かめていない会話か。 */
    isMismatched: (id: string): boolean => deps.store.mismatch(id) !== undefined,
    /** 送信の今の状態。send は列に入れた時点の値を返すので、待たせたか失敗したかはこちらで読む。 */
    deliveryOf: (clientId: string): Delivery | undefined => {
      const row = deps.store.delivery(clientId);
      return row && toDelivery(row);
    },
    switchAccount,
    send,
    editDelivery: (id: string, clientId: string, text: string): Delivery => changeUnsent(id, clientId, text),
    cancelDelivery: (id: string, clientId: string): Delivery => changeUnsent(id, clientId),
    answer,
    interrupt,
    setModel,
    command,
    commands,
    resume,
    /** 止める。動いていなければ何もしない。 */
    stop: (id: string): void => {
      if (!deps.store.get(id)) throw new NotFound(id);
      // 引き継ぎの途中なら、ターンの終わりを待たずに切り替える。
      if (flow.pending(id)) return flow.turnEnded(id);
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
    adopt,
    release,
    isAwaitingAnswer,
    /** 会話を止めるか移す手続きを、1 つずつ走らせる。 */
    exclusive: once,
    /** まだ流していない発言があるか。 */
    hasUnsent: (id: string): boolean => queue.unsent(id).length > 0,
    /** 流せるようになれば会話を起こす発言が待っているか。知らせは会話を起こさないので数えない。 */
    willWake: (id: string): boolean => queue.unsent(id).some((d) => !isReport(d)),
    handoverOf,
    bindHandover: (f: HandoverFlow): void => {
      flow = f;
    },
    /** 引き取りか端末への受け渡しの途中か。 */
    isMoving: (id: string): boolean => handing.has(id),
    isBusy: (id: string): boolean => isBusy(running.get(id)?.state),
    /** 発言を今流せない理由。 */
    holdReason,
    stopOwned,
    /** 流した送信を会話ログと照らす。 */
    verify: queue.verify,
    /** 流したまま届かなかった送信を片付ける。 */
    settle: settleAfterExit,
    /** 起こして入力待ちにする。発言は送らない。 */
    wake: (id: string): void => {
      ensureRunning(id);
      changed(id, { state: 'idle' });
    },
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
      for (const id of [...opening.keys()]) stopOpening(id);
      for (const r of running.values()) r.proc.close();
      deps.hooks?.close();
    },
  };
};

export type ConversationsControl = ReturnType<typeof createConversationsControl>;
