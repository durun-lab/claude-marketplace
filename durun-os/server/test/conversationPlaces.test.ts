import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import { dirKey, type PlatformEnv, projectDirName, type SessionRecord } from '@durun-os/claude-link/platform';
import type { SDKSessionInfo } from '@durun-os/claude-link/transcript';
import type { Conversation, HistoryPage } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createRegistry } from '../src/commands.ts';
import { contextCommands } from '../src/contextCommands.ts';
import { contextConversationCommands } from '../src/contextConversations.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import { echoing } from './watch.ts';

type Launch = { opts: LaunchOptions; sent: OutgoingMessage[]; closed: boolean; emit: (e: DriverEvent) => void };

/** 会話ログの更新時刻。置いた時刻（今）より十分古い。 */
const OLD = 1_000;
const info = (sessionId: string, cwd: string, lastModified = OLD): SDKSessionInfo => ({ sessionId, cwd, summary: sessionId, lastModified });

const setup = (dir = mkdtempSync(join(tmpdir(), 'places-'))) => {
  const launches: Launch[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      const l: Launch = { opts, sent: [], closed: false, emit: on };
      l.emit = echoing(on, l.sent);
      launches.push(l);
      return { send: (m) => void l.sent.push(m), interrupt: async () => undefined, setModel: async () => undefined, answer: () => true, rewindFiles: async () => ({ ok: false }), close: () => ((l.closed = true), on({ kind: 'exit' })) };
    },
    fork: async () => 'forked',
  };
  const claude = join(dir, 'claude');
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const outside = { infos: [] as SDKSessionInfo[], records: [] as SessionRecord[] };
  const service = createConversations({
    dataDir: join(dir, 'data'),
    bus: createBus({ epoch: 'e' }),
    driver,
    platform,
    titleOf: async () => undefined,
    observed: { sessions: async () => outside.infos, records: () => outside.records, entrypointOf: () => 'cli' },
    handover: { records: () => ({ records: [], unreadable: 0 }), resumers: async () => [], liveness: async (r) => ({ pid: r.pid, alive: true }) as never, waitForExit: async () => true, openTerminal: async () => undefined, terminalCommand: () => undefined },
  });
  const look = { contexts: service.contexts, titleOf: service.titleOf, conversationOf: service.conversationOf, dirKey: (d: string) => dirKey(platform, d) };
  const registry = createRegistry([...contextCommands({ ...look, open: async () => ({}), history: service.historyPage }), ...contextConversationCommands({ ...look, control: service.control })]);
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const post = (id: string, op: string, body: unknown = {}) => call('POST', `/api/host/conversations/${id}/${op}`, body);
  const list = async (): Promise<Conversation[]> => (await call('GET', '/api/host/conversations')).body as Conversation[];
  const get = async (id: string): Promise<Conversation | undefined> => (await list()).find((c) => c.id === id);
  const start = async (prompt?: string): Promise<Conversation> => (await call('POST', '/api/host/conversations', { cwd: dir, ...(prompt ? { prompt } : {}) })).body as Conversation;
  const logPath = (sid: string): string => join(claude, 'projects', projectDirName(dir), `${sid}.jsonl`);
  const log = (sid: string, uuid = `${sid}-u`): void => {
    mkdirSync(join(claude, 'projects', projectDirName(dir)), { recursive: true });
    writeFileSync(logPath(sid), `${JSON.stringify({ type: 'user', uuid, parentUuid: null, timestamp: '2026-12-06T00:00:01Z', message: { role: 'user', content: 'やあ' } })}\n`);
  };
  const run = async (from: string, command: string, args: Record<string, unknown> = {}) => {
    const r = await registry.run({ sessionId: 's', conversation: from }, `context ${command}`, args);
    return { error: r.isError === true, text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join('') };
  };
  return { dir, service, launches, outside, registry, call, post, list, get, start, log, logPath, run };
};

const ok = async (r: Promise<{ status: number; body?: unknown }>): Promise<void> => assert.deepEqual(await r, { status: 200 });
const refused = async (r: Promise<{ status: number; body?: unknown }>, reason: RegExp): Promise<void> => {
  const got = await r;
  assert.equal(got.status, 409);
  assert.match((got.body as { error: string }).error, reason);
};

test('アーカイブすると動いているプロセスを止め、送信と起動を断る。起こし直しても残り、戻すと送れる', async () => {
  const s = setup();
  const c = await s.start('設計');
  s.log(c.claudeSessionId, s.launches[0].sent[0]?.uuid);
  s.launches[0].emit({ kind: 'result', ok: true });
  await ok(s.post(c.id, 'archive'));
  assert.equal(s.launches[0].closed, true);
  s.service.close();

  const again = setup(s.dir);
  await again.service.reconciled;
  const kept = (await again.get(c.id)) as Conversation;
  assert.equal(kept.place, 'archive');
  assert.equal(kept.state, 'stopped');
  assert.equal(kept.can.restore, true);
  assert.match((kept.can.send as { no: string }).no, /アーカイブした会話です/);
  await refused(again.post(c.id, 'send', { clientId: 'k', text: '続き' }), /アーカイブした会話です/);
  await refused(again.post(c.id, 'resume'), /アーカイブした会話です/);
  assert.equal(again.launches.length, 0);
  await ok(again.post(c.id, 'restore'));
  assert.equal((await again.get(c.id))?.place, undefined);
  assert.equal(again.launches.length, 0, '戻すだけでは起動しない');
  assert.equal((await again.post(c.id, 'send', { clientId: 'k2', text: '続き' })).status, 200);
  assert.equal(again.launches.length, 1);
  again.service.close();
});

test('作業中・答え待ち・届いていない発言がある会話は、理由を添えて一覧に残す', async () => {
  const s = setup();
  const c = await s.start('設計');
  await refused(s.post(c.id, 'archive'), /作業中です/);
  s.launches[0].emit({ kind: 'ask', pending: { id: 'p', kind: 'permission', tool: 'Bash', input: {} } });
  assert.match(((await s.get(c.id))?.can.trash as { no: string }).no, /確認への答え/);
  await refused(s.post(c.id, 'trash'), /確認への答え/);
  s.service.close();

  const held = setup();
  const h = await held.start();
  held.service.control.send(h.id, { clientId: 'a', text: '1' });
  held.launches[0].emit({ kind: 'rateLimit', status: 'rejected', resetsAt: Date.now() + 3_600_000 });
  held.launches[0].emit({ kind: 'result', ok: true });
  held.service.control.send(h.id, { clientId: 'b', text: '2' });
  assert.equal(held.service.control.deliveryOf('b')?.state, 'held');
  await refused(held.post(h.id, 'archive'), /届いていない発言/);
  assert.equal(held.launches[0].closed, false);
  held.service.close();
});

test('アーカイブからゴミ箱へ移した会話は、戻すとアーカイブに戻り、もう一度戻すと一覧に戻る', async () => {
  const s = setup();
  const c = await s.start();
  await ok(s.post(c.id, 'archive'));
  await ok(s.post(c.id, 'trash'));
  assert.equal((await s.get(c.id))?.place, 'trash');
  await ok(s.post(c.id, 'restore'));
  assert.equal((await s.get(c.id))?.place, 'archive');
  await ok(s.post(c.id, 'restore'));
  assert.equal((await s.get(c.id))?.place, undefined);
  await refused(s.post(c.id, 'restore'), /一覧にあります/);
  s.service.close();
});

test('破棄はゴミ箱の会話だけに、確認つきで効く。担当を空にし、資料とメモと会話ログは残す', async () => {
  const s = setup();
  const c = await s.start('設計');
  s.launches[0].emit({ kind: 'result', ok: true });
  s.log(c.claudeSessionId);
  const context = c.context as string;
  const [task] = s.service.contexts.setTasks(context, [{ title: '図', assignee: c.id }]);
  const { ref } = s.service.contexts.link(context, { url: 'https://example.com/1', title: 'PR', claim: true, conversation: c.id });
  s.service.contexts.addDoc(context, { title: '資料', body: '本文', addedBy: { kind: 'human' } });
  s.service.contexts.addNote(context, { kind: 'note', text: 'メモ', by: { kind: 'human' } });
  await s.service.prepareResource(`conversation/${c.id}`);
  await refused(s.post(c.id, 'discard', { confirm: true }), /ゴミ箱に入れた会話だけ/);
  await ok(s.post(c.id, 'trash'));
  assert.equal((await s.post(c.id, 'discard')).status, 400);
  assert.equal((await s.get(c.id))?.place, 'trash');
  await ok(s.post(c.id, 'discard', { confirm: true }));

  assert.equal(await s.get(c.id), undefined);
  assert.equal((await s.post(c.id, 'restore')).status, 404);
  assert.equal(await s.service.historyPage(c.id), undefined);
  const left = s.service.contexts.read(context);
  assert.deepEqual(left?.members, []);
  assert.equal(left?.tasks.find((t) => t.id === task.id)?.assignee, undefined);
  assert.equal(left?.refs.find((r) => r.id === ref.id)?.owner, undefined);
  assert.deepEqual([left?.refs.length, left?.notes.length], [2, 1]);
  assert.match(readFileSync(s.logPath(c.claudeSessionId), 'utf8'), /やあ/);

  // 残った会話ログは、続きが書かれるまで見るだけの会話として戻らない。
  s.outside.infos = [info(c.claudeSessionId, s.dir)];
  assert.deepEqual(await s.list(), []);
  s.service.close();
  const again = setup(s.dir);
  again.outside.infos = [info(c.claudeSessionId, s.dir)];
  assert.deepEqual(await again.list(), []);
  again.outside.infos = [info(c.claudeSessionId, s.dir, Date.now() + 60_000)];
  assert.deepEqual((await again.list()).map((x) => [x.id, x.ownership, x.place]), [[c.claudeSessionId, 'observed', undefined]]);
  again.service.close();
});

test('見るだけの会話はアーカイブだけでき、端末で続けると一覧に戻る。動いている間は断る', async () => {
  const s = setup();
  s.outside.infos = [info('o1', s.dir)];
  assert.match(((await s.get('o1'))?.can.trash as { no: string }).no, /見るだけのセッション/);
  await ok(s.post('o1', 'archive'));
  assert.equal((await s.get('o1'))?.place, 'archive');
  await refused(s.post('o1', 'adopt'), /アーカイブした会話です/);
  s.outside.records = [{ pid: 1, sessionId: 'o1', cwd: s.dir, updatedAt: OLD, status: 'idle' } as SessionRecord];
  assert.equal((await s.get('o1'))?.place, undefined);
  await refused(s.post('o1', 'archive'), /端末で動いています/);
  assert.equal(s.launches.length, 0);
  s.service.close();
});

test('アーカイブした会話へ tell は届かず、その担当は取れる。取られなければ、戻したときに担当のまま', async () => {
  const s = setup();
  const a = await s.start('親');
  const added = JSON.parse((await s.run(a.id, 'start', { prompt: '調べて' })).text) as { conversation: string };
  const b = added.conversation;
  s.launches[1].emit({ kind: 'result', ok: true });
  const context = a.context as string;
  const [t1, t2] = s.service.contexts.setTasks(context, [{ title: '1', assignee: b }, { title: '2', assignee: b }]);
  s.service.contexts.link(context, { url: 'https://example.com/1', title: 'PR', claim: true, conversation: b });
  assert.equal((await s.run(a.id, 'claim-task', { task: t1.id })).error, true);
  await ok(s.post(b, 'archive'));

  const told = await s.run(a.id, 'tell', { conversation: b, text: 'どう?' });
  assert.equal(told.error, true);
  assert.match(told.text, /context start/);
  assert.equal(JSON.parse((await s.run(a.id, 'show')).text).conversations.find((c: { id: string }) => c.id === b).place, 'archive');
  assert.equal((await s.run(a.id, 'claim-task', { task: t1.id })).error, false);
  assert.equal(JSON.parse((await s.run(a.id, 'link', { url: 'https://example.com/1' })).text).owner, a.id);
  await ok(s.post(b, 'restore'));
  assert.equal(s.service.contexts.read(context)?.tasks.find((t) => t.id === t2.id)?.assignee, b);
  s.service.close();
});

test('引き継ぎ済みの会話は片付けられ、間の会話を破棄すると前と次がつながる', async () => {
  const s = setup();
  const a = await s.start('設計');
  s.launches[0].emit({ kind: 'result', ok: true });
  const next = async (id: string): Promise<string> => ((await s.post(id, 'handover', { note: '続き' })).body as { to: string }).to;
  const b = await next(a.id);
  s.launches[1].emit({ kind: 'result', ok: true });
  const c = await next(b);
  s.launches[2].emit({ kind: 'result', ok: true });
  await ok(s.post(b, 'trash'));
  await ok(s.post(b, 'discard', { confirm: true }));
  assert.equal(s.service.contexts.latestOf(a.id), c);
  assert.equal((await s.get(c))?.origin?.conversation, a.id);
  assert.match(((await s.get(a.id))?.can.send as { no: string }).no, /引き継ぎ済み/);
  // 次の会話が無くなれば、前の会話でまた続けられる。
  await ok(s.post(c, 'trash'));
  await ok(s.post(c, 'discard', { confirm: true }));
  assert.equal((await s.get(a.id))?.can.send, true);
  assert.equal(s.service.contexts.memberOf(a.id)?.leftAt, undefined);
  s.service.close();
});

test('エージェントの命令に、一覧から外す操作と破棄は無い', async () => {
  const s = setup();
  const c = await s.start();
  for (const verb of ['archive', 'trash', 'restore', 'discard']) assert.equal((await s.run(c.id, verb)).error, true);
  assert.equal((await s.get(c.id))?.place, undefined);
  s.service.close();
});

test('付けた題名は会話の題名に出て、消すと元の題名に戻る。分岐した会話には写さない', async () => {
  const s = setup();
  const c = await s.start('設計を決める');
  s.launches[0].emit({ kind: 'result', ok: true });
  s.log(c.claudeSessionId);
  const page = (await s.service.historyPage(c.id)) as HistoryPage;
  assert.equal(page.items.length, 1);
  await ok(s.post(c.id, 'label', { key: 'session-chat.title', value: '私の題名' }));
  assert.equal((await s.get(c.id))?.title, '私の題名');
  assert.equal(s.service.titleOf(c.id), '私の題名');
  const forked = (await s.post(c.id, 'fork')).body as Conversation;
  assert.equal(forked.title, '私の題名（分岐）');
  await ok(s.post(c.id, 'label', { key: 'session-chat.title' }));
  assert.equal((await s.get(c.id))?.title, '設計を決める');
  s.service.close();
});
