import assert from 'node:assert/strict';
import { test } from 'node:test';
import { insertAt, shortRef } from '../client/attach.ts';

test('カーソルの位置に入れ、前の語とは空白で区切り、後ろに空白を足す', () => {
  assert.deepEqual(insertAt('', 0, 'PROJ-1'), { value: 'PROJ-1 ', caret: 7 });
  assert.deepEqual(insertAt('見て', 2, 'a.ts'), { value: '見て a.ts ', caret: 8 });
  assert.deepEqual(insertAt('見て \n続き', 3, 'a.ts'), { value: '見て a.ts \n続き', caret: 8 });
});

test('セッションのリポジトリの PR と Issue は #番号に、JIRA の課題はキーに縮める', () => {
  const repos = ['https://github.com/acme/web'];
  assert.equal(shortRef('https://github.com/acme/web/pull/123', repos), '#123');
  assert.equal(shortRef('https://github.com/Acme/Web/issues/7#issuecomment-1', repos), '#7');
  assert.equal(shortRef('https://github.com/acme/api/pull/123', repos), 'https://github.com/acme/api/pull/123');
  assert.equal(shortRef('https://github.com/acme/web/pull/123/files', repos), 'https://github.com/acme/web/pull/123/files');
  assert.equal(shortRef('https://example.atlassian.net/browse/CATS-42', repos), 'CATS-42');
  assert.equal(shortRef('/tmp/a.md', repos), '/tmp/a.md');
});
