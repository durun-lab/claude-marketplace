import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeEnv, type Driver, type DriverEvent, type LaunchOptions } from '@durun-os/claude-link/driver';
import { type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { Account, Conversation } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createConversations } from '../src/conversationsHttp.ts';

const line = (type: string, uuid: string, parentUuid: string | null) => JSON.stringify({ type, uuid, parentUuid, timestamp: '2026-12-06T00:00:00.000Z', message: { role: type, content: uuid, ...(type === 'assistant' ? { id: `m-${uuid}` } : {}) } });
const LOG = [line('user', 'u1', null), line('assistant', 'a1', 'u1'), line('user', 'u2', 'a1'), line('assistant', 'a2', 'u2')].join('\n');
const FORKED = 'forked';

/** 仕事用のアカウントで始めた、会話ログのある会話。onRewind はファイルを戻している間に起こすこと。 */
const setup = async (onRewind: (emit: (e: DriverEvent) => void) => void = () => undefined) => {
  const dir = mkdtempSync(join(tmpdir(), 'fork-acc-'));
  const claude = join(dir, 'claude');
  const logDir = join(claude, 'projects', projectDirName(dir));
  mkdirSync(logDir, { recursive: true });
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const launches: LaunchOptions[] = [];
  const forks: string[] = [];
  const driver: Driver = {
    fork: async (from) => {
      forks.push(from);
      writeFileSync(join(logDir, `${FORKED}.jsonl`), LOG);
      return FORKED;
    },
    launch: (opts, on) => {
      launches.push(opts);
      return { send: () => undefined, interrupt: async () => undefined, setModel: async () => undefined, answer: () => false, rewindFiles: async () => (onRewind(on), { ok: true }), close: () => on({ kind: 'exit' }) };
    },
  };
  const service = createConversations({ dataDir: join(dir, 'data'), bus: createBus({ epoch: 'e' }), driver, platform, titleOf: async () => undefined });
  const call = async (path: string, body?: unknown) => (await service.handle('POST', new URL(`/api/host/${path}`, 'http://x'), async () => body)) ?? { status: 404 };
  const account = (await call('accounts', { label: '仕事', kind: 'profile', group: 'work' })).body as Account;
  const source = (await call('conversations', { cwd: dir, account: account.id })).body as Conversation;
  writeFileSync(join(logDir, `${source.claudeSessionId}.jsonl`), LOG);
  /** 最後の起動が claude に渡す、資格情報の置き場所。 */
  const launchedDir = (): string | undefined => claudeEnv(platform, 'c', launches.at(-1)?.account).CLAUDE_SECURESTORAGE_CONFIG_DIR;
  return { service, call, account, source, forks, launches, launchedDir, accountDir: join(dir, 'data', 'accounts', account.id) };
};

for (const [name, op, body] of [
  ['分岐', 'fork', {}],
  ['分岐での rewind', 'rewind', { to: 'u2', files: false, as: 'fork' }],
] as const)
  test(`${name}で作った会話は、元の会話のアカウントで起動する`, async () => {
    const s = await setup();
    const made = (await s.call(`conversations/${s.source.id}/${op}`, body)).body as Conversation;
    assert.equal(made.account, s.account.id);
    await s.call(`conversations/${made.id}/send`, { clientId: 'k1', text: '続き' });
    assert.equal(s.launches.length, 1);
    assert.equal(s.launchedDir(), s.accountDir);
    s.service.close();
  });

test('元の会話のアカウントを替えた後の分岐は、替えた先のアカウントを引き継ぐ', async () => {
  const s = await setup();
  await s.call(`conversations/${s.source.id}/account`, { account: 'default', confirm: true });
  assert.equal(((await s.call(`conversations/${s.source.id}/fork`)).body as Conversation).account, 'default');
  s.service.close();
});

test('ファイルを戻している間に身元の違いが届いたら、分岐での rewind を断り、会話ログも写さない', async () => {
  const s = await setup((emit) => {
    emit({ kind: 'identity', email: 'a@example.com' });
    emit({ kind: 'identity', email: 'b@example.com' });
  });
  const r = await s.call(`conversations/${s.source.id}/rewind`, { to: 'u2', files: true, as: 'fork' });
  assert.equal(r.status, 409);
  assert.match((r.body as { error: string }).error, /身元/);
  assert.deepEqual(s.forks, []);
  s.service.close();
});
