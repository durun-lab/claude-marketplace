import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createChanges, parseNameStatus, parseNumstat, parseUnified, UnknownFile } from '../src/changes.ts';
import { handleChanges } from '../src/changesHttp.ts';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });

/** main に 2 ファイルを置き、feature で 1 つコミットし、さらに作業ツリーを変えたリポジトリ。 */
const repo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-changes-'));
  dirs.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
  writeFileSync(join(dir, 'gone.txt'), 'bye\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feature');
  writeFileSync(join(dir, 'committed.txt'), 'x\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'feature');
  writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\nfour\n');
  rmSync(join(dir, 'gone.txt'));
  writeFileSync(join(dir, 'new.txt'), 'hello\nworld\n');
  writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
  return dir;
};

test('作業ツリーと HEAD: 変えた・消した・まだ git に無いファイルを、行数つきで並べる', async () => {
  const dir = repo();
  const changes = createChanges({ cwdOf: (id) => (id === 'c1' ? dir : undefined) });
  const set = await changes.list('c1', 'head');
  assert.ok(set);
  assert.equal(set.error, undefined);
  assert.equal(set.baseLabel, 'HEAD');
  assert.deepEqual(
    set.files.map((f) => [f.path, f.status, f.additions, f.deletions, f.binary ?? false]),
    [
      ['a.txt', 'modified', 2, 1, false],
      ['bin.dat', 'untracked', 0, 0, true],
      ['gone.txt', 'deleted', 0, 1, false],
      ['new.txt', 'untracked', 2, 0, false],
    ],
  );
  assert.equal(await changes.list('nope', 'head'), undefined);
});

test('main との分岐点: コミットした分も含める', async () => {
  const dir = repo();
  const changes = createChanges({ cwdOf: () => dir });
  const set = await changes.list('c1', 'branch');
  assert.equal(set?.baseLabel, 'main との分岐点');
  assert.ok(set?.files.some((f) => f.path === 'committed.txt' && f.status === 'added'));
});

test('1 ファイルの差分は、行番号つきの塊で返す。まだ git に無いファイルは全部を足した行にする', async () => {
  const dir = repo();
  const changes = createChanges({ cwdOf: () => dir });
  const a = await changes.file('c1', 'head', 'a.txt');
  assert.ok(a);
  assert.equal(a.hunks.length, 1);
  assert.deepEqual(
    a.hunks[0]?.lines.map((l) => [l.kind, l.text, l.old ?? null, l.new ?? null]),
    [
      ['context', 'one', 1, 1],
      ['del', 'two', 2, null],
      ['add', 'TWO', null, 2],
      ['context', 'three', 3, 3],
      ['add', 'four', null, 4],
    ],
  );
  const n = await changes.file('c1', 'head', 'new.txt');
  assert.deepEqual(n?.hunks[0]?.lines.map((l) => [l.kind, l.text, l.new]), [
    ['add', 'hello', 1],
    ['add', 'world', 2],
  ]);
  assert.equal((await changes.file('c1', 'head', 'bin.dat'))?.binary, true);
  await assert.rejects(changes.file('c1', 'head', '../outside.txt'), UnknownFile);
});

test('git のリポジトリでなければ、空の一覧に理由を付ける', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-nogit-'));
  dirs.push(dir);
  const set = await createChanges({ cwdOf: () => dir }).list('c1', 'head');
  assert.deepEqual(set?.files, []);
  assert.match(set?.error ?? '', /git のリポジトリではありません/);
});

/** main と feature が分かれ、feature は取得済みのリモートにだけある別のブランチも持つ。作業フォルダは main。 */
const diverged = () => {
  const dir = mkdtempSync(join(tmpdir(), 'compare-'));
  git(dir, 'init', '-q', '-b', 'main');
  const commit = (file: string): void => {
    writeFileSync(join(dir, file), `${file}\n`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', file);
  };
  commit('base.txt');
  git(dir, 'checkout', '-q', '-b', 'feature');
  commit('feature.txt');
  git(dir, 'update-ref', 'refs/remotes/origin/review-me', 'HEAD');
  git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/review-me');
  git(dir, 'checkout', '-q', 'main');
  commit('main.txt');
  return dir;
};

test('比較: 分かれた 2 つは、分岐点から比較先までを出す。作業フォルダに無いリモートのブランチも見られる', async () => {
  const dir = diverged();
  const changes = createChanges({ cwdOf: () => dir });
  for (const to of ['feature', 'origin/review-me']) {
    const set = await changes.list('c1', `main...${to}`);
    assert.equal(set?.error, undefined);
    // main だけのコミットは含めない。
    assert.deepEqual(set?.files.map((f) => f.path), ['feature.txt']);
    assert.match(set?.baseLabel ?? '', new RegExp(`^main\\.\\.\\.${to}（[0-9a-f]{7}\\.\\.[0-9a-f]{7}、1 コミット）$`));
  }
  assert.equal((await changes.file('c1', 'main...feature', 'feature.txt'))?.hunks[0]?.lines[0]?.text, 'feature.txt');
  assert.deepEqual((await changes.list('c1', 'feature...main'))?.files.map((f) => f.path), ['main.txt']);
});

test('比較: ブランチの一覧はローカルと取得済みのリモートで、origin/HEAD は並べない', async () => {
  const changes = createChanges({ cwdOf: (id) => (id === 'c1' ? diverged() : undefined) });
  const list = await changes.branches('c1');
  assert.deepEqual([...(list?.local ?? [])].sort(), ['feature', 'main']);
  assert.deepEqual(list?.remote, ['origin/review-me']);
  assert.equal(await changes.branches('nope'), undefined);
});

test('比較: オプションと読まれる値と、コミット 1 つにならない書き方は git に渡す前に断る', async () => {
  const dir = diverged();
  const calls: string[][] = [];
  const changes = createChanges({ cwdOf: () => dir, git: async (cwd, args) => (calls.push(args), git(cwd, ...args)) });
  for (const [from, to] of [['--output=x', 'main'], ['main', '-p'], ['main', 'HEAD:base.txt'], ['main', 'a b'], ['main', '.hidden']]) {
    const set = await changes.list('c1', `${from}...${to}`);
    assert.ok(set?.error, `${from}...${to}`);
    assert.deepEqual(set?.files, []);
  }
  assert.ok(!calls.flat().some((a) => a.startsWith('--output') || a === '-p' || a.includes(':') || a === 'a b^{commit}'), JSON.stringify(calls));
  assert.match((await changes.list('c1', 'main...nope'))?.error ?? '', /比較先 のコミットが見つかりません/);
});

test('比較: 共通のコミットが無ければ、理由を出す', async () => {
  const dir = diverged();
  git(dir, 'checkout', '-q', '--orphan', 'other');
  git(dir, 'commit', '-q', '-m', 'other');
  assert.match((await createChanges({ cwdOf: () => dir }).list('c1', 'main...other'))?.error ?? '', /共通のコミットがありません/);
});

test('HTTP: base を確かめ、一覧に無いファイルは 404', async () => {
  const dir = repo();
  const changes = createChanges({ cwdOf: (id) => (id === 'c1' ? dir : undefined) });
  const url = (p: string) => new URL(`http://localhost/api/host/changes/${p}`);
  assert.equal((await handleChanges(changes, 'GET', url('c1?base=x')))?.status, 400);
  assert.equal((await handleChanges(changes, 'GET', url('c1?base=head')))?.status, 200);
  assert.equal((await handleChanges(changes, 'GET', url('c1?base=main...HEAD')))?.status, 200);
  assert.equal((await handleChanges(changes, 'GET', url('c1?base=...HEAD')))?.status, 400);
  assert.equal((await handleChanges(changes, 'GET', url('c1/refs')))?.status, 200);
  assert.equal((await handleChanges(changes, 'GET', url('c2/refs')))?.status, 404);
  assert.equal((await handleChanges(changes, 'GET', url('c2?base=head')))?.status, 404);
  assert.equal((await handleChanges(changes, 'GET', url('c1/file?base=head&path=a.txt')))?.status, 200);
  assert.equal((await handleChanges(changes, 'GET', url('c1/file?base=head&path=zzz')))?.status, 404);
  assert.equal(await handleChanges(changes, 'GET', new URL('http://localhost/api/host/contexts')), undefined);
});

test('読み方: 名前を変えたファイルと、バイナリの行数', () => {
  assert.deepEqual(parseNameStatus('M\0a.txt\0R090\0old.txt\0new.txt\0'), [
    { path: 'a.txt', status: 'modified' },
    { oldPath: 'old.txt', path: 'new.txt', status: 'renamed' },
  ]);
  const n = parseNumstat('1\t2\ta.txt\0-\t-\tb.bin\x003\t0\t\0old.txt\0new.txt\0');
  assert.deepEqual(n.get('a.txt'), { additions: 1, deletions: 2, binary: false });
  assert.deepEqual(n.get('b.bin'), { additions: 0, deletions: 0, binary: true });
  assert.deepEqual(n.get('new.txt'), { additions: 3, deletions: 0, binary: false });
  const cut = parseUnified('@@ -1,3 +1,3 @@\n a\n-b\n+c\n d\n', 2);
  assert.equal(cut.truncated, true);
  assert.equal(cut.hunks[0]?.lines.length, 2);
  assert.equal(parseUnified('diff --git a/x b/x\nBinary files a/x and b/x differ\n').binary, true);
});
