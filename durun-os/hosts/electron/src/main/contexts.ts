// コンテキストを閉じる・開き直す。サーバーの状態を先に変え、通ったら木の葉を片付けるか戻す。
// サーバーの資源 contexts も見張り、ほかから状態が変わったときと、食い違ったまま起き直したときに木を合わせる。
import type { ContextsPatch, ContextSummary, Conversation, Intent } from '@durun-os/sdk';
import type { BusMessage, ContextOp, ResourceSnapshot } from '@durun-os/server/protocol';
import { conversationIntent, revealLeaf } from '@durun-os/system/attention';
import { createBusClient } from '@durun-os/system/bus';
import { contextLeaves, frontLeaves } from '@durun-os/system/layout';
import type { LayoutAction, LayoutDoc } from '@durun-os/system/types';

type Deps = {
  /** サーバーの状態を変え、変えた後の値を受ける。 */
  post: (id: string, op: ContextOp) => Promise<ContextSummary>;
  /** コンテキストに属する会話。 */
  members: (id: string) => Promise<Conversation[]>;
  read: (resource: string) => Promise<ResourceSnapshot | undefined>;
  doc: () => LayoutDoc;
  apply: (a: LayoutAction) => void;
};

const CONTEXT_APP = 'context';
const RUNNING: readonly Conversation['state'][] = ['starting', 'idle', 'working', 'waiting'];

export const createContextWindows = (d: Deps) => {
  let known = new Map<string, ContextSummary>();
  let loaded = false;
  /** 状態を変える順番を待っているか、変えている途中のコンテキストと、その数。終わるまで、届いた差分では木を動かさない。 */
  const busy = new Map<string, number>();
  let tail: Promise<unknown> = Promise.resolve();

  const shelved = (id: string): boolean => d.doc().shelf?.[id] !== undefined;

  /** サーバーでは開いているのに葉をしまったままなら戻す。閉じる途中で落ちたときや、サーバーに届かないまま undo したときに起きる。 */
  const settle = (id: string): void => {
    if (!busy.has(id) && known.get(id)?.state === 'open' && shelved(id)) d.apply({ type: 'context/reopen', id, intents: [] });
  };

  /** 遅れて届いた古い値では、手元の状態を戻さない。 */
  const learn = (c: ContextSummary): void => {
    const before = known.get(c.id);
    if (before && before.updatedAt > c.updatedAt) return;
    known.set(c.id, c);
    if (before?.state === 'open' && c.state === 'closed' && !busy.has(c.id)) d.apply({ type: 'context/close', id: c.id });
    settle(c.id);
  };

  /** 閉じると開き直すが入れ替わって届かないよう、1 つずつ進める。 */
  const exclusive = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    busy.set(id, (busy.get(id) ?? 0) + 1);
    const run = tail.then(fn).finally(() => {
      const left = (busy.get(id) ?? 1) - 1;
      if (left) busy.set(id, left);
      else busy.delete(id);
    });
    tail = run.catch(() => undefined);
    return run;
  };

  const change = async (id: string, op: ContextOp): Promise<void> => learn(await d.post(id, op));

  /** しまった配置が無いときに開くもの。動いている会話とアプリ「コンテキスト」を並べる。 */
  const fallback = async (id: string): Promise<Intent[]> => {
    if (shelved(id) || contextLeaves(d.doc(), id).length) return [];
    const running = (await d.members(id)).filter((c) => RUNNING.includes(c.state));
    return [...running.map(conversationIntent), { action: 'view', type: CONTEXT_APP, context: id }];
  };

  /** 戻した葉がどれも見えていなければ、1 つを見える所へ出す。別のデスクトップで閉じたコンテキストも、開き直したことが分かるようにする。 */
  const show = (id: string): void => {
    const leaves = contextLeaves(d.doc(), id);
    const front = new Set(frontLeaves(d.doc()));
    const first = leaves[0];
    if (first && !leaves.some((l) => front.has(l))) for (const a of revealLeaf(d.doc(), first).actions) d.apply(a);
  };

  const close = (id: string): Promise<void> =>
    exclusive(id, async () => {
      await change(id, 'close');
      d.apply({ type: 'context/close', id });
    });

  const reopen = (id: string): Promise<void> =>
    exclusive(id, async () => {
      await change(id, 'reopen');
      d.apply({ type: 'context/reopen', id, intents: await fallback(id) });
      show(id);
    });

  const bus = createBusClient({ read: d.read });
  let unwatch = (): void => undefined;
  const watch = (): void => {
    unwatch();
    unwatch = bus.watch('contexts', {
      snapshot: (v) => {
        loaded = true;
        for (const c of v as ContextSummary[]) learn(c);
      },
      delta: (p) => {
        const patch = p as ContextsPatch;
        for (const id of patch.remove) known.delete(id);
        for (const c of patch.upsert) learn(c);
      },
    });
  };

  return {
    close,
    reopen,
    /** 閉じていれば開き直す。サーバーに届かなくても、呼び手は続けられる。 */
    ensureOpen: async (id: string): Promise<void> => {
      if (known.get(id)?.state !== 'closed' && !shelved(id)) return;
      await reopen(id).catch((e: Error) => console.error(`コンテキスト ${id} を開き直せませんでした: ${e.message}`));
    },
    /** undo と redo で、しまった配置が増えたか減ったら、サーバーの状態を木に合わせる。続けて undo されても、送るときの木で決める。 */
    travelled: (before: LayoutDoc, after: LayoutDoc): void => {
      const ids = new Set([...Object.keys(before.shelf ?? {}), ...Object.keys(after.shelf ?? {})]);
      for (const id of ids) {
        if (!before.shelf?.[id] === !after.shelf?.[id]) continue;
        void exclusive(id, () => change(id, shelved(id) ? 'close' : 'reopen')).then(
          () => settle(id),
          (e: Error) => {
            console.error(`コンテキスト ${id} の状態を変えられませんでした: ${e.message}`);
            settle(id);
          },
        );
      }
    },
    start: watch,
    /** バスのメッセージ。最初の読みがサーバーより先で空振りしたら、つながったときに読み直す。 */
    handle: (m: BusMessage): void => {
      if (m.kind === 'hello' && !loaded) watch();
      bus.handle(m);
    },
  };
};
