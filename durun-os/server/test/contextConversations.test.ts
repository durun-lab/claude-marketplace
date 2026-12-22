import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import { dirKey, type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { Conversation, Delivery, HistoryPage } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createRegistry } from '../src/commands.ts';
import { contextCommands } from '../src/contextCommands.ts';
import { contextConversationCommands } from '../src/contextConversations.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import { echoing, tick } from './watch.ts';

type Launch = { opts: LaunchOptions; sent: OutgoingMessage[]; emit: (e: DriverEvent) => void };

const setup = (dir = mkdtempSync(join(tmpdir(), 'ctxconv-')), failLaunch: () => boolean = () => false) => {
  const launches: Launch[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      if (failLaunch()) throw new Error('起動の失敗');
      const l: Launch = { opts, sent: [], emit: on };
      l.emit = echoing(on, l.sent);
      launches.push(l);
      return { send: (m) => void l.sent.push(m), interrupt: async () => undefined, setModel: async () => undefined, answer: () => true, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
    },
    fork: async () => 'forked',
  };
  const claude = join(dir, 'claude');
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const service = createConversations({
    dataDir: join(dir, 'data'),
    bus,
    driver,
    platform,
    titleOf: async () => undefined,
    observed: { sessions: async () => [], records: () => [] },
    handover: { records: () => ({ records: [], unreadable: 0 }), resumers: async () => [], liveness: async (r) => ({ pid: r.pid, alive: false }) as never, waitForExit: async () => true, openTerminal: async () => undefined, terminalCommand: () => undefined },
    mcp: (id) => ({ mcpServers: { 'durun-os': { type: 'http', url: `http://x/mcp/${id}` } } }),
  });
  const look = { contexts: service.contexts, titleOf: service.titleOf, conversationOf: service.conversationOf, dirKey: (d: string) => dirKey(platform, d) };
  const registry = createRegistry([...contextCommands({ ...look, open: async () => ({}), history: service.historyPage }), ...contextConversationCommands({ ...look, control: service.control })]);
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const begin = async (opts: Record<string, unknown> = {}) => (await call('POST', '/api/host/conversations', { cwd: dir, prompt: '設計を決める', ...opts })).body as Conversation;
  const run = async (from: string | undefined, command: string, args: Record<string, unknown> = {}) => {
    const r = await registry.run({ sessionId: 's', ...(from ? { conversation: from } : {}) }, `context ${command}`, args);
    return { error: r.isError === true, text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join('') };
  };
  const ok = async (from: string, command: string, args: Record<string, unknown> = {}) => {
    const r = await run(from, command, args);
    assert.equal(r.error, false, r.text);
    return JSON.parse(r.text);
  };
  const refuse = async (from: string | undefined, command: string, args: Record<string, unknown>, reason: RegExp) => {
    const count = () => [launches.length, launches.flatMap((l) => l.sent).length, service.contexts.list().flatMap((c) => c.conversations).length];
    const before = count();
    const r = await run(from, command, args);
    assert.equal(r.error, true, r.text);
    assert.match(r.text, reason);
    assert.deepEqual(count(), before, '断ったときは、足しも送りもしない');
  };
  const launchOf = (id: string) => launches.filter((l) => l.opts.conversation === id).at(-1) as Launch;
  /** Claude Code が書く会話ログの代わり。送り手は残らない。 */
  const writeLog = (c: { claudeSessionId: string; cwd: string }, sent: OutgoingMessage[]): void => {
    const project = join(claude, 'projects', projectDirName(c.cwd));
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${c.claudeSessionId}.jsonl`), sent.map((m, i) => JSON.stringify({ type: 'user', uuid: m.uuid, parentUuid: sent[i - 1]?.uuid ?? null, timestamp: '2026-12-06T00:00:01Z', message: { role: 'user', content: m.text } })).join('\n'));
  };
  return { dir, launches, service, bus, call, begin, run, ok, refuse, launchOf, writeLog };
};

test('start は呼び手のコンテキストに会話を足し、役割と始めた送り手を残し、durun-os の MCP を渡して起動する', async () => {
  const s = setup();
  const a = await s.begin({ model: 'opus', permissionMode: 'acceptEdits' });
  const r = await s.ok(a.id, 'start', { prompt: 'レビューして', role: 'レビュー' });
  assert.equal(r.context, a.context);
  assert.equal(r.delivery, 'sent');
  assert.equal(r.title, 'レビューして');
  const c = s.service.contexts.read(a.context as string);
  assert.deepEqual(c?.members.map((m) => [m.conversation, m.role, m.startedBy]), [
    [a.id, undefined, { kind: 'human' }],
    [r.conversation, 'レビュー', { kind: 'agent', id: a.id }],
  ]);
  assert.equal(s.service.contexts.list().length, 1);
  const { opts } = s.launchOf(r.conversation);
  assert.deepEqual([opts.cwd, opts.model, opts.permissionMode], [s.dir, 'opus', 'acceptEdits']);
  assert.deepEqual(opts.mcpServers, { 'durun-os': { type: 'http', url: `http://x/mcp/${r.conversation}` } });
  s.service.close();
});

test('start の最初の発言は依頼で始まり、送り手とコンテキストの要約が付く', async () => {
  const s = setup();
  const a = await s.begin();
  const context = a.context as string;
  const doc = s.service.contexts.addDoc(context, { title: '設計の案', body: 'b', addedBy: { kind: 'human' } }).id;
  s.service.contexts.setTasks(context, [{ title: '作る', state: 'in_progress', assignee: a.id }, { title: '調べた', state: 'completed' }]);
  const r = await s.ok(a.id, 'start', { prompt: 'レビューして', role: 'レビュー' });
  const [first] = s.launchOf(r.conversation).sent;
  const said = first?.text ?? '';
  assert.ok(said.startsWith('レビューして\n'), said);
  for (const part of [`人間ではなく会話「設計を決める」（conversation: ${a.id}）のエージェント`, 'コンテキスト: 設計を決める', 'あなたの役割: レビュー', `「レビューして」（conversation: ${r.conversation}）、あなた、役割 レビュー`, '完了 1/2', '作る（task: ', '進行中、担当 「設計を決める」', 'context read-doc', `- 設計の案（doc: ${doc}）`, `同じ作業フォルダで動いている会話: 「設計を決める」（conversation: ${a.id}）`]) assert.ok(said.includes(part), `${part}\n${said}`);
  assert.ok(!said.includes('調べた'));
  assert.ok(!said.includes('目的:'));
  // 依頼が / で始まっても、スラッシュコマンドとして動かさない。
  const slash = await s.ok(a.id, 'start', { prompt: '/clear' });
  assert.ok(s.launchOf(slash.conversation).sent[0]?.text.startsWith('依頼:\n/clear\n'));
  s.service.close();
});

test('start は渡したモデル・権限・作業フォルダを使い、自分より広い権限と無いフォルダを断る', async () => {
  const s = setup();
  mkdirSync(join(s.dir, 'tree'));
  const a = await s.begin({ permissionMode: 'acceptEdits' });
  const r = await s.ok(a.id, 'start', { prompt: 'p', model: 'sonnet', permissionMode: 'plan', cwd: 'tree' });
  const { opts } = s.launchOf(r.conversation);
  assert.deepEqual([opts.cwd, opts.model, opts.permissionMode], [join(s.dir, 'tree'), 'sonnet', 'plan']);
  await s.refuse(a.id, 'start', { prompt: 'p', permissionMode: 'bypassPermissions' }, /自分の会話より広い権限/);
  await s.refuse(a.id, 'start', { prompt: 'p', permissionMode: 'なんでも' }, /permissionMode は/);
  await s.refuse(a.id, 'start', { prompt: 'p', cwd: 'nope' }, /作業フォルダ .*nope はありません/);
  await s.refuse(a.id, 'start', {}, /prompt/);
  await s.refuse(a.id, 'start', { prompt: 'p', context: 'other' }, /自分の会話のコンテキストだけ/);
  await s.refuse(undefined, 'start', { prompt: 'p' }, /durun-os が起動した会話/);
  // 権限を指定していない会話は default とみなし、default を渡しても利用者の設定に任せる。
  const b = await s.begin();
  await s.refuse(b.id, 'start', { prompt: 'p', permissionMode: 'acceptEdits' }, /自分の権限は default/);
  const d = await s.ok(b.id, 'start', { prompt: 'p', permissionMode: 'default' });
  assert.equal(s.launchOf(d.conversation).opts.permissionMode, undefined);
  s.service.close();
});

test('start は起動に失敗したら、足した会話の id と理由を返す', async () => {
  let fail = false;
  const s = setup(undefined, () => fail);
  const a = await s.begin();
  fail = true;
  const r = await s.run(a.id, 'start', { prompt: 'p' });
  assert.equal(r.error, true);
  const added = s.service.contexts.read(a.context as string)?.members[1]?.conversation;
  assert.equal(r.text, `会話 ${added} をコンテキストに足しましたが、起動できませんでした: 起動の失敗`);
  s.service.close();
});

test('同じ作業フォルダで動く会話を start の答えと show で知らせ、別のフォルダと止まった会話は数えない', async () => {
  const s = setup();
  mkdirSync(join(s.dir, 'tree'));
  const a = await s.begin();
  const apart = await s.ok(a.id, 'start', { prompt: 'p', cwd: 'tree' });
  assert.equal(apart.sharedCwd, undefined);
  assert.equal(apart.notice, undefined);
  assert.equal((await s.ok(a.id, 'show')).sharedCwd, undefined);
  const same = await s.ok(a.id, 'start', { prompt: 'p' });
  assert.deepEqual(same.sharedCwd, [a.id]);
  assert.match(same.notice, /同じ作業フォルダ/);
  const shown = await s.ok(a.id, 'show');
  assert.deepEqual(shown.sharedCwd, [{ cwd: s.dir, conversations: [a.id, same.conversation] }]);
  assert.deepEqual(shown.conversations.map((c: { cwd: string; state: string }) => [c.cwd, c.state]), [[s.dir, 'working'], [join(s.dir, 'tree'), 'working'], [s.dir, 'working']]);
  await s.call('POST', `/api/host/conversations/${same.conversation}/stop`);
  assert.equal((await s.ok(a.id, 'show')).sharedCwd, undefined);
  s.service.close();
});

test('tell は同じコンテキストの会話へ送り手を添えて届け、作業中でも渡し、止まっていれば起こす', async () => {
  const s = setup();
  const a = await s.begin();
  const b = await s.ok(a.id, 'start', { prompt: 'p' });
  assert.deepEqual(await s.ok(b.conversation, 'tell', { conversation: a.id, text: '/clear' }), { conversation: a.id, title: '設計を決める', delivery: 'sent' });
  assert.equal(s.launchOf(a.id).sent.at(-1)?.text, `[durun-os 会話「p」（conversation: ${b.conversation}）のエージェントからの発言]\n/clear`);
  await s.call('POST', `/api/host/conversations/${b.conversation}/stop`);
  const count = s.launches.length;
  await s.ok(a.id, 'tell', { conversation: b.conversation, text: '続けて' });
  assert.equal(s.launches.length, count + 1);
  assert.match(s.launchOf(b.conversation).sent[0]?.text ?? '', /続けて$/);
  s.service.close();
});

test('tell は確認待ちの会話には待たせてから届け、送れない相手は断る', async () => {
  const s = setup();
  const a = await s.begin();
  const b = await s.ok(a.id, 'start', { prompt: 'p' });
  const l = s.launchOf(b.conversation);
  l.emit({ kind: 'ask', pending: { id: 't1', kind: 'permission', tool: 'Bash', input: {} } });
  const held = await s.ok(a.id, 'tell', { conversation: b.conversation, text: '急ぎ' });
  assert.equal(held.delivery, 'held');
  assert.match(held.reason, /確認への答えを待っています/);
  assert.equal(l.sent.length, 1);
  l.emit({ kind: 'askEnd', id: 't1' });
  assert.match(l.sent[1]?.text ?? '', /急ぎ$/);

  const other = await s.begin({ prompt: '別の仕事' });
  await s.refuse(a.id, 'tell', { conversation: other.id, text: 'x' }, /自分のコンテキストにいません/);
  await s.refuse(a.id, 'tell', { conversation: 'nope', text: 'x' }, /自分のコンテキストにいません/);
  await s.refuse(a.id, 'tell', { conversation: a.id, text: 'x' }, /自分の会話には/);
  await s.refuse(a.id, 'tell', { conversation: b.conversation }, /text/);
  await s.refuse(undefined, 'tell', { conversation: a.id, text: 'x' }, /durun-os が起動した会話/);

  // OS の端末へ渡した会話は見るだけになり、画面からの送信と同じ理由で断る。
  l.emit({ kind: 'result', ok: true });
  const released = await s.call('POST', `/api/host/conversations/${b.conversation}/release`, { to: 'external' });
  assert.equal(released.status, 200, JSON.stringify(released.body));
  await s.refuse(a.id, 'tell', { conversation: b.conversation, text: 'x' }, /端末で続けている会話です/);
  s.service.close();
});

const lost = (s: ReturnType<typeof setup>, id: string) => s.service.conversationOf(id)?.undelivered ?? [];
/** 会話 b へ tell した発言を、流している途中でプロセスを落として届かなくする。 */
const loseTell = async (s: ReturnType<typeof setup>) => {
  const a = await s.begin();
  const b = (await s.ok(a.id, 'start', { prompt: 'p' })).conversation as string;
  await s.ok(a.id, 'tell', { conversation: b, text: '調べて' });
  return { a, b };
};
const stop = (s: ReturnType<typeof setup>, id: string) => s.call('POST', `/api/host/conversations/${id}/stop`);
/** 会話に流れた、届かなかった知らせの本文。 */
const reports = (s: ReturnType<typeof setup>, id: string): string[] => s.launchOf(id).sent.map((m) => m.text).filter((t) => t.includes('届きませんでした'));
/** 会話の列で待っている送信。 */
const waiting = (s: ReturnType<typeof setup>, id: string): Delivery[] => {
  return (s.bus.snapshot(`deliveries/${id}`)?.value as Delivery[]).filter((d) => d.state === 'held');
};
/** 落ちた後の片付けは会話ログを読むので、条件が成り立つまで積まれた処理を回す。 */
const settled = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 1000 && !done(); i++) await tick();
  assert.ok(done());
};

test('tell の後から届かなかった発言は、送り手の会話へ返し、人間の要対応には残さない', async () => {
  const s = setup();
  const { a, b } = await loseTell(s);
  s.launchOf(b).emit({ kind: 'exit', error: '落ちた' });
  await settled(() => s.launchOf(a.id).sent.some((m) => m.text.includes('届きませんでした')));
  const report = s.launchOf(a.id).sent.at(-1)?.text ?? '';
  for (const part of [`（${b}）へ送った発言は届きませんでした`, '理由: 落ちた', '調べて']) assert.ok(report.includes(part), report);
  assert.deepEqual(lost(s, b), []);
  assert.deepEqual(lost(s, a.id), []);
  s.service.close();
});

test('返す発言も届かないときは、人間の要対応に残す', async () => {
  const s = setup();
  const { a, b } = await loseTell(s);
  s.launchOf(b).emit({ kind: 'exit', error: '落ちた' });
  await settled(() => reports(s, a.id).length === 2);
  s.launchOf(a.id).emit({ kind: 'exit', error: '送り手も落ちた' });
  // start の依頼と tell の 2 通とも流している途中だったので、両方が残る。
  await settled(() => lost(s, b).length === 2);
  // 返す発言は数えない。送り手の側に残るのは、流している途中だった人間の発言だけ。
  await settled(() => lost(s, a.id).length === 1);
  assert.equal(s.launches.length, 2);
  s.service.close();
});

test('送り手が発言を受けない会話なら、届かなかった発言を人間の要対応に残す', async () => {
  const s = setup();
  const { a, b } = await loseTell(s);
  s.launchOf(a.id).emit({ kind: 'result', ok: true });
  assert.equal((await s.call('POST', `/api/host/conversations/${a.id}/release`, { to: 'external' })).status, 200);
  s.launchOf(b).emit({ kind: 'exit', error: '落ちた' });
  await settled(() => lost(s, b).length === 2);
  s.service.close();
});

test('送り手と相手を続けて止めても、知らせは送り手を起こさずに待ち、人間が次に送ったときに届く', async () => {
  const first = setup();
  const { a, b } = await loseTell(first);
  await stop(first, a.id);
  await stop(first, b);
  await settled(() => waiting(first, a.id).length === 2);
  assert.deepEqual([first.launches.length, first.service.conversationOf(a.id)?.state], [2, 'stopped']);
  assert.match(waiting(first, a.id)[0]?.reason ?? '', /次に動いたときに届きます/);
  // 待っている知らせは会話を起こさないので、動いている会話の数に入れない。
  assert.equal(first.service.control.willWake(a.id), false);
  first.service.close();

  // サーバーの起こし直しでも、知らせだけでは起こさない。
  const s = setup(first.dir);
  await s.service.reconciled;
  assert.equal(s.launches.length, 0);
  await s.call('POST', `/api/host/conversations/${a.id}/send`, { clientId: 'k', text: '続けて' });
  assert.equal(s.launches.length, 1);
  assert.equal(s.launchOf(a.id).sent[0]?.text, '続けて');
  assert.equal(reports(s, a.id).length, 2);
  s.service.close();
});

test('止めた送り手を再開すると、待っていた知らせが届く', async () => {
  const s = setup();
  const { a, b } = await loseTell(s);
  await stop(s, a.id);
  await stop(s, b);
  await settled(() => waiting(s, a.id).length === 2);
  assert.equal((await s.call('POST', `/api/host/conversations/${a.id}/resume`)).status, 200);
  assert.equal(reports(s, a.id).length, 2);
  s.service.close();
});

test('人間が相手だけを止めると、動いている送り手へ 1 度ずつ知らせ、止めた会話は起こさない。その後に送り手を止めても、どちらも起きない', async () => {
  const s = setup();
  const { a, b } = await loseTell(s);
  await stop(s, b);
  await settled(() => reports(s, a.id).length === 2);
  assert.match(reports(s, a.id)[0] ?? '', /理由: 止めました\n同じ発言をそのまま送り直さないでください。/);
  await stop(s, a.id);
  await settled(() => lost(s, b).length === 2);
  assert.deepEqual([s.launches.length, waiting(s, a.id), waiting(s, b)], [2, [], []]);
  s.service.close();
});

test('tell がその場で失敗したら、呼び手への答えだけで伝え、人間の要対応には残さない', async () => {
  let fail = false;
  const s = setup(undefined, () => fail);
  const a = await s.begin();
  const b = (await s.ok(a.id, 'start', { prompt: 'p' })).conversation as string;
  await s.call('POST', `/api/host/conversations/${b}/stop`);
  await settled(() => lost(s, b).length === 0);
  fail = true;
  const before = lost(s, b).length;
  const r = await s.run(a.id, 'tell', { conversation: b, text: 'x' });
  assert.match(r.text, /へ送れませんでした: 起動の失敗/);
  assert.equal(lost(s, b).length, before);
  s.service.close();
});

test('start と tell の送り手は、サーバーを起こし直しても history と履歴に残り、読むだけでは claude を起動しない', async () => {
  const first = setup();
  const a = await first.begin();
  const b = await first.ok(a.id, 'start', { prompt: 'p' });
  await first.ok(a.id, 'tell', { conversation: b.conversation, text: '続けて' });
  await first.call('POST', `/api/host/conversations/${b.conversation}/send`, { clientId: 'k', text: '人間から' });
  const conv = first.service.conversationOf(b.conversation) as Conversation;
  first.writeLog(conv, first.launchOf(b.conversation).sent);
  first.writeLog(a, first.launchOf(a.id).sent);
  first.service.close();

  const second = setup(first.dir);
  await second.service.reconciled;
  const read = await second.ok(a.id, 'history', { conversation: b.conversation });
  assert.deepEqual(read.messages.map((m: { from?: unknown }) => m.from), [{ kind: 'agent', id: a.id }, { kind: 'agent', id: a.id }, undefined]);
  await second.service.prepareResource(`conversation/${b.conversation}`);
  const page = second.bus.snapshot(`conversation/${b.conversation}`)?.value as HistoryPage;
  assert.deepEqual(page.items.map((i) => i.sender?.kind), ['agent', 'agent', 'human']);
  assert.equal(second.launches.length, 0);
  second.service.close();
});

test('送った後に開いた履歴でも、ストリームが返した発言に送り手が付く', async () => {
  const s = setup();
  const a = await s.begin();
  const b = await s.ok(a.id, 'start', { prompt: 'p' });
  await s.service.prepareResource(`conversation/${b.conversation}`);
  const l = s.launchOf(b.conversation);
  l.emit({ kind: 'item', item: { id: l.sent[0]?.uuid as string, kind: 'user', at: 0, sender: { kind: 'human' }, parts: [{ type: 'text', text: 'p' }] } });
  const page = s.bus.snapshot(`conversation/${b.conversation}`)?.value as HistoryPage;
  assert.deepEqual(page.items.map((i) => i.sender), [{ kind: 'agent', id: a.id }]);
  s.service.close();
});

test('start は深さと同時に動く数の上限で断り、人間が画面から始める会話には掛けない', async () => {
  const s = setup();
  const a = await s.begin();
  const b = (await s.ok(a.id, 'start', { prompt: 'p' })).conversation as string;
  const c = (await s.ok(b, 'start', { prompt: 'p' })).conversation as string;
  await s.refuse(c, 'start', { prompt: 'p' }, /上限の 2 を超えます/);
  for (let i = 3; i < 8; i++) await s.ok(a.id, 'start', { prompt: 'p' });
  await s.refuse(a.id, 'start', { prompt: 'p' }, /8 件で、上限の 8 件/);
  assert.equal((await s.begin()).state, 'working');
  s.service.close();
});

test('起こし直した後も、start は呼び手に指定したモデルと権限で判定する', async () => {
  const s = setup();
  const a = await s.begin({ model: 'opus', permissionMode: 'acceptEdits' });
  s.service.close();
  const again = setup(s.dir);
  await again.service.reconciled;
  await again.refuse(a.id, 'start', { prompt: 'p', permissionMode: 'bypassPermissions' }, /自分の権限は acceptEdits/);
  const r = await again.ok(a.id, 'start', { prompt: 'p' });
  const { opts } = again.launchOf(r.conversation);
  assert.deepEqual([opts.model, opts.permissionMode], ['opus', 'acceptEdits']);
  again.service.close();
});

test('替えたモデルは起こし直した後の起動にも使い、既定に戻した指定は残らない', async () => {
  const s = setup();
  const a = await s.begin({ model: 'opus', permissionMode: 'plan' });
  assert.equal((await s.call('POST', `/api/host/conversations/${a.id}/set-model`, { model: 'sonnet' })).status, 200);
  s.service.close();
  const again = setup(s.dir);
  await again.service.reconciled;
  assert.deepEqual(again.service.control.launchOf(a.id), { model: 'sonnet', permissionMode: 'plan', account: 'default' });
  assert.equal((await again.call('POST', `/api/host/conversations/${a.id}/set-model`, { model: '' })).status, 200);
  assert.deepEqual(again.service.control.launchOf(a.id), { permissionMode: 'plan', account: 'default' });
  again.service.close();
});

test('指定の列が無い前からの会話の表にも、列を足して読み書きする', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE conversations (id TEXT PRIMARY KEY, claude_session_id TEXT NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, labels TEXT NOT NULL DEFAULT '{}')");
  db.prepare('INSERT INTO conversations (id, claude_session_id, cwd, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 's', '/w', '前からの会話', 1, 2);
  const store = createConversationStore(db);
  assert.equal(store.get('a')?.title, '前からの会話');
  assert.deepEqual(store.launch('a'), {});
  store.setLaunch('a', { permissionMode: 'plan' });
  assert.deepEqual(createConversationStore(db).launch('a'), { permissionMode: 'plan' });
});
