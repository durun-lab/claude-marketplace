// 会話ログ 1 ファイルの索引。読んだ位置から差分だけを読み、行の位置を node:sqlite に持つ。
// ページ送りは索引で枝の 1 本を決め、要る行だけをバイト位置から読む。作り直せるので、壊れたら捨てる。
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { atOf, classify, type Line, type RowKind } from './lines.ts';

/** 索引の作り方の番号。変えると既存の索引を捨てて作り直す。 */
export const INDEX_VERSION = 2;
const CHUNK_BYTES = 4 * 1024 * 1024;
const HEAD_BYTES = 64;
const VIEW_LIMIT = 4;

export type Entry = { n: number; uuid: string; kind: RowKind; msg: string | null; off: number; len: number };
/** 表示する 1 本の枝。chain は根から葉まで、items は見せる行を同じ API メッセージごとにまとめた区切り。 */
export type View = { leaf: number; chain: Entry[]; index: Map<number, number>; visible: Entry[]; starts: number[] };
export type Stats = { bytesRead: number };
type Meta = { size: number; mtime: number; off: number; head: string; unreadable: number; nonblank: number; leafUuid: string | null; leafOff: number };
type Row = Record<string, number | string | null>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL, off INTEGER NOT NULL,
  head TEXT NOT NULL, unreadable INTEGER NOT NULL, nonblank INTEGER NOT NULL, leaf_uuid TEXT, leaf_off INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lines (n INTEGER PRIMARY KEY, uuid TEXT NOT NULL, parent TEXT, kind TEXT NOT NULL, msg TEXT, at INTEGER NOT NULL,
  off INTEGER NOT NULL, len INTEGER NOT NULL, cp TEXT, fork INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lines_uuid ON lines (uuid);
CREATE INDEX IF NOT EXISTS lines_parent ON lines (parent);
CREATE INDEX IF NOT EXISTS lines_fork ON lines (cp) WHERE fork = 1;`;

const EMPTY: Meta = { size: 0, mtime: 0, off: 0, head: '', unreadable: 0, nonblank: 0, leafUuid: null, leafOff: -1 };

const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const readAt = (fd: number, buf: Buffer, pos: number, stats: Stats): number => {
  const n = readSync(fd, buf, 0, buf.length, pos);
  stats.bytesRead += n;
  return n;
};

export const openLineIndex = (path: string, dbFile: string, stats: Stats) => {
  const db = new DatabaseSync(dbFile);
  db.exec(SCHEMA);
  let meta: Meta = EMPTY;
  let views = new Map<number, View>();

  const q = {
    meta: db.prepare('SELECT * FROM meta WHERE id = 1'),
    saveMeta: db.prepare('INSERT OR REPLACE INTO meta VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    latest: db.prepare('SELECT n, uuid, kind, msg, off, len, parent FROM lines WHERE uuid = ? ORDER BY n DESC LIMIT 1'),
    parentOf: db.prepare('SELECT kind, cp, msg FROM lines WHERE uuid = ? ORDER BY n DESC LIMIT 1'),
    insert: db.prepare('INSERT INTO lines (uuid, parent, kind, msg, at, off, len, cp, fork) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    last: db.prepare('SELECT n, off FROM lines ORDER BY n DESC LIMIT 1'),
    byN: db.prepare('SELECT n, uuid, kind, msg, off, len, parent FROM lines WHERE n = ?'),
    count: db.prepare('SELECT count(*) AS c FROM lines'),
    forks: db.prepare('SELECT cp, count(*) AS c FROM lines WHERE fork = 1 AND cp IS NOT NULL GROUP BY cp HAVING c > 1'),
    children: db.prepare('SELECT n, uuid, kind, msg, off, len, at FROM lines WHERE cp = ? AND fork = 1 ORDER BY n'),
    child: db.prepare('SELECT uuid FROM lines WHERE parent = ? ORDER BY n DESC LIMIT 1'),
  };

  const loadMeta = (): Meta => {
    const r = q.meta.get() as Row | undefined;
    if (!r || r.version !== INDEX_VERSION) return EMPTY;
    return { size: Number(r.size), mtime: Number(r.mtime), off: Number(r.off), head: String(r.head), unreadable: Number(r.unreadable), nonblank: Number(r.nonblank), leafUuid: (r.leaf_uuid as string | null) ?? null, leafOff: Number(r.leaf_off) };
  };
  const saveMeta = (m: Meta): void => {
    meta = m;
    q.saveMeta.run(INDEX_VERSION, m.size, m.mtime, m.off, m.head, m.unreadable, m.nonblank, m.leafUuid, m.leafOff);
  };
  const reset = (): void => {
    db.exec('DELETE FROM lines; DELETE FROM meta;');
    meta = EMPTY;
    views = new Map();
  };

  const headOf = (fd: number, size: number): string => {
    const buf = Buffer.alloc(Math.min(HEAD_BYTES, size));
    readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('hex');
  };

  /** 1 行を索引に足す。サブエージェントの行（isSidechain）は本筋に入れないので持たない。 */
  const ingest = (raw: Buffer, off: number, m: Meta): Meta => {
    if (raw.toString('utf8').trim() === '') return m;
    let line: Line;
    try {
      line = JSON.parse(raw.toString('utf8')) as Line;
    } catch {
      return { ...m, nonblank: m.nonblank + 1, unreadable: m.unreadable + 1 };
    }
    const next = { ...m, nonblank: m.nonblank + 1 };
    if (line.type === 'last-prompt' && line.leafUuid) return { ...next, leafUuid: line.leafUuid, leafOff: off };
    // 会話の鎖の行は根でも parentUuid（null）を持つ。持たない行（fork が末尾に足す custom-title など）は付帯の記録なので、葉にしない。
    if (!line.uuid || line.isSidechain || !('parentUuid' in line)) return next;
    const kind = classify(line);
    const parent = line.parentUuid ?? (line.subtype === 'compact_boundary' ? (line.logicalParentUuid ?? null) : null);
    const p = parent ? (q.parentOf.get(parent) as Row | undefined) : undefined;
    const cp = parent ? (p?.kind === 'hidden' ? (p.cp as string | null) : parent) : null;
    const msg = line.message?.id ?? null;
    const fork = kind === 'tool' || kind === 'hidden' || (kind === 'assistant' && p?.msg === msg && msg !== null) ? 0 : 1;
    q.insert.run(line.uuid, parent, kind, msg, atOf(line.timestamp), off, raw.length, cp, fork);
    return next;
  };

  /** バッファの完全な行を取り込み、取り込んだバイト数を返す。 */
  const ingestChunk = (data: Buffer, base: number, atEof: boolean, m: Meta): { m: Meta; used: number } => {
    let pos = 0;
    let cur = m;
    for (let nl = data.indexOf(10, pos); nl >= 0; nl = data.indexOf(10, pos)) {
      cur = ingest(data.subarray(pos, nl), base + pos, cur);
      pos = nl + 1;
    }
    if (atEof && pos < data.length) {
      // 改行の無い最後の行は、JSON として完結していれば取り込み、書きかけなら次の追記を待つ。
      const tail = data.subarray(pos);
      try {
        JSON.parse(tail.toString('utf8'));
        cur = ingest(tail, base + pos, cur);
        pos = data.length;
      } catch {
        if (tail.toString('utf8').trim() === '') pos = data.length;
      }
    }
    return { m: cur, used: pos };
  };

  const readNew = async (fd: number, size: number, mtime: number): Promise<void> => {
    const buf = Buffer.allocUnsafe(CHUNK_BYTES);
    let m = { ...meta, head: meta.head || headOf(fd, size) };
    let carry: Buffer = Buffer.alloc(0);
    let pos = m.off;
    for (;;) {
      const n = readAt(fd, buf, pos, stats);
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
      const base = pos - carry.length;
      pos += n;
      const atEof = n === 0 || pos >= size;
      db.exec('BEGIN');
      const done = ingestChunk(data, base, atEof, m);
      m = { ...done.m, off: base + done.used, size, mtime };
      saveMeta(m);
      db.exec('COMMIT');
      carry = Buffer.from(data.subarray(done.used));
      if (atEof) return;
      await yieldLoop();
    }
  };

  /** 会話ログの続きだけを読む。縮んだ、先頭が違う、作り方の番号が違うときは頭から作り直す。 */
  const sync = async (): Promise<void> => {
    const st = statSync(path);
    meta = loadMeta();
    const fd = openSync(path, 'r');
    try {
      if (meta.off > 0 && (st.size < meta.off || headOf(fd, st.size).slice(0, meta.head.length) !== meta.head)) reset();
      if (meta.size === st.size && meta.mtime === st.mtimeMs && meta.off > 0) return;
      await readNew(fd, st.size, st.mtimeMs);
    } finally {
      closeSync(fd);
    }
  };

  const count = (): number => Number((q.count.get() as Row).c);
  const unreadable = (): number => meta.unreadable;
  /** 行はあるが 1 つも uuid を持たない、つまり形が読めないか。 */
  const shapeUnreadable = (): boolean => meta.nonblank > 0 && count() === 0;

  /** 今の葉。最後の last-prompt の leafUuid がどの行よりも後ろにあればそれ、無ければ最後の行。 */
  const currentLeaf = (): number | undefined => {
    const last = q.last.get() as Row | undefined;
    if (!last) return undefined;
    if (meta.leafUuid && meta.leafOff > Number(last.off)) {
      const hit = q.latest.get(meta.leafUuid) as Row | undefined;
      if (hit) return Number(hit.n);
    }
    return Number(last.n);
  };

  const entryOf = (r: Row): Entry => ({ n: Number(r.n), uuid: String(r.uuid), kind: r.kind as RowKind, msg: (r.msg as string | null) ?? null, off: Number(r.off), len: Number(r.len) });

  /** 葉から親をたどる。すでに持っている枝にぶつかったら、そこから根までは持っている分を使う。 */
  const walk = (leaf: number): Entry[] => {
    const base = [...views.values()].at(-1);
    const fresh: Entry[] = [];
    const seen = new Set<number>();
    let at = q.byN.get(leaf) as Row | undefined;
    let joinAt = -1;
    while (at && !seen.has(Number(at.n))) {
      const n = Number(at.n);
      const hit = base?.index.get(n);
      if (hit !== undefined) {
        joinAt = hit;
        break;
      }
      seen.add(n);
      fresh.push(entryOf(at));
      at = at.parent ? (q.latest.get(String(at.parent)) as Row | undefined) : undefined;
    }
    return joinAt >= 0 && base ? [...base.chain.slice(0, joinAt + 1), ...fresh.reverse()] : fresh.reverse();
  };

  const makeView = (leaf: number): View => {
    const chain = walk(leaf);
    const visible = chain.filter((e) => e.kind !== 'hidden');
    const starts: number[] = [];
    visible.forEach((e, i) => {
      const prev = visible[i - 1];
      const same = prev && ((e.kind === 'assistant' && prev.kind === 'assistant' && e.msg === prev.msg) || (e.kind === 'summary' && prev.kind === 'boundary'));
      if (!same) starts.push(i);
    });
    return { leaf, chain, index: new Map(chain.map((e, i) => [e.n, i])), visible, starts };
  };

  /** 表示する枝。leaf は行の uuid で、省くと今の葉。 */
  const view = (leafUuid?: string): View | undefined => {
    const leaf = leafUuid ? Number((q.latest.get(leafUuid) as Row | undefined)?.n ?? NaN) : currentLeaf();
    if (leaf === undefined || Number.isNaN(leaf)) return undefined;
    const cached = views.get(leaf);
    if (cached) return cached;
    const v = makeView(leaf);
    views.set(leaf, v);
    if (views.size > VIEW_LIMIT) views.delete(views.keys().next().value as number);
    return v;
  };

  /** 子を 2 つ以上持つ行の uuid と、別の枝の数。 */
  const forkCounts = (): Map<string, number> => new Map((q.forks.all() as Row[]).map((r) => [String(r.cp), Number(r.c) - 1]));

  /** 行のバイト位置から本文を読む。 */
  const readLine = (fd: number, e: Entry): Line | undefined => {
    const buf = Buffer.allocUnsafe(e.len);
    const n = readAt(fd, buf, e.off, stats);
    try {
      return JSON.parse(buf.subarray(0, n).toString('utf8')) as Line;
    } catch {
      return undefined;
    }
  };

  const children = (uuid: string): Row[] => q.children.all(uuid) as Row[];
  /** 子をたどって、いちばん新しい葉の uuid を返す。 */
  const deepestLeaf = (uuid: string): string => {
    const seen = new Set<string>([uuid]);
    let cur = uuid;
    for (let next = q.child.get(cur) as Row | undefined; next && !seen.has(String(next.uuid)); next = q.child.get(cur) as Row | undefined) {
      cur = String(next.uuid);
      seen.add(cur);
    }
    return cur;
  };

  return { sync, view, forkCounts, readLine, children, deepestLeaf, entryOf, count, unreadable, shapeUnreadable, close: () => db.close() };
};

export type LineIndex = ReturnType<typeof openLineIndex>;
