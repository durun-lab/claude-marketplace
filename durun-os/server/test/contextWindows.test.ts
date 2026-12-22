import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Driver, DriverEvent } from '@durun-os/claude-link/driver';
import { type PlatformEnv, projectDirName } from '@durun-os/claude-link/platform';
import type { SDKSessionInfo } from '@durun-os/claude-link/transcript';
import type { Conversation, ConversationsPatch } from '@durun-os/sdk/sessions';
import { createBus } from '../src/bus.ts';
import { createConversations } from '../src/conversationsHttp.ts';

const setup = (dir = mkdtempSync(join(tmpdir(), 'windows-')), infos: SDKSessionInfo[] = []) => {
  const claude = join(dir, 'claude');
  const platform: PlatformEnv = { os: 'linux', env: { CLAUDE_CONFIG_DIR: claude }, home: dir };
  const bus = createBus({ epoch: 'e' });
  const patches: ConversationsPatch[] = [];
  bus.connect((m) => void (m.kind === 'delta' && m.resource === 'conversations' && patches.push(m.patch as ConversationsPatch)));
  const launches: ((e: DriverEvent) => void)[] = [];
  const driver: Driver = {
    fork: async () => 'forked',
    launch: (_opts, on) => (launches.push(on), { send: () => undefined, interrupt: async () => undefined, setModel: async () => undefined, answer: () => false, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) }),
  };
  const service = createConversations({ dataDir: join(dir, 'data'), bus, driver, platform, titleOf: async () => undefined, observed: { sessions: async () => infos, records: () => [] } });
  const call = async (method: string, path: string, body?: unknown) => (await service.handle(method, new URL(path, 'http://x'), async () => body))?.body;
  const windowOf = async (id: string) => ((await call('GET', '/api/host/conversations')) as Conversation[]).find((c) => c.id === id)?.contextWindow;
  const log = (sid: string, used: number, model = 'claude-opus-5-6'): void => {
    const at = join(claude, 'projects', projectDirName(dir));
    mkdirSync(at, { recursive: true });
    const lines = [
      { type: 'user', uuid: 'u', parentUuid: null, entrypoint: 'cli', message: { role: 'user', content: 'やあ' } },
      { type: 'assistant', uuid: 'a', parentUuid: 'u', message: { id: 'm', role: 'assistant', model, content: [], usage: { input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: used - 2 } } },
    ];
    writeFileSync(join(at, `${sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'));
  };
  return { dir, service, patches, launches, call, windowOf, log };
};
test('使用量が会話の差分に出て、並びは動かさず、止まると消える', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })) as Conversation;
  assert.equal(c.contextWindow, undefined);
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  const before = s.patches.at(-1)?.upsert[0].updatedAt;
  s.launches[0]({ kind: 'contextWindow', value: { used: 50, size: 200 } });
  assert.deepEqual(s.patches.at(-1)?.upsert[0].contextWindow, { used: 50, size: 200 });
  assert.equal(s.patches.at(-1)?.upsert[0].updatedAt, before);
  s.launches[0]({ kind: 'result', ok: true });
  assert.deepEqual(await s.windowOf(c.id), { used: 50, size: 200 }, '入力待ちの間も残る');

  s.launches[0]({ kind: 'contextWindow' });
  assert.equal(s.patches.at(-1)?.upsert[0].contextWindow, undefined);

  s.launches[0]({ kind: 'contextWindow', value: { used: 60, size: 200 } });
  s.launches[0]({ kind: 'exit' });
  assert.equal(s.patches.at(-1)?.upsert[0].contextWindow, undefined);
  assert.equal(await s.windowOf(c.id), undefined);
  s.service.close();
});

test('止まっている会話と見るだけの会話は、会話ログに使用量があっても値を持たない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-'));
  const s = setup(dir, [{ sessionId: 's1', cwd: dir, summary: 's1', lastModified: 1_000 }]);
  const c = (await s.call('POST', '/api/host/conversations', { cwd: dir })) as Conversation;
  s.log('s1', 40_000);
  s.log(c.claudeSessionId, 40_000);
  const list = (await s.call('GET', '/api/host/conversations')) as Conversation[];
  assert.deepEqual(list.map((x) => [x.id, x.contextWindow]).sort(), [[c.id, undefined], ['s1', undefined]].sort());
  assert.equal(s.launches.length, 0);
  s.service.close();
});
