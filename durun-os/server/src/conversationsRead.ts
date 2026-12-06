// 会話の読む経路。一覧と履歴を、会話の表と会話ログとバスの資源から出す。
// claude を起動しないことを守るため、claude-link からは transcript と platform だけを import する（テストで確かめる）。
import { findTranscript, type PlatformEnv } from '@durun-os/claude-link/platform';
import { type HistoryRead, type ItemBody, readHistory } from '@durun-os/claude-link/transcript';
import type { Can, Conversation, ConversationResource, ConversationsPatch, ConversationsResource, ConversationState, HistoryPage, HistoryPatch, HookHealth, Item, PageOptions, Pending } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import type { ConversationRow, ConversationStore, OriginRow, SegmentRow } from './conversationStore.ts';

export const CONVERSATIONS: ConversationsResource = 'conversations';
const HISTORY_PREFIX = 'conversation/';
export const historyResource = (id: string): ConversationResource => `${HISTORY_PREFIX}${id}`;
/** conversation/<id> なら id を返す。 */
export const historyIdOf = (resource: string): string | undefined => (resource.startsWith(HISTORY_PREFIX) ? resource.slice(HISTORY_PREFIX.length) : undefined);

/** 書き途中は文字が届くたびに版を進めず、この間隔でまとめて流す。 */
const DRAFT_FLUSH_MS = 50;
/** 開いている会話ごとに手元に持つ項目の数。古い分は page({ before }) で会話ログから読む。 */
const CACHE_ITEMS = 200;
/** limit を省いたときの 1 ページ。会話ログの読み手と同じ数にする。 */
const DEFAULT_PAGE = 100;

/** 動いているプロセスから分かる状態。無ければ止まっている。 */
export type Live = { state: ConversationState; reason?: string; pending?: Pending[]; hooks?: HookHealth };

const notYet = (unit: string) => ({ no: `まだ作っていません（単位 ${unit}）` });
const NO_LOG = { no: 'まだ会話がありません' };
const RUNNING: readonly ConversationState[] = ['starting', 'idle', 'working', 'waiting'];

/** 会話の表と会話ログから分かること。動いているプロセスとは別に、止まっている会話でも決まる。 */
export type Facts = { hasLog: boolean; origin?: OriginRow };

/** 操作ごとにできるかを決める。断る理由は画面がそのまま出せる文にする。 */
export const canOf = (live: Live | undefined, facts: Facts): Can => {
  const busy = live?.state === 'working' || live?.state === 'waiting';
  return {
    send: true,
    command: true,
    answer: live?.pending?.length ? true : { no: '答えを待っているものがありません' },
    interrupt: busy ? true : { no: '動いていません' },
    compact: facts.hasLog ? true : NO_LOG,
    clear: facts.hasLog ? true : NO_LOG,
    fork: facts.hasLog ? true : NO_LOG,
    rewind: !facts.hasLog ? NO_LOG : busy ? { no: '動いている間は戻せません。止めてから戻してください' } : true,
    resume: live && RUNNING.includes(live.state) ? { no: '動いています' } : true,
    adopt: { no: '持つセッションです' },
    release: notYet('K'),
  };
};

export const toConversation = (row: ConversationRow, live: Live | undefined, facts: Facts): Conversation => ({
  id: row.id,
  ownership: 'owned',
  state: live?.state ?? 'stopped',
  claudeSessionId: row.claudeSessionId,
  cwd: row.cwd,
  title: row.title,
  ...(facts.origin ? { origin: { conversation: facts.origin.source, at: facts.origin.at, kind: facts.origin.kind } } : {}),
  labels: row.labels,
  pending: live?.pending ?? [],
  can: canOf(live, facts),
  hooks: live?.hooks ?? { state: 'off', byEvent: {} },
  ...(live?.reason ? { reason: live.reason } : {}),
  updatedAt: row.updatedAt,
});

/** 会話ログの場所。分かったら表に書き、次からは探さない。claudeSessionId を省くと今の id。 */
export const transcriptOf = (store: ConversationStore, platform: PlatformEnv, row: ConversationRow, claudeSessionId = row.claudeSessionId): string | undefined => {
  const known = store.segments(row.id).find((s) => s.claudeSessionId === claudeSessionId)?.transcriptPath;
  if (known) return known;
  const found = findTranscript(platform, row.cwd, claudeSessionId);
  if (found) store.setTranscriptPath(row.id, claudeSessionId, found);
  return found;
};

export const factsOf = (store: ConversationStore, platform: PlatformEnv, row: ConversationRow): Facts => {
  const origin = store.origin(row.id);
  return { hasLog: transcriptOf(store, platform, row) !== undefined, ...(origin ? { origin } : {}) };
};

/** その場の rewind をした後、続きが書かれるまでは、戻った先を葉として読む。 */
export const pendingLeaf = (store: ConversationStore, row: ConversationRow): string | undefined => {
  const r = store.rewind(row.id);
  return r && r.claudeSessionId === row.claudeSessionId ? r.at : undefined;
};

/** clear の区切りの項目。id は clear の後に始まった Claude Code の session id から作る。 */
export const clearItem = (seg: SegmentRow): ItemBody => ({ id: `clear:${seg.claudeSessionId}`, kind: 'clear', at: seg.startedAt, parts: [] });

/**
 * 会話の履歴を読む。clear で id が替わった会話は、id の列の会話ログを古い順につなぎ、間に区切りの項目を挟む。
 * seq は列全体の通し番号にし、ページ送りの before もそれで数える。leaf は今の id の会話ログにだけ当てる。
 */
export const readConversation = async (store: ConversationStore, platform: PlatformEnv, row: ConversationRow, opts: PageOptions): Promise<HistoryRead> => {
  const leaf = opts.leaf ?? pendingLeaf(store, row);
  const segs = store.segments(row.id);
  const own = { ...opts, ...(leaf ? { leaf } : {}) };
  if (segs.length <= 1) return readHistory(transcriptOf(store, platform, row), own);
  const blocks: { seg: SegmentRow; path?: string; total: number; offset: number; last: boolean }[] = [];
  let offset = 0;
  for (const [i, seg] of segs.entries()) {
    const last = i === segs.length - 1;
    if (i > 0) offset += 1;
    const path = transcriptOf(store, platform, row, seg.claudeSessionId);
    const total = (await readHistory(path, { limit: 0, ...(last && leaf ? { leaf } : {}) })).total;
    blocks.push({ seg, ...(path ? { path } : {}), total, offset, last });
    offset += total;
  }
  const end = opts.before === undefined ? offset : Math.min(Math.max(opts.before, 0), offset);
  const start = Math.max(0, end - (opts.limit ?? DEFAULT_PAGE));
  const items: Item[] = [];
  let unreadable = 0;
  for (const [i, b] of blocks.entries()) {
    if (i > 0 && b.offset - 1 >= start && b.offset - 1 < end) items.push({ ...clearItem(b.seg), seq: b.offset - 1 });
    const from = Math.max(start, b.offset) - b.offset;
    const to = Math.min(end, b.offset + b.total) - b.offset;
    if (to <= from) continue;
    const read = await readHistory(b.path, { before: to, limit: to - from, ...(b.last && leaf ? { leaf } : {}) });
    unreadable += read.unreadable;
    items.push(...read.items.map((it) => ({ ...it, seq: it.seq + b.offset })));
  }
  return { items, hasMore: start > 0, unreadable, total: offset };
};

type Deps = { store: ConversationStore; bus: Bus; platform: PlatformEnv; liveOf: (id: string) => Live | undefined };

/** 一覧の資源。変わった会話を upsert で流す。 */
export const createConversationList = ({ store, bus, platform, liveOf }: Deps) => {
  const one = (row: ConversationRow): Conversation => toConversation(row, liveOf(row.id), factsOf(store, platform, row));
  const list = (): Conversation[] => store.all().map(one);
  bus.defineResource(CONVERSATIONS, list);
  return {
    list,
    one,
    publish: (id: string): void => {
      const row = store.get(id);
      const patch: ConversationsPatch = row ? { upsert: [one(row)], remove: [] } : { upsert: [], remove: [id] };
      bus.publish(CONVERSATIONS, patch);
    },
  };
};

type Cache = { items: Item[]; hasMore: boolean; rev: number; drafts: Map<string, ItemBody>; timer?: NodeJS.Timeout };

/** 履歴の資源。開いた会話だけを資源に登録し、末尾の 1 ページを手元に持って差分を流す。 */
export const createHistory = ({ store, bus, platform }: Omit<Deps, 'liveOf'>) => {
  const caches = new Map<string, Cache>();

  const open = async (id: string): Promise<boolean> => {
    if (caches.has(id)) return true;
    const row = store.get(id);
    if (!row) return false;
    const read = await readConversation(store, platform, row, { limit: CACHE_ITEMS });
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
      const read = await readConversation(store, platform, row, opts);
      return { items: read.items, hasMore: read.hasMore, rev: cache?.rev ?? 0 };
    },
    /** 枝が替わった（その場の rewind）ときに、手元の 1 ページを読み直し、消えた項目を remove、増えた項目を append で流す。 */
    reload: async (id: string): Promise<void> => {
      const cache = caches.get(id);
      const row = store.get(id);
      if (!cache || !row) return;
      const read = await readConversation(store, platform, row, { limit: CACHE_ITEMS });
      const next = new Set(read.items.map((i) => i.id));
      const prev = new Set(cache.items.map((i) => i.id));
      const remove = cache.items.filter((i) => !next.has(i.id)).map((i) => i.id);
      const append = read.items.filter((i) => !prev.has(i.id));
      cache.items = read.items;
      cache.hasMore = read.hasMore;
      cache.drafts.clear();
      if (remove.length || append.length) publish(id, cache, { ...(remove.length ? { remove } : {}), ...(append.length ? { append } : {}) });
    },
  };
};

export type History = ReturnType<typeof createHistory>;
export type ConversationList = ReturnType<typeof createConversationList>;
