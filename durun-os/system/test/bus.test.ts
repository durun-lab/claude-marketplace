import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppEvent } from '@durun-os/sdk';
import { appBusApi, createBusClient } from '../src/bus.ts';
import type { BusMessage } from '../src/types.ts';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

/** 読みのたびに、いまの全量を返す。reads は読んだ回数。 */
const setup = () => {
  const server = { rev: 0, value: 'v0' };
  const reads: string[] = [];
  const client = createBusClient({
    read: async (r) => {
      reads.push(r);
      // サーバーが答える時点の値を返す（呼んだ時点ではなく）。
      await Promise.resolve();
      return { rev: server.rev, value: server.value };
    },
  });
  const log: string[] = [];
  client.watch('r', { snapshot: (v, rev) => log.push(`snap:${v}@${rev}`), delta: (p, rev) => log.push(`delta:${String(p)}@${rev}`) });
  const delta = (from: number, to: number, patch = `p${to}`): BusMessage => ({ kind: 'delta', resource: 'r', from, to, patch });
  return { server, reads, client, log, delta };
};

test('見始めに全量を 1 回受け、続く差分は版が 1 つずつ進むときだけ渡す', async () => {
  const s = setup();
  await tick();
  s.client.handle(s.delta(0, 1));
  s.client.handle(s.delta(1, 2));
  assert.deepEqual(s.log, ['snap:v0@0', 'delta:p1@1', 'delta:p2@2']);
  assert.equal(s.reads.length, 1);
});

test('版が飛んだら、差分を渡さず全量を取り直す', async () => {
  const s = setup();
  await tick();
  s.client.handle(s.delta(0, 1));
  s.server.rev = 4;
  s.server.value = 'v4';
  s.client.handle(s.delta(3, 4));
  await tick();
  assert.deepEqual(s.log, ['snap:v0@0', 'delta:p1@1', 'snap:v4@4']);
  s.client.handle(s.delta(4, 5));
  assert.equal(s.log.at(-1), 'delta:p5@5');
});

test('手元より古い差分は読み捨てる', async () => {
  const s = setup();
  await tick();
  s.client.handle(s.delta(0, 1));
  s.client.handle(s.delta(0, 1));
  assert.deepEqual(s.log, ['snap:v0@0', 'delta:p1@1']);
  assert.equal(s.reads.length, 1);
});

test('再接続の続きは、手元の版から途切れず渡る', async () => {
  const s = setup();
  await tick();
  s.client.handle({ kind: 'hello', epoch: 'a' });
  s.client.handle(s.delta(0, 1));
  // つなぎ直し。サーバーは手元の版 1 から続きを送る。
  s.client.handle({ kind: 'hello', epoch: 'a' });
  s.client.handle(s.delta(1, 2));
  s.client.handle(s.delta(2, 3));
  assert.deepEqual(s.log, ['snap:v0@0', 'delta:p1@1', 'delta:p2@2', 'delta:p3@3']);
  assert.equal(s.reads.length, 1);
});

test('続きを渡せない再接続（reset）は全量を取り直す', async () => {
  const s = setup();
  await tick();
  s.server.rev = 9;
  s.server.value = 'v9';
  s.client.handle({ kind: 'reset', resource: 'r', rev: 9 });
  await tick();
  assert.equal(s.log.at(-1), 'snap:v9@9');
});

test('サーバーが起き直したら、版が同じ数でも取り直す', async () => {
  const s = setup();
  await tick();
  s.client.handle({ kind: 'hello', epoch: 'a' });
  s.client.handle({ kind: 'hello', epoch: 'b' });
  await tick();
  assert.equal(s.reads.length, 2);
});

test('全量を待つ間に届いた差分は、全量より新しいものだけ続けて当てる', async () => {
  const s = setup();
  s.server.rev = 2;
  s.server.value = 'v2';
  // 読みが返る前に、版 1→2（全量に含まれる）と 2→3 が届く。
  s.client.handle(s.delta(1, 2));
  s.client.handle(s.delta(2, 3));
  await tick();
  assert.deepEqual(s.log, ['snap:v2@2', 'delta:p3@3']);
});

test('イベントは、サーバーが選んだ to のアプリの購読にだけ届く', () => {
  const client = createBusClient({ read: async () => undefined });
  const got: string[] = [];
  client.subscribe('pr', 'session.changed', (e) => got.push(`pr:${e.resource}@${e.rev}`));
  client.subscribe('chat', 'session.changed', () => got.push('chat'));
  client.handle({ kind: 'event', name: 'session.changed', source: 'os', resource: 'sessions', rev: 3, to: ['pr'] });
  assert.deepEqual(got, ['pr:sessions@3']);
});

test('宣言していないイベントは、出す側も受ける側も弾く', () => {
  const sent: string[] = [];
  const client = createBusClient({ read: async () => undefined });
  const api = appBusApi('pr', { emits: ['pr.submitted'], subscribes: ['session.changed'] }, client, { emit: async (app, name) => void sent.push(`${app}:${name}`) }, () => undefined);
  api.events.emit('pr.submitted');
  assert.deepEqual(sent, ['pr:pr.submitted']);
  assert.throws(() => api.events.emit('session.changed'), /events.emits/);
  assert.throws(() => api.events.on('pr.submitted', (_e: AppEvent) => undefined), /events.subscribes/);
  assert.throws(() => appBusApi('x', undefined, client, { emit: async () => undefined }, () => undefined).events.emit('a'), /events.emits/);
});

test('サーバーが断ったイベントは、アプリを落とさず捨てる', async () => {
  const client = createBusClient({ read: async () => undefined });
  const api = appBusApi('pr', { emits: ['a'], subscribes: [] }, client, { emit: async () => Promise.reject(new Error('403')) }, () => undefined);
  api.events.emit('a');
  await tick();
});

test('解除は register に渡り、dispose のときにまとめて外せる', async () => {
  const s = setup();
  const disposers: (() => void)[] = [];
  const api = appBusApi('pr', { emits: [], subscribes: ['x'] }, s.client, { emit: async () => undefined }, (d) => disposers.push(d));
  const got: string[] = [];
  api.events.on('x', () => got.push('x'));
  disposers[0]?.();
  s.client.handle({ kind: 'event', name: 'x', source: 'os', to: ['pr'] });
  assert.deepEqual(got, []);
});

test('後から見始めた受け手にだけ全量を渡し、先の受け手は読む間も差分を受け続ける', async () => {
  const s = setup();
  await tick();
  s.client.handle(s.delta(0, 1));
  const late: string[] = [];
  s.server.rev = 2;
  s.server.value = 'v2';
  s.client.watch('r', { snapshot: (v, rev) => late.push(`snap:${v}@${rev}`), delta: (p, rev) => late.push(`delta:${String(p)}@${rev}`) });
  // 読みが返る前に、版 1→2（後の受け手の全量に含まれる）が届く。
  s.client.handle(s.delta(1, 2));
  assert.deepEqual(s.log, ['snap:v0@0', 'delta:p1@1', 'delta:p2@2']);
  await tick();
  s.client.handle(s.delta(2, 3));
  assert.deepEqual(s.log, ['snap:v0@0', 'delta:p1@1', 'delta:p2@2', 'delta:p3@3']);
  assert.deepEqual(late, ['snap:v2@2', 'delta:p3@3']);
});

test('後の受け手の全量が先の受け手より新しくても、先の受け手は遅れて届く差分で追いつく', async () => {
  const s = setup();
  await tick();
  s.server.rev = 1;
  s.server.value = 'v1';
  const late: string[] = [];
  s.client.watch('r', { snapshot: (v, rev) => late.push(`snap:${v}@${rev}`), delta: (p) => late.push(String(p)) });
  await tick();
  s.client.handle(s.delta(0, 1));
  assert.deepEqual(s.log, ['snap:v0@0', 'delta:p1@1']);
  assert.deepEqual(late, ['snap:v1@1']);
});

test('版が飛んだときと起き直しでは、全員に全量を配り直す', async () => {
  const s = setup();
  const other: string[] = [];
  s.client.watch('r', { snapshot: (v, rev) => other.push(`snap:${v}@${rev}`), delta: () => undefined });
  await tick();
  s.server.rev = 4;
  s.server.value = 'v4';
  s.client.handle(s.delta(3, 4));
  await tick();
  assert.equal(s.log.at(-1), 'snap:v4@4');
  assert.equal(other.at(-1), 'snap:v4@4');
  s.client.handle({ kind: 'hello', epoch: 'a' });
  s.client.handle({ kind: 'hello', epoch: 'b' });
  await tick();
  assert.equal(s.log.filter((l) => l === 'snap:v4@4').length, 2);
  assert.equal(other.filter((l) => l === 'snap:v4@4').length, 2);
});
