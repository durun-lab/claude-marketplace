import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ContextWindow } from '@durun-os/sdk/sessions';
import { compactPointOf, createWindowTracker, type UsageReport, usedOf } from '../src/contextWindow.ts';
import { createDriver, type DriverEvent, type QueryFn } from '../src/driver.ts';
import { claudeEnvValue, type PlatformEnv } from '../src/platform.ts';

// 実物の会話ログと同じキーを持つ usage。値は作ったもの。
const usage = (read: number) => ({ input_tokens: 2, cache_creation_input_tokens: 1_000, cache_read_input_tokens: read, output_tokens: 590, cache_creation: { ephemeral_1h_input_tokens: 1_000, ephemeral_5m_input_tokens: 0 } });
const said = (id: string, read: number, model = 'claude-opus-5-6', parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { id, model, content: [], usage: usage(read) } }) as unknown as SDKMessage;
const result = { type: 'result', subtype: 'success', is_error: false } as unknown as SDKMessage;
const boundary = { type: 'system', subtype: 'compact_boundary' } as unknown as SDKMessage;
const reset = { type: 'conversation_reset', trigger: 'clear' } as unknown as SDKMessage;
const at = (autoCompactThreshold?: number, isAutoCompactEnabled = true): UsageReport => ({ isAutoCompactEnabled, ...(autoCompactThreshold === undefined ? {} : { autoCompactThreshold }) });
const tick = () => new Promise((r) => setImmediate(r));

/** 答えを順に返す。尋ねた数も数える。 */
const track = (answers: UsageReport[]) => {
  const seen: (ContextWindow | undefined)[] = [];
  const count = { asks: 0 };
  const tracker = createWindowTracker(
    () => Promise.resolve(answers[Math.min(count.asks++, answers.length - 1)]),
    (f) => void seen.push(f.value),
  );
  const feed = async (...messages: SDKMessage[]): Promise<void> => {
    for (const m of messages) {
      tracker.push(m);
      await tick();
    }
  };
  return { seen, count, feed, tracker };
};

test('使用量は入力とキャッシュの読み書きの和で、出力と Claude Code が自分で書く応答は数えない', () => {
  assert.deepEqual(usedOf({ model: 'm', usage: usage(200_000) }), { model: 'm', tokens: 201_002 });
  assert.equal(usedOf({ model: '<synthetic>', usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }), undefined);
  assert.equal(usedOf({ model: 'm' }), undefined);
});

test('自動 compact を切っているか、位置が答えに無ければ大きさを決めない', () => {
  assert.equal(compactPointOf(at(367_000)), 367_000);
  assert.equal(compactPointOf(at(367_000, false)), undefined);
  assert.equal(compactPointOf(at()), undefined);
});

test('最初の応答で位置を尋ね、次からは応答のたびに知らせ、ターンの終わりに尋ね直す', async () => {
  const t = track([at(367_000), at(667_000)]);
  await t.feed(said('m1', 10_000), said('m1', 10_000), said('sub', 90_000, 'claude-haiku-5-5', 'tool_1'), said('m2', 20_000));
  assert.equal(t.count.asks, 1);
  await t.feed(result);
  assert.equal(t.count.asks, 2);
  assert.deepEqual(t.seen, [{ used: 11_002, size: 367_000 }, { used: 21_002, size: 367_000 }, { used: 21_002, size: 667_000 }]);
});

test('compact と clear の後は値を消し、次の応答で尋ね直す', async () => {
  for (const gap of [boundary, reset]) {
    const t = track([at(967_000), at(367_000)]);
    await t.feed(said('m1', 500_000), gap, result);
    assert.deepEqual(t.seen, [{ used: 501_002, size: 967_000 }, undefined]);
    assert.equal(t.count.asks, 1, '使用量が分からない間は尋ねない');
    await t.feed(said('m2', 40_000));
    assert.deepEqual(t.seen.at(-1), { used: 41_002, size: 367_000 });
  }
});

test('モデルが替わったら、前のモデルの位置を使わない', async () => {
  const t = track([at(367_000), at(167_000)]);
  await t.feed(said('m1', 10_000), said('m2', 20_000, 'claude-opus-4-6'));
  assert.deepEqual(t.seen, [{ used: 11_002, size: 367_000 }, undefined, { used: 21_002, size: 167_000 }]);
});

test('途中で自動 compact を切ったら値を消す', async () => {
  const t = track([at(367_000), at(undefined, false)]);
  await t.feed(said('m1', 10_000), result);
  assert.deepEqual(t.seen, [{ used: 11_002, size: 367_000 }, undefined]);
});

test('値を消した後と止まった後に届いた答え、失敗した問い合わせは使わない', async () => {
  const seen: unknown[] = [];
  const answers: ((r: UsageReport) => void)[] = [];
  const tracker = createWindowTracker(() => new Promise((r) => answers.push(r)), (f) => seen.push(f));
  tracker.push(said('m1', 10_000));
  tracker.push(boundary);
  answers[0](at(367_000));
  await tick();
  tracker.push(said('m2', 10_000));
  tracker.stop();
  answers[1](at(367_000));
  await tick();
  const failing = createWindowTracker(() => Promise.reject(new Error('unsupported')), (f) => seen.push(f));
  failing.push(said('m1', 10_000));
  await tick();
  assert.deepEqual(seen, []);
});

const driven = async (env: Record<string, string>) => {
  const asks: unknown[] = [];
  const query: QueryFn = ({ prompt }) => {
    const gen = async function* (): AsyncGenerator<SDKMessage> {
      for await (const _ of prompt as AsyncIterable<SDKUserMessage>) yield* [said('m1', 10_000), result];
    };
    return Object.assign(gen(), { interrupt: async () => undefined, rewindFiles: async () => ({ canRewind: false }), close: () => undefined, getContextUsage: async (o: unknown) => (asks.push(o), at(367_000)) });
  };
  const events: DriverEvent[] = [];
  let endTurn = (): void => undefined;
  const turn = new Promise<void>((r) => (endTurn = r));
  const platform: PlatformEnv = { os: 'darwin', env: { PATH: '/bin', ...env }, home: '/no-such-home' };
  const proc = createDriver({ query, platform, exists: () => true }).launch({ conversation: 'c', claudeSessionId: 's', resume: false, cwd: '/w' }, (e) => void (events.push(e), e.kind === 'result' && endTurn()));
  proc.send({ uuid: 'u', text: 'やあ' });
  // 尋ねた答えは、ターンの終わりの後の 1 巡で出尽くす。
  await turn;
  await tick();
  proc.close();
  return { asks, windows: events.filter((e) => e.kind === 'contextWindow') };
};

test('driver は動いているプロセスに、数え直しをさせない形で尋ねる', async () => {
  const { asks, windows } = await driven({});
  assert.deepEqual(asks[0], { detail: 'summary' });
  assert.deepEqual(windows, [{ kind: 'contextWindow', value: { used: 11_002, size: 367_000 } }]);
});

test('走る位置を割合で早める環境変数があれば、尋ねず、値も出さない', async () => {
  const { asks, windows } = await driven({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50' });
  assert.deepEqual([asks, windows], [[], []]);
});

test('Claude Code の環境変数は、利用者の settings.json の env を先に見る', () => {
  const p: PlatformEnv = { os: 'linux', env: { X: '1' }, home: '/h' };
  assert.equal(claudeEnvValue(p, 'X', () => JSON.stringify({ env: { X: '2' } })), '2');
  assert.equal(claudeEnvValue(p, 'X', () => 'こわれた'), '1');
  assert.equal(claudeEnvValue(p, 'Y', () => '{}'), undefined);
});
