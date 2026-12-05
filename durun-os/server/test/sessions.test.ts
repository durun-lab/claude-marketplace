import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSession } from '../src/sessions.ts';

test('セッションの記録から、id と作業フォルダの名前で呼び名を作る', () => {
  const s = parseSession({ sessionId: '58d87796-aaaa', pid: 42, cwd: 'E:/git-repos/claude-marketplace', status: 'busy', updatedAt: 5 });
  assert.deepEqual(s, { id: '58d87796-aaaa', pid: 42, name: 'claude-marketplace（58d87796）', status: 'busy', updatedAt: 5 });
});

test('欠けた記録は読まない', () => {
  assert.equal(parseSession({ sessionId: 'x', cwd: '/a' }), undefined);
  assert.equal(parseSession(null), undefined);
});
