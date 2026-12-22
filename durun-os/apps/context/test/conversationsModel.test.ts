import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextMember, Conversation } from '@durun-os/sdk';
import { applyConversations, handedOverRows, remainingOf, rowsOf } from '../src/conversationsModel.ts';

const conv = (id: string, over: Partial<Conversation> = {}): Conversation => ({ id, title: id, state: 'idle', can: { handover: true }, ...over }) as Conversation;
const member = (conversation: string): ContextMember => ({ conversation, startedBy: { kind: 'human' }, joinedAt: 0 });

test('残量は自動 compact が走る位置から使用量を引いた割合とトークン数。使用量が無ければ何も出さない', () => {
  assert.deepEqual(remainingOf({ used: 201_850, size: 367_000 }), { percent: '45%', detail: '自動 compact まで 165,150 / 367,000 トークン' });
  assert.equal(remainingOf({ used: 210_000, size: 200_000 })?.percent, '0%');
  assert.equal(remainingOf(undefined), undefined);
});

test('コンテキストに属する会話だけを、加わった順に並べる', () => {
  const list = [conv('other'), conv('b', { state: 'working', contextWindow: { used: 1, size: 10 } }), conv('a')];
  const rows = rowsOf([member('a'), member('b'), member('まだ')], list);
  assert.deepEqual(rows.map((r) => [r.id, r.state, r.remaining?.percent]), [['a', '待機', undefined], ['b', '作業中', '90%']]);
});

test('引き継ぎ済みの会話は分けて、新しく引き継いだものから並べ、引き継げない会話は理由を持つ', () => {
  const list = [conv('a'), conv('b'), conv('c', { can: { handover: { no: '作業中です' } } as Conversation['can'] })];
  const members: ContextMember[] = [{ ...member('a'), replacedBy: 'b', leftAt: 1 }, { ...member('b'), replaces: 'a', replacedBy: 'c', leftAt: 2 }, { ...member('c'), replaces: 'b' }];
  assert.deepEqual(rowsOf(members, list).map((r) => [r.id, r.noHandover]), [['c', '作業中です']]);
  assert.deepEqual(handedOverRows(members, list).map((r) => r.id), ['b', 'a']);
});

test('差分は会話を丸ごと置き換えるので、使用量が無くなれば残量も消える', () => {
  const next = applyConversations([conv('a', { contextWindow: { used: 1, size: 10 } }), conv('b')], { upsert: [conv('a')], remove: ['b'] });
  assert.deepEqual(rowsOf([member('a'), member('b')], next), [{ id: 'a', title: 'a', state: '待機' }]);
});

test('アーカイブかゴミ箱にある会話は、引き継ぎ済みの会話も含めて出さない', () => {
  const list = [conv('a', { place: 'archive' }), conv('b'), conv('c', { place: 'trash' })];
  const members: ContextMember[] = [{ ...member('a'), replacedBy: 'b', leftAt: 1 }, { ...member('b'), replaces: 'a' }, member('c')];
  assert.deepEqual(rowsOf(members, list).map((r) => r.id), ['b']);
  assert.deepEqual(handedOverRows(members, list), []);
});
