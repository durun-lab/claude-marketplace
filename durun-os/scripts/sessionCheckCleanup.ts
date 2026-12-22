// session-check の後片付け。消すのは、この回の作業場で動いたと分かるものに限る。
// 作業場は mkdtemp の一意な名前なので、cwd と会話ログのディレクトリ名がそれを指していれば、この回が作ったものと言える。
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { claudeConfigDir, dirKey, killProcessTree, type PlatformEnv, readSessionRecords, recordLiveness, type SessionRecord, sessionRecordsDir } from '../claude-link/src/platform.ts';

// 会話ごとに Claude Code が session id の名前で作るもの。
const PER_SESSION_DIRS = ['file-history', 'session-env'];
// 止めた直後のプロセスは、作業場のファイルを少しの間つかんでいる。
const REMOVE = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 } as const;

export type CleanupTarget = { work: string; platform: PlatformEnv; keep: boolean };
export type CleanupDeps = { liveness?: typeof recordLiveness; kill?: (p: PlatformEnv, pid: number) => Promise<void> };

const list = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

const inWork = (t: CleanupTarget, cwd: string): boolean => {
  const [work, at] = [t.work, cwd].map((d) => dirKey(t.platform, d));
  return at === work || at.startsWith(`${work}${sep}`);
};

/** 記録 1 件を消す。動いていれば先に止める。開始時刻を確かめられないプロセスは、別物かもしれないので触らない。 */
const removeRecord = async (t: CleanupTarget, r: SessionRecord, deps: CleanupDeps): Promise<string | undefined> => {
  const live = await (deps.liveness ?? recordLiveness)(t.platform, r);
  if (live.alive) {
    if (live.osStartMs === undefined) return `pid ${r.pid} は確かめられないので、止めずに記録を残しました`;
    await (deps.kill ?? killProcessTree)(t.platform, r.pid);
  }
  const dir = sessionRecordsDir(t.platform);
  for (const f of list(dir).filter((f) => f === `${r.pid}.json` || (f.startsWith(`${r.pid}.`) && f.endsWith('.key')))) rmSync(join(dir, f), { force: true });
  return undefined;
};

/** 会話ログのディレクトリと、その session id の付随ファイルを消す。 */
const removeTranscripts = (t: CleanupTarget): void => {
  const config = claudeConfigDir(t.platform);
  const suffix = basename(t.work).replace(/[^a-zA-Z0-9]/g, '-');
  for (const name of list(join(config, 'projects')).filter((n) => n.endsWith(suffix))) {
    const project = join(config, 'projects', name);
    for (const file of list(project).filter((f) => f.endsWith('.jsonl'))) {
      for (const kind of PER_SESSION_DIRS) rmSync(join(config, kind, file.slice(0, -'.jsonl'.length)), REMOVE);
    }
    rmSync(project, REMOVE);
  }
};

/** この回が残したものを片付け、残したものと片付けられなかったものを文で返す。 */
export const cleanupRun = async (t: CleanupTarget, deps: CleanupDeps = {}): Promise<string[]> => {
  const notes: string[] = [];
  const attempt = async (what: string, fn: () => Promise<string | undefined> | string | undefined): Promise<void> => {
    try {
      const note = await fn();
      if (note) notes.push(note);
    } catch (e) {
      notes.push(`${what}を片付けられませんでした: ${(e as Error).message}`);
    }
  };
  for (const r of readSessionRecords(t.platform).filter((r) => inWork(t, r.cwd))) await attempt(`pid ${r.pid} の記録`, () => removeRecord(t, r, deps));
  if (t.keep) return [...notes, `作業場と会話ログを残しました: ${t.work}`];
  await attempt('会話ログ', () => void removeTranscripts(t));
  // 足したアカウントのサインインは、人間が /logout するまで置き場所を残す。
  const accounts = join(t.work, 'data', 'accounts');
  if (list(accounts).length) return [...notes, `足したアカウントが残っています。/logout してから ${t.work} を消してください: ${accounts}`];
  await attempt('作業場', () => void rmSync(t.work, REMOVE));
  return notes;
};
