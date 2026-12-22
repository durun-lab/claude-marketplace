import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBindings } from '../src/main/bindings.ts';

test('割り当ての上書きはファイルに残り、読めない行とファイルは捨てて開く', () => {
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-bindings-'));
  try {
    const row = { input: { kind: 'key', key: 'ctrl+k' }, command: 'edit.undo' };
    const a = createBindings(dir);
    assert.deepEqual(a.list(), []);
    a.set([row, { command: 'broken' }]);
    assert.deepEqual(createBindings(dir).list(), [row]);
    writeFileSync(join(dir, 'bindings.json'), '{ broken');
    assert.deepEqual(createBindings(dir).list(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
