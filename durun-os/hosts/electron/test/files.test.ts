import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { flagsOf, listDir, parseAttributes, rootsOf } from '../src/main/files.ts';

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

test('フォルダが読めなければ、パスと理由を message にして reject する', async () => {
  await withDir(async (dir) => {
    await assert.rejects(listDir(join(dir, 'none')), /none: 見つかりません/);
    await writeFile(join(dir, 'f'), '');
    await assert.rejects(listDir(join(dir, 'f')), /フォルダではありません|ENOTDIR/);
  });
});

test('dir の出力から、隠し属性とシステム属性の名前を小文字で集める', () => {
  const a = parseAttributes(':H\r\n$RECYCLE.BIN\r\nDesktop.ini\r\n:S\r\ndesktop.ini\r\npagefile.sys\r\n');
  assert.deepEqual([...a.hidden], ['$recycle.bin', 'desktop.ini']);
  assert.deepEqual([...a.system], ['desktop.ini', 'pagefile.sys']);
});

test('Windows は属性（名前の大文字小文字は問わない）、ほかは . で始まる名前を hidden にする', () => {
  const a = parseAttributes(':H\nDesktop.ini\n:S\nDESKTOP.INI\n');
  assert.deepEqual(flagsOf('win32', 'desktop.INI', a), { hidden: true, system: true });
  assert.deepEqual(flagsOf('win32', '.git', a), {});
  assert.deepEqual(flagsOf('linux', '.git', a), { hidden: true });
  assert.deepEqual(flagsOf('darwin', 'a.txt', a), {});
});

test('list は Windows の属性を項目に付ける。ほかの OS では属性を読みに行かない', async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, 'Secret.txt'), '');
    await writeFile(join(dir, '.dot'), '');
    const asked: string[] = [];
    const run = async (p: string): Promise<string> => (asked.push(p), ':H\nsecret.TXT\n:S\n');
    const win = Object.fromEntries((await listDir(dir, 'win32', run)).map((e) => [e.name, e]));
    assert.equal(win['Secret.txt']?.hidden, true);
    assert.equal(win['.dot']?.hidden, undefined);
    const linux = Object.fromEntries((await listDir(dir, 'linux', run)).map((e) => [e.name, e]));
    assert.equal(linux['.dot']?.hidden, true);
    assert.equal(linux['Secret.txt']?.hidden, undefined);
    assert.deepEqual(asked, [dir]);
  });
});

test('roots は Windows ではホームと存在するドライブ、それ以外ではホームと / を返す', async () => {
  const win = await rootsOf('win32', 'C:\\Users\\me', async (p) => p === 'C:\\' || p === 'E:\\');
  assert.deepEqual(win, [{ name: 'me', path: 'C:\\Users\\me' }, { name: 'C:', path: 'C:\\' }, { name: 'E:', path: 'E:\\' }]);
  assert.deepEqual(await rootsOf('linux', '/home/me'), [{ name: 'me', path: '/home/me' }, { name: '/', path: '/' }]);
});
