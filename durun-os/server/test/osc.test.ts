import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { test } from 'node:test';
import { createOscReceiver, oscValue, parseOsc, parseOscListen } from '../src/osc.ts';
import { createWatch } from './watch.ts';

const str = (s: string): Buffer => Buffer.concat([Buffer.from(s), Buffer.alloc(4 - (s.length % 4))]);
const f32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeFloatBE(n);
  return b;
};
const i32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const message = (address: string, tags: string, ...args: Buffer[]): Buffer => Buffer.concat([str(address), str(`,${tags}`), ...args]);
const bundle = (...elements: Buffer[]): Buffer => Buffer.concat([str('#bundle'), Buffer.alloc(8), ...elements.flatMap((e) => [i32(e.length), e])]);

test('メッセージ: i・f・s・T・F を読む', () => {
  assert.deepEqual(parseOsc(message('/a', 'f', f32(0.5))), [{ address: '/a', args: [0.5] }]);
  assert.deepEqual(parseOsc(message('/a', 'ifsTF', i32(-3), f32(0.25), str('hello'))), [{ address: '/a', args: [-3, 0.25, 'hello', true, false] }]);
  assert.deepEqual(parseOsc(message('/x/y', '')), [{ address: '/x/y', args: [] }]);
  // タイプタグの無い古い送り手
  assert.deepEqual(parseOsc(str('/old')), [{ address: '/old', args: [] }]);
});

test('バンドル: 入れ子も含めて全部読む', () => {
  const b = bundle(message('/a', 'i', i32(1)), bundle(message('/b', 'T'), message('/c', 'f', f32(1))));
  assert.deepEqual(parseOsc(b).map((m) => m.address), ['/a', '/b', '/c']);
});

test('壊れた入力と未対応の型は捨てる', () => {
  assert.deepEqual(parseOsc(Buffer.from('abc')), []);
  assert.deepEqual(parseOsc(message('a', 'f', f32(1))), []);
  assert.deepEqual(parseOsc(message('/a', 'b', i32(1))), []);
  assert.deepEqual(parseOsc(message('/a', 'f')), []);
  assert.deepEqual(parseOsc(bundle(message('/a', 'f', f32(1))).subarray(0, 24)), []);
});

test('割り当て表へ渡す値', () => {
  assert.equal(oscValue({ address: '/a', args: [0.5] }), 0.5);
  assert.equal(oscValue({ address: '/a', args: [true] }), 1);
  assert.equal(oscValue({ address: '/a', args: [false] }), 0);
  assert.equal(oscValue({ address: '/a', args: [] }), 1);
  assert.equal(oscValue({ address: '/a', args: ['0.75'] }), 0.75);
  assert.equal(oscValue({ address: '/a', args: ['x'] }), undefined);
});

test('ポートの読み: 0・不正な値は無効', () => {
  assert.deepEqual(parseOscListen({ port: 9000 }), { port: 9000, scope: 'local' });
  assert.deepEqual(parseOscListen({ port: 9000, scope: 'lan' }), { port: 9000, scope: 'lan' });
  assert.equal(parseOscListen({ port: 9000, scope: 'all' }).scope, 'local');
  for (const bad of [{ port: 0 }, { port: -1 }, { port: 70000 }, { port: 1.5 }, { port: '9000' }, {}, undefined]) assert.equal(parseOscListen(bad).port, 0);
});

test('UDP で受けて、ポート 0 で閉じる', async () => {
  const got: [string, number][] = [];
  const errors: Error[] = [];
  const { changed, until } = createWatch();
  let listening = false;
  const rx = createOscReceiver({
    onInput: (a, v) => {
      got.push([a, v]);
      changed();
    },
    onError: (e) => {
      errors.push(e);
      changed();
    },
    onListening: () => {
      listening = true;
      changed();
    },
  });
  const probe = dgram.createSocket('udp4');
  await new Promise<void>((r) => probe.bind(0, '127.0.0.1', r));
  const port = probe.address().port;
  probe.close();
  rx.listen(port);
  const tx = dgram.createSocket('udp4');
  const send = (b: Buffer) => new Promise<void>((r) => tx.send(b, port, '127.0.0.1', () => r()));
  await until(() => listening || errors.length > 0);
  await send(message('/fader', 'f', f32(0.5)));
  await send(bundle(message('/btn', 'T'), message('/skip', 's', str('x'))));
  await until(() => got.length >= 2 || errors.length > 0);
  assert.deepEqual(got, [['/fader', 0.5], ['/btn', 1]]);
  rx.listen(0);
  assert.equal(rx.port(), 0);
  tx.close();
  assert.deepEqual(errors, []);
});
