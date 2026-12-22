// 会話ログ（Claude Code の JSONL）とストリームのメッセージを、同じ Item に揃える。読むだけで、claude を起動しない。
// 履歴は会話ログごとの索引（transcript/lineIndex.ts）で読み、ページ送りは要る行だけをバイト位置から読む。
import { closeSync, mkdirSync, openSync, readSync, statSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { getSessionInfo, getSessionMessages, listSessions, type SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type { Item } from '@durun-os/sdk/sessions';
import { type LineIndex, openLineIndex, type Stats } from './transcript/lineIndex.ts';
import { foldCompact, type ItemBody, itemOfLine, type Line, mergeAssistant, partOf, partsOf, type RowKind, textOf } from './transcript/lines.ts';

export { type ItemBody, itemOfLine, partOf, partsOf, type RowKind };
export { type ContextWindowOptions, readContextWindow } from './transcript/contextWindow.ts';

const DEFAULT_PAGE = 100;
const PREVIEW_CHARS = 80;

/** total は表示する枝の項目の数。会話の id の列をつないでページを送るときに使う。 */
export type HistoryRead = { items: Item[]; hasMore: boolean; unreadable: number; total: number };
export type HistoryOptions = { before?: number; limit?: number; leaf?: string };
/**
 * 項目が枝の上のどこにあるか。fork と rewind は会話ログの行の uuid を渡すので、項目の id から引く。
 * index は項目の最初の行の、根からの位置。before はその直前の行の uuid、last は項目の最後の行の uuid。
 */
export type ItemPoint = { item: string; kind: RowKind; index: number; before?: string; last: string };
export type BranchInfo = { leaf: string; preview: string; at: number };
/** 読めない形の会話ログの代わりに、SDK の getSessionMessages の結果を Line に写して返す関数。 */
export type SdkMessages = (sessionId: string) => Promise<Line[]>;
export type ReaderOptions = { dir?: string; sdkMessages?: SdkMessages };

const EMPTY: HistoryRead = { items: [], hasMore: false, unreadable: 0, total: 0 };

const defaultSdkMessages: SdkMessages = async (sessionId) =>
  (await getSessionMessages(sessionId)).map((m) => ({ type: m.type, uuid: m.uuid, message: m.message as Line['message'] }));

const pageOf = (items: Item[], opts: HistoryOptions, unreadable: number): HistoryRead => {
  const end = opts.before === undefined ? items.length : Math.min(Math.max(opts.before, 0), items.length);
  const start = Math.max(0, end - (opts.limit ?? DEFAULT_PAGE));
  return { items: items.slice(start, end), hasMore: start > 0, unreadable, total: items.length };
};

type Fallback = { key: string; items: Item[] };

/** 索引を持つ読み手。索引の置き場所（dir）が無ければメモリに持つ。 */
export const createTranscriptReader = ({ dir, sdkMessages = defaultSdkMessages }: ReaderOptions = {}) => {
  const stats: Stats = { bytesRead: 0 };
  const indexes = new Map<string, LineIndex>();
  const queues = new Map<string, Promise<unknown>>();
  const fallbacks = new Map<string, Fallback>();

  const dbFile = (path: string): string => {
    if (!dir) return ':memory:';
    mkdirSync(dir, { recursive: true });
    return join(dir, `${createHash('sha1').update(path).digest('hex').slice(0, 16)}.sqlite`);
  };

  /** 索引が壊れていたら捨てて作り直す。 */
  const indexOf = (path: string): LineIndex => {
    const known = indexes.get(path);
    if (known) return known;
    const file = dbFile(path);
    let index: LineIndex;
    try {
      index = openLineIndex(path, file, stats);
    } catch {
      if (file !== ':memory:') unlinkSync(file);
      index = openLineIndex(path, file, stats);
    }
    indexes.set(path, index);
    return index;
  };

  const rebuilt = async (path: string, index: LineIndex): Promise<LineIndex> => {
    try {
      await index.sync();
      return index;
    } catch (e) {
      if (!(e instanceof Error) || (e as NodeJS.ErrnoException).code === 'ENOENT') throw e;
      index.close();
      indexes.delete(path);
      if (dir) unlinkSync(dbFile(path));
      const fresh = indexOf(path);
      await fresh.sync();
      return fresh;
    }
  };

  const fallbackItems = async (path: string): Promise<Item[]> => {
    const st = statSync(path);
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = fallbacks.get(path);
    if (hit?.key === key) return hit.items;
    let lines: Line[] = [];
    try {
      lines = await sdkMessages(basename(path, '.jsonl'));
    } catch {
      lines = [];
    }
    const items = mergeAssistant(lines.map(itemOfLine)).map((b, seq) => ({ ...b, seq }));
    fallbacks.set(path, { key, items });
    return items;
  };

  /** 区切りごとの行を読み、同じ API メッセージの行と compact の要約を 1 つの項目にまとめる。 */
  const itemsOf = (index: LineIndex, path: string, from: number, to: number, leaf?: string): Item[] => {
    const v = index.view(leaf);
    if (!v) return [];
    const forks = index.forkCounts();
    const fd = openSync(path, 'r');
    try {
      return v.starts.slice(from, to).map((s, k) => {
        const rows = v.visible.slice(s, v.starts[from + k + 1] ?? v.visible.length);
        const lines = rows.map((e) => index.readLine(fd, e));
        const bodies = foldCompact(lines.map((l) => (l ? itemOfLine(l) : { id: '', kind: 'unknown' as const, at: 0, parts: [] })), rows.map((e) => e.kind));
        const body = mergeAssistant(bodies)[0];
        const branches = rows.reduce((sum, e) => sum + (forks.get(e.uuid) ?? 0), 0);
        return { ...body, seq: from + k, ...(branches > 0 ? { branches } : {}) };
      });
    } finally {
      closeSync(fd);
    }
  };

  const read = async (path: string, opts: HistoryOptions): Promise<HistoryRead> => {
    let index: LineIndex;
    try {
      index = await rebuilt(path, indexOf(path));
    } catch {
      return EMPTY;
    }
    if (index.shapeUnreadable()) return pageOf(await fallbackItems(path), opts, index.unreadable());
    const v = index.view(opts.leaf);
    const total = v?.starts.length ?? 0;
    const end = opts.before === undefined ? total : Math.min(Math.max(opts.before, 0), total);
    const start = Math.max(0, end - (opts.limit ?? DEFAULT_PAGE));
    return { items: itemsOf(index, path, start, end, opts.leaf), hasMore: start > 0, unreadable: index.unreadable(), total };
  };

  /** item を省くと、枝の最後の項目。item は項目の id（uuid か API のメッセージの id）か、枝の上の行の uuid。 */
  const locate = (path: string, item?: string, leaf?: string): Promise<ItemPoint | undefined> =>
    serial(path, async () => {
      const index = await rebuilt(path, indexOf(path)).catch(() => undefined);
      const v = index?.view(leaf);
      if (!v || v.chain.length === 0) return undefined;
      const target = item ?? (v.visible.at(-1)?.msg || v.visible.at(-1)?.uuid);
      if (!target) return undefined;
      const hits = v.chain.flatMap((e, i) => (e.uuid === target || e.msg === target ? [i] : []));
      if (hits.length === 0) return undefined;
      const first = hits[0];
      const head = v.chain[first];
      return { item: head.msg ?? head.uuid, kind: head.kind, index: first, ...(first > 0 ? { before: v.chain[first - 1].uuid } : {}), last: v.chain[hits.at(-1) ?? first].uuid };
    });

  /** 同じ会話ログへの読みは順番に処理し、索引の更新が重ならないようにする。 */
  const serial = <T>(path: string, job: () => Promise<T>): Promise<T> => {
    const run = (queues.get(path) ?? Promise.resolve()).then(job, job);
    queues.set(path, run.catch(() => undefined));
    return run;
  };

  const branches = (path: string, at: string): Promise<BranchInfo[]> =>
    serial(path, async () => {
      const index = await rebuilt(path, indexOf(path)).catch(() => undefined);
      const v = index?.view();
      if (!index || !v) return [];
      const fd = openSync(path, 'r');
      try {
        const rows = v.visible.filter((e) => e.uuid === at || e.msg === at);
        return rows.flatMap((e) =>
          index.children(e.uuid).filter((c) => !v.index.has(Number(c.n))).map((c) => {
            const line = index.readLine(fd, index.entryOf(c));
            return { leaf: index.deepestLeaf(String(c.uuid)), preview: textOf(line?.message?.content).slice(0, PREVIEW_CHARS), at: Number(c.at) };
          }),
        );
      } finally {
        closeSync(fd);
      }
    });

  return {
    stats,
    /** 会話ログから 1 ページを読む。before は seq で、省くと末尾のページ。leaf は別の枝の葉の uuid。ファイルが無ければ空。 */
    readHistory: (path: string | undefined, opts: HistoryOptions = {}): Promise<HistoryRead> => (path ? serial(path, () => read(path, opts)) : Promise.resolve(EMPTY)),
    branches,
    locate,
    close: (): void => {
      for (const i of indexes.values()) i.close();
      indexes.clear();
    },
  };
};

let reader = createTranscriptReader();

/** 索引の置き場所を決める。サーバーが起動時に、durun-os のデータディレクトリの下を渡す。 */
export const configureTranscriptIndex = (opts: ReaderOptions): void => {
  reader.close();
  reader = createTranscriptReader(opts);
};

/** 会話ログから 1 ページを読む。before は seq で、省くと末尾のページ。ファイルが無ければ空。 */
export const readHistory = (path: string | undefined, opts: HistoryOptions = {}): Promise<HistoryRead> => reader.readHistory(path, opts);

/** 分かれ目の項目（uuid か API のメッセージの id）から分かれた別の枝。 */
export const readBranches = (path: string | undefined, at: string): Promise<BranchInfo[]> => (path ? reader.branches(path, at) : Promise.resolve([]));

/** 項目が今の枝（leaf を渡すとその枝）のどこにあるか。無ければ undefined。 */
export const locateItem = (path: string | undefined, item?: string, leaf?: string): Promise<ItemPoint | undefined> => (path ? reader.locate(path, item, leaf) : Promise.resolve(undefined));

/** 題名と抜粋。SDK は頭と尾だけを読み、git も claude も起動しない（dir を付けない）。 */
export const sessionInfo = (claudeSessionId: string): Promise<SDKSessionInfo | undefined> => getSessionInfo(claudeSessionId);

/** Claude Code の会話の一覧。dir を付けると git を起動するので付けない。list はテストが差し替える。 */
export const listClaudeSessions = (limit?: number, list: typeof listSessions = listSessions): Promise<SDKSessionInfo[]> => list(limit === undefined ? {} : { limit });

export type { SDKSessionInfo };

// entrypoint は最初の user の行に載る。頭の数行だけを読めば足りる。
const HEAD_BYTES = 16 * 1024;

/** 会話ログを始めた入口（端末の対話は cli、-p は sdk-cli、Agent SDK は sdk-ts）。頭だけを読む。読めなければ undefined。 */
export const transcriptEntrypoint = (path: string | undefined): string | undefined => {
  if (!path) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString('utf8').match(/"entrypoint"\s*:\s*"([^"]+)"/)?.[1];
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};
