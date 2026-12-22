import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import type { Driver, DriverEvent, OutgoingMessage } from '@durun-os/claude-link/driver';
import type { ReviewRequest } from '@durun-os/sdk/reviews';
import type { Conversation, Delivery } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { EMPTY_TREE, parseRange } from '../src/changeRange.ts';
import { createChanges } from '../src/changes.ts';
import { handleChanges } from '../src/changesHttp.ts';
import { createRegistry } from '../src/commands.ts';
import { createContexts, memoryDocFiles } from '../src/contexts.ts';
import { createContextStore } from '../src/contextStore.ts';
import { createConversations } from '../src/conversationsHttp.ts';
import { createConversationStore } from '../src/conversationStore.ts';
import type { BusMessage } from '../src/protocol.ts';
import { reviewCommands } from '../src/reviewCommands.ts';
import { createReviews, NoReview, NotDelivered } from '../src/reviews.ts';
import { createWatch } from './watch.ts';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-reviews-'));
  dirs.push(dir);
  return dir;
};

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' }).trim();

/** main に 1 つ、feature に 2 つコミットし、作業ツリーも変えたリポジトリ。 */
const repo = (dir = temp()) => {
  git(dir, 'init', '-q', '-b', 'main');
  const commit = (file: string, body: string): string => {
    writeFileSync(join(dir, file), body);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', file);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const base = commit('a.txt', 'one\n');
  git(dir, 'checkout', '-q', '-b', 'feature');
  const first = commit('b.txt', 'b\n');
  const second = commit('a.txt', 'one\ntwo\n');
  writeFileSync(join(dir, 'dirty.txt'), 'x\n');
  return { dir, base, first, second };
};

test('範囲: from と to のどちらのコミットも含み、作業ツリーの変更は含めない。行番号は to のファイルのもの', async () => {
  const r = repo();
  const changes = createChanges({ cwdOf: () => r.dir });
  const range = await changes.range('c', 'HEAD~1', 'HEAD');
  assert.equal(range, `${r.base}..${r.second}`);
  writeFileSync(join(r.dir, 'a.txt'), 'zero\none\ntwo\n');
  const set = await changes.list('c', range);
  assert.deepEqual(set?.files.map((f) => [f.path, f.status]), [['a.txt', 'modified'], ['b.txt', 'added']]);
  assert.equal(set?.baseLabel, `${r.base.slice(0, 7)}..${r.second.slice(0, 7)}（2 コミット）`);
  const diff = await changes.file('c', range, 'a.txt');
  assert.deepEqual(diff?.hunks[0]?.lines.at(-1), { kind: 'add', text: 'two', new: 2 });
  assert.equal(await changes.range('c', 'feature', 'feature'), `${r.first}..${r.second}`);
});

test('範囲: 最初のコミットから頼むと、空の木と比べる', async () => {
  const r = repo();
  const changes = createChanges({ cwdOf: () => r.dir });
  const range = await changes.range('c', 'main', r.first);
  assert.equal(range, `${EMPTY_TREE}..${r.first}`);
  const set = await changes.list('c', range);
  assert.deepEqual(set?.files.map((f) => f.path), ['a.txt', 'b.txt']);
  assert.match(set?.baseLabel ?? '', /^最初のコミット\.\..*（2 コミット）$/);
});

test('範囲: オプションと読まれる値、コミット 1 つにならない書き方、無いコミット、逆の順を断る', async () => {
  const r = repo();
  const marker = join(r.dir, 'written.txt');
  const calls: string[][] = [];
  const real = createChanges({ cwdOf: () => r.dir });
  const spy = createChanges({ cwdOf: () => r.dir, git: async (cwd, args) => (calls.push(args), git(cwd, ...args)) });
  for (const bad of [`--output=${marker}`, '-h', 'main..feature', 'HEAD:a.txt', 'HEAD ../x', 'a\nb', 'x'.repeat(201)]) await assert.rejects(spy.range('c', bad, 'HEAD'), /from には、コミットの id か/);
  await assert.rejects(spy.range('c', 'HEAD', '--all'), /to には/);
  assert.ok(!calls.flat().some((a) => a.startsWith('--output') || a === '--all' || a.includes('a.txt')));
  await assert.rejects(real.range('c', 'nope', 'HEAD'), /from のコミットが見つかりません: nope/);
  await assert.rejects(real.range('c', 'HEAD', 'main'), /より古いコミット/);
  await assert.rejects(createChanges({ cwdOf: () => temp() }).range('c', 'HEAD', 'HEAD'), /git のリポジトリではありません/);
});

test('HTTP: 範囲は、省かないコミットの id 2 つだけを受ける', async () => {
  const r = repo();
  const changes = createChanges({ cwdOf: () => r.dir });
  const get = async (base: string) => (await handleChanges(changes, 'GET', new URL(`http://x/api/host/changes/c?${new URLSearchParams({ base })}`)))?.status;
  assert.equal(await get(`${r.base}..${r.second}`), 200);
  for (const bad of ['main..feature', `${r.base}..`, `--output=x..${r.second}`, `${r.base.slice(0, 8)}..${r.second}`, `${r.base}..${r.second} `]) assert.equal(await get(bad), 400);
  assert.equal(parseRange(`${r.base}...${r.second}`), undefined);
});

/** 会話 c1 と c2 があり、送った発言を覚える権威。db を渡すと起こし直しになる。 */
const authority = (db = new DatabaseSync(':memory:')) => {
  createConversationStore(db);
  const bus = createBus({ epoch: 'e' });
  const patches: unknown[] = [];
  bus.connect((m: BusMessage) => void (m.kind === 'delta' && m.resource === 'reviews' && patches.push(m.patch)));
  const contexts = createContexts({ store: createContextStore(db), bus, docs: memoryDocFiles() });
  for (const c of ['c1', 'c2']) contexts.attach(c, { name: c, startedBy: { kind: 'human' } });
  const sent: { to: string; text: string }[] = [];
  const next: { delivery: Delivery } = { delivery: { clientId: 'x', state: 'queued' } };
  let n = 0;
  const reviews = createReviews({ db, bus, contexts, send: (to, m) => (sent.push({ to, text: m.text }), next.delivery), now: () => 5, newId: () => `r${++n}` });
  return { db, bus, contexts, reviews, sent, next, patches };
};

test('頼みは会話ごとに 1 つ。頼み直すと替わり、起こし直しても残る', () => {
  const s = authority();
  s.reviews.request('c1', { summary: '一つ目', base: 'branch' });
  assert.equal(s.reviews.request('c1', { summary: '二つ目', base: 'head' }).replaced, true);
  s.reviews.request('c2', { summary: '別', base: 'head' });
  const rows = s.reviews.list();
  assert.deepEqual(rows.map((r) => [r.id, r.conversation, r.summary, r.base]), [['r2', 'c1', '二つ目', 'head'], ['r3', 'c2', '別', 'head']]);
  assert.deepEqual(s.patches[1], { upsert: [rows[0]], remove: ['r1'] });
  assert.deepEqual(authority(s.db).reviews.list(), rows);
});

test('答えると会話へ届いて消える。届かなければ残る。終えた頼みには答えられない', () => {
  const s = authority();
  const { request } = s.reviews.request('c1', { summary: 's', base: 'head' });
  s.next.delivery = { clientId: 'x', state: 'failed', reason: '上限です' };
  assert.throws(() => s.reviews.answer(request.id, { clientId: 'x', text: 't' }), (e) => e instanceof NotDelivered && e.message === '上限です');
  assert.equal(s.reviews.list().length, 1);
  s.next.delivery = { clientId: 'y', state: 'queued' };
  s.reviews.answer(request.id, { clientId: 'y', text: '指摘はありません。' });
  assert.deepEqual(s.sent.at(-1), { to: 'c1', text: '指摘はありません。' });
  assert.deepEqual(s.reviews.list(), []);
  assert.deepEqual(s.patches.at(-1), { upsert: [], remove: [request.id] });
  assert.throws(() => s.reviews.answer(request.id, { clientId: 'z', text: 't' }), NoReview);
});

test('引き継ぐと次の会話の頼みになり、破棄すると消える', () => {
  const s = authority();
  s.reviews.request('c1', { summary: 's', base: 'head' });
  s.contexts.handOver({ from: 'c1', to: 'c3', startedBy: { kind: 'human' } }, () => undefined);
  assert.deepEqual(s.reviews.list().map((r) => r.conversation), ['c3']);
  s.contexts.forget('c1', () => undefined);
  assert.equal(s.reviews.list().length, 1);
  s.contexts.forget('c3', () => undefined);
  assert.deepEqual(s.reviews.list(), []);
});

/** 偽の driver で、会話と命令と HTTP をつなげる。 */
const service = async () => {
  const dir = temp();
  const work = join(dir, 'work');
  mkdirSync(work);
  const r = repo(work);
  const launches: { sent: OutgoingMessage[]; emit: (e: DriverEvent) => void }[] = [];
  const { changed, until } = createWatch();
  const driver: Driver = {
    launch: (_o, on) => {
      const l = { sent: [] as OutgoingMessage[], emit: on };
      launches.push(l);
      return { send: (m) => void (l.sent.push(m), changed()), interrupt: async () => undefined, setModel: async () => undefined, answer: () => true, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
    },
    fork: async () => 'forked',
  };
  const bus = createBus({ epoch: 'e' });
  const s = createConversations({ dataDir: ':memory:', bus, driver, platform: { os: 'linux', env: { CLAUDE_CONFIG_DIR: join(dir, 'claude') }, home: dir }, titleOf: async () => undefined, observed: { sessions: async () => [], records: () => [] } });
  const call = async (method: string, path: string, body?: unknown) => (await s.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404, body: undefined };
  const c = (await call('POST', '/api/host/conversations', { cwd: work })).body as Conversation;
  const registry = createRegistry(reviewCommands({ reviews: s.reviews, changes: s.changes }));
  const run = async (verb: string, args: Record<string, unknown> = {}, conversation: string | undefined = c.id) => {
    const res = await registry.run({ sessionId: 's', ...(conversation ? { conversation } : {}) }, `review ${verb}`, args);
    return { error: res.isError === true, text: res.content.map((x) => (x.type === 'text' ? x.text : '')).join('') };
  };
  const open = () => bus.snapshot('reviews')?.value as ReviewRequest[];
  return { ...r, c, s, driver, call, run, open, launches, until };
};

test('命令で頼むと資源に載り、答えが会話へ届いて頼みが消える', async () => {
  const t = await service();
  const asked = await t.run('request', { summary: '並びを直した', from: 'HEAD' });
  assert.equal(asked.error, false);
  const got = JSON.parse(asked.text) as Record<string, unknown>;
  assert.deepEqual([got.files, got.additions, got.deletions], [1, 1, 0]);
  assert.match(String(got.note), /この会話への発言として届きます/);
  const [r] = t.open();
  assert.deepEqual([r?.conversation, r?.context, r?.summary, r?.base], [t.c.id, t.c.context, '並びを直した', `${t.first}..${t.second}`]);
  const path = `/api/host/reviews/${r?.id}/answer`;
  assert.equal((await t.call('POST', path, { text: 'x' })).status, 400);
  assert.equal((await t.call('POST', '/api/host/reviews/none/answer', { clientId: 'a', text: 'x' })).status, 404);
  assert.equal((await t.call('POST', path, { clientId: 'a', text: '指摘はありません。' })).status, 200);
  assert.deepEqual(t.open(), []);
  await t.until(() => t.launches.some((l) => l.sent.length > 0));
  assert.deepEqual(t.launches.flatMap((l) => l.sent.map((m) => m.text)), ['指摘はありません。']);
  assert.equal((await t.call('POST', path, { clientId: 'b', text: 'x' })).status, 404);
  t.s.close();
});

test('会話が受けられないときは理由を返し、頼みを残す', async () => {
  const t = await service();
  await t.run('request', { summary: 's' });
  assert.equal(t.open()[0]?.base, 'branch');
  await t.call('POST', `/api/host/conversations/${t.c.id}/archive`);
  const res = await t.call('POST', `/api/host/reviews/${t.open()[0]?.id}/answer`, { clientId: 'a', text: 'x' });
  assert.equal(res.status, 409);
  assert.equal(t.open().length, 1);
  t.s.close();
});

test('compare で頼むと、分岐点から比較先までが頼んだ時点のコミットで固定される', async () => {
  const t = await service();
  git(t.dir, 'checkout', '-q', 'main');
  git(t.dir, 'commit', '-q', '--allow-empty', '-m', 'main が先に進む');
  git(t.dir, 'checkout', '-q', 'feature');
  const asked = await t.run('request', { summary: 's', compare: 'main...feature' });
  assert.equal(asked.error, false, asked.text);
  assert.equal(t.open()[0]?.base, `${t.base}..${t.second}`);
  git(t.dir, 'commit', '-q', '--allow-empty', '-m', '頼んだ後の作業');
  assert.equal(t.open()[0]?.base, `${t.base}..${t.second}`);
  t.s.close();
});

test('compare が断る場合: 書き方、ほかの指定との併用、オプションの形、無いコミット、共通のコミットが無い、変更が無い', async () => {
  const t = await service();
  const refused = async (args: Record<string, unknown>, why: RegExp) => {
    const r = await t.run('request', { summary: 's', ...args });
    assert.equal(r.error, true, JSON.stringify(args));
    assert.match(r.text, why);
  };
  git(t.dir, 'checkout', '-q', '--orphan', 'alone');
  git(t.dir, 'commit', '-q', '--allow-empty', '-m', 'alone');
  git(t.dir, 'checkout', '-q', '-f', 'feature');
  await refused({ compare: 'main' }, /比較元\.\.\.比較先/);
  await refused({ compare: 'main..feature' }, /比較元\.\.\.比較先/);
  await refused({ compare: 3 }, /compare は文字列/);
  await refused({ compare: 'main...HEAD', base: 'head' }, /一緒に渡せません/);
  await refused({ compare: 'main...HEAD', from: 'HEAD' }, /一緒に渡せません/);
  await refused({ compare: 'main...HEAD', to: 'HEAD' }, /一緒に渡せません/);
  await refused({ compare: '--output=x...HEAD' }, /比較元 には/);
  await refused({ compare: 'main...--all' }, /比較先 には/);
  await refused({ compare: 'none...HEAD' }, /比較元 のコミットが見つかりません/);
  await refused({ compare: 'alone...HEAD' }, /共通のコミットがありません/);
  await refused({ compare: 'HEAD...main' }, /変更がない/);
  assert.deepEqual(t.open(), []);
  t.s.close();
});

test('claude を起こせない会話への答えは理由を返し、頼みを残して、届かなかった送信に数えない', async () => {
  const t = await service();
  await t.run('request', { summary: 's' });
  t.driver.launch = () => {
    throw new Error('起動の失敗');
  };
  const res = await t.call('POST', `/api/host/reviews/${t.open()[0]?.id}/answer`, { clientId: 'a', text: 'x' });
  assert.deepEqual(res, { status: 409, body: { error: '起動の失敗' } });
  assert.equal(t.open().length, 1);
  assert.equal(t.s.conversationOf(t.c.id)?.undelivered, undefined);
  t.s.close();
});

test('命令が断る場合: 会話でない呼び手、summary、範囲の渡し方、変更なし、取り消すものが無い', async () => {
  const t = await service();
  const refused = async (args: Record<string, unknown>, why: RegExp) => {
    const r = await t.run('request', args);
    assert.equal(r.error, true, JSON.stringify(args));
    assert.match(r.text, why);
  };
  const outside = await createRegistry(reviewCommands({ reviews: t.s.reviews, changes: t.s.changes })).run({ sessionId: 'x' }, 'review request', { summary: 's' });
  assert.equal(outside.isError, true);
  await refused({}, /summary/);
  await refused({ summary: 'x'.repeat(1001) }, /1000 文字まで/);
  await refused({ summary: 's', base: 'main' }, /head か branch/);
  await refused({ summary: 's', base: 'head', from: 'HEAD' }, /一緒に渡せません/);
  await refused({ summary: 's', to: 'HEAD' }, /from も渡して/);
  await refused({ summary: 's', from: 3 }, /from は文字列/);
  await refused({ summary: 's', from: '--output=x' }, /from には/);
  rmSync(join(t.dir, 'dirty.txt'));
  await refused({ summary: 's', base: 'head' }, /変更がない/);
  assert.deepEqual(t.open(), []);
  assert.equal((await t.run('cancel')).error, true);
  await t.run('request', { summary: 's' });
  assert.equal((await t.run('cancel')).error, false);
  assert.deepEqual(t.open(), []);
  t.s.close();
});
