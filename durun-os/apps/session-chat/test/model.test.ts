import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Can, Conversation, Item } from '@durun-os/sdk';
import { applyHistory, hookDetail, inputSummary, prependOlder, whyNot } from '../src/model.ts';

const item = (seq: number, extra: Partial<Item> = {}): Item => ({ id: `i${seq}`, seq, kind: 'assistant', at: seq, parts: [], ...extra });

test('書き途中は同じ id の update で確定に置き換わる', () => {
  const next = applyHistory([item(0), item(1, { draft: true })], { update: [item(1)] });
  assert.equal(next.length, 2);
  assert.equal(next[1].draft, undefined);
});

test('古い分は前に足し、すでにある id は今の中身を残す', () => {
  const next = prependOlder([item(2, { draft: true }), item(3)], [item(0), item(1), item(2)]);
  assert.deepEqual(next.map((i) => i.seq), [0, 1, 2, 3]);
  assert.equal(next[2].draft, true);
});

test('できない操作は理由を返し、できる操作は undefined', () => {
  const can = { send: true, answer: { no: '待っているものがありません' } } as unknown as Can;
  const c = { can } as Conversation;
  assert.equal(whyNot(c, 'send'), undefined);
  assert.equal(whyNot(c, 'answer'), '待っているものがありません');
});

test('入力は 1 行にして長ければ切る', () => {
  assert.equal(inputSummary({ a: 1 }), '{"a":1}');
  assert.equal(inputSummary('x'.repeat(200)).length, 81);
});

test('フックの詳細は種類ごとに来た数と来るはずだった数を並べる', () => {
  assert.equal(hookDetail({ state: 'degraded', byEvent: { Stop: { expected: 3, received: 2, failed: 1 } } }), 'Stop 2/3（失敗 1）');
});
