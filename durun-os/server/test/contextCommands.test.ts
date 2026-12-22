import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Intent } from '@durun-os/sdk';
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
  const registry = createRegistry(contextCommands({ contexts, open: async (intent, by) => (opened.push({ intent, by }), reply), titleOf: (id) => titles[id] }));
  const a = contexts.attach('c1', { name: '仕事 A', startedBy: { kind: 'human' } });
  const b = contexts.attach('c2', { name: '仕事 B', startedBy: { kind: 'human' } });
  const run = async (caller: Caller, command: string, args: Record<string, unknown> = {}) => {
    const r = await registry.run(caller, command, args);
    return { error: r.isError === true, text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join('') };
  };
  return { contexts, opened, run, a, b };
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
