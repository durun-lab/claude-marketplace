import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { currentPlatform, type PlatformEnv, projectDirName } from '../../claude-link/src/platform.ts';
import { type CleanupDeps, cleanupRun } from '../sessionCheckCleanup.ts';

const put = (path: string, body = ''): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  return path;
};

/** この回の作業場と、人間の別の作業場を並べた偽の置き場所。 */
const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'cleanup-'));
  const config = join(root, 'claude');
  const platform: PlatformEnv = { os: currentPlatform().os, env: { CLAUDE_CONFIG_DIR: config }, home: root };
  const run = (name: string, pid: number, id: string) => {
    const work = join(root, name);
    mkdirSync(work);
    const record = put(join(config, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd: work }));
    const key = put(join(config, 'sessions', `${pid}.abc.key`));
    const log = put(join(config, 'projects', projectDirName(work), `${id}.jsonl`));
    const history = put(join(config, 'file-history', id, 'f'));
    const sessionEnv = put(join(config, 'session-env', id, 'f'));
    return { work, record, key, log, history, sessionEnv, files: [record, key, log, history, sessionEnv] };
  };
  const mine = run('durun-os-session-check-AbC123', 101, 'aaaa');
  const other = run('durun-os-session-check-XyZ789', 202, 'bbbb');
  return { platform, config, mine, other };
};

const liveness = (alive: boolean, osStartMs?: number): CleanupDeps['liveness'] => async (_p, r) => ({ pid: r.pid, alive, signal: alive, osStartMs });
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
  assert.deepEqual(left(s.mine.files), ['aaaa.jsonl', 'f', 'f']);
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
