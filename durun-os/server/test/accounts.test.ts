import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import type { Account, Conversation, Delivery, HistoryPage, SwitchAccountResult } from '@durun-os/sdk/sessions';
import { createAccounts, crossesGroup, limitHoldReason, limitOf, sameIdentity } from '../src/accounts.ts';
import { createBus } from '../src/bus.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import { echoing, tick } from './watch.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'acc-'));

test('表: 既定は最初からあり外せない。profile は置き場所を作り、外すと空の置き場所だけを消す', () => {
  const root = join(tmp(), 'accounts');
  const a = createAccounts({ path: ':memory:', root, newId: () => 'p1', now: () => 5 });
  assert.deepEqual(a.list(), [{ id: 'default', label: '既定', kind: 'default' }]);
  const p = a.add({ label: '仕事', kind: 'profile', group: 'work' });
  assert.deepEqual(p, { id: 'p1', label: '仕事', kind: 'profile', group: 'work', login: 'needed' });
  assert.ok(existsSync(join(root, 'p1')));
  assert.deepEqual(a.launchEnv('p1'), { kind: 'profile', dir: join(root, 'p1') });
  assert.deepEqual(a.launchEnv('default'), { kind: 'default' });
  assert.equal(a.remove('default'), undefined);
  assert.deepEqual(a.remove('p1'), { left: false });
  assert.equal(existsSync(join(root, 'p1')), false);
  // 中身のある置き場所は、人間が消せるように残す。
  a.add({ label: '個人', kind: 'profile' });
  writeFileSync(join(root, 'p1', 'x'), '');
  assert.deepEqual(a.remove('p1'), { left: true });
  assert.ok(existsSync(join(root, 'p1', 'x')));
  assert.deepEqual(a.launchEnv('p1'), { error: 'そのアカウントはもうありません' });
  a.close();
});

test('表: 置き場所の親が無ければ profile は足せない', () => {
  const a = createAccounts({ path: ':memory:' });
  assert.throws(() => a.add({ label: 'x', kind: 'profile' }));
  a.close();
});

test('会話のアカウント: 記録が無ければ既定、最後に割り当てたものが今のアカウント', () => {
  let t = 0;
  const a = createAccounts({ path: ':memory:', root: tmp(), newId: () => 'p1', now: () => ++t });
  assert.equal(a.accountOf('c1'), 'default');
  a.add({ label: 'p', kind: 'profile' });
  a.assign('c1', 'p1', 'start');
  a.assign('c1', 'default', 'switch');
  assert.equal(a.accountOf('c1'), 'default');
  a.close();
});

test('身元の照合: メールと組織の組で見分け、聞けていない側は比べない', () => {
  assert.equal(sameIdentity({ email: 'A@x.com', organization: 'o1' }, { email: 'a@x.com', organization: 'o1' }), true);
  assert.equal(sameIdentity({ email: 'a@x.com', organization: 'o1' }, { email: 'a@x.com', organization: 'o2' }), false);
  assert.equal(sameIdentity({ email: 'a@x.com' }, { email: 'b@x.com' }), false);
  assert.equal(sameIdentity({ email: 'a@x.com' }, { organization: 'o1' }), true);
});

test('身元: 初めては覚え、同じなら時刻を進め、違えば覚えずに mismatch。確かめたら覚え直す', () => {
  let t = 0;
  const a = createAccounts({ path: ':memory:', now: () => ++t });
  assert.equal(a.observeIdentity('default', { email: 'a@x.com', organization: 'o1', plan: 'max' }), 'first');
  assert.equal(a.observeIdentity('default', { email: 'a@x.com', organization: 'o1' }), 'same');
  assert.deepEqual(a.get('default')?.identity, { email: 'a@x.com', organization: 'o1', plan: 'max', seenAt: 2 });
  assert.equal(a.observeIdentity('default', { email: 'b@x.com', organization: 'o2' }), 'mismatch');
  assert.equal(a.get('default')?.identity?.email, 'a@x.com');
  a.acceptIdentity('default', { email: 'b@x.com', organization: 'o2' });
  assert.equal(a.get('default')?.identity?.email, 'b@x.com');
  a.close();
});

test('上限: rejected だけを上限とみなし、戻る時刻を過ぎたら止めない', () => {
  assert.deepEqual(limitOf({ kind: 'rateLimit', status: 'allowed_warning', utilization: 0.9, rateLimitType: 'five_hour' }, 1), { state: 'warning', utilization: 0.9, kind: 'five_hour', seenAt: 1 });
  const reached = limitOf({ kind: 'rateLimit', status: 'rejected', resetsAt: 100 }, 1);
  assert.equal(reached.state, 'reached');
  assert.match(limitHoldReason(reached, 50) ?? '', /上限/);
  assert.equal(limitHoldReason(reached, 100), undefined);
  assert.match(limitHoldReason({ state: 'reached', seenAt: 1 }, 1e15) ?? '', /上限/);
  assert.equal(limitHoldReason({ state: 'warning', seenAt: 1 }, 1), undefined);
});

test('区分: 区分の無いアカウントも 1 つの区分として扱う', () => {
  const acc = (group?: string): Account => ({ id: 'x', label: 'x', kind: 'profile', ...(group ? { group } : {}) });
  assert.equal(crossesGroup(acc('work'), acc('work')), false);
  assert.equal(crossesGroup(acc('work'), acc('home')), true);
  assert.equal(crossesGroup(acc(), acc('work')), true);
  assert.equal(crossesGroup(acc(), acc()), false);
});

/** 起動ごとに emit を持つ偽の driver。close で exit を返す。manualExit なら、テストが exit を流すまで止まり終えない。 */
const setup = ({ manualExit = false } = {}) => {
  const dir = tmp();
  const launches: { opts: LaunchOptions; sent: OutgoingMessage[]; emit: (e: DriverEvent) => void; closed: boolean }[] = [];
  const driver: Driver = {
    fork: async () => 'forked',
    launch: (opts, on) => {
      const l = { opts, sent: [] as OutgoingMessage[], emit: on, closed: false };
      l.emit = echoing(on, l.sent);
      launches.push(l);
      return { send: (m) => void l.sent.push(m), interrupt: async () => undefined, setModel: async () => undefined, answer: () => false, rewindFiles: async () => ({ ok: false }), close: () => ((l.closed = true), manualExit || on({ kind: 'exit' })) };
    },
  };
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: join(dir, 'claude') }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const service = createConversations({ dataDir: join(dir, 'data'), bus, driver, platform, titleOf: async () => undefined });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const conv = async (id: string) => ((await call('GET', '/api/host/conversations')).body as Conversation[]).find((c) => c.id === id);
  const send = async (id: string, clientId: string) => (await call('POST', `/api/host/conversations/${id}/send`, { clientId, text: 'やあ' })).body as Delivery;
  const delivery = (id: string, clientId: string) => (s.bus.snapshot(`deliveries/${id}`)?.value as Delivery[] | undefined)?.find((d) => d.clientId === clientId);
  const switchTo = async (id: string, account: string, confirm?: boolean) => (await call('POST', `/api/host/conversations/${id}/account`, { account, confirm })).body as SwitchAccountResult;
  const s = { dir, launches, bus, service, call, conv, send, delivery, switchTo };
  return s;
};

test('始めるときに選んだアカウントで起動し、一覧に出る。無いアカウントは断る', async () => {
  const s = setup();
  const p = (await s.call('POST', '/api/host/accounts', { label: '仕事', kind: 'profile', group: 'work' })).body as Account;
  assert.equal((await s.call('POST', '/api/host/conversations', { cwd: s.dir, account: 'none' })).status, 400);
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir, account: p.id })).body as Conversation;
  assert.equal(c.account, p.id);
  await s.send(c.id, 'k1');
  assert.deepEqual(s.launches[0].opts.account, { kind: 'profile', dir: join(s.dir, 'data', 'accounts', p.id) });
  assert.equal(((await s.call('GET', '/api/host/accounts')).body as Account[]).length, 2);
  s.service.close();
});

test('身元が覚えているものと違えば次の送信を held にし、人間が確かめると流す', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  s.service.prepareResource(`deliveries/${c.id}`);
  await s.send(c.id, 'k1');
  const l = s.launches[0];
  l.emit({ kind: 'identity', email: 'a@x.com', organization: 'o1' });
  l.emit({ kind: 'result', ok: true });
  l.emit({ kind: 'identity', email: 'b@x.com', organization: 'o2' });
  assert.match((await s.conv(c.id))?.reason ?? '', /身元/);
  await s.send(c.id, 'k2');
  assert.equal(s.delivery(c.id, 'k2')?.state, 'held');
  assert.deepEqual(await s.switchTo(c.id, 'default'), { ok: false, reason: 'アカウントの身元が覚えているものと違います', confirm: 'identity' });
  assert.deepEqual(await s.switchTo(c.id, 'default', true), { ok: true });
  assert.equal(s.delivery(c.id, 'k2')?.state, 'writing');
  assert.equal(((await s.call('GET', '/api/host/accounts')).body as Account[])[0].identity?.email, 'b@x.com');
  s.service.close();
});

test('身元の違いは会話の値に出し、確かめるか替えると外す。見た身元と届いた身元が食い違う確かめは断る', async () => {
  const s = setup();
  const p = (await s.call('POST', '/api/host/accounts', { label: '個人', kind: 'profile' })).body as Account;
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  s.service.prepareResource(`deliveries/${c.id}`);
  await s.send(c.id, 'k1');
  const l = s.launches[0];
  const [a, b, d] = ['a', 'b', 'd'].map((n) => ({ email: `${n}@example.com`, organization: n }));
  const arrive = (who: typeof a): void => l.emit({ kind: 'identity', ...who });
  const confirm = async (identity: typeof a) => (await s.call('POST', `/api/host/conversations/${c.id}/account`, { account: 'default', confirm: true, identity })).body as SwitchAccountResult;
  arrive(a);
  l.emit({ kind: 'result', ok: true });
  assert.equal((await s.conv(c.id))?.unverifiedIdentity, undefined);
  arrive(b);
  assert.deepEqual((await s.conv(c.id))?.unverifiedIdentity, b);
  await s.send(c.id, 'k2');
  // 人間が b を読んでいる間に、別の身元が届いた。
  arrive(d);
  const refused = await confirm(b);
  assert.equal(refused.ok, false);
  assert.match((refused as { reason: string }).reason, /変わりました/);
  assert.equal(s.delivery(c.id, 'k2')?.state, 'held');
  assert.equal(((await s.call('GET', '/api/host/accounts')).body as Account[])[0].identity?.email, a.email);
  assert.deepEqual(await confirm(d), { ok: true });
  assert.equal((await s.conv(c.id))?.unverifiedIdentity, undefined);
  assert.equal(l.sent.length, 2);
  l.emit({ kind: 'result', ok: true });
  arrive(b);
  await s.send(c.id, 'k3');
  assert.equal(s.delivery(c.id, 'k3')?.state, 'held');
  assert.deepEqual(await s.switchTo(c.id, p.id), { ok: true });
  assert.equal((await s.conv(c.id))?.unverifiedIdentity, undefined);
  assert.equal(s.launches[1].opts.account?.kind, 'profile');
  assert.equal(s.launches[1].sent.length, 1);
  s.service.close();
});

test('MCP の命令へ渡す会話の口には、身元の確かめとアカウントの切り替えを含めない', () => {
  const s = setup();
  assert.deepEqual(Object.keys(s.service.control).filter((k) => /account|confirm|identity/i.test(k)), []);
  s.service.close();
});

test('上限に達したら送信を held にし、別のアカウントで続けるのは区分をまたげば確かめてから、止まり終えて移す', async () => {
  const s = setup();
  const p = (await s.call('POST', '/api/host/accounts', { label: '個人', kind: 'profile', group: 'home' })).body as Account;
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  s.service.prepareResource(`deliveries/${c.id}`);
  await s.service.prepareResource(`conversation/${c.id}`);
  await s.send(c.id, 'k1');
  const first = s.launches[0];
  first.emit({ kind: 'init', claudeSessionId: c.claudeSessionId });
  first.emit({ kind: 'rateLimit', status: 'rejected', resetsAt: Date.now() + 3_600_000 });
  first.emit({ kind: 'result', ok: false, error: 'rate_limit' });
  await s.send(c.id, 'k2');
  assert.match(s.delivery(c.id, 'k2')?.reason ?? '', /上限/);
  assert.equal(((await s.call('GET', '/api/host/accounts')).body as Account[])[0].limit?.state, 'reached');
  // ターンの途中は断る。
  first.emit({ kind: 'ask', pending: { id: 't1', kind: 'permission', tool: 'Bash', input: {} } });
  assert.equal((await s.switchTo(c.id, p.id, true)).ok, false);
  assert.ok(typeof (await s.conv(c.id))?.can.switchAccount === 'object');
  first.emit({ kind: 'askEnd', id: 't1' });
  first.emit({ kind: 'result', ok: true });
  assert.deepEqual(await s.switchTo(c.id, p.id), { ok: false, reason: '区分が変わります（区分なし → home）', confirm: 'crossGroup' });
  assert.equal(first.closed, false);
  assert.deepEqual(await s.switchTo(c.id, p.id, true), { ok: true });
  assert.equal(first.closed, true);
  assert.equal((await s.conv(c.id))?.account, p.id);
  const page = (await s.call('GET', `/api/host/conversations/${c.id}/history`)).body as HistoryPage;
  assert.equal(page.items.at(-1)?.kind, 'account');
  // held だった送信は、切り替えの答えが返る前に、新しいアカウントで同じ id を起動して流れる。
  assert.equal(s.launches.length, 2);
  assert.deepEqual(s.launches[1].opts.account, { kind: 'profile', dir: join(s.dir, 'data', 'accounts', p.id) });
  assert.equal(s.launches[1].opts.claudeSessionId, c.claudeSessionId);
  assert.equal(s.launches[1].sent[0]?.uuid !== undefined, true);
  s.service.close();
});

test('起動に使えないアカウントなら送信を failed にし、既定で代わりに起動しない', async () => {
  const s = setup();
  const p = (await s.call('POST', '/api/host/accounts', { label: 'x', kind: 'profile' })).body as Account;
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir, account: p.id })).body as Conversation;
  s.service.prepareResource(`deliveries/${c.id}`);
  // アーカイブした会話は外すのを妨げないので、戻すとアカウントの無い会話になる。
  await s.call('POST', `/api/host/conversations/${c.id}/archive`);
  assert.deepEqual(await s.call('POST', `/api/host/accounts/${p.id}/remove`), { status: 200, body: { left: false } });
  await s.call('POST', `/api/host/conversations/${c.id}/restore`);
  await s.send(c.id, 'k1');
  assert.equal(s.delivery(c.id, 'k1')?.state, 'failed');
  assert.equal(s.launches.length, 0);
  assert.equal((await s.call('POST', '/api/host/accounts/default/remove')).status, 409);
  // 元の区分が分からないので、確かめてから替える。
  assert.deepEqual(await s.switchTo(c.id, 'default'), { ok: false, reason: '区分が変わります（外したアカウント → 区分なし）', confirm: 'crossGroup' });
  assert.deepEqual(await s.switchTo(c.id, 'default', true), { ok: true });
  s.service.close();
});

/** 待機中の会話と、替える先のアカウント。止まり終えるのはテストが決める。 */
const switching = async () => {
  const s = setup({ manualExit: true });
  const p = (await s.call('POST', '/api/host/accounts', { label: '個人', kind: 'profile' })).body as Account;
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  await s.service.prepareResource(`deliveries/${c.id}`);
  await s.call('POST', `/api/host/conversations/${c.id}/resume`);
  s.launches[0].emit({ kind: 'init', claudeSessionId: c.claudeSessionId });
  return { ...s, c, p };
};

test('アカウントの切り替えの途中に届いた送信は待たせ、止まり終えてから新しいアカウントで流す。2 つ目の切り替えは断る', async () => {
  const s = await switching();
  const done = s.switchTo(s.c.id, s.p.id);
  await s.send(s.c.id, 'k1');
  assert.equal(s.delivery(s.c.id, 'k1')?.state, 'held');
  assert.match(((await s.switchTo(s.c.id, 'default')) as { reason: string }).reason, /途中です/);
  s.launches[0].emit({ kind: 'exit' });
  assert.deepEqual(await done, { ok: true });
  assert.equal(s.launches[0].sent.length, 0);
  assert.deepEqual([s.launches.length, s.launches[1].opts.account?.kind, s.launches[1].sent.length], [2, 'profile', 1]);
  s.service.close();
});

test('止まり終えるのを待ちきれなかった会話への送信は、閉じかけのプロセスへ流さず、止まり終えてから起こして流す', async (t) => {
  const s = await switching();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const done = s.switchTo(s.c.id, s.p.id);
  // 止めるよう頼むところまで進めてから、待ちの上限を過ぎさせる。
  await tick();
  t.mock.timers.tick(5_000);
  assert.deepEqual(await done, { ok: false, reason: 'プロセスが止まり終えませんでした' });
  await s.send(s.c.id, 'k1');
  assert.equal(s.delivery(s.c.id, 'k1')?.state, 'held');
  s.launches[0].emit({ kind: 'exit' });
  await tick();
  assert.equal(s.launches[0].sent.length, 0);
  assert.equal(s.launches[1].sent.length, 1);
  s.service.close();
});
