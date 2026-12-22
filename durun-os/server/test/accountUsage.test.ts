import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mergeUsage } from '../src/accountUsage.ts';
import { createAccounts } from '../src/accounts.ts';

const HOUR = 3_600_000;
const event = (over: object) => ({ kind: 'rateLimit' as const, status: 'allowed' as const, window: 'fiveHour' as const, ...over });

test('割合の無い知らせは、同じ枠なら前の割合を聞いた時刻のまま残す', () => {
  const first = mergeUsage(undefined, event({ utilization: 0.42, resetsAt: 5 * HOUR }), 10);
  assert.deepEqual(first, { utilization: 0.42, resetsAt: 5 * HOUR, seenAt: 10 });
  assert.deepEqual(mergeUsage(first, event({ resetsAt: 5 * HOUR }), 20), first);
  // 枠が替わったら、前の割合を持ち越さない。
  assert.deepEqual(mergeUsage(first, event({ resetsAt: 10 * HOUR }), 30), { resetsAt: 10 * HOUR, seenAt: 30 });
  assert.deepEqual(mergeUsage(first, event({}), 6 * HOUR), first);
});

test('上限に達した知らせは割合を推測せず、前の割合を残さない', () => {
  const first = mergeUsage(undefined, event({ utilization: 0.9, resetsAt: 5 * HOUR }), 10);
  const reached = mergeUsage(first, event({ status: 'rejected', resetsAt: 5 * HOUR }), 20);
  assert.deepEqual(reached, { resetsAt: 5 * HOUR, seenAt: 20, reached: true });
  assert.deepEqual(mergeUsage(reached, event({ resetsAt: 5 * HOUR }), 30), { resetsAt: 5 * HOUR, seenAt: 30 });
});

test('使用量はアカウントと区分ごとに覚え、知らせが無ければ持たない', () => {
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-usage-'));
  const path = join(dir, 'accounts.db');
  let accounts = createAccounts({ path, root: join(dir, 'accounts'), now: () => 10, newId: () => 'work' });
  accounts.add({ label: '仕事', kind: 'profile' });
  assert.equal(accounts.get('default')?.usage, undefined);
  accounts.observeLimit('default', event({ utilization: 0.1, resetsAt: HOUR }));
  accounts.observeLimit('default', event({ window: 'sevenDay', utilization: 0.2, resetsAt: 2 * HOUR }));
  accounts.observeLimit('work', event({ utilization: 0.3 }));
  accounts.observeLimit('work', { kind: 'rateLimit', status: 'allowed', rateLimitType: 'overage', utilization: 0.9 });
  accounts.close();
  accounts = createAccounts({ path, root: join(dir, 'accounts'), now: () => 10 });
  assert.deepEqual(accounts.get('default')?.usage, { fiveHour: { utilization: 0.1, resetsAt: HOUR, seenAt: 10 }, sevenDay: { utilization: 0.2, resetsAt: 2 * HOUR, seenAt: 10 } });
  assert.deepEqual(accounts.list().find((a) => a.id === 'work')?.usage, { fiveHour: { utilization: 0.3, seenAt: 10 } });
  accounts.close();
  rmSync(dir, { recursive: true, force: true });
});

test('身元が違うと分かったら、覚えた使用量を捨てる', () => {
  const accounts = createAccounts({ path: ':memory:' });
  accounts.observeIdentity('default', { email: 'a@x.com' });
  accounts.observeLimit('default', event({ utilization: 0.5 }));
  assert.equal(accounts.observeIdentity('default', { email: 'b@x.com' }), 'mismatch');
  assert.equal(accounts.get('default')?.usage, undefined);
  accounts.close();
});
