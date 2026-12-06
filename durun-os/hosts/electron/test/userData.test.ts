import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { migrateUserData, userDataDir } from '../src/main/userData.ts';

test('保存先はデータディレクトリの下の electron で、DURUN_OS_USER_DATA が勝つ', () => {
  assert.equal(userDataDir({}, '/d'), join('/d', 'electron'));
  assert.equal(userDataDir({ DURUN_OS_USER_DATA: '/u' }, '/d'), '/u');
});

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'durun-ud-'));
  const from = join(root, 'old');
  mkdirSync(join(from, 'workspace'), { recursive: true });
  mkdirSync(join(from, 'Cache'));
  writeFileSync(join(from, 'workspace', 'layout.json'), '{"a":1}');
  return { from, to: join(root, 'new') };
};

test('新しい場所が無ければ workspace を一度だけコピーし、元は消さない', () => {
  const { from, to } = setup();
  assert.equal(migrateUserData(from, to), 'copied');
  assert.equal(readFileSync(join(to, 'workspace', 'layout.json'), 'utf8'), '{"a":1}');
  assert.ok(existsSync(join(from, 'workspace', 'layout.json')));
  assert.ok(!existsSync(join(to, 'Cache')));
  writeFileSync(join(to, 'workspace', 'layout.json'), '{"a":2}');
  assert.equal(migrateUserData(from, to), 'skipped');
  assert.equal(readFileSync(join(to, 'workspace', 'layout.json'), 'utf8'), '{"a":2}');
});

test('旧い場所に値が無いときは何もしない', () => {
  const { from, to } = setup();
  assert.equal(migrateUserData(join(from, 'none'), to), 'skipped');
  assert.ok(!existsSync(to));
});
