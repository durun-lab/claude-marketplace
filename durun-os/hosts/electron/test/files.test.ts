import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listDir, rootsOf } from '../src/main/files.ts';

const withDir = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'durun-files-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('list は項目の名前・種類・大きさ・更新日時を返す', async () => {
  await withDir(async (dir) => {
    await mkdir(join(dir, 'sub'));
    await writeFile(join(dir, 'a.txt'), 'hello');
    const entries = (await listDir(dir)).sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(entries.map((e) => [e.name, e.kind, e.size]), [['a.txt', 'file', 5], ['sub', 'dir', 0]]);
    assert.ok(entries.every((e) => e.mtime > 0));
  });
});

test('list は名前が . で始まる項目だけを hidden にする', async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, '.dot'), '');
    await writeFile(join(dir, 'plain'), '');
    const by = Object.fromEntries((await listDir(dir)).map((e) => [e.name, e.hidden]));
    assert.deepEqual(by, { '.dot': true, plain: undefined });
  });
});

test('フォルダが読めなければ、パスと理由を message にして reject する', async () => {
  await withDir(async (dir) => {
    await assert.rejects(listDir(join(dir, 'none')), /none: 見つかりません/);
    await writeFile(join(dir, 'f'), '');
    await assert.rejects(listDir(join(dir, 'f')), /フォルダではありません|ENOTDIR/);
  });
});

test('roots は Windows ではホームと存在するドライブ、それ以外ではホームと / を返す', async () => {
  const win = await rootsOf('win32', 'C:\\Users\\me', async (p) => p === 'C:\\' || p === 'E:\\');
  assert.deepEqual(win, [{ name: 'me', path: 'C:\\Users\\me' }, { name: 'C:', path: 'C:\\' }, { name: 'E:', path: 'E:\\' }]);
  assert.deepEqual(await rootsOf('linux', '/home/me'), [{ name: 'me', path: '/home/me' }, { name: '/', path: '/' }]);
});
