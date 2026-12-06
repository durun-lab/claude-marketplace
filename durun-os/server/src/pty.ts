// 本物の端末のプロセス（node-pty）。Windows は ConPTY、Mac は forkpty を node-pty が選ぶ。
import { spawn } from 'node-pty';
import type { PtySpawn } from './terminals.ts';

/** 値が undefined の環境変数は node-pty に渡せないので外す。 */
const cleanEnv = (env: Record<string, string | undefined>): Record<string, string> => Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));

export const spawnPty: PtySpawn = (file, args, opts) => {
  const p = spawn(file, args, { name: 'xterm-256color', cols: opts.cols, rows: opts.rows, cwd: opts.cwd, env: cleanEnv(opts.env) });
  return {
    pid: p.pid,
    onData: (fn) => void p.onData(fn),
    onExit: (fn) => void p.onExit((e) => fn(e.exitCode)),
    write: (data) => p.write(data),
    resize: (cols, rows) => p.resize(cols, rows),
    kill: () => p.kill(),
  };
};
