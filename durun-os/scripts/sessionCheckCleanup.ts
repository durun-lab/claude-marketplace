// session-check の後片付け。消すのは、この回の作業場で動いたと分かるものに限る。
// 利用者の Claude Code の置き場所を触るので、作業場がこのスクリプトの作る形でなければ何も消さず、名前は完全一致で当てる。
import { existsSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { claudeConfigDir, dirKey, killProcessTree, type PlatformEnv, projectDirName, readSessionRecords, recordLiveness, type SessionRecord, sessionRecordsDir } from '../claude-link/src/platform.ts';

/** 作業場を mkdtemp で作るときの名前の頭。片付けは、この形の作業場だけを受け付ける。 */
export const WORK_PREFIX = 'durun-os-session-check-';
// mkdtemp は接頭辞の後ろに英数字を 6 文字足す。
const WORK_SUFFIX = /^[A-Za-z0-9]{6,}$/;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 会話ごとに Claude Code が session id の名前で作るもの。
const PER_SESSION_DIRS = ['file-history', 'session-env'];
// 止めた直後のプロセスは、作業場のファイルを少しの間つかんでいる。
const REMOVE = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 } as const;

export type CleanupTarget = { work: string; platform: PlatformEnv; keep: boolean };
export type CleanupDeps = { liveness?: typeof recordLiveness; kill?: (p: PlatformEnv, pid: number) => Promise<void> };

const list = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

/** 作業場がこのスクリプトの作る形（一時ディレクトリの直下の、接頭辞の付いたディレクトリ）なら実体のパスを、違えば理由を返す。 */
const checkWork = (t: CleanupTarget): { real: string } | { problem: string } => {
  const problem = { problem: `作業場の形が違うので、何も消していません: ${JSON.stringify(t.work)}` };
  if (!isAbsolute(t.work) || !existsSync(t.work)) return problem;
  const real = realpathSync.native(t.work);
  const name = basename(real);
  const named = name.startsWith(WORK_PREFIX) && WORK_SUFFIX.test(name.slice(WORK_PREFIX.length));
  const inTmp = dirKey(t.platform, dirname(real)) === dirKey(t.platform, realpathSync.native(tmpdir()));
  return named && inTmp && statSync(real).isDirectory() ? { real } : problem;
};

const inWork = (t: CleanupTarget, cwd: string): boolean => {
  const [work, at] = [t.work, cwd].map((d) => dirKey(t.platform, d));
  return at === work || at.startsWith(`${work}${sep}`);
};

/** 記録 1 件を消す。動いていれば先に止める。開始時刻を確かめられないプロセスは、別物かもしれないので触らない。 */
const removeRecord = async (t: CleanupTarget, r: SessionRecord, deps: CleanupDeps): Promise<string | undefined> => {
  const live = await (deps.liveness ?? recordLiveness)(t.platform, r);
  if (live.alive) {
    if (live.osStartMs === undefined || live.startedAtMs === undefined) return `pid ${r.pid} は確かめられないので、止めずに記録を残しました`;
    await (deps.kill ?? killProcessTree)(t.platform, r.pid);
  }
  const dir = sessionRecordsDir(t.platform);
  for (const f of list(dir).filter((f) => f === `${r.pid}.json` || (f.startsWith(`${r.pid}.`) && f.endsWith('.key')))) rmSync(join(dir, f), { force: true });
  return undefined;
};

/** この作業場の会話ログのディレクトリと、その session id の付随ファイルを消す。見つからなければ、探した場所を知らせる。 */
const removeTranscripts = (t: CleanupTarget, works: string[]): string | undefined => {
  const config = claudeConfigDir(t.platform);
  // 環境変数の上書きは渡さない。利用者が指定した名前のディレクトリには、利用者の会話ログがある。
  const names = [...new Set(works.map((w) => projectDirName(w)))];
  const found = list(join(config, 'projects')).filter((n) => names.includes(n));
  if (!found.length) return `会話ログが見つかりません。残っているかもしれない場所: ${names.map((n) => join(config, 'projects', n)).join('、')}`;
  const skipped: string[] = [];
  for (const project of found.map((n) => join(config, 'projects', n))) {
    for (const id of list(project).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -'.jsonl'.length))) {
      if (!SESSION_ID.test(id)) skipped.push(id);
      else for (const kind of PER_SESSION_DIRS) rmSync(join(config, kind, id), REMOVE);
    }
    rmSync(project, REMOVE);
  }
  return skipped.length ? `session id の形でないので、${PER_SESSION_DIRS.join('・')} は消していません: ${skipped.join('、')}` : undefined;
};

/** この回が残したものを片付け、残したものと片付けられなかったものを文で返す。 */
export const cleanupRun = async (t: CleanupTarget, deps: CleanupDeps = {}): Promise<string[]> => {
  const checked = checkWork(t);
  if ('problem' in checked) return [checked.problem];
  const work = checked.real;
  const target = { ...t, work };
  const notes: string[] = [];
  const attempt = async (what: string, fn: () => Promise<string | undefined> | string | undefined): Promise<void> => {
    try {
      const note = await fn();
      if (note) notes.push(note);
    } catch (e) {
      notes.push(`${what}を片付けられませんでした: ${(e as Error).message}`);
    }
  };
  for (const r of readSessionRecords(t.platform).filter((r) => inWork(target, r.cwd))) await attempt(`pid ${r.pid} の記録`, () => removeRecord(target, r, deps));
  if (t.keep) return [...notes, `作業場と会話ログを残しました: ${work}`];
  await attempt('会話ログ', () => removeTranscripts(target, [t.work, work]));
  // 足したアカウントのサインインは、人間が /logout するまで置き場所を残す。
  const accounts = join(work, 'data', 'accounts');
  if (list(accounts).length) return [...notes, `足したアカウントが残っています。/logout してから ${work} を消してください: ${accounts}`];
  await attempt('作業場', () => void rmSync(work, REMOVE));
  return notes;
};
