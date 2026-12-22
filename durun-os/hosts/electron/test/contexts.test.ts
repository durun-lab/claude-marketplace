import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextSummary, Conversation } from '@durun-os/sdk';
import type { ContextOp } from '@durun-os/server/protocol';
import { contextLeaves, reduce, restore } from '@durun-os/system/layout';
import type { LayoutAction, LayoutDoc } from '@durun-os/system/types';
import { createContextWindows } from '../src/main/contexts.ts';

/** 偽の post と read は Promise だけで進むので、積まれた処理を 1 巡させれば出尽くす。 */
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

const makeDoc = (withLeaf: boolean): LayoutDoc => ({
  version: 2,
  windows: [{ bounds: { x: 0, y: 0, width: 800, height: 600 }, workspace: 'w1' }],
  workspaces: [{ id: 'w1', name: '1', rootId: 'r1' }, { id: 'w2', name: '2', rootId: 'r2' }],
  nodes: {
    r1: { id: 'r1', kind: 'container', layout: 'free', children: [], props: { rects: {}, order: [] } },
    r2: { id: 'r2', kind: 'container', layout: 'free', children: withLeaf ? ['a'] : [], props: { rects: withLeaf ? { a: { x: 0, y: 0, width: 300, height: 200 } } : {}, order: withLeaf ? ['a'] : [] } },
    ...(withLeaf ? { a: { id: 'a', kind: 'leaf' as const, app: 'doc', intent: { action: 'view' as const, type: 'doc', context: 'k' } } } : {}),
  },
});

const setup = async (o: { withLeaf?: boolean; state?: ContextSummary['state']; doc?: LayoutDoc } = {}) => {
  let n = 0;
  let rev = 1;
  let doc = o.doc ?? makeDoc(o.withLeaf ?? true);
  let server: ContextSummary = { id: 'k', name: '仕事', state: o.state ?? 'open', conversations: ['c1', 'c2'], progress: { completed: 0, total: 0 }, updatedAt: 1 };
  const posts: ContextOp[] = [];
  const net = { down: false };
  const change = (state: ContextSummary['state']): void => void (server = { ...server, state, updatedAt: server.updatedAt + 1 });
  const windows = createContextWindows({
    post: async (_id, op) => {
      if (net.down) throw new Error('届きません');
      posts.push(op);
      change(op === 'close' ? 'closed' : 'open');
      return server;
    },
    members: async () => [{ id: 'c1', context: 'k', state: 'idle' }, { id: 'c2', context: 'k', state: 'stopped' }] as Conversation[],
    read: async () => ({ rev, value: [server] }),
    doc: () => doc,
    apply: (a: LayoutAction) => void (doc = reduce(doc, a, () => `x${++n}`)),
  });
  windows.start();
  await flush();
  /** ほかから状態が変わって、差分だけが届いた。 */
  const deliver = (state: ContextSummary['state']): void => {
    change(state);
    windows.handle({ kind: 'delta', resource: 'contexts', from: rev, to: ++rev, patch: { upsert: [server], remove: [] } });
  };
  const travel = (to: LayoutDoc): void => {
    const before = doc;
    doc = restore(to, doc);
    windows.travelled(before, doc);
  };
  return { windows, posts, net, deliver, travel, doc: () => doc, state: () => server.state, leaves: () => contextLeaves(doc, 'k') };
};

test('閉じるとサーバーの状態を変えてから葉を片付け、開き直すと戻して、そのデスクトップを出す', async () => {
  const s = await setup();
  await s.windows.close('k');
  assert.equal(s.state(), 'closed');
  assert.deepEqual(s.leaves(), []);
  await s.windows.reopen('k');
  assert.equal(s.state(), 'open');
  assert.deepEqual(s.leaves(), ['a']);
  assert.equal(s.doc().windows[0]?.workspace, 'w2');
});

test('サーバーに届かなければ、窓は片付けずに理由を返す', async () => {
  const s = await setup();
  s.net.down = true;
  await assert.rejects(s.windows.close('k'), /届きません/);
  assert.deepEqual(s.leaves(), ['a']);
});

test('しまった配置が無ければ、動いている会話とアプリ「コンテキスト」を開く', async () => {
  const s = await setup({ withLeaf: false, state: 'closed' });
  await s.windows.ensureOpen('k');
  const nodes = s.leaves().map((id) => s.doc().nodes[id]);
  assert.deepEqual(nodes.map((x) => x?.kind === 'leaf' && [x.app, x.intent.target]), [['session-chat', 'c1'], ['context', undefined]]);
  await s.windows.ensureOpen('k');
  assert.deepEqual(s.posts, ['reopen'], '開いていれば何もしない');
});

test('undo と redo は、サーバーの状態も合わせる', async () => {
  const s = await setup();
  const open = s.doc();
  await s.windows.close('k');
  const closed = s.doc();
  s.travel(open);
  await flush();
  assert.equal(s.state(), 'open');
  s.travel(closed);
  await flush();
  assert.equal(s.state(), 'closed');
  assert.deepEqual(s.leaves(), []);
  assert.deepEqual(s.posts, ['close', 'reopen', 'close']);
});

test('redo がサーバーに届かなければ、開いたままの状態に合わせて葉を戻す', async () => {
  const s = await setup();
  const open = s.doc();
  await s.windows.close('k');
  const closed = s.doc();
  s.travel(open);
  await flush();
  s.net.down = true;
  s.travel(closed);
  await flush();
  assert.equal(s.state(), 'open');
  assert.deepEqual(s.leaves(), ['a']);
});

test('ほかから状態が変わったら木を合わせ、起動のときに食い違っていたら戻す', async () => {
  const s = await setup();
  s.deliver('closed');
  assert.deepEqual(s.leaves(), []);
  const shelved = s.doc();
  s.deliver('open');
  assert.deepEqual(s.leaves(), ['a']);
  assert.deepEqual((await setup({ doc: shelved, state: 'open' })).leaves(), ['a']);
  assert.deepEqual((await setup({ doc: shelved, state: 'closed' })).leaves(), []);
});
