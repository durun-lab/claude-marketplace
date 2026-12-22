// 会話ごとのコンテキストウィンドウの使用量。動いている会話はストリームの値を、ほかは会話ログの末尾から読んだ値を持つ。
// 読む経路なので claude を起動しない。claude-link からは transcript と platform だけを import する（テストで確かめる）。
import { is1mContextDisabled, type PlatformEnv } from '@durun-os/claude-link/platform';
import { readContextWindow } from '@durun-os/claude-link/transcript';
import type { ContextWindow, Conversation } from '@durun-os/sdk/sessions';
import type { ConversationRow } from './conversationStore.ts';

type Deps = {
  platform: PlatformEnv;
  rowOf: (id: string) => ConversationRow | undefined;
  transcriptOf: (row: ConversationRow) => string | undefined;
  leafOf: (row: ConversationRow) => string | undefined;
  /** 持つセッションのプロセスが動いているか。動いている間は、届いた値を会話ログの値で上書きしない。 */
  running: (id: string) => boolean;
};

const same = (a: ContextWindow | undefined, b: ContextWindow | undefined): boolean => a?.used === b?.used && a?.size === b?.size;

export const createContextWindows = (deps: Deps) => {
  const values = new Map<string, ContextWindow>();
  const streamed = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  /** 変わったら真。 */
  const put = (id: string, value: ContextWindow | undefined): boolean => {
    if (same(values.get(id), value)) return false;
    if (value) values.set(id, value);
    else values.delete(id);
    return true;
  };

  const read = async (ids: string[]): Promise<string[]> => {
    const disable1m = is1mContextDisabled(deps.platform);
    const changed: string[] = [];
    for (const id of ids) {
      const row = deps.rowOf(id);
      const leaf = row && deps.leafOf(row);
      const value = row && (await readContextWindow(deps.transcriptOf(row), { disable1m, ...(leaf ? { leaf } : {}) }));
      // 読んでいる間にストリームの値が届いていたら、そちらが新しい。
      if (!streamed.has(id) && put(id, value)) changed.push(id);
    }
    return changed;
  };

  return {
    /** 会話の値に使用量を足す。分からなければ何も足さない。 */
    withWindow: (c: Conversation): Conversation => {
      const value = values.get(c.id);
      return value ? { ...c, contextWindow: value } : c;
    },
    /** ストリームから届いた値を当てる。undefined は、compact や clear の後でまだ応答が無いこと。変わったら真を返す。 */
    observe: (id: string, value: ContextWindow | undefined): boolean => {
      streamed.add(id);
      return put(id, value);
    },
    /** 会話ログから読み直し、値の変わった会話の id を返す。 */
    refresh: (ids: string[]): Promise<string[]> => {
      const targets = ids.filter((id) => !(streamed.has(id) && deps.running(id)));
      for (const id of targets) streamed.delete(id);
      if (!targets.length) return Promise.resolve([]);
      const run = queue.then(() => read(targets)).catch(() => []);
      queue = run;
      return run;
    },
  };
};

export type ContextWindows = ReturnType<typeof createContextWindows>;
