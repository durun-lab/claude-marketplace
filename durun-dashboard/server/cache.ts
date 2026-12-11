// 外部の情報源（gh、JIRA、Notion、haiku）から読んだ値を、キーごとに覚えておく。
// 覚えた値は SQLite にも残し、サーバーを起動し直した直後から返す。古くなった値は返してから裏で読み直し、変わったら画面に知らせる。
// 値は数千件・数十 MB になるので、変わったキーの行だけを書く。前はファイル全体を書き直していた。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, changed, state } from './store.ts';

const DB_FILE = path.join(DATA_DIR, 'cache.sqlite');
// SQLite に移す前の置き場。起動したときに残っていれば、中身を移して名前を変える。
const LEGACY_FILE = path.join(DATA_DIR, 'cache.json');
const SAVE_DELAY_MS = 1000;
// これより前に読んだ値は、起動したときに消す。
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
// maxAge の無い値を裏で読み直せなかったとき、次に試すまで空ける時間。
const RETRY_MS = 60_000;
/** キャッシュの生存期間の既定（分）。コントロールパネルのパフォーマンスで変える。 */
export const DEFAULT_CACHE_MINUTES = 30;

/** at は読んだ時刻。input は値を作った材料のハッシュ。 */
type Entry = { value: unknown; at: number; input?: string };

/**
 * maxAge は、これより古い値を読み直す時間（ミリ秒）。無ければ時間では古くならない。人間が決めた生存期間より短ければ、生存期間まで延ばす。
 * input は値を作った材料で、覚えた値の材料と違えば読み直す。
 * wait は、古い値を返さずに、読み直し終えるのを待つ。古い値では役に立たないときに使う。peekCached では、読み直し終えるまで値を返さない。
 * fresh は、人間が「更新」を押したときに渡す。覚えた値が古くなくても読み直し、読み終えるのを待つ。
 * keep は、覚えた値があれば、材料や時間が変わっても読み直さない。今は作り直さなくてよいときに使う。
 */
export type Policy = { maxAge?: number; input?: string; wait?: boolean; fresh?: boolean; keep?: boolean };

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL, input TEXT)');
// 読めなかったキー。起動し直しても、読めない課題や PR を起動のたびに読み直さないよう残す。
db.exec('CREATE TABLE IF NOT EXISTS failures (key TEXT PRIMARY KEY, at INTEGER NOT NULL, message TEXT NOT NULL)');
const upsertFailure = db.prepare('INSERT INTO failures (key, at, message) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at, message = excluded.message');
const removeFailure = db.prepare('DELETE FROM failures WHERE key = ?');
const upsert = db.prepare('INSERT INTO entries (key, value, at, input) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at, input = excluded.input');
const remove = db.prepare('DELETE FROM entries WHERE key = ?');

const writeAll = (rows: Iterable<[string, Entry]>): void => {
  db.exec('BEGIN');
  try {
    for (const [key, e] of rows) upsert.run(key, JSON.stringify(e.value ?? null), e.at, e.input ?? null);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
};

/** cache.json の中身を SQLite へ移す。壊れていれば移さずに捨てる。覚えた値は読み直せば戻る。 */
const migrateLegacy = (): void => {
  if (!fs.existsSync(LEGACY_FILE)) return;
  try {
    writeAll(Object.entries(JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8')) as Record<string, Entry>));
  } catch (err) {
    console.error(`cache.json を移せません: ${(err as Error).message}`);
  }
  fs.renameSync(LEGACY_FILE, `${LEGACY_FILE}.migrated`);
};

const readDb = (): Map<string, Entry> => {
  migrateLegacy();
  db.prepare('DELETE FROM entries WHERE at < ?').run(Date.now() - KEEP_MS);
  const rows = db.prepare('SELECT key, value, at, input FROM entries').all() as { key: string; value: string; at: number; input: string | null }[];
  return new Map(rows.map((r) => [r.key, { value: JSON.parse(r.value) as unknown, at: r.at, input: r.input ?? undefined }]));
};

const entries = readDb();
// 読み込み中のもの。キーと材料の組みごとに 1 つにまとめる。
const running = new Map<string, Promise<unknown>>();
const failures = new Map(
  (db.prepare('SELECT key, at, message FROM failures').all() as { key: string; at: number; message: string }[]).map((r) => [r.key, { at: r.at, message: r.message }]),
);
// 書き残していない、変わったか消えたキー。
const dirty = new Set<string>();
// 起動し直しても、画面が覚えている前の版と重ならないよう、起動した時刻から数える。
let version = Date.now();
let saveTimer: NodeJS.Timeout | undefined;

/** 変わったキーの行を書き、消えたキーの行を消す。 */
export const saveCache = (): void => {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const keys = [...dirty];
  dirty.clear();
  for (const key of keys) if (!entries.has(key)) remove.run(key);
  writeAll(keys.flatMap((key) => (entries.has(key) ? [[key, entries.get(key) as Entry] as [string, Entry]] : [])));
};

const scheduleSave = (...keys: string[]): void => {
  for (const key of keys) dirty.add(key);
  saveTimer ??= setTimeout(saveCache, SAVE_DELAY_MS).unref();
};

/** 読み直すまでの時間。人間が決めた生存期間より短い maxAge は、生存期間まで延ばし、外部への問い合わせを減らす。 */
const ageOf = (p: Policy): number => (p.maxAge === undefined ? Infinity : Math.max(p.maxAge, (state.cacheMinutes ?? DEFAULT_CACHE_MINUTES) * 60_000));

/** 画面が持っている値が古くなったことを知らせ、取り直させる。 */
export const bump = (): void => {
  version++;
  changed();
};

const digest = (input: string | undefined): string | undefined => input && createHash('sha1').update(input).digest('base64url');

// 読んだ時刻が 0 の値は、staleCached で古くしたもの。
const isStale = (e: Entry, p: Policy): boolean => !!p.fresh || e.at === 0 || (!p.keep && (e.input !== digest(p.input) || Date.now() - e.at > ageOf(p)));

/**
 * load を呼んで覚える。同じキーと材料の読み込みが進んでいれば、それを待つ。fresh なら、進んでいる読み込みより後に始めたものを覚える。
 * 覚えるのは、読み込みが登録されたままのときだけにする。forgetCached の前に始めた読み込みの、書き込む前の値を覚えないため。
 * ponytail: 材料の違う読み込みが並ぶと、後に終わったほうを覚える。古い材料のほうが後に終わると、次に読むときにもう一度読み直す。困ったら、始めた順の新しいほうだけを覚える。
 */
const reload = <T,>(key: string, p: Policy, load: () => Promise<T>): Promise<T> => {
  const input = digest(p.input);
  const id = `${key}\0${input ?? ''}`;
  const current = running.get(id);
  if (current && !p.fresh) return current as Promise<T>;
  const task: Promise<T> = load().then(
    (value) => {
      if (running.get(id) !== task) return value;
      const before = entries.get(key);
      entries.set(key, { value, at: Date.now(), input });
      if (failures.delete(key)) removeFailure.run(key);
      scheduleSave(key);
      // 無い値を待たずに返した画面にも、届いた値を取り直させる。
      if (!before || before.input !== input || JSON.stringify(before.value) !== JSON.stringify(value)) bump();
      return value;
    },
    (e: unknown) => {
      const failure = { at: Date.now(), message: (e as Error)?.message ?? String(e) };
      failures.set(key, failure);
      upsertFailure.run(key, failure.at, failure.message);
      throw e;
    },
  );
  running.set(id, task);
  const done = (): void => void (running.get(id) === task && running.delete(id));
  task.then(done, done);
  return task;
};

// 裏の読み直しは、呼んだ処理の中では始めず、イベントループを 1 周するごとに 1 つずつ始める。
// 10 分ごとに 200 ほどの値がまとめて古くなる。スナップショットを組み立てる中で一度に読み始めると、その分だけスナップショットを返すのが遅れるため。
const starts: (() => void)[] = [];

const startNext = (): void => {
  starts.shift()?.();
  if (starts.length) setImmediate(startNext);
};

/** 順番が来てから load を始める。 */
const later = <T,>(load: () => Promise<T>) => (): Promise<T> =>
  new Promise<void>((resolve) => {
    if (starts.push(resolve) === 1) setImmediate(startNext);
  }).then(load);

/** 読めなかったのが、読み直すまでの時間（maxAge が無ければ RETRY_MS）より最近なら、その失敗。 */
const recentFailure = (key: string, p: Policy): { at: number; message: string } | undefined => {
  const f = failures.get(key);
  return f && Date.now() - f.at < (p.maxAge === undefined ? RETRY_MS : ageOf(p)) ? f : undefined;
};

/**
 * 裏で読み直す。失敗したら、maxAge か RETRY_MS が過ぎるまで試さない。スナップショットを作るたびに外部へ問い合わせが積もらないようにする。
 * 読めなかったことも画面に知らせ、読み込み中と見せていた表示を改めさせる。
 */
const refreshLater = (key: string, p: Policy, load: () => Promise<unknown>): void => {
  // 読み込み中なら、その読み込みが覚えて知らせるので、待ち手を足さない。足すと、失敗を待ち手の数だけ書き出す。
  if (recentFailure(key, p) || refreshing(key, p.input)) return;
  reload(key, p, later(load)).catch((e: unknown) => {
    console.error(`${key} を読み直せません: ${(e as Error).message?.split('\n')[0]}`);
    bump();
  });
};

/**
 * key で覚えた値を返す。古ければ、覚えた値を返してから裏で読み直す。
 * 覚えた値が無いときと、wait か fresh のときは、読み終えるのを待つ。
 */
export const cached = async <T,>(key: string, p: Policy, load: () => Promise<T>): Promise<T> => {
  const e = entries.get(key);
  if (e && !isStale(e, p)) return e.value as T;
  // 覚えた値が無くても、読めなかった直後なら読み直さずに同じ失敗を返す。画面やスナップショットが呼ぶたびに外部へ問い合わせないため。
  const failed = !p.fresh && !e ? recentFailure(key, p) : undefined;
  if (failed) throw new Error(failed.message);
  if (!e || p.wait || p.fresh) return reload(key, p, load);
  refreshLater(key, p, load);
  return e.value as T;
};

/** スナップショットのように待てないところで使う。覚えた値をすぐに返し、無いか古ければ裏で読む。 */
export const peekCached = <T,>(key: string, p: Policy, load: () => Promise<T>): T | undefined => {
  const e = entries.get(key);
  const stale = !e || isStale(e, p);
  if (stale) refreshLater(key, p, load);
  return stale && p.wait ? undefined : (e?.value as T | undefined);
};

/** key の値を読んだ時刻。覚えた値が無ければ undefined。 */
export const cachedAt = (key: string): number | undefined => entries.get(key)?.at;

/** 外部に書き込んだ後に、その値を忘れる。文字列は同じキー、正規表現は合うキーを忘れ、次に読むときは読み終えるのを待たせる。 */
export const forgetCached = (...keys: (string | RegExp)[]): void => changeMatched(keys, (key) => entries.delete(key));

/**
 * 外部に書き込んだ後に、その値を古くする。次に読むときは古い値をすぐ返して裏で読み直し、読み終えたら版を上げて画面に取り直させる。
 * 探した結果の一覧のように、読み直しに数秒かかり、届くまでは前の値を見せておけばよいものに使う。
 */
export const staleCached = (...keys: (string | RegExp)[]): void =>
  changeMatched(keys, (key) => {
    const e = entries.get(key)!;
    entries.set(key, { ...e, at: 0 });
  });

/** keys に合う値を change で変え、変える前に始めた読み込みの値と、前に読めなかったことを忘れる。 */
const changeMatched = (keys: (string | RegExp)[], change: (key: string) => void): void => {
  const match = (key: string): boolean => keys.some((k) => (typeof k === 'string' ? k === key : k.test(key)));
  for (const key of entries.keys()) {
    if (!match(key)) continue;
    change(key);
    scheduleSave(key);
  }
  for (const id of running.keys()) if (match(id.slice(0, id.indexOf('\0')))) running.delete(id);
  // 書き込んだ後は、前に読めなかったことも忘れて読み直させる。
  for (const key of failures.keys()) if (match(key) && failures.delete(key)) removeFailure.run(key);
  bump();
};

/** キーに from を含む値を、from を to に置き換えたキーへ写す。to のキーに覚えた値があれば、そちらを残す。 */
export const copyCached = (from: string, to: string): void => {
  for (const [key, e] of [...entries]) {
    const copy = key.replaceAll(from, to);
    if (copy === key || entries.has(copy)) continue;
    entries.set(copy, e);
    scheduleSave(copy);
  }
  bump();
};

/** key を、材料 input で読み直している最中か。返した値が古いことを、画面に添えるのに使う。 */
export const refreshing = (key: string, input?: string): boolean => running.has(`${key}\0${digest(input) ?? ''}`);

/** 覚えた値が増えたか変わったときと、裏で読めなかったときに増える。画面はこれが変わったら取り直す。 */
export const cacheVersion = (): number => version;
