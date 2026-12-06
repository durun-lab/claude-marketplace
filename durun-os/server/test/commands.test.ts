import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Command, createRegistry, parseCommand, text } from '../src/commands.ts';

const calls: string[] = [];
const cmd = (scope: string, verb: string): Command => ({
  scope,
  verb,
  summary: `${verb} の説明`,
  args: { ref: '要素' },
  run: async ({ sessionId }, args) => {
    calls.push(`${sessionId} ${scope} ${verb} ${JSON.stringify(args)}`);
    return text('ok');
  },
});
const registry = createRegistry([cmd('browser', 'snapshot'), cmd('browser', 'click'), cmd('notes', 'add')]);
const textOf = async (command: string) => (await registry.run({ sessionId: 's1' }, command, {})).content.map((c) => (c.type === 'text' ? c.text : '')).join('');

test('先頭の durun-os は書いても書かなくてもよい', () => {
  assert.deepEqual(parseCommand('durun-os browser click'), ['browser', 'click']);
  assert.deepEqual(parseCommand('  browser   click '), ['browser', 'click']);
});

test('help は範囲の一覧、<範囲> help はその範囲の操作と引数を返す', async () => {
  const top = await textOf('help');
  assert.match(top, /durun-os browser …（2 個の操作）/);
  assert.match(top, /durun-os notes …（1 個の操作）/);
  assert.equal(await textOf(''), top);
  const browser = await textOf('browser help');
  assert.match(browser, /durun-os browser snapshot — snapshot の説明/);
  assert.match(browser, /ref: 要素/);
  assert.equal(await textOf('browser'), browser);
});

test('命令を範囲と操作で呼び分け、引数を渡す', async () => {
  calls.length = 0;
  await registry.run({ sessionId: 's1' }, 'browser click', { ref: 'e1' });
  assert.deepEqual(calls, ['s1 browser click {"ref":"e1"}']);
});

test('無い命令と 3 段目は、読み直す先を添えて断る', async () => {
  const missing = await registry.run({ sessionId: 's1' }, 'browser fly', {});
  assert.equal(missing.isError, true);
  assert.match(await textOf('browser fly'), /durun-os browser help/);
  assert.match(await textOf('paint help'), /範囲 paint はありません/);
  assert.match(await textOf('browser click e1'), /引数は args に/);
});

test('名前の決まりに合わない命令は登録できない', () => {
  assert.throws(() => createRegistry([cmd('Browser', 'click')]));
  assert.throws(() => createRegistry([cmd('browser', 'help')]));
});
