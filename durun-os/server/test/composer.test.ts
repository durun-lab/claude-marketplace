import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent, LaunchOptions, OutgoingMessage } from '@durun-os/claude-link/driver';
import type { PlatformEnv } from '@durun-os/claude-link/platform';
import type { Command, Conversation } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createConversations } from '../src/conversationsHttp.ts';

type Launch = { opts: LaunchOptions; sent: OutgoingMessage[]; emit: (e: DriverEvent) => void };

const setup = (dir = mkdtempSync(join(tmpdir(), 'composer-'))) => {
  const launches: Launch[] = [];
  const driver: Driver = {
    launch: (opts, on) => {
      const l: Launch = { opts, sent: [], emit: on };
      launches.push(l);
      return { send: (m) => void l.sent.push(m), interrupt: async () => undefined, answer: () => true, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) };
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
