// durun-os の端末のプロセス。サーバーが持ち、葉を閉じても生かす（VS Code の pty host、tmux の detach と同じ考え）。
// 出力の末尾を覚えておき、葉がつなぎ直したら資源 pty/<id> の全量として流し直してから、続きを差分で渡す。
import { randomUUID } from 'node:crypto';
import type { PtyInfo } from '@durun-os/sdk/sessions';
import type { Bus } from './bus.ts';
import type { PtyPatch, PtySnapshot } from './protocol.ts';

/** 端末のプロセスのうち、使う分。本物は node-pty（pty.ts）、テストは偽物を渡す。 */
export type PtyProcess = {
  pid: number;
  onData: (fn: (chunk: string) => void) => void;
  onExit: (fn: (code: number) => void) => void;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: () => void;
};
export type PtySpawn = (file: string, args: string[], opts: { cwd: string; env: Record<string, string | undefined>; cols: number; rows: number }) => PtyProcess;

export type OpenOptions = { file: string; args: string[]; cwd: string; env: Record<string, string | undefined>; cols: number; rows: number; title: string; conversation?: string };

/** 覚えておく出力の末尾。TUI の 1 画面を描き直すには十分で、端末を何本開いてもメモリを食い過ぎない。 */
const TAIL_CHARS = 1024 * 1024;
/** 細かく届く出力を、この間隔でまとめて 1 つの差分にする。 */
const FLUSH_MS = 8;
/** 止めてから exit が届くまで待つ上限。 */
const KILL_WAIT_MS = 5_000;
const MIN_SIZE = 2;

export const ptyResource = (id: string): string => `pty/${id}`;

/** 末尾 limit 文字に切る。行の途中から始めないよう、切った後の最初の改行までを捨てる。 */
export const trimTail = (text: string, limit: number): string => {
  if (text.length <= limit) return text;
  const cut = text.slice(text.length - limit);
  const nl = cut.indexOf('\n');
  return nl >= 0 && nl < cut.length - 1 ? cut.slice(nl + 1) : cut;
};

/** tail は覚えている末尾で、まだ差分で流していない pending も含む。全量は pending を除いて返し、pending は次の差分で届ける（二重に描かないため）。 */
type Term = { info: PtyInfo; proc: PtyProcess; tail: string; pending: string; timer?: NodeJS.Timeout; exited: Promise<number> };

type Deps = { bus: Bus; spawn: PtySpawn; newId?: () => string; tailChars?: number; flushMs?: number };

export const createTerminals = (deps: Deps) => {
  const newId = deps.newId ?? randomUUID;
  const limit = deps.tailChars ?? TAIL_CHARS;
  const flushMs = deps.flushMs ?? FLUSH_MS;
  const terms = new Map<string, Term>();
  const exitListeners: ((info: PtyInfo, pid: number) => void)[] = [];

  const flush = (t: Term): void => {
    clearTimeout(t.timer);
    t.timer = undefined;
    if (!t.pending) return;
    const data = t.pending;
    t.pending = '';
    deps.bus.publish(ptyResource(t.info.id), { data } satisfies PtyPatch);
  };

  const open = (o: OpenOptions): PtyInfo => {
    const proc = deps.spawn(o.file, o.args, { cwd: o.cwd, env: o.env, cols: Math.max(MIN_SIZE, o.cols), rows: Math.max(MIN_SIZE, o.rows) });
    const info: PtyInfo = { id: newId(), title: o.title, cwd: o.cwd, alive: true, ...(o.conversation ? { conversation: o.conversation } : {}) };
    let done: (code: number) => void = () => undefined;
    const t: Term = { info, proc, tail: '', pending: '', exited: new Promise((r) => (done = r)) };
    terms.set(info.id, t);
    deps.bus.defineResource(ptyResource(info.id), (): PtySnapshot => ({ output: t.tail.slice(0, Math.max(0, t.tail.length - t.pending.length)), alive: t.info.alive, ...(t.info.exitCode === undefined ? {} : { exitCode: t.info.exitCode }) }));
    proc.onData((chunk) => {
      t.tail = trimTail(t.tail + chunk, limit);
      t.pending += chunk;
      t.timer ??= setTimeout(() => flush(t), flushMs);
    });
    proc.onExit((code) => {
      flush(t);
      t.info = { ...t.info, alive: false, exitCode: code };
      deps.bus.publish(ptyResource(info.id), { exit: code } satisfies PtyPatch);
      done(code);
      for (const fn of exitListeners) fn(t.info, proc.pid);
    });
    return info;
  };

  const live = (id: string): Term | undefined => {
    const t = terms.get(id);
    return t?.info.alive ? t : undefined;
  };

  return {
    open,
    list: (): PtyInfo[] => [...terms.values()].map((t) => t.info),
    get: (id: string): PtyInfo | undefined => terms.get(id)?.info,
    pidOf: (id: string): number | undefined => terms.get(id)?.proc.pid,
    write: (id: string, data: string): boolean => {
      const t = live(id);
      if (t) t.proc.write(data);
      return t !== undefined;
    },
    resize: (id: string, cols: number, rows: number): boolean => {
      const t = live(id);
      if (t) t.proc.resize(Math.max(MIN_SIZE, Math.floor(cols)), Math.max(MIN_SIZE, Math.floor(rows)));
      return t !== undefined;
    },
    /** 動いていれば止めて exit を待つ。止まっていれば一覧から外す。 */
    kill: async (id: string): Promise<boolean> => {
      const t = terms.get(id);
      if (!t) return false;
      if (!t.info.alive) return terms.delete(id);
      t.proc.kill();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([t.exited, new Promise((r) => (timer = setTimeout(r, KILL_WAIT_MS)))]);
      clearTimeout(timer);
      return true;
    },
    /** 端末のプロセスが終わったら呼ぶ。pid は終わったプロセスの id。 */
    onExit: (fn: (info: PtyInfo, pid: number) => void): void => void exitListeners.push(fn),
    /** サーバーを止めるとき。子プロセスを残さない。 */
    closeAll: (): void => {
      for (const t of terms.values()) if (t.info.alive) t.proc.kill();
    },
  };
};

export type Terminals = ReturnType<typeof createTerminals>;
