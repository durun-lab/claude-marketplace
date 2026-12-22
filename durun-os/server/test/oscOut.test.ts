import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { test } from 'node:test';
import { type OscMessage, parseOsc } from '../src/osc.ts';
import { createOscSender, encodeOsc, parseOscStates, parseTarget } from '../src/oscOut.ts';

test('送るメッセージは、受信と同じ読み方で読める', () => {
  for (const address of ['/a', '/abc', '/abcd', '/durun/desktop']) assert.deepEqual(parseOsc(encodeOsc({ address, value: 0.5 })), [{ address, args: [0.5] }]);
});

test('送り先と本文の読み', () => {
  assert.deepEqual(parseTarget(' 192.168.1.20:9000 '), { host: '192.168.1.20', port: 9000 });
  for (const bad of ['', '192.168.1.20', ':9000', 'a:0', 'a:70000', 'http://a:9000', 'a b:9000', 9000, undefined]) assert.equal(parseTarget(bad), undefined);
  assert.deepEqual(parseOscStates({ to: 'a:1', states: [{ address: '/x', value: 1 }, { address: 'x', value: 1 }, { address: '/y' }, null] }), { to: { host: 'a', port: 1 }, states: [{ address: '/x', value: 1 }] });
  assert.deepEqual(parseOscStates(undefined), { to: undefined, states: [] });
});

test('変わった値だけを送り、送り先が替わると全部を送り直す。自分の受信口へは送らない', async () => {
  const open = async () => {
    const s = dgram.createSocket('udp4');
    s.bind(0, '127.0.0.1');
    await once(s, 'listening');
    return { s, port: s.address().port };
  };
  const a = await open();
  const b = await open();
  const next = async (s: dgram.Socket): Promise<OscMessage> => parseOsc((await once(s, 'message'))[0] as Buffer)[0] as OscMessage;
  let own = 0;
  const errors: Error[] = [];
  const tx = createOscSender({ ownPort: () => own, onError: (e) => errors.push(e) });
  const to = (port: number) => ({ host: '127.0.0.1', port });
  try {
    let got = next(a.s);
    tx.set({ to: to(a.port), states: [{ address: '/x', value: 1 }] });
    assert.deepEqual(await got, { address: '/x', args: [1] });

    // 同じ値の /x は送らないので、次に届くのは /y。
    got = next(a.s);
    tx.set({ to: to(a.port), states: [{ address: '/x', value: 1 }, { address: '/y', value: 0.5 }] });
    assert.deepEqual(await got, { address: '/y', args: [0.5] });

    got = next(b.s);
    tx.set({ to: to(b.port), states: [{ address: '/x', value: 1 }] });
    assert.deepEqual(await got, { address: '/x', args: [1] });

    // 自分の受信口を指す間は送らない。戻したあとに届く最初の値が、そのとき渡した値になる。
    got = next(b.s);
    own = b.port;
    tx.set({ to: to(b.port), states: [{ address: '/x', value: 0.25 }] });
    own = 0;
    tx.set({ to: to(b.port), states: [{ address: '/x', value: 0.75 }] });
    assert.deepEqual(await got, { address: '/x', args: [0.75] });
    assert.deepEqual(errors, []);
  } finally {
    tx.close();
    a.s.close();
    b.s.close();
  }
});
