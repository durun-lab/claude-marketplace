import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import { dirKey, type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { Context, Handover } from '@durun-os/sdk/contexts';
import type { Conversation, Delivery, Op } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createRegistry } from '../src/commands.ts';
import { contextCommands } from '../src/contextCommands.ts';
import { contextConversationCommands } from '../src/contextConversations.ts';
import { contextHandoverCommand } from '../src/contextHandover.ts';
import { createContextStore } from '../src/contextStore.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import type { BusMessage } from '../src/protocol.ts';
import { createWatch, echoing, tick } from './watch.ts';

type Launch = { opts: LaunchOptions; sent: OutgoingMessage[]; emit: (e: DriverEvent) => void; closed: boolean };
type Setup = { dir?: string; noteMs?: number; failLaunch?: () => boolean };

const setup = ({ dir = mkdtempSync(join(tmpdir(), 'handover-')), noteMs, failLaunch = () => false }: Setup = {}) => {
  const launches: Launch[] = [];
  /** 利用者が付けた題名。Claude Code の session id ごと。 */
  const renamed = new Map<string, string>();
  /** 起動と停止の順番。 */
  const order: string[] = [];
  // 切り替えはファイルと表の読み書きを挟むので、時間では終わりを決められない。
  const { changed, until } = createWatch();
  const driver: Driver = {
    launch: (opts, on) => {
      if (failLaunch()) throw new Error('起動の失敗');
      order.push(`launch ${opts.conversation}`);
      const l: Launch = { opts, sent: [], emit: on, closed: false };
      l.emit = echoing(on, l.sent);
      launches.push(l);
      changed();
      // 止める頼みと止まり終えの間には間がある。
      const close = () => setTimeout(() => (order.push(`exit ${opts.conversation}`), (l.closed = true), on({ kind: 'exit' }), changed()), 5);
      return { send: (m) => void (l.sent.push(m), changed()), interrupt: async () => undefined, setModel: async () => undefined, answer: () => true, rewindFiles: async () => ({ ok: false }), close };
    },
    fork: async () => 'forked',
  };
  const work = join(dir, 'work');
  mkdirSync(work, { recursive: true });
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: join(dir, 'claude') }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const got: BusMessage[] = [];
  bus.connect((m) => void (got.push(m), changed()));
  const service = createConversations({
    dataDir: join(dir, 'data'),
    bus,
    driver,
    platform,
    titleOf: async (id, renamedOnly) => (renamedOnly ? renamed.get(id) : undefined),
    observed: { sessions: async () => [], records: () => [] },
    handover: { records: () => ({ records: [], unreadable: 0 }), resumers: async () => [], liveness: async (r) => ({ pid: r.pid, alive: false }) as never, waitForExit: async () => true, openTerminal: async () => undefined, terminalCommand: () => undefined },
    ...(noteMs === undefined ? {} : { handoverNoteMs: noteMs }),
  });
  const look = { contexts: service.contexts, titleOf: service.titleOf, conversationOf: service.conversationOf, dirKey: (d: string) => dirKey(platform, d) };
  const registry = createRegistry([
    ...contextCommands({ ...look, open: async () => ({}), history: service.historyPage }),
    ...contextConversationCommands({ ...look, control: service.control }),
    contextHandoverCommand({ contexts: service.contexts, request: service.requestHandover }),
  ]);
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const op = (id: string, name: string, body?: unknown) => call('POST', `/api/host/conversations/${id}/${name}`, body);
  const conv = (id: string) => service.conversationOf(id) as Conversation;
  const no = (id: string, name: Op): string | undefined => {
    const can = conv(id).can[name];
    return can === true ? undefined : can.no;
  };
  const run = async (from: string, command: string, args: Record<string, unknown> = {}) => {
    const r = await registry.run({ sessionId: 's', conversation: from }, `context ${command}`, args);
    return { error: r.isError === true, text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join('') };
  };
  const ok = async (from: string, command: string, args: Record<string, unknown> = {}) => {
    const r = await run(from, command, args);
    assert.equal(r.error, false, r.text);
    return JSON.parse(r.text);
  };
  const launchOf = (id: string) => launches.filter((l) => l.opts.conversation === id).at(-1) as Launch;
  /** Claude Code が書く会話ログの代わり。流れた発言を全部載せる。 */
  const writeLog = (id: string): void => {
    const c = conv(id);
    const project = join(dir, 'claude', 'projects', projectDirName(c.cwd));
    mkdirSync(project, { recursive: true });
    const sent = launches.filter((l) => l.opts.conversation === id).flatMap((l) => l.sent);
    writeFileSync(join(project, `${c.claudeSessionId}.jsonl`), sent.map((m, i) => JSON.stringify({ type: 'user', uuid: m.uuid, parentUuid: sent[i - 1]?.uuid ?? null, timestamp: '2026-12-06T00:00:01Z', message: { role: 'user', content: m.text } })).join('\n'));
  };
  const endTurn = (id: string): void => (writeLog(id), launchOf(id).emit({ kind: 'result', ok: true }));
  const begin = async (opts: Record<string, unknown> = {}) => (await call('POST', '/api/host/conversations', { cwd: work, prompt: '設計を決める', ...opts })).body as Conversation;
  /** 1 ターン終えて待機している会話。 */
  const idle = async (opts: Record<string, unknown> = {}) => {
    const c = await begin(opts);
    endTurn(c.id);
    return c;
  };
  const context = (c: Conversation) => service.contexts.read(c.context as string) as Context;
  /** 引き継ぎが count 回済むまで待つ。記録と次の会話の起動は一続きに走る。 */
  const handedOver = async (c: Conversation, count = 1): Promise<string> => {
    await until(() => context(c).handovers.length >= count);
    return context(c).handovers[count - 1]?.to as string;
  };
  return { until, handedOver, dir, work, launches, renamed, order, service, bus, got, call, op, conv, no, run, ok, launchOf, endTurn, begin, idle, context };
};

const HUMAN = { kind: 'human' } as const;

test('会話が自分で handover を呼ぶと、ターンの終わりに前の会話が止まり、止まり終えてから次の会話が引き継ぎ書で始まる', async () => {
  const s = setup();
  const a = await s.begin({ model: 'opus', permissionMode: 'acceptEdits' });
  await s.op(a.id, 'label', { key: 'x.y', value: 'z' });
  assert.equal((await s.ok(a.id, 'handover', { note: '半分できた。次は試す。' })).handover, 'accepted');
  // ターンの途中では止めない。
  await tick();
  assert.equal(s.launches.length, 1);
  assert.equal(s.conv(a.id).reason, '引き継ぎの途中です');
  s.endTurn(a.id);
  await s.handedOver(a);
  const [h] = s.context(a).handovers;
  assert.ok(h);
  assert.deepEqual([h.from, h.note, h.startedBy], [a.id, '半分できた。次は試す。', { kind: 'agent', id: a.id }]);
  assert.deepEqual(s.order, [`launch ${a.id}`, `exit ${a.id}`, `launch ${h.to}`]);
  const next = s.conv(h.to);
  assert.deepEqual([next.context, next.cwd, next.title, next.labels, next.state], [a.context, s.work, a.title, { 'x.y': 'z' }, 'working']);
  assert.deepEqual(next.origin, { conversation: a.id, at: s.launchOf(a.id).sent[0]?.uuid, kind: 'handover' });
  assert.deepEqual([s.launchOf(h.to).opts.model, s.launchOf(h.to).opts.permissionMode, s.launchOf(h.to).opts.resume], ['opus', 'acceptEdits', false]);
  assert.equal(s.conv(a.id).state, 'stopped');
  assert.deepEqual(s.context(a).conversations, [h.to]);
  assert.deepEqual(
    s.context(a).members.map((m) => [m.conversation, m.replaces, m.replacedBy, m.leftAt === undefined]),
    [[a.id, undefined, h.to, false], [h.to, a.id, undefined, true]],
  );
  s.service.close();
});

test('最初の発言は、引き継ぎ書・目的・自分の担当・決めたこと・ほかの会話・前の会話の読み方を載せる', async () => {
  const s = setup();
  const a = await s.idle();
  const ctx = a.context as string;
  const b = await s.ok(a.id, 'start', { prompt: 'レビューして', role: 'レビュー' });
  s.service.contexts.setTasks(ctx, [{ title: '作る', state: 'in_progress', assignee: a.id }, { title: '見る', assignee: b.conversation }]);
  s.service.contexts.addLink(ctx, { url: 'https://example.com/pr/1', title: 'PR 1', addedBy: HUMAN, owner: a.id });
  s.service.contexts.addDoc(ctx, { title: '設計の案', body: 'b', addedBy: HUMAN });
  for (let i = 1; i <= 32; i++) s.service.contexts.addNote(ctx, { kind: 'decision', text: `決定${i}。`, by: HUMAN });
  const r = await s.op(a.id, 'handover', { note: '次は試す。' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const h = r.body as Handover;
  const said = s.launchOf(h.to).sent[0]?.text ?? '';
  assert.ok(said.startsWith('「設計を決める」の続きです。'), said);
  for (const part of ['引き継ぎ書:\n次は試す。', 'コンテキスト: 設計を決める', '進行中、担当 あなた', `担当 「レビューして」（conversation: ${b.conversation}）`, 'PR 1 https://example.com/pr/1、担当 あなた', '- 設計の案', '役割 レビュー', `conversation に ${a.id} を渡す`]) assert.ok(said.includes(part), `${part}\n${said}`);
  // 決めたことは新しいほうを残す。
  assert.ok(said.includes('決定32。') && said.includes('決定3。') && !said.includes('決定2。'), said);
  assert.equal(said.split(`（conversation: ${a.id}）`).length, 2, '前の会話は、会話の列に並べず 1 回だけ書く');
  s.service.close();
});

test('タスクと外の参照の担当、始めた送り手を次の会話に付け替え、差分を流す', async () => {
  const s = setup();
  const root = await s.idle();
  const ctx = root.context as string;
  const a = (await s.ok(root.id, 'start', { prompt: '実装', role: '実装' })).conversation as string;
  s.endTurn(a);
  const child = (await s.ok(a, 'start', { prompt: '子' })).conversation as string;
  const mine = await s.ok(a, 'set-tasks', { tasks: [{ title: '途中', state: 'in_progress', assignee: a }, { title: '済み', state: 'completed', assignee: a }, { title: '空き' }] });
  const pr = await s.ok(root.id, 'link', { url: 'https://example.com/pr/2', title: '元の PR' });
  const own = await s.ok(a, 'link', { url: 'https://example.com/pr/3', title: '自分の PR' });
  s.got.length = 0;
  const h = (await s.op(a, 'handover', { note: 'n' })).body as Handover;
  const c = s.context(root);
  assert.deepEqual(c.tasks.map((t) => t.assignee), [h.to, h.to, undefined]);
  assert.deepEqual(c.refs.map((r) => [r.id, r.owner]), [[pr.id, root.id], [own.id, h.to]]);
  // 役割と始めた送り手を写し、前の会話が始めた会話は次の会話が始めたことにする。
  const member = (id: string) => c.members.find((m) => m.conversation === id);
  assert.deepEqual([member(h.to)?.role, member(h.to)?.startedBy, member(child)?.startedBy], ['実装', { kind: 'agent', id: root.id }, { kind: 'agent', id: h.to }]);
  // 担当の代わりに進める判定が、次の会話でも、前の会話が始めた会話でも続く。
  await s.ok(h.to, 'set-tasks', { tasks: [{ title: '元の PR の仕事', state: 'in_progress', ref: pr.id }] });
  await s.ok(child, 'set-tasks', { tasks: [{ title: '子の仕事', state: 'in_progress', ref: own.id }] });
  const patch = s.got.flatMap((m) => (m.kind === 'delta' && m.resource === `context/${ctx}` ? [m.patch as { handovers?: { append: Handover[] }; tasks?: { upsert: { id: string }[] } }] : [])).find((p) => p.handovers);
  assert.deepEqual(patch?.handovers?.append, [h]);
  assert.deepEqual(patch?.tasks?.upsert.map((t) => t.id), mine.slice(0, 2).map((t: { id: string }) => t.id));
  s.service.close();
});

test('人間が始めると、前の会話に引き継ぎ書を書かせてから渡す', async () => {
  const s = setup();
  const a = await s.idle();
  s.got.length = 0;
  const done = s.op(a.id, 'handover');
  await s.until(() => s.no(a.id, 'handover') === '引き継ぎの途中です');
  assert.match(s.launchOf(a.id).sent.at(-1)?.text ?? '', /"context handover"/);
  assert.equal(s.no(a.id, 'handover'), '引き継ぎの途中です');
  assert.equal((await s.op(a.id, 'handover')).status, 409);
  await s.ok(a.id, 'handover', { note: '書いた' });
  s.endTurn(a.id);
  const h = (await done).body as Handover;
  assert.deepEqual([h.from, h.note, h.startedBy], [a.id, '書いた', HUMAN]);
  // 終わった知らせを出させないよう、待機には戻さない。
  const states = s.got.flatMap((m) => (m.kind === 'delta' && m.resource === 'conversations' ? (m.patch as { upsert: Conversation[] }).upsert.filter((c) => c.id === a.id).map((c) => c.state) : []));
  assert.ok(states.includes('working') && !states.includes('idle'), states.join());
  assert.equal(states.at(-1), 'stopped');
  s.service.close();
});

test('引き継ぎ書が書かれないままターンが終わる、期限が過ぎる、プロセスが落ちるときは、引き継ぎ書なしで渡す', async () => {
  for (const how of ['turn', 'timeout', 'crash'] as const) {
    const s = setup(how === 'timeout' ? { noteMs: 20 } : {});
    const a = await s.idle();
    const done = s.op(a.id, 'handover');
    // 期限の場合は、頼んだ直後に切り替わりうるので待たない。
    if (how !== 'timeout') await s.until(() => s.no(a.id, 'handover') === '引き継ぎの途中です');
    if (how === 'turn') s.endTurn(a.id);
    if (how === 'crash') s.launchOf(a.id).emit({ kind: 'exit', error: '落ちた' });
    const h = (await done).body as Handover;
    assert.equal(h.note, undefined, how);
    const sent = s.launchOf(h.to).sent;
    assert.match(sent[0]?.text ?? '', /引き継ぎ書はありません/, how);
    assert.equal(sent.length, 1, '引き継ぎ書を頼んだ発言は、次の会話へ移さない');
    s.service.close();
  }
});

test('断る理由: 作業中、確認待ち、見るだけの会話、引き継ぎ済みを can で配り、引き継ぎ済みの会話は送信と再開も断る', async () => {
  const s = setup();
  const a = await s.begin();
  assert.match(s.no(a.id, 'handover') ?? '', /作業中です/);
  s.launchOf(a.id).emit({ kind: 'ask', pending: { id: 't', kind: 'permission', tool: 'Bash', input: {} } });
  assert.match(s.no(a.id, 'handover') ?? '', /確認への答えを待っています/);
  assert.equal((await s.op(a.id, 'handover', { note: 'n' })).status, 409);
  s.launchOf(a.id).emit({ kind: 'askEnd', id: 't' });
  s.endTurn(a.id);
  assert.equal(s.no(a.id, 'handover'), undefined);

  const seen = await s.idle();
  assert.equal((await s.op(seen.id, 'release', { to: 'external' })).status, 200);
  assert.ok(s.no(seen.id, 'handover'));
  assert.equal((await s.op(seen.id, 'handover', { note: 'n' })).status, 409);

  const h = (await s.op(a.id, 'handover', { note: 'n' })).body as Handover;
  const launched = s.launches.length;
  for (const op of ['send', 'resume', 'command', 'compact', 'clear', 'rewind', 'release', 'switchAccount', 'handover'] as const) assert.match(s.no(a.id, op) ?? '', /^引き継ぎ済みです。続きは次の会話「設計を決める」/, op);
  assert.equal(s.no(a.id, 'fork'), undefined);
  for (const [op, body] of [['send', { clientId: 'k', text: 'x' }], ['resume'], ['release', { to: 'external' }], ['clear'], ['handover', { note: 'n' }]] as const) {
    const r = await s.op(a.id, op, body);
    assert.equal(r.status, 409, op);
    assert.match((r.body as { error: string }).error, /引き継ぎ済み/, op);
  }
  assert.equal(((await s.op(a.id, 'account', { account: 'default' })).body as { ok: boolean }).ok, false);
  assert.match((await s.run(a.id, 'handover', { note: 'n' })).text, /引き継ぎ済み/);
  assert.equal((await s.run(h.to, 'handover', {})).error, true);
  assert.equal(s.launches.length, launched);
  s.service.close();
});

test('引き継ぎの途中に届いた発言は次の会話へ移し、最初の発言の後に流す。前の会話への clear は移さない', async () => {
  const s = setup();
  const a = await s.begin();
  s.launchOf(a.id).emit({ kind: 'ask', pending: { id: 't', kind: 'permission', tool: 'Bash', input: {} } });
  await s.op(a.id, 'clear');
  await s.op(a.id, 'send', { clientId: 'k0', text: '確認の間に' });
  await s.ok(a.id, 'handover', { note: 'n' });
  await s.op(a.id, 'send', { clientId: 'k1', text: '途中に' });
  s.launchOf(a.id).emit({ kind: 'askEnd', id: 't' });
  s.endTurn(a.id);
  const to = await s.handedOver(a);
  assert.equal(s.launchOf(a.id).sent.length, 1);
  assert.deepEqual(s.launchOf(to).sent.slice(1).map((m) => m.text), ['確認の間に', '途中に']);
  assert.match(s.launchOf(to).sent[0]?.text ?? '', /続きです/);
  s.service.close();
});

test('片付けていない届かなかった送信は、届かなかったまま次の会話へ移り、送り直せる。片付けたものと前の会話への clear は移さない', async () => {
  const s = setup();
  const a = await s.idle();
  await s.op(a.id, 'send', { clientId: 'k1', text: '読んで', attachments: [{ name: 'a.txt', mediaType: 'text/plain', data: 'eA==' }] });
  await s.op(a.id, 'send', { clientId: 'k2', text: '消したもの' });
  await s.op(a.id, 'send', { clientId: 'k3', text: '/clear' });
  s.launchOf(a.id).emit({ kind: 'exit', error: '落ちた' });
  await s.until(() => s.conv(a.id).undelivered?.length === 3);
  await s.op(a.id, 'cancel-delivery', { clientId: 'k2' });
  const { to } = (await s.op(a.id, 'handover', { note: 'n' })).body as Handover;
  assert.deepEqual(s.conv(to).undelivered, [{ clientId: 'k1', reason: '落ちた' }]);
  assert.deepEqual(s.conv(a.id).undelivered?.map((u) => u.clientId), ['k3']);
  // 送り直すかは人間が決めるので、引き継ぎでは流さない。
  assert.equal(s.launchOf(to).sent.length, 1);
  await s.service.prepareResource(`deliveries/${to}`);
  const lost = (s.bus.snapshot(`deliveries/${to}`)?.value as Delivery[]).filter((d) => d.failed);
  assert.deepEqual(lost.map((d) => d.failed), [{ text: '読んで', sender: HUMAN, files: ['a.txt'] }]);
  // 送り直しは、新しい送信を送ってから前のものを消す。
  await s.op(to, 'send', { clientId: 'k4', text: '読んで' });
  assert.equal((await s.op(to, 'cancel-delivery', { clientId: 'k1' })).status, 200);
  assert.equal(s.launchOf(to).sent.at(-1)?.text, '読んで');
  assert.equal(s.conv(to).undelivered, undefined);
  s.service.close();
});

test('引き継ぎ済みの会話への tell と担当は次の会話へ回り、show と history から前と次の会話をたどれる', async () => {
  const s = setup();
  const a = await s.idle();
  const b = (await s.ok(a.id, 'start', { prompt: 'p' })).conversation as string;
  const first = (await s.op(a.id, 'handover', { note: '1' })).body as Handover;
  s.endTurn(first.to);
  const second = (await s.op(first.to, 'handover', { note: '2' })).body as Handover;
  const told = await s.ok(b, 'tell', { conversation: a.id, text: '終わった' });
  assert.equal(told.conversation, second.to);
  assert.match(told.notice, /引き継ぎ済み/);
  assert.match(s.launchOf(second.to).sent.at(-1)?.text ?? '', /終わった$/);
  assert.equal((await s.ok(b, 'set-tasks', { tasks: [{ title: 't', assignee: a.id }] }))[0].assignee, second.to);
  const shown = await s.ok(second.to, 'show');
  assert.deepEqual(shown.conversations.map((c: Record<string, unknown>) => [c.id, c.replaces, c.replacedBy]), [[a.id, undefined, first.to], [b, undefined, undefined], [first.to, a.id, second.to], [second.to, first.to, undefined]]);
  const read = await s.ok(second.to, 'history', { conversation: first.to });
  assert.deepEqual([read.replaces, read.replacedBy], [a.id, second.to]);
  const older = await s.ok(second.to, 'history', { conversation: read.replaces });
  assert.equal(older.messages[0].text, '設計を決める');
  s.service.close();
});

test('次の会話を立てる前に失敗したら、前の会話を起こし直し、付け替えも記録も残さない', async () => {
  const s = setup();
  const a = await s.begin();
  const [task] = await s.ok(a.id, 'set-tasks', { tasks: [{ title: 't', assignee: a.id }] });
  // 取引の途中（記録の書き込み）で失敗させる。
  const db = new DatabaseSync(join(s.dir, 'data', 'conversations.db'));
  db.exec("CREATE TRIGGER broken BEFORE INSERT ON context_handovers BEGIN SELECT RAISE(ABORT, '書けない'); END");
  await s.ok(a.id, 'handover', { note: 'n' });
  await s.op(a.id, 'send', { clientId: 'k', text: '途中に' });
  s.endTurn(a.id);
  // 起こし直した会話に、理由と待たせていた発言が流れるまで。
  await s.until(() => s.order.length === 3 && s.launchOf(a.id).sent.length === 2);
  const c = s.context(a);
  assert.deepEqual([c.handovers, c.members.length, c.tasks.find((t) => t.id === task.id)?.assignee], [[], 1, a.id]);
  assert.deepEqual(s.order, [`launch ${a.id}`, `exit ${a.id}`, `launch ${a.id}`]);
  // 仕事を続けられるよう理由を伝え、待たせていた発言も流す。
  assert.deepEqual(s.launchOf(a.id).sent.map((m) => m.text).sort(), ['[durun-os] 引き継げませんでした（書けない）。この会話で仕事を続けてください。', '途中に']);
  assert.equal(s.no(a.id, 'send'), undefined);

  // 人間が始めたときは理由を返し、起こして待機に戻す。
  s.endTurn(a.id);
  const r = await s.op(a.id, 'handover', { note: 'n' }).catch((e: Error) => e);
  assert.match(String((r as Error).message), /書けない/);
  assert.equal(s.conv(a.id).state, 'idle');
  db.close();
  s.service.close();
});

test('作業フォルダが無ければ、前の会話を止めずに断る', async () => {
  const s = setup();
  const a = await s.idle();
  rmSync(s.work, { recursive: true });
  const r = await s.op(a.id, 'handover', { note: 'n' });
  assert.equal(r.status, 409);
  assert.equal(s.conv(a.id).state, 'idle');
  assert.deepEqual(s.order, [`launch ${a.id}`]);
  s.service.close();
});

test('次の会話の起動に失敗しても、最初の発言と移した発言は列に残り、再開で順に流れる', async () => {
  let fail = false;
  const s = setup({ failLaunch: () => fail });
  const a = await s.begin();
  await s.ok(a.id, 'handover', { note: 'n' });
  await s.op(a.id, 'send', { clientId: 'k', text: '途中に' });
  fail = true;
  s.endTurn(a.id);
  const to = await s.handedOver(a);
  assert.deepEqual([s.conv(to).state, s.conv(to).reason], ['failed', '起動の失敗']);
  fail = false;
  assert.equal((await s.op(to, 'resume')).status, 200);
  assert.deepEqual(s.launchOf(to).sent.map((m) => m.text.slice(0, 9)), ['「設計を決める」の', '途中に']);
  // 起動した直後に落ちたときも、送り直せる。
  s.got.length = 0;
  s.launchOf(to).emit({ kind: 'exit', error: '落ちた' });
  // 届かなかった発言は、会話ログを読んだ後で列に戻る。
  await s.until(() => s.got.some((m) => m.kind === 'delta' && JSON.stringify(m.patch).includes('"held"')));
  await s.op(to, 'resume');
  assert.equal(s.launchOf(to).sent.length, 2);
  s.service.close();
});

test('サーバーを起こし直しても引き継ぎの記録とつながりが残り、前の会話は起こさない', async () => {
  const first = setup();
  const a = await first.begin();
  await first.op(a.id, 'send', { clientId: 'c', text: '/compact' });
  first.launchOf(a.id).emit({ kind: 'accepted', uuid: first.launchOf(a.id).sent[1]?.uuid as string });
  // /compact の送信は会話ログに同じ uuid で載らず、accepted のまま残る。
  first.launchOf(a.id).sent.pop();
  await first.ok(a.id, 'handover', { note: 'n' });
  first.endTurn(a.id);
  await first.handedOver(a);
  const [h] = first.context(a).handovers as [Handover];
  first.service.close();

  const second = setup({ dir: first.dir });
  await second.service.reconciled;
  assert.deepEqual(second.context(a).handovers, [h]);
  assert.deepEqual(second.conv(h.to).origin?.kind, 'handover');
  assert.match(second.no(a.id, 'send') ?? '', /引き継ぎ済み/);
  // 会話ログに載る前に落ちた最初の発言は、次の会話へ流し直す。
  assert.deepEqual(second.launches.map((l) => [l.opts.conversation, l.sent.length]), [[h.to, 1]]);
  second.service.close();
});

test('次の会話は前の会話の題名のままで、利用者が付けた題名だけを映す', async () => {
  const s = setup();
  const a = await s.idle();
  const h = (await s.op(a.id, 'handover', { note: 'n' })).body as Handover;
  s.endTurn(h.to);
  await tick();
  assert.equal(s.conv(h.to).title, '設計を決める');
  s.renamed.set(s.conv(h.to).claudeSessionId, '付けた名前');
  await s.op(h.to, 'send', { clientId: 'k', text: 'x' });
  s.endTurn(h.to);
  await s.until(() => s.conv(h.to).title === '付けた名前');
  assert.equal(s.conv(h.to).title, '付けた名前');
  s.service.close();
});

test('起こし直した後の引き継ぎも、次の会話にモデルと権限の指定を写す', async () => {
  const s = setup();
  const a = await s.idle({ model: 'opus', permissionMode: 'plan' });
  s.service.close();
  const again = setup({ dir: s.dir });
  await again.service.reconciled;
  assert.deepEqual(again.service.control.launchOf(a.id), { model: 'opus', permissionMode: 'plan', account: 'default' });
  assert.equal((await again.op(a.id, 'handover', { note: '続き' })).status, 200);
  const to = await again.handedOver(a);
  assert.deepEqual([again.launchOf(to).opts.model, again.launchOf(to).opts.permissionMode], ['opus', 'plan']);
  again.service.close();
});

test('引き継ぎの列が無い前からの表にも、列を足して読む', () => {
  const db = new DatabaseSync(':memory:');
  createConversationStore(db);
  db.exec('CREATE TABLE context_members (conversation TEXT PRIMARY KEY, context TEXT NOT NULL, role TEXT, started_by TEXT NOT NULL, joined_at INTEGER NOT NULL)');
  db.prepare('INSERT INTO context_members VALUES (?, ?, ?, ?, ?)').run('a', 'k', null, '{"kind":"human"}', 1);
  assert.deepEqual(createContextStore(db).members('k'), [{ context: 'k', conversation: 'a', startedBy: HUMAN, joinedAt: 1 }]);
});

/** 覚えているものと違う身元が届き、次の発言が止まっている待機中の会話。 */
const mismatched = async (s: ReturnType<typeof setup>) => {
  const a = await s.idle();
  const l = s.launchOf(a.id);
  l.emit({ kind: 'identity', email: 'a@x.com', organization: 'o1' });
  l.emit({ kind: 'identity', email: 'b@x.com', organization: 'o2' });
  await s.op(a.id, 'send', { clientId: 'held', text: '見せない' });
  return a;
};

test('アカウントの身元が違う間は、引き継ぎ・分岐・会話を足すことを断り、止めた発言を流さない。確かめると引き継げる', async () => {
  const s = setup();
  const a = await mismatched(s);
  const refusal = /^アカウントの身元が覚えているものと違います。確かめると/;
  for (const op of ['handover', 'fork'] as const) assert.match(s.no(a.id, op) ?? '', refusal, op);
  for (const [op, body] of [['handover', { note: 'n' }], ['fork'], ['rewind', { to: 'x', files: false, as: 'fork' }]] as const) {
    const r = await s.op(a.id, op, body);
    assert.equal(r.status, 409, op);
    assert.match((r.body as { error: string }).error, refusal, op);
  }
  for (const [command, args] of [['handover', { note: 'n' }], ['start', { prompt: 'p' }]] as const) {
    const r = await s.run(a.id, command, args);
    assert.deepEqual([r.error, refusal.test(r.text)], [true, true], r.text);
  }
  assert.equal(s.launches.length, 1);
  assert.equal(((await s.op(a.id, 'account', { account: 'default', confirm: true })).body as { ok: boolean }).ok, true);
  assert.equal(s.launchOf(a.id).sent.at(-1)?.text, '見せない');
  s.endTurn(a.id);
  assert.equal((await s.op(a.id, 'handover', { note: 'n' })).status, 200);
  s.service.close();
});

test('引き継ぎの途中に違う身元が届いたら、次の会話へ切り替えずに断る', async () => {
  const s = setup();
  const a = await s.idle();
  s.launchOf(a.id).emit({ kind: 'identity', email: 'a@x.com' });
  const done = s.op(a.id, 'handover');
  await s.until(() => s.no(a.id, 'handover') === '引き継ぎの途中です');
  s.launchOf(a.id).emit({ kind: 'identity', email: 'b@x.com' });
  s.endTurn(a.id);
  assert.match(((await done).body as { error: string }).error, /身元/);
  assert.deepEqual([s.launches.length, s.context(a).handovers.length], [1, 0]);
  s.service.close();
});

test('アカウントの身元が違うまま起こし直しても止めておき、覚えている身元でログインし直すと流す', async () => {
  const first = setup();
  const a = await mismatched(first);
  first.service.close();
  const s = setup({ dir: first.dir });
  await s.service.reconciled;
  assert.equal(s.launches.length, 0);
  assert.equal(s.conv(a.id).reason, 'アカウントの身元が覚えているものと違います');
  assert.equal((await s.op(a.id, 'resume')).status, 200);
  const l = s.launchOf(a.id);
  l.emit({ kind: 'identity', email: 'a@x.com' });
  assert.equal(l.sent.length, 0, '組織を聞けていないうちは、同じ身元とみなさない');
  l.emit({ kind: 'identity', email: 'a@x.com', organization: 'o1' });
  assert.deepEqual(l.sent.map((m) => m.text), ['見せない']);
  s.service.close();
});
