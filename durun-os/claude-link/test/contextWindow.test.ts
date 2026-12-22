import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { reportedSizeOf, windowSizeOf } from '../src/contextWindow.ts';
import { is1mContextDisabled, type PlatformEnv } from '../src/platform.ts';
import { createStreamAssembler } from '../src/stream.ts';
import { readContextWindow } from '../src/transcript.ts';

// 実物の会話ログと同じキーを持つ usage。値は作ったもの。
const usage = (read: number, creation = 1_000, input = 2) => ({
  input_tokens: input,
  cache_creation_input_tokens: creation,
  cache_read_input_tokens: read,
  output_tokens: 590,
  cache_creation: { ephemeral_1h_input_tokens: creation, ephemeral_5m_input_tokens: 0 },
  service_tier: 'standard',
});
const user = (uuid: string, parentUuid: string | null, content = uuid) => ({ type: 'user', uuid, parentUuid, isSidechain: false, message: { role: 'user', content } });
const asst = (uuid: string, parentUuid: string, read: number, model = 'claude-opus-5-6') => ({ type: 'assistant', uuid, parentUuid, isSidechain: false, message: { id: `msg_${uuid}`, role: 'assistant', model, content: [{ type: 'text', text: uuid }], usage: usage(read) } });
const synthetic = (uuid: string, parentUuid: string) => ({ ...asst(uuid, parentUuid, 0, '<synthetic>'), message: { id: uuid, role: 'assistant', model: '<synthetic>', content: [], usage: usage(0, 0, 0) } });
const boundary = (uuid: string, logicalParentUuid: string) => ({ type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, logicalParentUuid, isSidechain: false, compactMetadata: { trigger: 'auto', preTokens: 360_314, postTokens: 65_124 } });
const text = (lines: unknown[]): string => lines.map((l) => `${JSON.stringify(l)}\n`).join('');
const write = (lines: unknown[]): string => {
  const path = join(mkdtempSync(join(tmpdir(), 'window-')), 's.jsonl');
  writeFileSync(path, text(lines));
  return path;
};

test('会話ログの最後の応答の、入力とキャッシュの読み書きの和を使用量にする', async () => {
  const path = write([user('u1', null), asst('a1', 'u1', 100_000), user('u2', 'a1'), asst('a2', 'u2', 200_000), { ...asst('s1', 'a2', 900_000), isSidechain: true }, synthetic('e1', 'a2'), { type: 'bridge-session' }]);
  assert.deepEqual(await readContextWindow(path), { used: 201_002, size: 1_000_000 });
  appendFileSync(path, text([user('u3', 'e1'), asst('a3', 'u3', 300_000)]));
  assert.deepEqual(await readContextWindow(path), { used: 301_002, size: 1_000_000 }, '追記を読み直す');
});

test('大きさをモデルの id だけで決められなければ値を出さない', async () => {
  for (const model of ['claude-opus-4-6', 'claude-sonnet-4-6', 'my-gateway-opus', 'claude-opus-9']) assert.equal(await readContextWindow(write([user('u1', null), asst('a1', 'u1', 10, model)])), undefined, model);
  assert.equal(windowSizeOf('claude-haiku-5-5'), 1_000_000);
  assert.equal(windowSizeOf('claude-fable-5-2'), 1_000_000);
  assert.equal(windowSizeOf('claude-opus-5-6', true), 200_000);
});

test('応答の無い会話、無いファイル、壊れた会話ログには値が無い', async () => {
  assert.equal(await readContextWindow(write([user('u1', null)])), undefined);
  assert.equal(await readContextWindow(write([])), undefined);
  assert.equal(await readContextWindow(join(tmpdir(), 'no-such.jsonl')), undefined);
  assert.equal(await readContextWindow(undefined), undefined);
  const broken = write([]);
  writeFileSync(broken, '{"type":\nxx\n');
  assert.equal(await readContextWindow(broken), undefined);
});

test('compact の直後は次の応答まで値が無い', async () => {
  const path = write([user('u1', null), asst('a1', 'u1', 360_000), boundary('b1', 'a1'), user('sum', 'b1')]);
  assert.equal(await readContextWindow(path), undefined);
  appendFileSync(path, text([asst('a2', 'sum', 64_000)]));
  assert.deepEqual(await readContextWindow(path), { used: 65_002, size: 1_000_000 });
});

test('戻った先の枝の使用量を読む', async () => {
  const lines = [user('u1', null), asst('a1', 'u1', 10_000), user('u2', 'a1'), asst('a2', 'u2', 500_000)];
  assert.equal((await readContextWindow(write(lines), { leaf: 'a1' }))?.used, 11_002);
  assert.equal((await readContextWindow(write([...lines, { type: 'last-prompt', leafUuid: 'a1' }])))?.used, 11_002);
});

test('末尾に大きなツールの結果が続いても、さかのぼって読む', async () => {
  const big = 'x'.repeat(700_000);
  assert.equal((await readContextWindow(write([user('u1', null), asst('a1', 'u1', 10_000), user('r1', 'a1', big), user('r2', 'r1', big)])))?.used, 11_002);
});

test('1M を止める設定は、環境変数と利用者の settings.json の env から読む', () => {
  const p = (env: Record<string, string> = {}): PlatformEnv => ({ os: 'linux', env, home: '/h' });
  const none = (): string => {
    throw new Error('ENOENT');
  };
  assert.equal(is1mContextDisabled(p(), none), false);
  assert.equal(is1mContextDisabled(p({ CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' }), none), true);
  assert.equal(is1mContextDisabled(p(), () => JSON.stringify({ env: { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' } })), true);
});

const windowsOf = (messages: unknown[]) => {
  const { push } = createStreamAssembler();
  return messages.flatMap((m) => push(m as SDKMessage)).flatMap((e) => (e.kind === 'contextWindow' ? [e.value] : []));
};
const streamed = (id: string, read: number, model = 'claude-opus-4-6', parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { id, model, content: [], usage: usage(read) } });
const result = (modelUsage: unknown) => ({ type: 'result', subtype: 'success', is_error: false, modelUsage });

test('ストリームでは、ターンの終わりに知らされた大きさを使い、次のターンは応答のたびに知らせる', () => {
  const seen = windowsOf([
    streamed('m1', 10_000),
    streamed('sub', 90_000, 'claude-haiku-5-5', 'tool_1'),
    result({ 'claude-opus-4-6[1m]': { contextWindow: 1_000_000 }, 'claude-haiku-5-5': { contextWindow: 200_000 } }),
    streamed('m2', 20_000),
    streamed('m2', 20_000),
    { type: 'system', subtype: 'compact_boundary' },
    result({ 'claude-opus-4-6[1m]': { contextWindow: 1_000_000 } }),
    streamed('m3', 5_000),
  ]);
  assert.deepEqual(seen, [{ used: 11_002, size: 1_000_000 }, { used: 21_002, size: 1_000_000 }, undefined, { used: 6_002, size: 1_000_000 }]);
});

test('ストリームで大きさが知らされなければ値を出さず、モデルが替わったら前の値を消す', () => {
  assert.deepEqual(windowsOf([streamed('m1', 10_000), result(undefined)]), []);
  assert.deepEqual(windowsOf([streamed('m1', 10_000), result({ 'claude-opus-4-6': { contextWindow: 200_000 } }), streamed('m2', 1, 'claude-opus-5-6')]), [{ used: 11_002, size: 200_000 }, undefined]);
  assert.equal(reportedSizeOf({ 'claude-opus-4-6': { contextWindow: 200_000 }, 'claude-opus-4-6[1m]': { contextWindow: 1_000_000 } }, 'claude-opus-4-6'), undefined, '印の有無が決められない');
  assert.equal(reportedSizeOf({ alias: { contextWindow: 1_000_000, canonicalModel: 'claude-opus-5-6' } }, 'claude-opus-5-6'), 1_000_000);
});
