// フットプリント: durun-os が利用者の環境に置いたものの記録（Homebrew の receipt と同じ形）。足したときに書き、外すときは逆順にたどる。記録に無いものには触らない。
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

/** 足したものの種類。外し方は種類ごとに決まっていて、記録した内容だけを戻す。 */
export type FootprintTarget =
  | { kind: 'file'; path: string }
  | { kind: 'dir'; path: string }
  | { kind: 'json-key'; path: string; keys: string[]; value: unknown }
  | { kind: 'command'; command: string; args: string[] };

export type FootprintEntry = FootprintTarget & {
  /** 人間に見せる説明。何のために足したか。 */
  note: string;
  at: number;
};

export type RemoveOutcome = 'removed' | 'missing' | 'changed' | 'failed';
export type RemoveResult = { entry: FootprintEntry; outcome: RemoveOutcome; detail?: string };

export type FootprintDeps = {
  dataDir: string;
  now?: () => number;
  /** command 型の外し方を走らせる。テストでは差し替える。 */
  run?: (command: string, args: string[]) => Promise<void>;
};

export const FOOTPRINT_FILE = 'footprint.json';

const defaultRun = (command: string, args: string[]): Promise<void> =>
  new Promise((resolve, reject) => execFile(command, args, { shell: false }, (e) => (e ? reject(e) : resolve())));

const targetOnly = (t: FootprintTarget): FootprintTarget => {
  const { note: _note, at: _at, ...rest } = t as FootprintEntry;
  return rest as FootprintTarget;
};

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

/** JSON の keys の先の値を、記録した値と同じときだけ消す。違えば利用者が書き換えたものとして残す。 */
const removeJsonKey = async (t: Extract<FootprintTarget, { kind: 'json-key' }>): Promise<RemoveOutcome> => {
  let root: unknown;
  try {
    root = JSON.parse(await readFile(t.path, 'utf8'));
  } catch (e) {
    if (isMissing(e)) return 'missing';
    throw e;
  }
  let node = root as Record<string, unknown>;
  for (const k of t.keys.slice(0, -1)) {
    const next = node?.[k];
    if (!next || typeof next !== 'object') return 'missing';
    node = next as Record<string, unknown>;
  }
  const last = t.keys[t.keys.length - 1];
  if (!node || !(last in node)) return 'missing';
  if (!isDeepStrictEqual(node[last], t.value)) return 'changed';
  delete node[last];
  await writeFile(t.path, `${JSON.stringify(root, null, 2)}\n`);
  return 'removed';
};

const undo = async (e: FootprintEntry, run: NonNullable<FootprintDeps['run']>): Promise<RemoveOutcome> => {
  switch (e.kind) {
    case 'file':
    case 'dir': {
      try {
        await rm(e.path, { recursive: e.kind === 'dir' });
        return 'removed';
      } catch (err) {
        if (isMissing(err)) return 'missing';
        throw err;
      }
    }
    case 'json-key':
      return removeJsonKey(e);
    case 'command':
      await run(e.command, e.args);
      return 'removed';
  }
};

export const createFootprint = ({ dataDir, now = Date.now, run = defaultRun }: FootprintDeps) => {
  const file = join(dataDir, FOOTPRINT_FILE);

  const load = (): FootprintEntry[] => {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { entries?: unknown };
      return Array.isArray(parsed.entries) ? (parsed.entries as FootprintEntry[]) : [];
    } catch {
      return [];
    }
  };

  /** 途中で止まっても半端な JSON を残さないよう、書いてから置き換える。 */
  const save = (entries: FootprintEntry[]): void => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ entries }, null, 2)}\n`);
    renameSync(tmp, file);
  };

  return {
    /** 足した直後に呼ぶ。同じものを足し直したときは記録を 1 つにして、最後に足した位置へ移す。 */
    record: (target: FootprintTarget, note: string): FootprintEntry => {
      const entry = { ...target, note, at: now() } as FootprintEntry;
      save([...load().filter((e) => !isDeepStrictEqual(targetOnly(e), target)), entry]);
      return entry;
    },

    list: (): FootprintEntry[] => load(),

    /** 逆順にたどって戻す。apply が偽なら何もせず、戻す予定を返す。戻せたもの・もう無いもの・利用者が書き換えたものは記録から外し、失敗したものだけ残す。 */
    remove: async ({ apply }: { apply: boolean }): Promise<RemoveResult[]> => {
      const entries = load();
      if (!apply) return [...entries].reverse().map((entry) => ({ entry, outcome: 'removed' as const, detail: '予定。まだ外していない' }));
      const results: RemoveResult[] = [];
      const kept: FootprintEntry[] = [];
      for (const entry of [...entries].reverse()) {
        try {
          results.push({ entry, outcome: await undo(entry, run) });
        } catch (e) {
          results.push({ entry, outcome: 'failed', detail: errMessage(e) });
          kept.unshift(entry);
        }
      }
      save(kept);
      return results;
    },
  };
};

export type Footprint = ReturnType<typeof createFootprint>;

const targetOf = (e: FootprintEntry): string => {
  switch (e.kind) {
    case 'file':
    case 'dir':
      return e.path;
    case 'json-key':
      return `${e.path} の ${e.keys.join('.')}`;
    case 'command':
      return [e.command, ...e.args].join(' ');
  }
};

const KIND_LABEL: Record<FootprintEntry['kind'], string> = { file: 'ファイル', dir: 'ディレクトリ', 'json-key': '設定の項目', command: '外すコマンド' };

/** 人間とエージェントが読む一覧の 1 行。 */
export const describeEntry = (e: FootprintEntry): string => `${KIND_LABEL[e.kind]}: ${targetOf(e)} — ${e.note}`;
