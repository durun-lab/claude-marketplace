import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBus, OS_SOURCE } from '../src/bus.ts';
import { emitFromBody, parseDeclarations, parseSince, setAwake } from '../src/busHttp.ts';
import type { BusMessage } from '../src/protocol.ts';
import { diffSessions } from '../src/sessions.ts';

const collect = () => {
  const got: BusMessage[] = [];
  return { got, send: (m: BusMessage) => void got.push(m) };
};

const setup = () => {
  const bus = createBus({ epoch: 'e1', history: 3 });
  bus.defineResource('r', () => 'full');
  bus.declare([
    { id: 'pr', emits: ['pr.submitted'], subscribes: ['session.changed'] },
    { id: 'chat', emits: ['session.changed'], subscribes: ['pr.submitted'] },
  ]);
  return bus;
};

test('宣言していないイベントは弾く', () => {
  const bus = setup();
  const c = collect();
  bus.connect(c.send);
  assert.deepEqual(bus.emit('pr', 'session.changed'), { ok: false, status: 403, error: 'アプリ pr は events.emits に session.changed を宣言していません' });
  assert.equal(bus.emit('nobody', 'x').ok, false);
  assert.deepEqual(c.got, [{ kind: 'hello', epoch: 'e1' }]);
});

test('イベントは購読を宣言したアプリにだけ、出した本人を除いて渡す', () => {
  const bus = setup();
  const c = collect();
  bus.connect(c.send);
  const r = bus.emit('chat', 'session.changed', 'r');
  assert.deepEqual(r, { ok: true, to: ['pr'] });
  assert.deepEqual(c.got[1], { kind: 'event', name: 'session.changed', source: 'chat', resource: 'r', rev: 0, to: ['pr'] });
});

test('休んでいるアプリには配らない', () => {
  const bus = setup();
  bus.setDeliverable((id) => id !== 'pr');
  assert.deepEqual(bus.emit('chat', 'session.changed'), { ok: true, to: [] });
});

test('画面が知らせた起きているアプリにだけ配る', () => {
  const bus = setup();
  setAwake(bus, { apps: ['chat'] });
  assert.deepEqual(bus.emit('chat', 'session.changed'), { ok: true, to: [] });
  setAwake(bus, { apps: ['chat', 'pr'] });
  assert.deepEqual(bus.emit('chat', 'session.changed'), { ok: true, to: ['pr'] });
});

test('OS が出すイベントは宣言を照らさない', () => {
  const bus = setup();
  assert.deepEqual(bus.emit(OS_SOURCE, 'session.changed'), { ok: true, to: ['pr'] });
});

test('画面から OS を名乗れない', () => {
  assert.equal(emitFromBody(setup(), { app: OS_SOURCE, name: 'session.changed' }).status, 400);
  assert.equal(emitFromBody(setup(), { app: 'chat', name: 'session.changed' }).status, 204);
  assert.equal(emitFromBody(setup(), { app: 'pr', name: 'session.changed' }).status, 403);
});

test('差分は、どの資源の、どの版からどの版へで流れ、版は 1 つずつ進む', () => {
  const bus = setup();
  const c = collect();
  bus.connect(c.send);
  bus.publish('r', 'a');
  bus.publish('r', 'b');
  assert.deepEqual(c.got.slice(1), [
    { kind: 'delta', resource: 'r', from: 0, to: 1, patch: 'a' },
    { kind: 'delta', resource: 'r', from: 1, to: 2, patch: 'b' },
  ]);
  assert.deepEqual(bus.snapshot('r'), { rev: 2, value: 'full' });
  assert.equal(bus.snapshot('none'), undefined);
});

test('再接続は、手元の版の続きから受け取る', () => {
  const bus = setup();
  for (const p of ['a', 'b', 'c']) bus.publish('r', p);
  const c = collect();
  bus.connect(c.send, { epoch: 'e1', revs: { r: 1 } });
  assert.deepEqual(c.got, [
    { kind: 'hello', epoch: 'e1' },
    { kind: 'delta', resource: 'r', from: 1, to: 2, patch: 'b' },
    { kind: 'delta', resource: 'r', from: 2, to: 3, patch: 'c' },
  ]);
});

test('手元が最新なら何も送らない', () => {
  const bus = setup();
  bus.publish('r', 'a');
  const c = collect();
  bus.connect(c.send, { epoch: 'e1', revs: { r: 1 } });
  assert.deepEqual(c.got, [{ kind: 'hello', epoch: 'e1' }]);
});

test('続きが履歴から消えていたら、全量の取り直しを求める', () => {
  const bus = setup();
  for (const p of ['a', 'b', 'c', 'd', 'e']) bus.publish('r', p);
  const c = collect();
  bus.connect(c.send, { epoch: 'e1', revs: { r: 1 } });
  assert.deepEqual(c.got[1], { kind: 'reset', resource: 'r', rev: 5 });
});

test('サーバーが起き直したら、手元の版が同じ数でも取り直しを求める', () => {
  const bus = setup();
  bus.publish('r', 'a');
  const c = collect();
  bus.connect(c.send, { epoch: 'old', revs: { r: 1 } });
  assert.deepEqual(c.got[1], { kind: 'reset', resource: 'r', rev: 1 });
});

test('接続を切ると、以後は送らない', () => {
  const bus = setup();
  const c = collect();
  bus.connect(c.send)();
  bus.publish('r', 'a');
  assert.equal(c.got.length, 1);
});

test('宣言と since の本文は、形の合わない行を捨てる', () => {
  assert.deepEqual(parseDeclarations({ apps: [{ id: 'a', emits: ['x', 1], subscribes: 'no' }, { emits: [] }] }), [{ id: 'a', emits: ['x'], subscribes: [] }]);
  assert.deepEqual(parseSince('{"epoch":"e","revs":{"r":2,"s":"x"}}'), { epoch: 'e', revs: { r: 2 } });
  assert.equal(parseSince('{'), undefined);
  assert.equal(parseSince(null), undefined);
});

test('セッションの差分は、増減と変化だけを返す', () => {
  const a = { id: 'a', name: 'A', status: 'idle' };
  const b = { id: 'b', name: 'B', status: 'idle' };
  assert.equal(diffSessions([a, b], [a, b]), undefined);
  assert.deepEqual(diffSessions([a, b], [{ ...a, status: 'busy' }]), { upsert: [{ ...a, status: 'busy' }], remove: ['b'] });
});
