// 会話の読む経路。一覧と履歴を、会話の表と会話ログとバスの資源から出す。
// claude を起動しないことを守るため、claude-link からは transcript と platform だけを import する（テストで確かめる）。
import { findTranscript, type PlatformEnv, type SessionRecord } from '@durun-os/claude-link/platform';
import { type ItemBody, readHistory } from '@durun-os/claude-link/transcript';
import type { Can, Conversation, ConversationResource, ConversationsPatch, ConversationsResource, ConversationState, HistoryPage, HistoryPatch, HookHealth, Item, PageOptions, Pending, Writer } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import type { ConversationRow, ConversationStore } from './conversationStore.ts';
import type { Observed, ObservedChanges } from './conversationsObserved.ts';

export const CONVERSATIONS: ConversationsResource = 'conversations';
const HISTORY_PREFIX = 'conversation/';
export const historyResource = (id: string): ConversationResource => `${HISTORY_PREFIX}${id}`;
/** conversation/<id> なら id を返す。 */
export const historyIdOf = (resource: string): string | undefined => (resource.startsWith(HISTORY_PREFIX) ? resource.slice(HISTORY_PREFIX.length) : undefined);

/** 書き途中は文字が届くたびに版を進めず、この間隔でまとめて流す。 */
const DRAFT_FLUSH_MS = 50;
/** 開いている会話ごとに手元に持つ項目の数。古い分は page({ before }) で会話ログから読む。 */
const CACHE_ITEMS = 200;

/** 動いているプロセスから分かる状態。無ければ止まっている。 */
export type Live = { state: ConversationState; reason?: string; pending?: Pending[]; hooks?: HookHealth; writer?: Writer };

const notYet = (unit: string) => ({ no: `まだ作っていません（単位 ${unit}）` });

/** ターンの途中。止めると作業が切れるので、端末へ渡さない。 */
export const isBusy = (state: ConversationState | undefined): boolean => state === 'starting' || state === 'working' || state === 'waiting';

const canOf = (live: Live | undefined): Can => ({
  send: true,
  command: notYet('D'),
  answer: live?.pending?.length ? true : { no: '答えを待っているものがありません' },
  interrupt: live?.state === 'working' || live?.state === 'waiting' ? true : { no: '動いていません' },
  compact: notYet('D'),
  clear: notYet('D'),
  fork: notYet('D'),
  rewind: notYet('D'),
  resume: notYet('D'),
  adopt: { no: '持つセッションです' },
  release: isBusy(live?.state) ? { no: '作業中です。ターンが終わると端末で続けられます' } : true,
  switchAccount: isBusy(live?.state) ? { no: 'ターンの終わりを待つか、中断してください' } : true,
});

const RUNNING_IN_TERMINAL = '端末で動いています。終了すると引き取れます';
export const IN_DURUN_TERMINAL = '端末で操作中です。権限の確認にも端末で答えます';
const BACK_FROM_DURUN_TERMINAL = 'durun-os の端末で操作中です。端末を終えると持つ会話に戻ります';

/** 端末に書き手がいる会話。送ると会話が 2 つの枝に分かれるので、引き取るまでは読むだけにする。 */
const observedCan = (rec: SessionRecord | undefined, inDurunTerminal: boolean): Can => {
  const no = { no: inDurunTerminal ? IN_DURUN_TERMINAL : rec ? RUNNING_IN_TERMINAL : '見るだけのセッションです。引き取ると操作できます' };
  const adopt = inDurunTerminal ? { no: BACK_FROM_DURUN_TERMINAL } : rec ? { no: RUNNING_IN_TERMINAL } : true;
  return { send: no, command: no, answer: no, interrupt: no, compact: no, clear: no, fork: no, rewind: no, resume: no, adopt, release: { no: inDurunTerminal ? BACK_FROM_DURUN_TERMINAL : '持つセッションではありません' }, switchAccount: no };
};

/** セッション記録の status から状態を出す。知らない値は unknown にする。 */
const stateOfRecord = (rec: SessionRecord | undefined): ConversationState => {
  if (!rec) return 'stopped';
  return rec.status === 'busy' ? 'working' : rec.status === 'idle' ? 'idle' : rec.status === 'waiting' ? 'waiting' : 'unknown';
};

/** 見るだけの会話。rec はその会話を今動かしている端末のプロセスの記録、terminal は durun-os の端末で続けているときの端末の id。 */
export const toObserved = (row: ConversationRow, rec: SessionRecord | undefined, terminal?: string, account = 'default'): Conversation => ({
  id: row.id,
  ownership: 'observed',
  // 外の端末のプロセスは durun-os がアカウントを選んで起動したものではないので既定と出す。durun-os の端末は持つ会話のアカウントで開く。
  account,
  // durun-os の端末は TUI がセッション記録を書くまで記録が無いので、止まったとは出さない。
  state: terminal && !rec ? 'unknown' : stateOfRecord(rec),
  writer: terminal ? 'terminal' : 'none',
  ...(terminal ? { terminal, reason: IN_DURUN_TERMINAL } : {}),
  claudeSessionId: row.claudeSessionId,
  cwd: row.cwd,
  title: row.title,
  labels: row.labels,
  pending: [],
  can: observedCan(rec, terminal !== undefined),
  hooks: { state: 'off', byEvent: {} },
  updatedAt: Math.max(row.updatedAt, rec?.updatedAt ?? 0),
});

/** 端末で続けるために手放した会話か。今の id の区切りに release の終わりが書いてある。 */
export const isReleased = (store: ConversationStore, row: ConversationRow): boolean => store.segments(row.id).find((s) => s.claudeSessionId === row.claudeSessionId)?.endedBy === 'release';

export const toConversation = (row: ConversationRow, live: Live | undefined, account = 'default'): Conversation => ({
  id: row.id,
  ownership: 'owned',
  account,
  state: live?.state ?? 'stopped',
  writer: live?.writer ?? 'none',
  claudeSessionId: row.claudeSessionId,
  cwd: row.cwd,
  title: row.title,
  labels: row.labels,
  pending: live?.pending ?? [],
  can: canOf(live),
  hooks: live?.hooks ?? { state: 'off', byEvent: {} },
  ...(live?.reason ? { reason: live.reason } : {}),
  updatedAt: row.updatedAt,
});

type Deps = { store: ConversationStore; bus: Bus; platform: PlatformEnv; liveOf: (id: string) => Live | undefined; observed: Observed; accountOf: (id: string) => string };

/** 一覧の資源。持つ会話と見るだけの会話を並べ、変わった会話を upsert で流す。terminalOf は durun-os の端末で続けている会話の端末の id。 */
export const createConversationList = ({ store, bus, liveOf, observed, accountOf, terminalOf = () => undefined }: Omit<Deps, 'platform'> & { terminalOf?: (id: string) => string | undefined }) => {
  const fromRow = (row: ConversationRow): Conversation => {
    if (!isReleased(store, row)) return toConversation(row, liveOf(row.id), accountOf(row.id));
    const terminal = terminalOf(row.id);
    return toObserved(row, observed.liveOf(row.claudeSessionId), terminal, terminal === undefined ? undefined : accountOf(row.id));
  };
  const conversationOf = (id: string): Conversation | undefined => {
    const row = store.get(id);
    if (row) return fromRow(row);
    const o = observed.get(id);
    return o && toObserved(o, observed.liveOf(o.claudeSessionId));
  };
  const list = (): Conversation[] => [...store.all().map(fromRow), ...observed.rows().map((r) => toObserved(r, observed.liveOf(r.claudeSessionId)))].sort((a, b) => b.updatedAt - a.updatedAt);
  bus.defineResource(CONVERSATIONS, list);
  const publish = (ids: string[], removed: string[] = []): void => {
    const upsert = ids.flatMap((id) => conversationOf(id) ?? []);
    const remove = [...removed, ...ids.filter((id) => !conversationOf(id))];
    if (upsert.length || remove.length) bus.publish(CONVERSATIONS, { upsert, remove } satisfies ConversationsPatch);
  };
  return {
    list,
    conversationOf,
    publish: (id: string): void => publish([id]),
    /** 見るだけの一覧を読み直した差分を流す。端末へ渡した持つ会話も、端末の動きが変われば流す。 */
    publishObserved: (c: ObservedChanges): void => {
      const released = store.all().filter((r) => c.liveChanged.includes(r.claudeSessionId)).map((r) => r.id);
      publish([...new Set([...c.changed, ...released])], c.removed);
    },
  };
};

type Cache = { items: Item[]; hasMore: boolean; rev: number; drafts: Map<string, ItemBody>; timer?: NodeJS.Timeout };

/** 会話ログの場所。分かったら表に書き、次からは探さない。 */
export const transcriptOf = (store: ConversationStore, platform: PlatformEnv, row: ConversationRow): string | undefined => {
  const known = store.segments(row.id).find((s) => s.claudeSessionId === row.claudeSessionId)?.transcriptPath;
  if (known) return known;
  const found = findTranscript(platform, row.cwd, row.claudeSessionId);
  if (found) store.setTranscriptPath(row.id, row.claudeSessionId, found);
  return found;
};

/**
 * 履歴の資源。開いた会話だけを資源に登録し、末尾の 1 ページを手元に持って差分を流す。
 * 見るだけの会話（observed が真）は書き手が端末にいてストリームが無いので、手元の写しを信じず会話ログから読み直す。
 */
export const createHistory = ({ store, bus, platform, rowOf = store.get, observed = () => false }: Omit<Deps, 'liveOf' | 'observed' | 'accountOf'> & { rowOf?: (id: string) => ConversationRow | undefined; observed?: (id: string) => boolean }) => {
  const caches = new Map<string, Cache>();

  const open = async (id: string): Promise<boolean> => {
    if (caches.has(id)) return true;
    const row = rowOf(id);
    if (!row) return false;
    const read = await readHistory(transcriptOf(store, platform, row), { limit: CACHE_ITEMS });
    if (caches.has(id)) return true;
    const cache: Cache = { items: read.items, hasMore: read.hasMore, rev: 0, drafts: new Map() };
    caches.set(id, cache);
    bus.defineResource(historyResource(id), (): HistoryPage => ({ items: cache.items, hasMore: cache.hasMore, rev: cache.rev }));
    return true;
  };

  const publish = (id: string, cache: Cache, patch: HistoryPatch): void => {
    cache.rev = bus.publish(historyResource(id), patch).to;
  };

  /** 同じ id があれば置き換え、無ければ末尾に足す。 */
  const put = (id: string, cache: Cache, body: ItemBody): void => {
    const at = cache.items.findIndex((i) => i.id === body.id);
    if (at >= 0) {
      // 送り手は送った側だけが知っているので、ストリームから届いた中身に前の印を残す。
      const prev = cache.items[at];
      const item: Item = { ...body, seq: prev.seq, ...(prev.sender ? { sender: prev.sender } : {}) };
      cache.items[at] = item;
      return publish(id, cache, { update: [item] });
    }
    const item: Item = { ...body, seq: (cache.items.at(-1)?.seq ?? -1) + 1 };
    cache.items.push(item);
    if (cache.items.length > CACHE_ITEMS) {
      cache.items.splice(0, cache.items.length - CACHE_ITEMS);
      cache.hasMore = true;
    }
    publish(id, cache, { append: [item] });
  };

  const flush = (id: string, cache: Cache): void => {
    cache.timer = undefined;
    for (const body of cache.drafts.values()) put(id, cache, body);
    cache.drafts.clear();
  };

  return {
    open,
    /** ストリームや送信から届いた項目を当てる。開いていない会話は会話ログから読み直すので捨てる。 */
    apply: (id: string, body: ItemBody): void => {
      const cache = caches.get(id);
      if (!cache) return;
      if (body.draft) {
        cache.drafts.set(body.id, body);
        cache.timer ??= setTimeout(() => flush(id, cache), DRAFT_FLUSH_MS);
        return;
      }
      cache.drafts.delete(body.id);
      put(id, cache, body);
    },
    /** 会話ログの末尾を読み直し、手元に無い項目と中身の変わった項目を流す。見るだけの会話の端末が書いた分を拾う。 */
    reload: async (id: string): Promise<void> => {
      const cache = caches.get(id);
      const row = rowOf(id);
      if (!cache || !row) return;
      const read = await readHistory(transcriptOf(store, platform, row), { limit: CACHE_ITEMS });
      for (const item of read.items) {
        const known = cache.items.find((i) => i.id === item.id);
        if (!known || JSON.stringify(known.parts) !== JSON.stringify(item.parts)) put(id, cache, item);
      }
    },
    page: async (id: string, opts: PageOptions = {}): Promise<HistoryPage | undefined> => {
      const row = rowOf(id);
      if (!row) return undefined;
      const cache = caches.get(id);
      if (cache && opts.before === undefined && !observed(id)) return { items: cache.items.slice(-(opts.limit ?? CACHE_ITEMS)), hasMore: cache.hasMore || (opts.limit ?? CACHE_ITEMS) < cache.items.length, rev: cache.rev };
      const read = await readHistory(transcriptOf(store, platform, row), opts);
      return { items: read.items, hasMore: read.hasMore, rev: cache?.rev ?? 0 };
    },
  };
};

export type History = ReturnType<typeof createHistory>;
export type ConversationList = ReturnType<typeof createConversationList>;
