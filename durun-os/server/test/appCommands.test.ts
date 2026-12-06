import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appCommands, describeArg, OS_COMMANDS, setAppCommands } from '../src/appCommands.ts';
import { createRegistry } from '../src/commands.ts';

const registry = createRegistry(() => [...OS_COMMANDS, ...appCommands()]);
const textOf = async (command: string) => (await registry.run({ sessionId: 's1' }, command, {})).content.map((c) => (c.type === 'text' ? c.text : '')).join('');

test('ホストが送ったアプリのコマンドが、durun-os <アプリ> <操作> として help に出る', async () => {
  setAppCommands({
    apps: [
      { id: 'notes', title: 'メモ', commands: [{ id: 'focus-input', title: '入力欄へ移る', args: [] }, { id: 'add', title: '足す', args: [{ name: 'text', type: 'string' }, { name: 'pin', type: 'boolean', optional: true }] }] },
      { id: 'clock', title: '時計' },
    ],
  });
  assert.deepEqual(appCommands().map((c) => `${c.scope} ${c.verb}`), ['notes focus-input', 'notes add']);
  assert.match(await textOf('help'), /durun-os notes …（2 個の操作）/);
  const notes = await textOf('notes help');
  assert.match(notes, /durun-os notes add — 足す/);
  assert.match(notes, /pin: boolean、省略可/);
  assert.match(await textOf('os apps'), /clock（時計）: 0 個の操作/);
});

test('範囲 os のアプリと、名前の決まりに合わないコマンドは落とす', () => {
  setAppCommands({ apps: [{ id: 'os', title: 'x', commands: [{ id: 'a', title: 'a', args: [] }] }, { id: 'notes', title: 'メモ', commands: [{ id: 'Bad_Name', title: 'x', args: [] }, { id: 'help', title: 'x', args: [] }, { id: 'ok', title: 'x', args: [{ name: 'n', type: 'date' }] }] }] });
  assert.deepEqual(appCommands(), []);
});

test('confirm のコマンドは、エージェントから呼べないと help に書く', async () => {
  setAppCommands({ apps: [{ id: 'notes', title: 'メモ', commands: [{ id: 'wipe', title: '全部消す', args: [], confirm: true }] }] });
  assert.match(await textOf('notes help'), /全部消す（人間の確認が要るため/);
});

test('ホストがいなければ、アプリのコマンドと os windows はすぐ断る', async () => {
  setAppCommands({ apps: [{ id: 'notes', title: 'メモ', commands: [{ id: 'focus-input', title: '入力欄へ移る', args: [] }] }] });
  const r = await registry.run({ sessionId: 's1' }, 'notes focus-input', {});
  assert.equal(r.isError, true);
  assert.match(await textOf('os windows'), /動いていません/);
});

test('引数の説明に、型と取りうる値を書く', () => {
  assert.equal(describeArg({ name: 'v', type: 'number', range: [0, 1] }), 'number、0〜1');
  assert.equal(describeArg({ name: 'm', type: 'string', enum: ['a', 'b'], optional: true }), 'string、a・b のどれか、省略可');
});
