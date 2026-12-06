import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ptyHost, ptyWatcher } from '../src/pty.ts';
import type { PtyLink } from '../src/types.ts';

test('端末の受け手: 全量を受けるたびに画面を消して末尾から描き、続きを足す。終わりは 1 回だけ知らせる', () => {
  const log: string[] = [];
  const w = ptyWatcher({ data: (d) => log.push(`data ${d}`), exit: (c) => log.push(`exit ${c}`), reset: () => log.push('reset') });
  w.snapshot({ output: 'abc', alive: true }, 1);
  w.delta({ data: 'd' }, 2);
  // 差分が飛んで全量を取り直した。
  w.snapshot({ output: 'abcd', alive: false, exitCode: 2 }, 5);
  w.delta({ exit: 2 }, 6);
  assert.deepEqual(log, ['reset', 'data abc', 'data d', 'reset', 'data abcd', 'exit 2']);
});

test('端末のキー入力は、前の送信が終わってから次を送り、順を崩さない', async () => {
  const sent: string[] = [];
  const waits: (() => void)[] = [];
  const link: PtyLink = {
    list: async () => [],
    open: async () => ({ id: 't', title: '', cwd: '', alive: true }),
    write: (_id, data) => new Promise<void>((r) => waits.push(() => (sent.push(data), r()))),
    resize: async () => undefined,
    kill: async () => undefined,
  };
  const host = ptyHost(link, { watch: () => undefined });
  host.write('t', 'a');
  host.write('t', 'b');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(waits.length, 1);
  waits[0]();
  await new Promise((r) => setTimeout(r, 5));
  waits[1]();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(sent, ['a', 'b']);
});
