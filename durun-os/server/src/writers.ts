// 会話ごとの書き手の表。同じ会話ログに 2 つのプロセスが書くと会話が黙って 2 つの枝に分かれるので、書き手を 1 つに決める。
// 書き手を変えられるのは none を経るときだけ（git の index.lock、Kubernetes の Lease と同じ考え）。
import type { Writer } from '@durun-os/sdk/sessions';
import type { ConversationStore, WriterRow } from './conversationStore.ts';

/** ほかの書き手がいるので受け取れない。message は断る理由で、そのまま画面に出す。 */
export class WriterBusy extends Error {
  readonly holder: Writer;
  constructor(holder: Writer) {
    super(holder === 'terminal' ? 'durun-os の端末で操作中です。端末を終えると持つ会話に戻ります' : '持つセッションが動いています');
    this.holder = holder;
  }
}

type Claim = Omit<WriterRow, 'conversation'>;

export const createWriters = (store: Pick<ConversationStore, 'writer' | 'writers' | 'setWriter'>) => {
  const rowOf = (id: string): WriterRow | undefined => store.writer(id);
  return {
    of: (id: string): Writer => rowOf(id)?.kind ?? 'none',
    row: rowOf,
    /** none のときだけ受け取る。確かめと書き込みの間に await を挟まないので、同時の 2 つ目は必ず断られる。 */
    claim: (id: string, w: Claim): void => {
      const now = rowOf(id);
      if (now) throw new WriterBusy(now.kind);
      store.setWriter(id, w);
    },
    /** プロセスが止まり終えたことを確かめた後に呼ぶ。今の書き手が kind のときだけ none に戻す。 */
    release: (id: string, kind: WriterRow['kind']): boolean => {
      if (rowOf(id)?.kind !== kind) return false;
      store.setWriter(id, undefined);
      return true;
    },
    /** サーバーを起こし直したとき。表のプロセスがもういなければ none に戻し、生きていれば書き手のまま残す。 */
    recover: async (alive: (w: WriterRow) => Promise<boolean>): Promise<string[]> => {
      const freed: string[] = [];
      for (const w of store.writers()) {
        if (w.pid !== undefined && (await alive(w).catch(() => true))) continue;
        store.setWriter(w.conversation, undefined);
        freed.push(w.conversation);
      }
      return freed;
    },
  };
};

export type Writers = ReturnType<typeof createWriters>;
