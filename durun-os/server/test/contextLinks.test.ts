import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Context, ContextPatch } from '@durun-os/sdk/contexts';
import { createBus } from '../src/bus.ts';
import { type Caller, createRegistry } from '../src/commands.ts';
import { contextCommands } from '../src/contextCommands.ts';
import { createContexts, docFilesIn, memoryDocFiles } from '../src/contexts.ts';
import { createContextStore } from '../src/contextStore.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import type { BusMessage } from '../src/protocol.ts';

const URL_1 = 'https://github.com/o/r/pull/1';
const agent = (id: string) => ({ kind: 'agent' as const, id });
const c1: Caller = { sessionId: 's1', conversation: 'c1' };
const c3: Caller = { sessionId: 's3', conversation: 'c3' };

const open = (file = ':memory:') => {
  const db = new DatabaseSync(file);
  createConversationStore(db);
  const bus = createBus({ epoch: 'e' });
  const got: BusMessage[] = [];
  bus.connect((m) => void got.push(m));
  const contexts = createContexts({ store: createContextStore(db), bus, docs: file === ':memory:' ? memoryDocFiles() : docFilesIn(join(file, '..', 'contexts')) });
  return { db, bus, got, contexts };
};

/** c1 と c3 が同じコンテキスト a、c2 は別のコンテキスト b。 */
const setup = () => {
  const s = open();
  const a = s.contexts.attach('c1', { name: '仕事 A', startedBy: { kind: 'human' } });
  s.contexts.attach('c3', { name: '-', startedBy: { kind: 'human' }, into: a });
  const b = s.contexts.attach('c2', { name: '仕事 B', startedBy: { kind: 'human' } });
  const registry = createRegistry(contextCommands({ contexts: s.contexts, open: async () => ({ text: 'ok' }), titleOf: () => undefined, conversationOf: () => undefined, dirKey: (d) => d, history: async () => undefined }));
  const run = async (caller: Caller, command: string, args: Record<string, unknown> = {}) => {
    const r = await registry.run(caller, command, args);
    return { error: r.isError === true, text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join('') };
  };
  const write = async (caller: Caller, command: string, args: Record<string, unknown>) => {
    const r = await run(caller, command, args);
    assert.equal(r.error, false, r.text);
    return JSON.parse(r.text);
  };
  const refuse = async (caller: Caller, command: string, args: Record<string, unknown>, reason: RegExp) => {
    const state = () => JSON.stringify([s.contexts.read(a), s.contexts.read(b)]);
    const before = state();
    const r = await run(caller, command, args);
    assert.equal(r.error, true, r.text);
    assert.match(r.text, reason);
    assert.equal(state(), before, '断ったときは何も書かない');
  };
  return { ...s, a, b, run, write, refuse };
};

test('担当の列が無い表を開くと列を足し、今ある資料を残したまま担当を書ける', () => {
  const db = new DatabaseSync(':memory:');
  createConversationStore(db);
  db.exec('CREATE TABLE context_refs (id TEXT PRIMARY KEY, context TEXT NOT NULL, kind TEXT NOT NULL, intent TEXT NOT NULL, title TEXT NOT NULL, added_by TEXT NOT NULL, added_at INTEGER NOT NULL)');
  db.prepare('INSERT INTO context_refs VALUES (?, ?, ?, ?, ?, ?, ?)').run('r1', 'k', 'doc', '{"action":"view","type":"doc","target":"r1","context":"k"}', '前からある資料', '{"kind":"human"}', 1);
  const store = createContextStore(db);
  assert.deepEqual(store.refs('k').map((r) => [r.kind, r.title, r.owner]), [['doc', '前からある資料', undefined]]);
  store.addRef({ context: 'k', id: 'r2', kind: 'link', intent: { action: 'view', type: 'browser', target: URL_1, context: 'k' }, title: 'PR', owner: 'c1', addedBy: { kind: 'human' }, addedAt: 2 });
  assert.deepEqual(createContextStore(db).refs('k').map((r) => [r.id, r.kind, r.owner]), [['r1', 'doc', undefined], ['r2', 'link', 'c1']]);
});

test('外の参照はアプリ「ブラウザ」で開く Intent を持ち、差分を流し、担当ごと起こし直しても残る', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ctx-link-')), 'conversations.db');
  const first = open(file);
  const id = first.contexts.attach('c1', { name: 'n', startedBy: { kind: 'human' } });
  const ref = first.contexts.addLink(id, { url: ` ${URL_1} `, title: ' PR 1 ', addedBy: { kind: 'human' } });
  assert.deepEqual(ref.intent, { action: 'view', type: 'browser', target: URL_1, context: id });
  assert.deepEqual([ref.kind, ref.title, ref.owner], ['link', 'PR 1', undefined]);
  first.contexts.claimRef(id, ref.id, 'c1');
  const patches = first.got.flatMap((m) => (m.kind === 'delta' && m.resource === `context/${id}` ? [m.patch as ContextPatch] : []));
  assert.deepEqual(patches.at(-1)?.refs?.upsert.map((r) => r.owner), ['c1']);
  first.db.close();

  const second = open(file);
  assert.deepEqual((second.bus.snapshot(`context/${id}`)?.value as Context).refs, [{ ...ref, owner: 'c1' }]);
  assert.equal(second.contexts.doc(id, ref.id), undefined, '外の参照に本文は無い');
  second.db.close();
});

test('担当は空のときだけ取れ、ほかの会話は外せない。人間は外せる', () => {
  const s = setup();
  const ref = s.contexts.addLink(s.a, { url: URL_1, title: 't', addedBy: { kind: 'human' } });
  assert.equal(s.contexts.claimRef(s.a, ref.id, 'c1').owner, 'c1');
  assert.equal(s.contexts.claimRef(s.a, ref.id, 'c1').owner, 'c1');
  assert.throws(() => s.contexts.claimRef(s.a, ref.id, 'c3'), /会話 c1 が担当/);
  assert.throws(() => s.contexts.claimRef(s.a, ref.id, 'c2'), /このコンテキストにいません/);
  assert.throws(() => s.contexts.releaseRef(s.a, ref.id, 'c3'), /担当は外せません/);
  assert.throws(() => s.contexts.releaseRef(s.b, ref.id), /外の参照 .* はありません/);
  assert.equal(s.contexts.releaseRef(s.a, ref.id, 'c1').owner, undefined);
  assert.equal(s.contexts.claimRef(s.a, ref.id, 'c3').owner, 'c3');
  assert.equal(s.contexts.releaseRef(s.a, ref.id).owner, undefined);
  const doc = s.contexts.addDoc(s.a, { title: 'd', body: 'b', addedBy: { kind: 'human' } });
  assert.throws(() => s.contexts.claimRef(s.a, doc.id, 'c1'), /外の参照 .* はありません/);
});

test('link は参照を足して担当を取り、同じ URL は 2 行にしない', async () => {
  const s = setup();
  const first = await s.write(c1, 'context link', { url: URL_1, title: 'PR 1', claim: false });
  assert.deepEqual(first, { id: first.id, title: 'PR 1', url: URL_1, added: true });
  const taken = await s.write(c3, 'context link', { url: URL_1, title: '別の題名' });
  assert.deepEqual(taken, { id: first.id, title: 'PR 1', url: URL_1, owner: 'c3', added: false });
  assert.deepEqual(await s.write(c3, 'context link', { url: URL_1 }), taken);
  assert.deepEqual(await s.write(c1, 'context link', { url: URL_1, claim: 'false' }), taken);
  await s.refuse(c1, 'context link', { url: URL_1 }, /会話 c3 が担当しています/);
  assert.equal((await s.write(c1, 'context link', { url: 'https://x.test/2', title: '2' })).owner, 'c1');
  assert.deepEqual(s.contexts.read(s.a)?.refs.map((r) => [r.kind, r.addedBy.id, r.owner]), [['link', 'c1', 'c3'], ['link', 'c1', 'c1']]);
  assert.equal((await s.write({ sessionId: 's2', conversation: 'c2' }, 'context link', { url: URL_1, title: 'B の PR' })).added, true, '担当はコンテキストごと');
});

test('link は形の違う引数と、自分の会話のコンテキストでない書き込みを断る', async () => {
  const s = setup();
  await s.refuse(c1, 'context link', {}, /url を渡して/);
  await s.refuse(c1, 'context link', { url: URL_1 }, /title を渡して/);
  for (const url of ['github.com/o/r', 'file:///c:/x', 'javascript:alert(1)']) await s.refuse(c1, 'context link', { url, title: 't' }, /http か https/);
  await s.refuse(c1, 'context link', { url: URL_1, title: 1 }, /title は文字列/);
  await s.refuse(c1, 'context link', { url: URL_1, title: 't', claim: 'no' }, /claim は/);
  await s.refuse(c1, 'context link', { url: URL_1, title: 't', context: s.b }, /自分の会話のコンテキストだけ/);
  await s.refuse({ sessionId: 'x' }, 'context link', { url: URL_1, title: 't' }, /durun-os が起動した会話/);
});

test('show は外の参照を資料と分けて返し、help に link が出る', async () => {
  const s = setup();
  s.contexts.addDoc(s.a, { title: '資料 1', body: 'b', addedBy: { kind: 'human' } });
  const ref = await s.write(c1, 'context link', { url: URL_1, title: 'PR 1' });
  const shown = JSON.parse((await s.run(c3, 'context show')).text);
  assert.deepEqual(shown.docs.map((d: { title: string }) => d.title), ['資料 1']);
  assert.deepEqual(shown.links, [{ id: ref.id, title: 'PR 1', url: URL_1, owner: 'c1' }]);
  const help = (await s.run(c1, 'context help')).text;
  for (const word of ['context link', 'url:', 'claim:']) assert.ok(help.includes(word), word);
});

test('担当でない会話は、その参照のタスクを進行中にできない。担当が始めた会話は進められる', async () => {
  const s = setup();
  s.contexts.attach('child', { name: '-', startedBy: agent('c1'), into: s.a });
  s.contexts.attach('grandchild', { name: '-', startedBy: agent('child'), into: s.a });
  const ref = await s.write(c1, 'context link', { url: URL_1, title: 'PR 1' });
  const [task] = await s.write(c3, 'context set-tasks', { tasks: [{ title: '直す', ref: ref.id }] });
  const start = { tasks: [{ id: task.id, state: 'in_progress' }] };
  await s.refuse(c3, 'context set-tasks', start, /会話 c1 が担当しています.*context tell/);
  await s.refuse(c3, 'context set-tasks', { tasks: [{ title: '別', ref: ref.id, state: 'in_progress' }] }, /会話 c1 が担当/);
  const [other] = await s.write(c3, 'context set-tasks', { tasks: [{ title: '参照なし', state: 'in_progress' }] });
  await s.refuse(c3, 'context set-tasks', { tasks: [{ id: other.id, ref: ref.id }] }, /会話 c1 が担当/);
  await s.write(c3, 'context set-tasks', { tasks: [{ id: task.id, state: 'completed' }] });
  for (const conversation of ['c1', 'child', 'grandchild']) await s.write({ sessionId: conversation, conversation }, 'context set-tasks', { tasks: [{ id: task.id, state: 'pending' }, { id: task.id, state: 'in_progress' }] });
  await s.write(c3, 'context set-tasks', { tasks: [{ id: task.id, title: '直す（続き）', state: 'in_progress' }] });
  s.contexts.releaseRef(s.a, ref.id);
  await s.write(c3, 'context set-tasks', { tasks: [{ id: task.id, state: 'pending' }, { id: task.id, state: 'in_progress' }] });
});
