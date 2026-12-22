import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation, Pending } from '@durun-os/sdk';
import { asksOf } from '../src/permission.ts';

const conversation = (pending: Pending[], answer: Conversation['can']['answer'] = true): Conversation => ({ id: 'c1', pending, can: { answer } }) as Conversation;
const permission = (id: string, tool: string, input: unknown): Pending => ({ id, kind: 'permission', tool, input });

test('質問と要点を出せない確認は除き、残りを届いた順に出す', () => {
  const c = conversation([permission('p1', 'Bash', { command: 'ls' }), { id: 'q1', kind: 'question', questions: [] }, permission('p2', 'mcp__x__y', {}), permission('p3', 'Read', { file_path: '/a' })]);
  assert.deepEqual(asksOf(c).map((a) => [a.id, a.tool, a.line]), [['p1', 'Bash', 'ls'], ['p3', 'Read', '/a']]);
  assert.deepEqual(asksOf(undefined), []);
});

test('答えられないときは理由を持つ', () => {
  const [ask] = asksOf(conversation([permission('p1', 'Bash', { command: 'ls' })], { no: '引き継ぎの途中です' }));
  assert.equal(ask?.no, '引き継ぎの途中です');
});
