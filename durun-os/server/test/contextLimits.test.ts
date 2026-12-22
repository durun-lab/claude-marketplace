import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Context } from '@durun-os/sdk/contexts';
import type { Conversation, ConversationPlace, ConversationState, Sender } from '@durun-os/sdk/sessions';
import { checkContextLimits, DEFAULT_LIMITS, parseContextLimits } from '../src/contextLimits.ts';

type Member = { id: string; by?: string; replacedBy?: string; state?: ConversationState; place?: ConversationPlace; unsent?: true };

const check = (members: Member[], from: string, limits = DEFAULT_LIMITS): (() => void) => {
  const rows = members.map((m) => ({ conversation: m.id, startedBy: (m.by ? { kind: 'agent', id: m.by } : { kind: 'human' }) as Sender, joinedAt: 0, ...(m.replacedBy ? { replacedBy: m.replacedBy } : {}) }));
  const context = { members: rows } as unknown as Context;
  const find = (id: string) => members.find((m) => m.id === id);
  return () =>
    checkContextLimits(context, from, limits, {
      conversationOf: (id) => ({ state: find(id)?.state ?? 'idle', ...(find(id)?.place ? { place: find(id)?.place } : {}) }) as Conversation,
      hasUnsent: (id) => find(id)?.unsent === true,
    });
};

test('深さは始めた会話をさかのぼって数え、上限を超える会話は足せない', () => {
  const members: Member[] = [{ id: 'a' }, { id: 'b', by: 'a' }, { id: 'c', by: 'b' }];
  assert.doesNotThrow(check(members, 'a'));
  assert.doesNotThrow(check(members, 'b'));
  assert.throws(check(members, 'c'), /自分の深さは 2 で、足す会話の深さは 3 になり、上限の 2 を超えます/);
  assert.throws(check(members, 'a', { maxDepth: 0, maxRunning: 8 }), /上限の 0 を超えます/);
});

test('引き継いだ会話は前の会話の送り手を持つので、深さが増えない', () => {
  // b を b2 が引き継ぎ、b が足した c の送り手は b2 に付け替わる。
  const members: Member[] = [{ id: 'a' }, { id: 'b', by: 'a', replacedBy: 'b2', state: 'stopped' }, { id: 'b2', by: 'a' }, { id: 'c', by: 'b2' }];
  assert.doesNotThrow(check(members, 'b2'));
  assert.throws(check(members, 'c'), /自分の深さは 2/);
});

test('動いているか待機中の会話を数え、止まった・引き継ぎ済み・一覧から外した会話は数えない', () => {
  const limits = { maxDepth: 2, maxRunning: 4 };
  const idle: Member[] = [{ id: 'a', state: 'working' }, { id: 'b', state: 'idle' }, { id: 'c', state: 'waiting' }];
  const gone: Member[] = [
    { id: 'd', state: 'stopped' },
    { id: 'e', state: 'failed' },
    { id: 'f', state: 'idle', replacedBy: 'a' },
    { id: 'g', state: 'idle', place: 'archive' },
    { id: 'h', state: 'idle', place: 'trash' },
  ];
  assert.doesNotThrow(check([...idle, ...gone], 'a', limits));
  assert.throws(check([...idle, ...gone, { id: 'i', state: 'starting' }], 'a', limits), /会話は 4 件で、上限の 4 件/);
  // 起動できずに発言を待たせている会話は、待機中に数える。
  assert.throws(check([...idle, { id: 'i', state: 'stopped', unsent: true }], 'a', limits), /会話は 4 件/);
});

test('ホストから届いた上限を読み、整数でない値と負の値は前の値を残す', () => {
  assert.deepEqual(parseContextLimits({ maxDepth: 0, maxRunning: 20 }, DEFAULT_LIMITS), { maxDepth: 0, maxRunning: 20 });
  assert.deepEqual(parseContextLimits({ maxDepth: -1, maxRunning: 1.5 }, DEFAULT_LIMITS), DEFAULT_LIMITS);
  assert.deepEqual(parseContextLimits(undefined, DEFAULT_LIMITS), DEFAULT_LIMITS);
});
