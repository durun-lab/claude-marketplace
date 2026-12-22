import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import type { Command, Conversation, Delivery, HistoryPage } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { bodyLimitOf, createConversations } from '../src/conversationsHttp.ts';

type Launch = { opts: LaunchOptions; sent: OutgoingMessage[]; models: (string | undefined)[]; emit: (e: DriverEvent) => void };

const setup = (dir = mkdtempSync(join(tmpdir(), 'composer-'))) => {
  const launches: Launch[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      const l: Launch = { opts, sent: [], models: [], emit: on };
      launches.push(l);
      return { send: (m) => void l.sent.push(m), interrupt: async () => undefined, setModel: async (model) => {
        if (model === 'bad') throw new Error('知らないモデルです');
        l.models.push(model);
      }, answer: () => true, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
    },
    fork: async () => 'forked',
  };
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: join(dir, 'claude') }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const service = createConversations({ dataDir: join(dir, 'data'), bus, driver, platform, titleOf: async () => undefined, observed: { sessions: async () => [], records: () => [] } });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body)) ?? { status: 404 };
  const post = (id: string, op: string, body: unknown = {}) => call('POST', `/api/host/conversations/${id}/${op}`, body);
  const start = async (opts: object = {}, cwd = dir): Promise<Conversation> => (await call('POST', '/api/host/conversations', { cwd, ...opts })).body as Conversation;
  const get = async (id: string): Promise<Conversation> => ((await call('GET', '/api/host/conversations')).body as Conversation[]).find((c) => c.id === id) as Conversation;
  return { dir, bus, launches, service, call, post, start, get };
};

const commandsOf = async (s: ReturnType<typeof setup>, id: string): Promise<string[]> => ((await s.post(id, 'commands')).body as Command[]).map((c) => c.name);

test('コマンドの一覧は起動のついでに覚え、同じ作業フォルダの会話とサーバーの起こし直しの後でも、起動せずに返す', async () => {
  const s = setup();
  const a = await s.start();
  assert.deepEqual(await commandsOf(s, a.id), []);
  assert.equal(s.launches.length, 0);
  await s.post(a.id, 'resume');
  s.launches[0].emit({ kind: 'commands', commands: [{ name: 'compact', description: '' }] });
  s.launches[0].emit({ kind: 'commands', commands: [{ name: 'compact', description: '' }, { name: 'review', description: '' }] });
  assert.deepEqual(await commandsOf(s, a.id), ['compact', 'review']);
  const b = await s.start();
  assert.deepEqual(await commandsOf(s, b.id), ['compact', 'review']);
  const elsewhere = await s.start({}, mkdtempSync(join(tmpdir(), 'composer-other-')));
  assert.deepEqual(await commandsOf(s, elsewhere.id), []);
  s.service.close();

  const again = setup(s.dir);
  assert.deepEqual(await commandsOf(again, a.id), ['compact', 'review']);
  assert.equal(again.launches.length, 0);
  assert.equal((await again.post('nope', 'commands')).status, 404);
  again.service.close();
});

test('モデルの切り替え: 止まっていれば起動せずに次の起動で使い、動いていればその場で替える', async () => {
  const s = setup();
  const c = await s.start({ model: 'opus', permissionMode: 'plan' });
  assert.deepEqual((await s.get(c.id)).model, { picked: 'opus' });
  assert.equal((await s.post(c.id, 'set-model', { model: ' sonnet ' })).status, 200);
  assert.equal(s.launches.length, 0);
  await s.post(c.id, 'resume');
  assert.equal(s.launches[0].opts.model, 'sonnet');
  assert.equal(s.launches[0].opts.permissionMode, 'plan');

  s.launches[0].emit({ kind: 'init', claudeSessionId: c.claudeSessionId, model: 'claude-sonnet-x' });
  assert.deepEqual((await s.get(c.id)).model, { picked: 'sonnet', used: 'claude-sonnet-x' });
  // 空文字は Claude Code の既定。前のターンのモデル名は、替えた後のものとして残さない。
  await s.post(c.id, 'set-model', { model: '' });
  assert.deepEqual(s.launches[0].models, [undefined]);
  assert.equal((await s.get(c.id)).model, undefined);
  s.service.close();
});

test('モデルの切り替え: 断られたら理由を返して前の指定を残し、置いた会話では断る', async () => {
  const s = setup();
  const c = await s.start({ model: 'opus' });
  await s.post(c.id, 'resume');
  const bad = await s.post(c.id, 'set-model', { model: 'bad' });
  assert.equal(bad.status, 409);
  assert.match((bad.body as { error: string }).error, /知らないモデルです/);
  assert.deepEqual((await s.get(c.id)).model, { picked: 'opus' });
  assert.equal((await s.post(c.id, 'set-model', {})).status, 400);
  await s.post(c.id, 'archive');
  assert.equal((await s.post(c.id, 'set-model', { model: 'sonnet' })).status, 409);
  s.service.close();
});

const PNG = { name: 'a.png', mediaType: 'image/png', data: 'AA==' };
const deliveriesOf = async (s: ReturnType<typeof setup>, id: string): Promise<Delivery[]> => {
  await s.service.prepareResource(`deliveries/${id}`);
  return s.bus.snapshot(`deliveries/${id}`)?.value as Delivery[];
};

test('添付: 待たせている間も中身を保ち、サーバーを起こし直してから流す。取り消すと捨てる', async () => {
  const s = setup();
  const c = await s.start();
  await s.post(c.id, 'resume');
  s.launches[0].emit({ kind: 'ask', pending: { id: 't1', kind: 'permission', tool: 'Bash', input: {} } });
  assert.equal((await s.post(c.id, 'send', { clientId: 'k1', text: '', attachments: [PNG] })).status, 200);
  await s.post(c.id, 'send', { clientId: 'k2', text: '見て', attachments: [PNG] });
  await s.post(c.id, 'edit-delivery', { clientId: 'k2', text: '直した' });
  const [first, second] = await deliveriesOf(s, c.id);
  assert.deepEqual(first.unsent?.files, [{ name: 'a.png', mediaType: 'image/png' }]);
  assert.equal(second.state, 'held');
  await s.post(c.id, 'cancel-delivery', { clientId: 'k1' });
  assert.equal(s.launches[0].sent.length, 0);
  s.service.close();

  const again = setup(s.dir);
  await again.service.reconciled;
  assert.deepEqual(again.launches[0].sent.map(({ text, attachments }) => ({ text, attachments })), [{ text: '直した', attachments: [PNG] }]);
  again.service.close();
});

test('添付: 開いている履歴には添付の印つきで載り、本文を直しても印は残る', async () => {
  const s = setup();
  const c = await s.start();
  await s.service.prepareResource(`conversation/${c.id}`);
  await s.post(c.id, 'resume');
  s.launches[0].emit({ kind: 'ask', pending: { id: 't1', kind: 'permission', tool: 'Bash', input: {} } });
  await s.post(c.id, 'send', { clientId: 'k1', text: '見て', attachments: [PNG] });
  await s.post(c.id, 'edit-delivery', { clientId: 'k1', text: '直した' });
  const page = s.bus.snapshot(`conversation/${c.id}`)?.value as HistoryPage;
  assert.deepEqual(page.items.at(-1)?.parts, [{ type: 'attachment', mediaType: 'image/png' }, { type: 'text', text: '直した' }]);
  s.service.close();
});

test('添付: 読めない種類、形の違うもの、本文も添付も無い送信は断る', async () => {
  const s = setup();
  const c = await s.start();
  const bad = await s.post(c.id, 'send', { clientId: 'k1', text: 'あ', attachments: [{ ...PNG, name: 'a.zip', mediaType: 'application/zip' }] });
  assert.equal(bad.status, 400);
  assert.match((bad.body as { error: string }).error, /a\.zip は添付できません/);
  assert.equal((await s.post(c.id, 'send', { clientId: 'k1', text: 'あ', attachments: [null] })).status, 400);
  assert.equal((await s.post(c.id, 'send', { clientId: 'k1', text: ' ' })).status, 400);
  assert.equal(s.launches.length, 0);
  assert.ok((bodyLimitOf(`/api/host/conversations/${c.id}/send`) ?? 0) > 20 * 1024 * 1024);
  assert.equal(bodyLimitOf(`/api/host/conversations/${c.id}/label`), undefined);
  s.service.close();
});
