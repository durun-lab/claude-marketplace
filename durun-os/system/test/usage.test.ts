import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account } from '@durun-os/sdk';
import { followAccounts, usageOf, usedPercent } from '../src/usage.ts';

const HOUR = 3_600_000;
const account = (id: string, usage?: Account['usage']): Account => ({ id, label: id, kind: 'profile', ...(usage ? { usage } : {}) });

test('値の無いアカウントと、枠が明けた値は出さない', () => {
  const list = [account('none'), account('a', { fiveHour: { utilization: 0.4, resetsAt: 10, seenAt: 1 }, sevenDay: { utilization: 0.1, resetsAt: HOUR, seenAt: 1 } }), account('old', { fiveHour: { utilization: 0.4, seenAt: 0 } })];
  const usage = usageOf(list, 5 * HOUR);
  assert.deepEqual(usage, []);
  assert.deepEqual(usageOf(list, 20).map((a) => [a.id, a.rows.map((r) => r.name)]), [['a', ['sevenDay']], ['old', ['fiveHour']]]);
});

test('割合は聞けた値だけを百分率にする', () => {
  assert.equal(usedPercent({ utilization: 0.824, seenAt: 1 }), 82);
  assert.equal(usedPercent({ utilization: 1.04, seenAt: 1 }), 104);
  assert.equal(usedPercent({ seenAt: 1 }), undefined);
});

test('アカウントの写しは、全量と差分で追う', () => {
  let got: Account[] = [];
  let watcher: { snapshot: (v: unknown, rev: number) => void; delta: (p: unknown, rev: number) => void } | undefined;
  followAccounts({ watch: (_name: string, w: NonNullable<typeof watcher>) => void (watcher = w) } as never, (next) => (got = next));
  watcher?.snapshot([account('a'), account('b')], 1);
  watcher?.delta({ upsert: [{ ...account('a'), label: 'A' }, account('c')], remove: ['b'] }, 2);
  assert.deepEqual(got.map((a) => a.label), ['A', 'c']);
});
