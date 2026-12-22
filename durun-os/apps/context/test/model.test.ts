import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Context, ContextRef, ContextSummary } from '@durun-os/sdk';
import { applyContext, applyContexts, contextOptions } from '../src/model.ts';

const summary = (id: string, updatedAt: number, name = id): ContextSummary => ({ id, name, state: 'open', conversations: [], updatedAt });
const ref = (id: string, title = id): ContextRef => ({ id, kind: 'doc', intent: { action: 'view', type: 'doc', target: id, context: 'k' }, title, addedBy: { kind: 'human' }, addedAt: 0 });

test('一覧は差分の行を置き換えて足し、新しく変わったものを上にする', () => {
  const next = applyContexts([summary('a', 2), summary('b', 1)], { upsert: [summary('b', 3, '改名'), summary('c', 0)], remove: ['a'] });
  assert.deepEqual(next.map((c) => [c.id, c.name]), [['b', '改名'], ['c', 'c']]);
});

test('中身は summary を置き換え、資料は今ある行をその場で替えて、新しい行を後ろに足す', () => {
  const c: Context = { ...summary('k', 1), goal: '', members: [], refs: [ref('r1'), ref('r2')] };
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
