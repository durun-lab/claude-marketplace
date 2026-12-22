import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Intent } from '@durun-os/sdk';
import type { HistoryPage, Item, PageOptions } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { type Caller, createRegistry } from '../src/commands.ts';
import { contextCommands } from '../src/contextCommands.ts';
import { createContexts, memoryDocFiles } from '../src/contexts.ts';
import { createContextStore } from '../src/contextStore.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import { conversationInPath, mcpUrl } from '../src/mcp.ts';
import type { HostReply } from '../src/protocol.ts';

const setup = (reply: HostReply = { text: 'ok' }) => {
  const db = new DatabaseSync(':memory:');
  createConversationStore(db);
  const contexts = createContexts({ store: createContextStore(db), bus: createBus({ epoch: 'e' }), docs: memoryDocFiles() });
  const opened: { intent: Intent; by: string }[] = [];
  const titles: Record<string, string> = { c1: '一つ目', c2: '二つ目' };
  const pages: Record<string, HistoryPage> = {};
  const read: { id: string; opts: PageOptions }[] = [];
  const registry = createRegistry(contextCommands({ contexts, open: async (intent, by) => (opened.push({ intent, by }), reply), titleOf: (id) => titles[id], history: async (id, opts) => (read.push({ id, opts }), pages[id]) }));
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
  assert.match(r.text, /資料「設計の案」.*葉を開きました/);
  const ref = s.contexts.read(s.a)?.refs[0];
  assert.equal(ref?.title, '設計の案');
  assert.deepEqual(ref?.addedBy, { kind: 'agent', id: 'c1' });
  assert.deepEqual(s.opened, [{ intent: ref?.intent, by: 'c1' }]);
  assert.equal(s.contexts.doc(s.a, ref?.id as string)?.body, '本文');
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

test('MCP の URL に入れた会話の id で呼び手を決める', () => {
  assert.equal(mcpUrl(7340, 'c 1'), 'http://127.0.0.1:7340/mcp/c%201');
  assert.equal(conversationInPath('/mcp/c%201'), 'c 1');
  assert.equal(conversationInPath('/mcp'), '');
  assert.equal(conversationInPath('/mcp/a/b'), undefined);
  assert.equal(conversationInPath('/mcp/'), undefined);
  assert.equal(conversationInPath('/api/host/events'), undefined);
});
