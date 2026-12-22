// アプリに渡す ctx.host.pty。出力は資源 pty/<id> の購読（全量は覚えている末尾、差分は続き）、入力は HTTP でホストの link を通す。
import type { PtyHost, PtyListener, ResourceWatcher, Unwatch } from '@durun-os/sdk';
import type { PtyLink } from './types.ts';

/** サーバーの資源 pty/<id> の形（server/src/protocol.ts の PtySnapshot と PtyPatch と同じ）。 */
type Snapshot = { output: string; alive: boolean; exitCode?: number };
type Patch = { data?: string; exit?: number };

/** pty を持てるアプリ。端末は任意のコマンドを実行できるので、宣言しても端末のアプリ以外には渡さない。 */
export const PTY_APP = 'terminal';

type Resources ={ watch: (resource: string, w: ResourceWatcher<unknown, unknown>) => Unwatch };

/** 資源の全量と差分を、端末の受け手（data、exit、reset）に写す。全量を受けるたびに画面を消して末尾から描き直す。 */
export const ptyWatcher = (on: PtyListener): ResourceWatcher<Snapshot, Patch> => {
  let exited = false;
  const exit = (code: number): void => {
    if (exited) return;
    exited = true;
    on.exit(code);
  };
  return {
    snapshot: (s) => {
      on.reset?.();
      if (s.output) on.data(s.output);
      if (!s.alive) exit(s.exitCode ?? 0);
    },
    delta: (p) => {
      if (p.data) on.data(p.data);
      if (p.exit !== undefined) exit(p.exit);
    },
  };
};

export const ptyHost = (link: PtyLink, resources: Resources): PtyHost => {
  // HTTP の要求は並べると追い越すので、端末ごとに前の書き込みが終わってから送る。キー入力の順を崩さないため。
  const chains = new Map<string, Promise<void>>();
  const inOrder = (id: string, send: () => Promise<void>): void => {
    // 失敗は端末が止まった後なので捨てる（止まったことは exit で届く）。
    const next = (chains.get(id) ?? Promise.resolve()).then(send).catch(() => undefined);
    chains.set(id, next);
  };
  return {
    list: link.list,
    open: link.open,
    attach: (id, on) => resources.watch(`pty/${id}`, ptyWatcher(on) as ResourceWatcher<unknown, unknown>),
    write: (id, data) => inOrder(id, () => link.write(id, data)),
    resize: (id, cols, rows) => inOrder(id, () => link.resize(id, cols, rows)),
    kill: link.kill,
  };
};
