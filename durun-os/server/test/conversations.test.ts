import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import { type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { Conversation, Delivery, HistoryPage } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { contextCommands } from '../src/contextCommands.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import type { BusMessage } from '../src/protocol.ts';
import { createWatch } from './watch.ts';

/** 起動の数と、流した発言を数える偽の driver。emit で好きな事実を返させる。 */
const fakeDriver = () => {
  const launches: { opts: LaunchOptions; sent: OutgoingMessage[]; answers: { id: string; a: unknown }[]; interrupts: number; emit: (e: DriverEvent) => void }[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      const l = { opts, sent: [] as OutgoingMessage[], answers: [] as { id: string; a: unknown }[], interrupts: 0, emit: on };
      launches.push(l);
      return { send: (m) => void l.sent.push(m), interrupt: async () => void l.interrupts++, setModel: async () => undefined, answer: (id, a) => (l.answers.push({ id, a }), true), rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
    },
    fork: async () => 'forked',
  };
  return { driver, launches };
};

const setup = (dir = mkdtempSync(join(tmpdir(), 'conv-'))) => {
  const claude = join(dir, 'claude');
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const got: BusMessage[] = [];
  const { changed, until } = createWatch();
  bus.connect((m) => void (got.push(m), changed()));
  const fake = fakeDriver();
  const service = createConversations({ dataDir: join(dir, 'data'), bus, driver: fake.driver, platform, titleOf: async () => undefined, observed: { sessions: async () => [], records: () => [] } });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  return { dir, claude, bus, got, until, service, call, ...fake };
};

const deltas = (got: BusMessage[], resource: string) => got.flatMap((m) => (m.kind === 'delta' && m.resource === resource ? [m.patch] : []));

test('会話を始めて一覧と履歴を読むだけでは、claude を起動しない', async () => {
  const s = setup();
  const started = await s.call('POST', '/api/host/conversations', { cwd: s.dir });
  const c = started.body as Conversation;
  assert.equal(c.state, 'stopped');
  assert.equal(c.can.send, true);
  assert.equal(((await s.call('GET', '/api/host/conversations')).body as Conversation[]).length, 1);
  await s.service.prepareResource(`conversation/${c.id}`);
  assert.deepEqual(s.bus.snapshot(`conversation/${c.id}`)?.value, { items: [], hasMore: false, rev: 0 });
  assert.equal((await s.call('GET', `/api/host/conversations/${c.id}/history`)).status, 200);
  assert.equal(s.launches.length, 0);
  s.service.close();
});

test('context history は会話ログを読み、続きをたどれて、claude を起動しない', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  const project = join(s.claude, 'projects', projectDirName(s.dir));
  mkdirSync(project, { recursive: true });
  const line = (type: 'user' | 'assistant', uuid: string, parentUuid: string | null, text: string) => JSON.stringify({ type, uuid, parentUuid, timestamp: '2026-01-01T00:00:00.000Z', message: { role: type, content: [{ type: 'text', text }] } });
  writeFileSync(join(project, `${c.claudeSessionId}.jsonl`), `${line('user', 'u1', null, '頼む')}\n${line('assistant', 'a1', 'u1', 'できた')}\n`);
  const commands = contextCommands({ contexts: s.service.contexts, open: async () => ({}), titleOf: s.service.titleOf, conversationOf: s.service.conversationOf, dirKey: (d) => d, history: s.service.historyPage });
  const history = commands.find((x) => x.verb === 'history');
  const read = async (args: Record<string, unknown>) => {
    const r = await history?.run({ sessionId: 'x' }, { conversation: c.id, ...args });
    const [first] = r?.content ?? [];
    return JSON.parse(first?.type === 'text' ? first.text : 'null') as { messages: { who: string; text: string }[]; before?: number };
  };
  const last = await read({ limit: 1 });
  assert.deepEqual(last.messages.map((m) => [m.who, m.text]), [['assistant', 'できた']]);
  const older = await read({ limit: 1, before: last.before });
  assert.deepEqual(older.messages.map((m) => [m.who, m.text]), [['user', '頼む']]);
  assert.equal(older.before, undefined);
  assert.equal(s.launches.length, 0);
  s.service.close();
});

test('cwd が無いディレクトリなら始めない', async () => {
  const s = setup();
  assert.equal((await s.call('POST', '/api/host/conversations', { cwd: join(s.dir, 'none') })).status, 400);
  s.service.close();
});

test('送ると起動し、発言を流し、書き途中をまとめて update で流す', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  await s.service.prepareResource(`conversation/${c.id}`);
  const d = (await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k1', text: 'やあ' })).body as Delivery;
  assert.equal(d.state, 'queued');
  assert.equal(s.launches.length, 1);
  const l = s.launches[0];
  assert.deepEqual(l.opts, { conversation: c.id, claudeSessionId: c.claudeSessionId, resume: false, cwd: s.dir, account: { kind: 'default' } });
  assert.equal(l.sent[0].text, 'やあ');
  assert.equal(l.sent[0].uuid, d.item);
  // 同じ clientId の再送は 1 回として扱う。
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k1', text: 'やあ' });
  assert.equal(l.sent.length, 1);

  l.emit({ kind: 'init', claudeSessionId: c.claudeSessionId });
  l.emit({ kind: 'accepted', uuid: d.item ?? '' });
  for (const text of ['こ', 'こん', 'こんに']) l.emit({ kind: 'item', item: { id: 'msg_1', kind: 'assistant', at: 1, parts: [{ type: 'text', text }], draft: true } });
  // 書き途中はまとめてから流すので、差分が届くのを待ってから確定させる。
  await s.until(() => JSON.stringify(deltas(s.got, `conversation/${c.id}`)).includes('"msg_1"'));
  l.emit({ kind: 'item', item: { id: 'msg_1', kind: 'assistant', at: 1, parts: [{ type: 'text', text: 'こんにちは' }] } });
  l.emit({ kind: 'result', ok: true });

  const patches = deltas(s.got, `conversation/${c.id}`) as { append?: { id: string; draft?: boolean }[]; update?: { id: string; draft?: boolean }[] }[];
  assert.equal(patches[0].append?.[0].id, d.item);
  assert.deepEqual(patches[1].append?.map((i) => [i.id, i.draft]), [['msg_1', true]]);
  assert.equal(patches.length, 3, '書き途中の 3 回は 1 回にまとまる');
  assert.equal(patches[2].update?.[0].draft, undefined);
  const page = s.bus.snapshot(`conversation/${c.id}`)?.value as HistoryPage;
  assert.deepEqual(page.items.map((i) => [i.seq, i.id]), [[0, d.item], [1, 'msg_1']]);
  const states = (deltas(s.got, 'conversations') as { upsert: Conversation[] }[]).map((p) => p.upsert[0]?.state);
  // init は最初の発言の後に届くので、ターンの途中の init で入力待ちにしない（入力待ちになるのは result から）。
  assert.deepEqual(states, ['stopped', 'working', 'working', 'working', 'idle']);
  s.service.close();
});

test('サーバーを起こし直しても、表と会話ログから履歴が出て、次の送信は resume する', async () => {
  const first = setup();
  const c = (await first.call('POST', '/api/host/conversations', { cwd: first.dir })).body as Conversation;
  first.service.close();
  // Claude Code が書く会話ログの代わり。
  const logDir = join(first.claude, 'projects', projectDirName(first.dir));
  mkdirSync(logDir, { recursive: true });
  const lines = [
    { type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-12-06T00:00:01Z', message: { role: 'user', content: 'やあ' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-12-06T00:00:02Z', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'こんにちは' }] } },
  ];
  writeFileSync(join(logDir, `${c.claudeSessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'));

  const second = setup(first.dir);
  const list = (await second.call('GET', '/api/host/conversations')).body as Conversation[];
  assert.deepEqual(list.map((x) => [x.id, x.state]), [[c.id, 'stopped']]);
  const page = (await second.call('GET', `/api/host/conversations/${c.id}/history`)).body as HistoryPage;
  assert.deepEqual(page.items.map((i) => i.id), ['u1', 'msg_1']);
  await second.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k2', text: '続き' });
  assert.equal(second.launches[0].opts.resume, true);
  second.service.close();
});

test('起動に失敗したら failed にして理由を残す', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  s.launches[0].emit({ kind: 'exit', error: 'PATH に claude が見つかりません' });
  const now = ((await s.call('GET', '/api/host/conversations')).body as Conversation[])[0];
  assert.equal(now.state, 'failed');
  assert.equal(now.reason, 'PATH に claude が見つかりません');
  s.service.close();
});

test('確認待ちは pending と waiting と can.answer に出て、答えると消える', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  const ask = { id: 't1', kind: 'permission', tool: 'Bash', input: {} } as const;
  s.launches[0].emit({ kind: 'ask', pending: ask });
  s.launches[0].emit({ kind: 'ask', pending: ask });
  const get = async () => ((await s.call('GET', '/api/host/conversations')).body as Conversation[])[0];
  let now = await get();
  assert.equal(now.state, 'waiting');
  assert.deepEqual(now.pending, [ask]);
  assert.equal(now.can.answer, true);
  assert.equal(s.service.isAwaitingAnswer(c.id), true);
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/answer`, { pendingId: 'zz', answer: { kind: 'permission', allow: true } })).status, 409);
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/answer`, { pendingId: 't1', answer: { kind: 'permission', allow: true } })).status, 200);
  assert.deepEqual(s.launches[0].answers, [{ id: 't1', a: { kind: 'permission', allow: true } }]);
  s.launches[0].emit({ kind: 'askEnd', id: 't1' });
  now = await get();
  assert.equal(now.state, 'working');
  assert.deepEqual(now.pending, []);
  assert.equal(s.service.isAwaitingAnswer(c.id), false);
  s.service.close();
});

test('プロセスが止まると、確認待ちは消える', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  s.launches[0].emit({ kind: 'ask', pending: { id: 't1', kind: 'question', questions: [] } });
  s.launches[0].emit({ kind: 'exit', error: '落ちた' });
  const now = ((await s.call('GET', '/api/host/conversations')).body as Conversation[])[0];
  assert.deepEqual(now.pending, []);
  assert.equal(now.state, 'failed');
  assert.equal(s.service.isAwaitingAnswer(c.id), false);
  s.service.close();
});

test('読む経路のファイル（持つ会話と見るだけの会話）は、claude-link の driver を import しない', () => {
  for (const file of ['conversationsRead.ts', 'conversationsObserved.ts']) {
    const src = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    const specs = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    assert.ok(specs.includes('@durun-os/claude-link/transcript'), file);
    assert.deepEqual(specs.filter((s) => s.startsWith('@durun-os/claude-link/') && !/\/(transcript|platform)$/.test(s)), [], file);
    assert.ok(!specs.some((s) => s.includes('conversationsControl')), file);
  }
});

test('割り込みは動いているときだけ通り、can.interrupt もそれに合わせる', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir, model: 'haiku', permissionMode: 'default' })).body as Conversation;
  const get = async () => ((await s.call('GET', '/api/host/conversations')).body as Conversation[])[0];
  assert.notEqual((await get()).can.interrupt, true);
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/interrupt`)).status, 409);
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  assert.equal(s.launches[0].opts.model, 'haiku');
  assert.equal(s.launches[0].opts.permissionMode, 'default');
  assert.equal((await get()).can.interrupt, true);
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/interrupt`)).status, 200);
  assert.equal(s.launches[0].interrupts, 1);
  s.launches[0].emit({ kind: 'result', ok: true });
  assert.notEqual((await get()).can.interrupt, true);
  assert.equal((await s.call('POST', '/api/host/conversations/nope/interrupt')).status, 409);
  s.service.close();
});

test('会話ログがまだ無い会話どうしで、履歴が混ざらない', async () => {
  const s = setup();
  const start = async () => (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  const [a, b] = [await start(), await start()];
  for (const c of [a, b]) await s.service.prepareResource(`conversation/${c.id}`);
  await s.call('POST', `/api/host/conversations/${a.id}/send`, { clientId: 'k', text: 'やあ' });
  const count = (c: Conversation) => (s.bus.snapshot(`conversation/${c.id}`)?.value as { items: unknown[] }).items.length;
  assert.deepEqual([count(a), count(b)], [1, 0]);
  s.service.close();
});
