import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AccountEnv, Driver, DriverEvent } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import type { Account, Conversation, Delivery, PtyInfo } from '@durun-os/sdk/sessions';
import { createAccounts } from '../src/accounts.ts';
import { createBus } from '../src/bus.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import { createTerminals } from '../src/terminals.ts';

/** 端末のプロセスも claude も偽物。端末の終わりは exits を呼んで起こす。 */
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'login-'));
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: join(dir, 'claude') }, home: dir };
  const launches: { account?: AccountEnv; emit: (e: DriverEvent) => void }[] = [];
  const driver: Driver = {
    fork: async () => 'forked',
    launch: (opts, on) => {
      launches.push({ account: opts.account, emit: on });
      return { send: () => undefined, interrupt: async () => undefined, setModel: async () => undefined, answer: () => false, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
    },
  };
  const exits: (() => void)[] = [];
  const bus = createBus({ epoch: 'e' });
  const terminals = createTerminals({ bus, spawn: () => ({ pid: 1, onData: () => undefined, onExit: (fn) => void exits.push(() => fn(0)), write: () => undefined, resize: () => undefined, kill: () => undefined }) });
  const commands: AccountEnv[] = [];
  const service = createConversations({ dataDir: join(dir, 'data'), bus, driver, platform, terminals, titleOf: async () => undefined, loginCommand: (account) => (commands.push(account), { file: 'claude', args: [], cwd: dir, env: {} }) });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const add = async (label: string) => (await call('POST', '/api/host/accounts', { label, kind: 'profile' })).body as Account;
  const loginOf = async (id: string) => ((await call('GET', '/api/host/accounts')).body as Account[]).find((a) => a.id === id)?.login;
  const start = async (account: string) => (await call('POST', '/api/host/conversations', { cwd: dir, account })).body as Conversation;
  const send = async (id: string, clientId: string) => (await call('POST', `/api/host/conversations/${id}/send`, { clientId, text: 'x' })).body as Delivery;
  return { dir, service, call, add, loginOf, start, send, launches, exits, commands };
};

test('ログイン: 置き場所を指した claude を端末で開き、途中は送信を待たせ、終えると流す。成否は会話の身元で分かる', async () => {
  const s = setup();
  const p = await s.add('仕事');
  assert.equal(await s.loginOf(p.id), 'needed');
  const opened = await s.call('POST', `/api/host/accounts/${p.id}/login`);
  assert.equal(opened.status, 200);
  assert.deepEqual(s.commands, [{ kind: 'profile', dir: join(s.dir, 'data', 'accounts', p.id) }]);
  assert.equal(await s.loginOf(p.id), 'open');
  // もう開いていれば、同じ端末を返す。
  assert.equal(((await s.call('POST', `/api/host/accounts/${p.id}/login`)).body as PtyInfo).id, (opened.body as PtyInfo).id);
  assert.equal((await s.call('POST', `/api/host/accounts/${p.id}/remove`)).status, 409);
  const c = await s.start(p.id);
  await s.send(c.id, 'k1');
  assert.equal(s.service.control.deliveryOf('k1')?.state, 'held');
  assert.equal(s.launches.length, 0);
  s.exits[0]();
  assert.equal(await s.loginOf(p.id), 'unchecked');
  assert.equal(s.launches.length, 1);
  // 身元の無い答えは、ログインできた証しにしない。
  s.launches[0].emit({ kind: 'identity' });
  assert.equal(await s.loginOf(p.id), 'unchecked');
  s.launches[0].emit({ kind: 'identity', email: 'a@example.com', organization: 'o1' });
  assert.equal(await s.loginOf(p.id), undefined);
  s.service.close();
});

test('ログイン: 既定のアカウントの端末は開かず、無いアカウントは 404', async () => {
  const s = setup();
  assert.equal((await s.call('POST', '/api/host/accounts/default/login')).status, 409);
  assert.equal((await s.call('POST', '/api/host/accounts/none/login')).status, 404);
  assert.equal(s.commands.length, 0);
  s.service.close();
});

test('外す: 使っている会話があれば題名を添えて断り、既定へ移さない。ほかのアカウントへ替えると外せる', async () => {
  const s = setup();
  const p = await s.add('仕事');
  const c = await s.start(p.id);
  const r = await s.call('POST', `/api/host/accounts/${p.id}/remove`);
  assert.equal(r.status, 409);
  assert.match((r.body as { error: string }).error, new RegExp(`1 件.*「${c.title}」`));
  assert.equal(((await s.call('GET', '/api/host/conversations')).body as Conversation[]).find((x) => x.id === c.id)?.account, p.id);
  await s.call('POST', `/api/host/conversations/${c.id}/account`, { account: 'default' });
  assert.equal((await s.call('POST', `/api/host/accounts/${p.id}/remove`)).status, 200);
  s.service.close();
});

test('ログインの端末を開いたままサーバーが落ちても、起こし直すと途中のままにならない', () => {
  const root = mkdtempSync(join(tmpdir(), 'login-'));
  const open = () => createAccounts({ path: join(root, 'accounts.db'), root: join(root, 'accounts'), newId: () => 'p1' });
  const a = open();
  a.add({ label: '仕事', kind: 'profile' });
  a.loginOpened('p1', 't1');
  assert.equal(a.get('p1')?.login, 'open');
  assert.ok('error' in a.launchEnv('p1'));
  a.close();
  const b = open();
  assert.equal(b.get('p1')?.login, 'unchecked');
  assert.ok(!('error' in b.launchEnv('p1')));
  b.close();
});
