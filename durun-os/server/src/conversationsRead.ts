// 会話の読む経路。一覧と履歴を、会話の表と会話ログとバスの資源から出す。
// claude を起動しないことを守るため、claude-link からは transcript と platform だけを import する（テストで確かめる）。
import { findTranscript, type PlatformEnv } from '@durun-os/claude-link/platform';
import { type ItemBody, readHistory } from '@durun-os/claude-link/transcript';
import type { Can, Conversation, ConversationResource, ConversationsPatch, ConversationsResource, ConversationState, HistoryPage, HistoryPatch, HookHealth, Item, PageOptions, Pending } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import type { ConversationRow, ConversationStore } from './conversationStore.ts';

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
export type Live = { state: ConversationState; reason?: string; pending?: Pending[]; hooks?: HookHealth };

const notYet = (unit: string) => ({ no: `まだ作っていません（単位 ${unit}）` });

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
  release: notYet('K'),
  switchAccount: live?.state === 'working' || live?.state === 'waiting' ? { no: 'ターンの終わりを待つか、中断してください' } : true,
});

export const toConversation = (row: ConversationRow, live: Live | undefined, account = 'default'): Conversation => ({
  id: row.id,
  ownership: 'owned',
  account,
  state: live?.state ?? 'stopped',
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

type Deps = { store: ConversationStore; bus: Bus; platform: PlatformEnv; liveOf: (id: string) => Live | undefined; accountOf: (id: string) => string };

/** 一覧の資源。変わった会話を upsert で流す。 */
export const createConversationList = ({ store, bus, liveOf, accountOf }: Omit<Deps, 'platform'>) => {
  const list = (): Conversation[] => store.all().map((r) => toConversation(r, liveOf(r.id), accountOf(r.id)));
  bus.defineResource(CONVERSATIONS, list);
  return {
    list,
    publish: (id: string): void => {
      const row = store.get(id);
      const patch: ConversationsPatch = row ? { upsert: [toConversation(row, liveOf(id), accountOf(id))], remove: [] } : { upsert: [], remove: [id] };
      bus.publish(CONVERSATIONS, patch);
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

/** 履歴の資源。開いた会話だけを資源に登録し、末尾の 1 ページを手元に持って差分を流す。 */
export const createHistory = ({ store, bus, platform }: Omit<Deps, 'liveOf' | 'accountOf'>) => {
  const caches = new Map<string, Cache>();

  const open = async (id: string): Promise<boolean> => {
    if (caches.has(id)) return true;
    const row = store.get(id);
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
    page: async (id: string, opts: PageOptions = {}): Promise<HistoryPage | undefined> => {
      const row = store.get(id);
      if (!row) return undefined;
      const cache = caches.get(id);
      if (cache && opts.before === undefined) return { items: cache.items.slice(-(opts.limit ?? CACHE_ITEMS)), hasMore: cache.hasMore || (opts.limit ?? CACHE_ITEMS) < cache.items.length, rev: cache.rev };
      const read = await readHistory(transcriptOf(store, platform, row), opts);
      return { items: read.items, hasMore: read.hasMore, rev: cache?.rev ?? 0 };
    },
  };
};

export type History = ReturnType<typeof createHistory>;
export type ConversationList = ReturnType<typeof createConversationList>;
