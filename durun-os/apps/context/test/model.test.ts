import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Context, ContextNote, ContextRef, ContextSummary, ContextTask } from '@durun-os/sdk';
import { aboutChange, applyContext, applyContexts, contextOptions, docsOf, orderNotes, type TaskBranch, taskTree } from '../src/model.ts';

const summary = (id: string, updatedAt: number, name = id): ContextSummary => ({ id, name, state: 'open', conversations: [], progress: { completed: 0, total: 0 }, updatedAt });
const ref = (id: string, title = id): ContextRef => ({ id, kind: 'doc', intent: { action: 'view', type: 'doc', target: id, context: 'k' }, title, addedBy: { kind: 'human' }, addedAt: 0 });

test('一覧は差分の行を置き換えて足し、新しく変わったものを上にする', () => {
  const next = applyContexts([summary('a', 2), summary('b', 1)], { upsert: [summary('b', 3, '改名'), summary('c', 0)], remove: ['a'] });
  assert.deepEqual(next.map((c) => [c.id, c.name]), [['b', '改名'], ['c', 'c']]);
});

test('中身は summary を置き換え、資料は今ある行をその場で替えて、新しい行を後ろに足す', () => {
  const c: Context = { ...summary('k', 1), goal: '', members: [], refs: [ref('r1'), ref('r2')], tasks: [], notes: [] };
  const next = applyContext(c, { summary: { ...summary('k', 5, '新しい名前'), conversations: ['c1'] }, refs: { upsert: [ref('r3'), ref('r1', '直した')], remove: ['r2'] } });
  assert.equal(next.name, '新しい名前');
  assert.deepEqual(next.conversations, ['c1']);
  assert.deepEqual(next.refs.map((r) => r.title), ['直した', 'r3']);
  assert.equal(next.goal, '');
  assert.equal(applyContext(c, {}).refs, c.refs, '列の差分が無ければ同じ列のまま');
});

test('選ぶ欄は、閉じたコンテキストを後ろにまとめて印を添える', () => {
  const list = [{ ...summary('a', 3), state: 'closed' as const }, summary('b', 2)];
  assert.deepEqual(contextOptions(list, 'b').map((o) => o.label), ['b', 'a（閉じています）']);
  assert.deepEqual(contextOptions(list, '').map((o) => o.value), ['', 'b', 'a']);
});

const task = (id: string, extra: Partial<ContextTask> = {}): ContextTask => ({ id, title: id, state: 'pending', ...extra });

test('タスクの差分は id ごとに置き換え、進み具合は summary で替わる', () => {
  const c: Context = { ...summary('k', 1), goal: '', members: [], refs: [], tasks: [task('t1'), task('t2')], notes: [] };
  const next = applyContext(c, { summary: { ...summary('k', 2), progress: { completed: 1, total: 3 } }, tasks: { upsert: [task('t3'), task('t1', { state: 'completed' })], remove: [] } });
  assert.deepEqual(next.tasks.map((t) => [t.id, t.state]), [['t1', 'completed'], ['t2', 'pending'], ['t3', 'pending']]);
  assert.deepEqual(next.progress, { completed: 1, total: 3 });
});

test('タスクは親ごとの木にし、親が無いものは根に置く', () => {
  const shape = (b: TaskBranch): unknown => (b.children.length ? [b.task.id, b.children.map(shape)] : b.task.id);
  const tree = taskTree([task('child', { parent: 'root' }), task('root'), task('grand', { parent: 'child' }), task('lost', { parent: 'gone' }), task('second', { parent: 'root' })]);
  assert.deepEqual(tree.map(shape), [['root', [['child', ['grand']], 'second']], 'lost']);
});

const note = (id: string, kind: ContextNote['kind']): ContextNote => ({ id, kind, text: id, by: { kind: 'human' }, at: 0 });

test('メモの差分は後ろに足し、欄は決めたことを先に並べる', () => {
  const c: Context = { ...summary('k', 1), goal: '', members: [], refs: [], tasks: [], notes: [note('n1', 'note'), note('d1', 'decision')] };
  const next = applyContext(c, { notes: { append: [note('n2', 'note'), note('d2', 'decision')] } });
  assert.deepEqual(next.notes.map((n) => n.id), ['n1', 'd1', 'n2', 'd2']);
  assert.deepEqual(orderNotes(next.notes).map((n) => n.id), ['d1', 'd2', 'n1', 'n2']);
  assert.equal(applyContext(c, {}).notes, c.notes);
});

test('名前と目的は、変えた項目だけを送る', () => {
  const before = { name: '仕事', goal: '目的' };
  assert.equal(aboutChange(before, { name: ' 仕事 ', goal: '目的' }), undefined);
  assert.deepEqual(aboutChange(before, { name: '別の仕事', goal: '目的' }), { name: '別の仕事' });
  assert.deepEqual(aboutChange(before, { name: '仕事', goal: '' }), { goal: '' });
});

test('資料は並べ替えた順に出し、順の無い行は後ろに置き、隠したものは分ける', () => {
  const r = (id: string, extra: Partial<ContextRef> = {}): ContextRef => ({ ...ref(id), ...extra });
  const link = r('l', { kind: 'link' });
  const { shown, hidden } = docsOf([r('a', { position: 1 }), r('new'), r('b', { position: 0 }), r('h', { position: 2, hidden: true }), link]);
  assert.deepEqual(shown.map((x) => x.id), ['b', 'a', 'new']);
  assert.deepEqual(hidden.map((x) => x.id), ['h']);
});
