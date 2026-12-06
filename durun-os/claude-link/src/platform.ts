// OS の差をここに閉じ込める。ほかのファイルは process.platform を見ない。
// どの関数も OS と環境を引数で受けるので、Mac の実装も Windows の上でテストできる。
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

/** 会話ログのディレクトリ名。Claude Code は作業ディレクトリの英数字以外を - に替えて作る。 */
export const projectDirName = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-');

/** 会話ログの置かれるはずの場所。長いパスでは Claude Code が名前を縮めるので、無ければ findTranscript で探す。 */
export const transcriptPathFor = (p: PlatformEnv, cwd: string, claudeSessionId: string): string =>
  pathOf(p.os).join(claudeConfigDir(p), 'projects', projectDirName(cwd), `${claudeSessionId}.jsonl`);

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
