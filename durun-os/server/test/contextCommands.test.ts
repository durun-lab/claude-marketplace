import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Context, Intent } from '@durun-os/sdk';
import type { HistoryPage, Item, PageOptions } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { type Caller, createRegistry } from '../src/commands.ts';
import { contextCommands } from '../src/contextCommands.ts';
import { summarize, summaryText } from '../src/contextSummary.ts';
import { createContexts, memoryDocFiles } from '../src/contexts.ts';
import { createContextStore } from '../src/contextStore.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import { conversationInPath, createMcp, mcpLaunch, mcpUrl } from '../src/mcp.ts';
import { createConversationTokens } from '../src/token.ts';
import type { HostReply } from '../src/protocol.ts';

const setup = (reply: HostReply = { text: '葉 n1 を開きました。' }) => {
  const db = new DatabaseSync(':memory:');
  createConversationStore(db);
  const contexts = createContexts({ store: createContextStore(db), bus: createBus({ epoch: 'e' }), docs: memoryDocFiles() });
  const opened: { intent: Intent; by?: string; behind?: boolean }[] = [];
  const titles: Record<string, string> = { c1: '一つ目', c2: '二つ目' };
  const pages: Record<string, HistoryPage> = {};
  const read: { id: string; opts: PageOptions }[] = [];
  const registry = createRegistry(contextCommands({ contexts, open: async (call) => (opened.push(call), reply), titleOf: (id) => titles[id], conversationOf: () => undefined, dirKey: (d) => d, history: async (id, opts) => (read.push({ id, opts }), pages[id]) }));
  const a = contexts.attach('c1', { name: '仕事 A', startedBy: { kind: 'human' } });
  const b = contexts.attach('c2', { name: '仕事 B', startedBy: { kind: 'human' } });
  const run = async (caller: Caller, command: string, args: Record<string, unknown> = {}) => {
    const r = await registry.run(caller, command, args);
    return { error: r.isError === true, text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join('') };
  };
  return { contexts, opened, run, a, b, pages, read };
};

const c1: Caller = { sessionId: 's1', conversation: 'c1' };

test('open は本文を資料として呼び手のコンテキストに足し、資料の Intent で葉を開かせる', async () => {
  const s = setup();
  const r = await s.run(c1, 'context open', { title: ' 設計の案 ', body: '本文' });
  assert.equal(r.error, false);
  assert.match(r.text, /資料「設計の案」.*葉 n1 を開きました/);
  const ref = s.contexts.read(s.a)?.refs[0];
  assert.equal(ref?.title, '設計の案');
  assert.deepEqual(ref?.addedBy, { kind: 'agent', id: 'c1' });
  assert.deepEqual(s.opened, [{ intent: ref?.intent, by: 'c1', behind: true }]);
  assert.equal(s.contexts.doc(s.a, ref?.id as string)?.body, '本文');
});

test('奥に置いたことは、ホストの答えのまま返す', async () => {
  const s = setup({ text: '葉 n1 を開きました。会話の窓が今のデスクトップに無いので、人間の窓の奥に置きました。' });
  const r = await s.run(c1, 'context open', { title: 't', body: 'b' });
  assert.match(r.text, /コンテキストに足しました。葉 n1 を開きました。.*人間の窓の奥に置きました/);
});

test('葉を開けなくても資料は残り、開き直す場所を返す', async () => {
  const s = setup({ error: 'ネイティブ版が動いていません。' });
  const r = await s.run(c1, 'context open', { title: 't', body: 'b' });
  assert.equal(r.error, false);
  assert.match(r.text, /葉は開けませんでした（ネイティブ版が動いていません。）。アプリ「コンテキスト」の「資料」から開けます/);
  assert.equal(s.contexts.read(s.a)?.refs.length, 1);
});

test('open は durun-os が起動した会話だけが呼べ、題名と本文が要る', async () => {
  const s = setup();
  assert.equal((await s.run({ sessionId: 'x' }, 'context open', { title: 't', body: 'b' })).error, true);
  assert.equal((await s.run(c1, 'context open', { title: '', body: 'b' })).error, true);
  assert.equal((await s.run(c1, 'context open', { title: 't' })).error, true);
  assert.equal(s.opened.length, 0);
  assert.equal(s.contexts.read(s.a)?.refs.length, 0);
});

test('show は自分のコンテキストの要約を返し、ほかのコンテキストも id を渡せば読める', async () => {
  const s = setup();
  await s.run(c1, 'context open', { title: '資料 1', body: 'b' });
  const own = JSON.parse((await s.run(c1, 'context show')).text);
  assert.equal(own.name, '仕事 A');
  assert.deepEqual(own.conversations, [{ id: 'c1', title: '一つ目', you: true }]);
  assert.deepEqual(own.docs.map((d: { title: string }) => d.title), ['資料 1']);
  const other = JSON.parse((await s.run(c1, 'context show', { context: s.b })).text);
  assert.equal(other.name, '仕事 B');
  assert.deepEqual(other.conversations, [{ id: 'c2', title: '二つ目' }]);
  assert.equal((await s.run({ sessionId: 'x' }, 'context show')).error, true);
  assert.equal((await s.run(c1, 'context show', { context: 'nope' })).error, true);
});

test('list はすべてのコンテキストの一覧を返し、コンテキストに属さない呼び手も読める', async () => {
  const s = setup();
  const got = JSON.parse((await s.run({ sessionId: 'x' }, 'context list')).text);
  assert.deepEqual(got, s.contexts.list());
  assert.deepEqual(got.map((c: { id: string }) => c.id).sort(), [s.a, s.b].sort());
});

const item = (seq: number, kind: Item['kind'], parts: Item['parts'], sender?: Item['sender']): Item => ({ id: `i${seq}`, seq, kind, at: 0, parts, ...(sender ? { sender } : {}) });
const say = (t: string): Item['parts'] => [{ type: 'text', text: t }];
const AT = '1970-01-01T00:00:00.000Z';

test('history は本文のある発言だけを返し、続きがあれば before を付ける', async () => {
  const s = setup();
  s.pages.c2 = {
    items: [
      item(4, 'user', say('頼む'), { kind: 'human' }),
      item(5, 'assistant', [{ type: 'thinking', text: '考え' }, { type: 'toolUse', id: 't', name: 'Bash', input: {} }]),
      item(6, 'tool', [{ type: 'toolResult', toolUseId: 't', text: '結果' }]),
      item(7, 'assistant', say('できた')),
      item(8, 'user', say('次も'), { kind: 'agent', id: 'c1' }),
    ],
    hasMore: true,
    rev: 0,
  };
  const r = await s.run(c1, 'context history', { conversation: 'c2' });
  assert.deepEqual(JSON.parse(r.text), {
    conversation: 'c2',
    title: '二つ目',
    messages: [
      { who: 'user', at: AT, text: '頼む' },
      { who: 'assistant', at: AT, text: 'できた' },
      { who: 'user', from: { kind: 'agent', id: 'c1' }, at: AT, text: '次も' },
    ],
    before: 4,
  });
});

test('history は会話を省くと呼び手の会話を読み、limit と before を読み手に渡す', async () => {
  const s = setup();
  s.pages.c1 = { items: [], hasMore: false, rev: 0 };
  assert.equal(JSON.parse((await s.run(c1, 'context history')).text).before, undefined);
  await s.run(c1, 'context history', { limit: '5', before: 0 });
  await s.run(c1, 'context history', { limit: 1000 });
  assert.deepEqual(s.read, [{ id: 'c1', opts: { limit: 30 } }, { id: 'c1', opts: { limit: 5, before: 0 } }, { id: 'c1', opts: { limit: 200 } }]);
});

test('history は知らない会話、コンテキストに属さない会話、整数でない位置を断る', async () => {
  const s = setup();
  s.pages.outside = { items: [], hasMore: false, rev: 0 };
  for (const args of [{ conversation: 'nope' }, { conversation: 'outside' }, { limit: 0 }, { limit: 'x' }, { before: -1 }, { before: 1.5 }]) assert.equal((await s.run(c1, 'context history', args)).error, true, JSON.stringify(args));
  assert.equal((await s.run({ sessionId: 'x' }, 'context history')).error, true);
  assert.equal(s.read.length, 0);
});

test('help に読む命令と引数が出る', async () => {
  const s = setup();
  const help = (await s.run(c1, 'context help')).text;
  for (const word of ['context list', 'context show', 'context history', 'conversation:', 'limit:', 'before:', 'ほかのコンテキストも読める']) assert.ok(help.includes(word), word);
});

const readDoc = async (s: ReturnType<typeof setup>, args: Record<string, unknown>) => JSON.parse((await s.run(c1, 'context read-doc', args)).text);
const addDoc = (s: ReturnType<typeof setup>, context: string, body: string) => s.contexts.addDoc(context, { title: '資料 1', body, addedBy: { kind: 'human' } }).id;

test('read-doc は自分のコンテキストの資料の本文を返し、ほかのコンテキストは context を渡して読む', async () => {
  const s = setup();
  const own = addDoc(s, s.a, '# 本文\n2 行目');
  const other = addDoc(s, s.b, '別の本文');
  assert.deepEqual(await readDoc(s, { doc: own }), { doc: own, title: '資料 1', length: 9, text: '# 本文\n2 行目' });
  assert.equal((await readDoc(s, { doc: other, context: s.b })).text, '別の本文');
  const outside = await s.run({ sessionId: 'x' }, 'context read-doc', { doc: own, context: s.a });
  assert.equal(outside.error, false);
});

test('read-doc は長い本文を分けて返し、offset で続きを読める', async () => {
  const s = setup();
  const body = 'あ'.repeat(25_000);
  const doc = addDoc(s, s.a, body);
  const first = await readDoc(s, { doc });
  assert.deepEqual([first.text.length, first.length, first.offset], [10_000, 25_000, 10_000]);
  const second = await readDoc(s, { doc, offset: first.offset, limit: 100_000 });
  assert.deepEqual([second.text.length, second.offset], [15_000, undefined]);
  assert.equal(first.text + second.text, body);
  assert.equal((await readDoc(s, { doc, limit: 100_000 })).text.length, 20_000);
});

test('read-doc は 2 つの符号単位で表す文字を分けない', async () => {
  const s = setup();
  const doc = addDoc(s, s.a, 'a𠮟b');
  assert.deepEqual([(await readDoc(s, { doc, limit: 2 })).text, (await readDoc(s, { doc, limit: 2 })).offset], ['a', 1]);
  assert.deepEqual([(await readDoc(s, { doc, offset: 1, limit: 1 })).text, (await readDoc(s, { doc, offset: 1, limit: 1 })).offset], ['𠮟', 3]);
});

test('read-doc は知らない id、別のコンテキストの資料、外の参照、範囲の外の位置を断る', async () => {
  const s = setup();
  const own = addDoc(s, s.a, '本文');
  const other = addDoc(s, s.b, '別');
  const link = s.contexts.addLink(s.a, { url: 'https://example.com/1', title: 'PR', addedBy: { kind: 'human' } }).id;
  for (const args of [{}, { doc: 'nope' }, { doc: other }, { doc: link }, { doc: own, context: 'nope' }, { doc: own, offset: 2 }, { doc: own, offset: -1 }, { doc: own, limit: 0 }]) {
    assert.equal((await s.run(c1, 'context read-doc', args)).error, true, JSON.stringify(args));
  }
  assert.equal((await s.run({ sessionId: 'x' }, 'context read-doc', { doc: own })).error, true);
  const help = (await s.run(c1, 'context help')).text;
  for (const word of ['context read-doc', 'doc:', 'offset:', '最大 20000']) assert.ok(help.includes(word), word);
});

test('MCP の URL に入れた会話の id で呼び手を決める', () => {
  assert.equal(mcpUrl(7340, 'c 1'), 'http://127.0.0.1:7340/mcp/c%201');
  assert.equal(conversationInPath('/mcp/c%201'), 'c 1');
  assert.equal(conversationInPath('/mcp'), '');
  assert.equal(conversationInPath('/mcp/a/b'), undefined);
  assert.equal(conversationInPath('/mcp/'), undefined);
  assert.equal(conversationInPath('/api/host/events'), undefined);
});

test('閉じたコンテキストへの open は、資料を足すだけで葉を開かせない', async () => {
  const s = setup();
  s.contexts.setState(s.a, 'closed');
  const r = await s.run(c1, 'context open', { title: 't', body: 'b' });
  assert.equal(r.error, false);
  assert.match(r.text, /閉じているので、葉は開いていません/);
  assert.equal(s.contexts.read(s.a)?.refs.length, 1);
  assert.equal(s.contexts.read(s.a)?.state, 'closed');
  assert.equal(s.opened.length, 0);
  s.contexts.setState(s.a, 'open');
  await s.run(c1, 'context open', { title: 't2', body: 'b' });
  assert.equal(s.opened.length, 1);
});

type Task = { id: string; title: string; state: string; parent?: string; blockedBy?: string[]; ref?: string; assignee?: string };
const c3: Caller = { sessionId: 's3', conversation: 'c3' };

/** c1 と同じコンテキストに c3 を加えた形で始める。 */
const withTasks = () => {
  const s = setup();
  s.contexts.attach('c3', { name: '-', startedBy: { kind: 'human' }, into: s.a });
  const write = async (caller: Caller, command: string, args: Record<string, unknown>): Promise<Task[]> => {
    const r = await s.run(caller, command, args);
    assert.equal(r.error, false, r.text);
    return [JSON.parse(r.text)].flat();
  };
  const refuse = async (caller: Caller, command: string, args: Record<string, unknown>, reason: RegExp) => {
    const before = JSON.stringify([s.contexts.read(s.a)?.tasks, s.contexts.read(s.b)?.tasks]);
    const r = await s.run(caller, command, args);
    assert.equal(r.error, true, r.text);
    assert.match(r.text, reason);
    assert.equal(JSON.stringify([s.contexts.read(s.a)?.tasks, s.contexts.read(s.b)?.tasks]), before, '断ったときは何も書かない');
  };
  return { ...s, write, refuse };
};

test('set-tasks は id の無いタスクを足し、id のあるタスクは渡した項目だけを変える', async () => {
  const s = withTasks();
  const [a, b] = await s.write(c1, 'context set-tasks', { tasks: [{ title: ' 調べる ' }, { title: '作る' }] });
  assert.deepEqual([a?.title, a?.state, b?.title], ['調べる', 'pending', '作る']);
  await s.write(c1, 'context set-tasks', { tasks: [{ id: b?.id, parent: a?.id, blockedBy: [a?.id] }] });
  await s.write(c1, 'context set-tasks', { tasks: [{ id: b?.id, state: 'in_progress' }, { id: a?.id, state: 'completed' }] });
  assert.deepEqual(s.contexts.read(s.a)?.tasks, [
    { id: a?.id, title: '調べる', state: 'completed' },
    { id: b?.id, title: '作る', state: 'in_progress', parent: a?.id, blockedBy: [a?.id] },
  ]);
  assert.deepEqual(s.contexts.read(s.a)?.progress, { completed: 1, total: 2 });
  await s.write(c1, 'context set-tasks', { tasks: [{ id: b?.id, parent: '', blockedBy: [] }] });
  assert.deepEqual(s.contexts.read(s.a)?.tasks[1], { id: b?.id, title: '作る', state: 'in_progress' });
  const shown = JSON.parse((await s.run(c3, 'context show')).text);
  assert.deepEqual(shown.tasks, s.contexts.read(s.a)?.tasks);
  assert.deepEqual(shown.progress, { completed: 1, total: 2 });
});

test('set-tasks は形の違う引数と、指す先の無い書き込みを断る', async () => {
  const s = withTasks();
  const [a, b] = await s.write(c1, 'context set-tasks', { tasks: [{ title: 'a' }, { title: 'b' }] });
  await s.write(c1, 'context set-tasks', { tasks: [{ id: b?.id, parent: a?.id, blockedBy: [a?.id] }] });
  await s.refuse(c1, 'context set-tasks', {}, /tasks にタスクの配列/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{}] }, /title を渡して/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ title: 't', state: 'done' }] }, /state は/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ title: 't', status: 'completed' }] }, /status という項目はありません/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ title: 't', blockedBy: 'x' }] }, /blockedBy は/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ id: 'nope', state: 'completed' }] }, /タスク nope はありません/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ title: '書かれない' }, { title: 't', parent: 'nope' }] }, /タスク nope はありません/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ title: 't', ref: 'nope' }] }, /資料 nope はありません/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ title: 't', assignee: 'c2' }] }, /このコンテキストにいません/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ id: a?.id, parent: b?.id }] }, /親をたどると自分に戻ります/);
  await s.refuse(c1, 'context set-tasks', { tasks: [{ id: a?.id, blockedBy: [b?.id] }] }, /待ち先をたどると自分に戻ります/);
});

test('タスクは自分の会話のコンテキストにだけ書ける', async () => {
  const s = withTasks();
  const [a] = await s.write(c1, 'context set-tasks', { tasks: [{ title: 'a' }] });
  const c2: Caller = { sessionId: 's2', conversation: 'c2' };
  await s.refuse(c2, 'context set-tasks', { tasks: [{ id: a?.id, state: 'completed' }] }, /このコンテキストにタスク/);
  await s.refuse(c2, 'context claim-task', { task: a?.id }, /このコンテキストにタスク/);
  await s.refuse(c2, 'context set-tasks', { context: s.a, tasks: [{ title: 't' }] }, /自分の会話のコンテキストだけ/);
  await s.refuse(c2, 'context claim-task', { context: s.a, task: a?.id }, /自分の会話のコンテキストだけ/);
  await s.refuse({ sessionId: 'x' }, 'context set-tasks', { tasks: [{ title: 't' }] }, /durun-os が起動した会話/);
});

test('claim-task は担当が空のタスクだけを取り、ほかの会話の担当は set-tasks でも変えられない', async () => {
  const s = withTasks();
  const [a] = await s.write(c1, 'context set-tasks', { tasks: [{ title: 'a' }] });
  const [claimed] = await s.write(c1, 'context claim-task', { task: a?.id });
  assert.equal(claimed?.assignee, 'c1');
  assert.equal(claimed?.state, 'pending');
  await s.refuse(c3, 'context claim-task', { task: a?.id }, /会話 c1 が担当しています/);
  await s.refuse(c1, 'context claim-task', { task: a?.id }, /すでにあなたが担当/);
  await s.refuse(c1, 'context claim-task', {}, /task（タスクの id）/);
  await s.refuse(c3, 'context set-tasks', { tasks: [{ id: a?.id, assignee: 'c3' }] }, /担当は変えられません/);
  await s.refuse(c3, 'context set-tasks', { tasks: [{ id: a?.id, assignee: '' }] }, /担当は変えられません/);
  await s.write(c3, 'context set-tasks', { tasks: [{ id: a?.id, state: 'in_progress' }] });
  await s.write(c1, 'context set-tasks', { tasks: [{ id: a?.id, assignee: '' }] });
  const [again] = await s.write(c3, 'context claim-task', { task: a?.id });
  assert.equal(again?.assignee, 'c3');
});

test('note はメモか決めたことを呼び手のコンテキストに書き、show は決めたことを先に並べる', async () => {
  const s = setup();
  const r = await s.run(c1, 'context note', { text: ' 気づき ' });
  assert.equal(r.error, false, r.text);
  await s.run(c1, 'context note', { text: '決めた', kind: 'decision' });
  assert.deepEqual(s.contexts.read(s.a)?.notes.map((n) => [n.kind, n.text, n.by]), [
    ['note', '気づき', { kind: 'agent', id: 'c1' }],
    ['decision', '決めた', { kind: 'agent', id: 'c1' }],
  ]);
  const shown = (await s.run(c1, 'context show')).text;
  const summary = JSON.parse(shown);
  assert.deepEqual([summary.decisions.map((n: { text: string }) => n.text), summary.notes.map((n: { text: string }) => n.text)], [['決めた'], ['気づき']]);
  assert.ok(shown.indexOf('"decisions"') < shown.indexOf('"notes"'));
});

test('note は本文の無い書き込み、知らない種類、ほかのコンテキスト、durun-os の外の呼び手を断る', async () => {
  const s = setup();
  const refuse = async (caller: Caller, args: Record<string, unknown>, reason: RegExp) => {
    const r = await s.run(caller, 'context note', args);
    assert.equal(r.error, true, r.text);
    assert.match(r.text, reason);
  };
  await refuse(c1, {}, /text（本文）/);
  await refuse(c1, { text: '  ' }, /text（本文）/);
  await refuse(c1, { text: 't', kind: 'todo' }, /kind は note・decision/);
  await refuse(c1, { text: 't', context: s.b }, /自分の会話のコンテキストだけ/);
  await refuse({ sessionId: 'x' }, { text: 't' }, /durun-os が起動した会話/);
  assert.deepEqual([s.contexts.read(s.a)?.notes, s.contexts.read(s.b)?.notes], [[], []]);
  assert.match((await s.run(c1, 'context help')).text, /context note/);
});

test('決めたことを書かせる指示は、durun-os が起動した会話の initialize にだけ載る', async () => {
  const mcp = createMcp(() => []);
  const instructions = async (caller: Caller): Promise<string> => {
    let out = '';
    const res = { writeHead: () => res, end: (body: string) => void (out = body) };
    await mcp(res as never, { id: 1, method: 'initialize' }, caller);
    return JSON.parse(out).result.instructions;
  };
  assert.match(await instructions(c1), /durun-os context note/);
  assert.doesNotMatch(await instructions({ sessionId: 'x' }), /context note/);
});

test('持つセッションには、起動のたびに替わる会話ごとのトークンを MCP のヘッダーで渡し、前の分とほかの会話の分は通さない', () => {
  const tokens = createConversationTokens();
  const launch = mcpLaunch(7340, tokens);
  const headersOf = (id: string): Record<string, string> => {
    const server = launch(id).mcpServers['durun-os'];
    assert.ok(server?.type === 'http' && server.headers);
    assert.equal(server.url, mcpUrl(7340, id));
    return server.headers;
  };
  const first = headersOf('a');
  assert.equal(tokens.accepts('a', first), true);
  assert.equal(tokens.accepts('b', first), false, 'まだ起動していない会話');
  const b = headersOf('b');
  assert.deepEqual([tokens.accepts('a', b), tokens.accepts('b', b)], [false, true]);
  const second = headersOf('a');
  assert.deepEqual([tokens.accepts('a', first), tokens.accepts('a', second)], [false, true]);
});

test('rename は自分のコンテキストの名前と目的を変え、渡した項目だけを書く', async () => {
  const s = setup();
  const r = await s.run(c1, 'context rename', { name: '  認可の\n 見直し  ', goal: ' 穴を塞ぐ\r\n手順も残す ' });
  assert.deepEqual(JSON.parse(r.text), { id: s.a, name: '認可の 見直し', goal: '穴を塞ぐ\n手順も残す' });
  await s.run(c1, 'context rename', { goal: '' });
  assert.equal(s.contexts.read(s.a)?.name, '認可の 見直し');
  assert.equal(s.contexts.read(s.a)?.goal, '');
  assert.equal(s.contexts.read(s.b)?.name, '仕事 B');
});

test('rename は空の名前、長すぎる値、ほかのコンテキストを断り、何も書かない', async () => {
  const s = setup();
  const refused: Record<string, unknown>[] = [{}, { name: '  ' }, { name: 1 }, { goal: 1 }, { name: 'あ'.repeat(101) }, { goal: 'あ'.repeat(1001) }, { name: '新しい名前', context: s.b }, { name: '新しい名前', goal: 'あ'.repeat(1001) }];
  for (const args of refused) assert.equal((await s.run(c1, 'context rename', args)).error, true, JSON.stringify(args).slice(0, 40));
  assert.equal((await s.run({ sessionId: 'x' }, 'context rename', { name: 'n' })).error, true);
  assert.equal(s.contexts.read(s.a)?.name, '仕事 A');
  assert.equal(s.contexts.read(s.a)?.goal, '');
  assert.equal((await s.run(c1, 'context rename', { name: 'あ'.repeat(100), goal: 'あ'.repeat(1000) })).error, false);
});

test('rename-doc は自分のコンテキストの資料の題名だけを変え、隠すと消すは持たない', async () => {
  const s = setup();
  await s.run(c1, 'context open', { title: '下書き', body: 'b' });
  const id = s.contexts.read(s.a)?.refs[0]?.id as string;
  const r = await s.run(c1, 'context rename-doc', { doc: id, title: ' 設計の\n案 ' });
  assert.deepEqual(JSON.parse(r.text), { doc: id, title: '設計の 案' });
  for (const args of [{ doc: id }, { doc: id, title: ' ' }, { doc: id, title: 'あ'.repeat(101) }, { doc: 'none', title: 't' }, { title: 't' }]) assert.equal((await s.run(c1, 'context rename-doc', args)).error, true);
  assert.equal((await s.run({ sessionId: 'x', conversation: 'c2' }, 'context rename-doc', { doc: id, title: 't' })).error, true);
  assert.equal(s.contexts.read(s.a)?.refs[0]?.title, '設計の 案');
});

test('隠した資料は show の docs に出ず、id を指せば read-doc で読める', async () => {
  const s = setup();
  await s.run(c1, 'context open', { title: '古い案', body: '本文' });
  const id = s.contexts.read(s.a)?.refs[0]?.id as string;
  s.contexts.updateDoc(s.a, id, { hidden: true });
  assert.deepEqual(JSON.parse((await s.run(c1, 'context show')).text).docs, []);
  assert.equal(JSON.parse((await s.run(c1, 'context read-doc', { doc: id })).text).text, '本文');
  assert.doesNotMatch(summaryText(summarize(s.contexts.read(s.a) as Context, { titleOf: () => undefined, conversationOf: () => undefined, dirKey: (d) => d }, 'c1')), /古い案/);
});
