// OS の差をここに閉じ込める。ほかのファイルは process.platform を見ない。
// どの関数も OS と環境を引数で受けるので、Mac の実装も Windows の上でテストできる。
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

export type Os = 'win32' | 'darwin' | 'linux';

export type PlatformEnv = { os: Os; env: Record<string, string | undefined>; home: string };

/** 動いている OS と環境。テストは自分で組んだ PlatformEnv を渡す。 */
export const currentPlatform = (): PlatformEnv => ({ os: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux', env: process.env, home: homedir() });

const pathOf = (os: Os) => (os === 'win32' ? win32 : posix);

/** Claude Code の設定の場所。CLAUDE_CONFIG_DIR が無ければ ~/.claude。 */
export const claudeConfigDir = (p: PlatformEnv): string => p.env.CLAUDE_CONFIG_DIR || pathOf(p.os).join(p.home, '.claude');

/** Claude Code に効く環境変数の値。起動の環境と、利用者の settings.json の env を見る。プロジェクトの設定にだけある値は分からない。 */
export const claudeEnvValue = (p: PlatformEnv, name: string, read: (path: string) => string = (f) => readFileSync(f, 'utf8')): string | undefined => {
  try {
    const settings = JSON.parse(read(pathOf(p.os).join(claudeConfigDir(p), 'settings.json'))) as { env?: Record<string, unknown> } | null;
    const value = settings?.env?.[name];
    if (value !== undefined) return String(value);
  } catch {
    // 設定ファイルが無いか読めなければ、起動の環境だけで決める。
  }
  return p.env[name];
};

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

/** コマンドを非同期に実行して標準出力を返す。execFile は待たずに戻るので、呼んだスレッドを止めない。env は今の環境に足す。 */
export type RunCommand = (file: string, args: string[], opts?: { timeoutMs?: number; cwd?: string; env?: Record<string, string>; maxBuffer?: number }) => Promise<string>;

const RUN_TIMEOUT_MS = 10_000;

export const runCommand: RunCommand = (file, args, opts) =>
  new Promise((resolve, reject) => {
    const extra = { ...(opts?.cwd ? { cwd: opts.cwd } : {}), ...(opts?.env ? { env: { ...process.env, ...opts.env } } : {}), ...(opts?.maxBuffer ? { maxBuffer: opts.maxBuffer } : {}) };
    execFile(file, args, { windowsHide: true, timeout: opts?.timeoutMs ?? RUN_TIMEOUT_MS, ...extra }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

/**
 * git を作業フォルダで実行する。GIT_OPTIONAL_LOCKS=0 は、会話が同じフォルダで git を使っている間に index の lock を取り合わないため（VS Code と同じ）。
 * Windows でも git.exe は PATH から execFile で起動できるので、OS で分けない。
 */
export const runGit = (cwd: string, args: string[], run: RunCommand = runCommand): Promise<string> =>
  run('git', ['-c', 'core.quotepath=off', ...args], { cwd, env: { GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: GIT_MAX_BUFFER, timeoutMs: GIT_TIMEOUT_MS });

// 大きな差分の全文を受けられる上限。画面に出す行数はサーバーが別に切る。
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const GIT_TIMEOUT_MS = 20_000;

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

/** 同じ作業フォルダかを比べるキー。Windows は大文字と小文字の違いと区切りの書き方を同じとみなす。 */
export const dirKey = (p: PlatformEnv, dir: string): string => {
  const full = pathOf(p.os).resolve(dir);
  return p.os === 'win32' ? full.toLowerCase() : full;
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

// ─── 見るだけのセッション: セッション記録、生死、止まり終え、OS の端末 ─────────────

/** Claude Code が動いている間だけ置くセッション記録（CLAUDE_CONFIG_DIR/sessions/<pid>.json）のうち、使う分。 */
export type SessionRecord = { pid: number; sessionId: string; cwd: string; status?: string; kind?: string; entrypoint?: string; name?: string; startedAtMs?: number; updatedAt: number };

// Windows の procStart は FILETIME（1601 年からの 100 ナノ秒）で、OS のプロセスの開始時刻そのもの。
const FILETIME_EPOCH_MS = 11_644_473_600_000;
const FILETIME_PER_MS = 10_000n;

const startOfRecord = (p: PlatformEnv, r: Record<string, unknown>): number | undefined => {
  if (p.os === 'win32' && typeof r.procStart === 'string' && /^\d+$/.test(r.procStart)) return Number(BigInt(r.procStart) / FILETIME_PER_MS) - FILETIME_EPOCH_MS;
  return typeof r.startedAt === 'number' ? r.startedAt : undefined;
};

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** セッション記録を読む。形が違えば undefined。 */
export const parseSessionRecord = (p: PlatformEnv, raw: unknown): SessionRecord | undefined => {
  const r = raw as Record<string, unknown> | null;
  if (typeof r?.sessionId !== 'string' || typeof r.pid !== 'number' || typeof r.cwd !== 'string') return undefined;
  return {
    pid: r.pid,
    sessionId: r.sessionId,
    cwd: r.cwd,
    status: str(r.status),
    kind: str(r.kind),
    entrypoint: str(r.entrypoint),
    name: str(r.name),
    startedAtMs: startOfRecord(p, r),
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0,
  };
};

export const sessionRecordsDir = (p: PlatformEnv): string => pathOf(p.os).join(claudeConfigDir(p), 'sessions');

/**
 * セッション記録を全部読み、読めなかったファイルの数を添える。生きているかは見ない（isPidAlive か isRecordAlive で確かめる）。
 * Claude Code は動いている間も記録を書き直すので、書き途中のファイルは読めない。引き取りはそれを止まったとみなさない。
 */
export const readSessionRecordsDetailed = (p: PlatformEnv, list: (dir: string) => string[] = safeList, read: (path: string) => string = (f) => readFileSync(f, 'utf8')): { records: SessionRecord[]; unreadable: number } => {
  const dir = sessionRecordsDir(p);
  const records: SessionRecord[] = [];
  let unreadable = 0;
  for (const f of list(dir).filter((x) => x.endsWith('.json'))) {
    try {
      const r = parseSessionRecord(p, JSON.parse(read(pathOf(p.os).join(dir, f))));
      if (r) records.push(r);
      else unreadable++;
    } catch (e) {
      // 読む間に消えたファイルは、止まったプロセスの記録なので数えない。
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') unreadable++;
    }
  }
  return { records, unreadable };
};

/** セッション記録を全部読む。読めないファイルは飛ばす（一覧の表示用）。 */
export const readSessionRecords = (p: PlatformEnv, list?: (dir: string) => string[], read?: (path: string) => string): SessionRecord[] => readSessionRecordsDetailed(p, list, read).records;

/** PID が居るか。シグナル 0 はどの OS でも送らずに確かめるだけになる。権限が無くて送れないのも居るということ。 */
export const isPidAlive = (pid: number, kill: (pid: number, signal: 0) => void = process.kill): boolean => {
  try {
    kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

// 記録の開始時刻は OS の値と少しずれうる（Mac は Claude Code が書いた時刻）。PID の再利用を見分けるには十分な幅にする。
const RECORD_START_TOLERANCE_MS = 10_000;

type Kill = (pid: number, signal: 0) => void;

/**
 * 記録のプロセスがまだ動いているか。居ないと言えるのはシグナル 0 が ESRCH を返したときと、開始時刻が違う（PID の再利用）ときだけ。
 * 開始時刻の問い合わせが失敗しても（混んだ PC の PowerShell の時間切れなど）、止まったとはみなさない。引き取りで書き手を 2 つにしないため。
 */
export const isRecordAlive = async (p: PlatformEnv, r: Pick<SessionRecord, 'pid' | 'startedAtMs'>, run: RunCommand = runCommand, now: () => number = Date.now, kill: Kill = process.kill): Promise<boolean> =>
  (await recordLiveness(p, r, run, now, kill)).alive;

/** 生死の判定と、その材料。引き取りを断った・通した理由を後から切り分けるために残す。 */
export type RecordLiveness = { pid: number; alive: boolean; signal: boolean; startedAtMs?: number; osStartMs?: number };

/** 生死の規則。シグナル 0 が ESRCH なら居ない。開始時刻が分からなければ居る。分かって記録と大きく違えば PID の再利用。 */
const judgeRecord = async (r: Pick<SessionRecord, 'pid' | 'startedAtMs'>, kill: Kill, startOf: (pid: number) => Promise<number | undefined>): Promise<RecordLiveness> => {
  const base = { pid: r.pid, ...(r.startedAtMs === undefined ? {} : { startedAtMs: r.startedAtMs }) };
  if (!isPidAlive(r.pid, kill)) return { ...base, alive: false, signal: false };
  const osStartMs = await startOf(r.pid);
  if (osStartMs === undefined) return { ...base, alive: true, signal: true };
  const alive = r.startedAtMs === undefined || Math.abs(osStartMs - r.startedAtMs) <= RECORD_START_TOLERANCE_MS;
  return { ...base, alive, signal: true, osStartMs };
};

/** 記録 1 件の生死と材料。 */
export const recordLiveness = (p: PlatformEnv, r: Pick<SessionRecord, 'pid' | 'startedAtMs'>, run: RunCommand = runCommand, now: () => number = Date.now, kill: Kill = process.kill): Promise<RecordLiveness> =>
  judgeRecord(r, kill, (pid) => processStartTime(p, pid, run, now));

/**
 * 一覧の「端末で動いている」と引き取りの判定が同じ答えを返すよう、両方が使う判定。recordLiveness と同じ規則で、
 * OS の開始時刻を PID ごとに覚える（同じ PID の開始時刻は変わらない）。一覧を読み直すたびに PowerShell を起動しないため。
 */
export const createLivenessJudge = (p: PlatformEnv, run: RunCommand = runCommand, now: () => number = Date.now, kill: Kill = process.kill) => {
  const starts = new Map<number, number>();
  return async (r: Pick<SessionRecord, 'pid' | 'startedAtMs'>): Promise<RecordLiveness> => {
    const got = await judgeRecord(r, kill, async (pid) => {
      const known = starts.get(pid);
      if (known !== undefined) return known;
      const s = await processStartTime(p, pid, run, now);
      if (s !== undefined) starts.set(pid, s);
      return s;
    });
    // 居なくなった PID は、別のプロセスに再利用されうるので忘れる。
    if (!got.signal) starts.delete(r.pid);
    return got;
  };
};

export type LivenessJudge = ReturnType<typeof createLivenessJudge>;

// UUID の文字だけ。コマンドの引数に埋め込むので、ほかの文字を含む id では問い合わせない。
const SESSION_ID = /^[0-9a-fA-F-]+$/;
// 端末の claude の実体。Windows Terminal の窓のプロセスも同じ引数を持つことがあるので、claude を動かす実行ファイルに絞る。
const CLAUDE_PROCESS = /(^|[\\/])(claude|node|bun)(\.exe)?$/i;

/** その session id を `--resume` で開いているプロセスの PID を数える問い合わせ。 */
export const resumersCommand = (p: PlatformEnv, claudeSessionId: string): { file: string; args: string[] } => {
  if (p.os === 'win32') {
    const script = `Get-CimInstance Win32_Process -Filter "CommandLine like '%--resume ${claudeSessionId}%'" | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`;
    return { file: 'powershell', args: ['-NoProfile', '-NonInteractive', '-Command', script] };
  }
  return { file: 'ps', args: ['-axo', 'pid=,args='] };
};

/**
 * その session id を `--resume` で開いている claude の PID。端末が記録を書く前や書き直している間も、プロセスそのものから見つける。
 * 問い合わせに失敗したら undefined（呼び手は動いているかもしれないとみなす）。
 */
export const resumingPids = async (p: PlatformEnv, claudeSessionId: string, run: RunCommand = runCommand, self: number = process.pid): Promise<number[] | undefined> => {
  if (!SESSION_ID.test(claudeSessionId)) return [];
  const cmd = resumersCommand(p, claudeSessionId);
  let out: string;
  try {
    out = await run(cmd.file, cmd.args);
  } catch {
    return undefined;
  }
  const pids: number[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!m) continue;
    const [pid, rest] = [Number(m[1]), m[2]];
    const exe = p.os === 'win32' ? rest.trim() : (rest.split(/\s+/)[0] ?? '');
    if (pid === self || !CLAUDE_PROCESS.test(exe)) continue;
    if (p.os !== 'win32' && !new RegExp(`--resume[ =]${claudeSessionId}(\\s|$)`).test(rest)) continue;
    pids.push(pid);
  }
  return pids;
};

/** プロセスの終わりを OS に待たせるコマンド。時刻で問い合わせを繰り返さず、終わった時点で戻る。 */
export const waitExitCommand = (p: PlatformEnv, pid: number, timeoutMs: number): { file: string; args: string[] } => {
  if (p.os === 'win32') return { file: 'powershell', args: ['-NoProfile', '-NonInteractive', '-Command', `Wait-Process -Id ${pid} -Timeout ${Math.max(1, Math.ceil(timeoutMs / 1000))} -ErrorAction SilentlyContinue`] };
  if (p.os === 'darwin') return { file: 'caffeinate', args: ['-w', String(pid)] };
  return { file: 'tail', args: [`--pid=${pid}`, '-f', '/dev/null'] };
};

// 待つコマンド自体の起動にかかる分。Wait-Process の時間切れより先に execFile が切らないための余裕。
const WAIT_SLACK_MS = 5_000;

/** 記録のプロセスが止まり終えるまで、timeoutMs まで待つ。止まり終えたら true。 */
export const waitForExit = async (p: PlatformEnv, r: Pick<SessionRecord, 'pid' | 'startedAtMs'>, timeoutMs: number, run: RunCommand = runCommand, now: () => number = Date.now, kill: Kill = process.kill): Promise<boolean> => {
  if (!(await isRecordAlive(p, r, run, now, kill))) return true;
  const cmd = waitExitCommand(p, r.pid, timeoutMs);
  // 時間切れでコマンドが切られても、最後の確かめで決める。
  await run(cmd.file, cmd.args, { timeoutMs: p.os === 'win32' ? timeoutMs + WAIT_SLACK_MS : timeoutMs }).catch(() => undefined);
  return !(await isRecordAlive(p, r, run, now, kill));
};

/** sh の 1 語にする。 */
const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** AppleScript の文字列にする。 */
const appleQuote = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * OS の端末を開く起動の中身。JSON にできる値だけなので、サーバーが組み立て、前面にいるホストのプロセスが起動できる。
 * unsetEnv は起動の環境から外す変数（親のセッションに結び付く値）。
 */
export type OsTerminalLaunch = { file: string; args: string[]; cwd: string; unsetEnv: string[] };

/**
 * OS の端末で `claude --resume <id>` を開くコマンド。扱えない OS なら undefined。
 * Windows は VS Code の「外部ターミナルで開く」と同じく `cmd /c start` を通す。start（ShellExecute）は、前面のプロセスから呼ばれたとき
 * 開いた窓に前面へ出る権利を渡す。最初の語が引用符付きだと start は窓の題名とみなすので、空白を含むパスは 2 度並べる（VS Code と同じ）。
 * 作業ディレクトリは start の /D ではなく起動の cwd で渡す（引用符付きの /D の値を題名と取り違えないため）。
 */
export const osTerminalCommand = (p: PlatformEnv, opts: { cwd: string; claudeSessionId: string }, exists: (path: string) => boolean = existsSync): OsTerminalLaunch | undefined => {
  const claude = resolveClaudeExecutable(p, exists) ?? 'claude';
  if (p.os === 'win32') {
    const dirs = [...(p.env.PATH ?? p.env.Path ?? '').split(';').filter(Boolean), ...(p.env.LOCALAPPDATA ? [win32.join(p.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps')] : [])];
    const wt = dirs.map((d) => win32.join(d, 'wt.exe')).find((f) => exists(f));
    const program = wt ? [wt, '-d', opts.cwd, claude, '--resume', opts.claudeSessionId] : [claude, '--resume', opts.claudeSessionId];
    const title = program[0].includes(' ') ? [program[0]] : [];
    return { file: p.env.COMSPEC || p.env.ComSpec || 'cmd.exe', args: ['/c', 'start', ...title, ...program], cwd: opts.cwd, unsetEnv: PARENT_SESSION_VARS };
  }
  if (p.os === 'darwin') {
    // activate は Terminal.app を前に出す。Mac には Windows のような前面の制限が無い。
    const line = `cd ${shellQuote(opts.cwd)} && ${shellQuote(claude)} --resume ${shellQuote(opts.claudeSessionId)}`;
    return { file: 'osascript', args: ['-e', `tell application "Terminal" to do script ${appleQuote(line)}`, '-e', 'tell application "Terminal" to activate'], cwd: opts.cwd, unsetEnv: PARENT_SESSION_VARS };
  }
  return undefined;
};

/** 起動の環境から unsetEnv を外す。 */
export const launchEnv = (env: Record<string, string | undefined>, launch: Pick<OsTerminalLaunch, 'unsetEnv'>): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !launch.unsetEnv.includes(key)));

export type Spawner = (file: string, args: string[], opts: { cwd: string; env: Record<string, string | undefined> }) => Promise<void>;

/** 切り離して起動する。durun-os のサーバーが止まっても、端末は残る。 */
const spawnDetached: Spawner = (file, args, opts) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });

/** OS の端末で会話を続ける。親のセッションに結び付く環境変数は渡さない。 */
export const openOsTerminal = async (p: PlatformEnv, opts: { cwd: string; claudeSessionId: string }, deps: { spawn?: Spawner; exists?: (path: string) => boolean } = {}): Promise<void> => {
  const cmd = osTerminalCommand(p, opts, deps.exists);
  if (!cmd) throw new Error('この OS の端末はまだ扱えません');
  await (deps.spawn ?? spawnDetached)(cmd.file, cmd.args, { cwd: cmd.cwd, env: launchEnv(p.env, cmd) });
};

// ─── durun-os の端末 ─────────────────────────────────────────────

/** 素の端末で開くシェル。Windows は COMSPEC（既定の cmd.exe）、Mac と Linux はログインシェル。 */
export const defaultShell = (p: PlatformEnv): { file: string; args: string[] } => {
  if (p.os === 'win32') return { file: p.env.COMSPEC || p.env.ComSpec || 'cmd.exe', args: [] };
  return { file: p.env.SHELL || (p.os === 'darwin' ? '/bin/zsh' : '/bin/bash'), args: ['-l'] };
};
