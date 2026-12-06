// OS の差をここに閉じ込める。ほかのファイルは process.platform を見ない。
// どの関数も OS と環境を引数で受けるので、Mac の実装も Windows の上でテストできる。
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

export type Os = 'win32' | 'darwin' | 'linux';

export type PlatformEnv = { os: Os; env: Record<string, string | undefined>; home: string };

/** 動いている OS と環境。テストは自分で組んだ PlatformEnv を渡す。 */
export const currentPlatform = (): PlatformEnv => ({ os: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux', env: process.env, home: homedir() });

const pathOf = (os: Os) => (os === 'win32' ? win32 : posix);

/** Claude Code の設定の場所。CLAUDE_CONFIG_DIR が無ければ ~/.claude。 */
export const claudeConfigDir = (p: PlatformEnv): string => p.env.CLAUDE_CONFIG_DIR || pathOf(p.os).join(p.home, '.claude');

const MAX_DIR_NAME = 200;

// 符号付き 32 bit の積み上げ。長い名前の末尾に付ける識別子になる（Claude Code の実装に合わせた推定。外れても findTranscript が探す）。
const shortHash = (text: string): string => {
  let hash = 0;
  for (const ch of text) hash = ((hash << 5) - hash + ch.codePointAt(0)!) | 0;
  return Math.abs(hash).toString(36);
};

/** 会話ログのディレクトリ名。CLAUDE_CODE_PROJECT_DIR_NAME が勝ち、無ければ英数字以外を - に替え、200 字を超えたら切って hash を付ける。 */
export const projectDirName = (cwd: string, env: Record<string, string | undefined> = {}): string => {
  if (env.CLAUDE_CODE_PROJECT_DIR_NAME) return env.CLAUDE_CODE_PROJECT_DIR_NAME;
  const name = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  return name.length <= MAX_DIR_NAME ? name : `${name.slice(0, MAX_DIR_NAME)}-${shortHash(cwd)}`;
};

/** 会話ログの置かれるはずの場所。長いパスでは Claude Code が名前を縮めるので、無ければ findTranscript で探す。 */
export const transcriptPathFor = (p: PlatformEnv, cwd: string, claudeSessionId: string): string =>
  pathOf(p.os).join(claudeConfigDir(p), 'projects', projectDirName(cwd, p.env), `${claudeSessionId}.jsonl`);

/** 会話ログを探す。まず作業ディレクトリから作った場所を見て、無ければ projects の下を 1 段だけ探す。 */
export const findTranscript = (p: PlatformEnv, cwd: string, claudeSessionId: string, exists: (path: string) => boolean = existsSync, list: (dir: string) => string[] = safeList): string | undefined => {
  const guess = transcriptPathFor(p, cwd, claudeSessionId);
  if (exists(guess)) return guess;
  const root = pathOf(p.os).join(claudeConfigDir(p), 'projects');
  for (const dir of list(root)) {
    const path = pathOf(p.os).join(root, dir, `${claudeSessionId}.jsonl`);
    if (exists(path)) return path;
  }
  return undefined;
};

const safeList = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** PATH の claude の実体。見つからなければ undefined。 */
export const resolveClaudeExecutable = (p: PlatformEnv, exists: (path: string) => boolean = existsSync): string | undefined => {
  const delimiter = p.os === 'win32' ? ';' : ':';
  const dirs = (p.env.PATH ?? p.env.Path ?? '').split(delimiter).filter(Boolean);
  // .cmd や .bat は子プロセスとして直に起動できないので、Windows では .exe だけを探す。
  const name = p.os === 'win32' ? 'claude.exe' : 'claude';
  return dirs.map((dir) => pathOf(p.os).join(dir, name)).find((path) => exists(path));
};

/**
 * 会話ログの場所を決める。記録済みの場所にログがあればそれを返す（フックが渡すパスで上書きしない）。
 * 無ければ作業ディレクトリ（worktree に入った後の cwd を含む）から作った場所と projects の下を探し、最後にフックのパスを使う。
 */
export const resolveTranscriptPath = (
  p: PlatformEnv,
  input: { cwds: string[]; claudeSessionId: string; recorded?: string; hookPath?: string },
  exists: (path: string) => boolean = existsSync,
  list: (dir: string) => string[] = safeList,
): string | undefined => {
  if (input.recorded && exists(input.recorded)) return input.recorded;
  for (const cwd of input.cwds) {
    const found = findTranscript(p, cwd, input.claudeSessionId, exists, list);
    if (found) return found;
  }
  if (input.hookPath && exists(input.hookPath)) return input.hookPath;
  return input.recorded;
};

/** コマンドを非同期に実行して標準出力を返す。execFile は待たずに戻るので、呼んだスレッドを止めない。 */
export type RunCommand = (file: string, args: string[]) => Promise<string>;

export const runCommand: RunCommand = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

export type ProcessIdentity = { pid: number; startedAtMs: number };

// PID の再利用と区別するための許容。OS ごとに開始時刻の丸めが違う（ps の経過秒は秒単位）。
const START_TOLERANCE_MS = 2_000;

const parseTime = (out: string): number | undefined => {
  const ms = Date.parse(out.trim());
  return Number.isNaN(ms) ? undefined : ms;
};

const parseElapsed = (out: string, nowMs: number): number | undefined => {
  const sec = Number(out.trim());
  return out.trim() !== '' && Number.isFinite(sec) ? nowMs - sec * 1000 : undefined;
};

/** プロセスの開始時刻（epoch ms）。生きていなければ undefined。now はテストが差し替える。 */
export const processStartTime = async (p: PlatformEnv, pid: number, run: RunCommand = runCommand, now: () => number = Date.now): Promise<number | undefined> => {
  try {
    if (p.os === 'win32') {
      const script = `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`;
      return parseTime(await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]));
    }
    // lstart はロケールで書式が変わるので、起動からの経過秒（etimes）から引く。
    return parseElapsed(await run('ps', ['-o', 'etimes=', '-p', String(pid)]), now());
  } catch {
    return undefined;
  }
};

/** 記録した PID と開始時刻が、今動いているプロセスと同じか。PID が別のプロセスに再利用されていれば false。 */
export const isSameProcess = async (p: PlatformEnv, identity: ProcessIdentity, run: RunCommand = runCommand, now: () => number = Date.now): Promise<boolean> => {
  const started = await processStartTime(p, identity.pid, run, now);
  return started !== undefined && Math.abs(started - identity.startedAtMs) <= START_TOLERANCE_MS;
};

export type KillDeps = { run?: RunCommand; kill?: (pid: number, signal: NodeJS.Signals) => void };

/** プロセスの木ごと止める。Windows は taskkill /T /F、それ以外はプロセスグループ（-pid）へ SIGKILL。 */
export const killProcessTree = async (p: PlatformEnv, pid: number, deps: KillDeps = {}): Promise<void> => {
  if (p.os === 'win32') {
    await (deps.run ?? runCommand)('taskkill', ['/PID', String(pid), '/T', '/F']);
    return;
  }
  (deps.kill ?? process.kill)(-pid, 'SIGKILL');
};

/**
 * 自動テストと sandbox が、人間の Claude Code の置き場所を読まないための守り。
 * CLAUDE_CONFIG_DIR と CLAUDE_SECURESTORAGE_CONFIG_DIR の両方が指定され、どちらもホームの .claude（とその下）を指していなければ undefined、そうでなければ理由を返す。
 * realpath は実体のパスを返す関数で、シンボリックリンクやジャンクションで本物を指していても見抜く。
 */
export const isolationProblem = (p: PlatformEnv, realpath: (path: string) => string = (x) => x): string | undefined => {
  const path = pathOf(p.os);
  const fold = (x: string): string => (p.os === 'win32' ? x.toLowerCase() : x);
  const real = fold(path.resolve(realpath(path.join(p.home, '.claude'))));
  for (const name of ['CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR'] as const) {
    const dir = p.env[name];
    if (!dir) return `${name} が一時ディレクトリを指していません`;
    const target = fold(path.resolve(realpath(dir)));
    if (target === real || target.startsWith(real + path.sep)) return `${name} が本物の置き場所（${dir}）を指しています`;
  }
  return undefined;
};

// 親のセッションに結び付く値。子へ渡すと、子が親の入れ子や同一セッションと誤認する。
const PARENT_SESSION_VARS = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_PID'];

/** 親のセッションに結び付く環境変数を外す。設計書に定めが無いので、子へは渡さない方針にしている。 */
export const stripParentSessionEnv = (env: Record<string, string | undefined>): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !PARENT_SESSION_VARS.includes(key)));
