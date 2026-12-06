import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTarget, rowLabel } from '../src/model.ts';

test('開き直したとき、Intent の端末が残っていればつなぎ、消えていれば選び直させる', () => {
  const list = [{ id: 't1', title: 'cmd.exe', cwd: '/', alive: true }];
  assert.equal(resolveTarget(list, 't1'), 't1');
  assert.equal(resolveTarget(list, 'gone'), undefined);
  assert.equal(resolveTarget(list, undefined), undefined);
});

test('一覧の行は、会話の端末と終わった端末に印を付ける', () => {
  assert.equal(rowLabel({ id: 'a', title: '題', cwd: '/', alive: true, conversation: 'c' }), '会話 · 題');
  assert.equal(rowLabel({ id: 'b', title: 'cmd.exe', cwd: '/', alive: false, exitCode: 1 }), 'cmd.exe（終了 1）');
});
