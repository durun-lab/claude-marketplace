// 見るだけのセッションの一覧。人間が端末や --bg で起動した会話を、SDK の一覧とセッション記録と会話ログの頭から出す。
// 読む経路なので claude を起動しない。claude-link からは transcript と platform だけを import する（テストで確かめる）。
import { basename } from 'node:path';
import { findTranscript, isPidAlive, type PlatformEnv, readSessionRecords, type SessionRecord } from '@durun-os/claude-link/platform';
import { listClaudeSessions, type SDKSessionInfo, transcriptEntrypoint } from '@durun-os/claude-link/transcript';
import type { ConversationRow, ConversationStore } from './conversationStore.ts';

/** 人が端末で追う会話の入口。-p や Agent SDK の会話は一覧にあふれるので出さない。 */
const HUMAN_ENTRYPOINT = 'cli';
/** SDK の一覧から読む数。頭と尾だけを読むので速いが、全部の会話ログは読まない。 */
const LIST_LIMIT = 50;

/** 一覧の読む元。テストは偽物を渡す。 */
export type ObservedSources = {
  sessions?: () => Promise<SDKSessionInfo[]>;
  records?: () => SessionRecord[];
  /** 記録のプロセスが動いているか。引き取りと同じ判定（platform の createLivenessJudge）を渡し、「見た」と「生きている」を揃える。 */
  liveness?: (r: SessionRecord) => Promise<boolean>;
  entrypointOf?: (path: string | undefined) => string | undefined;
};

/** 前回の読みから変わったもの。changed と removed は見るだけの会話の id、liveChanged は動きの変わった session id。 */
export type ObservedChanges = { changed: string[]; removed: string[]; liveChanged: string[] };

const liveKey = (r: SessionRecord | undefined): string => (r ? `${r.pid}:${r.status ?? ''}` : '');

export const createObserved = (deps: { store: ConversationStore; platform: PlatformEnv } & ObservedSources) => {
  const sessions = deps.sessions ?? (() => listClaudeSessions(LIST_LIMIT));
  const records = deps.records ?? (() => readSessionRecords(deps.platform));
  const liveness = deps.liveness ?? (async (r: SessionRecord) => isPidAlive(r.pid));
  const entrypointOf = deps.entrypointOf ?? transcriptEntrypoint;
  // 会話ログの入口は変わらないので、1 度読んだら覚える。
  const entrypoints = new Map<string, string>();
  let rows = new Map<string, ConversationRow>();
  let live = new Map<string, SessionRecord>();
  let queue: Promise<unknown> = Promise.resolve();

  const entrypoint = (info: SDKSessionInfo): string | undefined => {
    const known = entrypoints.get(info.sessionId);
    if (known) return known;
    // 書き始めの会話ログはまだ入口の行が無いので、読めたときだけ覚える。
    const read = entrypointOf(findTranscript(deps.platform, info.cwd ?? '', info.sessionId));
    if (read) entrypoints.set(info.sessionId, read);
    return read;
  };

  const human = (info: SDKSessionInfo, rec: SessionRecord | undefined): boolean => (rec ? (rec.entrypoint ?? HUMAN_ENTRYPOINT) === HUMAN_ENTRYPOINT : entrypoint(info) === HUMAN_ENTRYPOINT);

  const rowOfInfo = (info: SDKSessionInfo, rec: SessionRecord | undefined): ConversationRow => ({
    id: info.sessionId,
    claudeSessionId: info.sessionId,
    cwd: info.cwd ?? rec?.cwd ?? '',
    title: info.customTitle ?? rec?.name ?? info.summary,
    createdAt: info.createdAt ?? info.lastModified,
    updatedAt: Math.max(info.lastModified, rec?.updatedAt ?? 0),
    labels: {},
  });

  const rowOfRecord = (rec: SessionRecord): ConversationRow => ({
    id: rec.sessionId,
    claudeSessionId: rec.sessionId,
    cwd: rec.cwd,
    title: rec.name ?? basename(rec.cwd),
    createdAt: rec.startedAtMs ?? rec.updatedAt,
    updatedAt: rec.updatedAt,
    labels: {},
  });

  const read = async (): Promise<{ next: Map<string, ConversationRow>; nextLive: Map<string, SessionRecord> }> => {
    const all = records();
    const verdicts = await Promise.all(all.map((r) => liveness(r).catch(() => true)));
    const recs = all.filter((_, i) => verdicts[i]);
    const nextLive = new Map(recs.map((r) => [r.sessionId, r]));
    const owned = deps.store.sessionIds();
    const infos = await sessions().catch(() => []);
    const next = new Map<string, ConversationRow>();
    for (const info of infos) {
      const rec = nextLive.get(info.sessionId);
      if (owned.has(info.sessionId) || info.archived || !human(info, rec)) continue;
      next.set(info.sessionId, rowOfInfo(info, rec));
    }
    for (const rec of recs) {
      if (owned.has(rec.sessionId) || next.has(rec.sessionId) || (rec.entrypoint ?? HUMAN_ENTRYPOINT) !== HUMAN_ENTRYPOINT) continue;
      next.set(rec.sessionId, rowOfRecord(rec));
    }
    return { next, nextLive };
  };

  /** 置いた後に端末で続きが書かれた会話は、使われているので一覧に戻す。続きの無い破棄済みの会話ログは出さない。 */
  const settlePlaces = (next: Map<string, ConversationRow>, nextLive: Map<string, SessionRecord>): void => {
    for (const [id, row] of [...next]) {
      const p = deps.store.place(id);
      if (!p) continue;
      if (nextLive.has(id) || row.updatedAt > p.at) deps.store.clearPlace(id);
      else if (p.place === 'discarded') next.delete(id);
    }
  };

  const apply = ({ next, nextLive }: Awaited<ReturnType<typeof read>>): ObservedChanges => {
    settlePlaces(next, nextLive);
    const changed = [...next].filter(([id, row]) => JSON.stringify(rows.get(id)) !== JSON.stringify(row) || liveKey(live.get(id)) !== liveKey(nextLive.get(id))).map(([id]) => id);
    const removed = [...rows.keys()].filter((id) => !next.has(id));
    const liveChanged = [...new Set([...live.keys(), ...nextLive.keys()])].filter((id) => liveKey(live.get(id)) !== liveKey(nextLive.get(id)));
    rows = next;
    live = nextLive;
    return { changed, removed, liveChanged };
  };

  return {
    rows: (): ConversationRow[] => [...rows.values()],
    get: (id: string): ConversationRow | undefined => rows.get(id),
    /** その session id を今動かしているプロセスの記録。動いていなければ undefined。 */
    liveOf: (claudeSessionId: string): SessionRecord | undefined => live.get(claudeSessionId),
    /** 引き取って持つ会話になったものを、次の読みを待たずに外す。 */
    drop: (id: string): void => void rows.delete(id),
    /** 読み直す。重なった呼び出しは順に処理する。 */
    refresh: (): Promise<ObservedChanges> => {
      const run = queue.then(async () => apply(await read()));
      queue = run.catch(() => undefined);
      return run;
    },
  };
};

export type Observed = ReturnType<typeof createObserved>;
