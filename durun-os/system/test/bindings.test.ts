import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Binding } from '@durun-os/sdk';
import { bindingConflicts, bindingProblem, bindingRows, inputError, parseBindingsDoc, removeBinding, restoreBinding, saveBinding } from '../src/bindings.ts';
import { findCommand, type InputEvent, normalizeChord, resolveBinding } from '../src/commands.ts';
import { registerSystemCommands } from '../src/systemCommands.ts';

registerSystemCommands();

const key = (k: string, command: string, extra: Partial<Binding> = {}): Binding => ({ input: { kind: 'key', key: k }, command, ...extra });
const DEFAULTS: Binding[] = [key('ctrl+z', 'edit.undo'), key('ctrl+1', 'desktop.goto', { args: { n: 1 } }), { input: { kind: 'midi', msg: 'note', number: 11, device: 'LPX' }, command: 'desktop.goto', args: { n: 1 } }];
const press = (overrides: Binding[], k: string) => resolveBinding([...DEFAULTS, ...overrides], { kind: 'key', key: normalizeChord(k) }, {}, findCommand);
const rowAt = (overrides: Binding[], i: number) => {
  const r = bindingRows(DEFAULTS, overrides)[i];
  assert.ok(r);
  return r;
};

test('既定の行を替えると、既定を外して自分の行を足す。解決も一覧と同じになる', () => {
  const next = saveBinding(DEFAULTS, [], key('ctrl+u', 'edit.undo'), rowAt([], 0));
  assert.deepEqual(next, [{ input: { kind: 'key', key: 'ctrl+z' }, command: '-edit.undo' }, key('ctrl+u', 'edit.undo')]);
  assert.equal(press(next, 'ctrl+z'), undefined);
  assert.equal(press(next, 'ctrl+u')?.command, 'edit.undo');
  assert.deepEqual(bindingRows(DEFAULTS, next).map((r) => [r.source, r.removed]), [['default', true], ['default', false], ['default', false], ['user', false]]);
});

test('同じ入力とコマンドのまま引数だけ替えても、自分の行は外れない', () => {
  const next = saveBinding(DEFAULTS, [], key('ctrl+1', 'desktop.goto', { args: { n: 5 } }), rowAt([], 1));
  assert.deepEqual(press(next, 'ctrl+1')?.args, { n: 5 });
  const again = saveBinding(DEFAULTS, next, key('ctrl+1', 'desktop.goto', { args: { n: 6 } }), rowAt(next, 3));
  assert.deepEqual(press(again, 'ctrl+1')?.args, { n: 6 });
  assert.equal(again.length, 2);
});

test('既定と同じ形に戻すと、上書きが残らない。書き方の揺れは同じとみなす', () => {
  const moved = saveBinding(DEFAULTS, [], key('ctrl+u', 'edit.undo'), rowAt([], 0));
  assert.deepEqual(saveBinding(DEFAULTS, moved, key('Ctrl+Z', 'edit.undo', { args: {} }), rowAt(moved, 3)), []);
});

test('外した既定を元に戻せる。自分の行は消える', () => {
  const removed = removeBinding([], rowAt([], 0));
  assert.equal(press(removed, 'ctrl+z'), undefined);
  assert.deepEqual(restoreBinding(removed, rowAt(removed, 0)), []);
  const mine = saveBinding(DEFAULTS, [], key('ctrl+k', 'edit.redo'));
  assert.deepEqual(removeBinding(mine, rowAt(mine, 3)), []);
});

test('同じ入力の割り当てを重なりとして挙げる。機器やチャンネルを絞らない MIDI は、絞ったものとも重なる', () => {
  const rows = bindingRows(DEFAULTS, []);
  assert.deepEqual(bindingConflicts(rows, key('CTRL+Z', 'edit.redo')).map((r) => r.binding.command), ['edit.undo']);
  assert.deepEqual(bindingConflicts(rows, key('ctrl+z', 'edit.redo'), rows[0]?.id), []);
  assert.deepEqual(bindingConflicts(rows, key('ctrl+z', 'edit.undo', { when: 'outerWindow' })), []);
  const note = (extra: object): Binding => ({ input: { kind: 'midi', msg: 'note', number: 11, ...extra }, command: 'edit.undo' });
  assert.equal(bindingConflicts(rows, note({ channel: 2 })).length, 1);
  assert.equal(bindingConflicts(rows, note({ device: 'MIDIIN2 (LPX MIDI)' })).length, 1);
  assert.equal(bindingConflicts(rows, note({ device: 'XONE' })).length, 0);
});

test('保存できない形は理由を返す', () => {
  const why = (b: Binding) => bindingProblem(b, findCommand(b.command));
  assert.equal(why(key('ctrl+k', 'edit.undo')), undefined);
  assert.match(why(key('', 'edit.undo')) ?? '', /キー/);
  assert.match(why(key('ctrl+', 'edit.undo')) ?? '', /キー/);
  assert.match(why(key('ctrl+k', 'no.such')) ?? '', /コマンド/);
  assert.match(why(key('ctrl+k', 'desktop.goto')) ?? '', /番号 が要ります/);
  assert.match(why(key('ctrl+k', 'edit.undo', { when: 'a &&' })) ?? '', /when/);
  assert.match(why(key('ctrl+k', 'desktop.goto', { valueArg: 'n' })) ?? '', /MIDI と OSC/);
  assert.equal(why({ input: { kind: 'osc', address: '/f' }, command: 'desktop.goto', valueArg: 'n' }), undefined);
  assert.match(inputError({ kind: 'midi', msg: 'cc', number: 128 }) ?? '', /127/);
  assert.match(inputError({ kind: 'osc', address: 'x' }) ?? '', /アドレス/);
});

test('ファイルの読めない行だけを捨てる', () => {
  const good = key('ctrl+k', 'edit.redo');
  assert.deepEqual(parseBindingsDoc({ version: 1, bindings: [good, { command: 'x' }, null, { input: { kind: 'midi' }, command: 'x' }] }).bindings, [good]);
  for (const bad of [undefined, null, [], { version: 9, bindings: [good] }, { version: 1, bindings: {} }]) assert.deepEqual(parseBindingsDoc(bad).bindings, []);
});

test('外した行と保存した行は、MIDI の入力でも効く', () => {
  const ev: InputEvent = { kind: 'midi', msg: 'note', number: 11, channel: 1, value: 100, device: 'MIDIIN2 (LPX MIDI)' };
  const next = saveBinding(DEFAULTS, [], { input: { kind: 'midi', msg: 'note', number: 11, device: 'LPX' }, command: 'edit.redo' }, rowAt([], 2));
  assert.equal(resolveBinding([...DEFAULTS, ...next], ev, {}, findCommand)?.command, 'edit.redo');
});
