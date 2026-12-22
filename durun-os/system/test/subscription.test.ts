// アプリの購読の口が返す解除の関数。会話を行き来しても、見ていない会話の受け手を残さないこと。
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { ResourceWatcher } from '@durun-os/sdk';
import type { AttentionView } from '../src/attention.ts';
import { appBusApi, createBusClient } from '../src/bus.ts';
import { contextsHost } from '../src/contexts.ts';
import { ptyHost } from '../src/pty.ts';
import { sessionsControl, sessionsHost } from '../src/sessions.ts';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
const value = { items: [], hasMore: false };
let disposers: (() => void)[] = [];
beforeEach(() => void (disposers = []));

const setup = () => {
  const client = createBusClient({ read: async () => ({ rev: 0, value }) });
  const api = appBusApi('chat', undefined, client, { emit: async () => undefined }, (d) => disposers.push(d));
  const delta = (resource: string, from: number): void => client.handle({ kind: 'delta', resource, from, to: from + 1, patch: { upsert: [{}], remove: [] } });
  return { resources: api.resources, delta };
};

test('会話を A→B→A→B→A と選び直しても、A の差分を受けるのは今の 1 つだけ', async () => {
  const { resources, delta } = setup();
  const host = sessionsHost({} as never, resources);
  let computed = 0;
  let stop: (() => void) | undefined;
  for (const id of ['A', 'B', 'A', 'B', 'A']) {
    stop?.();
    stop = host.history.watch(id, { snapshot: () => undefined, delta: () => void computed++ });
    await tick();
  }
  delta('conversation/A', 0);
  assert.equal(computed, 1);
});

test('資源の購読の口は、どれも解除の関数を返す。先に外しても、葉を閉じるときの解除は安全に呼べる', async () => {
  const { resources, delta } = setup();
  const got: string[] = [];
  const on = (name: string): ResourceWatcher<unknown, unknown> => ({ snapshot: () => undefined, delta: () => void got.push(name) });
  const sessions = sessionsHost({} as never, resources);
  const contexts = contextsHost({} as never, resources);
  const opened: [string, () => void][] = [
    ['conversations', sessions.watch(on('conversations'))],
    ['accounts', sessions.accounts.watch(on('accounts'))],
    ['contexts', contexts.watch(on('contexts'))],
    ['context/k', contexts.watchOne('k', on('context/k'))],
    ['pty/t', ptyHost({} as never, resources).attach('t', { data: () => void got.push('pty/t'), exit: () => undefined })],
  ];
  const deliveries = sessionsControl({} as never, { watch: (r, w) => resources.watch(r, { snapshot: () => undefined, delta: w.delta }) }).onDelivery('c', () => got.push('deliveries/c'));
  await tick();
  for (const [name] of opened.slice(0, 4)) delta(name, 0);
  delta('deliveries/c', 0);
  assert.deepEqual(got, ['conversations', 'accounts', 'contexts', 'context/k', 'deliveries/c']);
  for (const [, stop] of opened) stop();
  deliveries();
  for (const [name] of opened) delta(name, 1);
  delta('deliveries/c', 1);
  assert.equal(got.length, 5);
  for (const d of disposers) d();
});

test('要対応の購読も、解除の関数で外れる', async () => {
  let push: (v: AttentionView) => void = () => undefined;
  const view: AttentionView = { marks: {}, list: { needs: [], working: [] } };
  (globalThis as Record<string, unknown>).window = { shell: { attention: { on: (fn: typeof push) => void (push = fn), get: async () => view } } };
  const { attentionHost, startAttention } = await import('../src/attentionClient.ts');
  startAttention();
  await tick();
  let seen = 0;
  const stop = attentionHost((d) => disposers.push(d)).watch(() => void seen++);
  push(view);
  assert.equal(seen, 2);
  stop();
  push(view);
  assert.equal(seen, 2);
});
