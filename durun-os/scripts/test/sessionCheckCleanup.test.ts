import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse } from 'node:path';
import { test } from 'node:test';
import { currentPlatform, type PlatformEnv, projectDirName } from '../../claude-link/src/platform.ts';
import { type CleanupDeps, cleanupRun, WORK_PREFIX } from '../sessionCheckCleanup.ts';

const put = (path: string, body = ''): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  return path;
};

const MINE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

/** この回の作業場と、人間の別の作業場を並べた偽の置き場所。 */
const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'cleanup-'));
  const config = join(root, 'claude');
  const platform: PlatformEnv = { os: currentPlatform().os, env: { CLAUDE_CONFIG_DIR: config }, home: root };
  const run = (work: string, pid: number, id: string) => {
    mkdirSync(work, { recursive: true });
    const record = put(join(config, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd: work }));
    const key = put(join(config, 'sessions', `${pid}.abc.key`));
    const log = put(join(config, 'projects', projectDirName(work), `${id}.jsonl`));
    const history = put(join(config, 'file-history', id, 'f'));
    const sessionEnv = put(join(config, 'session-env', id, 'f'));
    return { work, record, key, log, history, sessionEnv, files: [record, key, log, history, sessionEnv] };
  };
  // 作業場は本物と同じく一時ディレクトリの直下に作る。
  const fresh = () => realpathSync.native(mkdtempSync(join(tmpdir(), WORK_PREFIX)));
  const mine = run(fresh(), 101, MINE);
  const other = run(fresh(), 202, OTHER);
  return { root, platform, config, run, mine, other };
};

const liveness = (alive: boolean, osStartMs?: number): CleanupDeps['liveness'] => async (_p, r) => ({ pid: r.pid, alive, signal: alive, startedAtMs: 1, osStartMs });
const left = (files: string[]) => files.filter((f) => existsSync(f)).map((f) => basename(f));

test('この回の記録・会話ログ・作業場だけを消し、ほかの回のものは残す', async () => {
  const s = setup();
  const notes = await cleanupRun({ work: s.mine.work, platform: s.platform, keep: false }, { liveness: liveness(false) });
  assert.deepEqual(notes, []);
  assert.deepEqual(left([...s.mine.files, s.mine.work]), []);
  assert.equal(left([...s.other.files, s.other.work]).length, s.other.files.length + 1);
});

test('動いているこの回の claude は、止めてから記録を消す', async () => {
  const s = setup();
  const killed: number[] = [];
  await cleanupRun({ work: s.mine.work, platform: s.platform, keep: false }, { liveness: liveness(true, 1), kill: async (_p, pid) => void killed.push(pid) });
  assert.deepEqual(killed, [101]);
  assert.equal(existsSync(s.mine.record), false);
});

test('開始時刻を確かめられないプロセスは、止めず、記録も残す', async () => {
  const s = setup();
  const killed: number[] = [];
  const notes = await cleanupRun({ work: s.mine.work, platform: s.platform, keep: false }, { liveness: liveness(true), kill: async (_p, pid) => void killed.push(pid) });
  assert.deepEqual(killed, []);
  assert.equal(existsSync(s.mine.record), true);
  assert.match(notes[0], /pid 101/);
});

test('残す指定なら、記録だけを消す', async () => {
  const s = setup();
  await cleanupRun({ work: s.mine.work, platform: s.platform, keep: true }, { liveness: liveness(false) });
  assert.deepEqual(left(s.mine.files), [`${MINE}.jsonl`, 'f', 'f']);
  assert.equal(existsSync(s.mine.work), true);
});

test('足したアカウントがあれば、作業場を残す', async () => {
  const s = setup();
  put(join(s.mine.work, 'data', 'accounts', 'acc', '.credentials.json'));
  const notes = await cleanupRun({ work: s.mine.work, platform: s.platform, keep: false }, { liveness: liveness(false) });
  assert.equal(existsSync(s.mine.work), true);
  assert.equal(existsSync(s.mine.log), false);
  assert.match(notes[0], /logout/);
});

/** 動いていると答える判定と、止めた pid を覚える偽の kill。 */
const spy = () => {
  const killed: number[] = [];
  return { killed, deps: { liveness: liveness(true, 1), kill: async (_p: PlatformEnv, pid: number) => void killed.push(pid) } };
};

test('作業場の形でなければ、何も消さず、プロセスも止めない', async () => {
  const s = setup();
  // 人間の作業フォルダに似せたもの。名前は合っていても、一時ディレクトリの直下に無い。
  const lookalike = s.run(join(s.root, `${WORK_PREFIX}AbC123`), 303, '33333333-3333-4333-8333-333333333333');
  const wrongName = s.run(realpathSync.native(mkdtempSync(join(tmpdir(), 'durun-os-session-'))), 404, '44444444-4444-4444-8444-444444444444');
  const shortSuffix = join(tmpdir(), `${WORK_PREFIX}ab`);
  mkdirSync(shortSuffix, { recursive: true });
  const all = [s.mine, s.other, lookalike, wrongName];
  const files = all.flatMap((r) => r.files);
  for (const work of ['', '.', tmpdir(), s.root, parse(s.root).root, lookalike.work, wrongName.work, shortSuffix, join(tmpdir(), `${WORK_PREFIX}nothing1`)]) {
    const { killed, deps } = spy();
    const notes = await cleanupRun({ work, platform: s.platform, keep: false }, deps);
    assert.match(notes[0], /何も消していません/, work);
    assert.deepEqual(killed, [], work);
    assert.equal(left(files).length, files.length, work);
  }
  rmdirSync(shortSuffix);
  assert.equal(all.every((r) => existsSync(r.work)), true);
});

test('名前の終わりだけが一致する別のプロジェクトは残す', async () => {
  const s = setup();
  const name = basename(s.mine.work);
  const others = [`C--Users-x-foo-${name}`, `D--${name}`, name].map((dir) => put(join(s.config, 'projects', dir, `${OTHER}.jsonl`)));
  await cleanupRun({ work: s.mine.work, platform: s.platform, keep: false }, { liveness: liveness(false) });
  assert.equal(others.every((f) => existsSync(f)), true);
  assert.equal(existsSync(s.mine.log), false);
  assert.equal(existsSync(s.other.history), true);
});

test('会話ログが当たらなければ、消さずに場所を知らせる', async () => {
  const s = setup();
  rmSync(dirname(s.mine.log), { recursive: true });
  const notes = await cleanupRun({ work: s.mine.work, platform: s.platform, keep: false }, { liveness: liveness(false) });
  assert.match(notes[0], /残っているかもしれない場所/);
  assert.equal(left([s.mine.history, s.mine.sessionEnv]).length, 2);
});

test('session id の形でない会話ログの名前では、付随ファイルを消さない', async () => {
  const s = setup();
  put(join(dirname(s.mine.log), 'notes.jsonl'));
  const kept = put(join(s.config, 'file-history', 'notes', 'f'));
  const notes = await cleanupRun({ work: s.mine.work, platform: s.platform, keep: false }, { liveness: liveness(false) });
  assert.equal(existsSync(kept), true);
  assert.match(notes[0], /notes/);
});
