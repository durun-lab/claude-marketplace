import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Caller, createRegistry } from '../src/commands.ts';
import { osWindowCommands } from '../src/osCommands.ts';

const c1: Caller = { sessionId: 's1', conversation: 'c1' };

const setup = (o: { apps?: string[]; state?: 'open' | 'closed' } = {}) => {
  const calls: unknown[] = [];
  const contexts = { contextOf: (id: string) => (id === 'c1' ? 'k1' : undefined), read: () => ({ state: o.state ?? 'open' }) };
  const registry = createRegistry(osWindowCommands({ contexts: contexts as never, call: async (c) => (calls.push(c), { text: 'ok' }), apps: () => o.apps ?? ['notes', 'browser'] }));
  const run = async (caller: Caller, command: string, args: Record<string, unknown> = {}) => {
    const r = await registry.run(caller, command, args);
    return { error: r.isError === true, text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join('') };
  };
  return { calls, run };
};

test('open は、呼び手の会話とコンテキストを付けて、奥に開くよう頼む', async () => {
  const s = setup();
  assert.equal((await s.run(c1, 'os open', { app: 'browser', target: 'https://example.com/', title: '見本' })).error, false);
  assert.deepEqual(s.calls, [{ type: 'open', intent: { action: 'view', type: 'browser', context: 'k1', target: 'https://example.com/', title: '見本' }, by: 'c1', behind: true }]);
});

test('close と switch-desktop は、呼び手を付けてホストへ渡す', async () => {
  const s = setup();
  const actor = { conversation: 'c1', context: 'k1' };
  await s.run(c1, 'os close', { window: 'n1' });
  await s.run(c1, 'os switch-desktop', { desktop: 'ws2' });
  assert.deepEqual(s.calls, [
    { type: 'os', sessionId: 's1', method: 'close', leaf: 'n1', actor },
    { type: 'os', sessionId: 's1', method: 'switch-desktop', desktop: 'ws2', actor },
  ]);
});

test('durun-os が起動していない会話からは、どれも呼べない', async () => {
  const s = setup();
  for (const caller of [{ sessionId: 's9' }, { sessionId: 's9', conversation: 'c9' }])
    for (const [command, args] of [['os open', { app: 'notes' }], ['os close', { window: 'n1' }], ['os switch-desktop', { desktop: 'ws2' }]] as const)
      assert.match((await s.run(caller, command, args)).text, /起動した会話からだけ/);
  assert.deepEqual(s.calls, []);
});

test('引数が足りないとき、載っていないアプリ、閉じているコンテキストは、ホストへ渡さずに断る', async () => {
  const s = setup();
  assert.match((await s.run(c1, 'os open', { app: 'nope' })).text, /notes・browser/);
  assert.match((await s.run(c1, 'os open')).text, /notes・browser/);
  assert.match((await s.run(c1, 'os close')).text, /window/);
  assert.match((await s.run(c1, 'os switch-desktop')).text, /desktop/);
  assert.match((await setup({ apps: [] }).run(c1, 'os open', { app: 'notes' })).text, /動いていない/);
  const closed = setup({ state: 'closed' });
  assert.equal((await closed.run(c1, 'os open', { app: 'notes' })).error, true);
  assert.deepEqual([...s.calls, ...closed.calls], []);
});
