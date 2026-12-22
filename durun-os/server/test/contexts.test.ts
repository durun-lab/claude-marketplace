import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, LaunchOptions } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import type { Context, ContextDoc, ContextPatch, ContextsPatch, ContextSummary } from '@durun-os/sdk/contexts';
import type { Conversation } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import type { BusMessage } from '../src/protocol.ts';

const fakeDriver = () => {
  const launches: LaunchOptions[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      launches.push(opts);
      return { send: () => undefined, interrupt: async () => undefined, setModel: async () => undefined, answer: () => true, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
    },
    fork: async () => 'forked',
  };
  return { driver, launches };
};

const open = (dir: string, extra: Partial<Parameters<typeof createConversations>[0]> = {}) => {
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: join(dir, 'claude') }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const got: BusMessage[] = [];
  bus.connect((m) => void got.push(m));
  const fake = fakeDriver();
  const service = createConversations({ dataDir: join(dir, 'data'), bus, driver: fake.driver, platform, titleOf: async () => undefined, observed: { sessions: async () => [], records: () => [] }, ...extra });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const start = async (prompt?: string) => (await call('POST', '/api/host/conversations', { cwd: dir, ...(prompt ? { prompt } : {}) })).body as Conversation;
  return { bus, got, service, call, start, ...fake };
};

const deltas = <P>(got: BusMessage[], resource: string): P[] => got.flatMap((m) => (m.kind === 'delta' && m.resource === resource ? [m.patch as P] : []));

test('会話を始めると、会話 1 つだけのコンテキストができ、会話の値と資源に出る', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const s = open(dir);
  const c = await s.start();
  assert.ok(c.context);
  const listed = ((await s.call('GET', '/api/host/conversations')).body as Conversation[])[0];
  assert.equal(listed?.context, c.context);
  const summary = (s.bus.snapshot('contexts')?.value as ContextSummary[])[0];
  assert.equal(summary?.id, c.context);
  assert.equal(summary?.name, c.title);
  assert.deepEqual(summary?.conversations, [c.id]);
  assert.deepEqual(deltas<ContextsPatch>(s.got, 'contexts').at(-1)?.upsert.map((x) => x.id), [c.context]);
  const one = s.bus.snapshot(`context/${c.context}`)?.value as Context;
  assert.deepEqual(one.members.map((m) => [m.conversation, m.startedBy.kind]), [[c.id, 'human']]);
  assert.deepEqual(one.refs, []);
  assert.deepEqual(one.tasks, []);
  assert.deepEqual(one.notes, []);
  assert.deepEqual(summary?.progress, { completed: 0, total: 0 });
  s.service.close();
});

test('資料を足すと、本文をファイルに置いて列に足し、差分を流す。起こし直しても残る', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const first = open(dir);
  const c = await first.start();
  const id = c.context as string;
  const ref = first.service.contexts.addDoc(id, { title: '設計', body: '# 見出し\n本文', addedBy: { kind: 'agent', id: c.id } });
  assert.deepEqual(ref.intent, { action: 'view', type: 'doc', target: ref.id, context: id });
  const patch = deltas<ContextPatch>(first.got, `context/${id}`).at(-1);
  assert.deepEqual(patch?.refs?.upsert.map((r) => r.title), ['設計']);
  assert.ok(first.got.some((m) => m.kind === 'event' && m.name === 'context.changed' && m.resource === `context/${id}`));
  first.service.close();

  const second = open(dir);
  const read = (await second.call('GET', `/api/host/contexts/${id}`)).body as Context;
  assert.deepEqual(read.refs.map((r) => [r.id, r.title, r.addedBy.id]), [[ref.id, '設計', c.id]]);
  const doc = (await second.call('GET', `/api/host/contexts/${id}/docs/${ref.id}`)).body as ContextDoc;
  assert.equal(doc.body, '# 見出し\n本文');
  assert.equal(((await second.call('GET', '/api/host/contexts')).body as ContextSummary[]).length, 1);
  assert.equal((second.bus.snapshot(`context/${id}`)?.value as Context).refs.length, 1);
  assert.equal((await second.call('GET', `/api/host/contexts/${id}/docs/nope`)).status, 404);
  assert.equal((await second.call('GET', '/api/host/contexts/nope')).status, 404);
  second.service.close();
});

test('タスクは差分を流し、起こし直しても項目と並びが残る', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const first = open(dir);
  const c = await first.start();
  const id = c.context as string;
  const doc = first.service.contexts.addDoc(id, { title: '設計', body: 'b', addedBy: { kind: 'human' } });
  const [a] = first.service.contexts.setTasks(id, [{ title: '親', ref: doc.id }]);
  const [b] = first.service.contexts.setTasks(id, [{ title: '子', parent: a?.id as string, blockedBy: [a?.id as string] }]);
  first.service.contexts.claimTask(id, b?.id as string, c.id);
  first.service.contexts.setTasks(id, [{ id: a?.id as string, state: 'completed' }]);
  const patch = deltas<ContextPatch>(first.got, `context/${id}`).at(-1);
  assert.deepEqual(patch?.tasks, { upsert: [{ id: a?.id, title: '親', state: 'completed', ref: doc.id }], remove: [] });
  assert.deepEqual(patch?.summary?.progress, { completed: 1, total: 2 });
  assert.deepEqual(deltas<ContextsPatch>(first.got, 'contexts').at(-1)?.upsert[0]?.progress, { completed: 1, total: 2 });
  const before = (first.bus.snapshot(`context/${id}`)?.value as Context).tasks;
  first.service.close();

  const second = open(dir);
  const read = (await second.call('GET', `/api/host/contexts/${id}`)).body as Context;
  assert.deepEqual(read.tasks, before);
  assert.deepEqual(read.tasks, [
    { id: a?.id, title: '親', state: 'completed', ref: doc.id },
    { id: b?.id, title: '子', state: 'pending', parent: a?.id, blockedBy: [a?.id], assignee: c.id },
  ]);
  assert.deepEqual(((await second.call('GET', '/api/host/contexts')).body as ContextSummary[])[0]?.progress, { completed: 1, total: 2 });
  second.service.close();
});

test('メモと決めたことは追記の差分を流し、起こし直しても書いた順で残る', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const first = open(dir);
  const c = await first.start();
  const id = c.context as string;
  const a = first.service.contexts.addNote(id, { kind: 'note', text: '気づき\n2 行目', by: { kind: 'agent', id: c.id } });
  const b = first.service.contexts.addNote(id, { kind: 'decision', text: '決めた', by: { kind: 'human' } });
  assert.deepEqual(deltas<ContextPatch>(first.got, `context/${id}`).at(-1)?.notes, { append: [b] });
  assert.ok(first.got.some((m) => m.kind === 'event' && m.name === 'context.changed' && m.resource === `context/${id}`));
  assert.throws(() => first.service.contexts.addNote('nope', { kind: 'note', text: 't', by: { kind: 'human' } }), /ありません/);
  first.service.close();

  const second = open(dir);
  const read = (await second.call('GET', `/api/host/contexts/${id}`)).body as Context;
  assert.deepEqual(read.notes, [a, b]);
  assert.deepEqual((second.bus.snapshot(`context/${id}`)?.value as Context).notes, [a, b]);
  second.service.close();
});

test('ほかのコンテキストの資料の id では本文を返さない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const s = open(dir);
  const a = await s.start('一つ目');
  const b = await s.start('二つ目');
  assert.notEqual(a.context, b.context);
  const ref = s.service.contexts.addDoc(a.context as string, { title: 't', body: 'b', addedBy: { kind: 'human' } });
  assert.equal(s.service.contexts.doc(b.context as string, ref.id), undefined);
  assert.equal(s.service.contexts.doc(a.context as string, ref.id)?.body, 'b');
  s.service.close();
});

test('コンテキストより前に作った会話は、起動のときに会話 1 つずつのコンテキストへ移す', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const old = createConversationStore(join(dir, 'data', 'conversations.db'));
  old.insert({ id: 'old1', claudeSessionId: 's1', cwd: dir, title: '古い会話', createdAt: 10, updatedAt: 20, labels: {} });
  old.insert({ id: 'old2', claudeSessionId: 's2', cwd: dir, title: 'もう一つ', createdAt: 11, updatedAt: 21, labels: {} });
  old.close();
  const s = open(dir);
  const list = (await s.call('GET', '/api/host/conversations')).body as Conversation[];
  const contexts = s.service.contexts.list();
  assert.equal(contexts.length, 2);
  for (const c of list) {
    const ctx = contexts.find((x) => x.id === c.context);
    assert.deepEqual(ctx?.conversations, [c.id]);
    assert.equal(ctx?.name, c.title);
  }
  s.service.close();
  // 2 回目の起動では作り直さない。
  const again = open(dir);
  assert.deepEqual(again.service.contexts.list().map((c) => c.id).sort(), contexts.map((c) => c.id).sort());
  again.service.close();
});

test('持つセッションの起動に、会話ごとの MCP の URL と確認なしのツールを渡す', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const s = open(dir, { mcp: (id) => ({ mcpServers: { 'durun-os': { type: 'http', url: `http://x/mcp/${id}` } }, allowedTools: ['mcp__durun-os__durun-os'] }) });
  const c = await s.start('こんにちは');
  assert.equal(s.launches.length, 1);
  assert.deepEqual(s.launches[0]?.mcpServers, { 'durun-os': { type: 'http', url: `http://x/mcp/${c.id}` } });
  assert.deepEqual(s.launches[0]?.allowedTools, ['mcp__durun-os__durun-os']);
  assert.deepEqual(s.service.callerOf(c.id), { sessionId: c.claudeSessionId, conversation: c.id });
  assert.equal(s.service.callerOf('nope'), undefined);
  s.service.close();
});

test('閉じると状態だけが変わって差分が流れ、会話は動いたまま。起こし直しても閉じていて、開き直せる', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const s = open(dir);
  const c = await s.start('始める');
  const id = c.context as string;
  const before = ((await s.call('GET', '/api/host/conversations')).body as Conversation[])[0]?.state;
  const closed = await s.call('POST', `/api/host/contexts/${id}/close`);
  assert.equal((closed.body as ContextSummary).state, 'closed');
  assert.equal(((await s.call('GET', '/api/host/conversations')).body as Conversation[])[0]?.state, before);
  assert.equal(s.launches.length, 1);
  assert.equal(deltas<ContextsPatch>(s.got, 'contexts').at(-1)?.upsert[0]?.state, 'closed');
  assert.equal(deltas<ContextPatch>(s.got, `context/${id}`).at(-1)?.summary?.state, 'closed');
  assert.ok(s.got.some((m) => m.kind === 'event' && m.name === 'context.changed' && m.resource === `context/${id}`));
  const sent = s.got.length;
  await s.call('POST', `/api/host/contexts/${id}/close`);
  assert.equal(s.got.length, sent, '同じ状態にしても流さない');
  assert.equal((await s.call('POST', '/api/host/contexts/nope/close')).status, 404);
  assert.equal((await s.call('POST', `/api/host/contexts/${id}/nope`)).status, 404);
  s.service.close();

  const second = open(dir);
  assert.equal(((await second.call('GET', `/api/host/contexts/${id}`)).body as Context).state, 'closed');
  assert.equal(((await second.call('POST', `/api/host/contexts/${id}/reopen`)).body as ContextSummary).state, 'open');
  second.service.close();
});

test('人間は HTTP で名前と目的を変えられ、差分と知らせが流れて起こし直しても残る。同じ値なら流さない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  const first = open(dir);
  const id = (await first.start()).context as string;
  const path = `/api/host/contexts/${id}/update`;
  const r = await first.call('POST', path, { name: ' 認可の見直し ', goal: '穴を塞ぐ' });
  assert.equal((r.body as ContextSummary).name, '認可の見直し');
  assert.deepEqual(deltas<ContextsPatch>(first.got, 'contexts').at(-1)?.upsert.map((c) => c.name), ['認可の見直し']);
  assert.equal(deltas<ContextPatch>(first.got, `context/${id}`).at(-1)?.goal, '穴を塞ぐ');
  assert.ok(first.got.some((m) => m.kind === 'event' && m.name === 'context.changed'));

  const count = first.got.length;
  await first.call('POST', path, { name: '認可の見直し' });
  assert.equal(first.got.length, count);
  assert.equal((await first.call('POST', path, { name: ' ' })).status, 400);
  assert.equal((await first.call('POST', '/api/host/contexts/none/update', { name: 'n' })).status, 404);
  first.service.close();

  const second = open(dir);
  const read = (await second.call('GET', `/api/host/contexts/${id}`)).body as Context;
  assert.deepEqual([read.name, read.goal], ['認可の見直し', '穴を塞ぐ']);
  second.service.close();
});
