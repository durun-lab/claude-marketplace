import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage, TerminalLaunchOptions } from '@durun-os/claude-link/driver';
import { type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { Conversation, PtyInfo } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import type { Handover } from '../src/conversationsControl.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import type { BusMessage, PtyPatch, PtySnapshot } from '../src/protocol.ts';
import { createTerminals, ptyResource, type PtySpawn, trimTail } from '../src/terminals.ts';
import { markOf, turnsAfter } from '../src/turns.ts';
import { createWriters, WriterBusy } from '../src/writers.ts';
import { createWatch, echoing, tick } from './watch.ts';

type FakePty = { file: string; args: string[]; cwd: string; pid: number; written: string[]; sizes: [number, number][]; emit: (d: string) => void; exit: (code: number) => void };

/** 偽の node-pty。kill は次の番で終了コード 1 の exit を返す。 */
const fakeSpawn = () => {
  const spawned: FakePty[] = [];
  const spawn: PtySpawn = (file, args, opts) => {
    const data: ((d: string) => void)[] = [];
    const exits: ((c: number) => void)[] = [];
    const p: FakePty = { file, args, cwd: opts.cwd, pid: 9000 + spawned.length, written: [], sizes: [[opts.cols, opts.rows]], emit: (d) => data.forEach((f) => f(d)), exit: (c) => exits.forEach((f) => f(c)) };
    spawned.push(p);
    return {
      pid: p.pid,
      onData: (fn) => void data.push(fn),
      onExit: (fn) => void exits.push(fn),
      write: (d) => void p.written.push(d),
      resize: (c, r) => void p.sizes.push([c, r]),
      kill: () => void setTimeout(() => p.exit(1), 1),
    };
  };
  return { spawn, spawned };
};

test('出力の流し直し: 葉がつなぎ直すと、覚えている末尾が全量で届き、続きは差分で届く。終わりも差分で届く', async () => {
  const bus = createBus({ epoch: 'e' });
  const got: BusMessage[] = [];
  const { changed, until } = createWatch();
  bus.connect((m) => void (got.push(m), changed()));
  const outputs = () => got.filter((m): m is Extract<BusMessage, { kind: 'delta' }> => m.kind === 'delta' && m.resource === ptyResource('t1'));
  const fake = fakeSpawn();
  const terminals = createTerminals({ bus, spawn: fake.spawn, newId: () => 't1', flushMs: 1, tailChars: 16 });
  const info = terminals.open({ file: 'cmd.exe', args: [], cwd: '/w', env: {}, cols: 80, rows: 24, title: 'cmd.exe' });
  assert.equal(info.id, 't1');
  fake.spawned[0].emit('line-1\r\n');
  fake.spawned[0].emit('line-2\r\n');
  // まだ差分で流していない分は全量に入れない。全量を読んだ葉は、その後の差分で受け取る。
  assert.equal((bus.snapshot(ptyResource('t1'))?.value as PtySnapshot).output, '');
  await until(() => outputs().length >= 1);
  // 細かく届いた出力は 1 つの差分にまとまる。
  assert.deepEqual(outputs().map((d) => d.patch), [{ data: 'line-1\r\nline-2\r\n' }]);
  fake.spawned[0].emit('line-3-is-long\r\n');
  await until(() => outputs().length >= 2);
  // 葉を閉じて開き直した。全量は末尾 16 文字で、行の途中から始めない。
  const snap = bus.snapshot(ptyResource('t1'))?.value as PtySnapshot;
  assert.equal(snap.output, 'line-3-is-long\r\n');
  assert.equal(snap.alive, true);
  fake.spawned[0].exit(0);
  const last = got.at(-1) as Extract<BusMessage, { kind: 'delta' }>;
  assert.deepEqual(last.patch as PtyPatch, { exit: 0 });
  assert.deepEqual(bus.snapshot(ptyResource('t1'))?.value, { output: 'line-3-is-long\r\n', alive: false, exitCode: 0 });
  // 止まった端末へは書かず、kill で一覧から外す。
  assert.equal(terminals.write('t1', 'x'), false);
  assert.equal(await terminals.kill('t1'), true);
  assert.deepEqual(terminals.list(), []);
});

test('出力の流し直し: 末尾は改行の後から切り、改行が無ければそのまま切る', () => {
  assert.equal(trimTail('abc', 10), 'abc');
  assert.equal(trimTail('aaaa\nbbbb\ncc', 8), 'bbbb\ncc');
  assert.equal(trimTail('xxxxxxxxxx', 4), 'xxxx');
});

test('書き手の表: none のときだけ受け取れ、違う書き手は外せない。起こし直したら、いないプロセスの書き手を外す', async () => {
  const store = createConversationStore(':memory:');
  const writers = createWriters(store);
  assert.equal(writers.of('c'), 'none');
  writers.claim('c', { kind: 'sdk', startedAt: 1 });
  assert.throws(() => writers.claim('c', { kind: 'terminal', startedAt: 2, pid: 5 }), WriterBusy);
  assert.equal(writers.release('c', 'terminal'), false);
  assert.equal(writers.of('c'), 'sdk');
  assert.equal(writers.release('c', 'sdk'), true);
  writers.claim('c', { kind: 'terminal', startedAt: 3, pid: 5, terminal: 't' });
  writers.claim('d', { kind: 'terminal', startedAt: 3, pid: 6, terminal: 't2' });
  writers.claim('e', { kind: 'sdk', startedAt: 3 });
  const freed = await writers.recover(async (w) => w.pid === 6);
  assert.deepEqual(freed.sort(), ['c', 'e']);
  assert.equal(writers.of('d'), 'terminal');
  store.close();
});

test('ターン: 移す前の項目を印にし、その後の人間の発言だけを数える', () => {
  const mark = markOf([{ id: 'u1' }, { id: 'a1' }]);
  const tuiNoise = [
    { id: 'u1', kind: 'user' as const, sender: { kind: 'human' as const } },
    { id: 'a1', kind: 'assistant' as const },
    { id: 'x1', kind: 'unknown' as const },
    { id: 'n1', kind: 'notice' as const },
  ];
  assert.equal(turnsAfter(tuiNoise, mark), 0);
  assert.equal(turnsAfter([...tuiNoise, { id: 'u2', kind: 'user' as const, sender: { kind: 'human' as const } }], mark), 1);
});

/** 起動を数える偽の driver。close は次の番で exit を返す。 */
const fakeDriver = (log: string[]) => {
  const launches: { opts: LaunchOptions; emit: (e: DriverEvent) => void }[] = [];
  const driver: Driver = {
    fork: async () => 'forked',
    launch: (opts, on) => {
      const sent: OutgoingMessage[] = [];
      launches.push({ opts, emit: echoing(on, sent) });
      log.push('launch');
      return { send: (m) => void sent.push(m), interrupt: async () => undefined, setModel: async () => undefined, answer: () => false, rewindFiles: async () => ({ ok: false }), close: () => (log.push('close'), void setTimeout(() => (log.push('exit'), on({ kind: 'exit' })), 5)) };
    },
  };
  return { driver, launches };
};

const transcriptPath = (claude: string, cwd: string, sid: string): string => join(claude, 'projects', projectDirName(cwd), `${sid}.jsonl`);

const writeLog = (claude: string, cwd: string, sid: string): void => {
  mkdirSync(join(claude, 'projects', projectDirName(cwd)), { recursive: true });
  const lines = [
    { type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-12-06T00:00:01Z', message: { role: 'user', content: 'やあ' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-12-06T00:00:02Z', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'こんにちは' }] } },
  ];
  writeFileSync(transcriptPath(claude, cwd, sid), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
};

/** TUI が --resume しただけで足す行の例。文脈、内部の記録、meta の発言、知らない種類。 */
const resumeNoise = (n: number): string =>
  [
    { type: 'attachment', uuid: `${n}-at`, parentUuid: 'a1', timestamp: '2026-12-06T00:01:00Z' },
    { type: 'system', subtype: 'local_command', uuid: `${n}-sy`, parentUuid: `${n}-at`, timestamp: '2026-12-06T00:01:00Z', content: 'x' },
    { type: 'user', isMeta: true, uuid: `${n}-me`, parentUuid: `${n}-sy`, timestamp: '2026-12-06T00:01:00Z', message: { role: 'user', content: 'Caveat' } },
    { type: 'file-history-snapshot', messageId: `${n}-fh`, snapshot: {} },
    { type: 'custom-title', customTitle: '題', sessionId: 's' },
    { type: 'permission-mode', permissionMode: 'default', sessionId: 's' },
    { type: 'last-prompt', lastPrompt: 'やあ', sessionId: 's' },
  ]
    .map((l) => `${JSON.stringify(l)}\n`)
    .join('');

const setup = (o: { dataDir?: string; writerAlive?: boolean; gone?: boolean } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'terminal-'));
  const claude = join(dir, 'claude');
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const { changed, until } = createWatch();
  bus.connect(() => changed());
  /** 一覧の差分で最後に知らせた書き手。端末の終わりの後始末は、この知らせで終わる。 */
  const writers = new Map<string, string | undefined>();
  bus.connect((m) => {
    if (m.kind === 'delta' && m.resource === 'conversations') for (const c of (m.patch as { upsert: Conversation[] }).upsert) writers.set(c.id, c.writer);
  });
  const handedBack = (id: string) => until(() => writers.get(id) === 'none');
  const log: string[] = [];
  const fake = fakeDriver(log);
  const pty = fakeSpawn();
  const terminals = createTerminals({ bus, spawn: pty.spawn, flushMs: 1 });
  const commands: TerminalLaunchOptions[] = [];
  const state = { gone: o.gone ?? true };
  const handover: Handover = { records: () => ({ records: [], unreadable: 0 }), resumers: async () => [], liveness: async (r) => ({ pid: r.pid, alive: true, signal: true }), waitForExit: async () => state.gone, openTerminal: async () => undefined, terminalCommand: () => undefined };
  const service = createConversations({
    dataDir: o.dataDir ?? join(dir, 'data'),
    bus,
    driver: fake.driver,
    platform,
    titleOf: async () => undefined,
    observed: { sessions: async () => [], records: () => [] },
    handover,
    terminals,
    terminalCommand: (opts) => (commands.push(opts), { file: 'claude', args: ['--resume', opts.claudeSessionId], cwd: opts.cwd, env: { DURUN_OS_CONVERSATION: opts.conversation } }),
    writerAlive: async () => o.writerAlive ?? false,
  });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const get = async (id: string) => ((await call('GET', '/api/host/conversations')).body as Conversation[]).find((c) => c.id === id)!;
  return { dir, claude, service, call, get, handedBack, log, pty, terminals, commands, state, ...fake };
};

/** 持つ会話を作り、1 ターン終えて入力待ちにする。 */
const idleOwned = async (s: ReturnType<typeof setup>): Promise<Conversation> => {
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  writeLog(s.claude, s.dir, c.claudeSessionId);
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  s.launches[0].emit({ kind: 'result', ok: true });
  return c;
};

test('受け渡し: 持つセッションが止まり終えてから durun-os の端末で --resume し、書き手は sdk → none → terminal と移る', async () => {
  const s = setup();
  const c = await idleOwned(s);
  assert.equal((await s.get(c.id)).writer, 'sdk');
  const r = await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'terminal', cols: 100, rows: 40 });
  assert.equal(r.status, 200);
  const info = r.body as PtyInfo;
  // 止める → exit が届く → 端末を起動する、の順。
  assert.deepEqual(s.log, ['launch', 'close', 'exit']);
  assert.deepEqual(s.pty.spawned.map((p) => [p.file, p.args, p.sizes[0]]), [['claude', ['--resume', c.claudeSessionId], [100, 40]]]);
  assert.deepEqual(s.commands, [{ conversation: c.id, claudeSessionId: c.claudeSessionId, cwd: s.dir, account: { kind: 'default' } }]);
  assert.equal(info.conversation, c.id);

  const during = await s.get(c.id);
  assert.equal(during.writer, 'terminal');
  assert.equal(during.terminal, info.id);
  assert.deepEqual(during.can.send, { no: '端末で操作中です。権限の確認にも端末で答えます' });
  assert.notEqual(during.can.adopt, true);
  // 端末の間は、送信も引き取りも 2 つ目の端末も断り、SDK を起動しない。
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k2', text: 'y' })).status, 409);
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/adopt`)).status, 409);
  assert.equal((await s.call('POST', '/api/host/ptys', { conversation: c.id, cols: 80, rows: 24 })).status, 409);
  assert.equal(s.launches.length, 1);
  assert.equal(s.pty.spawned.length, 1);

  // キー入力と大きさは端末のプロセスへ渡る。
  assert.equal((await s.call('POST', `/api/host/ptys/${info.id}/write`, { data: '/exit\r' })).status, 204);
  assert.equal((await s.call('POST', `/api/host/ptys/${info.id}/resize`, { cols: 90, rows: 30 })).status, 204);
  assert.deepEqual(s.pty.spawned[0].written, ['/exit\r']);
  assert.deepEqual(s.pty.spawned[0].sizes.at(-1), [90, 30]);

  // TUI が終わると none に戻り、持つ会話になる。その時点では SDK を起動しない。
  s.pty.spawned[0].exit(0);
  await s.handedBack(c.id);
  const after = await s.get(c.id);
  assert.equal(after.ownership, 'owned');
  assert.equal(after.writer, 'none');
  assert.equal(after.terminal, undefined);
  assert.equal(after.can.send, true);
  assert.equal(s.launches.length, 1);
  // 次の送信で resume する。
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k3', text: 'z' });
  assert.equal(s.launches.length, 2);
  assert.equal(s.launches[1].opts.resume, true);
  s.service.close();
});

test('受け渡し: 作業中と、送っていない発言があるときは端末へ移さない', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })).body as Conversation;
  writeLog(s.claude, s.dir, c.claudeSessionId);
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  assert.equal((await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'terminal' })).status, 409);
  assert.equal(s.pty.spawned.length, 0);
  assert.equal((await s.get(c.id)).writer, 'sdk');
  s.service.close();
});

test('ターン: 移した直後に TUI が足した行は数えず、一覧の並びを動かさない。端末で打った発言があれば動かす', async (t) => {
  // updatedAt を比べるので、時刻は偽の時計で進める。
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 6) });
  const s = setup();
  const c = await idleOwned(s);
  const path = transcriptPath(s.claude, s.dir, c.claudeSessionId);
  await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'terminal' });
  const handed = (await s.get(c.id)).updatedAt;
  appendFileSync(path, resumeNoise(1));
  t.mock.timers.tick(5);
  s.pty.spawned[0].exit(0);
  await s.handedBack(c.id);
  assert.equal((await s.get(c.id)).updatedAt, handed);

  await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'terminal' });
  const handed2 = (await s.get(c.id)).updatedAt;
  appendFileSync(path, resumeNoise(2));
  appendFileSync(path, `${JSON.stringify({ type: 'user', uuid: 'u2', parentUuid: '2-me', timestamp: '2026-12-06T00:02:00Z', message: { role: 'user', content: '端末で打った' } })}\n`);
  t.mock.timers.tick(5);
  s.pty.spawned[1].exit(0);
  await s.handedBack(c.id);
  assert.ok((await s.get(c.id)).updatedAt > handed2);
  s.service.close();
});

test('起こし直し: 端末のプロセスがもういなければ持つ会話へ戻し、生きていれば止まり終えるまで引き取りを断る', async () => {
  const s = setup();
  const c = await idleOwned(s);
  await s.call('POST', `/api/host/conversations/${c.id}/release`, { to: 'terminal' });
  s.service.close();

  // 端末のプロセスが残ったまま起こし直した。
  const alive = setup({ dataDir: join(s.dir, 'data'), writerAlive: true, gone: false });
  await alive.service.reconciled;
  const stuck = await alive.get(c.id);
  assert.equal(stuck.writer, 'terminal');
  assert.equal(stuck.ownership, 'observed');
  writeLog(alive.claude, alive.dir, c.claudeSessionId);
  assert.equal((await alive.call('POST', `/api/host/conversations/${c.id}/adopt`)).status, 409);
  alive.service.close();

  const gone = setup({ dataDir: join(s.dir, 'data'), writerAlive: false });
  await gone.service.reconciled;
  const back = await gone.get(c.id);
  assert.equal(back.writer, 'none');
  assert.equal(back.ownership, 'owned');
  gone.service.close();
});

test('素の端末: 会話を渡さなければシェルを開き、書き手の表に載せない', async () => {
  const s = setup();
  const r = await s.call('POST', '/api/host/ptys', { cols: 80, rows: 24 });
  assert.equal(r.status, 200);
  const info = r.body as PtyInfo;
  assert.equal(info.conversation, undefined);
  assert.equal(s.pty.spawned[0].file, '/bin/bash');
  assert.deepEqual((await s.call('GET', '/api/host/ptys')).body, [info]);
  assert.equal((await s.call('POST', `/api/host/ptys/${info.id}/kill`)).status, 204);
  assert.equal((await s.call('POST', '/api/host/ptys/none/write', { data: 'x' })).status, 404);
  s.service.close();
});
