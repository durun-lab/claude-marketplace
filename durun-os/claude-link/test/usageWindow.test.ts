import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { createStreamAssembler } from '../src/stream.ts';

const read = (info: Record<string, unknown>) => createStreamAssembler().push({ type: 'rate_limit_event', rate_limit_info: info, uuid: 'r', session_id: 's' } as unknown as SDKMessage)[0];

test('5 時間と 7 日の知らせだけが区分を持ち、割合と時刻は届いた分だけを持つ', () => {
  assert.deepEqual(read({ status: 'allowed', rateLimitType: 'seven_day', resetsAt: 1_700_000_000 }), { kind: 'rateLimit', window: 'sevenDay', status: 'allowed', resetsAt: 1_700_000_000_000, rateLimitType: 'seven_day' });
  for (const rateLimitType of ['seven_day_opus', 'overage', undefined]) assert.equal('window' in read({ status: 'allowed', rateLimitType }), false);
});
