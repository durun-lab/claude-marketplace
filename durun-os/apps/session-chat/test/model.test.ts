import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Can, Conversation, Item } from '@durun-os/sdk';
import { accountLabel, applyAccounts, applyHistory, hookDetail, inputSummary, MODEL_OTHER, modelChoice, prependOlder, startOptions, whyNot } from '../src/model.ts';

test('起動の項目は、空と既定の値を渡さない', () => {
  assert.deepEqual(startOptions({ cwd: ' /w ', model: '', permissionMode: 'default', account: 'default' }), { cwd: '/w' });
  assert.deepEqual(startOptions({ cwd: '/w', model: ' opus ', permissionMode: 'plan', account: 'work' }), { cwd: '/w', model: 'opus', permissionMode: 'plan', account: 'work' });
});

test('モデルの選び欄は、別名ならその名前、ほかの名前なら「その他」', () => {
  assert.equal(modelChoice(''), '');
  assert.equal(modelChoice('sonnet'), 'sonnet');
  assert.equal(modelChoice('claude-opus-4-1'), MODEL_OTHER);
});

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

test('見出しのアカウント: ラベルと区分、上限の状態を出し、身元が無ければ分からない', () => {
  const work: Account = { id: 'p1', label: '仕事', kind: 'profile', group: 'work', limit: { state: 'warning', utilization: 0.82, seenAt: 1 }, identity: { email: 'a@x.com', plan: 'max', seenAt: 1 } };
  assert.deepEqual(accountLabel({ account: 'p1' } as Conversation, [work]), { text: '仕事（work） 上限が近い 82%', detail: '身元 a@x.com max' });
  assert.deepEqual(accountLabel({ account: 'default' } as Conversation, [{ id: 'default', label: '既定', kind: 'default' }]), { text: '既定', detail: '身元 分からない' });
  assert.deepEqual(accountLabel({ account: 'default' } as Conversation, []), { text: '既定', detail: '身元 分からない' });
});

test('アカウントの差分は同じ id を置き換え、消えたものを除く', () => {
  const a = (id: string, label = id): Account => ({ id, label, kind: 'profile' });
  assert.deepEqual(applyAccounts([a('x'), a('y')], { upsert: [a('y', 'Y')], remove: ['x'] }), [a('y', 'Y')]);
});
