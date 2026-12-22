import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ContextPatch } from '@durun-os/sdk/contexts';
import { createBus } from '../src/bus.ts';
import { createContexts, memoryDocFiles } from '../src/contexts.ts';
import { handleContexts } from '../src/contextsHttp.ts';
import { createContextStore } from '../src/contextStore.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import type { BusMessage } from '../src/protocol.ts';

const open = (db = new DatabaseSync(':memory:')) => {
  createConversationStore(db);
  const bus = createBus({ epoch: 'e' });
  const got: BusMessage[] = [];
  bus.connect((m) => void got.push(m));
  let at = 0;
  const contexts = createContexts({ store: createContextStore(db), bus, docs: memoryDocFiles(), now: () => ++at });
  return { db, got, contexts };
};

const setup = () => {
  const s = open();
  const id = s.contexts.attach('c1', { name: '仕事', startedBy: { kind: 'human' } });
  const add = (title: string) => s.contexts.addDoc(id, { title, body: title, addedBy: { kind: 'human' } }).id;
  const titles = () => s.contexts.read(id)?.refs.map((r) => r.title);
  const patches = () => s.got.flatMap((m) => (m.kind === 'delta' && m.resource === `context/${id}` ? [m.patch as ContextPatch] : []));
  return { ...s, id, add, titles, patches };
};

test('上へと下へは出ている隣と入れ替え、後から足した資料は後ろに付く', () => {
  const s = setup();
  const [, b, c] = [s.add('a'), s.add('b'), s.add('c')];
  s.contexts.updateDoc(s.id, c, { move: 'up' });
  assert.deepEqual(s.titles(), ['a', 'c', 'b']);
  s.contexts.updateDoc(s.id, c, { hidden: true });
  s.contexts.updateDoc(s.id, b, { move: 'up' });
  assert.deepEqual(s.titles(), ['b', 'c', 'a']);
  s.add('d');
  assert.deepEqual(s.titles(), ['b', 'c', 'a', 'd']);
  assert.deepEqual(open(s.db).contexts.read(s.id)?.refs.map((r) => [r.title, r.hidden === true]), [['b', false], ['c', true], ['a', false], ['d', false]]);
});

test('変わった行だけを差分に流し、端の移動と同じ値は何も流さない', () => {
  const s = setup();
  const [a, b] = [s.add('a'), s.add('b')];
  const count = s.got.length;
  s.contexts.updateDoc(s.id, a, { move: 'up' });
  s.contexts.updateDoc(s.id, b, { move: 'down' });
  s.contexts.updateDoc(s.id, a, { title: 'a', hidden: false });
  assert.equal(s.got.length, count);
  s.contexts.updateDoc(s.id, a, { title: '直した' });
  assert.deepEqual(s.patches().at(-1)?.refs?.upsert.map((r) => r.title), ['直した']);
  s.contexts.updateDoc(s.id, a, { hidden: true });
  s.contexts.updateDoc(s.id, a, { hidden: false });
  assert.equal(s.patches().at(-1)?.refs?.upsert[0]?.hidden, undefined);
});

test('外の参照と、ほかのコンテキストの資料は整理できない', () => {
  const s = setup();
  const link = s.contexts.addLink(s.id, { url: 'https://example.com/', title: 'l', addedBy: { kind: 'human' } });
  const doc = s.add('a');
  const other = s.contexts.attach('c2', { name: '別', startedBy: { kind: 'human' } });
  assert.throws(() => s.contexts.updateDoc(s.id, link.id, { hidden: true }));
  assert.throws(() => s.contexts.updateDoc(other, doc, { title: 't' }));
});

test('HTTP の口は資料を整理し、断る理由を 400 で返す', async () => {
  const s = setup();
  const doc = s.add('a');
  const post = async (body: unknown) => handleContexts(s.contexts, 'POST', `/api/host/contexts/${s.id}/docs/${doc}/update`, async () => body);
  assert.equal((await post({ title: '直した' }))?.status, 200);
  assert.equal((await post({ title: '' }))?.status, 400);
  assert.equal((await post({ move: 'left' }))?.status, 400);
  assert.equal((await post({}))?.status, 400);
  assert.deepEqual(s.titles(), ['直した']);
});

test('隠すと順の列が無い表は、列を足して開ける', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE context_refs (id TEXT PRIMARY KEY, context TEXT NOT NULL, kind TEXT NOT NULL, intent TEXT NOT NULL, title TEXT NOT NULL, added_by TEXT NOT NULL, added_at INTEGER NOT NULL, owner TEXT)");
  db.exec(`INSERT INTO context_refs VALUES ('r1', 'k', 'doc', '{}', '前からある', '{"kind":"human"}', 1, NULL)`);
  const store = createContextStore((createConversationStore(db), db));
  assert.deepEqual(store.refs('k').map((r) => [r.title, r.hidden, r.position]), [['前からある', undefined, undefined]]);
  store.setOrder('k', ['r1'], 2);
  store.setDoc('k', 'r1', '直した', true, 3);
  assert.deepEqual(store.refs('k').map((r) => [r.title, r.hidden, r.position]), [['直した', true, 0]]);
});
