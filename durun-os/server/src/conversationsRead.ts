// 会話の読む経路。一覧と履歴を、会話の表と会話ログとバスの資源から出す。
// claude を起動しないことを守るため、claude-link からは transcript と platform だけを import する（テストで確かめる）。
import { findTranscript, type PlatformEnv, type SessionRecord } from '@durun-os/claude-link/platform';
import { type HistoryRead, type ItemBody, readHistory } from '@durun-os/claude-link/transcript';
import type { Can, ContextWindow, Conversation, ConversationModel, ConversationPlace, ConversationResource, ConversationsPatch, ConversationsResource, ConversationState, HistoryPage, HistoryPatch, HookHealth, Item, PageOptions, Pending, PlaceOp, SeenIdentity, Undelivered, Writer } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import { withPlace } from './conversationPlaces.ts';
import type { ConversationRow, ConversationStore, OriginRow, SegmentRow } from './conversationStore.ts';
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
/** limit を省いたときの 1 ページ。会話ログの読み手と同じ数にする。 */
const DEFAULT_PAGE = 100;

/** 動いているプロセスから分かる状態。無ければ止まっている。 */
export type Live = { state: ConversationState; reason?: string; pending?: Pending[]; hooks?: HookHealth; writer?: Writer; contextWindow?: ContextWindow; model?: ConversationModel };

const notYet = (unit: string) => ({ no: `まだ作っていません（単位 ${unit}）` });
const NO_LOG = { no: 'まだ会話がありません' };
const RUNNING: readonly ConversationState[] = ['starting', 'idle', 'working', 'waiting'];

/** ターンの途中。止めると作業が切れるので、端末へ渡さない。 */
export const isBusy = (state: ConversationState | undefined): boolean => state === 'starting' || state === 'working' || state === 'waiting';

/** 会話の表と会話ログから分かること。動いているプロセスとは別に、止まっている会話でも決まる。writing は、流したがまだ届いていない送信があるか。mismatched は、覚えているものと違い、人間がまだ確かめていない身元。 */
export type Facts = { hasLog: boolean; writing?: boolean; mismatched?: SeenIdentity; origin?: OriginRow; place?: ConversationPlace; undelivered?: Undelivered[] };

/** 破棄した会話の印は一覧の置き場所ではないので、除いて読む。 */
const placeOf = (store: ConversationStore, id: string): { place?: ConversationPlace } => {
  const p = store.place(id);
  return p && p.place !== 'discarded' ? { place: p.place } : {};
};

/** 引き継ぎの様子。pending は引き継ぎの途中、next は引き継ぎ済みで、その先の会話の題名。 */
export type HandoverState = { pending: true } | { next: string };

export const handedOver = (next: string): string => `引き継ぎ済みです。続きは次の会話「${next}」で話せます`;
export const HANDING_OVER = '引き継ぎの途中です';

/** 引き継ぎで断る操作。引き継ぎ済みの会話は、読むことと fork のほかを断る。途中の発言は次の会話へ届くので断らない。 */
const handoverCan = (h: HandoverState): Partial<Can> => {
  const no = { no: 'next' in h ? handedOver(h.next) : HANDING_OVER };
  const stopped = { command: no, compact: no, clear: no, rewind: no, resume: no, release: no, switchAccount: no, setModel: no, handover: no };
  return 'next' in h ? { ...stopped, send: no } : stopped;
};

/** 前のターンが終わっていても、流した発言はこれからターンになる。今プロセスを止めると、読まれないまま失う。 */
const undelivered = (then: string) => ({ no: `送った発言がまだ届いていません。届いてターンが終わるか、会話を止めると${then}` });

export const MISMATCHED = 'アカウントの身元が覚えているものと違います';
/** 会話の中身を別の会話へ写す操作。写した先は身元の違いを知らず、確かめないまま別人かもしれないアカウントへ送る。 */
export const unverified = (then: string): string => `${MISMATCHED}。確かめると${then}`;

const canHandover = (state: ConversationState | undefined, { writing, mismatched }: Facts): Can['handover'] =>
  mismatched ? { no: unverified('引き継げます') } : state === 'waiting' ? { no: '確認への答えを待っています。答えてターンが終わると引き継げます' } : isBusy(state) ? { no: '作業中です。ターンが終わると引き継げます' } : writing ? undelivered('引き継げます') : true;

/** 一覧から外すと止めるので、ターンの途中と答え待ちの間は断る。発言をまだ受けていない起動中（starting）は、止めても失うものが無い。 */
const mustStay = (live: Live | undefined, handover: HandoverState | undefined, writing: boolean | undefined): { stay?: string } => {
  if (live?.state === 'waiting') return { stay: '確認への答えを待っています。答えてターンが終わると一覧から外せます' };
  if (live?.state === 'working') return { stay: '作業中です。ターンが終わると一覧から外せます' };
  if (handover && 'pending' in handover) return { stay: HANDING_OVER };
  return writing ? { stay: undelivered('一覧から外せます').no } : {};
};

/** 操作ごとにできるかを決める。断る理由は画面がそのまま出せる文にする。 */
export const canOf = (live: Live | undefined, facts: Facts, handover?: HandoverState): Can => {
  const busy = live?.state === 'working' || live?.state === 'waiting';
  const can: Omit<Can, PlaceOp> = {
    send: true,
    command: true,
    answer: live?.pending?.length ? true : { no: '答えを待っているものがありません' },
    interrupt: busy ? true : { no: '動いていません' },
    compact: facts.hasLog ? true : NO_LOG,
    clear: facts.hasLog ? true : NO_LOG,
    fork: !facts.hasLog ? NO_LOG : facts.mismatched ? { no: unverified('分岐できます') } : true,
    rewind: !facts.hasLog ? NO_LOG : busy ? { no: '動いている間は戻せません。止めてから戻してください' } : true,
    resume: live && RUNNING.includes(live.state) ? { no: '動いています' } : true,
    adopt: { no: '持つセッションです' },
    release: isBusy(live?.state) ? { no: '作業中です。ターンが終わると端末で続けられます' } : facts.writing ? undelivered('端末で続けられます') : true,
    switchAccount: isBusy(live?.state) ? { no: 'ターンの終わりを待つか、中断してください' } : facts.writing ? undelivered('切り替えられます') : true,
    setModel: true,
    handover: canHandover(live?.state, facts),
    ...(handover ? handoverCan(handover) : {}),
  };
  return withPlace(can, { ...(facts.place ? { place: facts.place } : {}), ...mustStay(live, handover, facts.writing), inTable: true });
};

const RUNNING_IN_TERMINAL = '端末で動いています。終了すると引き取れます';
export const IN_DURUN_TERMINAL = '端末で操作中です。権限の確認にも端末で答えます';
const BACK_FROM_DURUN_TERMINAL = 'durun-os の端末で操作中です。端末を終えると持つ会話に戻ります';
export const AWAITING_TERMINAL = '端末の起動を待っています。端末を閉じたら少し待ってから引き取ってください';

/**
 * 端末に書き手がいる会話。送ると会話が 2 つの枝に分かれるので、引き取るまでは読むだけにする。
 * opening は OS の端末へ渡したが、端末の claude の記録をまだ見ていない間。記録が無くても止まったとはみなさない。
 * at は置き場所と、durun-os の表にある会話か。
 */
const observedCan = (rec: SessionRecord | undefined, inDurunTerminal: boolean, opening: boolean, at: { place?: ConversationPlace; inTable: boolean }): Can => {
  const no = { no: inDurunTerminal ? IN_DURUN_TERMINAL : rec ? RUNNING_IN_TERMINAL : opening ? AWAITING_TERMINAL : '見るだけのセッションです。引き取ると操作できます' };
  const adopt = inDurunTerminal ? { no: BACK_FROM_DURUN_TERMINAL } : rec ? { no: RUNNING_IN_TERMINAL } : opening ? { no: AWAITING_TERMINAL } : true;
  const can: Omit<Can, PlaceOp> = { send: no, command: no, answer: no, interrupt: no, compact: no, clear: no, fork: no, rewind: no, resume: no, adopt, release: { no: inDurunTerminal ? BACK_FROM_DURUN_TERMINAL : '持つセッションではありません' }, switchAccount: no, setModel: no, handover: no };
  return withPlace(can, { ...at, ...(inDurunTerminal || rec || opening ? { stay: '端末で動いています。終了すると一覧から外せます' } : {}) });
};

/** セッション記録の status から状態を出す。知らない値は unknown にする。 */
const stateOfRecord = (rec: SessionRecord | undefined): ConversationState => {
  if (!rec) return 'stopped';
  return rec.status === 'busy' ? 'working' : rec.status === 'idle' ? 'idle' : rec.status === 'waiting' ? 'waiting' : 'unknown';
};

/** 見るだけの会話。rec はその会話を今動かしている端末のプロセスの記録、terminal は durun-os の端末で続けているときの端末の id。 */
export const toObserved = (row: ConversationRow, rec: SessionRecord | undefined, terminal?: string, account = 'default', opening = false, at: { place?: ConversationPlace; inTable: boolean } = { inTable: false }): Conversation => ({
  id: row.id,
  ownership: 'observed',
  // 外の端末のプロセスは durun-os がアカウントを選んで起動したものではないので既定と出す。durun-os の端末は持つ会話のアカウントで開く。
  account,
  // durun-os の端末は TUI がセッション記録を書くまで記録が無いので、止まったとは出さない。
  state: terminal && !rec ? 'unknown' : opening && !rec ? 'starting' : stateOfRecord(rec),
  writer: terminal ? 'terminal' : 'none',
  ...(terminal ? { terminal, reason: IN_DURUN_TERMINAL } : {}),
  claudeSessionId: row.claudeSessionId,
  cwd: row.cwd,
  title: row.title,
  labels: row.labels,
  pending: [],
  can: observedCan(rec, terminal !== undefined, opening, at),
  ...(at.place ? { place: at.place } : {}),
  hooks: { state: 'off', byEvent: {} },
  updatedAt: Math.max(row.updatedAt, rec?.updatedAt ?? 0),
});

/** 端末で続けるために手放した会話か。今の id の区切りに release の終わりが書いてある。 */
export const isReleased = (store: ConversationStore, row: ConversationRow): boolean => store.segments(row.id).find((s) => s.claudeSessionId === row.claudeSessionId)?.endedBy === 'release';

export const toConversation = (row: ConversationRow, live: Live | undefined, facts: Facts, account = 'default', context?: string, handover?: HandoverState): Conversation => ({
  id: row.id,
  ownership: 'owned',
  account,
  ...(facts.mismatched ? { unverifiedIdentity: facts.mismatched } : {}),
  ...(context ? { context } : {}),
  state: live?.state ?? 'stopped',
  writer: live?.writer ?? 'none',
  claudeSessionId: row.claudeSessionId,
  cwd: row.cwd,
  title: row.title,
  ...(facts.origin ? { origin: { conversation: facts.origin.source, at: facts.origin.at, kind: facts.origin.kind } } : {}),
  labels: row.labels,
  pending: live?.pending ?? [],
  can: canOf(live, facts, handover),
  ...(facts.place ? { place: facts.place } : {}),
  hooks: live?.hooks ?? { state: 'off', byEvent: {} },
  ...(handover && 'pending' in handover ? { reason: HANDING_OVER } : live?.reason ? { reason: live.reason } : facts.mismatched ? { reason: MISMATCHED } : {}),
  ...(live?.contextWindow ? { contextWindow: live.contextWindow } : {}),
  ...(live?.model ? { model: live.model } : {}),
  ...(facts.undelivered?.length ? { undelivered: facts.undelivered } : {}),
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
  const mismatched = store.mismatch(row.id);
  return { hasLog: transcriptOf(store, platform, row) !== undefined, ...(store.hasWriting(row.id) ? { writing: true } : {}), ...(mismatched ? { mismatched } : {}), ...(origin ? { origin } : {}), ...placeOf(store, row.id), undelivered: store.undelivered(row.id) };
};

/** その場の rewind をした後、続きが書かれるまでは、戻った先を葉として読む。 */
export const pendingLeaf = (store: ConversationStore, row: ConversationRow): string | undefined => {
  const r = store.rewind(row.id);
  return r && r.claudeSessionId === row.claudeSessionId ? r.at : undefined;
};

/** clear の区切りの項目。id は clear の後に始まった Claude Code の session id から作る。 */
export const clearItem = (seg: SegmentRow): ItemBody => ({ id: `clear:${seg.claudeSessionId}`, kind: 'clear', at: seg.startedAt, parts: [] });

/** 会話ログの発言は送り手がすべて human になるので、送信の表に残る送り手で置き換える。 */
const withSenders = <T extends ItemBody>(store: ConversationStore, id: string, items: T[]): T[] => {
  const users = items.filter((i) => i.kind === 'user').map((i) => i.id);
  if (!users.length) return items;
  const senders = store.senders(id, users);
  return items.map((i) => (senders.has(i.id) ? { ...i, sender: senders.get(i.id) } : i));
};

/** 会話の履歴を、発言の送り手つきで読む。 */
export const readConversation = async (store: ConversationStore, platform: PlatformEnv, row: ConversationRow, opts: PageOptions): Promise<HistoryRead> => {
  const read = await readSegments(store, platform, row, opts);
  return { ...read, items: withSenders(store, row.id, read.items) };
};

/**
 * 会話の履歴を読む。clear で id が替わった会話は、id の列の会話ログを古い順につなぎ、間に区切りの項目を挟む。
 * seq は列全体の通し番号にし、ページ送りの before もそれで数える。leaf は今の id の会話ログにだけ当てる。
 */
const readSegments = async (store: ConversationStore, platform: PlatformEnv, row: ConversationRow, opts: PageOptions): Promise<HistoryRead> => {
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

type Deps = { store: ConversationStore; bus: Bus; platform: PlatformEnv; liveOf: (id: string) => Live | undefined; observed: Observed; accountOf: (id: string) => string };

/** 一覧の資源。持つ会話と見るだけの会話を並べ、変わった会話を upsert で流す。terminalOf は durun-os の端末で続けている会話の端末の id。 */
export const createConversationList = ({
  store,
  bus,
  platform,
  liveOf,
  observed,
  accountOf,
  contextOf,
  handoverOf = () => undefined,
  terminalOf = () => undefined,
  openingTerminal = () => false,
}: Deps & { contextOf: (id: string) => string | undefined; handoverOf?: (id: string) => HandoverState | undefined; terminalOf?: (id: string) => string | undefined; openingTerminal?: (id: string) => boolean }) => {
  const one = (row: ConversationRow): Conversation => toConversation(row, liveOf(row.id), factsOf(store, platform, row), accountOf(row.id), contextOf(row.id), handoverOf(row.id));
  const fromRow = (row: ConversationRow): Conversation => {
    if (!isReleased(store, row)) return one(row);
    const terminal = terminalOf(row.id);
    // 端末で続けている間も表の会話なので、コンテキストに属したままにする。
    const context = contextOf(row.id);
    return { ...toObserved(row, observed.liveOf(row.claudeSessionId), terminal, terminal === undefined ? undefined : accountOf(row.id), openingTerminal(row.id), { ...placeOf(store, row.id), inTable: true }), ...(context ? { context } : {}) };
  };
  const watched = (row: ConversationRow): Conversation => toObserved(row, observed.liveOf(row.claudeSessionId), undefined, undefined, false, { ...placeOf(store, row.id), inTable: false });
  const conversationOf = (id: string): Conversation | undefined => {
    const row = store.get(id);
    if (row) return fromRow(row);
    const o = observed.get(id);
    return o && watched(o);
  };
  const list = (): Conversation[] => [...store.all().map(fromRow), ...observed.rows().map(watched)].sort((a, b) => b.updatedAt - a.updatedAt);
  bus.defineResource(CONVERSATIONS, list);
  const publish = (ids: string[], removed: string[] = []): void => {
    const upsert = ids.flatMap((id) => conversationOf(id) ?? []);
    const remove = [...removed, ...ids.filter((id) => !conversationOf(id))];
    if (upsert.length || remove.length) bus.publish(CONVERSATIONS, { upsert, remove } satisfies ConversationsPatch);
  };
  return {
    list,
    one,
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
    const read = await readConversation(store, platform, row, { limit: CACHE_ITEMS });
    if (caches.has(id)) return true;
    // 会話ログがまだ無い会話には、読み手が共有の空の配列を返す。手元で書き足すので写す。
    const cache: Cache = { items: [...read.items], hasMore: read.hasMore, rev: 0, drafts: new Map() };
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
    // 送った後に開いた履歴には、ストリームが返した発言が印の無いまま初めて届く。
    const [sent = body] = withSenders(store, id, [body]);
    const item: Item = { ...sent, seq: (cache.items.at(-1)?.seq ?? -1) + 1 };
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
    /** 破棄した会話の手元の項目を捨てる。資源の登録は外せないので、中身を空にする。 */
    forget: (id: string): void => {
      const cache = caches.get(id);
      if (!cache) return;
      clearTimeout(cache.timer);
      cache.drafts.clear();
      if (cache.items.length) publish(id, cache, { remove: cache.items.splice(0).map((i) => i.id) });
      cache.hasMore = false;
      caches.delete(id);
    },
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
    /** まだ流していない発言の本文を替え、添付は残す。text を省くと項目を消す。手元に無ければ会話ログにも無いので、何もしない。 */
    reviseUnsent: (id: string, item: string, text?: string): void => {
      const cache = caches.get(id);
      const prev = cache?.items.find((i) => i.id === item);
      if (!cache || !prev) return;
      if (text !== undefined) return put(id, cache, { ...prev, parts: [...prev.parts.filter((p) => p.type !== 'text'), { type: 'text', text }] });
      cache.items.splice(cache.items.indexOf(prev), 1);
      publish(id, cache, { remove: [item] });
    },
    page: async (id: string, opts: PageOptions = {}): Promise<HistoryPage | undefined> => {
      const row = rowOf(id);
      if (!row) return undefined;
      const cache = caches.get(id);
      if (cache && opts.before === undefined && !observed(id)) return { items: cache.items.slice(-(opts.limit ?? CACHE_ITEMS)), hasMore: cache.hasMore || (opts.limit ?? CACHE_ITEMS) < cache.items.length, rev: cache.rev };
      const read = await readConversation(store, platform, row, opts);
      return { items: read.items, hasMore: read.hasMore, rev: cache?.rev ?? 0 };
    },
    /**
     * 手元の 1 ページを会話ログから読み直し、消えた項目を remove、増えた項目を append、中身の変わった項目を update で流す。
     * 枝が替わったとき（その場の rewind）と、見るだけの会話の端末が書いた分を拾うときに使う。
     */
    reload: async (id: string): Promise<void> => {
      const cache = caches.get(id);
      const row = rowOf(id);
      if (!cache || !row) return;
      const read = await readConversation(store, platform, row, { limit: CACHE_ITEMS });
      const known = new Map(cache.items.map((i) => [i.id, i]));
      const next = new Set(read.items.map((i) => i.id));
      const remove = cache.items.filter((i) => !next.has(i.id)).map((i) => i.id);
      // 送り手は送った側だけが知っているので、読み直した中身に前の印を残す。
      const items = read.items.map((i) => {
        const sender = known.get(i.id)?.sender;
        return sender ? { ...i, sender } : i;
      });
      const append = items.filter((i) => !known.has(i.id));
      // 間に項目が入ると後ろの seq がずれるので、中身か seq の変わった項目を update で流す（画面は seq で並べる）。
      const update = items.filter((i) => known.has(i.id) && (known.get(i.id)?.seq !== i.seq || JSON.stringify(known.get(i.id)?.parts) !== JSON.stringify(i.parts)));
      cache.items = items;
      cache.hasMore = read.hasMore;
      if (remove.length) cache.drafts.clear();
      if (remove.length || append.length || update.length) publish(id, cache, { ...(remove.length ? { remove } : {}), ...(append.length ? { append } : {}), ...(update.length ? { update } : {}) });
    },
  };
};

export type History = ReturnType<typeof createHistory>;
export type ConversationList = ReturnType<typeof createConversationList>;
