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
    launch: (_opts, on) => (launches.push(on), { send: () => undefined, interrupt: async () => undefined, answer: () => false, rewindFiles: async () => ({ ok: false }), close: () => on({ kind: 'exit' }) }),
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
const settle = () => new Promise((r) => setTimeout(r, 80));

test('ストリームの使用量が会話の差分に出て、動いている間は会話ログの値で上書きしない', async () => {
  const s = setup();
  const c = (await s.call('POST', '/api/host/conversations', { cwd: s.dir })) as Conversation;
  assert.equal(c.contextWindow, undefined);
  await s.call('POST', `/api/host/conversations/${c.id}/send`, { clientId: 'k', text: 'x' });
  s.launches[0]({ kind: 'contextWindow', value: { used: 50, size: 200 } });
  assert.deepEqual(s.patches.at(-1)?.upsert[0].contextWindow, { used: 50, size: 200 });
  const count = s.patches.length;
  s.launches[0]({ kind: 'contextWindow', value: { used: 50, size: 200 } });
  assert.equal(s.patches.length, count, '同じ値なら流さない');

  s.log(c.claudeSessionId, 70_000);
  s.launches[0]({ kind: 'result', ok: true });
  await settle();
  assert.deepEqual(await s.windowOf(c.id), { used: 50, size: 200 });
  s.launches[0]({ kind: 'contextWindow' });
  assert.equal(s.patches.at(-1)?.upsert[0].contextWindow, undefined);

  // 止まったら会話ログから読む。
  s.launches[0]({ kind: 'exit' });
  await settle();
  assert.deepEqual(s.patches.at(-1)?.upsert[0].contextWindow, { used: 70_000, size: 1_000_000 });
  s.service.close();
});

test('サーバーを起こし直すと会話ログから読み、claude は起動しない', async () => {
  const first = setup();
  const c = (await first.call('POST', '/api/host/conversations', { cwd: first.dir })) as Conversation;
  first.service.close();
  first.log(c.claudeSessionId, 12_345);
  const second = setup(first.dir);
  await settle();
  assert.deepEqual(await second.windowOf(c.id), { used: 12_345, size: 1_000_000 });
  assert.equal(second.launches.length, 0);
  second.service.close();
});

test('見るだけの会話にも出し、大きさを決められないモデルでは出さない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-'));
  const info = (sessionId: string): SDKSessionInfo => ({ sessionId, cwd: dir, summary: sessionId, lastModified: 1_000 });
  const s = setup(dir, [info('s1'), info('s2')]);
  s.log('s1', 40_000);
  s.log('s2', 40_000, 'claude-opus-4-6');
  await s.service.refreshObserved();
  await settle();
  assert.deepEqual(await s.windowOf('s1'), { used: 40_000, size: 1_000_000 });
  assert.equal(await s.windowOf('s2'), undefined);
  assert.equal(s.launches.length, 0);
  s.service.close();
});
