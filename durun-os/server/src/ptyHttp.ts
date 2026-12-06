// durun-os の端末の HTTP の口。出力はバスの資源 pty/<id> で流し、ここは開く・書く・大きさ・止めるだけを受ける。
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { defaultShell, type PlatformEnv, stripParentSessionEnv } from '@durun-os/claude-link/platform';
import type { PtyInfo } from '@durun-os/sdk/sessions';
import { NotFound } from './conversationsControl.ts';
import { PTY_PATHS } from './protocol.ts';
import type { Terminals } from './terminals.ts';

type Reply = { status: number; body?: unknown };
type Size = { cols: number; rows: number };

/** 本文の cols と rows。どちらかが正の数でなければ undefined（既定の大きさで開く）。 */
export const sizeOf = (b: { cols?: unknown; rows?: unknown } | undefined): Size | undefined =>
  typeof b?.cols === 'number' && typeof b.rows === 'number' && b.cols > 0 && b.rows > 0 ? { cols: b.cols, rows: b.rows } : undefined;

const DEFAULT_SIZE: Size = { cols: 120, rows: 30 };

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

type Deps = {
  terminals: Terminals;
  platform: PlatformEnv;
  /** 会話を durun-os の端末で続ける。書き手の受け渡しは会話の書く経路が決める。 */
  release: (id: string, to: 'terminal', size?: Size) => Promise<PtyInfo | undefined>;
};

export const createPtyRoutes = ({ terminals, platform, release }: Deps) => {
  /** 素の端末。人間がそこで自分で起動した claude は、見るだけのセッションとして扱う。 */
  const openShell = (cwd: string | undefined, size: Size): PtyInfo => {
    const shell = defaultShell(platform);
    const dir = cwd && isDir(cwd) ? cwd : platform.home;
    return terminals.open({ ...shell, cwd: dir, env: stripParentSessionEnv(platform.env), ...size, title: basename(shell.file) });
  };

  const handle = async (method: string, path: string, body: () => Promise<unknown>): Promise<Reply | undefined> => {
    if (path === PTY_PATHS.root) {
      if (method === 'GET') return { status: 200, body: terminals.list() };
      if (method !== 'POST') return undefined;
      const b = (await body()) as { conversation?: unknown; cwd?: unknown; cols?: unknown; rows?: unknown } | undefined;
      const size = sizeOf(b) ?? DEFAULT_SIZE;
      if (typeof b?.conversation === 'string') {
        const info = await release(b.conversation, 'terminal', size);
        return info ? { status: 200, body: info } : { status: 409, body: { error: '端末を開けませんでした' } };
      }
      return { status: 200, body: openShell(typeof b?.cwd === 'string' ? b.cwd : undefined, size) };
    }
    const [id, op] = path.slice(PTY_PATHS.prefix.length).split('/').map(decodeURIComponent);
    if (method !== 'POST' || !terminals.get(id)) throw new NotFound(id);
    const b = (await body()) as { data?: unknown; cols?: unknown; rows?: unknown } | undefined;
    if (op === 'write') {
      if (typeof b?.data !== 'string') return { status: 400, body: { error: 'data が要ります' } };
      return { status: terminals.write(id, b.data) ? 204 : 409 };
    }
    if (op === 'resize') {
      const size = sizeOf(b);
      if (!size) return { status: 400, body: { error: 'cols と rows が要ります' } };
      return { status: terminals.resize(id, size.cols, size.rows) ? 204 : 409 };
    }
    if (op === 'kill') return { status: (await terminals.kill(id)) ? 204 : 404 };
    return undefined;
  };

  return { handle };
};
