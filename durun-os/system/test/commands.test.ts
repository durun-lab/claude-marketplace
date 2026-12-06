import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Binding, checkArgs, chordOf, evalWhen, findCommand, normalizeChord, registerAppCommands, resolveBinding, runCommand, scaleToRange, setBindingOverrides, bindingTable } from '../src/commands.ts';
import { defaultDoc } from '../src/layout.ts';
import { DEFAULT_BINDINGS, registerSystemCommands, type SystemCtx } from '../src/systemCommands.ts';
import type { LayoutAction } from '../src/types.ts';

registerSystemCommands();
const key = (k: string) => ({ kind: 'key', key: normalizeChord(k) }) as const;
const find = findCommand;
const ev = (e: Partial<KeyboardEvent> & { key: string }) => chordOf({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...e });

test('when: 真偽・否定・比較・括弧', () => {
  const k = { inputFocus: false, outerWindow: true, desktopCount: 3, mode: 'a' };
  assert.equal(evalWhen(undefined, k), true);
  assert.equal(evalWhen('!inputFocus', k), true);
  assert.equal(evalWhen('inputFocus || outerWindow', k), true);
  assert.equal(evalWhen('!inputFocus && !outerWindow', k), false);
  assert.equal(evalWhen('desktopCount > 1 && mode == \'a\'', k), true);
  assert.equal(evalWhen('desktopCount >= 4', k), false);
  assert.equal(evalWhen('!(outerWindow && mode != \'a\')', k), true);
  assert.equal(evalWhen('unknownKey', k), false);
});

test('when: 読めない式は偽', () => {
  assert.equal(evalWhen('a &&', {}), false);
  assert.equal(evalWhen('(a', { a: true }), false);
  assert.equal(evalWhen('a $ b', { a: true }), false);
});

test('キーの書き方をそろえる', () => {
  assert.equal(normalizeChord('Alt+Ctrl+ArrowRight'), 'ctrl+alt+right');
  assert.equal(ev({ key: 'Z', ctrlKey: true, shiftKey: true }), 'ctrl+shift+z');
  assert.equal(ev({ key: 'ArrowLeft', ctrlKey: true, altKey: true }), 'ctrl+alt+left');
});

test('既定の表: undo / redo / デスクトップの切り替え', () => {
  const table = bindingTable(DEFAULT_BINDINGS);
  const r = (e: Parameters<typeof ev>[0], keys = {}) => resolveBinding(table, { kind: 'key', key: ev(e) }, keys, find);
  assert.equal(r({ key: 'z', ctrlKey: true })?.command, 'edit.undo');
  assert.equal(r({ key: 'Z', ctrlKey: true, shiftKey: true })?.command, 'edit.redo');
  assert.equal(r({ key: 'y', ctrlKey: true })?.command, 'edit.redo');
  assert.equal(r({ key: 'ArrowRight', ctrlKey: true, altKey: true })?.command, 'desktop.next');
  assert.deepEqual(r({ key: '3', ctrlKey: true, altKey: true }), { command: 'desktop.goto', args: { n: 3 } });
  assert.equal(r({ key: 'z', ctrlKey: true }, { inputFocus: true }), undefined);
  assert.equal(r({ key: 'z' }), undefined);
});

test('表の解決: 後ろが勝ち、when が偽なら前へ落ち、- で外せる', () => {
  const a: Binding = { input: { kind: 'key', key: 'ctrl+k' }, command: 'edit.undo' };
  const b: Binding = { input: { kind: 'key', key: 'ctrl+k' }, command: 'edit.redo', when: 'outerWindow' };
  assert.equal(resolveBinding([a, b], key('ctrl+k'), { outerWindow: true }, find)?.command, 'edit.redo');
  assert.equal(resolveBinding([a, b], key('ctrl+k'), { outerWindow: false }, find)?.command, 'edit.undo');
  const off: Binding = { input: { kind: 'key', key: 'ctrl+k' }, command: '-edit.redo' };
  assert.equal(resolveBinding([a, b, off], key('ctrl+k'), { outerWindow: true }, find)?.command, 'edit.undo');
  const unknown: Binding = { input: { kind: 'key', key: 'ctrl+k' }, command: 'no.such' };
  assert.equal(resolveBinding([a, unknown], key('ctrl+k'), {}, find)?.command, 'edit.undo');
});

test('上書きの表は既定の後ろに足される', () => {
  setBindingOverrides([{ input: { kind: 'key', key: 'ctrl+z' }, command: 'edit.redo' }]);
  const hit = resolveBinding(bindingTable(DEFAULT_BINDINGS), key('ctrl+z'), {}, find);
  setBindingOverrides([]);
  assert.equal(hit?.command, 'edit.redo');
});

test('range の変換', () => {
  assert.equal(scaleToRange(0, [0, 127], [-1, 1]), -1);
  assert.equal(scaleToRange(127, [0, 127], [-1, 1]), 1);
  assert.equal(scaleToRange(63.5, [0, 127], [0, 10]), 5);
  assert.equal(scaleToRange(2, [0, 1], [0, 10]), 10);
  assert.equal(scaleToRange(5, [3, 3], [0, 10]), 0);
});

test('つまみの値を引数の range へ写して渡す', () => {
  registerAppCommands('demo', [{ id: 'scroll', title: 'スクロール', args: [{ name: 'amount', type: 'number', range: [-1, 1] }] }]);
  const table: Binding[] = [
    { input: { kind: 'midi', msg: 'cc', number: 7, channel: 1 }, command: 'demo.scroll', valueArg: 'amount' },
    { input: { kind: 'osc', address: '/fader1' }, command: 'demo.scroll', valueArg: 'amount' },
  ];
  assert.deepEqual(resolveBinding(table, { kind: 'midi', msg: 'cc', number: 7, channel: 1, value: 127 }, {}, find), { command: 'demo.scroll', args: { amount: 1 }, valueArg: 'amount' });
  assert.equal(resolveBinding(table, { kind: 'midi', msg: 'cc', number: 7, channel: 2, value: 0 }, {}, find), undefined);
  assert.deepEqual(resolveBinding(table, { kind: 'osc', address: '/fader1', value: 0.5 }, {}, find), { command: 'demo.scroll', args: { amount: 0 }, valueArg: 'amount' });
});

test('引数の検査', () => {
  const decl = [{ name: 'n', type: 'number', range: [1, 9] }, { name: 'dir', type: 'string', enum: ['row', 'column'], optional: true }] as const;
  assert.equal(checkArgs(decl, { n: 2 }), undefined);
  assert.match(checkArgs(decl, {}) ?? '', /n/);
  assert.match(checkArgs(decl, { n: '2' }) ?? '', /number/);
  assert.match(checkArgs(decl, { n: 2, dir: 'diag' }) ?? '', /row/);
});

test('アプリのコマンドは アプリ id 付きで登録され、run が無ければ呼べない', () => {
  assert.equal(findCommand('demo.scroll')?.title, 'スクロール');
  assert.equal(runCommand('demo.scroll', { amount: 1 }, {}, { kind: 'device' }), false);
});

test('システムのコマンドが木のアクションを送る', () => {
  const sent: LayoutAction[] = [];
  let marks = 0;
  const doc = defaultDoc();
  const ctx: SystemCtx = { doc: () => doc, dispatch: (a) => sent.push(a), markSwitch: () => marks++, frontLeaves: () => [] };
  const human = { kind: 'human' } as const;
  assert.equal(runCommand('edit.undo', {}, ctx, human), true);
  assert.equal(runCommand('desktop.next', {}, ctx, human), true);
  assert.equal(runCommand('desktop.previous', {}, ctx, human), false);
  assert.equal(runCommand('desktop.goto', { n: 1 }, ctx, human), false);
  assert.equal(runCommand('desktop.goto', { n: 9 }, ctx, human), false);
  assert.equal(runCommand('desktop.goto', { n: 'x' }, ctx, human), false);
  assert.deepEqual(sent, [{ type: 'undo' }, { type: 'ws/switch', id: 'ws2' }]);
  assert.equal(marks, 1);
  runCommand('desktop.add', {}, ctx, human);
  assert.deepEqual(sent.at(-1), { type: 'ws/add', name: 'デスクトップ 3' });
});
