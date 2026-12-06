import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFootprint, FOOTPRINT_FILE } from '../src/footprint.ts';
import { createFootprintCommands } from '../src/footprintCommands.ts';

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'durun-footprint-'));
  const dataDir = join(root, 'data');
  const ran: string[] = [];
  const fp = createFootprint({ dataDir, now: () => 1, run: async (c, a) => void ran.push([c, ...a].join(' ')) });
  return { root, dataDir, ran, fp };
};

test('記録は footprint.json に残り、同じものを足し直しても 1 つになる', () => {
  const { dataDir, root, fp } = setup();
  const path = join(root, 'a.txt');
  fp.record({ kind: 'file', path }, '最初');
  fp.record({ kind: 'file', path: join(root, 'b.txt') }, 'b');
  fp.record({ kind: 'file', path }, '二度目');
  assert.deepEqual(fp.list().map((e) => e.note), ['b', '二度目']);
  assert.ok(existsSync(join(dataDir, FOOTPRINT_FILE)));
  assert.equal(createFootprint({ dataDir }).list().length, 2);
});

test('外す予定の確認は何も変えない', async () => {
  const { root, fp } = setup();
  const path = join(root, 'a.txt');
  writeFileSync(path, 'x');
  fp.record({ kind: 'file', path }, 'a');
  const plan = await fp.remove({ apply: false });
  assert.equal(plan.length, 1);
  assert.ok(existsSync(path));
  assert.equal(fp.list().length, 1);
});

test('外すときは逆順で、記録したものだけを戻す', async () => {
  const { root, fp, ran } = setup();
  const file = join(root, 'a.txt');
  const dir = join(root, 'd');
  const other = join(root, 'other.txt');
  writeFileSync(file, 'x');
  writeFileSync(other, 'y');
  mkdirSync(dir);
  writeFileSync(join(dir, 'in.txt'), 'z');
  const settings = join(root, 'settings.json');
  writeFileSync(settings, JSON.stringify({ keep: 1, hooks: { durun: { url: 'u' } } }));
  fp.record({ kind: 'file', path: file }, 'a');
  fp.record({ kind: 'dir', path: dir }, 'd');
  fp.record({ kind: 'json-key', path: settings, keys: ['hooks', 'durun'], value: { url: 'u' } }, 's');
  fp.record({ kind: 'command', command: 'claude', args: ['plugin', 'uninstall', 'durun'] }, 'p');
  const results = await fp.remove({ apply: true });
  assert.deepEqual(results.map((r) => r.entry.note), ['p', 's', 'd', 'a']);
  assert.ok(results.every((r) => r.outcome === 'removed'));
  assert.deepEqual(ran, ['claude plugin uninstall durun']);
  assert.ok(!existsSync(file) && !existsSync(dir));
  assert.ok(existsSync(other));
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { keep: 1, hooks: {} });
  assert.deepEqual(fp.list(), []);
});

test('利用者が書き換えた設定は残し、もう無いものは missing にして記録から外す', async () => {
  const { root, fp } = setup();
  const settings = join(root, 'settings.json');
  writeFileSync(settings, JSON.stringify({ a: 'user-edited' }));
  fp.record({ kind: 'json-key', path: settings, keys: ['a'], value: 'ours' }, 's');
  fp.record({ kind: 'file', path: join(root, 'gone.txt') }, 'g');
  const results = await fp.remove({ apply: true });
  assert.deepEqual(results.map((r) => r.outcome), ['missing', 'changed']);
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { a: 'user-edited' });
  assert.deepEqual(fp.list(), []);
});

test('外すのに失敗したものだけが記録に残る', async () => {
  const { dataDir, root } = setup();
  const fp = createFootprint({
    dataDir,
    run: async () => {
      throw new Error('claude が無い');
    },
  });
  const path = join(root, 'a.txt');
  writeFileSync(path, 'x');
  fp.record({ kind: 'file', path }, 'a');
  fp.record({ kind: 'command', command: 'claude', args: ['x'] }, 'c');
  const results = await fp.remove({ apply: true });
  assert.deepEqual(results.map((r) => r.outcome), ['failed', 'removed']);
  assert.deepEqual(fp.list().map((e) => e.note), ['c']);
});

test('MCP の命令 os footprint は一覧を返し、footprint-remove は apply が true のときだけ外す', async () => {
  const { root, fp } = setup();
  const [list, remove] = createFootprintCommands(fp);
  const path = join(root, 'a.txt');
  writeFileSync(path, 'x');
  fp.record({ kind: 'file', path }, '説明');
  const listed = await list.run('s', {});
  assert.match((listed.content[0] as { text: string }).text, /a\.txt — 説明/);
  await remove.run('s', {});
  assert.ok(existsSync(path));
  await remove.run('s', { apply: true });
  assert.ok(!existsSync(path));
});
