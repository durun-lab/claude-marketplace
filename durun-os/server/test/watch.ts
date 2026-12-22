import type { DriverEvent } from '@durun-os/claude-link/driver';

/** テストで、時間ではなく出来事を待つための道具。 */

/** changed を出来事（差分、起動、発言、停止）のたびに呼ぶと、until は done が成り立った時点で進む。 */
export const createWatch = () => {
  const watchers = new Set<() => void>();
  const changed = (): void => watchers.forEach((check) => queueMicrotask(check));
  const until = (done: () => boolean): Promise<void> =>
    new Promise((resolve) => {
      const check = (): void => {
        if (!done() || !watchers.delete(check)) return;
        resolve();
      };
      watchers.add(check);
      check();
    });
  return { changed, until };
};

/** 積まれた処理を 1 巡させる。ファイルの読み書きとタイマーを挟まない処理は、これで済んでいる。 */
export const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

/** 偽の driver の出来事の口。Claude Code は受け取った発言をストリームに返してからターンを終えるので、result の前に sent を accepted で返す。 */
export const echoing =
  (on: (e: DriverEvent) => void, sent: { uuid: string }[]) =>
  (e: DriverEvent): void => {
    if (e.kind === 'result') for (const m of sent) on({ kind: 'accepted', uuid: m.uuid });
    on(e);
  };
